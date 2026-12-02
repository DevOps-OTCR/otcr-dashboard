import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { ApprovalTarget, ToolContext } from '../tools/tool.types';
import { GraphError, MicrosoftGraphService } from './microsoft-graph.service';
import { EditPptxInput, EditPptxOutput, PptxEditError } from './pptx-edit.contract';
import { PptxEditorService } from './pptx-editor.service';
import { PptxReaderService } from './pptx-reader.service';
import { deckHash, deckVersionOf, PptxSubmissionService } from './pptx-submission.service';
import type { DriveItemRef } from './pptx.types';
import { slideIsWithheld } from './pptx-withheld';

const REFUSALS = {
  'no-recent-read': ['READ_REQUIRED', 'There is no recent read of this deck: it was never read, was read over 30 minutes ago, was already edited, or the server restarted. Nothing was saved. Read it with fetch_pptx_content, then prepare the edit again.'],
  'wrong-deck-version': ['VERSION_MISMATCH', 'deckVersion does not match the latest read. Nothing was saved, and this does not mean the deck changed. Copy deckVersion exactly from the latest fetch_pptx_content result. Do not use eTag or textHash.'],
  'link-changed': ['DECK_CHANGED', 'The submission’s link or version changed since the deck was read. Nothing was saved. Read it again and propose a new edit.'],
  'file-changed': ['DECK_CHANGED', 'The deck changed in OneDrive or SharePoint since it was read. Nothing was saved. Read it again and propose a new edit.'],
  'content-changed': ['DECK_CHANGED', 'The deck’s contents no longer match the read. Nothing was saved. Read it again and propose a new edit.'],
  'upload-conflict': ['DECK_CHANGED', 'The deck changed just before it could be saved. Nothing was saved. Read it again and propose a new edit.'],
} as const;

/**
 * Edits PowerPoint decks submitted to the CMS. The link comes from a submission the user may edit,
 * the upload only succeeds if the deck is still the version that was read, and the saved deck is
 * downloaded again before the edit is reported as saved.
 */
@Injectable()
export class PptxEditService {
  private readonly log = new Logger('PptxEdit');

  constructor(
    private readonly graph: MicrosoftGraphService,
    private readonly editor: PptxEditorService,
    private readonly submissions: PptxSubmissionService,
    private readonly reader: PptxReaderService,
  ) {}

  /** Logs which check refused the edit, never an ID, link or deck text. */
  private refuse(reason: keyof typeof REFUSALS): PptxEditError {
    const [code, message] = REFUSALS[reason];
    this.log.warn(`Edit refused: ${reason}`);
    return new PptxEditError(code, message);
  }

  /**
   * What the approval card shows. Writes nothing, but downloads the deck and builds the edit in
   * memory, so the user is never asked to approve an edit that cannot be made. Runs again when the
   * approved edit runs; the binding covers the submission and the exact deck.
   */
  async approvalTarget(input: EditPptxInput, ctx: ToolContext): Promise<ApprovalTarget> {
    const { submission, ref, hash, built } = await this.prepare(input, ctx);
    return {
      section: built.label,
      deliverable: submission.deliverable.title,
      file: submission.fileName,
      version: submission.version,
      submittedAt: submission.submittedAt.toISOString(),
      snapshot: hash.slice(0, 12),
      binding: createHash('sha256').update(JSON.stringify([
        input.deliverableId, submission.id, submission.fileUrl, submission.version, ref.driveId, ref.itemId, ref.eTag, hash,
      ])).digest('hex'),
    };
  }

  async edit(input: EditPptxInput, ctx: ToolContext): Promise<EditPptxOutput> {
    await this.submissions.find(input, ctx, 'edit');
    const snapshot = this.submissions.snapshot(input, ctx);
    if (!snapshot) throw this.refuse('no-recent-read');
    // Everything, including the checks, happens inside the lock: an earlier write may have changed the deck.
    return this.submissions.exclusive(snapshot, () => this.save(input, ctx));
  }

