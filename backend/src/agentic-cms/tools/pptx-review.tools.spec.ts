import { deckHash, deckVersionOf, PptxSubmissionService } from '../pptx/pptx-submission.service';
import { PptxReviewTools } from './pptx-review.tools';
import type { ToolContext } from './tool.types';

const source = { deliverableId: 'deliverable', submissionId: 'submission' };
const etag = '"reviewed,1"';
const deckVersion = deckVersionOf({ etag, hash: deckHash(Buffer.from('reviewed content')), itemId: 'item', driveId: 'drive' });
const deck = (over: Record<string, unknown> = {}) => ({
  id: 'submission', fileUrl: 'https://tenant.sharepoint.com/submitted', fileName: 'Deck v1.pptx', version: 1,
  submittedAt: new Date('2026-11-10T10:00:00.000Z'), deliverable: { title: 'Kickoff deck' }, ...over,
});

describe('PowerPoint submission authorization and snapshot binding', () => {
  let tools: PptxReviewTools;
  let graph: { resolveLink: jest.Mock; downloadPptx: jest.Mock; uploadPptx: jest.Mock; isConfigured: jest.Mock };
  let access: { assertDocumentAccess: jest.Mock };
  let prisma: { submission: { findFirst: jest.Mock } };
  let writer: { writeComments: jest.Mock };
  let flags: { assertAgenticCmsEnabledFor: jest.Mock };
  let controller: AbortController;
  let ctx: ToolContext;
  beforeEach(() => {
    graph = { resolveLink: jest.fn().mockResolvedValue({ itemId: 'item', driveId: 'drive', eTag: etag }),
      downloadPptx: jest.fn().mockResolvedValue(Buffer.from('reviewed content')),
      uploadPptx: jest.fn().mockResolvedValue({ status: 200, newEtag: '"next,2"' }), isConfigured: jest.fn().mockReturnValue(true) };
    access = { assertDocumentAccess: jest.fn().mockResolvedValue(undefined) };
    prisma = { submission: { findFirst: jest.fn().mockResolvedValue(deck())  } };
    writer = { writeComments: jest.fn().mockResolvedValue({ buffer: Buffer.from('modified'), legacy: false, commentCount: 1 }) };
    flags = { assertAgenticCmsEnabledFor: jest.fn() };
    controller = new AbortController();
    ctx = { user: { id: 'reviewer', email: 'reviewer@example.test', role: 'LC' }, projectId: 'selected-project', conversationId: 'conv1', signal: controller.signal, addSources: jest.fn() };
    tools = new PptxReviewTools(graph as never, { extractDeck: jest.fn().mockResolvedValue({ slideCount: 1,
      slides: [{ index: 1, sldId: '256', shapes: [], speakerNotes: '' }] }) } as never,
    writer as never, { isVisionEnabled: () => false } as never, new PptxSubmissionService(flags as never, prisma as never, access as never), { listLayouts: async () => [] } as never);
  });
  const fetchDeck = () => tools.tools.find((tool) => tool.name === 'fetch_pptx_content')!.run(source, ctx);
  const post = (override = {}, context = ctx) => tools.tools.find((tool) => tool.name === 'add_pptx_comments')!.run({
    ...source, deckVersion, findings: [{ slideIndex: 1, severity: 'MINOR', comment: 'Cite the figure' }], ...override,
  }, context);

  it('loads only the authorized CMS submission and rejects arbitrary URL arguments', async () => {
    const tool = tools.tools.find((item) => item.name === 'fetch_pptx_content')!;
    expect(tool.input.safeParse({ url: 'https://attacker.test/a.pptx' }).success).toBe(false);
    await fetchDeck();
    expect(access.assertDocumentAccess).toHaveBeenCalledWith(ctx.user, { projectId: 'selected-project', deliverableId: 'deliverable' }, 'view');
    expect(prisma.submission.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'submission', deliverableId: 'deliverable' } }));
    expect(graph.resolveLink).toHaveBeenCalledWith('https://tenant.sharepoint.com/submitted', ctx.signal);
  });

  it('denies unauthorized records before opening remote files', async () => {
    access.assertDocumentAccess.mockRejectedValue(new Error('unavailable'));
    await expect(fetchDeck()).rejects.toThrow('unavailable');
    expect(graph.resolveLink).not.toHaveBeenCalled();
  });

  it('requires reviewer authorization even after a permitted read', async () => {
    await fetchDeck();
    access.assertDocumentAccess.mockRejectedValue(new Error('reviewer required'));
    await expect(post()).rejects.toThrow('reviewer required');
    expect(graph.uploadPptx).not.toHaveBeenCalled();
  });

  it('rejects a fabricated wildcard snapshot and snapshots from another user', async () => {
    await fetchDeck();
    expect((await post({ deckVersion: '*' })).content).toContain('stale');
    expect((await post({}, { ...ctx, user: { ...ctx.user, id: 'other-reviewer' } })).content).toContain('stale');
    expect(graph.uploadPptx).not.toHaveBeenCalled();
  });

  // group1/review-integration's review jobs call run() directly with the eTag they stored from the read.
  it('still accepts the exact stored eTag from server code, with every other check in place', async () => {
    const fromServer = (value: unknown) => post({ deckVersion: undefined, etag: value });
    expect((await fromServer(etag)).content).toContain('stale'); // nothing has been read yet
    await fetchDeck();
    for (const wrong of ['', '*', 'reviewed,1', '\\"reviewed,1\\"', undefined]) {
      expect((await fromServer(wrong)).content).toContain('stale');
    }
    // A wrong deckVersion is never rescued by a correct eTag.
    expect((await post({ deckVersion: '000000000000', etag })).content).toContain('stale');
    expect(graph.uploadPptx).not.toHaveBeenCalled();

    expect(JSON.parse((await fromServer(etag)).content)).toMatchObject({ outcome: 'comments_live', commentsPosted: 1 });
    expect(graph.uploadPptx).toHaveBeenCalledTimes(1);
    expect(graph.uploadPptx).toHaveBeenCalledWith(expect.anything(), Buffer.from('modified'), etag, ctx.signal);
  });

  it('gives server code the eTag it needs in the read result', async () => {
    expect(JSON.parse((await fetchDeck()).content)).toMatchObject({ eTag: etag, deckVersion });
  });

  it('detects changed bytes even when metadata incorrectly retains the same eTag', async () => {
    await fetchDeck();
    graph.downloadPptx.mockResolvedValue(Buffer.from('edited content'));
    expect((await post()).content).toContain('stale');
    expect(writer.writeComments).not.toHaveBeenCalled();
    expect(graph.uploadPptx).not.toHaveBeenCalled();
  });

  it('rechecks permissions immediately before uploading', async () => {
    await fetchDeck();
    await post();
    expect(access.assertDocumentAccess.mock.calls.map((call) => call[2])).toEqual(['view', 'comment', 'comment']);
    expect(graph.uploadPptx).toHaveBeenCalledWith(expect.objectContaining({ eTag: etag }), Buffer.from('modified'), etag, ctx.signal);
  });

  it('does not upload when the request aborts during comment generation', async () => {
    await fetchDeck();
    writer.writeComments.mockImplementation(() => { controller.abort(); return { buffer: Buffer.from('modified'), legacy: false, commentCount: 1 }; });
    await expect(post()).rejects.toThrow();
    expect(graph.uploadPptx).not.toHaveBeenCalled();
  });

  it('does no remote work when the feature is disabled', async () => {
    flags.assertAgenticCmsEnabledFor.mockImplementation(() => { throw new Error('disabled'); });
    await expect(fetchDeck()).rejects.toThrow('disabled');
    expect(graph.resolveLink).not.toHaveBeenCalled();
  });
  it('returns a short deckVersion that needs no escaping, and changes with the deck', async () => {
    const version = async () => JSON.parse((await fetchDeck()).content).deckVersion as string;
    const first = await version();
    expect(first).toMatch(/^[0-9a-f]{12}$/);
    expect(await version()).toBe(first);
    graph.downloadPptx.mockResolvedValue(Buffer.from('edited content'));
    expect(await version()).not.toBe(first);
  });

  describe('reading a long deck', () => {
    const readFrom = async (texts: string[], startSlide?: number, listLayouts: () => Promise<unknown[]> = async () => { throw new Error('unsupported deck'); }) => {
      const slides = texts.map((text, i) => ({ index: i + 1, sldId: String(256 + i), shapes: [{ spId: '2', type: 'body', text }], speakerNotes: '' }));
      const reading = new PptxReviewTools(graph as never, { extractDeck: async () => ({ slideCount: slides.length, slides }) } as never,
        writer as never, { isVisionEnabled: () => false } as never,
        new PptxSubmissionService(flags as never, prisma as never, access as never),
        { listLayouts } as never);
      const out = await reading.tools[0].run({ ...source, startSlide }, ctx);
      expect(out.content.length).toBeLessThan(29_000); // the registry must never have to shorten it
      return JSON.parse(out.content);
    };

    it('returns whole slides, and nextStartSlide reaches every slide once', async () => {
      const texts = Array.from({ length: 9 }, (_, i) => `START${i + 1} ${'"quoted" '.repeat(600)} END${i + 1}`);
      const seen: string[] = [];
      for (let start: number | null = 1; start !== null;) {
        const page: { content: string; nextStartSlide: number | null; truncated: boolean } = await readFrom(texts, start);
        expect(page.truncated).toBe(page.nextStartSlide !== null);
        const starts = page.content.match(/START\d/g)!;
        expect(page.content.match(/END\d/g)).toHaveLength(starts.length);
        seen.push(...starts);
        start = page.nextStartSlide;
      }
      expect(seen).toEqual(texts.map((_, i) => `START${i + 1}`));
    });

    it('says when one oversized slide was cut, and still moves past it', async () => {
      expect(await readFrom(['"'.repeat(60_000), 'Next'])).toMatchObject({ truncated: true, nextStartSlide: 2 });
      expect(await readFrom(['x'.repeat(60_000)])).toMatchObject({ truncated: true, nextStartSlide: null });
    });

    it('can still review a deck whose layouts cannot be read, and says that is the reason', async () => {
      const out = await readFrom(['Text']);
      expect(out).toMatchObject({ layouts: [], truncated: false, nextStartSlide: null, startSlide: 1 });
      expect(out.layoutsNote).toContain('could not be read');
    });

    it('says how to fix a deck with no usable layout, and adds no note when there is one', async () => {
      expect((await readFrom(['Text'], 1, async () => [])).layoutsNote).toContain('Keep Source Formatting');
      expect(await readFrom(['Text'], 1, async () => [{ layoutId: 'slideLayout2' }])).not.toHaveProperty('layoutsNote');
    });
  });

  describe('approval', () => {
    const tool = () => tools.tools.find((item) => item.name === 'add_pptx_comments')!;

    it('asks for approval and previews the findings instead of posting', () => {
      expect(tool().requiresApproval).toBe(true);
      const preview = tool().describeForApproval!({ ...source, deckVersion, findings: [
        { slideIndex: 3, severity: 'BLOCKING', comment: 'No source line.' },
        { slideIndex: 4, severity: 'MINOR', comment: 'Axis unit.' },
      ] });
      expect(preview.summary).toBe('Post 2 comments to the PowerPoint');
      expect(preview.items).toEqual([{ where: 'Slide 3', text: '[BLOCKING] No source line.' }, { where: 'Slide 4', text: '[MINOR] Axis unit.' }]);
    });

    const proposal = { ...source, deckVersion, findings: [{ slideIndex: 1, severity: 'MINOR', comment: 'Cite the figure' }] };

    it('refuses before asking when the user is not a reviewer, with no remote work', async () => {
      access.assertDocumentAccess.mockRejectedValue(new Error('reviewer required'));
      await expect(tool().prepareApproval!(proposal, ctx)).rejects.toThrow('reviewer required');
      expect(graph.resolveLink).not.toHaveBeenCalled();
      expect(graph.uploadPptx).not.toHaveBeenCalled();
    });

    it('fails before asking when the deck was not read in this session', async () => {
      await expect(tool().prepareApproval!(proposal, ctx)).rejects.toMatchObject({ note: 'Read deck again' });
    });

    it('says the version was copied wrongly, not that the deck must be read again, when only the copy is wrong', async () => {
      await fetchDeck();
      for (const wrong of ['000000000000', '*', etag, '\\"reviewed,1\\"']) {
        await expect(tool().prepareApproval!({ ...proposal, deckVersion: wrong }, ctx)).rejects.toMatchObject({ note: 'Wrong deck version' });
      }
      expect(graph.uploadPptx).not.toHaveBeenCalled();
    });

    it('lets the model send only deckVersion, never the eTag', () => {
      const accepts = (value: object) => tool().input.safeParse(value).success;
      const { deckVersion: version, ...rest } = proposal;
      expect(accepts(proposal)).toBe(true);
      expect(accepts(rest)).toBe(false);
      expect(accepts({ ...rest, etag })).toBe(false);
      expect(accepts({ ...rest, deckVersion: version, etag })).toBe(false);
    });

    it('names the CMS deliverable, file, version, date and snapshot, without remote work after the read', async () => {
      await fetchDeck();
      graph.resolveLink.mockClear();
      const out = await tool().prepareApproval!(proposal, ctx);
      expect(out).toMatchObject({ deliverable: 'Kickoff deck', file: 'Deck v1.pptx', version: 1, submittedAt: '2026-11-10T10:00:00.000Z' });
      expect(out.snapshot).toMatch(/^[0-9a-f]{12}$/);
      expect(graph.resolveLink).not.toHaveBeenCalled();
    });

    it('tells two submissions with the same slide label apart, and notices a replaced link', async () => {
      await fetchDeck();
      const v1 = await tool().prepareApproval!(proposal, ctx);

      const second = { deliverableId: 'deliverable', submissionId: 'submission2' };
      prisma.submission.findFirst.mockResolvedValue(deck({ id: 'submission2', fileName: 'Deck v2.pptx', version: 2, fileUrl: 'https://tenant.sharepoint.com/v2' }));
      graph.downloadPptx.mockResolvedValue(Buffer.from('second deck content'));
      await tools.tools.find((item) => item.name === 'fetch_pptx_content')!.run(second, ctx);
      const secondVersion = deckVersionOf({ etag, hash: deckHash(Buffer.from('second deck content')), itemId: 'item', driveId: 'drive' });
      const v2 = await tool().prepareApproval!({ ...proposal, ...second, deckVersion: secondVersion }, ctx);

      expect([v1.file, v2.file]).toEqual(['Deck v1.pptx', 'Deck v2.pptx']);
      expect([v1.version, v2.version]).toEqual([1, 2]);
      expect(v1.snapshot).not.toBe(v2.snapshot);
      expect(v1.binding).not.toBe(v2.binding);

      prisma.submission.findFirst.mockResolvedValue(deck({ fileUrl: 'https://tenant.sharepoint.com/replaced' }));
      await expect(tool().prepareApproval!(proposal, ctx)).rejects.toMatchObject({ note: 'Read deck again' }); // link no longer matches the read snapshot
    });
  });
});
