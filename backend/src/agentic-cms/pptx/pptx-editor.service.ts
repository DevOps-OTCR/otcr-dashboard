/* eslint-disable @typescript-eslint/no-explicit-any */
import { posix } from 'node:path';
import { Injectable } from '@nestjs/common';
import { EditPptxInput, PptxEditError, SlideLayoutOption, sourceLine } from './pptx-edit.contract';
import { decodeXmlText, loadPptx } from './pptx-reader.service';
import {
  applySplices, at, child, descendants, escapeXml, getNextRelId, insertContentTypeOverride, insertRelationship,
  PACKAGE_CONTENT_TYPES_NS, PACKAGE_RELATIONSHIPS_NS, parseRelationships, parseXml, relationshipId, slideIdNodes, Splice,
  supportsPackageRoot, XmlNode,
} from './pptx-xml';

/**
 * EXPLORATORY, not an OTCR design standard. Which slide format suits a finding is still undecided, so
 * add_slide makes the plainest useful slide: the layout's title, one text box and a source line.
 * Replace this block (and newSlideXml) once the format is chosen. It depends on no example slide and
 * no one layout: consultants delete the template's examples, and PowerPoint removes an unpreserved
 * layout along with the last slide that uses it.
 */
export const EXPLORATORY_SLIDE = {
  /** Text box position, as fractions of the slide. */
  box: { x: 0.05, y: 0.24, width: 0.9, height: 0.66 },
  /** Where the source goes when the layout has no source placeholder. It ends at the page number. */
  source: { x: 0.0022, y: 0.943, height: 0.0514 },
  /** Hundredths of a point. */
  textSize: 1600,
  sourceSize: 1200,
  paragraphGap: 800,
  /** OTCR slides use this indent; the layouts' own default is wide enough to wrap a page number. */
  paragraph: 'marL="114300" lvl="0" indent="0" algn="l"',
};

/** A placeholder is in the footer when it starts in the bottom 15% of the slide. */
const FOOTER_TOP = 0.85;
/** Footer placeholders narrower than this hold the page number; wider ones hold the source. */
const PAGE_NUMBER_WIDTH = 0.1;
const MAX_SLIDES = 200;
const MAX_SLIDE_ID = 2147483647;

const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = `${NS_R}/`;
const MAIN_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml';
const SLIDE_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml';
const PRESENTATION = 'ppt/presentation.xml';
const PRESENTATION_RELS = 'ppt/_rels/presentation.xml.rels';
const CONTENT_TYPES = '[Content_Types].xml';

const unsupported = (message: string) => new PptxEditError('FORMAT_UNSUPPORTED', message);

type Box = { x: number; y: number; width: number; height: number };
type Placeholder = { type: string; idx?: string; box?: Box };
type Slide = { sldId: string; path: string; node: XmlNode };
type Layout = { id: string; path: string; name: string; source?: Placeholder; sourceBox: Box; page?: Placeholder };
type Package = { zip: any; presentationXml: string; presentation: XmlNode; slides: Slide[]; size: { width: number; height: number } };

export interface BuiltEdit {
  buffer: Buffer;
  /** The slide that was revised or added. */
  slideId: string;
  /** Where the edit lands, resolved from the deck for the approval card; never the model's own label. */
  label: string;
  /** What the saved deck must look like. See describeDeck. */
  expected: string;
}

const relsPath = (part: string) => posix.join(posix.dirname(part), '_rels', `${posix.basename(part)}.rels`);
const resolveTarget = (part: string, target: string) =>
  posix.normalize(target.startsWith('/') ? target.slice(1) : posix.join(posix.dirname(part), target));
const clip = (text: string, max = 80) => (text.length > max ? `${text.slice(0, max)}…` : text);

async function readPart(zip: any, path: string): Promise<string> {
  const content = await zip.file(path)?.async('string');
  if (content === undefined) throw unsupported('This deck is missing a part it refers to.');
  return content;
}

