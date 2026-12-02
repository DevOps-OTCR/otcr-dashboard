import { z } from 'zod';

/** Shared contract for PowerPoint editing. See docs/agentic-cms-pptx-editing.md. */

const id = z.string().trim().min(1).max(200);

/** One line of text PowerPoint can store: no line breaks, control characters or broken surrogates. */
const isLine = (value: string) =>
  // eslint-disable-next-line no-control-regex -- these are exactly the characters being refused.
  !/[\u0000-\u001F￾￿]/.test(value) && !/[\uD800-\uDFFF]/u.test(value);
const line = (max: number) => z.string().min(1).max(max)
  .refine((value) => value.trim().length > 0, 'Text cannot be blank.')
  .refine(isLine, 'Use one line of plain text without line breaks or control characters.');

/** Sized so the approval card can show every word, and so the text fits the new slide's text box. */
export const MAX_SLIDE_TEXT_CHARS = 900;

const REVISE_FIELDS = ['slideId', 'changes'] as const;
const ADD_FIELDS = ['afterSlideId', 'layoutId', 'title', 'text', 'source'] as const;

// One flat object: model tool schemas need an object at the top level, so no union here.
export const editPptxInput = z.strictObject({
  deliverableId: id,
  submissionId: id,
  deckVersion: z.string().trim().min(1).max(100).describe('deckVersion from the fetch_pptx_content result this edit is based on: 12 letters and numbers. Not the eTag or textHash.'),
  op: z.enum(['revise_slide', 'add_slide']).describe('revise_slide: change text on one slide. add_slide: add a slide with a title, a text box and a source.'),
  slideId: id.optional().describe('revise_slide only: the sldId of the slide, not its slide number. Leave out for add_slide, which uses afterSlideId.'),
  changes: z.array(z.strictObject({
    shapeId: id.describe('The shape number from fetch_pptx_content.'),
    before: z.string().max(1000).describe('Exact text to replace, from one paragraph, occurring once in the shape. Empty only to fill a shape that has no text.'),
    after: line(1000).describe('Replacement text on one line.'),
  })).min(1).max(10).optional().describe('revise_slide: the changes. Either all are made or none are.'),
  afterSlideId: id.optional().describe('add_slide: the sldId of the slide the new one follows.'),
  layoutId: id.optional().describe('add_slide: a layoutId from fetch_pptx_content layouts.'),
  title: line(140).optional().describe('add_slide: the title, written as a full-sentence takeaway.'),
  text: z.array(line(400)).min(1).max(6).optional().describe(`add_slide: paragraphs for the text box, up to ${MAX_SLIDE_TEXT_CHARS} characters in total.`),
  source: line(140).optional().describe('add_slide: where the finding comes from. Never invent one.'),
}).superRefine((input, ctx) => {
  // Models often send slideId with add_slide. It is never read there, so it cannot change the edit.
  // Any other extra field could mean a second edit that the card would not show, so refuse it.
  const [needed, unused] = input.op === 'revise_slide' ? [REVISE_FIELDS, ADD_FIELDS] : [ADD_FIELDS, ['changes'] as const];
  for (const field of needed) {
    if (input[field] === undefined) ctx.addIssue({ code: 'custom', path: [field], message: `Required for ${input.op}.` });
  }
  for (const field of unused) {
    if (input[field] !== undefined) ctx.addIssue({ code: 'custom', path: [field], message: `Not used by ${input.op}.` });
  }
  input.changes?.forEach((change, i) => {
    if (change.before === change.after) ctx.addIssue({ code: 'custom', path: ['changes', i, 'after'], message: 'The new text is the same as the old text.' });
  });
  if ((input.text ?? []).join('').length > MAX_SLIDE_TEXT_CHARS) {
    ctx.addIssue({ code: 'custom', path: ['text'], message: `Use at most ${MAX_SLIDE_TEXT_CHARS} characters in total.` });
  }
});
export type EditPptxInput = z.infer<typeof editPptxInput>;

/** The source line exactly as it appears on the slide and on the approval card. */
export const sourceLine = (source: string) => (/^\s*sources?\s*:/i.test(source) ? source.trim() : `Source: ${source.trim()}`);

export interface EditPptxOutput {
  schemaVersion: '1';
  /** True only when the saved deck was downloaded again and matches the approved edit. */
  saved: boolean;
  /** not-verified: the upload may have worked. Never retry it automatically. */
  reason: 'not-verified' | null;
  /** The revised or new slide. */
  slideId: string;
}

/** A layout that add_slide can use. */
export interface SlideLayoutOption { layoutId: string; name: string; usedBySlides: number }

export const PPTX_EDIT_CODES = [
  'READ_REQUIRED', 'VERSION_MISMATCH', 'DECK_CHANGED', 'DECK_LOCKED', 'DECK_NO_EDIT_ACCESS', 'DECK_SAVE_FAILED',
  'TARGET_NOT_FOUND', 'TEXT_NOT_FOUND', 'TEXT_AMBIGUOUS', 'FORMAT_UNSUPPORTED', 'SLIDE_WITHHELD',
] as const;
export type PptxEditCode = (typeof PPTX_EDIT_CODES)[number];

/** Nothing was saved. The message is written here, so it may reach the model and the user. */
export class PptxEditError extends Error {
  constructor(readonly code: PptxEditCode, message: string) {
    super(message);
  }
}
