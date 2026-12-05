const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { buildBundle, buildStyles, document } = require('./navigation-browser/bundle.cjs');
let browser, bundle, styles;

before(async () => {
  const fixtures = path.join(__dirname, 'agentic-feature-browser');
  [bundle, styles] = await Promise.all([
    buildBundle({ outputName: 'agentic-research-browser', entry: path.join(fixtures, 'entry.tsx'), aliases: {
      './AuthContext$': path.join(fixtures, 'auth.tsx'),
      '@/components/AuthContext$': path.join(fixtures, 'auth.tsx'),
      '@/lib/permissions$': path.join(fixtures, 'context-permissions.ts'),
    } }), buildStyles(),
  ]);
  browser = await chromium.launch({ headless: true, ...(process.env.NAVIGATION_BROWSER_CHANNEL ? { channel: process.env.NAVIGATION_BROWSER_CHANNEL } : {}) });
});
after(() => browser?.close());

const blank = () => ({ schemaVersion: 1, sections: [
  { id: 'past-data', tab: 'past-data', title: 'Relevant Past Data', content: '', sourceIds: [] },
  { id: 'framework', tab: 'framework', title: 'Framework / Structure', content: '', sourceIds: [] },
  { id: 'findings', tab: 'findings', title: 'Findings', content: '', sourceIds: [] },
], sources: [] });
const textName = { 'past-data': 'Relevant Past Data text past-data', framework: 'Framework / Structure text framework', findings: 'Findings text findings' };
const tabName = { 'past-data': 'Relevant Past Data', framework: 'Framework / Structure', findings: 'Findings' };
const clone = value => JSON.parse(JSON.stringify(value));

