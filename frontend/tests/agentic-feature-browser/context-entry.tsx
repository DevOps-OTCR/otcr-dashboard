import { createRoot } from 'react-dom/client';
import AgenticCms from '@/features/agentic-cms';
import { ContextAuth } from './context-auth';
const params = new URLSearchParams(window.location.search);
if (params.get('role') === 'ADMIN') (window as any).testRole = 'ADMIN';
if (params.get('role') === 'PM') (window as any).testRole = 'PM';
if (params.get('projects') === 'none') (window as any).noProjects = true;
if (params.has('delayProjectTwo')) (window as any).delayProjectTwo = true;
if (params.has('failProjectTwo')) (window as any).failProjectTwo = true;
if (params.has('failSaveOnce')) (window as any).failSaveOnce = true;
if (params.has('slowDeliverables')) (window as any).slowDeliverables = true;
if (params.has('failNoteOnce')) (window as any).failNoteOnce = true;
if (params.has('holdReads')) (window as any).holdReads = true;
if (params.has('holdWrites')) (window as any).holdWrites = true;
const nav = () => { const target = document.createElement('nav'); target.innerHTML = '<span id="agentic-cms-nav"></span>'; document.body.prepend(target); };
if (params.has('lateNav')) setTimeout(nav, 40); else nav();
if (params.has('lateMount')) {
  document.getElementById('agentic-cms-root')?.remove();
  setTimeout(() => { const target = document.createElement('div'); target.id = 'agentic-cms-root'; document.body.appendChild(target); }, 40);
}
createRoot(document.getElementById('root')!).render(<ContextAuth.Provider value={{ getToken: async () => 'token', user: { email: 'reader@example.test' } }}><AgenticCms /></ContextAuth.Provider>);
