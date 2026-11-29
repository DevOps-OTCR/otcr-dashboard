import type { HttpException } from '@nestjs/common';
import type { CmsReader } from '../authorization/cms-read-access.service';
import { GoogleDocEditService } from './google-doc-edit.service';
import { GoogleDocsError } from './google-docs.client';
import { researchDoc, threeTabs, type FixtureParagraph } from './__fixtures__/research-doc';
import { resolveSection } from './google-doc-sections';
import { setupSectionsInput } from './google-doc-edit.contract';

// Everything is faked: no network, no database. Google answers are fixtures shaped like the spike's.

const BOT = 'bot@proj.iam.gserviceaccount.com';
const FILE_URL = 'https://docs.google.com/document/d/1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/edit';
const user = { id: 'u1', email: 'pm@x.test', role: 'PM' } as unknown as CmsReader;
const ids = { projectId: 'p1', deliverableId: 'd1', submissionId: 'sub1' };

const head = (name: string): FixtureParagraph => ({ text: name, style: 'HEADING_1', headingId: `h.${name.toLowerCase()}` });
const findingsWith = (...body: string[]): FixtureParagraph[] => [head('Findings'), ...body.map((text) => ({ text })), { text: '' }];
const before = researchDoc(threeTabs());

const editInput = (over: Record<string, unknown> = {}) => ({
  ...ids, target: { tabId: 't.c' }, op: 'append' as const, text: 'New finding.', revisionId: 'rev-1', ...over,
});
const errorOf = (promise: Promise<unknown>): Promise<HttpException> =>
  promise.then(() => { throw new Error('expected a failure'); }, (error) => error);
const codeOf = async (promise: Promise<unknown>) => ((await errorOf(promise)).getResponse() as { code: string }).code;

function setup(over: { docs?: unknown[]; flags?: jest.Mock; batchUpdate?: jest.Mock; submission?: unknown; configured?: boolean } = {}) {
  const log: string[] = [];
  const reads = [...(over.docs ?? [before])];
  const prisma = {
    submission: {
      findFirst: jest.fn(async () => (over.submission === undefined
        ? { id: 'sub1', fileUrl: FILE_URL, fileName: 'Research', version: 2, submittedAt: new Date('2026-11-01T00:00:00Z'), deliverable: { title: 'White paper' } }
        : over.submission)),
    },
  };
  const access = { assertDeliverableAccess: jest.fn(async () => undefined), assertContextWrite: jest.fn(async () => undefined) };
  const flags = { assertAgenticCmsEnabledFor: over.flags ?? jest.fn(() => { log.push('flag'); }) };
  const client = {
    isConfigured: jest.fn(() => over.configured ?? true),
    serviceAccountEmail: () => BOT,
    getDocument: jest.fn(async () => { log.push('read'); return reads.length > 1 ? reads.shift() : reads[0]; }),
    batchUpdate: over.batchUpdate ?? jest.fn(async () => { log.push('write'); return { replies: [], nextRevisionId: 'rev-2', raw: {} }; }),
  };
  const service = new GoogleDocEditService(prisma as never, access as never, client as never, flags as never);
  return { service, prisma, access, flags, client, log };
}