async function setup(t, options = {}) {
  const context = await browser.newContext({ viewport: options.viewport ?? { width: 1280, height: 960 } });
  t.after(() => context.close());
  const state = {
    enabled: true, editable: true, failSaveOnce: false, conflict: false,
    failReadOnce: false, failDeliverablesOnce: false, failHistoryOnce: false,
    failInitializeOnce: false, empty: false, paged: false, acceptDialog: true,
    calls: [], workspaces: {}, revisions: {}, holdWrite: null, holdRead: null,
    pastData: {}, pastDataPolls: 0, modelConfigured: true,
    dialogs: [], ...options,
  };
  const seed = (id = 'd1', doc = blank(), version = 1) => {
    const projectId = id === 'd3' ? 'p2' : 'p1';
    state.workspaces[id] = { id: `workspace-${id}`, projectId, deliverableId: id, version, document: clone(doc), storage: 'cms', updatedAt: '2026-11-24T12:00:00Z' };
    state.revisions[id] = [{ version, document: clone(doc), action: 'INITIALIZE', restoredFromVersion: null, authorId: 'synthetic-user', createdAt: '2026-11-24T12:00:00Z' }];
  };
  if (options.seed) seed();
  const json = (route, data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
  const errors = [];
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.startsWith('/api/')) return route.fulfill({ contentType: url.pathname === '/bundle.js' ? 'text/javascript' : 'text/html', body: url.pathname === '/bundle.js' ? bundle : document.replace('<html>', '<html><head><meta charset="utf-8"></head>').replace('</body>', `<style>${styles}</style></body>`) });
    const multipart = request.headers()['content-type']?.startsWith('multipart/form-data');
    state.calls.push({ method: request.method(), path: url.pathname, page: url.searchParams.get('page'), body: multipart ? undefined : request.postDataJSON() });
    assert.equal(request.headers().authorization, 'Bearer synthetic-token');
    if (state.demoCopy && url.pathname.endsWith('/approved-copy')) {
      if (request.method() === 'POST') {
        assert.ok(multipart);
        state.approvalUpload = request.postDataBuffer().toString();
        return json(route, {}, 201);
      }
      return json(route, { enabled: true, canApprove: !state.approvalUpload, copy: state.approvalUpload ? { approvedAt: '2026-12-05T12:00:00Z', sha256: 'fictional-digest' } : null });
    }
    if (state.demoCopy && url.pathname.endsWith('/approved-copy/file')) return route.fulfill({ contentType: 'application/pdf', body: '%PDF-1.4 approved' });
    if (url.pathname === '/api/feature-flags') return json(route, { agenticCms: state.enabled });
    if (url.pathname === '/api/projects') return json(route, { projects: [{ id: 'p1', name: state.demoCopy ? 'AI Review E2E' : 'Project One' }, { id: 'p2', name: 'Project Two' }] });
    if (/\/context\/projects\//.test(url.pathname)) return json(route, { project: { overview: 'Project overview', scope: 'Project scope' }, notes: [], canEdit: false });
    if (url.pathname === '/api/deliverables') {
      if (state.failDeliverablesOnce) { state.failDeliverablesOnce = false; return json(route, {}, 503); }
      const page = Number(url.searchParams.get('page') || 1);
      const week1 = { id: 'w1', label: 'Week 1', sequenceNumber: 1, weekStartDate: '2026-11-23T00:00:00Z' };
      const week0 = { id: 'w0', label: state.duplicateWorkstreamLabels ? 'Week 1' : 'Week 0', sequenceNumber: 0, weekStartDate: '2026-11-16T00:00:00Z' };
      const list = url.searchParams.get('projectId') === 'p2'
        ? [{ id: 'd3', title: 'Project Two assignment', sprintId: 'w3', sprint: { id: 'w3', label: 'Project Two workstream' } }]
        : [{ id: 'd1', title: 'Market research', sprintId: 'w1', sprint: week1 }, { id: 'd2', title: 'Client recommendation', sprintId: 'w1', sprint: week1 },
          ...(state.extraWorkstreams ? [{ id: 'd4', title: 'Earlier research', sprintId: 'w0', sprint: week0 }, { id: 'd5', title: 'Earlier recommendation', sprintId: 'w0', sprint: week0 }] : []),
          ...(state.unscoped ? [{ id: 'd6', title: 'Standalone research', sprintId: null, sprint: null }] : []),
        ];
      return json(route, { deliverables: state.empty ? [] : state.paged && page === 2 ? [{ id: 'd4', title: 'Second-page assignment', sprintId: 'w1', sprint: week1 }] : list, pagination: { totalPages: state.paged ? 2 : 1 } });
    }
    if (state.documentSubmissions && url.pathname === '/api/deliverables/d1') return json(route, { submissions: state.documentSubmissions });
    if (state.documentSubmissions && url.pathname === '/api/projects/p1/sprints') return json(route, { sprints: [] });
    if (url.pathname === '/api/agentic-cms/chat') {
      const body = request.postDataJSON(); const selected = body.research;
      const workspace = state.workspaces[selected?.deliverableId];
      if (state.holdChat) await state.holdChat();
      const events = [{ type: 'conversation', id: 'research-chat' }];
      let text;
      if (!selected || /explain/i.test(body.message)) text = 'This is a discussion answer. No research was changed.';
      else if (selected.editingBlocked || selected.expectedVersion !== workspace.version) text = 'Research editing is blocked. Save or discard your draft first.';
      else if (state.botClarify && !selected.pending) {
        events.push({ type: 'research_edit', projectId: workspace.projectId, deliverableId: workspace.deliverableId, result: { status: 'clarification', question: 'Which section should I shorten?', pending: { prompt: body.message, clarifications: [] } } });
        text = 'Which section should I shorten?';
      } else {
        const previousVersion = workspace.version;
        workspace.document.sections[0].content = 'Shortened client context.';
        workspace.document.sections[1].content = 'Revised planning notes.';
        workspace.version += 1;
        state.revisions[workspace.deliverableId].push({ version: workspace.version, document: clone(workspace.document), action: 'EDIT', authorId: 'synthetic-user', createdAt: '2026-11-27T12:00:00Z' });
        events.push({ type: 'research_edit', projectId: workspace.projectId, deliverableId: workspace.deliverableId, result: { status: 'saved', summary: 'Shortened context and revised planning notes.', changes: ['Edited Relevant Past Data', 'Edited Framework / Structure'], previousVersion, savedVersion: workspace.version } });
        text = 'Your requested edits were saved.';
      }
      events.push({ type: 'text_delta', text });
      if (state.failAfterEdit) events.push({ type: 'error', kind: 'model', message: 'Reply interrupted', retryable: true });
      events.push({ type: 'done' });
      return route.fulfill({ contentType: 'text/event-stream', body: events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') });
    }
    const match = url.pathname.match(/\/research\/projects\/(p[12])\/deliverables\/(d\d)(.*)$/);
    if (!match) { errors.push(`Unexpected request: ${url.pathname}`); return json(route, {}, 500); }
    const [, projectId, id, suffix] = match;
    if ((id === 'd3') !== (projectId === 'p2')) return json(route, { code: 'NOT_FOUND_OR_FORBIDDEN' }, 404);
    const workspace = state.workspaces[id];
    if (request.method() === 'GET' && suffix === '/findings/capabilities') return json(route, { canEdit: state.editable, released: true, modelConfigured: state.modelConfigured, webSearchConfigured: false });
    const pastSource = { id: 'pd_note', kind: 'note', recordId: 'note-one', title: 'Prior client decision', text: 'The client excluded enterprise buyers because of rollout costs.', date: '2026-11-16T12:00:00Z', truncated: false,
      url: `http://research.test/agentic-cms?researchProject=${projectId}&researchDeliverable=${id}&researchSourceKind=note&researchSourceRecord=note-one` };
    const diagnostics = { candidatesConsidered: 5, sourcesSent: 1, queryTerms: ['budget', 'client'], limitsReached: false, linkedFilesRead: false };
    const pastStatus = () => state.pastData[id] ?? { state: 'NOT_STARTED', focus: '', attempts: 0, model: null, modelConfigured: state.modelConfigured, canGenerate: state.editable, released: true, interrupted: false, message: null, result: null };
    const finishPastData = () => {
      workspace.version += 1;
      workspace.document.sections[0].content = `Prior context: ${pastSource.text}`;
      workspace.document.sections[0].sourceIds = [pastSource.id];
      workspace.document.sources = [{ id: pastSource.id, title: pastSource.title, url: pastSource.url }];
      state.pastData[id] = { ...pastStatus(), state: 'READY', model: 'synthetic-model', canGenerate: state.editable, result: {
        items: [{ sourceId: pastSource.id, summary: 'The client excluded enterprise buyers.', whyRelevant: 'Keep the assignment within client constraints.', quote: pastSource.text, source: pastSource }],
        gaps: [], sparse: false, diagnostics, savedVersion: workspace.version, generatedAt: '2026-11-24T12:00:00Z',
      } };
    };
    if (request.method() === 'GET' && suffix === '/past-data') {
      if (state.autoPastData) {
        state.pastDataPolls += 1;
        if (state.pastDataPolls === 1) state.pastData[id] = { ...pastStatus(), state: 'RUNNING', canGenerate: false };
        else if (pastStatus().state === 'RUNNING') finishPastData();
      }
      return json(route, pastStatus());
    }
    if (request.method() === 'GET' && suffix === '/past-data/source') return json(route, pastSource);
    if (request.method() === 'POST' && suffix === '/past-data/preview') return json(route, { assignment: { title: 'Research assignment' }, sources: [pastSource], diagnostics });
    if (request.method() === 'POST' && suffix === '/past-data/generate') {
      if (!state.editable) return json(route, { code: 'NOT_FOUND_OR_FORBIDDEN' }, 404);
      const body = request.postDataJSON();
      if (body.expectedVersion !== workspace.version) return json(route, { code: 'VERSION_CONFLICT' }, 409);
      state.pastData[id] = { ...pastStatus(), focus: body.focus, attempts: 1 };
      finishPastData();
      return json(route, state.pastData[id], 201);
    }
    if (request.method() === 'GET' && suffix === '/preparation') {
      if (state.preparingPolls !== undefined) {
        state.preparingPolls += 1;
        if (state.preparingPolls > 1 && !workspace) seed(id);
      }
      const ready = !!state.workspaces[id];
      const preparing = state.preparingPolls !== undefined && !ready;
      return json(route, {
        state: ready ? 'READY' : preparing ? 'PREPARING' : state.preparationFailed ? 'FAILED' : 'NOT_STARTED',
        attempts: state.preparationFailed || preparing ? 1 : 0,
        interrupted: false, canRetry: state.editable && !ready && !preparing,
        lastAttemptAt: null, completedAt: null,
        message: state.preparationFailed && !ready ? 'Research preparation could not finish. Retry to create the workspace.' : null,
      });
    }
    if (request.method() === 'POST' && suffix === '/preparation/retry') {
      if (!state.editable) return json(route, { code: 'NOT_FOUND_OR_FORBIDDEN' }, 404);
      if (!workspace) seed(id);
      return json(route, { state: 'READY', attempts: 2, interrupted: false, canRetry: false, message: null, lastAttemptAt: null, completedAt: null });
    }
    if (request.method() === 'GET' && suffix === '') {
      if (state.failReadOnce) { state.failReadOnce = false; return json(route, {}, 503); }
      const result = workspace ? { ...clone(workspace), canEdit: state.editable } : { code: 'WORKSPACE_NOT_INITIALIZED', canEdit: state.editable };
      if (state.holdRead) await state.holdRead(id);
      return json(route, result, workspace ? 200 : 404);
    }
    if (request.method() === 'GET' && suffix === '/revisions') {
      if (state.failHistoryOnce) { state.failHistoryOnce = false; return json(route, {}, 503); }
      const before = Number(url.searchParams.get('beforeVersion')) || Infinity;
      const items = (state.revisions[id] ?? []).filter(revision => revision.version < before).slice().reverse();
      const result = { items: items.slice(0, 10).map(({ document: _document, ...revision }) => revision), nextBeforeVersion: items.length > 10 ? items[9].version : null };
      if (state.holdHistory) await state.holdHistory();
      return json(route, result);
    }
    if (!state.editable) return json(route, { code: 'NOT_FOUND_OR_FORBIDDEN' }, 404);
    if (request.method() === 'POST' && suffix === '') {
      if (state.failInitializeOnce) { state.failInitializeOnce = false; return json(route, {}, 503); }
      if (!workspace) seed(id);
      return json(route, { ...state.workspaces[id], canEdit: true }, 201);
    }
    const body = request.postDataJSON();
    if (state.holdWrite) await state.holdWrite(id);
    if (state.failSaveOnce) { state.failSaveOnce = false; return json(route, {}, 503); }
    if (state.conflict) {
      state.conflict = false;
      workspace.version += 1;
      workspace.document.sections[0].content = 'Saved by a teammate';
    }
    if (body.expectedVersion !== workspace.version) return json(route, { code: 'VERSION_CONFLICT' }, 409);
    if (suffix === '/framework/generate') {
      if (state.frameworkFail) return json(route, { code: 'MODEL_FAILED' }, 503);
      workspace.document.frameworkSuggestion = { objective: 'Which segment should we prioritize?', assumptions: ['Validate buyer access.'], clarificationQuestions: ['What is the budget?'], buckets: [
        { id: 'b1', title: 'Customer needs', questions: [{ id: 'q1', title: 'Who approves a purchase?', evidence: 'Interview buyers.' }, { id: 'q2', title: 'What delays adoption?', evidence: 'Review onboarding interviews.' }] },
        { id: 'b2', title: 'Commercial opportunity', questions: [{ id: 'q3', title: 'What will buyers pay?', evidence: 'Compare pricing.' }] },
      ] };
      workspace.version += 1;
      state.revisions[id].push({ version: workspace.version, document: clone(workspace.document), action: 'EDIT', authorId: 'synthetic-user', createdAt: '2026-11-26T12:00:00Z' });
      return json(route, { ...workspace, canEdit: true }, 201);
    }
    if (suffix.startsWith('/findings/buckets/') && suffix.endsWith('/research')) {
      if (state.findingsFail) return json(route, { code: state.findingsFailureCode ?? 'INVALID_FINDINGS_OUTPUT' }, 503);
      const bucketId = suffix.split('/')[3];
      const bucket = workspace.document.framework.buckets.find(b => b.id === bucketId);
      const source = { id: 'bf_note', title: 'Client constraint source', url: 'https://example.org/client-note', readStatus: 'cms-record', excerpt: 'Client excluded enterprise buyers due to implementation costs.', accessedAt: '2026-11-27T12:00:00Z' };
      for (const q of bucket.questions) {
        const section = workspace.document.sections.find(s => s.frameworkQuestionId === q.id);
        const text = `Sourced finding for ${q.title}. Evidence: Client excluded enterprise buyers due to implementation costs.`;
        section.content = body.mode === 'add' ? [section.content, text].filter(Boolean).join('\n\n') : text;
        section.sourceIds = body.mode === 'add' ? [...new Set([...section.sourceIds, source.id])] : [source.id];
      }
      if (!workspace.document.sources.some(s => s.id === source.id)) workspace.document.sources.push(source);
      workspace.version += 1;
      state.revisions[id].push({ version: workspace.version, document: clone(workspace.document), action: 'EDIT', authorId: 'synthetic-user', createdAt: '2026-11-27T12:00:00Z' });
      return json(route, { ...workspace, canEdit: true, ...(state.recoveredFindings ? { researchSummary: { searches: 4, pagesRead: 8, followUp: true, omittedClaims: 1, missingAnswers: 0 } } : {}) }, 201);
    }
    const savedDocument = suffix === '/restore'  ? state.revisions[id].find(revision => revision.version === body.targetVersion).document : body.document;
    workspace.document = clone(savedDocument); workspace.version += 1;
    state.revisions[id].push({ version: workspace.version, document: clone(savedDocument), action: suffix === '/restore' ? 'RESTORE' : 'EDIT', restoredFromVersion: body.targetVersion ?? null, authorId: 'synthetic-user', createdAt: '2026-11-24T12:01:00Z' });
    if (suffix === '/restore' && state.failRestoreAfterCommitOnce) { state.failRestoreAfterCommitOnce = false; return json(route, {}, 503); }
    return json(route, { ...workspace, canEdit: true }, suffix === '/restore' ? 201 : 200);
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', async dialog => { state.dialogs.push(dialog.message()); await (state.acceptDialog ? dialog.accept() : dialog.dismiss()); });
  t.after(() => assert.deepEqual(errors, []));
  await page.goto('http://research.test/agentic-cms');
  await page.getByRole('button', { name: 'Sign out', exact: true }).waitFor();
  if (state.enabled) {
    await page.getByRole('tab', { name: 'Research', exact: true }).click();
    if (!state.empty && !options.failDeliverablesOnce) await page.getByRole('combobox', { name: 'Research deliverable' }).waitFor();
  }
  return { page, state, seed };
}

const editor = page => page.getByRole('textbox', { name: textName['past-data'], exact: true });
async function openEditor(page) {
  await page.getByRole('button', { name: 'Create research workspace', exact: true }).click();
  await editor(page).waitFor();
}

test('flag-off never loads project/research data or exposes research controls', async t => {
  const { page, state } = await setup(t, { enabled: false });
  await page.getByText('Agentic CMS loads when this account is enabled for the feature.').waitFor();
  assert.equal(await page.getByRole('tab', { name: 'Research', exact: true }).count(), 0);
  assert.deepEqual(state.calls.map(call => call.path), ['/api/feature-flags']);
});

test('creates a workspace, edits all three tabs and saves/reloads without a model request', async t => {
  const { page, state } = await setup(t);
  assert.equal(state.calls.filter(call => call.method === 'POST').length, 0);
  await openEditor(page);
  for (const tab of Object.keys(textName)) {
    await page.getByRole('tab', { name: tabName[tab], exact: true }).click();
    if (tab === 'framework') await page.getByText('Additional framework notes (optional)', { exact: true }).click();
    await page.getByRole('textbox', { name: textName[tab], exact: true }).fill(`Research for ${tab}\nSecond line`);
  }
  await page.getByRole('button', { name: 'Save research', exact: true }).click();
  await page.getByText('Research saved.', { exact: true }).waitFor();
  assert.equal(state.workspaces.d1.version, 2);
  await page.reload();
  await page.getByRole('tab', { name: 'Research', exact: true }).click();
  await editor(page).waitFor();
  for (const tab of Object.keys(textName)) {
    await page.getByRole('tab', { name: tabName[tab], exact: true }).click();
    if (tab === 'framework') await page.getByText('Additional framework notes (optional)', { exact: true }).click();
    assert.equal(await page.getByRole('textbox', { name: textName[tab], exact: true }).inputValue(), `Research for ${tab}\nSecond line`);
  }
  assert.equal(state.calls.some(call => /\/(chat|search|mcp)(\/|$)/.test(call.path)), false);
});

test('keeps drafts across tool tabs and failed saves, then retries the same text', async t => {
  const { page, state } = await setup(t, { seed: true, failSaveOnce: true });
  await editor(page).fill('Keep this draft');
  await page.getByRole('tab', { name: 'Project Context', exact: true }).click();
  await page.getByRole('tab', { name: 'Research', exact: true }).click();
  assert.equal(await editor(page).inputValue(), 'Keep this draft');
  await page.getByRole('button', { name: 'Save research', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'Could not save research' }).waitFor();
  assert.equal(await editor(page).inputValue(), 'Keep this draft');
  await page.getByRole('button', { name: 'Save research', exact: true }).click();
  await page.getByText('Research saved.', { exact: true }).waitFor();
  assert.equal(state.workspaces.d1.document.sections[0].content, 'Keep this draft');
});

test('asks before discarding drafts when switching deliverables or projects', async t => {
  const { page, state } = await setup(t, { seed: true, acceptDialog: false });
  await editor(page).fill('Unsaved research');
  const deliverable = page.getByRole('combobox', { name: 'Research deliverable' });
  await deliverable.selectOption('d2');
  assert.equal(await deliverable.inputValue(), 'd1');
  assert.equal(await editor(page).inputValue(), 'Unsaved research');
  await page.getByRole('combobox', { name: 'Project', exact: true }).selectOption('p2');
  assert.equal(await page.getByRole('combobox', { name: 'Project', exact: true }).inputValue(), 'p1');
  state.acceptDialog = true;
  await deliverable.selectOption('d2');
  await page.getByRole('heading', { name: 'Research has not been started' }).waitFor();
  assert.equal(await editor(page).count(), 0);
  assert.equal(state.dialogs.length, 3);
});

test('keeps stale drafts on conflict and requires an explicit reload before another save', async t => {
  const { page } = await setup(t, { seed: true, conflict: true });
  await editor(page).fill('My draft');
  await page.getByRole('button', { name: 'Save research', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'Research changed elsewhere' }).waitFor();
  assert.equal(await editor(page).inputValue(), 'My draft');
  assert.equal(await page.getByRole('button', { name: 'Save research', exact: true }).isDisabled(), true);
  await page.getByRole('button', { name: 'Reload saved research' }).click();
  await editor(page).waitFor();
  assert.equal(await editor(page).inputValue(), 'Saved by a teammate');
});

test('uses server permissions for read-only workspaces and missing-workspace creation', async t => {
  const { page, state } = await setup(t, { seed: true, editable: false });
  await editor(page).waitFor();
  assert.equal(await editor(page).isEditable(), false);
  assert.equal(await page.getByRole('button', { name: 'Save research', exact: true }).count(), 0);
  await page.getByRole('combobox', { name: 'Research deliverable' }).selectOption('d2');
  await page.getByText('An assigned consultant or project manager can create this workspace.').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Create research workspace' }).count(), 0);
  assert.equal(state.calls.filter(call => call.method === 'POST').length, 0);
});

test('shows retryable deliverable, read and initialization failures without auto-creating research', async t => {
  const { page, state } = await setup(t, { failDeliverablesOnce: true });
  await page.getByRole('button', { name: 'Retry deliverables' }).click();
  await page.getByRole('heading', { name: 'Research has not been started' }).waitFor();
  state.failReadOnce = true;
  await page.getByRole('combobox', { name: 'Research deliverable' }).selectOption('d2');
  await page.getByRole('button', { name: 'Retry research' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Create research workspace' }).count(), 0);
  await page.getByRole('button', { name: 'Retry research' }).click();
  state.failInitializeOnce = true;
  await page.getByRole('button', { name: 'Create research workspace' }).click();
  await page.getByRole('alert').filter({ hasText: 'Could not save research' }).waitFor();
  await openEditor(page);
  assert.equal(state.workspaces.d2.version, 1);
});

test('restores the whole document as a new version after explicit confirmation', async t => {
  const { page, state } = await setup(t, { seed: true });
  await editor(page).fill('Saved research to undo');
  await page.getByRole('button', { name: 'Save research', exact: true }).click();
  await page.getByText('Research saved.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Version history' }).click();
  await page.getByRole('button', { name: 'Restore version 1', exact: true }).click();
  await page.getByText('Restored version 1 as a new version.', { exact: true }).waitFor();
  assert.equal(await editor(page).inputValue(), '');
  assert.equal(state.workspaces.d1.version, 3);
  assert.equal(state.revisions.d1.length, 3);
  assert.match(state.dialogs[0], /all three tabs/);
});

test('paginates deliverables and history, and retries a history failure', async t => {
  const { page, state } = await setup(t, { seed: true, paged: true, failHistoryOnce: true });
  await editor(page).waitFor();
  assert.equal(await page.getByRole('combobox', { name: 'Research deliverable' }).locator('option').count(), 3);
  const initial = state.revisions.d1[0];
  state.revisions.d1 = Array.from({ length: 12 }, (_, i) => ({ ...initial, version: i + 1 }));
  await page.getByRole('button', { name: 'Version history' }).click();
  await page.getByRole('button', { name: 'Retry history' }).click();
  await page.getByRole('button', { name: 'Load older versions' }).click();
  await page.getByRole('button', { name: 'Restore version 2', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Load older versions' }).count(), 0);
});

test('ignores a save response after switching to another deliverable', async t => {
  let finish;
  const { page, state } = await setup(t, { seed: true, holdWrite: async () => new Promise(resolve => { finish = resolve; }) });
  await editor(page).fill('Only deliverable one');
  const saving = page.waitForRequest(request => request.method() === 'PUT');
  await page.getByRole('button', { name: 'Save research', exact: true }).click();
  await saving;
  await page.getByRole('combobox', { name: 'Research deliverable' }).selectOption('d2');
  await page.getByRole('heading', { name: 'Research has not been started' }).waitFor();
  const saved = page.waitForResponse(response => response.request().method() === 'PUT');
  finish(); await saved;
  assert.equal(await page.getByText('Research saved.', { exact: true }).count(), 0);
  assert.equal(await editor(page).count(), 0);
  assert.equal(state.workspaces.d1.document.sections[0].content, 'Only deliverable one');
});

test('an older history response cannot replace history fetched after a save', async t => {
  let finish;
  let calls = 0;
  const { page } = await setup(t, { seed: true, holdHistory: async () => {
    calls += 1;
    if (calls === 1) await new Promise(resolve => { finish = resolve; });
  } });
  await editor(page).fill('New research');
  const oldRequest = page.waitForRequest('**/revisions?*');
  await page.getByRole('button', { name: 'Version history' }).click();
  await oldRequest;
  await page.getByRole('button', { name: 'Save research', exact: true }).click();
  await page.getByText('Research saved.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Version history' }).click();
  const history = page.getByRole('region', { name: 'Research version history' });
  await history.getByText(/Version 2 · Research edited/).waitFor();
  const oldResponse = page.waitForResponse('**/revisions?*'); finish(); await oldResponse;
  await history.getByText(/Version 2 · Research edited/).waitFor();
});

test('ignores a late read after switching projects', async t => {
  let finish;
  const { page } = await setup(t, { seed: true, holdRead: async id => id === 'd2' ? new Promise(resolve => { finish = resolve; }) : undefined });
  await editor(page).waitFor();
  const pending = page.waitForRequest('**/deliverables/d2');
  await page.getByRole('combobox', { name: 'Research deliverable' }).selectOption('d2');
  await pending;
  await page.getByRole('combobox', { name: 'Project', exact: true }).selectOption('p2');
  await page.getByRole('combobox', { name: 'Research deliverable' }).selectOption('d3');
  await page.getByRole('heading', { name: 'Research has not been started' }).waitFor();
  const stale = page.waitForResponse('**/deliverables/d2'); finish(); await stale;
  assert.equal(await page.getByRole('combobox', { name: 'Research deliverable' }).inputValue(), 'd3');
  assert.equal(await editor(page).count(), 0);
});

test('revoking the flag or signing out removes research and unsaved content', async t => {
  const { page, state } = await setup(t, { seed: true });
  await editor(page).fill('Private unsaved draft');
  state.enabled = false;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByRole('tab', { name: 'Research', exact: true }).waitFor({ state: 'detached' });
  assert.equal(await editor(page).count(), 0);
  state.enabled = true;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByRole('tab', { name: 'Research', exact: true }).click();
  await editor(page).waitFor();
  assert.equal(await editor(page).inputValue(), '');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  assert.equal(await editor(page).count(), 0);
});

test('empty projects show a useful message without research requests', async t => {
  const { page, state } = await setup(t, { empty: true });
  await page.getByText('No deliverables are available for this project. Ask your PM to create or release an assignment.').waitFor();
  assert.equal(state.calls.some(call => call.path.includes('/research/')), false);
});

test('previews sources without a model key and opens the actual source viewer', async t => {
  const { page, state } = await setup(t, { seed: true, modelConfigured: false });
  await page.getByText('Configure your own Lumen key in the local backend to generate a summary. You can preview sources without a model key.').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Generate', exact: true }).isDisabled(), true);
  await page.getByRole('textbox', { name: 'Past data focus' }).fill('Client budget');
  await page.getByRole('button', { name: 'Preview sources', exact: true }).click();
  await page.getByText('Retrieved sources (1)', { exact: true }).waitFor();
  await page.getByText('Prior client decision · note · 2026-11-16', { exact: true }).click();
  const link = page.getByRole('link', { name: 'Open source record', exact: true });
  const popup = page.waitForEvent('popup'); await link.click();
  const source = await popup;
  await source.getByRole('heading', { name: 'Research source record', exact: true }).waitFor();
  await source.getByText('The client excluded enterprise buyers because of rollout costs.', { exact: true }).waitFor();
  assert.equal(state.calls.some(call => call.path.endsWith('/past-data/generate')), false);
});

test('generates and refreshes past data with a focus, preserving the other tabs and enabling undo', async t => {
  const { page, state } = await setup(t, { seed: true });
  await editor(page).waitFor();
  await page.getByRole('textbox', { name: 'Past data focus', exact: true }).fill('Client constraints');
  await page.getByRole('button', { name: 'Generate', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[aria-label="Relevant Past Data text past-data"]')?.value?.includes('Prior context:'));
  assert.equal(state.workspaces.d1.version, 2);
  assert.equal(state.workspaces.d1.document.sections[1].content, '');
  assert.equal(state.pastData.d1.focus, 'Client constraints');
  await editor(page).fill('My unsaved edits');
  assert.equal(await page.getByRole('button', { name: 'Generate', exact: true }).isDisabled(), true);
});

test('automatic generation keeps an unsaved draft visible when a new saved version arrives', async t => {
  const { page } = await setup(t, { seed: true, autoPastData: true });
  await editor(page).fill('Do not replace my unsaved draft');
  await page.getByText('Past data: Saved', { exact: false }).waitFor();
  assert.equal(await editor(page).inputValue(), 'Do not replace my unsaved draft');
});

test('typing during a delayed bot-result reload does not lose the new draft', async t => {
  let finish;
  let reads = 0;
  const { page } = await setup(t, { seed: true, holdRead: async () => {
    reads += 1;
    if (reads === 2) await new Promise(resolve => { finish = resolve; });
  } });
  await editor(page).waitFor();
  const pending = page.waitForRequest(request => request.method() === 'GET' && /\/deliverables\/d1$/.test(new URL(request.url()).pathname));
  await page.getByRole('button', { name: 'Generate', exact: true }).click();
  await pending;
  await editor(page).fill('Keep my newly typed text');
  const response = page.waitForResponse(response => response.request().method() === 'GET' && /\/deliverables\/d1$/.test(new URL(response.url()).pathname));
  finish(); await response;
  await page.getByText('The bot saved a new version. Your unsaved draft is kept; reload saved research when ready.', { exact: true }).waitFor();
  assert.equal(await editor(page).inputValue(), 'Keep my newly typed text');
});

test('filters deliverables by workstream and protects drafts when switching workstreams', async t => {
  const { page, state } = await setup(t, { seed: true, extraWorkstreams: true, acceptDialog: false });
  const workstream = page.getByRole('combobox', { name: 'Research workstream', exact: true });
  const deliverable = page.getByRole('combobox', { name: 'Research deliverable', exact: true });
  assert.equal(await workstream.inputValue(), 'w1');
  assert.deepEqual(await deliverable.locator('option').allTextContents(), ['Market research', 'Client recommendation']);
  await editor(page).fill('Keep this research draft');
  await workstream.selectOption('w0');
  assert.equal(await workstream.inputValue(), 'w1');
  assert.equal(await deliverable.inputValue(), 'd1');
  assert.equal(await editor(page).inputValue(), 'Keep this research draft');
  state.acceptDialog = true;
  await workstream.selectOption('w0');
  await page.getByRole('heading', { name: 'Research has not been started' }).waitFor();
  assert.equal(await deliverable.inputValue(), 'd4');
  assert.deepEqual(await deliverable.locator('option').allTextContents(), ['Earlier research', 'Earlier recommendation']);
  assert.equal(await editor(page).count(), 0);
  await workstream.selectOption('w1');
  await editor(page).waitFor();
  assert.equal(await editor(page).inputValue(), '');
});

test('uses workstream IDs even when labels match and retains standalone deliverables', async t => {
  const { page } = await setup(t, { extraWorkstreams: true, duplicateWorkstreamLabels: true, unscoped: true });
  const workstream = page.getByRole('combobox', { name: 'Research workstream', exact: true });
  const deliverable = page.getByRole('combobox', { name: 'Research deliverable', exact: true });
  assert.deepEqual(await workstream.locator('option').allTextContents(), ['Week 1', 'Week 1', 'No workstream']);
  await workstream.selectOption('w0');
  assert.deepEqual(await deliverable.locator('option').allTextContents(), ['Earlier research', 'Earlier recommendation']);
  await workstream.selectOption({ label: 'No workstream' });
  assert.deepEqual(await deliverable.locator('option').allTextContents(), ['Standalone research']);
});

test('retries failed preparation and opens the prepared workspace', async t => {
  const { page, state } = await setup(t, { preparationFailed: true });
  await page.getByRole('button', { name: 'Retry research preparation' }).click();
  await editor(page).waitFor();
  await page.getByText('Ready', { exact: true }).waitFor();
  assert.equal(state.workspaces.d1.version, 1);
  assert.equal(state.calls.filter(call => call.path.endsWith('/preparation/retry')).length, 1);
});

test('polls active preparation and loads the workspace when it becomes ready', async t => {
  const { page } = await setup(t, { preparingPolls: 0 });
  await page.getByText('Preparing…', { exact: true }).waitFor();
  await editor(page).waitFor();
  await page.getByText('Ready', { exact: true }).waitFor();
});

test('does not offer preparation retries to a read-only consultant', async t => {
  const { page } = await setup(t, { preparationFailed: true, editable: false });
  await page.getByText('Needs retry', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Retry research preparation' }).count(), 0);
});

test('manual editor fits a narrow screen and renders source links safely', async t => {
  const { page, state } = await setup(t, { seed: true, viewport: { width: 375, height: 812 } });
  await editor(page).waitFor();
  state.workspaces.d1.document.sections[0].content = 'Prior interviews suggest that evidence quality matters more than volume.';
  state.workspaces.d1.document.sections[0].sourceIds = ['s1'];
  state.workspaces.d1.document.sources = [{ id: 's1', title: 'Synthetic interview notes', url: 'https://example.test/notes' }];
  await page.getByRole('button', { name: 'Reload saved research' }).click();
  const source = page.getByRole('link', { name: 'Synthetic interview notes' });
  await source.waitFor();
  assert.equal(await source.getAttribute('rel'), 'noopener noreferrer');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  await page.screenshot({ path: path.join(__dirname, '../build/agentic-research-browser/preview.png'), fullPage: true });
});


test('framework generation suggests buckets, adoption creates linked findings and rename/remove preserve evidence', async t => {
  const { page, state } = await setup(t, { seed: true });
  await page.getByRole('tab', { name: 'Framework / Structure', exact: true }).click();
  await page.getByRole('textbox', { name: 'Framework focus', exact: true }).fill('Customer segment choice');
  await page.getByRole('button', { name: 'Generate framework', exact: true }).click();
  await page.getByRole('region', { name: 'Suggested framework', exact: true }).waitFor();
  assert.equal(state.workspaces.d1.document.framework, undefined);
  assert.equal(await page.getByText('Interview buyers.', { exact: false }).isVisible(), false);
  await page.locator('summary[aria-label="Preview Customer needs"]').click();
  assert.equal(await page.getByText('Evidence needed: Interview buyers.', { exact: true }).isVisible(), true);
  assert.equal(await page.getByRole('tabpanel', { name: 'Framework / Structure', exact: true }).getByText('Section title', { exact: true }).count(), 0);
  assert.equal(await page.getByText(/After adopting a bucket, you can still edit/).isVisible(), true);
  await page.getByRole('checkbox', { name: 'Customer needs', exact: true }).check();
  assert.equal(await page.getByText('Selected', { exact: true }).isVisible(), true);
  if (process.env.RESEARCH_UI_SCREENSHOT) await page.screenshot({ path: process.env.RESEARCH_UI_SCREENSHOT, fullPage: true });
  await page.getByRole('button', { name: 'Adopt selected buckets', exact: true }).click();
  await page.getByRole('button', { name: 'Save research', exact: true }).click();
  await page.getByRole('tab', { name: 'Findings', exact: true }).click();
  await page.getByRole('textbox', { name: 'Findings text finding_q1', exact: true }).fill('Interview evidence to preserve');
  assert.equal(await page.getByRole('textbox', { name: 'Findings text finding_q3', exact: true }).count(), 0);
  await page.getByRole('button', { name: 'Save research', exact: true }).click();
  await page.getByRole('tab', { name: 'Framework / Structure', exact: true }).click();
  await page.locator('summary[aria-label="Chosen bucket 1"]').click();
  await page.getByRole('textbox', { name: 'Question 1.1', exact: true }).fill('Who signs off on the purchase?');
  await page.getByRole('button', { name: 'Move question down', exact: true }).first().click();
  await page.getByRole('button', { name: 'Save research', exact: true }).click();
  assert.deepEqual(state.workspaces.d1.document.sections.filter(s => s.frameworkQuestionId).map(s => s.frameworkQuestionId), ['q2', 'q1']);
  assert.equal(state.workspaces.d1.document.sections.find(s => s.frameworkQuestionId === 'q1').content, 'Interview evidence to preserve');
  assert.equal(state.workspaces.d1.document.sections.find(s => s.frameworkQuestionId === 'q1').title, 'Who signs off on the purchase?');
  await page.getByRole('button', { name: 'Remove question', exact: true }).nth(1).click();
  await page.getByRole('button', { name: 'Save research', exact: true }).click();
  const orphan = state.workspaces.d1.document.sections.find(s => s.id === 'finding_q1');
  assert.equal(orphan.frameworkQuestionId, undefined);
  assert.equal(orphan.content, 'Interview evidence to preserve');
  assert.match(orphan.title, /Unassigned findings/);
  await page.getByRole('button', { name: 'Reload saved research', exact: true }).click();
  await page.getByRole('tab', { name: 'Findings', exact: true }).click();
  assert.equal(await page.getByRole('textbox', { name: 'Findings text finding_q1', exact: true }).inputValue(), 'Interview evidence to preserve');
});

test('manual framework can be built without generation and is read-only for viewers', async t => {
  const { page, state } = await setup(t, { seed: true });
  await page.getByRole('tab', { name: 'Framework / Structure', exact: true }).click();
  await page.getByRole('button', { name: 'Add bucket', exact: true }).click();
  await page.locator('summary[aria-label="Chosen bucket 1"]').click();
  await page.getByRole('textbox', { name: 'Bucket 1', exact: true }).fill('Feasibility');
  await page.getByRole('button', { name: 'Add question', exact: true }).click();
  await page.getByRole('textbox', { name: 'Question 1.1', exact: true }).fill('Can we support the pilot?');
  assert.equal(await page.getByRole('button', { name: 'Generate framework', exact: true }).isDisabled(), true);
  await page.getByRole('button', { name: 'Save research', exact: true }).click();
  assert.equal(state.workspaces.d1.document.sections.filter(s => s.frameworkQuestionId).length, 1);
  state.editable = false;
  await page.getByRole('button', { name: 'Reload saved research', exact: true }).click();
  await page.locator('summary[aria-label="Chosen bucket 1"]').click();
  await page.getByRole('textbox', { name: 'Question 1.1', exact: true }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'Question 1.1', exact: true }).isDisabled(), true);
  assert.equal(state.calls.some(c => c.path.endsWith('/framework/generate')), false);
});


async function adoptedBucket(t) {
  const fixture = await setup(t, { seed: true });
  const { page } = fixture;
  await page.getByRole('tab', { name: 'Framework / Structure', exact: true }).click();
  await page.getByRole('button', { name: 'Generate framework', exact: true }).click();
  await page.getByRole('button', { name: 'Adopt all', exact: true }).click();
  await page.getByRole('button', { name: 'Save research', exact: true }).click();
  await page.getByText('Research saved.', { exact: true }).waitFor();
  return fixture;
}

test('researches an adopted bucket, adds or revises its findings, preserves other buckets and supports undo', async t => {
  const { page, state } = await adoptedBucket(t);
  await page.locator('summary[aria-label="Chosen bucket 1"]').click();
  await page.getByRole('button', { name: 'Research this bucket', exact: true }).click();
  await page.getByRole('textbox', { name: 'Findings text finding_q1', exact: true }).fill('Manual evidence to keep');
  await page.getByRole('button', { name: 'Save research', exact: true }).click();
  await page.getByText('Research saved.', { exact: true }).waitFor();
  const beforeVersion = state.workspaces.d1.version;
  await page.getByRole('textbox', { name: 'Bucket research focus', exact: true }).fill('Client constraints');
  await page.getByRole('button', { name: 'Research this bucket', exact: true }).click();
  await page.getByText('Bucket findings saved. Review the sources below; use Version history to undo.', { exact: true }).waitFor();
  assert.match(await page.getByRole('textbox', { name: 'Findings text finding_q1', exact: true }).inputValue(), /Manual evidence to keep/);
  assert.match(await page.getByRole('textbox', { name: 'Findings text finding_q2', exact: true }).inputValue(), /Sourced finding/);
  assert.equal(await page.getByRole('textbox', { name: 'Findings text finding_q3', exact: true }).inputValue(), '');
  assert.equal(await page.getByRole('link', { name: 'Client constraint source', exact: true }).count(), 2);
  const call = state.calls.find(c => c.path.endsWith('/findings/buckets/b1/research'));
  assert.deepEqual(call.body, { expectedVersion: beforeVersion, mode: 'add', focus: 'Client constraints' });
  await page.getByRole('combobox', { name: 'Existing findings action', exact: true }).selectOption('revise');
  state.acceptDialog = false;
  await page.getByRole('button', { name: 'Research this bucket', exact: true }).click();
  assert.equal(state.calls.filter(c => c.path.endsWith('/findings/buckets/b1/research')).length, 1);
  state.acceptDialog = true;
  await page.getByRole('button', { name: 'Research this bucket', exact: true }).click();
  await page.getByText('Bucket findings saved. Review the sources below; use Version history to undo.', { exact: true }).waitFor();
  assert.doesNotMatch(await page.getByRole('textbox', { name: 'Findings text finding_q1', exact: true }).inputValue(), /Manual evidence/);
  await page.getByRole('button', { name: 'Version history', exact: true }).click();
  await page.getByRole('button', { name: `Restore version ${beforeVersion}`, exact: true }).click();
  await page.getByText(`Restored version ${beforeVersion} as a new version.`, { exact: true }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'Findings text finding_q1', exact: true }).inputValue(), 'Manual evidence to keep');
});

test('bucket research shows progress, keeps errors retryable and blocks unsaved or read-only edits', async t => {
  const { page, state } = await adoptedBucket(t);
  await page.getByRole('tab', { name: 'Findings', exact: true }).click();
  await page.getByRole('textbox', { name: 'Findings text finding_q1', exact: true }).fill('Unsaved text');
  assert.equal(await page.getByRole('button', { name: 'Research this bucket', exact: true }).isDisabled(), true);
  await page.getByRole('button', { name: 'Save research', exact: true }).click();
  await page.getByText('Research saved.', { exact: true }).waitFor();
  let finish;
  state.holdWrite = () => new Promise(resolve => { finish = resolve; });
  await page.getByRole('button', { name: 'Research this bucket', exact: true }).click();
  await page.getByRole('button', { name: 'Researching bucket…', exact: true }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'Findings text finding_q1', exact: true }).isDisabled(), true);
  state.findingsFail = true; state.holdWrite = null; finish();
  await page.getByRole('alert').filter({ hasText: 'could not be read' }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'Findings text finding_q1', exact: true }).inputValue(), 'Unsaved text');
  state.findingsFail = false;
  await page.getByRole('button', { name: 'Research this bucket', exact: true }).click();
  await page.getByText('Bucket findings saved. Review the sources below; use Version history to undo.', { exact: true }).waitFor();
  state.editable = false;
  await page.getByRole('button', { name: 'Reload saved research', exact: true }).click();
  await page.getByRole('region', { name: 'Research a bucket', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Research this bucket', exact: true }).count(), 0);
});


test('bucket planning failures are explained separately and keep saved research', async t => {
  const { page, state } = await adoptedBucket(t);
  await page.getByRole('tab', { name: 'Findings', exact: true }).click();
  state.findingsFail = true; state.findingsFailureCode = 'INVALID_SEARCH_PLAN';
  const version = state.workspaces.d1.version;
  await page.getByRole('button', { name: 'Research this bucket', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'web-search plan after one correction' }).waitFor();
  assert.equal(state.workspaces.d1.version, version);
  assert.equal(await page.getByRole('textbox', { name: 'Findings text finding_q1', exact: true }).inputValue(), '');
});


test('recovered bucket findings report gaps without showing a whole-run failure', async t => {
  const { page, state } = await adoptedBucket(t);
  state.recoveredFindings = true;
  await page.getByRole('tab', { name: 'Findings', exact: true }).click();
  await page.getByRole('button', { name: 'Research this bucket', exact: true }).click();
  await page.getByText('Bucket findings saved with evidence gaps. Unsupported draft claims were omitted; existing findings for unanswered questions were kept. Review the gaps below.', { exact: true }).waitFor();
  assert.match(await page.getByRole('textbox', { name: 'Findings text finding_q1', exact: true }).inputValue(), /Sourced finding/);
  assert.equal(await page.getByRole('alert').count(), 0);
});



async function openBot(page) {
  await page.getByRole('button', { name: 'Open OTCR Bot', exact: true }).click();
  await page.getByRole('complementary', { name: 'OTCR Bot', exact: true }).waitFor();
}
async function sendBot(page, message) {
  await page.getByRole('textbox', { name: 'Message OTCR Bot', exact: true }).fill(message);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}
async function closeBot(page) { await page.getByRole('button', { name: 'Close OTCR Bot', exact: true }).click(); }

test('existing bot popup edits across tabs, refreshes the workspace and offers Undo in the conversation', async t => {
  const { page, state } = await setup(t, { seed: true });
  await editor(page).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Edit with bot', exact: true }).count(), 0);
  await openBot(page);
  await page.getByLabel('Selected research workspace').filter({ hasText: 'Market research' }).waitFor();
  await sendBot(page, 'Shorten past data and revise planning notes');
  const undo = page.getByRole('button', { name: 'Undo bot edit', exact: true });
  await undo.waitFor();
  await page.waitForFunction(() => !document.querySelector('[aria-label="Stop"]'));
  assert.equal(await editor(page).inputValue(), 'Shortened client context.');
  assert.equal(state.workspaces.d1.version, 2);
  const call = state.calls.find(call => call.path.endsWith('/chat'));
  assert.deepEqual(call.body.research, { deliverableId: 'd1', expectedVersion: 1, editingBlocked: false });
  assert.equal(call.body.projectId, 'p1');
  assert.equal(call.body.sprintId, 'w1');
  await undo.click();
  await page.getByRole('button', { name: 'Bot edit undone', exact: true }).waitFor();
  assert.equal(state.workspaces.d1.version, 3);
  assert.deepEqual(state.workspaces.d1.document, blank());
});

test('popup clarification uses the same text input and retains the original edit request', async t => {
  const { page, state } = await setup(t, { seed: true, botClarify: true });
  await editor(page).waitFor(); await openBot(page);
  await page.getByRole('button', { name: 'Shorten Relevant Past Data', exact: true }).click();
  assert.equal(await page.getByRole('textbox', { name: 'Message OTCR Bot', exact: true }).inputValue(), 'Shorten Relevant Past Data: ');
  await sendBot(page, 'Shorten it');
  await page.getByRole('status').filter({ hasText: 'Reply below' }).waitFor();
  assert.equal(state.workspaces.d1.version, 1);
  await sendBot(page, 'Relevant Past Data');
  await page.getByRole('button', { name: 'Undo bot edit', exact: true }).waitFor();
  const calls = state.calls.filter(call => call.path.endsWith('/chat'));
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].body.research.pending, { prompt: 'Shorten it', clarifications: [{ question: 'Which section should I shorten?', answer: 'Relevant Past Data' }] });
});

