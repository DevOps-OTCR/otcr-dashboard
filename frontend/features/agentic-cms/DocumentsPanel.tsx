'use client';

import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { DOC_EDITED_EVENT, docSubmissions, googleDocEmbed } from './documents';

type Submission = { id: string; fileName?: string | null; fileUrl?: string | null; version?: number; submittedAt?: string };
type Deliverable = { id: string; title: string };

/**
 * Shows a submission's Google Doc next to OTCR Bot. Reads only CMS data the user can already see
 * (the deliverables endpoints apply the usual permissions); the frame uses the viewer's own Google session.
 */
export function DocumentsPanel({ projectId, onDeliverable }: { projectId: string; onDeliverable: (id: string | undefined) => void }) {
  const [deliverables, setDeliverables] = useState<Deliverable[] | null>(null);
  const [deliverableId, setDeliverableId] = useState('');
  const [submissions, setSubmissions] = useState<Submission[] | null>(null);
  const [submissionId, setSubmissionId] = useState('');
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  // Each project or deliverable change invalidates responses still in flight.
  const request = useRef(0);

  // The parent keys this panel by project, so every project starts from empty state.
  useEffect(() => {
    let active = true;
    onDeliverable(undefined);
    if (projectId) {
      api.get('/deliverables', { params: { projectId, limit: 100 } })
        .then(({ data }) => { if (active) setDeliverables((data?.deliverables ?? data ?? []) as Deliverable[]); })
        .catch(() => { if (active) setError('Could not load deliverables for this project.'); });
    }
    return () => { active = false; };
  }, [projectId, onDeliverable]);

  useEffect(() => {
    const onEdited = () => setReload((n) => n + 1);
    window.addEventListener(DOC_EDITED_EVENT, onEdited);
    return () => window.removeEventListener(DOC_EDITED_EVENT, onEdited);
  }, []);

  const chooseDeliverable = (id: string) => {
    const current = ++request.current;
    setDeliverableId(id);
    setSubmissions(null);
    setSubmissionId('');
    setError('');
    onDeliverable(id || undefined);
    if (!id) return;
    api.get(`/deliverables/${id}`)
      .then(({ data }) => {
        if (current !== request.current) return;
        const docs = docSubmissions<Submission>(data?.submissions);
        setSubmissions(docs);
        setSubmissionId(docs[0]?.id ?? '');
      })
      .catch(() => { if (current === request.current) setError('Could not load this deliverable.'); });
  };

  const selected = submissions?.find((s) => s.id === submissionId);
  const embed = selected?.fileUrl ? googleDocEmbed(selected.fileUrl) : null;

  return (
    <section className="space-y-3">
      <h2>Submitted Google Docs</h2>
      {error && <p role="alert" className="text-sm">{error}</p>}
      {deliverables === null && !error && <p role="status">Loading deliverables...</p>}
      {deliverables?.length === 0 && <p>No deliverables in this project.</p>}
      {deliverables && deliverables.length > 0 && (
        <label className="block text-sm">Deliverable
          <select aria-label="Deliverable" value={deliverableId} onChange={(e) => chooseDeliverable(e.target.value)} className="my-1 w-full rounded border p-2">
            <option value="">Choose a deliverable</option>
            {deliverables.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
          </select>
        </label>
      )}
      {deliverableId && submissions === null && !error && <p role="status">Loading submissions...</p>}
      {submissions?.length === 0 && <p>No Google Doc submissions for this deliverable.</p>}
      {submissions && submissions.length > 0 && (
        <label className="block text-sm">Submission
          <select aria-label="Submission" value={submissionId} onChange={(e) => setSubmissionId(e.target.value)} className="my-1 w-full rounded border p-2">
            {submissions.map((s) => <option key={s.id} value={s.id}>{`v${s.version ?? '?'} - ${s.fileName || 'Google Doc'}`}</option>)}
          </select>
        </label>
      )}
      {embed && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-3 text-sm">
            <span className="text-[var(--text-muted)]">Shown with your own Google account. Ask the bot to make edits; the preview reloads after an approved edit.</span>
            <a href={embed.openUrl} target="_blank" rel="noopener noreferrer" className="shrink-0 underline">Open in Google Docs</a>
          </div>
          <iframe
            key={`${embed.embedUrl}#${reload}`}
            data-reload={reload}
            title="Google Doc preview"
            src={embed.embedUrl}
            className="h-[75vh] w-full rounded border bg-white"
            referrerPolicy="no-referrer"
            // Google's preview needs its own scripts; the sandbox still stops it navigating the CMS page.
            sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
          />
        </div>
      )}
    </section>
  );
}
