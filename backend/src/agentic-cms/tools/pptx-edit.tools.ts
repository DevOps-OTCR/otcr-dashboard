import { HttpException, Injectable } from '@nestjs/common';
import { GraphError, MicrosoftGraphService } from '../pptx/microsoft-graph.service';
import { editPptxInput, PptxEditCode, PptxEditError, sourceLine } from '../pptx/pptx-edit.contract';
import { PptxEditService } from '../pptx/pptx-edit.service';
import type { AgentTool } from './tool.types';
import { ToolFailure } from './tool.types';

const NOTES: Record<PptxEditCode, string> = {
  READ_REQUIRED: 'Read deck again',
  VERSION_MISMATCH: 'Wrong deck version',
  DECK_CHANGED: 'Deck changed',
  DECK_LOCKED: 'Deck locked',
  DECK_NO_EDIT_ACCESS: 'No edit access to deck',
  DECK_SAVE_FAILED: 'Deck not saved',
  TARGET_NOT_FOUND: 'Slide, shape or layout not found',
  TEXT_NOT_FOUND: 'Text not found',
  TEXT_AMBIGUOUS: 'Text is ambiguous',
  FORMAT_UNSUPPORTED: 'Edit not supported',
  SLIDE_WITHHELD: 'Slide is withheld',
};

async function runSafe<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof PptxEditError) throw new ToolFailure(NOTES[error.code], `${error.code}: ${error.message}`);
    if (error instanceof GraphError) throw new ToolFailure(error.userMessage, error.userMessage);
    if (error instanceof HttpException) {
      const body = error.getResponse();
      if (body && typeof body === 'object' && (body as { code?: unknown }).code === 'NOT_FOUND_OR_FORBIDDEN') {
        throw new ToolFailure('CMS record unavailable', "The requested CMS record is unavailable, or you don't have permission for this action.");
      }
      if (error.getStatus() === 404) throw new ToolFailure('Agentic CMS unavailable', 'Agentic CMS is unavailable.');
    }
    throw error;
  }
}

/**
 * OTCR Bot's PowerPoint editing tool: a thin adapter over PptxEditService, which owns the access
 * checks, flag rechecks, version guard, upload and verification. Only proposes until approved.
 */
@Injectable()
export class PptxEditTools {
  readonly tools: AgentTool[];

  constructor(
    private readonly edits: PptxEditService,
    private readonly graph: MicrosoftGraphService,
  ) {
    this.tools = [this.editTool()] as AgentTool[];
  }

  private editTool(): AgentTool<typeof editPptxInput> {
    return {
      name: 'edit_pptx',
      description:
        'Prepare one edit to a submitted PowerPoint. op=revise_slide changes exact text on one slide (also used to fill in the cover title). op=add_slide adds a slide with a title, a text box and a source, using a layout from the deck. Calling it saves nothing: the user sees the edit and approves it, and the result follows in the next turn. First call fetch_pptx_content and copy its deckVersion (12 letters and numbers, not the eTag), slide sldId values (not slide numbers), shape numbers and layoutId exactly; never invent them. Prefer the layout the user names; if it is not listed, say so and offer the first one listed. If no layouts are listed, tell the user what layoutsNote says and never ask for a layout ID. Copy before exactly, from one paragraph. Never invent a source. Tables, charts, SmartArt and images cannot be edited. READ_REQUIRED means read the deck first. VERSION_MISMATCH means deckVersion was copied incorrectly, not that the deck changed: use the one from the latest read. DECK_CHANGED means nothing was saved: read the deck again and propose a new edit, never retry the same one. SLIDE_WITHHELD means the slide is hidden or confidential: never retry it or guess its text; tell the user to edit it in PowerPoint. saved=false with reason=not-verified means the edit may have been saved: never retry it, and ask the user to check the deck. After any saved edit, read the deck again before the next one. Only admins, the project\'s PM, and LCs who are members of the project can edit; others get an unavailable error.',
      input: editPptxInput,
      label: ({ op }) => (op === 'add_slide' ? 'Adding a slide to PowerPoint' : 'Revising a PowerPoint slide'),
      isAvailable: () => this.graph.isConfigured(),
      requiresApproval: true,
      prepareApproval: (input, ctx) => runSafe(() => this.edits.approvalTarget(input, ctx)),
      // The card shows every word that will be written. Where it goes comes from prepareApproval, not the model.
      describeForApproval: (input) => (input.op === 'add_slide'
        ? {
          summary: 'Add a slide to the PowerPoint',
          items: [
            { where: 'Title', text: input.title! },
            ...input.text!.map((text, i) => ({ where: input.text!.length === 1 ? 'Text' : `Text, paragraph ${i + 1}`, text })),
            { where: 'Source line', text: sourceLine(input.source!) },
          ],
        }
        : {
          summary: 'Change text in the PowerPoint',
          items: input.changes!.flatMap(({ shapeId, before, after }) => [
            { where: `Shape ${shapeId}: before`, text: before || '(empty)' },
            { where: `Shape ${shapeId}: after`, text: after },
          ]),
        }),
      run: (input, ctx) => runSafe(async () => {
        const output = await this.edits.edit(input, ctx);
        return { content: JSON.stringify(output), note: output.saved ? 'Edit saved' : 'Edit not verified' };
      }),
    };
  }
}
