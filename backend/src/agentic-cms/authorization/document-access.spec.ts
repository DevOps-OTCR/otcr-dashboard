import { ConfigService } from '@nestjs/config';
import type { Role } from '@prisma/client';
import { FeatureFlagsService } from '../../feature-flags/feature-flags.service';
import { PrismaService } from '../../prisma/prisma.service';
import { flattenDocument, textHash } from '../documents/google-doc';
import { GoogleDocEditService } from '../documents/google-doc-edit.service';
import { GoogleDocReviewService } from '../documents/google-doc-review.service';
import { PptxEditService } from '../pptx/pptx-edit.service';
import { PptxPreviewService } from '../pptx/pptx-preview.service';
import { PptxSubmissionService } from '../pptx/pptx-submission.service';
import { PptxReviewTools } from '../tools/pptx-review.tools';
import type { ToolContext } from '../tools/tool.types';
import { CmsReadAccessService, CmsReader, DocumentAction } from './cms-read-access.service';

// Real access rules and real Docs/PowerPoint callers; only Prisma, Google and Microsoft are faked.
// Pins that both platforms give the same answer, and that a refused user causes no remote call.

const DOC_URL = 'https://docs.google.com/document/d/1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/edit';
const DECK_URL = 'https://tenant.sharepoint.com/deck';
const ETAG = '"v1,1"';
const doc = { title: 'Paper', revisionId: 'r1', body: { content: [{ startIndex: 1, endIndex: 16, paragraph: { elements: [{ startIndex: 1, endIndex: 16, textRun: { content: 'alpha one here\n' } }] } }] } };
const ids = { projectId: 'p1', deliverableId: 'd1', submissionId: 'sub1' };

type Relation = 'none' | 'member' | 'owner';
type Sprint = 'DRAFT' | 'RELEASED' | null;

function setup(relation: Relation, sprint: Sprint = 'RELEASED') {
  const settings: Record<string, string> = { AGENTIC_CMS_ENABLED: 'true' };
  const state = { relation, url: DOC_URL };
  const prisma = {
    project: {
      findUnique: jest.fn(async () => ({
        id: 'p1', pmId: state.relation === 'owner' ? 'self' : 'someone-else',
        members: state.relation === 'member' ? [{ userId: 'self' }] : [],
      })),
    },
    deliverable: {
      // Applies the part of the real query that hides draft and unassigned workstreams.
      findFirst: jest.fn(async ({ where }: { where: { AND: [{ sprint?: { is: { status: string } } }, { id: string }] } }) => {
        const [scope, record] = where.AND;
        if (record.id !== 'd1') return null;
        return scope.sprint && sprint !== scope.sprint.is.status ? null : { id: 'd1' };
      }),
    },
    submission: {
      findFirst: jest.fn(async () => ({
        id: 'sub1', fileUrl: state.url, fileName: 'File', version: 1,
        submittedAt: new Date('2026-11-10T10:00:00.000Z'), deliverable: { title: 'Week 1' },
      })),
    },
  };
  const flags = new FeatureFlagsService({ get: (key: string) => settings[key] } as ConfigService);
  const db = prisma as unknown as PrismaService;
  const access = new CmsReadAccessService(db, flags);

  const google = {
    isConfigured: () => true,
    serviceAccountEmail: () => 'bot@example.test',
    getDocument: jest.fn(async () => doc),
    insertComment: jest.fn(),
    batchUpdate: jest.fn(),
  };
  const graph = {
    isConfigured: () => true,
    resolveLink: jest.fn(async () => ({ itemId: 'item', driveId: 'drive', eTag: ETAG, directDownload: false })),
    downloadPptx: jest.fn(async () => Buffer.from('deck')),
    uploadPptx: jest.fn(),
    fileName: jest.fn(async () => 'Deck.pptx'),
    createPreviewLink: jest.fn(async () => 'https://tenant.sharepoint.com/embed'),
  };
  const review = new GoogleDocReviewService(db, access, flags, google as never);
  const edits = new GoogleDocEditService(db, access, google as never, flags);
  const submissions = new PptxSubmissionService(flags, db, access);
  const pptx = new PptxReviewTools(
    graph as never,
    { extractDeck: async () => ({ slideCount: 1, slides: [{ index: 1, sldId: '256', shapes: [], speakerNotes: '' }] }) } as never,
    { writeComments: jest.fn() } as never, { isVisionEnabled: () => false } as never,
    submissions, { listLayouts: async () => [] } as never,
  );
  const pptxEdits = new PptxEditService(graph as never, {} as never, submissions, {} as never);
  const previews = new PptxPreviewService(graph as never, submissions);
  return { settings, state, prisma, access, google, graph, review, edits, pptx, pptxEdits, previews };
}

