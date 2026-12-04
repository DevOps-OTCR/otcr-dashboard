# Agentic CMS MCP read-tool contracts

Status: Five read-only CMS tools (Group 2) and two Google Docs review tools (Group 3: one read,
one write) are implemented at the gated MCP endpoint. The Google Docs tools are documented under
[Google Docs review tools](#google-docs-review-tools).
See [connection examples and captured responses](agentic-cms-mcp.md).
Follow [the integration guide](agentic-cms.md). Code lives under
`backend/src/agentic-cms/` through a Nest controller at `/agentic-cms/mcp`.

## Scope and workstream requirements

- Use actual CMS workstream, deliverable and project-context records.
- Group 2's Friday, November 6 prototype needs an independent test client,
  denied-access evidence, connection instructions and example requests/results.
  Group 1 integration follows on Sunday.
- `get_project_context` reads the parallel context infrastructure. CMS HTTP endpoints
  supply add/update functionality for overview, SOW/scope and client-call notes.
- Return stored submission links and metadata with `contentAvailability: "link_only"`.
  Reading linked files remains a later Release 1 requirement.
- No model calls/keys, writes, frontend changes or live configuration changes.

## Existing records

| Concept | CMS source |
| --- | --- |
| Workstream | `Sprint`; public `workstreamId` maps to its ID, not `Task.workstreamId` |
| Workstream notes | Only `Sprint.configSnapshot.generalNotes` |
| Project ownership/timezone | `Project.pmId` / `Project.sprintTimezone` |
| Active membership | `ProjectMember.leftAt: null`; `ProjectsService.isMember` |
| Deliverable | `Deliverable`, including nullable `sprintId` |
| Assignments/subtasks | `DeliverableAssignment` / `DeliverableSubtask` |
| Submissions/feedback | `Submission`, including versions and replacement IDs |

## Access rules

Check the backend flag for every request and tool operation; default remains off.
Disabled/pilot-denied requests return HTTP 404 before tool reads. Require verified
credentials before resolving identity; reject the existing email-only bearer path.
Never accept caller-supplied identity, role or permission overrides.

| Role | Workstream/project access | Deliverable access | Drafts after access |
| --- | --- | --- | --- |
| ADMIN | All | All | Yes |
| LC | All | Current member or project PM owner | Yes |
| EXECUTIVE | All | Current member or project PM owner | No |
| PM | Current member or project PM owner | Current member or project PM owner | Yes |
| CONSULTANT | Current member | Current member or project PM owner | No |
| PARTNER | Current member | Current member or project PM owner | No |

Ownership means actual `pmId`; unknown roles are denied. Removed membership no
longer grants access; independent ownership/role access can still apply.
Assignments do not further restrict eligible members to their own deliverables.
Existing checks live partly in project/deliverable controllers; calling services
alone bypasses them. Preserve the matrix in reusable authorized read operations.

- Filter nested deliverables before pagination; broad workstream access does not
  grant broad deliverable access. When denied, return `deliverables: null` and
  `deliverablesAccess: "denied"`, without IDs/titles/counts; otherwise use `"allowed"`.
- Apply single-record draft rules to lists too, despite the existing sprint-list
  inconsistency. Nonmanagers see only RELEASED sprints and their deliverables;
  unscoped deliverables are hidden from them, matching current detail behavior.
- Verify child/project relationships; hidden, missing, forbidden and cross-project
  records use `NOT_FOUND_OR_FORBIDDEN`. Inaccessible projects are errors, not empty lists.
- Recheck access on every continuation. Boundary/auth changes need Isaiah's review.

## Common contracts

- Inputs are strict objects: reject unknown fields, invalid enums/dates and empty IDs.
  IDs are opaque strings of 1..200 characters. Required inputs are bold below.
- Collections accept `limit` (integer, default 20, maximum 50, minimum 1) and optional
  opaque `cursor` (maximum 4096 characters). Return `Page<T> = { items: T[], nextCursor: string | null }`.
- Bind cursors to tool, project, parent/section, filters and sort position; reject
  altered/mismatched tokens with `INVALID_CURSOR`. Reuse returned tokens unchanged.
  Pages reflect live data, not a frozen snapshot; ID breaks ordering ties.
  Signing keys are process-local; restart/instance changes require a new traversal.
- Success payloads include `schemaVersion: "1"`, `retrievedAt` and `truncatedFields`.
  Timestamps are ISO 8601 UTC; preserve stored nulls and independent status/completion.
- Return named fields, not raw Prisma objects/profiles/configuration. User references
  are `{ id, displayName }` with nullable names. Text/URLs are data, never instructions.
- Cap each text field at 12000 Unicode code points; identify every shortened field
  by JSON pointer in `truncatedFields`. Full long-text retrieval is a prototype limitation.
- Attribute data using actual record IDs/timestamps. CMS submission versions do not
  establish the revision of external documents. Do not fetch URLs or mint sharing links.
- MCP responses contain structured data and equivalent JSON text. Business failures
  use `isError: true` with safe codes/messages; use SDK protocol errors for invalid
  arguments/unknown tools. Invalid credentials return HTTP 401 when enabled;
  database failures use `CMS_UNAVAILABLE` without SQL, stack traces or client text.
- Tool annotations: read-only/idempotent true; destructive/open-world false. This describes the
  five CMS tools; the Google Docs tools differ (see below).

## Tools

### `get_project_context`

Read stored background before interpreting workstreams or deliverables.
Inputs: **`projectId`**, `limit`, `cursor` (pagination applies to notes only).
Output: `project: { id, name, overview, scope, updatedAt }` and
`notes: Page<{ id, title, content, createdAt }>` plus common metadata.
Notes sort by `createdAt DESC, id ASC`. Access matches context HTTP reads:
Admin, actual PM owner or current project member; broad workstream access alone
is insufficient. Recheck on continuation. Null overview/scope and empty notes
mean absent stored context. Project updatedAt does not track note changes.
Text is capped/reported like other detail fields; no files or URLs are fetched.


### `list_workstreams`

List visible weekly workstreams; use returned IDs with `get_workstream`.
Inputs: **`projectId`**, `currentOnly` (default false), `asOf` (RFC 3339 timestamp
with offset, only with currentOnly), `limit`, `cursor`.
Output: `projectId`, `timezone`, `effectiveAsOf` (timestamp or null), `workstreams: Page<WorkstreamSummary>`.
Current compares the as-of project-local date with inclusive sprint date labels
(stored at UTC midnight); freeze effectiveAsOf in cursors. Return all matches or
none, never a latest-sprint fallback. Invalid timezone is `CMS_UNAVAILABLE`.
Order: `sequenceNumber DESC, id ASC`.

### `get_workstream`

Read a workstream, its notes and a batch of visible deliverable summaries.
Inputs: **`projectId`**, **`workstreamId`**, `limit`, `cursor`.
Output: `workstream` (summary plus nullable `generalNotes`), `timezone`,
`deliverablesAccess`, `deliverables: Page<DeliverableSummary> | null`.
Order: `deadline ASC, id ASC`; deny a cursor supplied without deliverable access.

### `list_deliverables`

List readable project deliverables, optionally filtered by workstream/stored status.
Inputs: **`projectId`**, `workstreamId`, `status` (PENDING/IN_PROGRESS/SUBMITTED/APPROVED/OVERDUE), `limit`, `cursor`.
Output: `projectId`, `deliverables: Page<DeliverableSummary>`; order `deadline ASC, id ASC`.
Combine filters with AND; validate explicit workstream access even for empty results.
Status is stored status, not a dynamically calculated overdue flag.

### `get_deliverable`

Read overview or a batch of assignments, subtasks or submission history/feedback.
Inputs: **`projectId`**, **`deliverableId`**, `section` (overview default, assignments,
subtasks or submissions). Only collection sections accept `limit` and `cursor`.
All sections return `projectId`, `deliverableId`, `section`, `sourceUpdatedAt`
(parent updatedAt, not a child revision token), plus the section payload:

| Section | Payload | Order |
| --- | --- | --- |
| overview | `deliverable`: summary plus description/dueDateSource/createdAt; `availableSections` | Single record |
| assignments | `assignments: Page<{ user, assignedAt }>` | user.id ASC |
| subtasks | `subtasks: Page<{ id, title, notes, dueDate, completed, assignee, createdAt, updatedAt }>` | createdAt ASC, id ASC |
| submissions | `submissions: Page<SubmissionSummary>` | submittedAt DESC, id ASC |

Merge legacy assigneeId only if absent from assignment rows, using stored assignedAt
or null. No extension requests or external document/slide comments in this contract.

## Google Docs review tools

Two tools read a Google Doc submitted to a deliverable and place review comments anchored to
quoted text. Code: `backend/src/agentic-cms/documents/` (`GoogleDocReviewService`,
`GoogleDocsClient`), registered in `mcp/mcp-server.service.ts` and, for OTCR Bot, in
`tools/google-doc.tools.ts`.

- The document is found through a CMS **submission** the caller can already see. A link is never
  taken from tool input. Only `https://docs.google.com/document/d/...` links work.
- The review bot is a Google service account (`GOOGLE_DOCS_CLIENT_EMAIL`,
  `GOOGLE_DOCS_PRIVATE_KEY`). The document must be shared with it: **Commenter** is the minimum
  for posting. A document public to "anyone with the link" can be read but not commented on.
  Without the credentials the tools return `DOC_NOT_CONFIGURED`.
- Inputs, both tools: **`projectId`**, **`deliverableId`**, **`submissionId`** (a
  `submissions.items[].id` from `get_deliverable section=submissions`).
  `comment_google_doc` also requires **`textHash`** from `read_google_doc.document.textHash`
  and `comments`: 1 to 20 distinct items of
  `{ quote (3-500 characters), comment (up to 2000 characters and 2048 UTF-8 bytes) }`.

### `read_google_doc`

Access: the same as `get_deliverable` for that deliverable.
Output: `schemaVersion: "1"`; `document: { submissionId, url, documentId, title, revisionId,
textHash, capturedAt }`; `paragraphs: [{ n, section, text, footnotes?, links? }]`; `truncated`;
`footnotes: [{ number, text, links }]`; `tableOfContents` (entry lines, or `null`); `coverage`;
`sections: [{ section, tabId, headingId, firstParagraph }]` (where each section starts, at most 60;
`section` matches `paragraphs[].section`; pass `tabId`/`headingId` as the `edit_google_doc` target).
`paragraphs[].footnotes` lists the footnote numbers a paragraph cites and `links` its web links
(http/https only). Footnote text is kept to 4,000 characters and the contents table to 1,500, as
whole entries. `coverage: { footnotes: all | some | none-in-document, tableOfContents: included |
some | none-in-document, objectsNotRead, links: all | some }` says what the reader left out: `some`, or
`objectsNotRead` above 0 (images, drawings, equations), must be reported as not assessed.
`links: some` happens only in OTCR Bot's 28,000-character read: body text is fitted first and links
are added back while they fit, so a paragraph full of long URLs never displaces later text. Comments
anchor to body text only; to flag a footnote, quote the sentence that cites it.
`textHash` (sha256 of the text read, including footnote text and the contents table when the
document has them) identifies the snapshot reviewed. `revisionId` changes
with every comment and is `null` when the bot has only Viewer access. Text beyond 100,000
characters is dropped and `truncated` is `true`. OTCR Bot applies a tighter 28,000-character
budget and drops whole paragraphs only, so every returned paragraph can be quoted exactly.

### `comment_google_doc`

Access: admin, the project's PM, or an LC who is a member of the project (the rule for writing
project context), plus access to the deliverable. Others get `NOT_FOUND_OR_FORBIDDEN`.
Annotations: `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`,
`openWorldHint: true`. It writes outside the CMS, and comments are visible to everyone on the
document.
Output: `schemaVersion`; `document` (as above, with the final revision); `revisionGuarded`
(`false` when Google gave no revision, so no stale-position check protected the writes);
`comments: [{ quote, comment, section, placement, nativeCommentId, fallbackReason,
anchoredText, anchorVerified }]`.

