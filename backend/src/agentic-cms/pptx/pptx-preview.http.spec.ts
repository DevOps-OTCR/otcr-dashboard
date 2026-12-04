import { INestApplication, Logger, Module, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { AuthGuard } from '../../auth/auth.guard';
import { AuthModule } from '../../auth/auth.module';
import { AuthService } from '../../auth/auth.service';
import { getVerifiedUser } from '../../common/utils/verify';
import { PrismaService } from '../../prisma/prisma.service';
import { AgenticCmsModule } from '../agentic-cms.module';
import { GraphError, MicrosoftGraphService } from './microsoft-graph.service';

// The real route, global guard, access rules and preview service. Only sign-in verification, the
// database and Microsoft are faked.

jest.mock('../../common/utils/verify', () => ({ getVerifiedUser: jest.fn() }));
const verify = jest.mocked(getVerifiedUser);
const resolveUser = jest.fn();
const isEmailAllowed = jest.fn();

@Module({
  providers: [AuthGuard, { provide: AuthService, useValue: { getUserByEmail: resolveUser, isEmailAllowed } }],
  exports: [AuthGuard, AuthService],
})
class TestAuthModule {}

const LINK = 'https://tenant.sharepoint.com/_layouts/15/embed.aspx?access_token=synthetic-secret';
const DECK = 'https://tenant.sharepoint.com/:p:/g/deck';

describe('POST /agentic-cms/pptx/preview', () => {
  let app: INestApplication;
  let base: string;
  let settings: Record<string, string | undefined>;
  let role: string;
  let member: boolean;
  let sprint: 'DRAFT' | 'RELEASED';
  let fileUrl: string;
  let logged: string;
  const prisma = {
    project: { findUnique: jest.fn() }, deliverable: { findFirst: jest.fn() }, submission: { findFirst: jest.fn() },
  };
  const graph = { isConfigured: jest.fn(), resolveLink: jest.fn(), fileName: jest.fn(), createPreviewLink: jest.fn() };

  const ids = { projectId: 'project', deliverableId: 'deliverable', submissionId: 'submission' };
  const request = (body: object = ids, authorization: string | null = 'Bearer verified-token') => fetch(`${base}/agentic-cms/pptx/preview`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(authorization ? { authorization } : {}) }, body: JSON.stringify(body),
  });
  const refused = async (response: Response, status: number, code?: string) => {
    const text = await response.text();
    expect([response.status, text.includes('synthetic-secret')]).toEqual([status, false]);
    if (code) expect(JSON.parse(text)).toMatchObject({ code });
  };
  const expectNoGraph = () => {
    for (const call of [graph.resolveLink, graph.fileName, graph.createPreviewLink]) expect(call).not.toHaveBeenCalled();
  };

  beforeEach(async () => {
    jest.resetAllMocks();
    logged = '';
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => { logged += JSON.stringify(args); });
    }
    settings = { AGENTIC_CMS_ENABLED: 'true', AGENTIC_CMS_ALLOWED_EMAILS: 'pilot@illinois.edu' };
    role = 'CONSULTANT'; member = true; sprint = 'RELEASED'; fileUrl = DECK;
    verify.mockResolvedValue('pilot@illinois.edu');
    isEmailAllowed.mockResolvedValue(true);
    resolveUser.mockImplementation(async () => ({ id: 'reader', email: 'pilot@illinois.edu', role, active: true }));
    prisma.project.findUnique.mockImplementation(async ({ where }) =>
      (where.id === 'project' ? { id: 'project', pmId: 'other', members: member ? [{ userId: 'reader' }] : [] } : null));
    prisma.deliverable.findFirst.mockImplementation(async ({ where }) => {
      const [scope, record] = where.AND;
      return record.id === 'deliverable' && (!scope.sprint || scope.sprint.is.status === sprint) ? { id: 'deliverable' } : null;
    });
    prisma.submission.findFirst.mockImplementation(async ({ where }) => (where.id === 'submission' && where.deliverableId === 'deliverable'
      ? { id: 'submission', fileUrl, fileName: 'submission-v1.url', version: 1, submittedAt: new Date(), deliverable: { title: 'Deck' } } : null));
    graph.isConfigured.mockReturnValue(true);
    graph.resolveLink.mockResolvedValue({ itemId: 'item', driveId: 'drive', eTag: '"1"', directDownload: false });
    graph.fileName.mockResolvedValue('Deck.PPTX');
    graph.createPreviewLink.mockResolvedValue(LINK);

    const module = await Test.createTestingModule({ imports: [AgenticCmsModule, AuthModule] })
      .overrideModule(AuthModule).useModule(TestAuthModule)
      .overrideProvider(PrismaService).useValue(prisma)
      .overrideProvider(MicrosoftGraphService).useValue(graph)
      .useMocker((token) => (token === ConfigService ? { get: (key: string) => settings[key] } : undefined))
      .compile();
    app = module.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });
  afterEach(async () => {
    await app?.close();
    expect(logged).not.toContain('synthetic-secret');
    jest.restoreAllMocks();
  });

  it('gives a project member an uncached link, for the file in the CMS submission', async () => {
    const response = await request();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ url: LINK });
    expect(graph.resolveLink).toHaveBeenCalledWith(DECK, expect.any(AbortSignal));
  });

  it('creates a new link every time', async () => {
    await request();
    await request();
    expect(graph.createPreviewLink).toHaveBeenCalledTimes(2);
  });

  it.each([undefined, 'false', 'TRUE'])('does nothing when the flag is %s, before checking sign-in', async (flag) => {
    settings.AGENTIC_CMS_ENABLED = flag;
    await refused(await request(), 404);
    expect(verify).not.toHaveBeenCalled();
    expectNoGraph();
  });

  it('refuses unverified, unenrolled, inactive and non-pilot users', async () => {
    await refused(await request(ids, null), 401);
    await refused(await request(ids, 'Bearer pilot@illinois.edu'), 401);
    isEmailAllowed.mockResolvedValueOnce(false);
    await refused(await request(), 401);
    resolveUser.mockResolvedValueOnce({ id: 'reader', email: 'pilot@illinois.edu', role, active: false });
    await refused(await request(), 401);
    settings.AGENTIC_CMS_ALLOWED_EMAILS = 'other@illinois.edu';
    expect([403, 404]).toContain((await request()).status);
    expectNoGraph();
  });

  it('gives the same answer for every record the user cannot see, with no Microsoft call', async () => {
    member = false;
    await refused(await request(), 404, 'NOT_FOUND_OR_FORBIDDEN');
    member = true;
    sprint = 'DRAFT';
    await refused(await request(), 404, 'NOT_FOUND_OR_FORBIDDEN');
    sprint = 'RELEASED';
    for (const other of [{ projectId: 'other' }, { deliverableId: 'other' }, { submissionId: 'other' }]) {
      await refused(await request({ ...ids, ...other }), 404, 'NOT_FOUND_OR_FORBIDDEN');
    }
    expectNoGraph();
  });

  it('never accepts a file link, or missing or unusual IDs, from the browser', async () => {
    for (const body of [{ ...ids, fileUrl: DECK }, { ...ids, url: DECK }, { projectId: 'project' }, { ...ids, submissionId: '' }, { ...ids, submissionId: 'a\nb' }, { ...ids, submissionId: { not: '' } }]) {
      await refused(await request(body), 400);
    }
    expectNoGraph();
  });

  it.each(['https://docs.google.com/document/d/1', 'https://1drv.ms/p/s!abc', 'https://sharepoint.com.evil.test/:p:/g/x', 'not a url'])('does not send %s to Microsoft', async (link) => {
    fileUrl = link;
    await refused(await request(), 400, 'DECK_PREVIEW_UNSUPPORTED');
    expectNoGraph();
  });

  it.each(['Notes.docx', 'Budget.xlsx', 'Deck.pptx.exe', 'Deck.pptm', ''])('creates no link for a file named "%s"', async (name) => {
    graph.fileName.mockResolvedValue(name);
    await refused(await request(), 400, 'DECK_PREVIEW_UNSUPPORTED');
    expect(graph.createPreviewLink).not.toHaveBeenCalled();
  });

  const changes: [string, () => void, number][] = [
    ['project access is removed', () => { member = false; }, 404],
    ['the flag is turned off', () => { settings.AGENTIC_CMS_ENABLED = 'false'; }, 404],
    ['the submission link is replaced', () => { fileUrl = `${DECK}2`; }, 503],
  ];
  it.each(changes)('creates no link if %s while the file is checked', async (_name, change, status) => {
    graph.fileName.mockImplementation(async () => { change(); return 'Deck.pptx'; });
    await refused(await request(), status);
    expect(graph.createPreviewLink).not.toHaveBeenCalled();
  });
  it.each(changes)('does not hand over a link if %s while it is created', async (_name, change, status) => {
    graph.createPreviewLink.mockImplementation(async () => { change(); return LINK; });
    await refused(await request(), status);
  });

  it.each([
    ['FORBIDDEN', 403, 'DECK_PREVIEW_NO_ACCESS'], ['NOT_FOUND', 403, 'DECK_PREVIEW_NO_ACCESS'],
    ['AUTH_FAILED', 503, 'DECK_PREVIEW_NOT_CONFIGURED'], ['UNKNOWN', 503, 'DECK_PREVIEW_UNAVAILABLE'],
  ] as const)('turns a Microsoft %s error into a safe message', async (code, status, expected) => {
    graph.createPreviewLink.mockRejectedValue(new GraphError(code, `detail ${LINK}`));
    await refused(await request(), status, expected);
  });

  it('never returns or logs the details of an unexpected error', async () => {
    graph.createPreviewLink.mockRejectedValue(new TypeError(`fetch failed for ${LINK}`));
    await refused(await request(), 503, 'DECK_PREVIEW_UNAVAILABLE');
    expect(logged).toContain('TypeError');
  });

  it('says when Microsoft is not set up, without calling it', async () => {
    graph.isConfigured.mockReturnValue(false);
    await refused(await request(), 503, 'DECK_PREVIEW_NOT_CONFIGURED');
    expectNoGraph();
  });
});