type Env = ReturnType<typeof setup>;
const reader = (role: Role): CmsReader => ({ id: 'self', email: 'pilot@illinois.edu', role });
const context = (role: Role): ToolContext => ({
  user: reader(role) as ToolContext['user'], projectId: 'p1', conversationId: 'c1',
  signal: new AbortController().signal, addSources: async () => [],
});

/** True when the access rules let the call through. Any other failure is a broken test, so rethrow it. */
async function allowed(call: () => Promise<unknown>): Promise<boolean> {
  try {
    await call();
    return true;
  } catch (error) {
    const body = (error as { getResponse?: () => unknown }).getResponse?.();
    if ((body as { code?: string } | undefined)?.code === 'NOT_FOUND_OR_FORBIDDEN') return false;
    throw error;
  }
}

const pptxTool = (env: Env, name: string) => env.pptx.tools.find((tool) => tool.name === name)!;

async function docsCall(env: Env, role: Role, action: DocumentAction): Promise<unknown> {
  env.state.url = DOC_URL;
  const user = reader(role);
  if (action === 'view') return env.review.read(user, ids);
  if (action === 'comment') {
    return env.review.approvalTarget(user, { ...ids, textHash: textHash(flattenDocument(doc)), comments: [{ quote: 'alpha one', comment: 'Tighten.' }] });
  }
  // The section does not exist, so an allowed caller gets past the access check and stops there.
  return env.edits.editApprovalTarget(user, { ...ids, target: { tabId: 'missing' }, op: 'append', text: 'New', revisionId: 'r1' })
    .catch((error) => { if (error.getResponse?.().code !== 'SECTION_NOT_FOUND') throw error; });
}

async function pptxCall(env: Env, role: Role, action: DocumentAction): Promise<unknown> {
  env.state.url = DECK_URL;
  const target = { deliverableId: 'd1', submissionId: 'sub1' };
  if (action === 'view') {
    // Rendering is also a view. Nothing is rendered here, so it makes no remote call of its own.
    await pptxTool(env, 'get_pptx_slide_images').run(target, context(role));
    await env.previews.create(target, { user: reader(role), projectId: 'p1', signal: new AbortController().signal });
    return pptxTool(env, 'fetch_pptx_content').run(target, context(role));
  }
  // Nothing was read first, so an allowed caller gets past the access check and stops there.
  if (action === 'edit') {
    const input = { ...target, deckVersion: 'a41f09c27be3', op: 'revise_slide' as const, slideId: '256', changes: [{ shapeId: '2', before: 'a', after: 'b' }] };
    for (const call of [() => env.pptxEdits.approvalTarget(input, context(role)), () => env.pptxEdits.edit(input, context(role))]) {
      await call().catch((error) => { if (error.code !== 'READ_REQUIRED') throw error; });
    }
    return undefined;
  }
  return pptxTool(env, 'add_pptx_comments').prepareApproval!(
    { ...target, deckVersion: 'a41f09c27be3', findings: [{ slideIndex: 1, severity: 'MINOR', comment: 'Cite it' }] }, context(role),
  ).catch((error) => { if (error.note !== 'Read deck again') throw error; });
}

