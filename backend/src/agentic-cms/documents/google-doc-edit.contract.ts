/**
 * Shared contract for Google Docs editing (Group 4). Design:
 * docs/superpowers/specs/2026-11-27-google-docs-editing-design.md
 *
 * Owned by the lead; subagents import from here and do not change it. If a change is needed,
 * report it instead of editing this file.
 */
import * as z from 'zod';
import type { CmsReader } from '../authorization/cms-read-access.service';
import type { ApprovalTarget } from '../tools/tool.types';

const id = z.string().trim().min(1).max(200);

export const docTarget = {
  projectId: id.describe('CMS project ID supplied by the selected project or the user. Do not guess IDs.'),
  deliverableId: id.describe('A deliverableId from list_deliverables or get_workstream in the same project.'),
  submissionId: id.describe('A submissions.items[].id from get_deliverable section=submissions whose link is a Google Doc.'),
};

/** Where a section lives. tabId survives tab renames; headingId (optional) narrows to one heading's span. */
export const sectionLocator = z.strictObject({
  tabId: z.string().trim().min(1).max(100),
  headingId: z.string().trim().min(1).max(100).optional(),
  /** Expected tab title, used only to relocate when tabId is gone. */
  title: z.string().trim().min(1).max(200).optional(),
});
export type SectionLocator = z.infer<typeof sectionLocator>;

export const RESEARCH_SECTION_TITLES = ['Relevant Past Data', 'Framework', 'Findings'] as const;

export const setupSectionsInput = z.strictObject({
  ...docTarget,
  titles: z.array(z.string().trim().min(1).max(200)).min(1).max(10)
    .refine((titles) => new Set(titles.map((t) => t.toLowerCase())).size === titles.length, 'Each section title must be different.')
    .default([...RESEARCH_SECTION_TITLES]),
});
export const setupSectionsOutput = z.object({
  documentId: z.string(),
  revisionId: z.string(),
  /** One entry per requested title, in order. */
  sections: z.array(z.object({ title: z.string(), tabId: z.string(), headingId: z.string().nullable(), created: z.boolean() })),
});

export const editGoogleDocInput = z.strictObject({
  ...docTarget,
  target: sectionLocator,
  op: z.enum(['append', 'replace']).describe('append: add a paragraph at the end of the section. replace: replace an exact quote that occurs once in the section.'),
  text: z.string().min(1).max(10_000).describe('New paragraph text (append) or replacement text (replace). Plain text; no newlines for replace.'),
  quote: z.string().min(1).max(2_000).optional().describe('Required for replace: exact text from read output, once within the section.'),
  revisionId: z.string().min(1).describe('document.revisionId from the read this edit is based on.'),
});
export type EditGoogleDocInput = z.infer<typeof editGoogleDocInput>;

export const editGoogleDocOutput = z.object({
  schemaVersion: z.literal('1'),
  saved: z.boolean(),
  /** Set when saved is false. */
  reason: z.enum(['not-verified']).nullable(),
  documentId: z.string(),
  revisionId: z.string().nullable().describe('Revision after the edit; use it for the next edit.'),
  textHash: z.string(),
  section: z.object({ tabId: z.string(), headingId: z.string().nullable(), title: z.string().nullable(), relocated: z.boolean() }),
  /** The paragraph text as re-read from Google after the edit. */
  paragraph: z.string().nullable(),
});
export type EditGoogleDocOutput = z.infer<typeof editGoogleDocOutput>;

/** Error codes thrown as HttpException bodies `{ code, message }`, same style as DOC_* in google-doc-review.service.ts. */
export const EDIT_ERROR_CODES = ['DOC_NO_EDIT_ACCESS', 'DOC_CHANGED', 'SECTION_NOT_FOUND', 'QUOTE_NOT_FOUND', 'QUOTE_AMBIGUOUS', 'EDIT_TEXT_INVALID'] as const;
export type EditErrorCode = (typeof EDIT_ERROR_CODES)[number];

/** Implemented by GoogleDocEditService (subagent A); used by the tools (subagent B). */
export interface GoogleDocEditApi {
  setupSections(user: CmsReader, input: z.infer<typeof setupSectionsInput>, signal?: AbortSignal): Promise<z.infer<typeof setupSectionsOutput>>;
  /**
   * Permission checks + CMS lookup + current Doc state, for the approval card. Writes nothing.
   * binding must cover submission identity AND the Doc's current revisionId, so a manual edit after
   * approval makes the approved run fail with "Submission changed". Throws DOC_CHANGED if
   * input.revisionId is already stale. Before/after text goes on the card via the tool's
   * describeForApproval (quote and text), not here.
   */
  editApprovalTarget(user: CmsReader, input: EditGoogleDocInput): Promise<ApprovalTarget>;
  edit(user: CmsReader, input: EditGoogleDocInput, signal?: AbortSignal): Promise<EditGoogleDocOutput>;
}