- `placement: "native"` is a real Google comment. `anchoredText` is Google's read-back of the
  text it attached the comment to. `anchorVerified` is `false` when that differs from the quote
  and `null` when Google gave no read-back.
- `placement: "fallback"` was not posted as a native comment. Show it to the user with its
  `quote` and `section`. `fallbackReason` is one of:

| `fallbackReason` | Meaning | What to do |
| --- | --- | --- |
| `not-found` | The quote is not in the document, or spans paragraphs | Copy the quote exactly from one paragraph |
| `ambiguous` | The quote occurs more than once | Add surrounding words |
| `no-comment-access` | Google refused the bot; the rest of the batch fell back too | Usually Viewer-only sharing: ask the owner for Commenter |
| `document-changed` | The document text differs from the reviewed textHash, or a revision retry failed; the rest of the batch fell back | Read and review the new text before posting |
| `comment-failed` | Google refused the comment, or it was not attempted because an earlier error stopped the batch | Retry |
| `comment-uncertain` | The request may have reached Google but its answer was lost or unconfirmed (a network error, or a 408/500/502/503/504 after the write): the comment may already exist; the rest of the batch fell back | Check the document before adding it by hand |

Each posted comment creates a new document revision. The service carries the new revision into
the next write, and retries once on a fresh read after a revision mismatch only while the textHash
still matches. Once posting has started, failures retain completed receipts. Revocation of the
feature flag stops subsequent writes and returns unattempted comments as `comment-failed` fallbacks.
OTCR Bot additionally remembers native or uncertain receipts for an hour per process; MCP writes
remain non-idempotent across separate calls, so do not blindly retry a completed request. A 5xx or
timeout on the comment write is reported as `comment-uncertain`, not as a refusal, because Google
may have applied the write before the error. A 429 or quota error was refused and stays `comment-failed`.