const roles: Role[] = ['ADMIN', 'LC', 'PM', 'EXECUTIVE', 'CONSULTANT', 'PARTNER'];
const relations: Relation[] = ['none', 'member', 'owner'];
const sprints: Sprint[] = ['RELEASED', 'DRAFT', null];
const cases = roles.flatMap((role) => relations.flatMap((relation) => sprints.map((sprint) => [role, relation, sprint] as const)));

/** The intended rule, written out separately from the implementation. */
function expected(role: Role, relation: Relation, sprint: Sprint) {
  const onProject = role === 'ADMIN' || relation !== 'none';
  const seesDrafts = ['ADMIN', 'LC', 'PM'].includes(role);
  const view = onProject && (sprint === 'RELEASED' || seesDrafts);
  const write = view && (role === 'ADMIN' || role === 'LC' || (role === 'PM' && relation === 'owner'));
  return { view, comment: write, edit: write };
}

describe('document access: Google Docs and PowerPoint follow one rule', () => {
  it.each(cases)('%s, relation=%s, workstream=%s', async (role, relation, sprint) => {
    const want = expected(role, relation, sprint);
    for (const action of ['view', 'comment', 'edit'] as const) {
      const shared = setup(relation, sprint);
      expect([action, await allowed(() => shared.access.assertDocumentAccess(reader(role), ids, action))]).toEqual([action, want[action]]);

      const docs = setup(relation, sprint);
      expect(['docs', action, await allowed(() => docsCall(docs, role, action))]).toEqual(['docs', action, want[action]]);
      if (!want[action]) expect(docs.google.getDocument).not.toHaveBeenCalled();

      const deck = setup(relation, sprint);
      expect(['pptx', action, await allowed(() => pptxCall(deck, role, action))]).toEqual(['pptx', action, want[action]]);
      if (!want[action]) expect(deck.graph.resolveLink).not.toHaveBeenCalled();
    }
  });

  it.each(['view', 'comment', 'edit'] as const)('refuses %s on a deliverable outside the project', async (action) => {
    const { access } = setup('none');
    expect(await allowed(() => access.assertDocumentAccess(reader('ADMIN'), { projectId: 'p1', deliverableId: 'other' }, action))).toBe(false);
  });

  it('treats an unexpected action as a write', async () => {
    const { access } = setup('member');
    expect(await allowed(() => access.assertDocumentAccess(reader('CONSULTANT'), ids, 'view'))).toBe(true);
    expect(await allowed(() => access.assertDocumentAccess(reader('CONSULTANT'), ids, 'publish' as DocumentAction))).toBe(false);
  });

  it.each([
    ['the flag is off', { AGENTIC_CMS_ENABLED: 'false' }],
    ['the user is outside the pilot', { AGENTIC_CMS_ALLOWED_EMAILS: 'other@illinois.edu' }],
  ])('touches no record or remote file when %s', async (_name, settings) => {
    for (const action of ['view', 'comment', 'edit'] as const) {
      const env = setup('owner');
      Object.assign(env.settings, settings);
      await expect(env.access.assertDocumentAccess(reader('ADMIN'), ids, action)).rejects.toThrow();
      await expect(docsCall(env, 'ADMIN', action)).rejects.toThrow();
      await expect(pptxCall(env, 'ADMIN', action)).rejects.toThrow();
      for (const model of [env.prisma.project, env.prisma.deliverable, env.prisma.submission]) {
        for (const query of Object.values(model)) expect(query).not.toHaveBeenCalled();
      }
      expect(env.google.getDocument).not.toHaveBeenCalled();
      expect(env.graph.resolveLink).not.toHaveBeenCalled();
    }
  });

  it('checks again on every call instead of remembering an earlier answer', async () => {
    const env = setup('member');
    expect(await allowed(() => pptxCall(env, 'LC', 'comment'))).toBe(true);
    env.state.relation = 'none';
    expect(await allowed(() => pptxCall(env, 'LC', 'comment'))).toBe(false);
    expect(await allowed(() => docsCall(env, 'LC', 'edit'))).toBe(false);
    expect(await allowed(() => pptxCall(env, 'LC', 'edit'))).toBe(false);
  });
});
