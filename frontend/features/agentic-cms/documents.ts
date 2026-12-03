// Pure helpers for the Documents tab. No imports, so the unit tests can load this file on its own.

/** Fired on window after OTCR Bot reports a successful Google Doc or PowerPoint edit; the Documents tab reloads its preview. */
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

const isSharePoint = (url: URL) =>
  url.protocol === 'https:' && !url.username && !url.password && !url.port && url.hostname.endsWith('.sharepoint.com');

const parseUrl = (value: unknown): URL | null => {
  try { return new URL(String(value ?? '').trim()); } catch { return null; }
};

/**
 * A link to a PowerPoint in OneDrive for Business or SharePoint, or null. Share links name the app
 * (":p:" is PowerPoint, ":w:" Word, ":x:" Excel); other links are matched by the .pptx file name.
 * This only decides what to offer. The backend checks the real file.
 */
export function powerPointLink(fileUrl: string | null | undefined): string | null {
  const url = parseUrl(fileUrl);
  if (!url || !isSharePoint(url)) return null;
  const app = /^\/:([a-z]):\//i.exec(url.pathname)?.[1]?.toLowerCase();
  if (app) return app === 'p' ? url.href : null;
  return [url.pathname, url.searchParams.get('file') ?? ''].some((name) => /\.pptx$/i.test(name)) ? url.href : null;
}

/** The only kind of link the PowerPoint preview may load. */
export const isPreviewLink = (value: unknown): value is string => {
  const url = typeof value === 'string' ? parseUrl(value) : null;
  return Boolean(url && isSharePoint(url));
};

/** Submissions the Documents tab can preview (Google Docs and PowerPoint), newest first. */
export function previewSubmissions<T extends { fileUrl?: string | null; submittedAt?: string; version?: number }>(submissions: T[] | undefined): T[] {
  return (submissions ?? [])
    .filter((s) => typeof s.fileUrl === 'string' && (googleDocEmbed(s.fileUrl) !== null || powerPointLink(s.fileUrl) !== null))
    .sort((a, b) => (b.submittedAt ?? '').localeCompare(a.submittedAt ?? '') || (b.version ?? 0) - (a.version ?? 0));
}

/**
 * True only for an approved Google Doc or PowerPoint edit that ran: not a failure, and not one only prepared
 * for approval. A PowerPoint edit that could not be verified also counts, because it may have been saved.
 */
export const isDocEdit = (toolName: string | undefined, ok: boolean, awaitingApproval?: boolean) =>
  ok && !awaitingApproval && (toolName === 'edit_google_doc' || toolName === 'edit_pptx');

/**
 * The deliverable the bot should scope its chat to. The bot has its own project picker, so a deliverable
 * chosen on the page is passed only while both show the same project; otherwise the chat would be refused.
 */
export function chatDeliverable(botProjectId: string, deliverable: { projectId: string; id: string } | undefined): string | undefined {
  return botProjectId && deliverable && deliverable.projectId === botProjectId ? deliverable.id : undefined;
}