describe('GoogleDocEditService: flag and permissions', () => {
  it('calls no Google API when the feature is off', async () => {
    const off = jest.fn(() => { throw new Error('AGENTIC_CMS_DISABLED'); });
    const { service, client } = setup({ flags: off });
    await expect(service.edit(user, editInput())).rejects.toThrow('AGENTIC_CMS_DISABLED');
    await expect(service.editApprovalTarget(user, editInput())).rejects.toThrow('AGENTIC_CMS_DISABLED');
    await expect(service.setupSections(user, { ...ids, titles: ['Findings'] })).rejects.toThrow('AGENTIC_CMS_DISABLED');
    expect(client.getDocument).not.toHaveBeenCalled();
    expect(client.batchUpdate).not.toHaveBeenCalled();
  });

  it('refuses before any Google call when the user may not post to the project', async () => {
    const { service, access, client } = setup();
    access.assertContextWrite.mockRejectedValue(new Error('FORBIDDEN'));
    await expect(service.edit(user, editInput())).rejects.toThrow('FORBIDDEN');
    await expect(service.editApprovalTarget(user, editInput())).rejects.toThrow('FORBIDDEN');
    await expect(service.setupSections(user, { ...ids, titles: ['Findings'] })).rejects.toThrow('FORBIDDEN');
    expect(client.getDocument).not.toHaveBeenCalled();
  });

  it('refuses without deliverable access, and for a submission outside the deliverable', async () => {
    const denied = setup();
    denied.access.assertDeliverableAccess.mockRejectedValue(new Error('FORBIDDEN'));
    await expect(denied.service.edit(user, editInput())).rejects.toThrow('FORBIDDEN');
    expect(denied.client.getDocument).not.toHaveBeenCalled();

    const missing = setup({ submission: null });
    expect(await codeOf(missing.service.edit(user, editInput()))).toBe('NOT_FOUND_OR_FORBIDDEN');
    expect(missing.prisma.submission.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'sub1', deliverableId: 'd1' } }));
    expect(missing.client.getDocument).not.toHaveBeenCalled();
  });

  it('rechecks the flag immediately before the Google write', async () => {
    const { service, log } = setup({ docs: [before, researchDoc(threeTabs({ c: findingsWith('Sample findings one.', 'Sample findings two.', 'New finding.') }), 'rev-2')] });
    await service.edit(user, editInput());
    expect(log.slice(0, log.indexOf('write')).pop()).toBe('flag');
  });

  it('does not write when the flag is turned off between the read and the write', async () => {
    let calls = 0;
    const flags = jest.fn(() => { if (++calls > 2) throw new Error('AGENTIC_CMS_DISABLED'); });
    const { service, client } = setup({ flags });
    await expect(service.edit(user, editInput())).rejects.toThrow('AGENTIC_CMS_DISABLED');
    expect(client.getDocument).toHaveBeenCalledTimes(1);
    expect(client.batchUpdate).not.toHaveBeenCalled();
  });
});

describe('GoogleDocEditService: stale revisions and edit access', () => {
  it('refuses the proposal when the revision is already stale', async () => {
    const { service } = setup();
    expect(await codeOf(service.editApprovalTarget(user, editInput({ revisionId: 'rev-0' })))).toBe('DOC_CHANGED');
  });

  it('refuses the edit, writing nothing, when the Doc moved on since the read', async () => {
    const { service, client } = setup();
    expect(await codeOf(service.edit(user, editInput({ revisionId: 'rev-0' })))).toBe('DOC_CHANGED');
    expect(client.batchUpdate).not.toHaveBeenCalled();
  });

  it('turns Google revision_mismatch at write time into DOC_CHANGED', async () => {
    const batchUpdate = jest.fn(async () => { throw new GoogleDocsError('revision_mismatch', 400, 'revision'); });
    const { service } = setup({ batchUpdate });
    expect(await codeOf(service.edit(user, editInput()))).toBe('DOC_CHANGED');
    expect(batchUpdate).toHaveBeenCalledWith('1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', expect.any(Array), 'rev-1', undefined);
  });

  it('refuses a Commenter or Viewer (no revisionId) with a sharing message, for edit, proposal and setup', async () => {
    const commenter = researchDoc(threeTabs(), null);
    const { service, client } = setup({ docs: [commenter] });
    const error = await errorOf(service.edit(user, editInput()));
    expect(error.getResponse()).toMatchObject({ code: 'DOC_NO_EDIT_ACCESS', message: expect.stringContaining(BOT) });
    expect(await codeOf(service.editApprovalTarget(user, editInput()))).toBe('DOC_NO_EDIT_ACCESS');
    expect(await codeOf(service.setupSections(user, { ...ids, titles: ['Findings'] }))).toBe('DOC_NO_EDIT_ACCESS');
    expect(client.batchUpdate).not.toHaveBeenCalled();
  });

  it('turns a Google 403 on the write into DOC_NO_EDIT_ACCESS', async () => {
    const batchUpdate = jest.fn(async () => { throw new GoogleDocsError('forbidden', 403, 'no'); });
    const { service } = setup({ batchUpdate });
    expect(await codeOf(service.edit(user, editInput()))).toBe('DOC_NO_EDIT_ACCESS');
  });

  it('turns a Google 403 on the read into DOC_NO_ACCESS', async () => {
    const { service, client } = setup();
    client.getDocument.mockRejectedValue(new GoogleDocsError('forbidden', 403, 'no'));
    expect(await codeOf(service.edit(user, editInput()))).toBe('DOC_NO_ACCESS');
  });
});

