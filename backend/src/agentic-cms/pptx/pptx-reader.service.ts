/* eslint-disable @typescript-eslint/no-explicit-any */
import { Injectable, Logger } from '@nestjs/common';
import { posix } from 'node:path';
import * as JSZip from 'jszip';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import type { DeckContent, ShapeInfo, SlideContent } from './pptx.types';

export async function loadPptx(buffer: Buffer): Promise<any> {
  if (buffer.length > 25 * 1024 * 1024) throw new Error('PPTX exceeds the 25 MB review limit.');
  const zip = await (JSZip as any).loadAsync(buffer);
  const files: any[] = Object.values(zip.files).filter((file: any) => !file.dir);
  if (files.length > 2000) throw new Error('PPTX contains too many parts.');
  let total = 0;
  for (const file of files) {
    // ponytail: JSZip exposes central-directory sizes through _data; fail closed if its shape changes.
    const size = file._data?.uncompressedSize;
    if (!Number.isSafeInteger(size) || size < 0 || size > 50 * 1024 * 1024 ||
        (/\.(xml|rels)$/.test(file.name) && size > 2 * 1024 * 1024)) throw new Error('PPTX part exceeds review limits.');
    total += size;
  }
  if (total > 100 * 1024 * 1024) throw new Error('PPTX expanded content exceeds review limits.');
  let expanded = 0;
  for (const file of files) {
    const isXml = /\.(xml|rels)$/.test(file.name);
    const limit = (isXml ? 2 : 50) * 1024 * 1024;
    const content = await new Promise<Buffer>((resolve, reject) => {
      const stream = file.nodeStream('nodebuffer');
      const chunks: Buffer[] = [];
      let size = 0;
      stream.on('data', (chunk: Buffer) => {
        size += chunk.length;
        expanded += chunk.length;
        if (size > limit || expanded > 100 * 1024 * 1024) {
          stream.destroy(new Error('PPTX expanded content exceeds review limits.'));
          return;
        }
        chunks.push(chunk);
      });
      stream.on('error', reject);
      stream.on('end', () => resolve(Buffer.concat(chunks, size)));
    });
    if (isXml) {
      const xml = content.toString('utf8');
      if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) {
        throw new Error('PPTX contains unsupported or invalid XML.');
      }
    }
    zip.file(file.name, content);
  }
  return zip;
}

const SLIDE_REL_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide';
const NOTES_REL_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide';

function makeParser() {
  return new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    removeNSPrefix: true,
    isArray: (name) =>
      ['Relationship', 'sldId', 'sp', 'pic', 'graphicFrame', 'grpSp', 'cxnSp', 'p', 'r', 'ext', 'br'].includes(name),
    parseAttributeValue: false,
    parseTagValue: false,
    processEntities: false,
    // Text boxes come back as raw XML so getText can read runs and breaks in the order they were written.
    stopNodes: ['*.txBody'],
  });
}

/**
 * Decodes the references XML allows in text: the five named ones and numeric ones. Anything else is
 * left as written. One pass, so "&amp;lt;" becomes "&lt;" and not "<". A number that is not a valid
 * character becomes U+FFFD instead of failing the read.
 */
