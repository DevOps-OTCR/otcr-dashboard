const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

// Loads a dependency-free TypeScript module from the Agentic CMS feature folder.
function load(file) {
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(`${__dirname}/../../features/agentic-cms/${file}`, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 },
  }).outputText;
  vm.runInNewContext(code, { exports, URL }); // URL is a browser global that a bare sandbox lacks
  return exports;
}

const { createSseParser } = load('sse.ts');
const { CITATION_PREFIX, linkCitations, withSourceList } = load('citations.ts');
const parse = (...chunks) => {
  const events = [];
  const push = createSseParser(e => events.push(e));
  chunks.forEach(push);
  return JSON.parse(JSON.stringify(events));
};

test('SSE: parses complete frames in order', () => {
  assert.deepEqual(parse('data: {"type":"text_delta","text":"Hi"}\n\ndata: {"type":"done"}\n\n'), [
    { type: 'text_delta', text: 'Hi' },
    { type: 'done' },
  ]);
});

test('SSE: reassembles a frame split across network chunks', () => {
  assert.deepEqual(parse('data: {"type":"text_', 'delta","text":"Hel', 'lo"}\n', '\n'), [{ type: 'text_delta', text: 'Hello' }]);
});

test('SSE: ignores heartbeats and malformed frames, accepts CRLF', () => {
  assert.deepEqual(parse(': ping\n\n', 'data: {not json}\n\n', 'data: {"type":"done"}\r\n\r\n'), [{ type: 'done' }]);
});

test('SSE: waits for the blank line before emitting', () => {
  assert.deepEqual(parse('data: {"type":"done"}\n'), []);
});

const sources = [
  { id: 1, title: 'A', url: 'https://a.test/x' },
  { id: 2, title: 'B', url: 'https://b.test/y' },
];
const link = id => `[\\[${id}\\]](${CITATION_PREFIX}${id})`;

test('citations: links only backend sources; invented [n] stay plain text', () => {
  assert.equal(linkCitations('Growing [1], rivals [2], invented [99].', sources), `Growing ${link(1)}, rivals ${link(2)}, invented [99].`);
});

test('citations: leaves code and existing markdown links alone', () => {
  assert.equal(linkCitations('Use `list[1]` here.', sources), 'Use `list[1]` here.');
  assert.equal(linkCitations('```\nrows[2]\n```', sources), '```\nrows[2]\n```');
  assert.equal(linkCitations('See [1](https://example.com).', sources), 'See [1](https://example.com).');
});

test('citations: never links a source without an http(s) URL', () => {
  assert.equal(linkCitations('Claim [1].', [{ id: 1, title: 'x', url: 'javascript:alert(1)' }]), 'Claim [1].');
  assert.equal(linkCitations('Claim [1].', []), 'Claim [1].');
});

const { pickWorkstream } = load('workstream.ts');
const week = (id, start, end) => ({ id, name: id, weekStartDate: `${start}T00:00:00.000Z`, weekEndDate: `${end}T00:00:00.000Z` });
const weeks = [week('w3', '2026-11-16', '2026-11-22'), week('w2', '2026-11-09', '2026-11-15'), week('w1', '2026-11-02', '2026-11-08')]; // newest first, like the API
const chicago = 'America/Chicago';

test('workstream: picks the week containing today, whatever the list order', () => {
  const now = new Date('2026-11-11T18:00:00Z');
  assert.equal(pickWorkstream(weeks, '', chicago, now), 'w2');
  assert.equal(pickWorkstream([...weeks].reverse(), '', chicago, now), 'w2');
});

test('workstream: decides today in the project timezone', () => {
  const sundayNightInChicago = new Date('2026-11-09T03:00:00Z'); // already Monday in UTC
  assert.equal(pickWorkstream(weeks, '', chicago, sundayNightInChicago), 'w1');
  assert.equal(pickWorkstream(weeks, '', 'UTC', sundayNightInChicago), 'w2');
});

test('workstream: keeps a selection that is still listed', () => {
  assert.equal(pickWorkstream(weeks, 'w3', chicago, new Date('2026-11-11T18:00:00Z')), 'w3');
});

test('workstream: replaces a selection that is no longer listed', () => {
  assert.equal(pickWorkstream(weeks, 'gone', chicago, new Date('2026-11-11T18:00:00Z')), 'w2');
});

test('workstream: leaves No workstream selected when no released week contains today', () => {
  assert.equal(pickWorkstream(weeks, '', chicago, new Date('2026-12-25T18:00:00Z')), '');
  assert.equal(pickWorkstream(weeks, '', chicago, new Date('2026-10-01T18:00:00Z')), '');
  assert.equal(pickWorkstream([], '', chicago, new Date('2026-11-11T18:00:00Z')), '');
});

test('workstream: an unrecognized project timezone falls back to Chicago', () => {
  assert.equal(pickWorkstream(weeks, '', 'Not/AZone', new Date('2026-11-09T03:00:00Z')), 'w1');
});

test('citations: copied text appends a numbered source list', () => {
  assert.equal(withSourceList('Answer [1].', sources.slice(0, 1)), 'Answer [1].\n\nSources:\n[1] A https://a.test/x');
  assert.equal(withSourceList('No sources.', []), 'No sources.');
});