/** Internal relationships of one part, with targets resolved to package paths. */
async function relationshipsOf(zip: any, part: string): Promise<{ id: string; type: string; target: string }[]> {
  const xml = await zip.file(relsPath(part))?.async('string');
  return (xml ? parseRelationships(xml) : [])
    .filter((rel: any) => rel['@_TargetMode'] !== 'External')
    .map((rel: any) => ({ id: rel['@_Id'], type: rel['@_Type'], target: resolveTarget(part, rel['@_Target']) }));
}

/** Text of an a:t element, decoded the same way the reader shows it to the model. */
function textContent(xml: string, node: XmlNode): string {
  return xml.slice(node.openEnd, node.closeStart).replace(/<!--[\s\S]*?-->/g, '').split(/(<!\[CDATA\[[\s\S]*?\]\]>)/)
    .map((part) => (part.startsWith('<![CDATA[') ? part.slice(9, -3) : decodeXmlText(part))).join('');
}

/** Text boxes and placeholders the reader reports, including those inside groups. */
function textShapes(tree: XmlNode | undefined): XmlNode[] {
  return (tree?.children ?? []).flatMap((node) => (node.name === 'sp' ? [node] : node.name === 'grpSp' ? textShapes(node) : []));
}

/** The box of a shape that sets its own position, or undefined when it inherits one. */
function boxOf(shape: XmlNode): Box | undefined {
  const xfrm = at(shape, 'spPr', 'xfrm');
  const off = child(xfrm, 'off');
  const ext = child(xfrm, 'ext');
  if (!off || !ext) return undefined;
  const box = { x: Number(off.attrs.x), y: Number(off.attrs.y), width: Number(ext.attrs.cx), height: Number(ext.attrs.cy) };
  return Object.values(box).every(Number.isFinite) ? box : undefined;
}

const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** Attributes that only record spelling or editing state. Runs that differ in these look identical. */
const COSMETIC = new Set(['dirty', 'err', 'smtClean', 'smtId', 'noProof', 'lang', 'altLang']);

/** A run's visible formatting, so two runs can be compared. */
function formatting(xml: string, run: XmlNode): string {
  const props = child(run, 'rPr');
  if (!props) return '[]';
  const attrs = Object.entries(props.attrs).filter(([name]) => !COSMETIC.has(name)).sort(([a], [b]) => a.localeCompare(b));
  const inner = xml.slice(props.openEnd, props.closeStart).trim();
  return inner ? JSON.stringify([attrs, inner]) : attrs.length ? JSON.stringify([attrs]) : '[]';
}

/** One piece of a paragraph's text. Only runs can be edited; breaks and fields only count when matching. */
type Segment = { node: XmlNode; text: string; start: number; editable: boolean };

function segmentsOf(xml: string, paragraph: XmlNode): { segments: Segment[]; text: string } {
  const segments: Segment[] = [];
  let text = '';
  for (const node of paragraph.children) {
    const value = node.name === 'br' ? '\n'
      : node.name === 'r' || node.name === 'fld' ? descendants(node, 't').map((t) => textContent(xml, t)).join('')
        : undefined;
    if (value === undefined) {
      // Anything else that holds text (such as an equation) cannot be matched or edited safely.
      if (descendants(node, 't').length) throw unsupported('This shape contains text the bot cannot edit safely.');
      continue;
    }
    segments.push({ node, text: value, start: text.length, editable: node.name === 'r' });
    text += value;
  }
  return { segments, text };
}

function occurrences(text: string, needle: string): number[] {
  const found: number[] = [];
  for (let i = text.indexOf(needle); i !== -1; i = text.indexOf(needle, i + 1)) found.push(i);
  return found;
}