export function decodeXmlText(text: string): string {
  return text.replace(/&(?:#([0-9]{1,8})|#x([0-9a-fA-F]{1,8})|(lt|gt|quot|apos|amp));/g, (_, dec, hex, name) => {
    if (name) return { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[name as string]!;
    const code = hex ? Number.parseInt(hex, 16) : Number.parseInt(dec, 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '\uFFFD';
  });
}

const TAG = /<(\/?)(?:[\w.-]+:)?([\w.-]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
const T_CLOSE = /<\/(?:[\w.-]+:)?t\s*>/g;

/**
 * The text of one text box, a string per paragraph. Runs are joined exactly as written, so spaces
 * at a run boundary survive, and a soft break (a:br) becomes a newline where it stands.
 */
function getText(txBody: unknown): string[] {
  if (typeof txBody !== 'string') return [];
  const xml = txBody.replace(/<!--[\s\S]*?-->/g, '');
  const paragraphs: string[] = [];
  let current = '';
  const tag = new RegExp(TAG.source, 'g');
  for (let match = tag.exec(xml); match; match = tag.exec(xml)) {
    const [, closing, name, , selfClosing] = match;
    if (name === 'p') {
      if (closing) { paragraphs.push(current); current = ''; }
    } else if (name === 'br' && !closing) {
      current += '\n';
    } else if (name === 't' && !closing && !selfClosing) {
      T_CLOSE.lastIndex = tag.lastIndex;
      const end = T_CLOSE.exec(xml);
      if (!end) break;
      current += xml.slice(tag.lastIndex, end.index).split(/(<!\[CDATA\[[\s\S]*?\]\]>)/)
        .map((part) => (part.startsWith('<![CDATA[') ? part.slice(9, -3) : decodeXmlText(part))).join('');
      tag.lastIndex = end.index + end[0].length;
    }
  }
  if (current) paragraphs.push(current);
  return paragraphs.filter((paragraph) => paragraph.trim());
}

function findCreationId(extLst: any): string | undefined {
  if (!extLst) return undefined;
  const exts: any[] = Array.isArray(extLst.ext) ? extLst.ext : extLst.ext ? [extLst.ext] : [];
  for (const ext of exts) {
    if (ext.creationId) {
      const val = ext.creationId['@_val'] ?? ext.creationId['@_id'];
      if (val) return val;
    }
  }
  return undefined;
}

function shapeType(sp: any): ShapeInfo['type'] {
  const phType = sp.nvSpPr?.nvPr?.ph?.['@_type'];
  if (phType === 'title' || phType === 'ctrTitle') return 'title';
  if (phType === 'body' || phType === 'subTitle' || sp.nvSpPr?.nvPr?.ph) return 'body';
  return 'other';
}

function parseShapes(spTree: any): ShapeInfo[] {
  if (!spTree) return [];
  const shapes: ShapeInfo[] = [];

  const spList: any[] = Array.isArray(spTree.sp) ? spTree.sp : spTree.sp ? [spTree.sp] : [];
  for (const sp of spList) {
    const cNvPr = sp.nvSpPr?.cNvPr;
    const spId = String(cNvPr?.['@_id'] ?? '');
    const name = String(cNvPr?.['@_name'] ?? '');
    // a16:creationId lives in p:nvSpPr/p:cNvPr/a:extLst.
    const creationId = findCreationId(cNvPr?.extLst) ?? findCreationId(sp.extLst);
    const textLines = getText(sp.txBody);
    shapes.push({
      spId,
      name,
      type: shapeType(sp),
      hasCreationId: !!creationId,
      creationId,
      text: textLines.join('\n'),
    });
  }

  const pics: any[] = Array.isArray(spTree.pic) ? spTree.pic : spTree.pic ? [spTree.pic] : [];
  for (const pic of pics) {
    const cNvPr = pic.nvPicPr?.cNvPr;
    const spId = String(cNvPr?.['@_id'] ?? '');
    const name = String(cNvPr?.['@_name'] ?? '');
    shapes.push({ spId, name, type: 'picture', hasCreationId: false, text: '' });
  }

  const frames: any[] = Array.isArray(spTree.graphicFrame) ? spTree.graphicFrame : spTree.graphicFrame ? [spTree.graphicFrame] : [];
  for (const frame of frames) {
    const cNvPr = frame.nvGraphicFramePr?.cNvPr;
    const spId = String(cNvPr?.['@_id'] ?? '');
    const name = String(cNvPr?.['@_name'] ?? '');
    const graphicType = frame.graphic?.graphicData?.['@_uri'] ?? '';
    const type = graphicType.includes('chart') ? 'chart' : graphicType.includes('table') ? 'table' : 'other';
    // Table cell text is surfaced in `text` so the withheld-marker check sees it (not just titles/body).
    const text = type === 'table' ? getTableText(frame) : '';
    // removeNSPrefix turns the chart frame's r:id into '@_id'.
    const chartRelId = type === 'chart' ? String(frame.graphic?.graphicData?.chart?.['@_id'] ?? '') || undefined : undefined;
    shapes.push({ spId, name, type, hasCreationId: false, text, ...(chartRelId ? { chartRelId } : {}) });
  }

  const groups = Array.isArray(spTree.grpSp) ? spTree.grpSp : spTree.grpSp ? [spTree.grpSp] : [];
  for (const group of groups) shapes.push(...parseShapes(group));
  return shapes;
}

/** Collects cell text from an a:tbl (all tc[]→txBody→a:t[]). */
function getTableText(frame: any): string {
  const tbl = frame?.graphic?.graphicData?.tbl;
  if (!tbl) return '';
  const rows: any[] = Array.isArray(tbl.tr) ? tbl.tr : tbl.tr ? [tbl.tr] : [];
  const lines: string[] = [];
  for (const row of rows) {
    const cells: any[] = Array.isArray(row.tc) ? row.tc : row.tc ? [row.tc] : [];
    for (const cell of cells) {
      const text = getText(cell.txBody).join('\n').trim();
      if (text) lines.push(text);
    }
  }
  return lines.join('\n');
}

/** Wraps a single node-or-array in an array so callers can iterate uniformly. */
function asArray(value: any): any[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/** Order cache points by their @_idx attribute (string compare is fine for typical indices). */
function orderPoints(points: any[]): any[] {
  return [...points].sort((a, b) => String(a?.['@_idx'] ?? '').localeCompare(String(b?.['@_idx'] ?? ''), 'en', { numeric: true }));
}

/**
 * Reads the text of a leaf value node (c:v, c:f, etc). With parseTagValue:false and no isArray
 * entry for these tags, fast-xml-parser can hand back either the raw string or an object whose
 * "#text" holds it (when the node also carries attributes), or an array of either. Flatten all of
 * those into a single trimmed string.
 */
function nodeText(node: any): string {
  if (node === undefined || node === null) return '';
  if (typeof node === 'string') return node.trim();
  if (typeof node === 'number' || typeof node === 'boolean') return String(node);
  if (Array.isArray(node)) {
    for (const item of node) {
      const s = nodeText(item);
      if (s) return s;
    }
    return '';
  }
  if (typeof node === 'object') {
    if (node['#text'] !== undefined) return nodeText(node['#text']);
    if (node.v !== undefined) return nodeText(node.v);
  }
  return '';
}

/** Normalises cache pt nodes to {idx, v} entries: idx from @_idx when a finite 0..9999 integer, else array position; sorted and de-duplicated. */
function indexedPoints(pt: any): { idx: number; pt: any }[] {
  const raw = pt === undefined || pt === null ? [] : asArray(pt);
  const seen = new Set<number>();
  const out: { idx: number; pt: any }[] = [];
  raw.forEach((point: any, position: number) => {
    const parsed = Number(point?.['@_idx']);
    const idx = Number.isInteger(parsed) && parsed >= 0 && parsed <= 9999 ? parsed : position;
    if (seen.has(idx)) return;
    seen.add(idx);
    out.push({ idx, pt: point });
  });
  out.sort((a, b) => a.idx - b.idx);
  return out;
}

/** Reads pt/v text out of a strCache or numCache node, ordered by idx. */
function cacheValues(cache: any): string[] {
  if (!cache) return [];
  const points = orderPoints(asArray(cache.pt));
  const out: string[] = [];
  for (const pt of points) {
    const s = nodeText(pt?.v);
    if (s) out.push(s);
  }
  return out;
}

/** Value of ser.tx: from strRef.strCache pt v, or from tx.v (literal). */
function seriesName(tx: any): string {
  if (!tx) return '';
  const fromCache = cacheValues(tx.strRef?.strCache);
  if (fromCache.length) return fromCache.join(' ');
  return nodeText(tx.v);
}

/** Concatenates all a:t text under chartSpace.chart.title (rich text in title.tx.rich). */
function chartTitle(chart: any): string {
  const title = chart?.title;
  if (!title) return '';
  const parts: string[] = [];
  const walk = (node: any): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const item of node) walk(item); return; }
    if (node.t !== undefined) {
      for (const t of asArray(node.t)) {
        const v = nodeText(t);
        if (v) parts.push(v);
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 't') continue;
      if (value && typeof value === 'object') walk(value);
    }
  };
  walk(title);
  return parts.join(' ').trim();
}

const CHART_TYPES = ['barChart', 'lineChart', 'pieChart', 'areaChart', 'scatterChart', 'doughnutChart', 'bar3DChart', 'line3DChart', 'pie3DChart'];

/** Reads series list from a chart-type node, whether it parsed as one node or an array. */
function chartSeries(chartType: any): any[] {
  return asArray(chartType?.ser);
}

/**
 * Builds the compact plain-text summary that the review model will read in place of the chart frame.
 * Returns '' when there is nothing worth reporting. Never throws.
 */
function summarizeChart(chartSpace: any): string {
  const chart = chartSpace?.chart;
  if (!chart) return '';
  const plotArea = chart.plotArea;
  if (!plotArea) return '';

  const lines: string[] = [];

  const title = chartTitle(chart);
  if (title) lines.push(`Chart: ${title}`);

  // Gather all series across every chart type inside the plot area.
  const seriesList: any[] = [];
  for (const chartTypeName of CHART_TYPES) {
    for (const chartType of asArray(plotArea[chartTypeName])) {
      for (const ser of chartSeries(chartType)) seriesList.push({ chartTypeName, ser });
    }
  }

  // Categories are read from the first series and indexed by pt @_idx so sparse points keep their slot.
  const categoryByIndex = new Map<number, string>();
  let categoryLine = '';
  const isScatter = seriesList.some((entry) => entry.chartTypeName === 'scatterChart');
  if (seriesList.length && !isScatter) {
    const firstSer = seriesList[0].ser;
    const catNode = firstSer?.cat;
    const catPoints = indexedPoints(catNode?.strRef?.strCache?.pt ?? catNode?.numRef?.numCache?.pt ?? catNode?.strLit?.pt ?? catNode?.numLit?.pt ?? catNode?.strCache?.pt ?? catNode?.numCache?.pt).slice(0, 200);
    if (catPoints.length) {
      for (const { idx, pt } of catPoints) {
        const s = nodeText(pt?.v);
        if (s) categoryByIndex.set(idx, s);
      }
      const catIdxOrder = [...categoryByIndex.keys()].sort((a, b) => a - b);
      categoryLine = `Categories: ${catIdxOrder.map((idx) => categoryByIndex.get(idx)).join(', ')}`;
      if (categoryLine.length > 600) categoryLine = `${categoryLine.slice(0, 597)}, ...`;
    }
  }

  for (const { chartTypeName, ser } of seriesList.slice(0, 20)) {
    const name = seriesName(ser?.tx);
    const label = name ? `Series ${name}` : 'Series';
    if (chartTypeName === 'scatterChart') {
      // Each scatter series pairs its own xVal and yVal points by idx; no shared categories.
      const xPoints = indexedPoints(ser?.xVal?.numRef?.numCache?.pt ?? ser?.xVal?.strRef?.strCache?.pt ?? ser?.xVal?.numLit?.pt ?? ser?.xVal?.strLit?.pt ?? ser?.xVal?.numCache?.pt ?? ser?.xVal?.strCache?.pt);
      const yPoints = indexedPoints(ser?.yVal?.numRef?.numCache?.pt ?? ser?.yVal?.strRef?.strCache?.pt ?? ser?.yVal?.numLit?.pt ?? ser?.yVal?.strLit?.pt ?? ser?.yVal?.numCache?.pt ?? ser?.yVal?.strCache?.pt);
      const pairIdx = [...new Set([...xPoints.map((p) => p.idx), ...yPoints.map((p) => p.idx)])].sort((a, b) => a - b).slice(0, 200);
      if (!pairIdx.length) {
        lines.push(label);
        continue;
      }
      const xByIdx = new Map<number, any>();
      for (const { idx, pt } of xPoints) xByIdx.set(idx, pt);
      const yByIdx = new Map<number, any>();
      for (const { idx, pt } of yPoints) yByIdx.set(idx, pt);
      const pairs = pairIdx.map((idx) => `(${xByIdx.has(idx) ? nodeText(xByIdx.get(idx)?.v) : ''}, ${yByIdx.has(idx) ? nodeText(yByIdx.get(idx)?.v) : ''})`);
      lines.push(`${label}: ${pairs.join(', ')}`);
      continue;
    }
    // Non-scatter charts carry values under val; cap by points actually present, not category indexes.
    const valueNode = ser?.val;
    const valuePoints = indexedPoints(valueNode?.numRef?.numCache?.pt ?? valueNode?.strRef?.strCache?.pt ?? valueNode?.numLit?.pt ?? valueNode?.strLit?.pt ?? valueNode?.numCache?.pt ?? valueNode?.strCache?.pt).slice(0, 200);
    if (!valuePoints.length) {
      lines.push(label);
      continue;
    }
    const byIdx = new Map<number, any>();
    for (const { idx, pt } of valuePoints) byIdx.set(idx, pt);
    if (valuePoints.length < categoryByIndex.size) {
      // Sparse series: print only its own points so values are never lost among many categories.
      const orderedIdx = valuePoints.map((p) => p.idx).sort((a, b) => a - b).slice(0, 200);
      const pairs = orderedIdx.map((idx) => {
        const ptLabel = categoryByIndex.get(idx) ?? String(idx);
        return `${ptLabel}=${nodeText(byIdx.get(idx)?.v)}`;
      });
      lines.push(`${label}: ${pairs.join(', ')}`);
      continue;
    }
    const idxOrder = [...new Set([...categoryByIndex.keys(), ...valuePoints.map((p) => p.idx)])].sort((a, b) => a - b).slice(0, 200);
    const ordered = idxOrder.map((idx) => (byIdx.has(idx) ? nodeText(byIdx.get(idx)?.v) : ''));
    lines.push(`${label}: ${ordered.join(', ')}`);
  }

  // Order: Chart, Series..., Categories, Axis titles — so the cap truncates axis titles first.
  if (categoryLine) lines.push(categoryLine);

  const axisTitles: string[] = [];
  for (const axisName of ['catAx', 'valAx']) {
    for (const axis of asArray(plotArea[axisName])) {
      const axisTitle = chartTitle({ title: axis?.title });
      if (axisTitle) axisTitles.push(axisTitle);
    }
  }
  lines.push(axisTitles.length ? `Axis titles: ${axisTitles.join(', ')}` : 'Axis titles: none');

  if (!lines.length) return '';
  const summary = lines.join('\n');
  return summary.length > 1500 ? summary.slice(0, 1500) : summary;
}

@Injectable()
export class PptxReaderService {
  private readonly log = new Logger(PptxReaderService.name);

  async extractDeck(buffer: Buffer): Promise<DeckContent> {
    const zip = await loadPptx(buffer);
    const parser = makeParser();

    const presXml = await zip.file('ppt/presentation.xml')?.async('string');
    if (!presXml) throw new Error('Not a valid PPTX: missing ppt/presentation.xml');
    if (/<!DOCTYPE|<!ENTITY/i.test(presXml)) throw new Error('PPTX XML entities are unsupported.');

    const presRelsXml = await zip.file('ppt/_rels/presentation.xml.rels')?.async('string');
    if (!presRelsXml) throw new Error('Not a valid PPTX: missing ppt/_rels/presentation.xml.rels');
    const presRels = parser.parse(presRelsXml);
    const relationships: any[] = presRels?.Relationships?.Relationship ?? [];

    const slideRelMap = new Map<string, string>();
    for (const rel of relationships) {
      if (rel['@_Type'] === SLIDE_REL_TYPE) {
        slideRelMap.set(rel['@_Id'], rel['@_Target']);
      }
    }

    // Preserve the distinct numeric id and namespaced relationship id, regardless of attribute order.
    const idParser = new XMLParser({ ignoreAttributes: false, parseAttributeValue: false, processEntities: false });
    const sldIds = [...presXml.matchAll(/<(?:[A-Za-z_][\w.-]*:)?sldId\b[^>]*\/?>/g)].map(([tag]) => {
      const parsed = Object.values(idParser.parse(tag.replace(/\/?>$/, '/>')))[0] as Record<string, string>;
      return { id: parsed['@_id'], rel: Object.entries(parsed).find(([key]) => key.startsWith('@_') && key.endsWith(':id'))?.[1] };
    });
    if (sldIds.length > 200) throw new Error('PPTX exceeds the 200 slide review limit.');

    const slides: SlideContent[] = [];
    for (let i = 0; i < sldIds.length; i++) {
      const sldIdEntry = sldIds[i];
      const rId = sldIdEntry.rel;
      const sldId = sldIdEntry.id;
      const target = slideRelMap.get(rId);
      if (!target || !/^\d+$/.test(sldId ?? '')) throw new Error('PPTX has an unresolved slide reference.');
      const fullPath = posix.normalize(target.startsWith('/') ? target.slice(1) : posix.join('ppt', target));
      if (!fullPath.startsWith('ppt/slides/') || fullPath.includes('..')) throw new Error('PPTX slide target is unsupported.');
      const normalizedTarget = fullPath.slice(4);
      const slideXml = await zip.file(fullPath)?.async('string');
      if (!slideXml) throw new Error('PPTX slide part is missing.');
      if (/<!DOCTYPE|<!ENTITY/i.test(slideXml)) throw new Error('PPTX XML entities are unsupported.');

      // A slide is hidden when its root <p:sld> carries show="0"; other values mean visible.
      const rootTag = slideXml.match(/<(?:[A-Za-z_][\w.-]*:)?sld\b[^>]*>/)?.[0] ?? '';
      const hidden = /\bshow\s*=\s*(?:"(?:0|false)"|'(?:0|false)'|0\b|false\b)/i.test(rootTag);

      const slideDoc = parser.parse(slideXml);
      const sld = slideDoc?.sld ?? slideDoc?.wksp ?? slideDoc;
      const spTree = sld?.cSld?.spTree;
      const shapes = parseShapes(spTree);

      if (shapes.some((s) => s.type === 'chart')) {
        await this.fillChartText(zip, parser, normalizedTarget, shapes);
      }

      const title = shapes.find((s) => s.type === 'title')?.text ?? '';
      const bodyText = shapes.filter((s) => s.type === 'body').map((s) => s.text).filter(Boolean);
      // PowerPoint writes p14:creationId under p:cSld/p:extLst.
      const slideCreationId = findCreationId(sld?.cSld?.extLst) ?? findCreationId(sld?.extLst);

      const speakerNotes = await this.extractNotes(zip, parser, normalizedTarget);

      slides.push({
        index: i + 1,
        sldId,
        slideFile: normalizedTarget,
        creationId: slideCreationId,
        hidden,
        title,
        bodyText,
        speakerNotes,
        shapes,
      });
    }

    return { slides, slideCount: slides.length };
  }

  /**
   * For each chart shape on the slide, loads its chart part and writes a compact plain-text
   * summary into shape.text so the review model can reason about the data. Any failure for a
   * single chart is swallowed so the chart shape just keeps an empty text.
   */
  private async fillChartText(zip: any, parser: any, slideTarget: string, shapes: ShapeInfo[]): Promise<void> {
    const chartShapes = shapes.filter((s) => s.type === 'chart');
    if (!chartShapes.length) return;

    const slideDir = posix.join('ppt', posix.dirname(slideTarget));
    const relsPath = posix.join(slideDir, '_rels', `${posix.basename(slideTarget)}.rels`);

    let relationships: any[];
    try {
      const relsXml = await zip.file(relsPath)?.async('string');
      if (!relsXml) return;
      relationships = parser.parse(relsXml)?.Relationships?.Relationship ?? [];
    } catch {
      return;
    }

    for (const shape of chartShapes) {
      try {
        const relId = shape.chartRelId;
        if (!relId) continue;
        const rel = relationships.find((r: any) => r['@_Id'] === relId && String(r['@_Type'] ?? '').endsWith('/chart'));
        if (!rel) continue;
        if (rel['@_TargetMode'] === 'External') continue;

        const relTarget = String(rel['@_Target'] ?? '');
        if (!relTarget) continue;
        const chartPath = posix.normalize(relTarget.startsWith('/') ? relTarget.slice(1) : posix.join(slideDir, relTarget));
        if (!chartPath.startsWith('ppt/charts/') || chartPath.includes('..')) continue;

        const chartXml = await zip.file(chartPath)?.async('string');
        if (!chartXml) continue;
        if (/<!DOCTYPE|<!ENTITY/i.test(chartXml)) continue;

        const chartDoc = parser.parse(chartXml);
        const summary = summarizeChart(chartDoc?.chartSpace);
        const marker = /\[(HIDDEN|CONFIDENTIAL|PROPRIETARY)\]/i;
        const markerScanText = decodeXmlText(chartXml.replace(/<!--[\s\S]*?-->/g, ''));
        const markerMatch = markerScanText.match(marker);
        if (markerMatch) {
          const tag = `[${markerMatch[1].toUpperCase()}]`;
          shape.text = (summary || '').toLowerCase().includes(tag.toLowerCase())
            ? summary
            : `${tag}\n${summary || ''}`.trim();
        } else if (summary) {
          shape.text = summary;
        }
      } catch {
        // Leave text '' for this chart; the rest of the deck still extracts.
        continue;
      }
    }
  }

  private async extractNotes(zip: any, parser: any, slideTarget: string): Promise<string> {
    try {
      const slideDir = posix.join('ppt', posix.dirname(slideTarget));
      const relsPath = posix.join(slideDir, '_rels', `${posix.basename(slideTarget)}.rels`);
      const relsXml = await zip.file(relsPath)?.async('string');
      if (!relsXml) return '';

      const rels = parser.parse(relsXml);
      const relationships: any[] = rels?.Relationships?.Relationship ?? [];
      const notesRel = relationships.find((r: any) => r['@_Type'] === NOTES_REL_TYPE);
      if (!notesRel) return '';

      if (notesRel['@_TargetMode'] === 'External') return '';
      const target = notesRel['@_Target'];
      const notesTarget = posix.normalize(target.startsWith('/') ? target.slice(1) : posix.join(slideDir, target));
      const notesXml = await zip.file(notesTarget)?.async('string');
      if (!notesXml) return '';

      const notesDoc = parser.parse(notesXml);
      const spTree = notesDoc?.notes?.cSld?.spTree;
      const shapes = parseShapes(spTree);
      return shapes
        .filter((s) => s.type === 'body')
        .map((s) => s.text)
        .filter(Boolean)
        .join('\n');
    } catch {
      return '';
    }
  }
}
