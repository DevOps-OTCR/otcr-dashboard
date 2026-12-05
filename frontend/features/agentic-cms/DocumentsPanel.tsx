'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { ApprovedCopy } from './ApprovedCopy';
import { DeckPreview } from './DeckPreview';
import { DOC_EDITED_EVENT, googleDocEmbed, powerPointLink, previewSubmissions } from './documents';

type Submission = { id: string; fileName?: string | null; fileUrl?: string | null; version?: number; submittedAt?: string };
export type DocumentSelection = { id: string; submissionId?: string };
type Deliverable = { id: string; title: string };

/**
 * Shows a submitted Google Doc or PowerPoint next to OTCR Bot. Lists only CMS data the user can already
 * see (the deliverables endpoints apply the usual permissions). Google Docs use the viewer's own Google
 * session; PowerPoint uses a short-lived link the backend creates after checking access (see DeckPreview).
 */
export function DocumentsPanel({ projectId, demoProject, onDeliverable, initialDeliverable, initialSubmission }: { initialDeliverable?: string | null; initialSubmission?: string | null; projectId: string; demoProject: boolean; onDeliverable: (selection: DocumentSelection | undefined) => void }) {
  const [deliverables, setDeliverables] = useState<Deliverable[] | null>(null);
  const [deliverableId, setDeliverableId] = useState('');
  const [submissions, setSubmissions] = useState<Submission[] | null>(null);
  const [submissionId, setSubmissionId] = useState('');
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  // Each project or deliverable change invalidates responses still in flight.
  const request = useRef(0);

  useEffect(() => {
    const onEdited = () => setReload((n) => n + 1);
    window.addEventListener(DOC_EDITED_EVENT, onEdited);
    return () => window.removeEventListener(DOC_EDITED_EVENT, onEdited);
  }, []);

  const chooseDeliverable = useCallback((id: string, preferred?: string | null) => {
    const current = ++request.current;
    setDeliverableId(id);
    setSubmissions(null);
    setSubmissionId('');
    setError('');
    onDeliverable(id ? { id } : undefined);
    if (!id) return;
    api.get(`/deliverables/${id}`)
      .then(({ data }) => {
        if (current !== request.current) return;
        const docs = demoProject
          ? [...(data?.submissions ?? []) as Submission[]].sort((a, b) => (b.submittedAt ?? '').localeCompare(a.submittedAt ?? '') || (b.version ?? 0) - (a.version ?? 0))
          : previewSubmissions<Submission>(data?.submissions);
        setSubmissions(docs);
        const selection = preferred ? docs.find(doc => doc.id === preferred) : docs[0];
        if (preferred && !selection) {
          setSubmissions([]); setError('The requested submission is unavailable. Choose a deliverable to continue.');
        }
        setSubmissionId(selection?.id ?? '');
        onDeliverable({ id, submissionId: selection?.id });
      })
      .catch(() => { if (current === request.current) setError('Could not load this deliverable.'); });
  }, [demoProject, onDeliverable]);

  // The parent keys this panel by project, so every project starts from empty state.
  useEffect(() => {
    let active = true;
    onDeliverable(undefined);
    if (projectId) {
      api.get('/deliverables', { params: { projectId, limit: 100 } })
        .then(({ data }) => {
          if (!active) return;
          const list = (data?.deliverables ?? data ?? []) as Deliverable[];
          setDeliverables(list);
          if (initialDeliverable && list.some(item => item.id === initialDeliverable)) chooseDeliverable(initialDeliverable, initialSubmission);
        })
        .catch(() => { if (active) setError('Could not load deliverables for this project.'); });
    }
    return () => { active = false; ++request.current; };
  }, [projectId, onDeliverable, initialDeliverable, initialSubmission, chooseDeliverable]);

  const selected = submissions?.find((s) => s.id === submissionId);
  const embed = selected?.fileUrl ? googleDocEmbed(selected.fileUrl) : null;
  const deckUrl = embed ? null : powerPointLink(selected?.fileUrl);

  return (
    <section className="space-y-3">
      <h2>Submitted documents</h2>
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
      {submissions?.length === 0 && <p>No Google Doc or PowerPoint submissions for this deliverable.</p>}
      {submissions && submissions.length > 0 && (
        <label className="block text-sm">Submission
          <select aria-label="Submission" value={submissionId} onChange={(e) => {
            setSubmissionId(e.target.value);
            onDeliverable({ id: deliverableId, submissionId: e.target.value });
          }} className="my-1 w-full rounded border p-2">
            {submissions.map((s) => <option key={s.id} value={s.id}>{`v${s.version ?? '?'} - ${s.fileName || 'Document'}${powerPointLink(s.fileUrl) ? ' (PowerPoint)' : ''}`}</option>)}
          </select>
        </label>
      )}
      {demoProject && selected && <ApprovedCopy key={selected.id} projectId={projectId} deliverableId={deliverableId} submissionId={selected.id} version={selected.version} />}
      {deckUrl && (
        <DeckPreview key={submissionId} projectId={projectId} deliverableId={deliverableId} submissionId={submissionId} openUrl={deckUrl} />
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