/** Fills a shape that has no text, keeping the formatting PowerPoint stored for text typed there. */
function fillEmptyShape(xml: string, paragraph: XmlNode, text: string): Splice {
  const end = child(paragraph, 'endParaRPr');
  const props = end ? xml.slice(end.start, end.end).replace(/endParaRPr/g, 'rPr') : '';
  const prefix = paragraph.qname.slice(0, -paragraph.name.length);
  const run = `<${prefix}r>${props}<${prefix}t>${escapeXml(text)}</${prefix}t></${prefix}r>`;
  if (paragraph.selfClosing) {
    const open = xml.slice(paragraph.start, paragraph.end).replace(/\s*\/>$/, '>');
    return { start: paragraph.start, end: paragraph.end, text: `${open}${run}</${paragraph.qname}>` };
  }
  const position = end?.start ?? paragraph.closeStart;
  return { start: position, end: position, text: run };
}

/** The exact ranges to replace for one change. Throws rather than lose formatting or guess. */
function planChange(xml: string, shape: XmlNode, before: string, after: string): Splice[] {
  const paragraphs = (child(shape, 'txBody')?.children ?? []).filter((node) => node.name === 'p');
  if (!paragraphs.length) throw unsupported('That shape cannot hold text.');
  const parsed = paragraphs.map((paragraph) => segmentsOf(xml, paragraph));

  if (!before) {
    if (parsed.some((paragraph) => paragraph.segments.length)) {
      throw new PptxEditError('TEXT_NOT_FOUND', 'That shape is not empty. Give the exact text to replace.');
    }
    return [fillEmptyShape(xml, paragraphs[0], after)];
  }

  const matches = parsed.flatMap((paragraph) => occurrences(paragraph.text, before).map((start) => ({ ...paragraph, start })));
  if (!matches.length) {
    throw new PptxEditError('TEXT_NOT_FOUND', 'The text to replace is not in that shape. Copy it exactly, from one paragraph.');
  }
  if (matches.length > 1) {
    throw new PptxEditError('TEXT_AMBIGUOUS', 'The text to replace occurs more than once in that shape. Include more of the surrounding words.');
  }

  const [{ segments, start }] = matches;
  const end = start + before.length;
  const touched = segments.filter((segment) => segment.start < end && segment.start + segment.text.length > start);
  if (touched.some((segment) => !segment.editable)) {
    throw unsupported('That text includes a line break or an automatic field. Edit it in PowerPoint, or choose text on one side of it.');
  }
  if (touched.some((segment) => descendants(segment.node, 'hlinkClick').length || descendants(segment.node, 'hlinkMouseOver').length)) {
    throw unsupported('That text is a link. Edit it in PowerPoint so the link still matches its text.');
  }
  if (new Set(touched.map((segment) => formatting(xml, segment.node))).size > 1) {
    throw unsupported('That text mixes formatting, such as bold and regular. Change each part separately, or edit it in PowerPoint.');
  }

  return touched.map((segment, i) => {
    const runs = descendants(segment.node, 't');
    if (runs.length !== 1) throw unsupported('This shape contains text the bot cannot edit safely.');
    const head = segment.text.slice(0, Math.max(0, start - segment.start));
    const tail = segment.text.slice(Math.max(0, end - segment.start));
    const text = head + (i === 0 ? after : '') + tail;
    // A later run whose whole text was replaced would be left empty, so remove it.
    if (!text) return { start: segment.node.start, end: segment.node.end, text: '' };
    const [t] = runs;
    const open = xml.slice(t.start, t.openEnd).replace(/\s*\/>$/, '>');
    return { start: t.start, end: t.end, text: `${open}${escapeXml(text)}</${t.qname}>` };
  });
}

/**
 * Changes a .pptx in memory. No network access, no permissions: PptxEditService owns those. Every
 * part an edit does not need to touch stays byte-for-byte the same, and that is checked each time.
 */
