import { XMLParser } from 'fast-xml-parser';

// Helpers for changing PowerPoint XML in place. Parts are never parsed and written back out: an edit
// replaces exact character ranges, so everything else in the part stays as PowerPoint wrote it.

export interface XmlNode {
  /** Local name, e.g. "sp". */
  name: string;
  /** Name as written, e.g. "p:sp". */
  qname: string;
  /** Attributes by the name they were written with, e.g. "r:id". Values are raw (not decoded). */
  attrs: Record<string, string>;
  /** Offsets: [start, openEnd) is the opening tag, [openEnd, closeStart) the content, end is past the closing tag. */
  start: number;
  openEnd: number;
  closeStart: number;
  end: number;
  selfClosing: boolean;
  children: XmlNode[];
}

/** Replaces the characters in [start, end) with text. */
export interface Splice { start: number; end: number; text: string }

const TOKEN = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(\/?)([A-Za-z_][\w.:-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
const ATTRIBUTE = /([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** Parses a part that loadPptx has already validated, keeping the offset of every element. */
export function parseXml(xml: string): XmlNode {
  const root: XmlNode = { name: '', qname: '', attrs: {}, start: 0, openEnd: 0, closeStart: xml.length, end: xml.length, selfClosing: false, children: [] };
  const open = [root];
  for (const match of xml.matchAll(TOKEN)) {
    const [whole, closing, qname, attributes, selfClosing] = match;
    if (!qname) continue; // comment, CDATA or processing instruction
    const start = match.index!;
    const end = start + whole.length;
    if (closing) {
      const node = open.pop()!;
      if (node === root || node.qname !== qname) throw new Error('Unbalanced XML.');
      node.closeStart = start;
      node.end = end;
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const [, name, double, single] of attributes.matchAll(ATTRIBUTE)) attrs[name] = double ?? single;
    const node: XmlNode = {
      name: qname.slice(qname.indexOf(':') + 1), qname, attrs, start, openEnd: end, closeStart: end, end, selfClosing: Boolean(selfClosing), children: [],
    };
    open[open.length - 1].children.push(node);
    if (!selfClosing) open.push(node);
  }
  if (open.length !== 1 || root.children.length !== 1) throw new Error('Unbalanced XML.');
  return root.children[0];
}

export const child = (node: XmlNode | undefined, name: string): XmlNode | undefined => node?.children.find((item) => item.name === name);

/** Follows one child per name, e.g. at(sld, 'cSld', 'spTree'). */
export const at = (node: XmlNode | undefined, ...names: string[]): XmlNode | undefined => names.reduce(child, node);

/** Every descendant with this local name, in document order. */
export function descendants(node: XmlNode, name: string): XmlNode[] {
  return node.children.flatMap((item) => [...(item.name === name ? [item] : []), ...descendants(item, name)]);
}

/** The slide list in presentation.xml. Section lists also contain sldId elements, which are not slides. */
export function slideIdNodes(presentation: XmlNode): XmlNode[] {
  return (child(presentation, 'sldIdLst')?.children ?? []).filter((node) => node.name === 'sldId');
}

/** The value of a namespaced id attribute such as r:id, whatever prefix the file uses. */
export function relationshipId(node: XmlNode): string | undefined {
  return Object.entries(node.attrs).find(([name]) => name.endsWith(':id') && !name.startsWith('xmlns'))?.[1];
}

/** Applies non-overlapping replacements, all computed against the same text. */
export function applySplices(xml: string, splices: Splice[]): string {
  const ordered = [...splices].sort((a, b) => a.start - b.start);
  let out = '';
  let position = 0;
  for (const { start, end, text } of ordered) {
    if (start < position) throw new Error('Overlapping edits.');
    out += xml.slice(position, start) + text;
    position = end;
  }
  return out + xml.slice(position);
}

export function escapeXml(s: string): string {
  // eslint-disable-next-line no-control-regex -- XML 1.0 forbids these characters.
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(s)) throw new Error('Text contains unsupported XML control characters.');
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

// --- Package parts: relationships and content types ---

function makeParser() {
  return new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    removeNSPrefix: true,
    processEntities: false,
    isArray: (name) => ['Relationship', 'Override', 'Default'].includes(name),
  });
}

export const PACKAGE_RELATIONSHIPS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
export const PACKAGE_CONTENT_TYPES_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parseRelationships(xml: string): any[] {
  return makeParser().parse(xml)?.Relationships?.Relationship ?? [];
}

export function getNextRelId(): string {
  return `rOtcr${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;
}

export function insertRelationship(relsXml: string, id: string, type: string, target: string): string {
  const entry = `  <Relationship Id="${id}" Type="${type}" Target="${target}"/>`;
  if (relsXml.includes('</Relationships>')) {
    return relsXml.replace('</Relationships>', `${entry}\n</Relationships>`);
  }
  // Self-closing <Relationships .../> — expand it before inserting.
  if (relsXml.includes('<Relationships')) {
    return relsXml.replace(/<Relationships([^>]*)\/>/, `<Relationships$1>\n${entry}\n</Relationships>`);
  }
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    `<Relationships xmlns="${PACKAGE_RELATIONSHIPS_NS}">`,
    entry,
    '</Relationships>',
  ].join('\n');
}

export function insertContentTypeOverride(ctXml: string, partName: string, contentType: string): string {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const overrides: any[] = makeParser().parse(ctXml)?.Types?.Override ?? [];
  if (overrides.some((part) => part['@_PartName'] === partName)) return ctXml;
  const entry = `  <Override PartName="${partName}" ContentType="${contentType}"/>`;
  return ctXml.replace('</Types>', `${entry}\n</Types>`);
}

/** String insertion only supports the usual package roots; callers must leave any other layout alone. */
export function supportsPackageRoot(xml: string, name: string, namespace: string): boolean {
  const doc = new XMLParser({ ignoreAttributes: false, ignoreDeclaration: true, processEntities: false }).parse(xml);
  return Object.keys(doc).length === 1 && doc[name]?.['@_xmlns'] === namespace &&
    (xml.includes(`</${name}>`) || (name === 'Relationships' && /<Relationships\b[^>]*\/>/.test(xml)));
}