test('popup keeps discussion available with drafts and blocks editing; later changes disable direct Undo', async t => {
  const { page, state } = await setup(t, { seed: true });
  await editor(page).fill('Manual draft'); await openBot(page);
  await sendBot(page, 'Explain the research workflow');
  await page.getByText('This is a discussion answer. No research was changed.', { exact: true }).waitFor();
  assert.equal(state.workspaces.d1.version, 1);
  await sendBot(page, 'Shorten context');
  await page.getByText('Research editing is blocked. Save or discard your draft first.', { exact: true }).waitFor();
  assert.equal(state.workspaces.d1.version, 1);
  await closeBot(page);
  await page.getByRole('button', { name: 'Save research', exact: true }).click();
  await page.getByText('Research saved.', { exact: true }).waitFor();
  await openBot(page); await sendBot(page, 'Shorten context');
  await page.getByRole('button', { name: 'Undo bot edit', exact: true }).waitFor();
  await closeBot(page);
  await editor(page).fill('Later manual edit');
  await page.getByRole('button', { name: 'Save research', exact: true }).click();
  await page.getByText('Research saved.', { exact: true }).waitFor();
  await openBot(page);
  assert.equal(await page.getByRole('button', { name: 'Undo bot edit', exact: true }).isDisabled(), true);
});