@Injectable()
export class PptxEditorService {
  /** Layouts add_slide can use in this deck: those with their own source placeholder first, then most used. */
  async listLayouts(buffer: Buffer): Promise<SlideLayoutOption[]> {
    const pkg = await this.open(buffer);
    const used = new Map<string, number>();
    for (const slide of pkg.slides) {
      const layout = (await relationshipsOf(pkg.zip, slide.path)).find((rel) => rel.type === `${REL}slideLayout`);
      if (layout) used.set(layout.target, (used.get(layout.target) ?? 0) + 1);
    }
    const layouts = await this.layouts(pkg);
    const hasSource = new Set(layouts.filter((layout) => layout.source).map((layout) => layout.id));
    return layouts
      .map((layout) => ({ layoutId: layout.id, name: clip(layout.name), usedBySlides: used.get(layout.path) ?? 0 }))
      .sort((a, b) => Number(hasSource.has(b.layoutId)) - Number(hasSource.has(a.layoutId)) || b.usedBySlides - a.usedBySlides);
  }

  async apply(buffer: Buffer, input: EditPptxInput): Promise<BuiltEdit> {
    try {
      const pkg = await this.open(buffer);
      this.assertEditable(pkg, await readPart(pkg.zip, CONTENT_TYPES));
      const done = input.op === 'revise_slide' ? await this.revise(pkg, input) : await this.add(pkg, input);
      const out: Buffer = await pkg.zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
      await this.assertOnlyChanged(buffer, out, done.changed, done.added);
      return { buffer: out, slideId: done.slideId, label: done.label, expected: await this.describeDeck(out) };
    } catch (error) {
      if (error instanceof PptxEditError) throw error;
      // Parsing or package errors. Their messages can contain deck content, so do not pass them on.
      throw unsupported('This deck has a structure the bot cannot edit safely. Edit it in PowerPoint.');
    }
  }

  /**
   * Everything an edit must preserve or produce: slide order, and each slide's layout, notes, shapes,
   * positions and text. SharePoint can rewrite a package after upload, so saved decks are compared by
   * this and not by file hash. It does not judge how the slide looks.
   */
  async describeDeck(buffer: Buffer): Promise<string> {
    const { zip, slides } = await this.open(buffer);
    const described = [];
    for (const slide of slides) {
      const rels = await relationshipsOf(zip, slide.path);
      const layout = rels.find((rel) => rel.type === `${REL}slideLayout`);
      const notes = rels.find((rel) => rel.type === `${REL}notesSlide`);
      const texts = (xml: string) => descendants(parseXml(xml), 't').map((t) => textContent(xml, t));
      const xml = await readPart(zip, slide.path);
      described.push({
        sldId: slide.sldId,
        layout: layout ? child(parseXml(await readPart(zip, layout.target)), 'cSld')?.attrs.name ?? '' : null,
        notes: notes ? texts(await readPart(zip, notes.target)) : null,
        ids: descendants(parseXml(xml), 'cNvPr').map((node) => node.attrs.id),
        positions: descendants(parseXml(xml), 'xfrm').map((node) => node.children.map((part) => [part.name, part.attrs.x, part.attrs.y, part.attrs.cx, part.attrs.cy])),
        text: texts(xml),
      });
    }
    return JSON.stringify(described);
  }

  private async open(buffer: Buffer): Promise<Package> {
    const zip = await loadPptx(buffer);
    const presentationXml = await readPart(zip, PRESENTATION);
    const presentation = parseXml(presentationXml);
    const rels = new Map((await relationshipsOf(zip, PRESENTATION)).map((rel) => [rel.id, rel]));
    const slides = slideIdNodes(presentation).map((node) => {
      const rel = rels.get(relationshipId(node) ?? '');
      if (!rel || rel.type !== `${REL}slide` || !/^ppt\/slides\/[^/]+\.xml$/.test(rel.target) || !/^\d+$/.test(node.attrs.id ?? '')) {
        throw unsupported('This deck has an unresolved slide reference.');
      }
      return { sldId: node.attrs.id, path: rel.target, node };
    });
    const size = child(presentation, 'sldSz');
    return { zip, presentationXml, presentation, slides, size: { width: Number(size?.attrs.cx), height: Number(size?.attrs.cy) } };
  }

