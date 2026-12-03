import { researchDoc, threeTabs } from './__fixtures__/research-doc';
import { appendPlan, bodyParagraphs, resolveSection } from './google-doc-sections';

const resolved = (doc: ReturnType<typeof researchDoc>, locator: Parameters<typeof resolveSection>[1]) => {
  const result = resolveSection(doc, locator);
  if (!result.ok) throw new Error('expected a section');
  return result.section;
};

describe('resolveSection: tab sections', () => {
  const doc = researchDoc(threeTabs());

  it('returns the whole tab: its range, paragraphs and title', () => {
    const section = resolved(doc, { tabId: 't.b' });
    expect(section).toMatchObject({ tabId: 't.b', headingId: null, title: 'Framework', relocated: false, startIndex: 1 });
    expect(section.paragraphs.map((p) => p.text)).toEqual(['Framework', 'Sample framework one.', 'Sample framework two.', '']);
    expect(section.endIndex).toBe(section.last?.endIndex);
    // Paragraphs of other tabs are not in it.
    expect(section.paragraphs.every((p) => p.tabId === 't.b')).toBe(true);
  });

  it('keeps headings out of the body paragraphs a replace may touch', () => {
    expect(bodyParagraphs(resolved(doc, { tabId: 't.b' })).map((p) => p.text)).toEqual(['Sample framework one.', 'Sample framework two.', '']);
  });

  it('finds the tab even after it was renamed', () => {
    const renamed = researchDoc(threeTabs().map((t) => (t.tabId === 't.c' ? { ...t, title: 'Findings (renamed)' } : t)));
    expect(resolved(renamed, { tabId: 't.c', title: 'Findings' })).toMatchObject({ tabId: 't.c', relocated: false });
  });
});

describe('resolveSection: heading sections', () => {
  const doc = researchDoc([{
    tabId: 't.x', title: 'Findings',
    paragraphs: [
      { text: 'Findings', style: 'HEADING_1', headingId: 'h.one' },
      { text: 'intro' },
      { text: 'Market', style: 'HEADING_2', headingId: 'h.two' },
      { text: 'market text' },
      { text: 'Risks', style: 'HEADING_2', headingId: 'h.three' },
      { text: 'risk text' },
      { text: 'Next', style: 'HEADING_1', headingId: 'h.four' },
      { text: 'next text' },
      { text: '' },
    ],
  }]);

  it('runs a heading to the next heading of the same level', () => {
    const section = resolved(doc, { tabId: 't.x', headingId: 'h.two' });
    expect(section.title).toBe('Market');
    expect(section.paragraphs.map((p) => p.text)).toEqual(['Market', 'market text']);
  });

  it('includes lower-level headings and stops at a higher-level one', () => {
    const section = resolved(doc, { tabId: 't.x', headingId: 'h.one' });
    expect(section.paragraphs.map((p) => p.text)).toEqual(['Findings', 'intro', 'Market', 'market text', 'Risks', 'risk text']);
  });

  it('runs the last heading to the end of the tab', () => {
    const section = resolved(doc, { tabId: 't.x', headingId: 'h.four' });
    expect(section.paragraphs.map((p) => p.text)).toEqual(['Next', 'next text', '']);
  });

  it('is not found when the heading is gone and the tab has several headings', () => {
    expect(resolveSection(doc, { tabId: 't.x', headingId: 'h.deleted' })).toEqual({ ok: false });
  });

  it('plans an append inside the section, before the next heading', () => {
    const section = resolved(doc, { tabId: 't.x', headingId: 'h.two' });
    const next = resolved(doc, { tabId: 't.x', headingId: 'h.three' });
    const plan = appendPlan(section, 'New text');
    // Last paragraph "market text" is not empty: a newline ends it, then the text follows.
    expect(plan).toEqual({ index: next.startIndex - 1, text: '\nNew text', styleStart: next.startIndex, styleEnd: next.startIndex + 'New text'.length + 1 });
    expect(plan!.index).toBeLessThan(next.startIndex);
  });

  it('plans an append into a trailing empty paragraph without adding another blank line', () => {
    const section = resolved(doc, { tabId: 't.x', headingId: 'h.four' });
    const plan = appendPlan(section, 'Tail');
    expect(plan).toEqual({ index: section.last!.startIndex, text: 'Tail\n', styleStart: section.last!.startIndex, styleEnd: section.last!.startIndex + 5 });
  });
});

describe('resolveSection: a heading deleted and retyped', () => {
  const tab = (paragraphs: Parameters<typeof researchDoc>[0][number]['paragraphs']) => researchDoc([{ tabId: 't.r', title: 'Relevant Past Data', paragraphs }]);

  it('finds the tab only heading under its new ID, and says so', () => {
    const doc = tab([{ text: 'Relevant Past Data', style: 'HEADING_1', headingId: 'h.new' }, { text: 'data' }, { text: '' }]);
    expect(resolved(doc, { tabId: 't.r', headingId: 'h.old' })).toMatchObject({
      tabId: 't.r', headingId: 'h.new', title: 'Relevant Past Data', relocated: true, relocation: 'only-heading',
    });
  });

  it('is not found when the tab has no heading left', () => {
    expect(resolveSection(tab([{ text: 'data' }, { text: '' }]), { tabId: 't.r', headingId: 'h.old' })).toEqual({ ok: false });
  });

  it('is not relocated when the heading ID still matches', () => {
    const doc = tab([{ text: 'Relevant Past Data', style: 'HEADING_1', headingId: 'h.old' }, { text: '' }]);
    expect(resolved(doc, { tabId: 't.r', headingId: 'h.old' })).toMatchObject({ relocated: false, relocation: null });
  });
});

describe('resolveSection: relocation and refusal', () => {
  const doc = researchDoc(threeTabs());

  it('relocates by title when the tab ID is gone, and says so', () => {
    const section = resolved(doc, { tabId: 't.gone', headingId: 'h.old', title: 'framework' });
    expect(section).toMatchObject({ tabId: 't.b', relocated: true, headingId: null, title: 'Framework' });
  });

  it('is not found when neither the tab ID nor a title matches', () => {
    expect(resolveSection(doc, { tabId: 't.gone' })).toEqual({ ok: false });
    expect(resolveSection(doc, { tabId: 't.gone', title: 'Nope' })).toEqual({ ok: false });
  });

  it('never guesses between two tabs with the same title', () => {
    const twins = researchDoc(threeTabs().map((t) => ({ ...t, title: 'Same' })));
    expect(resolveSection(twins, { tabId: 't.gone', title: 'Same' })).toEqual({ ok: false });
  });

  it('finds sections in child tabs', () => {
    const child = researchDoc(threeTabs());
    const inner = child.tabs![0];
    inner.childTabs = [child.tabs![1]];
    child.tabs = [inner, child.tabs![2]];
    expect(resolved(child, { tabId: 't.b' }).title).toBe('Framework');
  });
});