  private async save(input: EditPptxInput, ctx: ToolContext): Promise<EditPptxOutput> {
    const { submission, ref, built } = await this.prepare(input, ctx);

    // Recheck access, the link, the flag and the request immediately before the external write.
    const current = await this.submissions.find(input, ctx, 'edit');
    if (current.fileUrl !== submission.fileUrl || current.version !== submission.version) throw this.refuse('link-changed');
    this.submissions.check(ctx);

    let status: number | null = null; // null: no usable answer, so the upload may or may not have happened
    try {
      status = (await this.graph.uploadPptx(ref, built.buffer, ref.eTag, ctx.signal)).status;
    } catch (error) {
      if (error instanceof GraphError) throw error; // Raised while getting a token, before anything is sent.
      this.log.warn(`No answer to a deck upload: ${error instanceof Error ? error.name : typeof error}`);
    }
    if (status === 412) throw this.refuse('upload-conflict');
    if (status === 423) throw new PptxEditError('DECK_LOCKED', 'The deck is locked, probably because it is open in PowerPoint. Nothing was saved. Close it, then read it again.');
    if (status === 401 || status === 403) throw new PptxEditError('DECK_NO_EDIT_ACCESS', 'The bot’s Microsoft account cannot edit this deck. Nothing was saved. Ask the owner to give it edit access.');
    if (status !== null && status >= 400 && status < 500 && status !== 408) {
      throw new PptxEditError('DECK_SAVE_FAILED', 'Microsoft refused to save the deck. Nothing was saved.');
    }

    // The deck has changed, or may have. Either way the next edit needs a new read.
    this.submissions.forget(input, ctx);
    return this.verify(ref, built, ctx);
  }

  /** Downloads the deck again and compares it with the approved edit. Never throws: the upload may have worked. */
  private async verify(ref: DriveItemRef, built: { slideId: string; expected: string }, ctx: ToolContext): Promise<EditPptxOutput> {
    const result = { schemaVersion: '1' as const, slideId: built.slideId };
    try {
      // SharePoint can bump the version just after an upload, so read a second time if it moved. Reads only.
      for (let attempt = 0; attempt < 2; attempt++) {
        this.submissions.check(ctx);
        const before = await this.graph.currentETag(ref, ctx.signal);
        this.submissions.check(ctx);
        const saved = await this.graph.downloadPptx(ref, ctx.signal);
        this.submissions.check(ctx);
        const after = await this.graph.currentETag(ref, ctx.signal);
        // The download is only evidence about a version if the file did not change around it.
        if (before !== after) continue;
        if (after === ref.eTag || await this.editor.describeDeck(saved) !== built.expected) break;
        return { ...result, saved: true, reason: null };
      }
    } catch (error) {
      // The class only: messages may carry deck content.
      this.log.warn(`Could not verify a deck edit: ${error instanceof Error ? error.name : typeof error}`);
    }
    return { ...result, saved: false, reason: 'not-verified' };
  }

  /** Checks access and that the deck is exactly the one this user read, then builds the edit in memory. */
  private async prepare(input: EditPptxInput, ctx: ToolContext) {
    const submission = await this.submissions.find(input, ctx, 'edit');
    const snapshot = this.submissions.snapshot(input, ctx);
    if (!snapshot) throw this.refuse('no-recent-read');
    if (snapshot.url !== submission.fileUrl) throw this.refuse('link-changed');
    if (deckVersionOf(snapshot) !== input.deckVersion) throw this.refuse('wrong-deck-version');
    const ref = await this.graph.resolveLink(submission.fileUrl, ctx.signal);
    if (ref.eTag !== snapshot.etag || ref.itemId !== snapshot.itemId || ref.driveId !== snapshot.driveId) throw this.refuse('file-changed');
    this.submissions.check(ctx);
    const buffer = await this.graph.downloadPptx(ref, ctx.signal);
    this.submissions.check(ctx);
    const hash = deckHash(buffer);
    if (hash !== snapshot.hash) throw this.refuse('content-changed');
    await this.refuseWithheld(buffer, input);
    return { submission, ref, hash, built: await this.editor.apply(buffer, input) };
  }

  /**
   * Group 1's rule: slides hidden in PowerPoint or marked [HIDDEN], [CONFIDENTIAL] or [PROPRIETARY]
   * are never edited. Checked on the whole deck, before the edit is built, so a guessed `before`
   * cannot confirm hidden text and the card never shows it. New slides reveal nothing, so they may
   * follow any slide.
   */
  private async refuseWithheld(buffer: Buffer, input: EditPptxInput): Promise<void> {
    if (input.op !== 'revise_slide') return;
    const slide = (await this.reader.extractDeck(buffer)).slides.find((item) => item.sldId === input.slideId);
    if (slide && slideIsWithheld(slide)) {
      this.log.warn('Edit refused: slide-withheld');
      throw new PptxEditError('SLIDE_WITHHELD', 'This slide is hidden or marked confidential, so OTCR Bot cannot read or edit it. Nothing was saved. Edit it in PowerPoint instead.');
    }
  }
}