describe('GoogleDocEditService.editApprovalTarget', () => {
  it('describes the CMS file and binds to the submission and the current revision', async () => {
    const { service } = setup();
    const target = await service.editApprovalTarget(user, editInput());
    expect(target).toMatchObject({ deliverable: 'White paper', file: 'Research', version: 2, submittedAt: '2026-11-01T00:00:00.000Z' });
    expect(target.snapshot).toMatch(/^[0-9a-f]{12}$/);
    expect(target.binding).toMatch(/^[0-9a-f]{64}$/);
  });

  it('gives a different binding once a manual edit changes the revision', async () => {
    const first = await setup().service.editApprovalTarget(user, editInput());
    const edited = researchDoc(threeTabs(), 'rev-9');
    const second = await setup({ docs: [edited] }).service.editApprovalTarget(user, editInput({ revisionId: 'rev-9' }));
    expect(second.binding).not.toBe(first.binding);
  });

  it('names the section the edit will change, resolved from the Doc, not the model-supplied title', async () => {
    const { service } = setup();
    const target = await service.editApprovalTarget(user, editInput({ target: { tabId: 't.b', title: 'Findings' } }));
    expect(target.section).toBe('Framework');
    const withHeading = await setup().service.editApprovalTarget(user, editInput({ target: { tabId: 't.c', headingId: 'h.findings' } }));
    expect(withHeading.section).toBe('Findings › Findings');
  });

  it('says when a retyped heading was found under its new ID in the same tab', async () => {
    const target = await setup().service.editApprovalTarget(user, editInput({ target: { tabId: 't.c', headingId: 'h.deleted' } }));
    expect(target.section).toBe('Findings › Findings (heading was retyped; same tab)');
  });

  it('appends under the retyped heading and reports the new heading ID', async () => {
    const { service } = setup();
    const out = await service.edit(user, editInput({ target: { tabId: 't.c', headingId: 'h.deleted' } }));
    expect(out.section).toMatchObject({ tabId: 't.c', headingId: 'h.findings', relocated: true });
  });

  it('says when the section was found by tab title, and refuses a section that is not there', async () => {
    const relocated = await setup().service.editApprovalTarget(user, editInput({ target: { tabId: 't.gone', title: 'Findings' } }));
    expect(relocated.section).toBe('Findings (found by tab title)');
    expect(await codeOf(setup().service.editApprovalTarget(user, editInput({ target: { tabId: 't.gone', title: 'Nope' } })))).toBe('SECTION_NOT_FOUND');
  });

  it('writes nothing', async () => {
    const { service, client } = setup();
    await service.editApprovalTarget(user, editInput());
    expect(client.batchUpdate).not.toHaveBeenCalled();
  });
});

