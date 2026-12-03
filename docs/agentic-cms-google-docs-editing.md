# Editing Google Docs from the CMS: walkthrough for Stefan

Group 4 prototype, branch `feat/docs-editing-prototype`. The interface is defined in
`backend/src/agentic-cms/documents/google-doc-edit.contract.ts`; the design and spike notes are in
`docs/superpowers/specs/2026-11-27-google-docs-editing-design.md`. PowerPoint editing is a separate
workstream. Everything below was checked against a real Google Doc (the sample Doc) on 2026-11-27/28.
Values shown are from `backend/.spike-out/whitepaper-demo.ts`, a git-ignored script that sends the
same raw requests the service builds. The bot's Google account appears here as `<bot service account>`.

## 1. Sample Doc and the read, edit, verify interface

Sample Doc: "OTCR research edit spike", in Satya's Drive, shared with `<bot service account>` as
Editor: `https://docs.google.com/document/d/1iMnoUg47kdCW7W0ewQcsSr7SHb8BwbDWjwyF8U7yZI8/edit`.
It has three tabs, one per research section: Relevant Past Data, Framework, Findings, each with a
Heading 1 and an empty paragraph. Treat it as a throwaway: the demo appends to its Findings tab.

The Doc is found through a CMS submission the caller can already see (`projectId`, `deliverableId`,
`submissionId`). The link is never taken from tool input.

### Read

`read_google_doc` (existing) returns `document.revisionId`, `document.textHash` and the paragraphs
with their text. Keep `revisionId`: every edit is based on it.

### Set up the three sections (`GoogleDocEditService.setupSections`)

A service method for your backend feature, not a tool: call it after your own permission check and
user confirmation.

Input: `projectId`, `deliverableId`, `submissionId`, `titles` (default `Relevant Past Data`,
`Framework`, `Findings`). On a shared Doc it renames tab 1 and adds the missing tabs, each with a
Heading 1. Running it again skips tabs that exist. Output: `documentId`, `revisionId`, and
`sections: [{ title, tabId, headingId, created }]`. Store that map next to the deliverable.
To find a section later without the stored map, `read_google_doc` also returns
`sections: [{ section, tabId, headingId, firstParagraph }]`. The approval card names the section the
server resolved from `tabId`/`headingId`, never the caller's `title`. Duplicate setup titles are refused.

### Edit (`edit_google_doc`)

Input (all fields required unless marked):

| Field | Meaning |
|---|---|
| `projectId`, `deliverableId`, `submissionId` | The CMS submission whose link is a Google Doc |
| `target` | `{ tabId, headingId?, title? }`: the section |
| `op` | `append` (new paragraph at the end of the section) or `replace` |
| `text` | New paragraph (append) or replacement text (replace, no newlines), up to 10,000 characters |
| `quote` | Required for `replace`: exact text that occurs once in the section |
| `revisionId` | `document.revisionId` from the read the edit is based on |

Output: `schemaVersion: "1"`, `saved`, `reason` (`null`, or `not-verified`), `documentId`,
`revisionId` (use it for the next edit), `textHash`, `section: { tabId, headingId, title,
relocated }`, `paragraph` (the text as re-read from Google).

Error codes: `DOC_NO_EDIT_ACCESS` (bot is Viewer or Commenter), `DOC_CHANGED` (the Doc's revision
differs from `revisionId`: read again), `SECTION_NOT_FOUND` (tab and title both missing; the bot
never guesses), `QUOTE_NOT_FOUND`, `QUOTE_AMBIGUOUS`, `EDIT_TEXT_INVALID` (replacement text contains a newline).

**What "verified" means.** After Google accepts the write, the service reads the Doc again and
checks that the new text is inside the target section, and, for `replace`, that the old quote is gone.
`saved: true` means that re-read found it. If Google accepted the write but the re-read cannot find
it, the result is `saved: false, reason: "not-verified"`.

**Stale-write guard.** Every write carries `writeControl.requiredRevisionId`. If anyone (a consultant
typing, or an earlier bot edit) changed the Doc since that revision, Google rejects the whole batch
and applies nothing.

### Real inputs and outputs (raw Google requests from the demo run)