  private assertEditable(pkg: Package, contentTypes: string): void {
    const paths = Object.keys(pkg.zip.files);
    if (paths.some((path) => /vbaProject/i.test(path)) || !contentTypes.includes(MAIN_TYPE)) {
      throw unsupported('Only standard .pptx decks without macros can be edited.');
    }
    if (paths.some((path) => path.startsWith('_xmlsignatures/'))) {
      throw unsupported('This deck is digitally signed, and editing it would break the signature.');
    }
    if (!pkg.presentationXml.includes(NS_P) || !supportsPackageRoot(contentTypes, 'Types', PACKAGE_CONTENT_TYPES_NS)) {
      throw unsupported('This deck has a structure the bot cannot edit safely. Edit it in PowerPoint.');
    }
  }

  private slide(pkg: Package, sldId: string): { slide: Slide; number: number } {
    const index = pkg.slides.findIndex((slide) => slide.sldId === sldId);
    if (index === -1) throw new PptxEditError('TARGET_NOT_FOUND', 'That slide is not in the deck. Use an sldId from the latest read.');
    return { slide: pkg.slides[index], number: index + 1 };
  }

  private async revise(pkg: Package, input: EditPptxInput) {
    const { slide, number } = this.slide(pkg, input.slideId!);
    const xml = await readPart(pkg.zip, slide.path);
    const root = parseXml(xml);
    const shapes = textShapes(at(root, 'cSld', 'spTree'));
    const allIds = descendants(root, 'cNvPr').map((node) => node.attrs.id);
    const names = new Set<string>();

    // Every change is planned against the original slide, so all are made or none are, and one
    // change can never match text that another change wrote.
    const splices = input.changes!.flatMap(({ shapeId, before, after }) => {
      const matches = shapes.filter((shape) => at(shape, 'nvSpPr', 'cNvPr')?.attrs.id === shapeId);
      if (!matches.length) {
        throw new PptxEditError('TARGET_NOT_FOUND', 'That shape is not on the slide, or is not a text box. Tables, charts, SmartArt and images must be edited in PowerPoint.');
      }
      if (matches.length > 1 || allIds.filter((item) => item === shapeId).length > 1) {
        throw unsupported('Two items on that slide share an ID, so the bot cannot tell them apart.');
      }
      const placeholder = at(matches[0], 'nvSpPr', 'nvPr', 'ph')?.attrs.type;
      names.add(placeholder === 'title' || placeholder === 'ctrTitle' ? 'Title' : `Shape ${shapeId}`);
      return planChange(xml, matches[0], before, after);
    });
    const ordered = [...splices].sort((a, b) => a.start - b.start);
    if (ordered.some((splice, i) => i > 0 && (splice.start < ordered[i - 1].end || splice.start === ordered[i - 1].start))) {
      throw unsupported('Two changes affect the same piece of text. Combine them into one change.');
    }
    pkg.zip.file(slide.path, applySplices(xml, splices));
    return { slideId: slide.sldId, label: `Slide ${number} › ${[...names].join(', ')}`, changed: [slide.path], added: [] as string[] };
  }

