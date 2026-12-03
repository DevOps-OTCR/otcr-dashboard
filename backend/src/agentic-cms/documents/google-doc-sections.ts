import { DocParagraph, flattenDocument, GoogleDocument, StructuralElement, TabNode } from './google-doc';

// Pure section resolution for Google Docs editing. A section is one tab (tabId survives tab renames),
// or, with a headingId, the span from that heading to the next heading of the same or higher level in
// the same tab. No I/O: the index arithmetic is unit-tested against saved responses.

export interface SectionLocatorInput {
  tabId: string;
  headingId?: string;
  /** Expected tab title, used only to relocate when the tab ID is gone. */
  title?: string;
}

export interface SectionParagraph extends DocParagraph {
  endIndex: number;
  /** Google's namedStyleType, e.g. NORMAL_TEXT or HEADING_1. */
  style: string;
  headingId: string | null;
}

export interface ResolvedSection {
  tabId: string;
  tabTitle: string | null;
  headingId: string | null;
  /** Tab title, or the heading text when the section is one heading's span. */
  title: string | null;
  /** True when the stored locator no longer matched exactly and the section was found another way. */
  relocated: boolean;
  /**
   * How a relocated section was found: 'tab-title' when the tab ID is gone and one tab has the title;
   * 'only-heading' when the heading ID is gone (heading deleted and retyped) and the tab has exactly one heading.
   */
  relocation: 'tab-title' | 'only-heading' | null;
  startIndex: number;
  endIndex: number;
  /** Every paragraph in the range, headings included. */
  paragraphs: SectionParagraph[];
  /** Last top-level paragraph in the range; where an append goes. */
  last: { startIndex: number; endIndex: number; empty: boolean } | null;
}

export type SectionResolution = { ok: true; section: ResolvedSection } | { ok: false };

interface RawParagraph {
  startIndex: number;
  endIndex: number;
  style: string;
  headingId: string | null;
  topLevel: boolean;
}

/** Every tab, child tabs included, in document order. */
export function allTabs(doc: GoogleDocument): TabNode[] {
  const out: TabNode[] = [];
  const walk = (tabs: TabNode[] = []) => {
    for (const tab of tabs) {
      out.push(tab);
      walk(tab.childTabs);
    }
  };
  walk(doc.tabs);
  return out;
}

/** Heading depth: TITLE is 0, HEADING_n is n, anything else null. */
export function headingLevel(style: string): number | null {
  if (style === 'TITLE') return 0;
  const match = /^HEADING_(\d)$/.exec(style);
  return match ? Number(match[1]) : null;
}

const isHeading = (style: string) => headingLevel(style) !== null;

function rawParagraphs(elements: StructuralElement[], topLevel: boolean, out: RawParagraph[] = []): RawParagraph[] {
  for (const el of elements) {
    if (el.table) {
      for (const row of el.table.tableRows ?? []) for (const cell of row.tableCells ?? []) rawParagraphs(cell.content ?? [], false, out);
      continue;
    }
    if (!el.paragraph) continue;
    const start = el.paragraph.elements?.[0]?.startIndex ?? el.startIndex;
    if (start === undefined || el.endIndex === undefined) continue;
    out.push({
      startIndex: start,
      endIndex: el.endIndex,
      style: el.paragraph.paragraphStyle?.namedStyleType ?? '',
      headingId: el.paragraph.paragraphStyle?.headingId ?? null,
      topLevel,
    });
  }
  return out;
}

const sameTitle = (a: string | null | undefined, b: string) => (a ?? '').trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Finds a section. Order: the tab ID (and heading ID, when given); else the one tab whose title matches
 * `locator.title` (relocated); else not found. A heading ID that is gone resolves to the tab's only heading
 * (relocated). Never guesses: no title match, several matches, or a missing heading ID in a tab with zero
 * or several headings all return not found.
 */