Read (Findings tab, before the demo): revision `<rev0>`, `textHash`
`sha256:3d961f88...a1c6`.

Append, guarded by `<rev0>` (the second request sets `NORMAL_TEXT` explicitly so the new paragraph
cannot inherit heading style):

```json
[
  { "insertText": { "location": { "index": 120, "tabId": "t.duruiaqrjud9" },
      "text": "\nDemo finding 2026-11-28: Peer firms report a 12% cost reduction after the pilot. [Source: example.org, 2026]" } },
  { "updateParagraphStyle": { "range": { "startIndex": 121, "endIndex": 230, "tabId": "t.duruiaqrjud9" },
      "paragraphStyle": { "namedStyleType": "NORMAL_TEXT" }, "fields": "namedStyleType" } }
]
```

Verified by re-read: `saved: true`, style `NORMAL_TEXT`, new revision `<rev1>`, `textHash` changed to
`sha256:a4504d69...f2b5`, paragraph "Demo finding 2026-11-28: Peer firms report a 12% cost reduction
after the pilot. [Source: example.org, 2026]".

Replace `12% cost reduction` with `14% cost reduction`, guarded by `<rev1>`:

```json
[
  { "deleteContentRange": { "range": { "startIndex": 166, "endIndex": 184, "tabId": "t.duruiaqrjud9" } } },
  { "insertText": { "location": { "index": 166, "tabId": "t.duruiaqrjud9" }, "text": "14% cost reduction" } }
]
```

Verified: `saved: true`, old quote gone, paragraph now "...report a 14% cost reduction after the
pilot. [Source: example.org, 2026]", `textHash` `sha256:793689c4...26e4`.

Stale write: a third request reusing `<rev1>` (taken before the replace) was rejected with
`400 revision_mismatch` and the Doc was unchanged (`textHash` identical, text not present).
In the service this surfaces as `DOC_CHANGED`.

## 2. Targeting sections after heading changes and manual edits

Design: one tab per section; `tabId` identifies the section; `headingId` (optional) narrows to one
heading's span inside a tab (from that heading to the next heading of the same or higher level).
Resolution order:

1. `tabId` (and `headingId` if given) found: use it.
2. `tabId` found but `headingId` gone (the heading was deleted and retyped, which gives it a new ID):
   if the tab has exactly one heading, use it and return `section.relocated: true` with the new
   `headingId`. A tab with no heading or several headings gives `SECTION_NOT_FOUND`.
3. `tabId` missing: match a tab by `target.title`; return `section.relocated: true` with the new
   locator so the caller updates its stored map.
4. Otherwise: `SECTION_NOT_FOUND`.

When `relocated` is true, update the stored map from `section`. The approval card says how the section
was found ("found by tab title" or "heading was retyped; same tab").

**What survives which edit** (sample Doc, IDs checked with the `ids` command on 2026-11-27):

| Edit | `tabId` | `headingId` | Does the edit still land? |
|---|---|---|---|
| Rename the tab through the API | survives | n/a | yes |
| Change the heading text through the API | n/a | survives | yes |
| Edit the heading text in the Google Docs UI (Findings) | survives | survives | yes |
| Rename the tab and its heading in the UI (Framework → Profit Framework) | survives | survives | yes; the card shows the new name |
| Delete the heading and retype it in the UI (Relevant Past Data) | survives | **new ID** (`h.ev8sspp6ap4h` → `h.kdxcd0myxktw`) | yes, through rule 2 |

Recommendation: store `tabId` per section. `headingId` is useful only when a tab holds several
headings, and it is the one ID that a manual edit can replace.

A manual edit cannot move text across tabs, which is why tabs, not headings, are the primary key.

## 3. Auth and sharing

- The bot is a Google service account (`GOOGLE_DOCS_CLIENT_EMAIL`, `GOOGLE_DOCS_PRIVATE_KEY` in
  `backend/.env`, never in Git or logs). Share the Doc with `<bot service account>`.
- Editing requires **Editor**. Google returns a `revisionId` only to Editors, and the stale-write
  guard needs it.

