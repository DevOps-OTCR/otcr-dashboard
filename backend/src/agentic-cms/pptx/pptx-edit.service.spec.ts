import { PptxEditTools } from '../tools/pptx-edit.tools';
import type { ToolContext } from '../tools/tool.types';
import { templateDeck } from './__fixtures__/template-deck';
import { GraphError } from './microsoft-graph.service';
import { EditPptxInput, editPptxInput } from './pptx-edit.contract';
import { PptxEditService } from './pptx-edit.service';
import { PptxEditorService } from './pptx-editor.service';
import { PptxReaderService } from './pptx-reader.service';
import { deckHash, deckVersionOf, PptxSubmissionService } from './pptx-submission.service';

// The real editor, save service and submission service over a fake OneDrive file that, like the
// real one, accepts an upload only when If-Match is its current version.

const URL_1 = 'https://tenant.sharepoint.com/deck';
const ids = { deliverableId: 'd1', submissionId: 's1' };
const editor = new PptxEditorService();

async function setup(deck?: Buffer) {
  const original = deck ?? await templateDeck();
  const file = { content: original, version: 1 };
  const etag = () => `"v${file.version}"`;
  const write = (content: Buffer) => { file.content = content; file.version++; };
  const log: string[] = [];
  const controller = new AbortController();

  const graph = {
    isConfigured: () => true,
    resolveLink: jest.fn(async () => ({ itemId: 'item', driveId: 'drive', eTag: etag(), directDownload: false })),
    currentETag: jest.fn(async () => etag()),
    downloadPptx: jest.fn(async () => file.content),
    uploadPptx: jest.fn(async (_ref: unknown, content: Buffer, ifMatch: string): Promise<{ status: number; newEtag?: string }> => {
      log.push('upload');
      if (ifMatch !== etag()) return { status: 412 };
      write(content);
      return { status: 200, newEtag: etag() };
    }),
  };
  const submission = {
    id: 's1', fileUrl: URL_1, fileName: 'Deck.pptx', version: 1,
    submittedAt: new Date('2026-11-10T10:00:00.000Z'), deliverable: { title: 'Kickoff deck' },
  };
  const prisma = { submission: { findFirst: jest.fn(async () => ({ ...submission })) } };
  const access = { assertDocumentAccess: jest.fn(async () => { log.push('access'); }) };
  const flags = { assertAgenticCmsEnabledFor: jest.fn(() => { log.push('flag'); }) };
  const submissions = new PptxSubmissionService(flags as never, prisma as never, access as never);
  const service = new PptxEditService(graph as never, editor, submissions, new PptxReaderService());
  const ctx: ToolContext = {
    user: { id: 'lc', email: 'lc@example.test', role: 'LC' }, projectId: 'p1', conversationId: 'c1', signal: controller.signal, addSources: async () => [],
  };
  const read = () => submissions.remember(ids, ctx, {
    url: submission.fileUrl, etag: etag(), hash: deckHash(file.content), itemId: 'item', driveId: 'drive', capturedAt: Date.now(),
  });
  read();
  const input = (after = 'Market Sizing', before = 'Sample Workstream Title'): EditPptxInput => editPptxInput.parse({
    ...ids, deckVersion: deckVersionOf({ etag: etag(), hash: deckHash(file.content), itemId: 'item', driveId: 'drive' }), op: 'revise_slide', slideId: '256', changes: [{ shapeId: '49', before, after }],
  });
  return { original, file, write, log, controller, graph, submission, prisma, access, flags, submissions, service, ctx, read, input };
}
const codeOf = (promise: Promise<unknown>) => promise.then(() => 'ALLOWED', (error) => error.code ?? error.message);
/** What a consultant saving in PowerPoint would leave behind. */
const manualEdit = () => templateDeck({ replace: [{ path: 'ppt/slides/slide2.xml', from: 'First point', to: 'Manual edit' }] });

afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });

describe('PptxEditService.approvalTarget', () => {
  describe('withheld slides (Group 1 rule)', () => {
    const cover = (from: string, to: string) => templateDeck({ replace: [{ path: 'ppt/slides/slide1.xml', from, to }] });
    it.each([
      ['hidden in PowerPoint', () => cover('<p:sld xmlns', '<p:sld show="0" xmlns')],
      ['marked in its text', () => cover('Workstream Title', 'Workstream Title [CONFIDENTIAL]')],
    ])('refuses to edit a slide %s, before building the edit or showing a card', async (_name, deck) => {
      const { service, graph, ctx, input, log } = await setup(await deck());
      const apply = jest.spyOn(editor, 'apply');
      const error = await service.approvalTarget(input(), ctx).catch((caught) => caught);
      expect(error).toMatchObject({ code: 'SLIDE_WITHHELD' });
      expect(error.message).not.toMatch(/Workstream|CONFIDENTIAL/);
      expect(apply).not.toHaveBeenCalled();
      expect(await codeOf(service.edit(input(), ctx))).toBe('SLIDE_WITHHELD');
      expect(graph.uploadPptx).not.toHaveBeenCalled();
      expect(log).not.toContain('upload');
    });

    it('still edits visible slides and adds slides when another slide is withheld', async () => {
      const deck = await templateDeck({ replace: [{ path: 'ppt/slides/slide2.xml', from: '<p:sld xmlns', to: '<p:sld show="0" xmlns' }] });
      const { service, ctx, input, file } = await setup(deck);
      expect((await service.approvalTarget(input(), ctx)).section).toBe('Slide 1 › Title');
      const [layout] = await editor.listLayouts(file.content);
      const add = editPptxInput.parse({ ...input(), op: 'add_slide', slideId: undefined, changes: undefined,
        afterSlideId: '300', layoutId: layout.layoutId, title: 'A finding', text: ['One point'], source: 'Survey' });
      await expect(service.approvalTarget(add, ctx)).resolves.toMatchObject({ file: 'Deck.pptx' });
    });
  });

  it('names the file and the resolved slide, and uploads nothing', async () => {
    const { service, graph, ctx, input, original } = await setup();
    expect(await service.approvalTarget(input(), ctx)).toEqual({
      section: 'Slide 1 › Title', deliverable: 'Kickoff deck', file: 'Deck.pptx', version: 1,
      submittedAt: '2026-11-10T10:00:00.000Z', snapshot: deckHash(original).slice(0, 12), binding: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(graph.uploadPptx).not.toHaveBeenCalled();
  });

  it('never offers an edit that cannot be made', async () => {
    const { service, ctx, input } = await setup();
    expect(await codeOf(service.approvalTarget(input('x', 'Not on the slide'), ctx))).toBe('TEXT_NOT_FOUND');
  });

  it('gives a different binding for a new submission version', async () => {
    const { service, submission, ctx, input } = await setup();
    const first = await service.approvalTarget(input(), ctx);
    submission.version = 2;
    expect((await service.approvalTarget(input(), ctx)).binding).not.toBe(first.binding);
  });

  it('asks for a read, instead of saying the deck changed, when there is no recent read by this user', async () => {
    const { service, graph, ctx, input } = await setup();
    expect(await codeOf(service.approvalTarget(input(), { ...ctx, user: { ...ctx.user, id: 'other' } }))).toBe('READ_REQUIRED');
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 31 * 60_000);
    expect(await codeOf(service.approvalTarget(input(), ctx))).toBe('READ_REQUIRED');
    expect(graph.resolveLink).not.toHaveBeenCalled();
  });

  it('says the version was copied wrongly, not that the deck changed, when only the copy is wrong', async () => {
    const { service, graph, ctx, input } = await setup();
    for (const deckVersion of ['*', '"v1"', '\\"v1\\"', 'a41f09c27be3']) {
      expect([deckVersion, await codeOf(service.approvalTarget({ ...input(), deckVersion }, ctx))]).toEqual([deckVersion, 'VERSION_MISMATCH']);
      expect(await codeOf(service.edit({ ...input(), deckVersion }, ctx))).toBe('VERSION_MISMATCH');
    }
    expect(graph.uploadPptx).not.toHaveBeenCalled();
    expect(graph.resolveLink).not.toHaveBeenCalled();
  });
});

describe('PptxEditService.edit', () => {
  it('saves, confirms the saved deck, and needs a new read before the next edit', async () => {
    const { service, graph, file, ctx, input, read } = await setup();
    const first = input();
    expect(await service.edit(first, ctx)).toEqual({ schemaVersion: '1', saved: true, reason: null, slideId: '256' });
    expect(graph.uploadPptx).toHaveBeenCalledWith(expect.objectContaining({ eTag: '"v1"' }), expect.any(Buffer), '"v1"', ctx.signal);
    expect(await codeOf(service.edit(first, ctx))).toBe('READ_REQUIRED');

    read();
    expect(await codeOf(service.edit(first, ctx))).toBe('VERSION_MISMATCH'); // an edit based on the earlier read
    expect(await service.edit(input('Market Entry', 'Market Sizing'), ctx)).toMatchObject({ saved: true });
    expect(file.version).toBe(3);
    expect(await editor.describeDeck(file.content)).toContain('Market Entry');
  });

  it('keeps manual changes: edits after the read stop the save, and a new read builds on them', async () => {
    const { service, graph, file, write, ctx, input, read } = await setup();
    const stale = input();
    const manual = await manualEdit();
    write(manual);
    expect(await codeOf(service.approvalTarget(stale, ctx))).toBe('DECK_CHANGED');
    expect(await codeOf(service.edit(stale, ctx))).toBe('DECK_CHANGED');
    expect(graph.uploadPptx).not.toHaveBeenCalled();
    expect(file.content).toBe(manual);

    read();
    expect(await service.edit(input(), ctx)).toMatchObject({ saved: true });
    const saved = await editor.describeDeck(file.content);
    expect(saved).toContain('Manual edit');
    expect(saved).toContain('Market Sizing');
  });

  it('keeps a manual change saved just before the upload', async () => {
    const { service, graph, file, write, ctx, input } = await setup();
    const manual = await manualEdit();
    const upload = graph.uploadPptx.getMockImplementation()!;
    graph.uploadPptx.mockImplementation(async (...args) => { write(manual); return upload(...args); });
    expect(await codeOf(service.edit(input(), ctx))).toBe('DECK_CHANGED');
    expect(file.content).toBe(manual);
  });

  it('refuses changed content even if the version did not change', async () => {
    const { service, graph, file, ctx, input } = await setup();
    const edit = input(); // based on the deck as it was read
    file.content = await manualEdit();
    expect(await codeOf(service.edit(edit, ctx))).toBe('DECK_CHANGED');
    expect(graph.uploadPptx).not.toHaveBeenCalled();
  });

  it('checks access and the flag right before the upload', async () => {
    const { service, access, log, ctx, input } = await setup();
    await service.edit(input(), ctx);
    const before = log.slice(0, log.indexOf('upload'));
    expect(before.slice(-3)).toEqual(['access', 'flag', 'flag']);
    expect((access.assertDocumentAccess.mock.calls as unknown[][]).every((call) => call[2] === 'edit')).toBe(true);
  });

  it.each([
    ['access is removed', (env: Awaited<ReturnType<typeof setup>>) => env.access.assertDocumentAccess.mockRejectedValue(new Error('denied')), 'denied'],
    ['the link is replaced', (env: Awaited<ReturnType<typeof setup>>) => { env.submission.fileUrl = `${URL_1}2`; }, 'DECK_CHANGED'],
    ['the flag is turned off', (env: Awaited<ReturnType<typeof setup>>) => env.flags.assertAgenticCmsEnabledFor.mockImplementation(() => { throw new Error('disabled'); }), 'disabled'],
    ['the user leaves', (env: Awaited<ReturnType<typeof setup>>) => env.controller.abort(new Error('aborted')), 'aborted'],
  ])('uploads nothing when %s while the edit is being built', async (_name, change, code) => {
    const env = await setup();
    jest.spyOn(editor, 'apply').mockImplementationOnce(async (buffer, input) => {
      const built = await new PptxEditorService().apply(buffer, input);
      change(env);
      return built;
    });
    expect(await codeOf(env.service.edit(env.input(), env.ctx))).toBe(code);
    expect(env.graph.uploadPptx).not.toHaveBeenCalled();
  });

  it('makes no remote call for a user who may not edit', async () => {
    const { service, access, graph, ctx, input } = await setup();
    access.assertDocumentAccess.mockRejectedValue(new Error('denied'));
    expect(await codeOf(service.approvalTarget(input(), ctx))).toBe('denied');
    expect(await codeOf(service.edit(input(), ctx))).toBe('denied');
    expect(graph.resolveLink).not.toHaveBeenCalled();
  });

  it.each([
    [412, 'DECK_CHANGED'], [423, 'DECK_LOCKED'], [401, 'DECK_NO_EDIT_ACCESS'], [403, 'DECK_NO_EDIT_ACCESS'], [404, 'DECK_SAVE_FAILED'], [429, 'DECK_SAVE_FAILED'],
  ])('reports HTTP %i as %s, without checking the deck again', async (status, code) => {
    const { service, graph, ctx, input } = await setup();
    graph.uploadPptx.mockResolvedValue({ status });
    expect(await codeOf(service.edit(input(), ctx))).toBe(code);
    expect(graph.currentETag).not.toHaveBeenCalled();
  });

  it('treats a sign-in failure before the upload as not sent', async () => {
    const { service, graph, ctx, input } = await setup();
    graph.uploadPptx.mockRejectedValue(new GraphError('AUTH_FAILED', 'Sign in again.'));
    expect(await codeOf(service.edit(input(), ctx))).toBe('AUTH_FAILED');
    expect(graph.currentETag).not.toHaveBeenCalled();
  });
});

describe('PptxEditService: uploads with no clear answer', () => {
  const lost: [string, () => Promise<{ status: number }>][] = [
    ['a timeout', async () => { throw new DOMException('timed out', 'TimeoutError'); }],
    ['HTTP 503', async () => ({ status: 503 })],
    ['HTTP 408', async () => ({ status: 408 })],
  ];

  it.each(lost)('reports %s as saved only when the deck shows the edit, and never uploads twice', async (_name, answer) => {
    const applied = await setup();
    const upload = applied.graph.uploadPptx.getMockImplementation()!;
    applied.graph.uploadPptx.mockImplementation(async (...args) => { await upload(...args); return answer(); });
    expect(await applied.service.edit(applied.input(), applied.ctx)).toMatchObject({ saved: true });
    expect(applied.graph.uploadPptx).toHaveBeenCalledTimes(1);

    const missing = await setup();
    missing.graph.uploadPptx.mockImplementation(answer);
    const input = missing.input();
    expect(await missing.service.edit(input, missing.ctx)).toMatchObject({ saved: false, reason: 'not-verified' });
    expect(missing.graph.uploadPptx).toHaveBeenCalledTimes(1);
    // A retry of the same call is refused until the deck is read again.
    expect(await codeOf(missing.service.edit(input, missing.ctx))).toBe('READ_REQUIRED');
  });

  it('is not verified when the saved deck differs or cannot be read', async () => {
    const differs = await setup();
    differs.graph.uploadPptx.mockImplementation(async () => { differs.write(await manualEdit()); return { status: 200 }; });
    expect(await differs.service.edit(differs.input(), differs.ctx)).toMatchObject({ saved: false, reason: 'not-verified' });

    const unreadable = await setup();
    unreadable.graph.currentETag.mockRejectedValue(new GraphError('UNKNOWN', 'down'));
    expect(await unreadable.service.edit(unreadable.input(), unreadable.ctx)).toMatchObject({ saved: false, reason: 'not-verified' });
  });

  it('reads again, but does not upload again, when the version moves during the check', async () => {
    const { service, graph, ctx, input } = await setup();
    graph.currentETag.mockResolvedValueOnce('"v2"').mockResolvedValueOnce('"v3"').mockResolvedValue('"v3"');
    expect(await service.edit(input(), ctx)).toMatchObject({ saved: true });
    expect(graph.uploadPptx).toHaveBeenCalledTimes(1);
  });

  it.each(['flag', 'abort'])('makes no more remote calls if the %s stops it during the upload', async (kind) => {
    const env = await setup();
    const upload = env.graph.uploadPptx.getMockImplementation()!;
    env.graph.uploadPptx.mockImplementation(async (...args) => {
      const answer = await upload(...args);
      if (kind === 'abort') env.controller.abort();
      else env.flags.assertAgenticCmsEnabledFor.mockImplementation(() => { throw new Error('disabled'); });
      env.graph.downloadPptx.mockClear();
      return answer;
    });
    expect(await env.service.edit(env.input(), env.ctx)).toMatchObject({ saved: false, reason: 'not-verified' });
    expect(env.graph.currentETag).not.toHaveBeenCalled();
    expect(env.graph.downloadPptx).not.toHaveBeenCalled();
  });
});

describe('PptxEditService: simultaneous edits', () => {
  it('saves one of two edits from the same read, even through two submissions', async () => {
    const { service, submissions, graph, ctx, input, file } = await setup();
    const second = { ...input('Second'), submissionId: 's2' };
    submissions.remember(second, ctx, submissions.snapshot(ids, ctx)!);
    const results = await Promise.all([codeOf(service.edit(input('First'), ctx)), codeOf(service.edit(second, ctx))]);
    expect(results.sort()).toEqual(['ALLOWED', 'DECK_CHANGED']);
    expect(graph.uploadPptx).toHaveBeenCalledTimes(1);
    expect(file.version).toBe(2);
  });

  it('runs writes to one file in turn, and a failed one does not block the next', async () => {
    const { submissions } = await setup();
    const log: string[] = [];
    const key = { driveId: 'drive', itemId: 'item' };
    const step = (name: string, fail = false) => submissions.exclusive({ ...key }, async () => {
      log.push(`${name} start`);
      await new Promise((resolve) => setTimeout(resolve, 5));
      log.push(`${name} end`);
      if (fail) throw new Error(name);
    });
    await Promise.allSettled([step('a', true), step('b')]);
    expect(log).toEqual(['a start', 'a end', 'b start', 'b end']);
  });
});

describe('edit_pptx tool', () => {
  it('requires approval, and shows every word it would write', async () => {
    const { service, graph } = await setup();
    const [tool] = new PptxEditTools(service, graph as never).tools;
    expect(tool.requiresApproval).toBe(true);
    const long = 'x'.repeat(400);
    expect(tool.describeForApproval!({ ...ids, op: 'add_slide', title: 'Title', text: [long, 'Two'], source: 'Survey' })).toEqual({
      summary: 'Add a slide to the PowerPoint',
      items: [
        { where: 'Title', text: 'Title' }, { where: 'Text, paragraph 1', text: long },
        { where: 'Text, paragraph 2', text: 'Two' }, { where: 'Source line', text: 'Source: Survey' },
      ],
    });
    expect(tool.describeForApproval!({ ...ids, op: 'revise_slide', changes: [{ shapeId: '3', before: '', after: long }] }).items)
      .toEqual([{ where: 'Shape 3: before', text: '(empty)' }, { where: 'Shape 3: after', text: long }]);
  });

  it('turns edit and Graph errors into safe failures', async () => {
    const { service, graph, ctx, input } = await setup();
    const [tool] = new PptxEditTools(service, graph as never).tools;
    await expect(tool.prepareApproval!(input('x', 'Missing'), ctx)).rejects.toMatchObject({ note: 'Text not found', modelMessage: expect.stringContaining('TEXT_NOT_FOUND') });
    graph.resolveLink.mockRejectedValue(new GraphError('FORBIDDEN', 'No access to this file.'));
    await expect(tool.run(input(), ctx)).rejects.toMatchObject({ note: 'No access to this file.' });
  });
});
