// Pure helpers for the Documents tab. No imports, so the unit tests can load this file on its own.

/** Fired on window after OTCR Bot reports a successful edit_google_doc; the Documents tab reloads its preview. */
export const DOC_EDITED_EVENT = 'agentic-cms:doc-edited';

// Same rules as the backend's parseGoogleDocLink: https, docs.google.com, /document/(u/N/)d/<id>.
const DOC_LINK = /^https:\/\/docs\.google\.com\/document\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{20,})(?:[/?#]|$)/i;
const TAB = /^t\.[\w.-]+$/;

/** Preview and open links for a Google Doc, or null for anything else (Slides, Drive files, other sites). */
export function googleDocEmbed(fileUrl: string): { documentId: string; embedUrl: string; openUrl: string } | null {
  const match = DOC_LINK.exec((fileUrl ?? '').trim());
  if (!match) return null;
  const documentId = match[1];
  const rawTab = /[?&]tab=([^&#]*)/.exec(fileUrl)?.[1] ?? '';
  const query = TAB.test(rawTab) ? `?tab=${rawTab}` : '';
  const base = `https://docs.google.com/document/d/${documentId}`;
  return { documentId, embedUrl: `${base}/preview${query}`, openUrl: `${base}/edit${query}` };
}

/** Submissions whose link is a Google Doc, newest first. */
export function docSubmissions<T extends { fileUrl?: string | null; submittedAt?: string; version?: number }>(submissions: T[] | undefined): T[] {
  return (submissions ?? [])
    .filter((s) => typeof s.fileUrl === 'string' && googleDocEmbed(s.fileUrl) !== null)
    .sort((a, b) => (b.submittedAt ?? '').localeCompare(a.submittedAt ?? '') || (b.version ?? 0) - (a.version ?? 0));
}

/** True only for an edit_google_doc run that changed the Doc: not a failure, and not one only prepared for approval. */
export const isDocEdit = (toolName: string | undefined, ok: boolean, awaitingApproval?: boolean) =>
  ok && !awaitingApproval && toolName === 'edit_google_doc';

/**
 * The deliverable the bot should scope its chat to. The bot has its own project picker, so a deliverable
 * chosen on the page is passed only while both show the same project; otherwise the chat would be refused.
 */
export function chatDeliverable(botProjectId: string, deliverable: { projectId: string; id: string } | undefined): string | undefined {
  return botProjectId && deliverable && deliverable.projectId === botProjectId ? deliverable.id : undefined;
}