test('switching deliverables resets popup context and ignores a late reply for the old workspace', async t => {
  const { page, state, seed } = await setup(t, { seed: true }); seed('d2');
  await editor(page).waitFor(); await openBot(page);
  let finish; state.holdChat = () => new Promise(resolve => { finish = resolve; });
  await sendBot(page, 'Shorten context');
  await page.getByRole('button', { name: 'Stop', exact: true }).waitFor();
  await closeBot(page);
  await page.getByRole('combobox', { name: 'Research deliverable' }).selectOption('d2');
  await editor(page).waitFor();
  finish(); state.holdChat = null;
  await openBot(page);
  await page.getByLabel('Selected research workspace').filter({ hasText: 'Client recommendation' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Undo bot edit', exact: true }).count(), 0);
  assert.equal(await editor(page).inputValue(), '');
  await sendBot(page, 'Shorten context');
  await page.getByRole('button', { name: 'Undo bot edit', exact: true }).waitFor();
  const calls = state.calls.filter(call => call.path.endsWith('/chat'));
  assert.equal(calls.at(-1).body.research.deliverableId, 'd2');
  assert.equal(calls.at(-1).body.conversationId, undefined);
});

test('saved edits retain Undo and cannot be blindly retried when the remaining chat reply fails', async t => {
  const { page, state } = await setup(t, { seed: true, failAfterEdit: true });
  await editor(page).waitFor(); await openBot(page); await sendBot(page, 'Shorten context');
  await page.getByRole('alert').filter({ hasText: 'edit was saved' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Retry', exact: true }).count(), 0);
  assert.equal(state.workspaces.d1.version, 2);
  await page.getByRole('button', { name: 'Undo bot edit', exact: true }).click();
  await page.getByRole('button', { name: 'Bot edit undone', exact: true }).waitFor();
});

async function editedWithBot(t) {
  const item = await setup(t, { seed: true });
  await editor(item.page).waitFor(); await openBot(item.page); await sendBot(item.page, 'Shorten context');
  await item.page.getByRole('button', { name: 'Undo bot edit', exact: true }).waitFor();
  await item.page.waitForFunction(() => !document.querySelector('[aria-label="Stop"]'));
  return item;
}

test('Undo polish: progress blocks duplicate clicks and confirms a durable restore version', async t => {
  const { page, state } = await editedWithBot(t);
  let finish; state.holdWrite = () => new Promise(resolve => { finish = resolve; });
  await page.getByRole('button', { name: 'Undo bot edit', exact: true }).evaluate(button => { button.click(); button.click(); });
  await page.getByRole('button', { name: 'Undoing…', exact: true }).waitFor();
  assert.equal(await editor(page).isDisabled(), true);
  assert.equal(await page.getByRole('button', { name: 'Stop', exact: true }).count(), 0);
  assert.equal(state.calls.filter(call => call.path.endsWith('/restore')).length, 1);
  state.holdWrite = null; finish();
  await page.getByRole('button', { name: 'Bot edit undone', exact: true }).waitFor();
  await page.getByText('Restored version 1 as version 3. All earlier versions remain available.', { exact: true }).waitFor();
  assert.deepEqual(state.revisions.d1.map(row => row.action), ['INITIALIZE', 'EDIT', 'RESTORE']);
  await page.getByRole('button', { name: 'View version history', exact: true }).click();
  await page.getByRole('region', { name: 'Research version history', exact: true }).waitFor();
});

test('Undo polish: a failed save preserves research and offers a version-checked retry', async t => {
  const { page, state } = await editedWithBot(t); state.failSaveOnce = true;
  await page.getByRole('button', { name: 'Undo bot edit', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'Your saved version is unchanged' }).waitFor();
  assert.equal(state.workspaces.d1.version, 2);
  assert.equal(await editor(page).inputValue(), 'Shortened client context.');
  await page.getByRole('button', { name: 'Try Undo again', exact: true }).click();
  await page.getByRole('button', { name: 'Bot edit undone', exact: true }).waitFor();
  assert.equal(state.workspaces.d1.version, 3);
  assert.equal(await page.getByRole('alert').count(), 0);
  assert.deepEqual(state.calls.filter(call => call.path.endsWith('/restore')).map(call => call.body), [{ expectedVersion: 2, targetVersion: 1 }, { expectedVersion: 2, targetVersion: 1 }]);
});

test('Undo polish: a lost response is reconciled without a duplicate restore', async t => {
  const { page, state } = await editedWithBot(t); state.failRestoreAfterCommitOnce = true;
  await page.getByRole('button', { name: 'Undo bot edit', exact: true }).click();
  await page.getByRole('button', { name: 'Bot edit undone', exact: true }).waitFor();
  assert.equal(state.workspaces.d1.version, 3);
  assert.deepEqual(state.workspaces.d1.document, blank());
  assert.equal(state.calls.filter(call => call.path.endsWith('/restore')).length, 1);
});

test('Undo polish: an unknown outcome blocks blind retry and links to history', async t => {
  const { page, state } = await editedWithBot(t); state.failSaveOnce = true; state.failHistoryOnce = true;
  await page.getByRole('button', { name: 'Undo bot edit', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'Could not confirm whether Undo saved' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Undo bot edit', exact: true }).isDisabled(), true);
  assert.equal(await page.getByRole('button', { name: 'Try Undo again', exact: true }).count(), 0);
  assert.equal(state.workspaces.d1.version, 2);
  await page.getByRole('button', { name: 'View version history', exact: true }).click();
  await page.getByRole('region', { name: 'Research version history', exact: true }).waitFor();
});

test('Undo polish: a teammate save racing with Undo is never overwritten', async t => {
  const { page, state } = await editedWithBot(t); state.conflict = true;
  await page.getByRole('button', { name: 'Undo bot edit', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'No later changes were overwritten' }).waitFor();
  assert.equal(state.workspaces.d1.version, 3);
  assert.equal(state.workspaces.d1.document.sections[0].content, 'Saved by a teammate');
  assert.equal(state.revisions.d1.filter(row => row.action === 'RESTORE').length, 0);
  assert.equal(await page.getByRole('button', { name: 'Undo bot edit', exact: true }).isDisabled(), true);
});

test('Undo polish: drafts explain the block and only the latest consecutive edit can be undone', async t => {
  const { page, state } = await editedWithBot(t);
  await closeBot(page); await editor(page).fill('Unsaved manual notes'); await openBot(page);
  await page.getByText('Save or discard your unsaved draft before undoing.', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Undo bot edit', exact: true }).isDisabled(), true);
  await closeBot(page); await page.getByRole('button', { name: 'Save research', exact: true }).click();
  await page.getByText('Research saved.', { exact: true }).waitFor();
  const before = clone(state.workspaces.d1.document);
  await openBot(page); await sendBot(page, 'Revise the saved research again');
  await page.waitForFunction(() => document.querySelectorAll('[aria-label="Bot edit result"]').length === 2 && !document.querySelector('[aria-label="Stop"]'));
  const undo = page.getByRole('button', { name: 'Undo bot edit', exact: true });
  assert.equal(await undo.nth(0).isDisabled(), true); await undo.nth(1).click();
  await page.getByRole('button', { name: 'Bot edit undone', exact: true }).waitFor();
  assert.equal(state.workspaces.d1.version, 5); assert.deepEqual(state.workspaces.d1.document, before);
  assert.equal(await undo.isDisabled(), true);
});

test('Undo polish: history survives a page reload and can recover the bot edit after Undo', async t => {
  const { page, state } = await editedWithBot(t);
  await page.getByRole('button', { name: 'Undo bot edit', exact: true }).click();
  await page.getByRole('button', { name: 'Bot edit undone', exact: true }).waitFor();
  await page.reload(); await page.getByRole('tab', { name: 'Research', exact: true }).click(); await editor(page).waitFor();
  await page.getByRole('button', { name: 'Version history', exact: true }).click();
  await page.getByRole('button', { name: 'Restore version 2', exact: true }).click();
  await page.getByText('Restored version 2 as a new version.', { exact: true }).waitFor();
  assert.equal(state.workspaces.d1.version, 4); assert.equal(await editor(page).inputValue(), 'Shortened client context.');
});

test('switches both the preview and the bot to the chosen submission and starts a fresh conversation', async t => {
  const files = [1, 2].map(version => ({ id: 'submission-' + version, version, fileName: 'Demo paper',
    fileUrl: 'https://docs.google.com/document/d/syntheticdocument1234567890' + version + '/edit' }));
  const { page, state } = await setup(t, { documentSubmissions: files });
  await page.route('https://docs.google.com/**', route => route.fulfill({ body: 'Synthetic preview' }));
  await page.getByRole('tab', { name: 'Documents' }).click();
  await page.getByLabel('Deliverable', { exact: true }).selectOption('d1');
  await page.getByLabel('Submission', { exact: true }).waitFor();
  await page.getByLabel('Open OTCR Bot').click();
  for (const file of files.slice().reverse()) {
    await page.getByLabel('Submission', { exact: true }).selectOption(file.id);
    assert.equal(await page.locator('iframe').getAttribute('src'), file.fileUrl.replace('/edit', '/preview'));
    await page.getByLabel('Message OTCR Bot').fill('Review this file.');
    const done = page.waitForResponse('**/agentic-cms/chat');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await done;
    await page.getByText('This is a discussion answer. No research was changed.', { exact: true }).waitFor();
    const request = state.calls.filter(call => call.path === '/api/agentic-cms/chat').at(-1).body;
    assert.deepEqual([request.projectId, request.deliverableId, request.submissionId, request.conversationId], ['p1', 'd1', file.id, undefined]);
  }
});

test('opens the approval link on the exact submission and offers the saved PDF after approval', async t => {
  const files = [1, 2].map(version => ({ id: 'sub-' + version, version, fileName: 'Fictional deck', fileUrl: 'https://example.test/deck' }));
  const { page, state } = await setup(t, { documentSubmissions: files, demoCopy: true });
  await page.goto('http://research.test/agentic-cms/?tab=documents&project=p1&deliverable=d1&submission=sub-1');
  const choose = page.getByLabel(/Select the final PDF export/);
  await choose.waitFor();
  assert.equal(await page.getByLabel('Submission', { exact: true }).inputValue(), 'sub-1');
  assert.equal(await page.getByRole('button', { name: 'Approve and keep this PDF' }).count(), 0);
  await choose.setInputFiles({ name: 'demonstration.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 fictional approval') });
  await page.getByRole('button', { name: 'Approve and keep this PDF' }).click();
  await page.getByRole('button', { name: 'Download approved PDF' }).waitFor();
  assert.match(state.approvalUpload, /%PDF-1.4 fictional approval/);
  assert.equal(state.calls.filter(call => call.method === 'POST' && call.path.endsWith('/submissions/sub-1/approved-copy')).length, 1);
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download approved PDF' }).click();
  assert.equal((await downloaded).suggestedFilename(), 'approved-submission-v1.pdf');
});