  /** Layouts with one title, and room for the text box and the source. */
  private async layouts(pkg: Package): Promise<Layout[]> {
    const { zip, presentation, size } = pkg;
    if (!(size.width > 0) || !(size.height > 0)) return [];
    const box = this.textBox(size);
    const masters = (await relationshipsOf(zip, PRESENTATION)).filter((rel) => rel.type === `${REL}slideMaster`);
    const layouts: Layout[] = [];
    for (const entry of child(presentation, 'sldMasterIdLst')?.children ?? []) {
      const master = masters.find((rel) => rel.id === relationshipId(entry));
      if (!master) continue;
      const rels = await relationshipsOf(zip, master.target);
      for (const listed of child(parseXml(await readPart(zip, master.target)), 'sldLayoutIdLst')?.children ?? []) {
        const path = rels.find((rel) => rel.id === relationshipId(listed) && rel.type === `${REL}slideLayout`)?.target;
        if (!path || !/^ppt\/slideLayouts\/[\w-]+\.xml$/.test(path)) continue;
        const cSld = child(parseXml(await readPart(zip, path)), 'cSld');
        const placeholders = textShapes(child(cSld, 'spTree')).flatMap((shape): Placeholder[] => {
          const ph = at(shape, 'nvSpPr', 'nvPr', 'ph');
          return ph ? [{ type: ph.attrs.type ?? 'obj', idx: ph.attrs.idx, box: boxOf(shape) }] : [];
        });
        const footer = placeholders.filter((item) => item.box && item.box.y >= size.height * FOOTER_TOP);
        const isPageSized = (item: Placeholder) => item.box!.width < size.width * PAGE_NUMBER_WIDTH;
        const sources = footer.filter((item) => item.type === 'body' && item.idx && !isPageSized(item));
        const page = footer.find((item) => item.type === 'sldNum') ?? footer.find((item) => item.type === 'body' && item.idx && isPageSized(item));
        // Two possible source placeholders would mean guessing between them.
        if (placeholders.filter((item) => item.type === 'title').length !== 1 || sources.length > 1) continue;
        const [source] = sources;
        const sourceBox = this.sourceBox(size, source, page);
        const clear = (area: Box, ...own: (Placeholder | undefined)[]) =>
          placeholders.every((item) => !item.box || own.includes(item) || !overlaps(item.box, area));
        if (!clear(box) || (!source && !clear(sourceBox, page))) continue;
        layouts.push({ id: posix.basename(path, '.xml'), path, name: decodeXmlText(cSld?.attrs.name ?? ''), source, sourceBox, page });
      }
    }
    return layouts;
  }

  private textBox(size: { width: number; height: number }): Box {
    const { x, y, width, height } = EXPLORATORY_SLIDE.box;
    return {
      x: Math.round(size.width * x), y: Math.round(size.height * y),
      width: Math.round(size.width * width), height: Math.round(size.height * height),
    };
  }

  /** The layout's source placeholder, or the default spot, widened up to the page number so a source fits on one line. */
  private sourceBox(size: { width: number; height: number }, source?: Placeholder, page?: Placeholder): Box {
    const spot = EXPLORATORY_SLIDE.source;
    const start = source?.box ?? {
      x: Math.round(size.width * spot.x), y: Math.round(size.height * spot.y), width: 0, height: Math.round(size.height * spot.height),
    };
    const limit = page?.box && page.box.x > start.x ? page.box.x : size.width * 0.95;
    return { ...start, width: Math.max(start.width, Math.round(limit - start.x)) };
  }

