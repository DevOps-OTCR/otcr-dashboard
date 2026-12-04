import type { GoogleDocument } from '../google-doc';

// Synthetic Docs API responses shaped like the tab/heading structure captured by the edit spike
// (git-ignored backend/.spike-out): a title section break, then paragraphs laid out from index 1.
// Anonymised: invented ids and sample text only.

export interface FixtureParagraph {
  text: string;
  style?: string;
  headingId?: string;
}
export interface FixtureTab {
  tabId: string;
  title: string;
  paragraphs: FixtureParagraph[];
}

export function researchDoc(tabs: FixtureTab[], revisionId: string | null = 'rev-1'): GoogleDocument {
  return {
    documentId: 'doc-1',
    title: 'Research',
    ...(revisionId ? { revisionId } : {}),
    tabs: tabs.map((tab) => {
      let at = 1;
      const content = [
        { endIndex: 1 },
        ...tab.paragraphs.map((p) => {
          const text = `${p.text}\n`;
          const element = {
            startIndex: at,
            endIndex: at + text.length,
            paragraph: {
              elements: [{ startIndex: at, endIndex: at + text.length, textRun: { content: text } }],
              paragraphStyle: { namedStyleType: p.style ?? 'NORMAL_TEXT', ...(p.headingId ? { headingId: p.headingId } : {}) },
            },
          };
          at += text.length;
          return element;
        }),
      ];
      return { tabProperties: { tabId: tab.tabId, title: tab.title }, documentTab: { body: { content } } };
    }),
  };
}

/** Three research tabs, each: heading, two body paragraphs, trailing empty paragraph. */
export function threeTabs(overrides: Partial<Record<'a' | 'b' | 'c', FixtureParagraph[]>> = {}): FixtureTab[] {
  const body = (name: string): FixtureParagraph[] => [
    { text: name, style: 'HEADING_1', headingId: `h.${name.toLowerCase().replace(/\W+/g, '')}` },
    { text: `Sample ${name.toLowerCase()} one.` },
    { text: `Sample ${name.toLowerCase()} two.` },
    { text: '' },
  ];
  return [
    { tabId: 't.a', title: 'Relevant Past Data', paragraphs: overrides.a ?? body('Relevant Past Data') },
    { tabId: 't.b', title: 'Framework', paragraphs: overrides.b ?? body('Framework') },
    { tabId: 't.c', title: 'Findings', paragraphs: overrides.c ?? body('Findings') },
  ];
}
