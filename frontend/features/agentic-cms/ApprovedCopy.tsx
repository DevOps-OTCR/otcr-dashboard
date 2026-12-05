'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

type Status = { enabled: boolean; canApprove?: boolean; copy?: { sha256: string; approvedAt: string } | null };
const limit = 10 * 1024 * 1024;

function saveLocal(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ApprovedCopy({ projectId, deliverableId, submissionId, version }: {
  projectId: string; deliverableId: string; submissionId: string; version?: number;
}) {
  const endpoint = '/agentic-cms/projects/' + encodeURIComponent(projectId) + '/deliverables/' + encodeURIComponent(deliverableId) +
    '/submissions/' + encodeURIComponent(submissionId) + '/approved-copy';
  const [status, setStatus] = useState<Status | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const abort = new AbortController();
    api.get<Status>(endpoint, { signal: abort.signal }).then(({ data }) => setStatus(data)).catch(() => {
      if (!abort.signal.aborted) setError('Could not check the approved copy.');
    });
    return () => abort.abort();
  }, [endpoint, reload]);

  async function approve() {
    if (!file || busy) return;
    setBusy(true); setError('');
    try {
      const form = new FormData();
      form.append('file', file);
      await api.post(endpoint, form, { headers: { 'Content-Type': 'multipart/form-data' } });
      setFile(null);
      setStatus(null);
      setReload(n => n + 1);
    } catch {
      setError('Approval could not be confirmed. Check the saved status before trying again.');
      setReload(n => n + 1);
    } finally { setBusy(false); }
  }

  async function download() {
    setBusy(true); setError('');
    try {
      const { data } = await api.get<Blob>(endpoint + '/file', { responseType: 'blob' });
      saveLocal(data, 'approved-submission-v' + (version ?? 'unknown') + '.pdf');
    } catch { setError('Could not download the approved copy. Try again.'); }
    finally { setBusy(false); }
  }

  if (!error && (!status?.enabled || (!status.copy && !status.canApprove))) return null;
  return <section className="space-y-2 rounded border p-3">
    <h3 className="font-semibold">Approved PDF copy</h3>
    {error && <p role="alert">{error} <button type="button" className="underline" onClick={() => { setError(''); setReload(n => n + 1); }}>Refresh status</button></p>}
    {status?.copy ? <>
      <p>Approved {new Date(status.copy.approvedAt).toLocaleString()} · submission v{version ?? '?'}.</p>
      <button type="button" className="underline" disabled={busy} onClick={() => void download()}>Download approved PDF</button>
    </> : status?.canApprove && <>
      <label className="block">Select the final PDF export of this fictional submission to approve and keep in the CMS.
        <input type="file" accept="application/pdf,.pdf" disabled={busy} className="block" onChange={e => {
          const next = e.target.files?.[0];
          if (next && (next.size > limit || !next.size)) {
            setFile(null); setError('Choose a nonempty PDF up to 10 MB.'); e.target.value = ''; return;
          }
          setError(''); setFile(next ?? null);
        }} />
      </label>
      {file && <div className="flex flex-wrap items-center gap-4">
        <button type="button" className="underline" onClick={() => saveLocal(new Blob([file], { type: 'application/pdf' }), 'review-copy.pdf')}>Download selected PDF for review</button>
        <button className="rounded border px-3 py-1" type="button" disabled={busy} onClick={() => void approve()}>
          {busy ? 'Saving approval…' : 'Approve and keep this PDF'}
        </button>
      </div>}
    </>}
  </section>;
}