| Bot's Google access | Read | Comment | Edit |
|---|---|---|---|
| Viewer | yes | no | no |
| Commenter | yes | yes (no stale-write guard) | no (`DOC_NO_EDIT_ACCESS`) |
| Editor | yes | yes | yes |

- CMS side, after the feature flag: anyone with access to the deliverable may read; admin, an LC who
  is a member of the project, and the project's PM may edit (the same roles as commenting).
  A pilot allowlist is not permission to see another project's Doc.
- `AGENTIC_CMS_ENABLED=false` is the default. The backend checks the flag before reading and again
  immediately before every Google write. With the flag off nothing is read for AI, edited or posted.
- In OTCR Bot the model cannot write on its own: `edit_google_doc` shows an approval card (file,
  section, before and after text) and writes only when the user presses **Make this edit**. The approval is bound
  to the submission and the Doc's `revisionId`; if someone edits the Doc after the card appears, the
  run fails with "Submission changed" and the user reviews again. Neither edit tool is on MCP, which
  has no approval step that the server can enforce (decided for #204).
- `setup_google_doc_sections` is not offered as a tool. Call `GoogleDocEditService.setupSections`
  from your backend feature, after its own permission check and user confirmation.

**Creating Docs automatically is not supported.** Tried on 2026-11-27: the Docs API create call
returns `403 permission denied`; the Drive API create call (own Drive, a shared folder, `drive.file`
and `drive` scopes) returns `403 storageQuotaExceeded`. Service accounts have no Drive storage.
Current process: the consultant copies the template Doc, shares it with `<bot service account>` as
Editor, and submits its link to the deliverable; then `setupSections` (server code) builds the three
sections. Later options, both needing sign-off: a Shared Drive or domain-wide delegation (Google
Workspace only; whether OTCR has Workspace is open), or a dedicated OTCR Google account through OAuth
(needs Isaiah's decision on where client files live; the token expires in 7 days unless the OAuth app
is in production).

## 4. Findings that may change your approach

1. **Flag off means no AI reads.** With the flag off the CMS may not read client files for AI. If the
   Doc is the only copy of the research, your tab must not depend on the AI read path (link out, or a
   non-AI preview). Please decide.
2. **A manual edit between the bot's read and write makes the write fail by design** (`DOC_CHANGED`).
   The CMS must read again and re-propose. Any CMS copy of Doc text is stale after a manual edit; the
   Doc is the source.
3. **The planned confidential filter** would withhold tagged sections from bot reads, so a section
   marked confidential will not be visible to the bot.

## Demo: white paper

Run from `backend/` with `AGENTIC_CMS_ENABLED=true` and a Lumen key in `backend/.env`:

1. Consultant copies the template, shares it with `<bot service account>` as Editor, submits the link
   to the deliverable (outside the CMS).
2. `GoogleDocEditService.setupSections` (called from server code) creates Relevant Past Data,
   Framework and Findings; save the map.
3. Ask OTCR Bot to add a sourced finding to Findings. It reads, proposes an `append`, the user presses
   Post. Check the Doc: a normal-text paragraph at the end of the Findings tab with its source.
4. A consultant edits that paragraph in Google Docs (outside the CMS). The bot's old `revisionId` is
   now stale.
5. The bot reads again and proposes a `replace` of one quoted phrase; the user presses **Make this edit**. A write
   based on the old revision is refused with `DOC_CHANGED`.
6. Re-read the Doc: both edits appear, other tabs are untouched.

Raw-request version of steps 3 and 5 plus the stale-write check:
`npx ts-node -T .spike-out/whitepaper-demo.ts` (Findings tab of the sample Doc only).

## Limits

- Plain body paragraphs only: no tables, lists, images or style changes. `append` is always
  `NORMAL_TEXT`.
- `replace` needs an exact quote that occurs once in the section and no newlines; a quote spanning
  paragraphs is not found.
- The bot cannot create Docs (section 3).
- Editor sharing is required; Commenter and Viewer give no `revisionId`.
- Manual-edit ID survival is not yet verified (section 2).
- The editor lives in Google Docs: manual edits are made there, opened from the CMS link.
- Approvals are in memory per backend process; a restart means asking the bot to prepare the edit again.
