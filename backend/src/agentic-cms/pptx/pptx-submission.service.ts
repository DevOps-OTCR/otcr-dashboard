import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { FeatureFlagsService } from '../../feature-flags/feature-flags.service';
import { PrismaService } from '../../prisma/prisma.service';
import { CmsReadAccessService, CmsReader, DocumentAction } from '../authorization/cms-read-access.service';
import type { ToolContext, ToolOutput } from '../tools/tool.types';
import { ToolFailure } from '../tools/tool.types';
import { GraphError } from './microsoft-graph.service';

/** The parts of a request the access checks need, whether it comes from a bot tool or an HTTP route. */
export type PptxRequest = Pick<ToolContext, 'projectId' | 'signal'> & { user: CmsReader | ToolContext['user'] };
export type PptxTarget = { deliverableId: string; submissionId: string };
export type PptxSnapshot = { url: string; etag: string; hash: string; itemId: string; driveId: string; capturedAt: number };

const SNAPSHOT_TTL_MS = 30 * 60_000;
const MAX_SNAPSHOTS = 100;

export const deckHash = (buffer: Buffer) => createHash('sha256').update(buffer).digest('hex');

/**
 * A short code for the exact deck a user read. The model copies this instead of the eTag, which
 * contains quotation marks that models often escape twice. It only shows which read an edit is
 * based on. It is not a permission, and uploads are always guarded by the server's own eTag.
 */
export const deckVersionOf = (snapshot: Pick<PptxSnapshot, 'etag' | 'hash' | 'itemId' | 'driveId'>) =>
  createHash('sha256').update(JSON.stringify([snapshot.driveId, snapshot.itemId, snapshot.etag, snapshot.hash])).digest('hex').slice(0, 12);

/**
 * What the PowerPoint review and edit tools share: who may use a submission, what each user last
 * read, and one write at a time per file. Snapshots hold hashes and ids, never deck content.
 */
@Injectable()
export class PptxSubmissionService {
  // ponytail: bounded process-local snapshots; a restart requires a fresh read before posting or editing.
  private readonly snapshots = new Map<string, PptxSnapshot>();
  /** The write currently running for each file; the next one waits for it. If-Match covers other processes. */
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(
    private readonly flags: FeatureFlagsService,
    private readonly prisma: PrismaService,
    private readonly access: CmsReadAccessService,
  ) {}

  check(ctx: Pick<PptxRequest, 'user' | 'signal'>): void {
    ctx.signal.throwIfAborted();
    this.flags.assertAgenticCmsEnabledFor(ctx.user.email);
  }

  /** The submission and its stored link, after the access check. The link never comes from tool input. */
  async find(input: PptxTarget, ctx: PptxRequest, action: DocumentAction) {
    this.check(ctx);
    await this.access.assertDocumentAccess(ctx.user as CmsReader, { projectId: ctx.projectId, deliverableId: input.deliverableId }, action);
    const submission = await this.prisma.submission.findFirst({
      where: { id: input.submissionId, deliverableId: input.deliverableId },
      select: { id: true, fileUrl: true, fileName: true, version: true, submittedAt: true, deliverable: { select: { title: true } } },
    });
    this.check(ctx);
    if (!submission) throw new ToolFailure('Submission unavailable', 'The requested CMS submission is unavailable.');
    return submission;
  }

  private key(input: PptxTarget, ctx: ToolContext): string {
    return JSON.stringify([ctx.user.id, ctx.projectId, input.deliverableId, input.submissionId]);
  }

  remember(input: PptxTarget, ctx: ToolContext, snapshot: PptxSnapshot): void {
    const key = this.key(input, ctx);
    this.snapshots.delete(key);
    if (this.snapshots.size >= MAX_SNAPSHOTS) this.snapshots.delete(this.snapshots.keys().next().value!);
    this.snapshots.set(key, snapshot);
  }

  /** What this user last read from this submission, or undefined if that was never, or over 30 minutes ago. */
  snapshot(input: PptxTarget, ctx: ToolContext): PptxSnapshot | undefined {
    const key = this.key(input, ctx);
    const snapshot = this.snapshots.get(key);
    if (snapshot && Date.now() - snapshot.capturedAt > SNAPSHOT_TTL_MS) {
      this.snapshots.delete(key);
      return undefined;
    }
    return snapshot;
  }

  forget(input: PptxTarget, ctx: ToolContext): void {
    this.snapshots.delete(this.key(input, ctx));
  }

  /** Runs writes to one file one after another, even when two submissions link to it. */
  async exclusive<T>(file: { driveId: string; itemId: string }, operation: () => Promise<T>): Promise<T> {
    const key = JSON.stringify([file.driveId, file.itemId]);
    const previous = this.locks.get(key) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(operation);
    this.locks.set(key, current);
    try {
      return await current;
    } finally {
      if (this.locks.get(key) === current) this.locks.delete(key);
    }
  }

  /** Turns a Microsoft Graph error into one the model and the user may see. */
  async safe(operation: () => Promise<ToolOutput>): Promise<ToolOutput> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof GraphError) throw new ToolFailure(error.userMessage, error.userMessage);
      throw error;
    }
  }
}