  private async add(pkg: Package, input: EditPptxInput) {
    const { zip, presentation, presentationXml, slides } = pkg;
    const { slide: previous, number } = this.slide(pkg, input.afterSlideId!);
    const layout = (await this.layouts(pkg)).find((item) => item.id === input.layoutId);
    if (!layout) throw new PptxEditError('TARGET_NOT_FOUND', 'That layout cannot be used for a new slide. Use a layoutId from the latest read.');
    if (slides.length >= MAX_SLIDES) throw unsupported(`Decks are limited to ${MAX_SLIDES} slides.`);

    const presentationRels = await readPart(zip, PRESENTATION_RELS);
    if (!supportsPackageRoot(presentationRels, 'Relationships', PACKAGE_RELATIONSHIPS_NS)) {
      throw unsupported('This deck has a structure the bot cannot edit safely. Edit it in PowerPoint.');
    }

    const sldId = String(Math.max(255, ...slides.map((slide) => Number(slide.sldId))) + 1);
    if (Number(sldId) > MAX_SLIDE_ID) throw unsupported('This deck has no slide IDs left.');
    // Orphaned parts keep their number, and part names are case-insensitive.
    const taken = Object.keys(zip.files).map((path) => Number(/^ppt\/slides\/(?:_rels\/)?slide(\d+)\.xml/i.exec(path)?.[1] ?? 0));
    const path = `ppt/slides/slide${Math.max(0, ...taken) + 1}.xml`;
    const relId = getNextRelId();

    // The new entry is written like the one before it, so it uses the prefixes this file declares.
    const relName = Object.keys(previous.node.attrs).find((name) => name.endsWith(':id') && !name.startsWith('xmlns'))!;
    const splices: Splice[] = [
      { start: previous.node.end, end: previous.node.end, text: `<${previous.node.qname} id="${sldId}" ${relName}="${relId}"/>` },
    ];
    const sections = descendants(presentation, 'sectionLst');
    if (sections.length) {
      const entries = sections.flatMap((list) => descendants(list, 'sldId')).filter((node) => node.attrs.id === previous.sldId);
      if (entries.length !== 1) throw unsupported('This deck’s section list does not match its slides.');
      splices.push({ start: entries[0].end, end: entries[0].end, text: `<${entries[0].qname} id="${sldId}"/>` });
    }

    zip.file(PRESENTATION, applySplices(presentationXml, splices));
    zip.file(PRESENTATION_RELS, insertRelationship(presentationRels, relId, `${REL}slide`, `slides/${posix.basename(path)}`));
    zip.file(CONTENT_TYPES, insertContentTypeOverride(await readPart(zip, CONTENT_TYPES), `/${path}`, SLIDE_TYPE));
    zip.file(path, this.newSlideXml(pkg, layout, input, number + 1));
    zip.file(relsPath(path), insertRelationship('', 'rId1', `${REL}slideLayout`, `../slideLayouts/${posix.basename(layout.path)}`));
    return {
      slideId: sldId,
      label: `New slide after slide ${number} › “${clip(layout.name)}” layout`,
      changed: [PRESENTATION, PRESENTATION_RELS, CONTENT_TYPES],
      added: [path, relsPath(path)],
    };
  }