const ID = '1TestDocId_ResearchWhitepaper_000000000000';
const docs = () => load('documents.ts');
test('documents: embeds Google Doc links only, keeping a valid tab', () => {
  const { googleDocEmbed } = docs();
  assert.deepEqual(JSON.parse(JSON.stringify(googleDocEmbed(`https://docs.google.com/document/d/${ID}/edit?tab=t.0`))),
    { documentId: ID, embedUrl: `https://docs.google.com/document/d/${ID}/preview?tab=t.0`, openUrl: `https://docs.google.com/document/d/${ID}/edit?tab=t.0` });
  assert.equal(googleDocEmbed(`https://docs.google.com/document/u/1/d/${ID}/edit?tab=javascript:x`).embedUrl, `https://docs.google.com/document/d/${ID}/preview`);
  for (const bad of ['http://docs.google.com/document/d/' + ID, `https://docs.google.com/presentation/d/${ID}/edit`, 'https://evil.test/document/d/' + ID, 'not a url', ''])
    assert.equal(googleDocEmbed(bad), null);
});

test('documents: lists Google Doc and PowerPoint submissions newest first', () => {
  const { previewSubmissions } = docs();
  const doc = (v, at) => ({ fileUrl: `https://docs.google.com/document/d/${ID}/edit`, version: v, submittedAt: at });
  const deck = { fileUrl: 'https://tenant.sharepoint.com/:p:/g/abc', version: 5, submittedAt: '2026-11-04' };
  const out = previewSubmissions([doc(1, '2026-11-01'), deck, { fileUrl: 'https://x.test/a.pptx', version: 3, submittedAt: '2026-11-03' }, { fileUrl: null, version: 4 }, doc(2, '2026-11-02')]);
  assert.deepEqual(out.map(s => s.version), [5, 2, 1]);
  assert.deepEqual(JSON.parse(JSON.stringify(previewSubmissions(undefined))), []);
});

test('documents: recognizes only PowerPoint links in OneDrive for Business or SharePoint', () => {
  const { powerPointLink } = docs();
  for (const good of ['https://tenant-my.sharepoint.com/:p:/g/personal/x/abc?e=1', 'https://tenant.sharepoint.com/sites/a/Deck.PPTX',
    'https://tenant.sharepoint.com/_layouts/15/Doc.aspx?sourcedoc=1&file=Deck.pptx&action=edit'])
    assert.equal(powerPointLink(good), good);
  for (const bad of ['https://tenant.sharepoint.com/:w:/g/abc', 'https://tenant.sharepoint.com/:x:/g/a.pptx', 'https://tenant.sharepoint.com/sites/a/Paper.docx',
    'http://tenant.sharepoint.com/:p:/g/abc', 'https://tenant.sharepoint.com.evil.test/:p:/g/abc', 'https://evilsharepoint.com/:p:/g/abc',
    'https://user@tenant.sharepoint.com/:p:/g/abc', 'https://tenant.sharepoint.com:8443/:p:/g/abc', 'https://1drv.ms/p/s!abc', 'javascript:alert(1)', 'not a url', '', null, undefined])
    assert.equal(powerPointLink(bad), null, String(bad));
});

test('documents: the preview frame loads only SharePoint pages', () => {
  const { isPreviewLink } = docs();
  assert.equal(isPreviewLink('https://tenant.sharepoint.com/_layouts/15/embed.aspx?access_token=synthetic'), true);
  for (const bad of ['https://evil.test/embed.aspx', 'https://sharepoint.com.evil.test/', 'http://tenant.sharepoint.com/', 'javascript:alert(1)', '', null, undefined, {}])
    assert.equal(isPreviewLink(bad), false, String(bad));
});

test('documents: an approved PowerPoint edit reloads the preview, but a proposal, failure or comment does not', () => {
  const { isDocEdit } = docs();
  assert.equal(isDocEdit('edit_pptx', true), true);
  assert.equal(isDocEdit('edit_pptx', true, true), false);
  assert.equal(isDocEdit('edit_pptx', false), false);
  assert.equal(isDocEdit('add_pptx_comments', true), false);
});

test('documents: only a successful edit_google_doc reloads the Doc', () => {
  const { DOC_EDITED_EVENT, isDocEdit } = docs();
  assert.equal(DOC_EDITED_EVENT, 'agentic-cms:doc-edited');
  assert.equal(isDocEdit('edit_google_doc', true), true);
  assert.equal(isDocEdit('edit_google_doc', false), false);
  assert.equal(isDocEdit('comment_google_doc', true), false);
  assert.equal(isDocEdit(undefined, true), false);
});

test('documents: an edit only prepared for approval does not reload the Doc', () => {
  const { isDocEdit } = docs();
  assert.equal(isDocEdit('edit_google_doc', true, true), false);
  assert.equal(isDocEdit('edit_google_doc', true, false), true);
});

test('documents: the bot gets the page deliverable only when both are on the same project', () => {
  const { chatDeliverable } = docs();
  assert.equal(chatDeliverable('p1', { projectId: 'p1', id: 'd1' }), 'd1');
  assert.equal(chatDeliverable('p2', { projectId: 'p1', id: 'd1' }), undefined);
  assert.equal(chatDeliverable('p1', undefined), undefined);
  assert.equal(chatDeliverable('', { projectId: '', id: 'd1' }), undefined);
});