describe('GoogleDocEditService.edit: append', () => {
  const after = researchDoc(threeTabs({ c: findingsWith('Sample findings one.', 'Sample findings two.', 'New finding.') }), 'rev-2');

  it('inserts inside the target section and styles the new paragraph NORMAL_TEXT', async () => {
    const { service, client } = setup({ docs: [before, after] });
    const out = await service.edit(user, editInput());
    const section = (resolveSection(before, { tabId: 't.c' }) as { ok: true; section: { last: { startIndex: number } } }).section;
    const [requests, revision] = [client.batchUpdate.mock.calls[0][1], client.batchUpdate.mock.calls[0][2]];
    expect(revision).toBe('rev-1');
    expect(requests).toEqual([
      { insertText: { location: { index: section.last.startIndex, tabId: 't.c' }, text: 'New finding.\n' } },
      { updateParagraphStyle: { range: { startIndex: section.last.startIndex, endIndex: section.last.startIndex + 13, tabId: 't.c' }, paragraphStyle: { namedStyleType: 'NORMAL_TEXT' }, fields: 'namedStyleType' } },
    ]);
    expect(out).toMatchObject({ schemaVersion: '1', saved: true, reason: null, revisionId: 'rev-2', paragraph: 'New finding.', section: { tabId: 't.c', relocated: false } });
    expect(out.textHash).toMatch(/^sha256:/);
  });

  it('lands before the next heading when the section is one heading span', async () => {
    const tabs = [{
      tabId: 't.x', title: 'Findings',
      paragraphs: [{ text: 'Market', style: 'HEADING_1', headingId: 'h.m' }, { text: 'market text' }, { text: 'Risks', style: 'HEADING_1', headingId: 'h.r' }, { text: 'risk text' }, { text: '' }],
    }];
    const doc = researchDoc(tabs);
    const risks = (resolveSection(doc, { tabId: 't.x', headingId: 'h.r' }) as { ok: true; section: { startIndex: number } }).section;
    const { service, client } = setup({ docs: [doc, doc] });
    await service.edit(user, editInput({ target: { tabId: 't.x', headingId: 'h.m' } }));
    const insert = client.batchUpdate.mock.calls[0][1][0].insertText;
    expect(insert.location.index).toBeLessThan(risks.startIndex);
    expect(insert.text).toBe('\nNew finding.');
    const style = client.batchUpdate.mock.calls[0][1][1].updateParagraphStyle;
    expect(style.paragraphStyle.namedStyleType).toBe('NORMAL_TEXT');
    expect(style.range.startIndex).toBe(risks.startIndex);
  });

  it('reports saved: false when the re-read does not show the text', async () => {
    const { service } = setup({ docs: [before, researchDoc(threeTabs(), 'rev-2')] });
    expect(await service.edit(user, editInput())).toMatchObject({ saved: false, reason: 'not-verified', paragraph: null });
  });

  it('reports saved: false when the new paragraph inherited a heading style', async () => {
    const inherited = researchDoc(threeTabs({ c: [head('Findings'), { text: 'Sample findings one.' }, { text: 'New finding.', style: 'HEADING_1', headingId: 'h.bad' }, { text: '' }] }), 'rev-2');
    const { service } = setup({ docs: [before, inherited] });
    expect(await service.edit(user, editInput())).toMatchObject({ saved: false, reason: 'not-verified' });
  });

  it('reports saved: false when the text appeared in another tab instead', async () => {
    const wrongTab = researchDoc(threeTabs({ a: [head('Relevant Past Data'), { text: 'New finding.' }, { text: '' }] }), 'rev-2');
    const { service } = setup({ docs: [before, wrongTab] });
    expect(await service.edit(user, editInput())).toMatchObject({ saved: false, reason: 'not-verified' });
  });

  it('reports saved: false, not an error, when the verifying re-read fails after the write', async () => {
    const { service, client } = setup({ docs: [before] });
    client.getDocument.mockResolvedValueOnce(before).mockRejectedValueOnce(new GoogleDocsError('unavailable', 503, 'down'));
    expect(await service.edit(user, editInput())).toMatchObject({ saved: false, reason: 'not-verified' });
  });

  it('verifies an unconfirmed (5xx) write by re-reading, and does not claim it when absent', async () => {
    const uncertain = () => jest.fn(async () => { throw new GoogleDocsError('uncertain', 502, 'bad gateway'); });
    const applied = setup({ docs: [before, after], batchUpdate: uncertain() });
    expect(await applied.service.edit(user, editInput())).toMatchObject({ saved: true });
    const notApplied = setup({ docs: [before, before], batchUpdate: uncertain() });
    expect(await notApplied.service.edit(user, editInput())).toMatchObject({ saved: false, reason: 'not-verified' });
  });

  it('does not count identical text that was already there as the new edit', async () => {
    const already = researchDoc(threeTabs({ c: findingsWith('New finding.') }));
    const { service } = setup({ docs: [already, already] });
    expect(await service.edit(user, editInput())).toMatchObject({ saved: false, reason: 'not-verified' });
  });
});