  /** See EXPLORATORY_SLIDE. Position, font and color come from the layout except where that block says otherwise. */
  private newSlideXml(pkg: Package, layout: Layout, input: EditPptxInput, number: number): string {
    const style = EXPLORATORY_SLIDE;
    const pPr = (gap = '') => `<a:pPr ${style.paragraph}>${gap}<a:buNone/></a:pPr>`;
    const run = (text: string, size = '') => `<a:r><a:rPr lang="en-US"${size}/><a:t>${escapeXml(text)}</a:t></a:r>`;
    let shapeId = 1;
    const shape = (name: string, nonVisual: string, properties: string, body: string) => {
      shapeId++;
      // Creation IDs let review comments anchor to these shapes.
      return `<p:sp><p:nvSpPr><p:cNvPr id="${shapeId}" name="${name}"><a:extLst><a:ext uri="{FF2B5EF4-FFF2-40B4-BE49-F238E27FC236}">` +
        `<a16:creationId xmlns:a16="http://schemas.microsoft.com/office/drawing/2014/main" id="{${crypto.randomUUID().toUpperCase()}}"/>` +
        `</a:ext></a:extLst></p:cNvPr>${nonVisual}</p:nvSpPr>${properties}<p:txBody>${body}</p:txBody></p:sp>`;
    };
    const placeholder = (item: Placeholder) =>
      `<p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="${escapeXml(decodeXmlText(item.type))}"${item.idx ? ` idx="${escapeXml(decodeXmlText(item.idx))}"` : ''}/></p:nvPr>`;
    const xfrm = (b: Box) => `<a:xfrm><a:off x="${b.x}" y="${b.y}"/><a:ext cx="${b.width}" cy="${b.height}"/></a:xfrm>`;

    const box = this.textBox(pkg.size);
    const textBox = '<p:cNvSpPr txBox="1"/><p:nvPr/>';
    const textBoxProperties = (b: Box) => `<p:spPr>${xfrm(b)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>`;
    const textBoxBody = '<a:bodyPr wrap="square" anchor="t"><a:noAutofit/></a:bodyPr><a:lstStyle/>';
    const source = sourceLine(input.source!);

    const shapes = [
      shape('Title', placeholder({ type: 'title' }), '<p:spPr/>', `<a:bodyPr/><a:lstStyle/><a:p>${run(input.title!)}</a:p>`),
      shape('Finding', textBox, textBoxProperties(box),
        `${textBoxBody}${input.text!.map((text) =>
          `<a:p>${pPr(`<a:spcAft><a:spcPts val="${style.paragraphGap}"/></a:spcAft>`)}${run(text, ` sz="${style.textSize}"`)}</a:p>`).join('')}`),
      layout.source
        ? shape('Source', placeholder(layout.source), `<p:spPr>${xfrm(layout.sourceBox)}</p:spPr>`,
          `<a:bodyPr/><a:lstStyle/><a:p>${pPr()}${run(source)}</a:p>`)
        : shape('Source', textBox, textBoxProperties(layout.sourceBox),
          `${textBoxBody}<a:p>${pPr()}${run(source, ` sz="${style.sourceSize}"`)}</a:p>`),
      ...(layout.page ? [shape('Slide Number', placeholder(layout.page), '<p:spPr/>',
        `<a:bodyPr/><a:lstStyle/><a:p>${pPr()}<a:fld id="{${crypto.randomUUID().toUpperCase()}}" type="slidenum"><a:rPr lang="en-US"/><a:t>${number}</a:t></a:fld></a:p>`)] : []),
    ];
    const creationId = 1 + (crypto.getRandomValues(new Uint32Array(1))[0] % 4294967294);
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      `<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:cSld><p:spTree>` +
      '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
      '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>' +
      `${shapes.join('')}</p:spTree>` +
      '<p:extLst><p:ext uri="{BB962C8B-B14F-4D97-AF65-F5344CB8AC3E}">' +
      `<p14:creationId xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" val="${creationId}"/></p:ext></p:extLst>` +
      '</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>';
  }

  /** Compares the new file with the original: only the named parts may differ, and the new references must resolve. */
  private async assertOnlyChanged(before: Buffer, after: Buffer, changed: string[], added: string[]): Promise<void> {
    const [original, result] = [await loadPptx(before), await loadPptx(after)];
    const files = (zip: any) => Object.keys(zip.files).filter((path) => !zip.files[path].dir);
    const expected = [...files(original), ...added].sort();
    if (JSON.stringify(files(result).sort()) !== JSON.stringify(expected)) throw new Error('Unexpected parts in the edited deck.');
    for (const path of files(original)) {
      if (changed.includes(path)) continue;
      const [a, b]: Buffer[] = await Promise.all([original.file(path).async('nodebuffer'), result.file(path).async('nodebuffer')]);
      if (!a.equals(b)) throw new Error('An unrelated part changed.');
    }
    for (const part of [PRESENTATION, ...added.filter((path) => path.endsWith('.xml'))]) {
      for (const rel of await relationshipsOf(result, part)) {
        if (!result.file(rel.target)) throw new Error('The edited deck has a broken reference.');
      }
    }
    const { slides } = await this.open(after);
    if (new Set(slides.map((slide) => slide.sldId)).size !== slides.length || new Set(slides.map((slide) => slide.path)).size !== slides.length) {
      throw new Error('The edited deck has duplicate slides.');
    }
  }
}