export function resolveSection(doc: GoogleDocument, locator: SectionLocatorInput): SectionResolution {
  const tabs = allTabs(doc);
  let tab = tabs.find((t) => t.tabProperties?.tabId === locator.tabId);
  let relocation: ResolvedSection['relocation'] = null;
  let headingId = locator.headingId ?? null;
  if (!tab) {
    if (!locator.title) return { ok: false };
    const matches = tabs.filter((t) => sameTitle(t.tabProperties?.title, locator.title as string));
    if (matches.length !== 1) return { ok: false };
    tab = matches[0];
    relocation = 'tab-title';
    // The old heading belonged to the old tab; the relocated section is the whole tab.
    headingId = null;
  }
  const tabId = tab.tabProperties?.tabId;
  if (!tabId) return { ok: false };

  const raw = rawParagraphs(tab.documentTab?.body?.content ?? [], true);
  const content = tab.documentTab?.body?.content ?? [];
  const tabStart = raw[0]?.startIndex ?? 1;
  const tabEnd = content.reduce((end, el) => Math.max(end, el.endIndex ?? 0), tabStart);

  let startIndex = tabStart;
  let endIndex = tabEnd;
  let title: string | null = tab.tabProperties?.title ?? null;
  if (headingId && !raw.some((p) => p.topLevel && p.headingId === headingId)) {
    // A heading deleted and retyped gets a new ID. With one section per tab, the tab's only heading is
    // that section; with none or several, which one is meant cannot be known, so refuse.
    const headings = raw.filter((p) => p.topLevel && isHeading(p.style) && p.headingId);
    if (headings.length !== 1) return { ok: false };
    headingId = headings[0].headingId;
    relocation = 'only-heading';
  }
  if (headingId) {
    const heading = raw.find((p) => p.topLevel && p.headingId === headingId);
    if (!heading) return { ok: false };
    const level = headingLevel(heading.style);
    startIndex = heading.startIndex;
    const next = raw.find((p) => {
      const nextLevel = headingLevel(p.style);
      return p.topLevel && p.startIndex > heading.startIndex && nextLevel !== null && level !== null && nextLevel <= level;
    });
    endIndex = next ? next.startIndex : tabEnd;
  }

  const byStart = new Map(raw.map((p) => [p.startIndex, p]));
  const paragraphs: SectionParagraph[] = [];
  for (const p of flattenDocument(doc)) {
    if (p.tabId !== tabId || p.startIndex < startIndex || p.startIndex >= endIndex) continue;
    const info = byStart.get(p.startIndex);
    paragraphs.push({ ...p, endIndex: info?.endIndex ?? p.startIndex + p.text.length + 1, style: info?.style ?? '', headingId: info?.headingId ?? null });
  }
  if (headingId) {
    const heading = paragraphs.find((p) => p.headingId === headingId);
    if (heading) title = heading.text.trim() || null;
  }

  const top = raw.filter((p) => p.topLevel && p.startIndex >= startIndex && p.endIndex <= endIndex);
  const lastRaw = top[top.length - 1];
  const last = lastRaw ? { startIndex: lastRaw.startIndex, endIndex: lastRaw.endIndex, empty: lastRaw.endIndex - lastRaw.startIndex === 1 } : null;

  return {
    ok: true,
    section: { tabId, tabTitle: tab.tabProperties?.title ?? null, headingId, title, relocated: relocation !== null, relocation, startIndex, endIndex, paragraphs, last },
  };
}

/** Paragraphs a replace may touch: the section's body text, never its headings. */
export function bodyParagraphs(section: ResolvedSection): SectionParagraph[] {
  return section.paragraphs.filter((p) => !isHeading(p.style));
}

export interface AppendPlan {
  /** Insert `text` at this document index (inside the section, before any following heading). */
  index: number;
  text: string;
  /** Range of the new paragraph(s), to be styled NORMAL_TEXT explicitly. */
  styleStart: number;
  styleEnd: number;
}

/**
 * Where and how to add a paragraph at the end of a section. Inserting at the last paragraph keeps the
 * text inside the section: before the next heading, and before the tab's final newline.
 * - Last paragraph empty: the text takes its place and the empty paragraph stays as spacing.
 * - Otherwise: a newline ends that paragraph and the text becomes a new one.
 */
export function appendPlan(section: ResolvedSection, text: string): AppendPlan | null {
  const last = section.last;
  if (!last) return null;
  if (last.empty) {
    const inserted = `${text}\n`;
    return { index: last.startIndex, text: inserted, styleStart: last.startIndex, styleEnd: last.startIndex + inserted.length };
  }
  const index = last.endIndex - 1;
  return { index, text: `\n${text}`, styleStart: last.endIndex, styleEnd: last.endIndex + text.length + 1 };
}
