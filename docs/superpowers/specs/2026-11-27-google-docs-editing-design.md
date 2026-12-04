# Google Docs editing from the CMS (Group 4) — design

Branch: `feat/docs-editing-prototype` (off `feat/deliverable-review`, PR #198). Owner: Satya. PowerPoint
editing is Akshay's and out of scope here.

## Why

Group 4 has to show saved consultant and bot edits in Google Docs, explain platform limits, and give
Stefan a Google Docs example he can build on. Stefan is building research as one Google Doc per
deliverable with three sections (Relevant Past Data, Framework, Findings). He wants the Doc to be the
saved source of content, with the CMS reading and writing it. He asked for:

1. a sample Doc and the interface for reading, editing and verifying saved changes;
2. how to target sections reliably after heading changes or manual edits;
3. the auth and sharing setup, and whether automatic Doc creation is supported;
4. any finding that should change his approach.

The same mechanism is used for the white-paper demo: bot adds a sourced finding to a named section, a
consultant edits it in Google Docs, the bot revises the passage, and the result is checked in Google Docs.

## Goals

- A backend edit interface: identify the Doc (from a CMS submission) and the section, apply an edit,
  verify it was saved.
- Section targeting that survives renamed headings, renamed tabs and manual edits.
- A setup step that turns a blank, shared Doc into the three-section layout.
- An `edit_google_doc` tool for OTCR Bot and MCP, behind the existing approval card.
- A walkthrough for Stefan answering his four questions, a sample Doc, and the permissions table.

## Non-goals

- Automatic Doc creation (see Findings). A consultant copies the template and shares it.
- An editor inside the CMS. Manual edits happen in Google Docs, opened from the CMS link; the demo says
  this step is outside the CMS.
- Formatting beyond plain body paragraphs (no tables, lists, images or style changes).
- PowerPoint editing (Akshay), and the hidden/confidential filter (separate design).

## Anti-goals (a failure even if it works)

- The bot writes without the user pressing Post on the approval card.
- A bot edit overwrites or lands beside a consultant's newer manual edit.
- An edit reaches a Doc that did not come from a CMS submission the user can see.
- Inserted text inherits heading style, or an edit spills into another section.

## Constraints

- `AGENTIC_CMS_ENABLED=false` stays the default. Flag checked by the existing guards, and rechecked in
  the service immediately before every Google write.
- Permissions after the flag: deliverable access, then the posting roles (admin, LC project member,
  the project's PM) via `CmsReadAccessService.assertContextWrite`. *My call: editing uses the same roles
  as commenting.*
- The Doc link and project always come from the CMS (`submissionLink`, `ctx.projectId`), never the model.
- The bot's service account must be **Editor**. Commenter and Viewer get no `revisionId`, so the
  stale-write guard cannot work; edits refuse with a sharing message.
- Every write sends `writeControl.requiredRevisionId` from a read taken after the last write.
- Credentials stay in `backend/.env`; no client text in logs.
- Boundary change (new external write tool) needs Isaiah's review.

## Findings from the spike (2026-11-27, `backend/.spike-out/`, git-ignored)

| Question | Result |
|---|---|
| Bot creates a Doc (Docs API) | 403 permission denied |
| Bot creates a Doc (Drive API, own Drive, shared folder, `drive.file` and `drive`) | 403 `storageQuotaExceeded`: service accounts have no storage. Needs a Shared Drive or delegation (both Google Workspace only) |
| Bot sets up tabs and headings on a shared Doc | Works (`updateDocumentTabProperties`, `addDocumentTab`, `insertText`, `updateParagraphStyle`) |
| `tabId` after renaming the tab (API) | Survives |
| `headingId` after editing heading text (API) | Survives |
| Edit, then verify | Works: re-read shows the text in the target tab, new `textHash`, revision matches the reply |
| Write with a stale revision | Rejected, 400 `revision_mismatch`, nothing applied |
| IDs after **manual** edits (retype heading, delete and retype it, rename tab in UI) | **Pending**: Satya to edit the spike Doc, then run `ids` |

Sample Doc: "OTCR research edit spike" in Satya's Drive, shared with the test service account as Editor.

## Approaches considered

**Section targeting**
- A. Heading text (what the review tools do). Breaks on rename. Rejected.
- B. `headingId` alone. Survives text edits; lost if the heading paragraph is deleted; a manual edit can
  move a section boundary.
- C. Named ranges we create. Move with edits; lost if all text inside is deleted; extra bookkeeping.
- **D. One tab per section, `headingId` within the tab (chosen by Satya).** `tabId` survives renames
  and a manual edit cannot cross into another section. `headingId` narrows to a sub-section when a tab
  has several headings.

**What we hand Stefan**
- A throwaway script only. Rejected: Stefan's CMS reads and writes the Doc, so he needs a callable interface.
- **Service + tool + walkthrough (chosen, my call from Stefan's message).**

**Doc creation**
- Dedicated OTCR Google account via OAuth (works without Workspace; needs Isaiah's sign-off on where
  client files live; token expires in 7 days unless the OAuth app is in production).
- Per-consultant "Connect Google" (owner is the consultant; too much for this week).
- **Consultant copies the template and shares it with the bot (chosen by Satya for now).**

## Design

### Section map

```ts
type SectionLocator = { tabId: string; headingId?: string };
type ResearchSections = Record<'relevantPastData' | 'framework' | 'findings', SectionLocator>;
```

The caller (Stefan's research feature) stores the map next to the deliverable. Resolution order:
1. `tabId` (+ `headingId` if given) found: use it.
2. `tabId` found, `headingId` gone (heading deleted and retyped in the UI; verified 2026-11-27 that this
   gives a new ID): use the tab's only heading, `relocated: true`. Zero or several headings: refuse.
3. `tabId` missing: match a tab by its expected title; return `relocated: true` with the new locator so
   the caller can update its map.
4. Otherwise: refuse with `SECTION_NOT_FOUND` (never guess).

A section's range is the tab body, or, with `headingId`, from that heading to the next heading of the
same or higher level in the same tab.

### Client

`GoogleDocsClient.batchUpdate(documentId, requests, requiredRevisionId)`: generalises the existing
`insertComment` request path (same error mapping, `uncertain` on 408/5xx). `insertComment` calls it.

### `GoogleDocEditService` (`backend/src/agentic-cms/documents/`)

- `setupSections(user, {projectId, deliverableId, submissionId, titles})`: on a shared Doc, rename tab 1
  and add the missing tabs, each with a Heading 1. Idempotent (skips tabs that exist). Returns the map.
- `read(user, {..., section?})`: existing reader output, optionally limited to one section, plus
  `revisionId`, `textHash` and the map.
- `edit(user, {..., target: SectionLocator, op, text, quote?, revisionId})`, where `op` is:
  - `append`: add a paragraph at the end of the section, styled `NORMAL_TEXT` explicitly;
  - `replace`: replace an exact quote that occurs once inside the section (reuses `findQuote`, scoped).
  Steps: permissions, then `submissionLink`, then re-read and resolve the section, then refuse if
  `revisionId` differs from the current one (`DOC_CHANGED`: re-read and retry), then flag recheck, then
  `batchUpdate` with `requiredRevisionId`.
- **Verify** (part of `edit`'s result): re-read, confirm the new text is inside the target section and
  (for `replace`) the old quote is gone; return `{saved, revisionId, textHash, section, paragraph}`.
  A write Google accepted but verify cannot find returns `saved: false, reason: 'not-verified'`.

### Tool `edit_google_doc` (`backend/src/agentic-cms/tools/`)

- `requiresApproval: true`. `prepareApproval` runs the permission checks and returns the card target
  (deliverable, file, version, section title, before and after text) and a binding of
  `submission + revisionId + textHash`. The approved run re-checks the binding; if the Doc changed
  (a manual edit), nothing is written and the user is asked to review again.
- Registered in `ToolRegistry` and the MCP server (`readOnlyHint: false`).
- Output stays marked as data; the prompt gains one fixed sentence and no document text.

### Errors

| Code | When | Message direction |
|---|---|---|
| `DOC_NO_EDIT_ACCESS` | Bot is Viewer or Commenter | Ask the owner to share with the bot as Editor |
| `DOC_CHANGED` | Revision differs at proposal or write | Read again; a consultant may be editing |
| `SECTION_NOT_FOUND` | Locator and title both missing | Tell the user which section; do not guess |
| `QUOTE_NOT_FOUND` / `QUOTE_AMBIGUOUS` | Replace target | Same as comment fallbacks |

### Permissions table (handoff)

| Bot's Google access | Read | Comment | Edit |
|---|---|---|---|
| Viewer | ✓ | ✗ | ✗ |
| Commenter | ✓ | ✓ (no stale guard) | ✗ |
| Editor | ✓ | ✓ | ✓ |

CMS side: admin, LC project member, project PM may edit; anyone with deliverable access may read.

## Deliverables

1. Code above, with tests in the style of `google-doc-review.service.spec.ts` and `agent.service.spec.ts`
   (approval, binding change after a manual edit, flag off, stale revision, section resolution and
   relocation, append style, replace scoping).
2. `docs/agentic-cms-google-docs-editing.md`: Stefan's walkthrough (read, edit, verify with real
   inputs and outputs; section targeting; setup and sharing; creation limits; findings 1–3 below).
3. The sample Doc, cleaned to the three empty sections.
4. White-paper demo script: setup, bot appends a sourced finding to Findings, manual edit in Google
   Docs, bot replaces the passage, re-read shows both edits.

## Findings for Stefan's approach

1. With the flag off, the CMS may not read client files for AI. If the Doc is the only copy of research,
   his tab must not depend on the AI read path (link out or a non-AI preview); he should decide.
2. A manual edit between the bot's read and write makes the write fail by design; the CMS must re-read
   and re-propose. Any CMS copy of Doc text is stale after a manual edit.
3. The planned confidential filter would withhold tagged sections from bot reads.

## Left to the builder

File and function names, error wording, whether `read` with `section` is a new tool or an option on
`read_google_doc`, and test layout.

## Open

- Manual-edit ID survival (pending Satya's edits in the spike Doc).
- Whether OTCR has Google Workspace (would allow automatic creation through a Shared Drive).