describe('GoogleDocEditService.edit: sections', () => {
  it('relocates by title when the tab ID is gone and reports the new locator', async () => {
    const after = researchDoc(threeTabs({ c: findingsWith('Sample findings one.', 'Sample findings two.', 'New finding.') }), 'rev-2');
    const { service, client } = setup({ docs: [before, after] });
    const out = await service.edit(user, editInput({ target: { tabId: 't.old', title: 'Findings' } }));
    expect(client.batchUpdate.mock.calls[0][1][0].insertText.location.tabId).toBe('t.c');
    expect(out.section).toEqual({ tabId: 't.c', headingId: null, title: 'Findings', relocated: true });
    expect(out.saved).toBe(true);
  });

  it('refuses with SECTION_NOT_FOUND instead of guessing', async () => {
    const { service, client } = setup();
    expect(await codeOf(service.edit(user, editInput({ target: { tabId: 't.old' } })))).toBe('SECTION_NOT_FOUND');
    expect(await codeOf(service.edit(user, editInput({ target: { tabId: 't.old', title: 'Missing' } })))).toBe('SECTION_NOT_FOUND');
    expect(client.batchUpdate).not.toHaveBeenCalled();
  });

  it('refuses a missing heading ID when the tab has several headings', async () => {
    const twoHeadings = researchDoc(threeTabs({ c: [
      { text: 'Findings', style: 'HEADING_1', headingId: 'h.one' }, { text: 'a' },
      { text: 'More findings', style: 'HEADING_1', headingId: 'h.two' }, { text: '' },
    ] }));
    const { service, client } = setup({ docs: [twoHeadings] });
    expect(await codeOf(service.edit(user, editInput({ target: { tabId: 't.c', headingId: 'h.deleted' } })))).toBe('SECTION_NOT_FOUND');
    expect(client.batchUpdate).not.toHaveBeenCalled();
  });
});

describe('GoogleDocEditService.edit: replace', () => {
  const replace = (over: Record<string, unknown> = {}) => editInput({ op: 'replace', quote: 'one.', text: 'ONE.', ...over });
  const doc = researchDoc(threeTabs({ c: findingsWith('Draft claim here.', 'Other claim there.') }));
  const replaced = researchDoc(threeTabs({ c: findingsWith('Final claim here.', 'Other claim there.') }), 'rev-2');

  it('replaces the quote in place: delete then insert at the same index', async () => {
    const { service, client } = setup({ docs: [doc, replaced] });
    const out = await service.edit(user, replace({ quote: 'Draft', text: 'Final' }));
    const requests = client.batchUpdate.mock.calls[0][1];
    const start = requests[0].deleteContentRange.range.startIndex;
    expect(requests[0].deleteContentRange.range).toEqual({ startIndex: start, endIndex: start + 5, tabId: 't.c' });
    expect(requests[1]).toEqual({ insertText: { location: { index: start, tabId: 't.c' }, text: 'Final' } });
    expect(out).toMatchObject({ saved: true, paragraph: 'Final claim here.' });
  });

  it('treats the same quote in another tab as no conflict', async () => {
    // "claim" is in Findings once and in Framework once; scoped to Findings it matches once.
    const both = researchDoc(threeTabs({ b: [head('Framework'), { text: 'A claim.' }, { text: '' }], c: findingsWith('One claim.') }));
    const after = researchDoc(threeTabs({ b: [head('Framework'), { text: 'A claim.' }, { text: '' }], c: findingsWith('One result.') }), 'rev-2');
    const { service, client } = setup({ docs: [both, after] });
    expect(await service.edit(user, replace({ quote: 'claim', text: 'result' }))).toMatchObject({ saved: true });
    expect(client.batchUpdate.mock.calls[0][1][0].deleteContentRange.range.tabId).toBe('t.c');
  });

  it('is ambiguous when the quote repeats inside the section, and not found when absent', async () => {
    const { service, client } = setup({ docs: [doc] });
    expect(await codeOf(service.edit(user, replace({ quote: 'claim' })))).toBe('QUOTE_AMBIGUOUS');
    expect(await codeOf(service.edit(user, replace({ quote: 'absent words' })))).toBe('QUOTE_NOT_FOUND');
    expect(client.batchUpdate).not.toHaveBeenCalled();
  });

  it('does not find a quote that only exists in another tab, or in the heading', async () => {
    const { service } = setup({ docs: [doc] });
    expect(await codeOf(service.edit(user, replace({ quote: 'Sample framework' })))).toBe('QUOTE_NOT_FOUND');
    expect(await codeOf(service.edit(user, replace({ quote: 'Findings' })))).toBe('QUOTE_NOT_FOUND');
  });

  it('needs a quote and single-line text', async () => {
    const { service, client } = setup({ docs: [doc] });
    expect(await codeOf(service.edit(user, replace({ quote: undefined })))).toBe('QUOTE_NOT_FOUND');
    expect(await codeOf(service.edit(user, replace({ quote: 'Draft', text: 'a\nb' })))).toBe('EDIT_TEXT_INVALID');
    expect(client.getDocument).not.toHaveBeenCalled();
  });

  it('reports saved: false when the old quote is still there after the write', async () => {
    const { service } = setup({ docs: [doc, doc] });
    expect(await service.edit(user, replace({ quote: 'Draft', text: 'Final' }))).toMatchObject({ saved: false, reason: 'not-verified' });
  });
});