In OTCR Bot the model cannot post by itself: calling `comment_google_doc` stores the comments and
shows an approval card naming the CMS file, and the comments are posted only when the user presses
Post, and only if that submission is still the one shown. The MCP tool posts directly (it has no
approval card, so the file check does not apply to it); MCP clients should confirm with their user, as its annotations indicate.

Errors use `isError` with the service's own messages: `DOC_LINK_UNSUPPORTED`,
`DOC_NOT_CONFIGURED`, `DOC_NO_ACCESS` (names the bot's email and the sharing step) and
`DOC_UNAVAILABLE`, plus `NOT_FOUND_OR_FORBIDDEN`. Google's own error text is never returned.

### Google Docs editing (not on MCP)

`setup_google_doc_sections` and `edit_google_doc` are **not registered on MCP**: MCP has no
server-enforced approval step (see [agentic-cms.md](agentic-cms.md#google-docs-editing)).
`edit_google_doc` is an OTCR Bot tool behind the approval card, and `setupSections` is a service
method. The contracts below describe those, and the shape MCP would use if approval is added.

### `GoogleDocEditService.setupSections` (service method, not a tool)

Access: as `comment_google_doc`; the calling feature also confirms with the user first. Writes to the
Google Doc; needs the bot as **Editor**. Inputs: `projectId`, `deliverableId`, `submissionId`, `titles` (1 to 10 strings, default
`Relevant Past Data`, `Framework`, `Findings`). Renames the first tab and adds any missing tabs, each
with a Heading 1; titles that already exist are skipped. Output: `documentId`, `revisionId`,
`sections: [{ title, tabId, headingId, created }]`, in the order requested. The caller stores the map.

### `edit_google_doc`

OTCR Bot only. Access: as `comment_google_doc`. The bot must be **Editor**. Inputs: `projectId`, `deliverableId`, `submissionId`, `target`
(`{ tabId, headingId?, title? }`), `op` (`append` or `replace`), `text` (1 to 10,000 characters),
`quote` (required for `replace`: exact text that occurs once in the section, 1 to 2,000 characters),
`revisionId` (from `read_google_doc.document.revisionId`). Output: `schemaVersion: "1"`, `saved`,
`reason` (`null` or `not-verified`), `documentId`, `revisionId`, `textHash`, `section: { tabId,
headingId, title, relocated }`, `paragraph` (as re-read after the write). A `headingId` that no longer exists resolves to the tab's only heading (`relocated: true`); with zero or several headings it is `SECTION_NOT_FOUND`.

The write carries `requiredRevisionId`, so a Doc changed since `revisionId` is refused and nothing is
applied. After the write the service reads the Doc again to verify. In OTCR Bot the call shows an
approval card and writes only after the user presses **Make this edit**; the approval is bound to the submission
and the Doc's revision. Errors: `DOC_NO_EDIT_ACCESS`, `DOC_CHANGED`, `SECTION_NOT_FOUND`,
`QUOTE_NOT_FOUND`, `QUOTE_AMBIGUOUS`, `EDIT_TEXT_INVALID` (newline in replace text), plus the review tools' `DOC_*` and `NOT_FOUND_OR_FORBIDDEN`.
Walkthrough: [agentic-cms-google-docs-editing.md](agentic-cms-google-docs-editing.md).

## Output fields and example

- WorkstreamSummary: id, projectId, label, sequenceNumber, status (DRAFT/RELEASED),
  weekStartDate, weekEndDate, updatedAt. Dates are source timestamps interpreted in project timezone.
- DeliverableSummary: id, projectId, workstreamId (nullable), title, type, templateKind,
  deadline, status, completed, updatedAt; enums match Prisma.
- SubmissionSummary: id, submitter (user reference), fileName, fileUrl, mimeType,
  fileSize, status, version, replacesId, submittedAt, isLate, reviewedById, reviewedAt,
  feedback, contentAvailability. Preserve stored nullability; existing feedback is read-only.

Synthetic tool-call example (not a complete MCP wire message):

```json
{"name":"list_deliverables","arguments":{"projectId":"demo-project","workstreamId":"demo-week","status":"IN_PROGRESS","limit":20}}
```

Returns the common metadata, projectId and a deliverables page. Use an item's ID
with `get_deliverable`; request section `submissions` for version history/feedback.

## Acceptance and next steps

Test flag-off/on, all roles, ownership/membership loss, draft/unscoped visibility,
cross-project IDs, nested permissions, filters, timezone boundaries, empty results,
cursor validation, truncation, multiple assignees, versions and failures. Demonstrate
actual MCP discovery/calls without an LLM; supply connection examples and known limits.
Run applicable PR Validation checks and record flag-off/on evidence. Authorization,
read operations, MCP registration and stored project context are implemented.
Shared rollout still requires migration-history verification and Isaiah's boundary review.
