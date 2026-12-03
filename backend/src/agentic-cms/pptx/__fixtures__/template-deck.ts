/* eslint-disable @typescript-eslint/no-explicit-any */
import * as JSZip from 'jszip';

// A small made-up deck with the same structure as the OTCR template: a cover title split across two
// runs, a title/subheading/source/page-number layout with no content area, and no creation IDs.
// None of its text or images come from a real deck.

const DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const MAIN = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS = `xmlns:a="${DRAWING}" xmlns:r="${REL}" xmlns:p="${MAIN}"`;
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const TYPE = 'application/vnd.openxmlformats-officedocument.presentationml';

export const run = (text: string, props = '<a:rPr lang="en-US"/>') => `<a:r>${props}<a:t>${text}</a:t></a:r>`;

/** A text shape. `ph` is the raw placeholder element, or empty for a plain text box. */
export const sp = (id: number, ph: string, paragraphs: string, box?: [number, number, number, number]) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Shape ${id}"/><p:cNvSpPr/><p:nvPr>${ph}</p:nvPr></p:nvSpPr><p:spPr>${
    box ? `<a:xfrm><a:off x="${box[0]}" y="${box[1]}"/><a:ext cx="${box[2]}" cy="${box[3]}"/></a:xfrm>` : ''
  }</p:spPr><p:txBody><a:bodyPr/><a:lstStyle/>${paragraphs}</p:txBody></p:sp>`;

const tree = (shapes: string) =>
  `<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes}</p:spTree>`;
const part = (root: string, name: string, shapes: string, extra = '') =>
  `${HEAD}<p:${root} ${NS}><p:cSld${name ? ` name="${name}"` : ''}>${tree(shapes)}</p:cSld>${extra}</p:${root}>`;
const rels = (...items: [string, string, string][]) =>
  `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items
    .map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`).join('')}</Relationships>`;

export const COVER_TITLE = `<a:p>${run('Sample ', '<a:rPr lang="en-US" dirty="0"/>')}${run('Workstream Title')}<a:endParaRPr/></a:p>`;

export interface TemplateDeckOptions {
  /** Shapes on the second slide (sldId 300). */
  shapes?: string;
  sections?: boolean;
  /** Extra or replacement parts. */
  parts?: Record<string, string>;
  /** Replaces text in a part after the deck is built. */
  replace?: { path: string; from: string; to: string }[];
}

/** Slides: 256 (cover) and 300 (content), in that order. */
export async function templateDeck(options: TemplateDeckOptions = {}): Promise<Buffer> {
  const zip = new (JSZip as any)();
  const sections = options.sections
    ? '<p:extLst><p:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}"><p14:sectionLst xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main">' +
      '<p14:section name="Start" id="{11111111-1111-1111-1111-111111111111}"><p14:sldIdLst><p14:sldId id="256"/></p14:sldIdLst></p14:section>' +
      '<p14:section name="Rest" id="{22222222-2222-2222-2222-222222222222}"><p14:sldIdLst><p14:sldId id="300"/></p14:sldIdLst></p14:section>' +
      '</p14:sectionLst></p:ext></p:extLst>'
    : '';
  const parts: Record<string, string> = {
    '[Content_Types].xml': `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      [['presentation', 'presentation.main'], ['slideMasters/slideMaster1', 'slideMaster'], ['slideLayouts/slideLayout1', 'slideLayout'],
        ['slideLayouts/slideLayout2', 'slideLayout'], ['slides/slide1', 'slide'], ['slides/slide2', 'slide']]
        .map(([name, type]) => `<Override PartName="/ppt/${name}.xml" ContentType="${TYPE}.${type}+xml"/>`).join('') + '</Types>',
    '_rels/.rels': rels(['rId1', 'officeDocument', 'ppt/presentation.xml']),
    'ppt/presentation.xml': `${HEAD}<p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>` +
      '<p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="300" r:id="rId3"/></p:sldIdLst>' +
      `<p:sldSz cx="12192000" cy="6858000"/>${sections}</p:presentation>`,
    'ppt/_rels/presentation.xml.rels': rels(
      ['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'], ['rId2', 'slide', 'slides/slide1.xml'], ['rId3', 'slide', 'slides/slide2.xml']),
    'ppt/slideMasters/slideMaster1.xml': part('sldMaster', '', '',
      '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/><p:sldLayoutId id="2147483650" r:id="rId2"/></p:sldLayoutIdLst>'),
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': rels(
      ['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'slideLayout', '../slideLayouts/slideLayout2.xml']),
    'ppt/slideLayouts/slideLayout1.xml': part('sldLayout', 'Title Slide',
      sp(2, '<p:ph type="ctrTitle"/>', '<a:p/>', [4368800, 5486400, 7518400, 1066800])),
    'ppt/slideLayouts/slideLayout2.xml': part('sldLayout', 'Title &amp; Content',
      sp(2, '<p:ph type="title"/>', '<a:p/>', [115628, -1, 10413999, 733379]) +
      sp(3, '<p:ph type="body" idx="1"/>', '<a:p/>', [25661, 856084, 11914886, 406400]) +
      sp(4, '<p:ph type="body" idx="2"/>', '<a:p/>', [27273, 6467650, 4051300, 352425]) +
      sp(5, '<p:ph type="body" idx="3"/>', '<a:p/>', [11638722, 6464632, 546429, 393368])),
    'ppt/slides/slide1.xml': part('sld', '', sp(49, '<p:ph type="ctrTitle"/>', COVER_TITLE)),
    'ppt/slides/_rels/slide1.xml.rels': rels(['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml']),
    'ppt/slides/slide2.xml': part('sld', '', options.shapes ??
      sp(2, '<p:ph type="title"/>', `<a:p>${run('Old title')}</a:p>`) + sp(3, '', `<a:p>${run('First point')}</a:p><a:p>${run('Second point')}</a:p>`)),
    'ppt/slides/_rels/slide2.xml.rels': rels(['rId1', 'slideLayout', '../slideLayouts/slideLayout2.xml']),
    ...options.parts,
  };
  for (const { path, from, to } of options.replace ?? []) {
    if (!parts[path]?.includes(from)) throw new Error(`Fixture text not found in ${path}`);
    parts[path] = parts[path].replace(from, to);
  }
  for (const [path, content] of Object.entries(parts)) zip.file(path, content);
  return zip.generateAsync({ type: 'nodebuffer' });
}

/** Every file in the package, by path. */
export async function partsOf(buffer: Buffer): Promise<Record<string, string>> {
  const zip = await (JSZip as any).loadAsync(buffer);
  const entries = Object.values(zip.files).filter((file: any) => !file.dir) as any[];
  return Object.fromEntries(await Promise.all(entries.map(async (file) => [file.name, await file.async('string')])));
}
