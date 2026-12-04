import { HttpException, Injectable } from '@nestjs/common';
import type { CmsReader } from '../authorization/cms-read-access.service';
import { editGoogleDocInput, type EditGoogleDocInput } from '../documents/google-doc-edit.contract';
import { GoogleDocEditService } from '../documents/google-doc-edit.service';
import { GoogleDocsClient } from '../documents/google-docs.client';
import { failureFromHttp } from './google-doc.tools';
import type { AgentTool, ApprovalTarget, ToolContext, ToolOutput } from './tool.types';
import { ToolFailure } from './tool.types';

/** Edit errors whose messages GoogleDocEditService writes itself, so they may reach the model and the UI. */
const EDIT_NOTES: Record<string, string> = {
  DOC_NO_EDIT_ACCESS: 'No edit access to document',
  DOC_CHANGED: 'Document changed',
  SECTION_NOT_FOUND: 'Section not found',
  QUOTE_NOT_FOUND: 'Quote not found',
  QUOTE_AMBIGUOUS: 'Quote is ambiguous',
  EDIT_TEXT_INVALID: 'Edit text invalid',
};
const GENERIC_MESSAGE = 'Google Docs editing is temporarily unavailable.';

function failureFromEdit(error: HttpException): ToolFailure {
  const body = error.getResponse();
  const record = body && typeof body === 'object' ? (body as { code?: unknown; message?: unknown }) : {};
  const code = typeof record.code === 'string' ? record.code : undefined;
  if (code && Object.prototype.hasOwnProperty.call(EDIT_NOTES, code)) {
    return new ToolFailure(EDIT_NOTES[code], typeof record.message === 'string' ? record.message : GENERIC_MESSAGE);
  }
  return failureFromHttp(error);
}

async function runSafe<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof HttpException) throw failureFromEdit(error);
    throw error;
  }
}

/** The model supplies everything except the project, which always comes from the request. */
const editToolInput = editGoogleDocInput.omit({ projectId: true });
type EditToolInput = (typeof editToolInput)['_output'];

const clip = (text: string, max = 300) => (text.length > max ? `${text.slice(0, max)}…` : text);

/**
 * OTCR Bot's Google Docs editing tool: a thin adapter over GoogleDocEditService, which owns the
 * access checks, flag rechecks, revision guard and Google calls. Only proposes until approved.
 */
@Injectable()
export class GoogleDocEditTools {
  readonly tools: AgentTool[];
  /** The edit currently running for each submission; the next one waits for it. */
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(
    private readonly edits: GoogleDocEditService,
    private readonly docs: GoogleDocsClient,
  ) {
    this.tools = [this.editTool()] as AgentTool[];
  }

  private withProject(input: EditToolInput, ctx: ToolContext): EditGoogleDocInput {
    return editGoogleDocInput.parse({ ...input, projectId: ctx.projectId });
  }

  private editTool(): AgentTool<typeof editToolInput> {
    return {
      name: 'edit_google_doc',
      description:
        'Prepare one edit to a section of a submitted Google Doc: op=append adds a paragraph at the end of the section, op=replace replaces an exact quote that occurs once in the section. Calling it writes nothing: the user sees the old and new text and presses Post to apply it, and the result follows in the next turn. First call read_google_doc and pass document.revisionId as revisionId; target is the tabId and headingId of the section, copied from read_google_doc sections[] (never invent IDs), and quote must be copied exactly from the read output. Text is plain; no newlines for replace. DOC_CHANGED means the document changed: read it again and propose a new edit, never retry the same one. QUOTE_NOT_FOUND and QUOTE_AMBIGUOUS mean re-read and quote more or different words. saved=false with reason=not-verified means Google accepted the edit but it could not be confirmed in the document: ask the user to check it. Only admins, the project\'s PM, and LCs who are members of the project can edit; others get an unavailable error. Each approved call writes to the real document.',
      input: editToolInput,
      label: ({ op }) => (op === 'append' ? 'Adding a paragraph to Google Doc' : 'Replacing text in Google Doc'),
      isAvailable: () => this.docs.isConfigured(),
      requiresApproval: true,
      prepareApproval: async (input, ctx) => {
        let target: ApprovalTarget | undefined;
        await runSafe(async () => {
          target = await this.edits.editApprovalTarget(ctx.user as CmsReader, this.withProject(input, ctx));
        });
        return target!;
      },
      // The section name on the card comes from prepareApproval (resolved on the server), not from model input.
      describeForApproval: ({ op, quote, text }) => {
        if (op === 'append') return { summary: 'Add a paragraph to the Google Doc', items: [{ where: 'New paragraph at the end of the section', text: clip(text, 1_000) }] };
        return {
          summary: 'Replace text in the Google Doc',
          items: [
            { where: 'Before', text: clip(quote ?? '', 1_000) },
            { where: 'After', text: clip(text, 1_000) },
          ],
        };
      },
      run: (input, ctx) => runSafe(() => this.oneAtATime(input, ctx)),
    };
  }

  /** Edits to one submission run one after another so they cannot invalidate each other's revision. */
  private async oneAtATime(input: EditToolInput, ctx: ToolContext): Promise<ToolOutput> {
    const lockKey = `${ctx.projectId}\u0000${input.submissionId}`;
    const previous = this.locks.get(lockKey) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(() => this.apply(input, ctx));
    this.locks.set(lockKey, current);
    try {
      return await current;
    } finally {
      if (this.locks.get(lockKey) === current) this.locks.delete(lockKey);
    }
  }

  private async apply(input: EditToolInput, ctx: ToolContext): Promise<ToolOutput> {
    // A call that waited behind the lock must not write once the user has gone.
    ctx.signal.throwIfAborted();
    const output = await this.edits.edit(ctx.user as CmsReader, this.withProject(input, ctx), ctx.signal);
    return { content: JSON.stringify(output), note: output.saved ? 'Edit saved' : 'Edit not verified' };
  }
}
