'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePathname, useSearchParams } from 'next/navigation';
import { api, setAuthToken, projectsAPI } from '@/lib/api';
import { useAuth } from '@/components/AuthContext';
import { getEffectiveRole } from '@/lib/permissions';
import type { ResearchChatTarget } from './research-chat';
import { OtcrBot } from './OtcrBot';
import { DocumentsPanel, type DocumentSelection } from './DocumentsPanel';
import { NavLink } from './NavLink';
import { ReviewPanel, useReviewClient } from './review/ReviewPanel';
import { ResearchWorkspace } from './ResearchWorkspace';
import { PastDataSourceViewer } from './PastDataSourceViewer';

type Panel = 'context' | 'notes' | 'research' | 'documents' | 'review';
const initialPanel = (): Panel => {
  const tab = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('tab');
  return tab === 'review' || tab === 'documents' ? tab : 'context';
};

export default function AgenticCms() {
  const pathname = usePathname();
  const search = useSearchParams();
  const requestedProject = search.get('tab') === 'documents' ? search.get('project') : null;
  const sourceView = search.get('researchSourceKind') && search.get('researchSourceRecord') && search.get('researchProject') && search.get('researchDeliverable');
  const { getToken, user } = useAuth();
  const [projects, setProjects] = useState<any[]>([]);
  const [projectId, setProjectId] = useState('');
  const [overview, setOverview] = useState('');
  const [scope, setScope] = useState('');
  const [notes, setNotes] = useState<any[]>([]);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  // Load failures replace the panel; write failures keep drafts on screen.
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [retryAction, setRetryAction] = useState<null | { kind: 'save' } | { kind: 'note' } | { kind: 'delete'; id: string }>(null);
  const [message, setMessage] = useState('');
  const [roleReady, setRoleReady] = useState(false);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [canManage, setCanManage] = useState(false);
  const [mount, setMount] = useState<HTMLElement | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // Each load/selection invalidates pending reads and write-side UI updates.
  const requestId = useRef(0);
  const [panel, setPanel] = useState<Panel>(initialPanel);
  const reviewClient = useReviewClient(projects[0]?.id, user?.name);
  const [docDeliverable, setDocDeliverable] = useState<DocumentSelection>();
  const [researchOpened, setResearchOpened] = useState(false);
  const [researchDirty, setResearchDirty] = useState(false);
  const [researchTarget, setResearchTarget] = useState<ResearchChatTarget | null>(null);
  const [botOpen, setBotOpen] = useState(false);

  const load = async (id: string) => {
    const request = ++requestId.current;
    setProjectId(id);
    setDocDeliverable(undefined);
    setOverview('');
    setScope('');
    setNotes([]);
    setTitle('');
    setContent('');
    setSaving(false);
    setCanManage(false);
    setError('');
    clearActionError();
    setMessage('');
    if (!id) { setLoading(false); return; }
    setLoading(true);
    try {
      const { data } = await api.get(`/agentic-cms/context/projects/${id}`);
      if (request !== requestId.current) return;
      setOverview(data.project.overview ?? '');
      setScope(data.project.scope ?? '');
      setNotes(data.notes ?? []);
      setCanManage(data.canEdit === true);
    } catch {
      if (request === requestId.current) setError('Could not load this project context. Try again.');
    } finally {
      if (request === requestId.current) setLoading(false);
    }
  };

  const clearActionError = () => { setActionError(''); setRetryAction(null); };
  const failAction = (text: string, retry: NonNullable<typeof retryAction>) => { setActionError(text); setRetryAction(retry); };

  // The layout can create the portal target after this component mounts (for
  // example, when navigating here from another CMS page), so watch for it.
  useEffect(() => {
    const sync = () => setMount(document.getElementById('agentic-cms-root'));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [pathname]);

  useEffect(() => {
    let active = true;
    const invalidateRequests = () => { ++requestId.current; };
    void (async () => {
      const token = await getToken();
      if (!active) return;
      setAuthToken(token);
      await getEffectiveRole(token, user?.email);
      if (!active) return;
      setRoleReady(true);
      if (sourceView) {
        // Source links fetch only their explicitly authorized source record.
        setProjectsLoaded(true);
        setLoading(false);
        return;
      }
      const { data } = await projectsAPI.getAll({ limit: 100 });
      if (!active) return;
      const list = data.projects ?? [];
      setProjects(list);
      setProjectsLoaded(true);
      if (list[0]) await load(list.find((p: { id: string }) => p.id === requestedProject)?.id ?? list[0].id);
      else setLoading(false);
    })().catch(() => {
      if (active) {
        setProjectsLoaded(true);
        setError('Could not load your CMS projects. Refresh and try again.');
        setLoading(false);
      }
    });
    return () => { active = false; invalidateRequests(); };
  }, [getToken, user?.email, sourceView, requestedProject]);

  const save = async () => {
    const target = projectId;
    const request = requestId.current;
    const values = { overview, scope };
    setSaving(true);
    clearActionError();
    setMessage('');
    try {
      await api.put(`/agentic-cms/context/projects/${target}`, values);
      if (request === requestId.current) setMessage('Context saved.');
    } catch {
      if (request === requestId.current) failAction('Unable to save context. Check your access and try again.', { kind: 'save' });
    } finally { if (request === requestId.current) setSaving(false); }
  };
  const addNote = async () => {
    const target = projectId;
    const request = requestId.current;
    setSaving(true);
    clearActionError();
    setMessage('');
    try {
      const { data } = await api.post(`/agentic-cms/context/projects/${target}/notes`, { title, content });
      if (request === requestId.current) { setNotes(current => [data, ...current]); setTitle(''); setContent(''); setMessage('Note added.'); }
    } catch { if (request === requestId.current) failAction('Unable to add note. Check your access and try again.', { kind: 'note' }); }
    finally { if (request === requestId.current) setSaving(false); }
  };
  const removeNote = async (id: string) => {
    const target = projectId;
    const request = requestId.current;
    clearActionError();
    setMessage('');
    try {
      await api.delete(`/agentic-cms/context/projects/${target}/notes/${id}`);
      if (request === requestId.current) setNotes(current => current.filter(n => n.id !== id));
    } catch { if (request === requestId.current) failAction('Unable to delete note. Check your access and try again.', { kind: 'delete', id }); }
  };

  // Retry resends the drafts currently on screen, which a failed write never clears.
  // Late results from a previous project are ignored above, so they never offer Retry.
  const retry = () => {
    if (retryAction?.kind === 'save') return save();
    if (retryAction?.kind === 'note') return addNote();
    if (retryAction?.kind === 'delete') return removeNote(retryAction.id);
  };

  const onPage = (pathname ?? '').replace(/\/+$/, '') === '/agentic-cms';
  const botDeliverable = useMemo(
    () => panel === 'documents' && onPage && !sourceView && docDeliverable ? { projectId, ...docDeliverable } : undefined,
    [panel, onPage, sourceView, docDeliverable, projectId],
  );
  const showEditor = onPage && mount && (sourceView || !(roleReady && projectsLoaded && projects.length === 0 && !error));
  const editor = showEditor ? createPortal(<main className="mx-auto max-w-5xl space-y-4 p-6">
    <h1 className="text-2xl font-semibold">Agentic CMS</h1>
    {sourceView && (roleReady ? <PastDataSourceViewer key={search.toString()} projectId={search.get('researchProject')!} deliverableId={search.get('researchDeliverable')!} kind={search.get('researchSourceKind')!} recordId={search.get('researchSourceRecord')!} /> : <p role="status">Loading source…</p>)}
    <div hidden={!!sourceView}>
    {projects.length > 0 && <div role="tablist" aria-label="Agentic CMS tools" className="flex flex-wrap gap-4 border-b pb-2"><button role="tab" aria-selected={panel === 'context'} onClick={() => setPanel('context')}>Project Context</button><button role="tab" aria-selected={panel === 'notes'} onClick={() => setPanel('notes')}>Client Call Notes</button><button role="tab" aria-selected={panel === 'research'} onClick={() => { setResearchOpened(true); setPanel('research'); }}>Research</button><button role="tab" aria-selected={panel === 'documents'} onClick={() => setPanel('documents')}>Documents</button><button role="tab" aria-selected={panel === 'review'} onClick={() => setPanel('review')}>AI Review</button></div>}
    {projects.length > 0 && <select aria-label="Project" value={projectId} onChange={e => {
      if (researchDirty && !window.confirm('Discard your unsaved research changes before switching projects?')) return;
      setResearchDirty(false); void load(e.target.value);
    }} className="my-2 w-full rounded border p-2">{projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
    {researchOpened && projectId && <div hidden={panel !== 'research'}><ResearchWorkspace key={projectId} projectId={projectId} projectName={projects.find(project => project.id === projectId)?.name} onDirtyChange={setResearchDirty} onChatTargetChange={setResearchTarget} /></div>}
    <div hidden={panel === 'research'}>
    {error && panel !== 'review' && <p role="alert" className="text-sm">{error}</p>}
    {actionError && !error && <div role="alert" className="flex items-center gap-3 text-sm"><span>{actionError}</span>{retryAction && <button disabled={saving} className="rounded border px-3 py-1" onClick={() => void retry()}>Retry</button>}</div>}
    {message && <p role="status" className="text-sm">{message}</p>}
    {panel === 'review' && projects.length > 0 ? <ReviewPanel client={reviewClient} projectId={projectId} projectName={projects.find(p => p.id === projectId)?.name} accessState={loading ? 'loading' : error ? 'error' : 'ready'} onRetryAccess={() => void load(projectId)} canRequest={!loading && !error && canManage} projectContextMissing={!loading && !error && !overview.trim() && !scope.trim()} onOpenProjectContext={() => setPanel('context')} /> : loading ? <p role="status">Loading project context...</p> : error ? (projects.length > 0 && <button className="rounded border px-3 py-2" onClick={() => void load(projectId)}>Retry</button>) : panel === 'context' && projects.length > 0 ? <section><h2>Project overview and SOW / scope</h2>{canManage ? <><label className="block text-sm">Overview<textarea aria-label="Overview" value={overview} onChange={e => setOverview(e.target.value)} className="my-1 w-full rounded border p-2" /></label><label className="block text-sm">SOW / Scope<textarea aria-label="SOW / Scope" value={scope} onChange={e => setScope(e.target.value)} className="my-1 w-full rounded border p-2" /></label><button disabled={saving} onClick={() => void save()} className="rounded bg-blue-600 px-3 py-2 text-white">{saving ? 'Saving...' : 'Save context'}</button></> : <div className="space-y-3"><div><h3>Overview</h3><p className="whitespace-pre-wrap">{overview}</p></div><div><h3>SOW / Scope</h3><p className="whitespace-pre-wrap">{scope}</p></div></div>}</section> : panel === 'notes' && projects.length > 0 ? <section><h2>Client call notes</h2>{canManage && <><input aria-label="Note title" value={title} onChange={e => setTitle(e.target.value)} placeholder="Title" className="my-1 w-full rounded border p-2" /><textarea aria-label="Note text" value={content} onChange={e => setContent(e.target.value)} placeholder="Paste note text" className="my-1 w-full rounded border p-2" /><button disabled={saving} onClick={() => void addNote()} className="rounded border px-3 py-2">Add note</button></>}{notes.map(n => <article key={n.id} className="my-2 border-t pt-2"><strong>{n.title}</strong><p className="whitespace-pre-wrap">{n.content}</p><small>{new Date(n.createdAt).toLocaleString()}</small>{canManage && <button aria-label={`Delete ${n.title}`} onClick={() => void removeNote(n.id)} className="ml-3 underline">Delete</button>}</article>)}</section> : panel === 'documents' && projects.length > 0 ? <DocumentsPanel key={projectId} projectId={projectId} initialDeliverable={requestedProject === projectId ? search.get('deliverable') : null} initialSubmission={search.get('submission')} demoProject={projects.some(p => p.id === projectId && p.name === 'AI Review E2E')} onDeliverable={setDocDeliverable} /> : null}
    </div>
    </div>
  </main>, mount) : null;

  const activeResearch = onPage && panel === 'research' && !sourceView && researchTarget?.projectId === projectId ? researchTarget : undefined;
  return (
    <>
      <NavLink />
      <OtcrBot key={activeResearch ? `research/${activeResearch.projectId}/${activeResearch.deliverableId}` : botDeliverable ? `documents/${botDeliverable.projectId}/${botDeliverable.id}/${botDeliverable.submissionId ?? ''}` : 'general'} researchTarget={activeResearch} deliverable={botDeliverable} initialOpen={botOpen} onOpenChange={setBotOpen} />
      {editor}
    </>
  );
}