describe('GoogleDocEditService.setupSections', () => {
  it('refuses duplicate section titles at input, before any Google call', () => {
    expect(setupSectionsInput.safeParse({ ...ids, titles: ['Findings', 'findings'] }).success).toBe(false);
    expect(setupSectionsInput.parse(ids).titles).toEqual(['Relevant Past Data', 'Framework', 'Findings']);
  });

  const blank = (title: string) => researchDoc([{ tabId: 't.0', title, paragraphs: [{ text: '' }] }]);
  const titles = ['Relevant Past Data', 'Framework', 'Findings'];
  const withNewTabs = researchDoc([
    { tabId: 't.0', title: 'Relevant Past Data', paragraphs: [{ text: '' }] },
    { tabId: 't.1', title: 'Framework', paragraphs: [{ text: '' }] },
    { tabId: 't.2', title: 'Findings', paragraphs: [{ text: '' }] },
  ], 'rev-2');

  it('renames a blank default tab, adds the missing tabs, then gives each new tab a Heading 1', async () => {
    const done = researchDoc(threeTabs(), 'rev-3');
    const { service, client } = setup({ docs: [blank('Tab 1'), withNewTabs, done] });
    const out = await service.setupSections(user, { ...ids, titles });
    expect(client.batchUpdate.mock.calls[0][1]).toEqual([
      { updateDocumentTabProperties: { tabProperties: { tabId: 't.0', title: 'Relevant Past Data' }, fields: 'title' } },
      { addDocumentTab: { tabProperties: { title: 'Framework' } } },
      { addDocumentTab: { tabProperties: { title: 'Findings' } } },
    ]);
    expect(client.batchUpdate.mock.calls[0][2]).toBe('rev-1');
    const headings = client.batchUpdate.mock.calls[1][1];
    expect(headings).toHaveLength(6);
    expect(headings[1].updateParagraphStyle).toMatchObject({ range: { tabId: 't.0', startIndex: 1, endIndex: 20 }, paragraphStyle: { namedStyleType: 'HEADING_1' } });
    expect(client.batchUpdate.mock.calls[1][2]).toBe('rev-2');
    expect(out.revisionId).toBe('rev-3');
    expect(out.sections).toEqual([
      { title: 'Relevant Past Data', tabId: 't.a', headingId: 'h.relevantpastdata', created: true },
      { title: 'Framework', tabId: 't.b', headingId: 'h.framework', created: true },
      { title: 'Findings', tabId: 't.c', headingId: 'h.findings', created: true },
    ]);
  });

  it('is idempotent: with every tab present it writes nothing and reports created: false', async () => {
    const { service, client } = setup({ docs: [researchDoc(threeTabs())] });
    const out = await service.setupSections(user, { ...ids, titles });
    expect(client.batchUpdate).not.toHaveBeenCalled();
    expect(out.sections.map((s) => s.created)).toEqual([false, false, false]);
    expect(out.sections.map((s) => s.tabId)).toEqual(['t.a', 't.b', 't.c']);
  });

  it('adds only the missing tabs and never renames a tab that has content', async () => {
    const partial = researchDoc([{ tabId: 't.0', title: 'Tab 1', paragraphs: [{ text: 'Consultant notes' }] }]);
    const { service, client } = setup({ docs: [partial, partial, partial] });
    // The fake never shows the new tab, so setup stops after the first write; that write is what is checked.
    await expect(service.setupSections(user, { ...ids, titles: ['Findings'] })).rejects.toBeDefined();
    const first = client.batchUpdate.mock.calls[0][1];
    expect(first).toEqual([{ addDocumentTab: { tabProperties: { title: 'Findings' } } }]);
  });
});
