'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { DOC_EDITED_EVENT, isPreviewLink } from './documents';

type Props = { projectId: string; deliverableId: string; submissionId: string; openUrl: string };

const FALLBACK = 'The preview could not be loaded. Try again, or open the deck in PowerPoint.';

/** Only messages our own preview endpoint writes are shown. */
function messageFrom(error: unknown): string {
  const data = (error as { response?: { data?: { code?: unknown; message?: unknown } } })?.response?.data;
  if (typeof data?.code === 'string' && data.code.startsWith('DECK_PREVIEW_') && typeof data.message === 'string') return data.message;
  if (data?.code === 'NOT_FOUND_OR_FORBIDDEN') return 'This deck is unavailable, or you don’t have access to it.';
  return FALLBACK;
}

/**
 * Microsoft's view-only viewer for one submitted deck. The backend checks CMS access and returns a new
 * link each time. Anyone who has that link can see the deck until it expires, so it stays in this
 * component's state: never store it, log it, or use it as a normal link. Manual edits happen in PowerPoint.
 */
export function DeckPreview({ projectId, deliverableId, submissionId, openUrl }: Props) {
  const [view, setView] = useState<{ url: string; n: number } | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);

  const refresh = useCallback(() => {
    setLoading(true);
    setError('');
    setReload((n) => n + 1);
  }, []);

  useEffect(() => {
    window.addEventListener(DOC_EDITED_EVENT, refresh);
    return () => window.removeEventListener(DOC_EDITED_EVENT, refresh);
  }, [refresh]);

  // The parent keys this component by submission, so each one starts from empty state. A refresh
  // or leaving the page cancels the request in flight, so an old link can never replace a new one.
  useEffect(() => {
    const request = new AbortController();
    api.post('/agentic-cms/pptx/preview', { projectId, deliverableId, submissionId }, { signal: request.signal })
      .then(({ data }) => {
        if (request.signal.aborted) return;
        if (!isPreviewLink(data?.url)) throw new Error('Unexpected preview link');
        setView({ url: data.url, n: reload });
        setLoading(false);
      })
      .catch((reason) => {
        if (request.signal.aborted) return;
        // Don't leave an older version on screen as if it were current.
        setView(null);
        setError(messageFrom(reason));
        setLoading(false);
      });
    return () => request.abort();
  }, [projectId, deliverableId, submissionId, reload]);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <span className="text-[var(--text-muted)]">
          View only. Ask the bot for edits and approve them in the chat; the preview reloads after an approved edit.
          For manual edits, open PowerPoint, save and close the deck, then refresh. Changes can take a moment to appear.
        </span>
        <span className="flex shrink-0 gap-3">
          <button type="button" onClick={refresh} disabled={loading} className="underline disabled:opacity-50">Refresh preview</button>
          <a href={openUrl} target="_blank" rel="noopener noreferrer" className="underline">Open in PowerPoint</a>
        </span>
      </div>
      {loading && <p role="status" className="text-sm">Loading preview...</p>}
      {error && <p role="alert" className="text-sm">{error}</p>}
      {view && (
        <iframe
          key={view.n}
          data-reload={view.n}
          title="PowerPoint preview"
          src={view.url}
          className="h-[75vh] w-full rounded border bg-white"
          referrerPolicy="no-referrer"
          // Microsoft's viewer loads slides by submitting a form. Downloads, pop-ups and navigating the CMS page stay blocked.
          sandbox="allow-scripts allow-same-origin allow-forms"
        />
      )}
    </div>
  );
}
