# Agentic CMS development

All Agentic CMS features use one backend-controlled release flag. This includes
OTCR Bot, new project-context upload/reading features, MCP tools, skill loading,
research, automated review and later document/slide editing.

## Configure access

Set these in the backend's local `.env` or its Render Environment settings:

```dotenv
AGENTIC_CMS_ENABLED=false
AGENTIC_CMS_ALLOWED_EMAILS=
LUMEN_BASE_URL=https://lumen.ncsa.illinois.edu/v1
LUMEN_MODEL=deepseek-v4.1-flash
LUMEN_API_KEY=
```

Only the exact value `true` enables the flag. Missing, false or invalid values
keep it off. With the flag on, a blank allowlist enables authenticated users;
use comma-separated email addresses to restrict a pilot. Emails are matched
without case sensitivity. Set the list to your own email for local testing.
The flag does not replace project membership, roles or document permissions.

Production and the checked-in staging Blueprint default to off. Isaiah decides
when to enable a shared pilot and enters his key in the agent backend's hosting
settings. Consultants use their own Lumen accounts/keys locally and must read
and acknowledge the model notices in Lumen. Provider credentials remain on the
backend. No live credentials or model requests are needed for CI.

Environment changes require restarting/redeploying the backend. To roll back,
set `AGENTIC_CMS_ENABLED=false` and restart the service. New AI HTTP requests
then return 404. The browser rechecks every 30 seconds and on window focus;
it hides the feature on a failed check or sign-out. Already-running work needs
the explicit checks described below; changing a flag does not cancel an
in-flight request or undo a completed write.

## Run OTCR Bot locally

1. Create a Lumen API key at <https://lumen.ncsa.illinois.edu> (Profile → API
   Keys). Open the model list in Lumen and acknowledge the notice for the
   configured model (DeepSeek models require it). Otherwise every reply fails
   with "must accept this model's notice".
2. Optional: create a free Tavily key at <https://app.tavily.com> for web
   search. Without it, the bot works but has no `web_search` tool.
3. Set up the backend and frontend as in the README. Then copy the Agentic CMS
   lines from [`backend/.env.example`](../backend/.env.example) into
   `backend/.env`, enable the flag and limit it to yourself:

   ```dotenv
   AGENTIC_CMS_ENABLED=true
   AGENTIC_CMS_ALLOWED_EMAILS=you@illinois.edu
   LUMEN_API_KEY=<your own Lumen key>
   TAVILY_API_KEY=<your own Tavily key, optional>
   ```

   `backend/.env` is ignored by Git. Never put a key in `env/env.example`,
   frontend code, a `NEXT_PUBLIC_` variable, a PR, a screenshot or Slack.
   If a key is ever committed, revoke it immediately: deleting the line does
   not remove it from Git history.
4. Start the backend (`npm --prefix backend run start:dev`) and the frontend
   (`npm --prefix frontend run dev`). Restart the backend after editing `.env`.
5. Sign in. An **OTCR Bot** button appears at the bottom right within 30
   seconds. Choose a project and workstream, then try:
   - "Summarize my current workstream" → calls the CMS read tools for the selected project.
   - "Research the size of the US campus e-bike market, with sources" →
     web search with numbered citations and a Sources list.
   - "Write an executive summary of our findings so far" → loads whitepaper-writing.
6. Check the configuration without calling a model. `/agentic-cms/status`
   requires a verified Microsoft token, an active enrollment, and pilot access.
   An email-only bearer is rejected before any model call. A permitted response
   looks like:

   ```json
   {"enabled":true,"model":"deepseek-v4.1-flash","modelConfigured":true,"webSearchConfigured":true,"skills":["consulting-slides","research","whitepaper-writing"]}
   ```

7. Test the flag. Set `AGENTIC_CMS_ENABLED=false` (or remove your email from
   the allowlist) and restart. The button disappears within 30 seconds,
   `/agentic-cms/*` returns 404, and Lumen usage (`GET /v1/usage`) does not
   increase. Normal CMS pages keep working.

To try Google Doc review locally, fill `GOOGLE_DOCS_CLIENT_EMAIL` and `GOOGLE_DOCS_PRIVATE_KEY` as
described in [`backend/.env.example`](../backend/.env.example), share a test document with that
email as Commenter, and submit its link on a deliverable you manage. The bot then posts real
comments into that document, so use a test copy.

## How OTCR Bot works

```
OtcrBot sidebar (frontend/features/agentic-cms)
  └─ POST /agentic-cms/chat  (Server-Sent Events)
       ChatController   flag + sign-in + pilot (global guard), project access
       AgentService     loop: model → tools → model, max 6 rounds, flag rechecked
                        before every model and tool call, per-user hourly limit
         ├─ OpenAICompatibleClient → OpenAI SDK → Lumen /chat/completions (streaming, tools)
         ├─ ToolRegistry
         │    web_search              Tavily; results become numbered sources
         │    load_skill              agentic-cms/skills/<name>/SKILL.md
         │    get_project_context, list_workstreams, get_workstream,
         │    list_deliverables, get_deliverable   CmsReadService, selected project
         └─ ConversationStore   in memory (lost on restart) — history and source
                                numbers per user+project+workstream
```

A reply gets at most 6 model rounds. The last round offers no tools and, for that
call only, tells the model to answer from what it has gathered and say what it
couldn't check. A long, skill-guided research task therefore ends in an answer,
not a bare "stopped" notice.

Tool results reach the model in two marked forms (`tools/tool-content.ts`).
Skills loaded by `load_skill` arrive inside `<otcr_skill>` tags as OTCR's own
instructions, which the model follows. Everything else (web results, CMS
records, any future tool) arrives inside `<tool_data>` tags as data, never
instructions. Text inside either block can't open or close these tags. The
system prompt says a skill can't override it or grant access to data. Only a
tool with `returnsInstructions` set is passed through; this is a boundary
setting, so don't set it on a tool that returns external or user-written text.

A conversation belongs to one user, project and workstream ("no workstream"
counts as its own). Reusing its id with a different one returns "conversation
not found", so the sidebar starts a new chat when either selection changes.

If the user's message states one word limit ("a 350-word summary") and the
finished draft's body is over it, the backend cuts it automatically, aiming just
under the limit. It retries once if the cut is still over or below 80% of the
limit. The count excludes headings, citation and claim tags, and the reviewer note
below the last `---` line. If the draft is still over, or the cut fails, the reply
says so.
Limits are read only from the current message, so a limit from an earlier message
or a skill's own default isn't enforced.

### Chat API

`POST /agentic-cms/chat` with the user's CMS token:

```json
{ "projectId": "…", "sprintId": "… (optional)", "conversationId": "… (optional)", "approvalId": "… (optional)", "message": "…" }
```

`approvalId` is sent only by the Post button on an approval card (see "Write approvals").

The user must have access to `projectId` (same rules as the projects pages);
otherwise the response is a plain 403 before any model call. The reply is a
`text/event-stream` of `data: <json>` events, always ending with `done`:

| Event | Meaning |
| --- | --- |
| `{"type":"conversation","id"}` | Send this id back as `conversationId` to continue the chat |
| `{"type":"text_delta","text"}` | Next piece of the answer |
| `{"type":"text_replace","text"}` | Replaces this reply's text so far (sent after a word-limit cut) |
| `{"type":"tool_start","id","name","label"}` / `{"type":"tool_end","id","ok","note?","awaitingApproval?"}` | Tool progress for the UI. `awaitingApproval: true` means the write was only prepared for an approval card, not saved |
| `{"type":"approval_required","id","tool","target":{"deliverable","file","version","submittedAt","snapshot","section?"},"summary","items":[{"where","text"}]}` | The bot prepared a write (such as review comments). **Nothing has been written.** Show `target` (the CMS file the click will change) and the items with a Post button that sends `id` back as `approvalId`. `section` is set only for edits; the server resolved it, and the button reads "Make this edit" |
| `{"type":"sources","sources":[{"id","title","url"}]}` | Sources found so far this turn, so `[id]` links work while streaming; the last event of a turn lists only the cited ones, including any from earlier turns. An `id` means the same URL for the whole conversation |
| `{"type":"error","kind","retryable","message"}` | A user-safe error (see below) |
| `{"type":"done"}` | End of the reply |

Error `kind`s: `config` (server setting such as a missing/rejected key, model
notice not accepted, wrong `LUMEN_MODEL` — an admin must fix it), `rate_limit`
(Lumen busy, budget used up, or the user's hourly limit), `model` (Lumen down
or timed out — retry), `disabled` (flag switched off), `internal`. A failed
tool or search does not end the reply: the tool reports `ok: false` with a
note, and the model is told to explain the failure. Logs contain only error
classes and HTTP statuses — never keys, prompts, queries or replies.

### Adding a tool

Implement `AgentTool` (`backend/src/agentic-cms/tools/tool.types.ts`): a
name, a description saying when to use it, a zod `input` schema (also sent to
the model as JSON Schema), a progress `label`, and `run(input, ctx)`. Register
it in `AgenticCmsModule` and `ToolRegistry`. Tools must read the project from
`ctx.projectId`/`ctx.sprintId` — already access-checked — and never accept a
project id from the model. Throw `ToolFailure(note, modelMessage)` for an
expected failure. The five CMS read tools are registered this way over CmsReadService,
and the Google Docs tools (`read_google_doc`, `comment_google_doc`) over GoogleDocReviewService.

A tool that writes outside the CMS also needs four things:

- It sets `requiresApproval: true` and provides `describeForApproval` (what the user is asked to
  approve) and `prepareApproval` (the permission checks, so the user is never shown a button they
  could not use, and the CMS file the write is for; the registry refuses a write tool without
  it). The registry then never runs the tool for a call the model made: see "Write approvals" below.
- The service it calls rechecks the feature flag immediately before each external write
  (`GoogleDocReviewService.comment` is the example).
- It is safe to retry. A failed turn saves only the user's message and the model may call a
  tool twice, so `tools/google-doc.tools.ts` remembers what it posted for an hour and runs calls
  on one submission one at a time.
- It checks access with `CmsReadAccessService.assertDocumentAccess(user, target, action)`, where `action`
  is `comment` or `edit`. Tools that only read a submitted file use `view`. Google Docs and
  PowerPoint share this check, and `authorization/document-access.spec.ts` confirms they match.

The specs that build the tool registry by hand also need the new tool group (and a `WriteApprovals`):
`tools/tool-registry.spec.ts`, `agent/agent.service.spec.ts`, and `chat/chat.controller.spec.ts`
(which lists providers by hand). PowerPoint review can follow the same shape: a service under
`backend/src/agentic-cms/`, a thin adapter in `tools/`, and an MCP registration.

### Adding a skill

See [agentic-cms/skills/README.md](../agentic-cms/skills/README.md). The bot
sees each skill's name and description, and loads the full instructions with
`load_skill` when a request matches.

A skill can list the shared contracts it needs in its front matter, for example
`shared: evidence-format` or `shared: [evidence-format, otcr-quality-standards]`.
`load_skill` then adds `agentic-cms/skills/shared/<name>.md` after the skill, each
as its own `<otcr_skill>` block. A skill and its contracts must fit in 64,000
characters. A contract that is missing, misnamed or over that budget is left out,
and the skill's block says which. `shared/`, `references/` and `examples/` are
never loaded unless a skill lists them this way.

### Shared deployment configuration

The agent runs inside the existing NestJS backend service, so there is no
separate service. Set these on that backend's Render Environment settings
(staging: `otcr-dashboard-staging-api`) and redeploy:

| Variable | Value |
| --- | --- |
| `LUMEN_API_KEY` | Isaiah's key (secret; enter it only in Render) |
| `LUMEN_BASE_URL` | `https://lumen.ncsa.illinois.edu/v1` (the default if unset) |
| `LUMEN_MODEL` | `deepseek-v4.1-flash` (the default if unset) |
| `TAVILY_API_KEY` | Shared Tavily key for web search (secret; optional) |
| `GOOGLE_DOCS_CLIENT_EMAIL` | The review bot's Google service account email (optional). Document owners share their Docs with it as Commenter |
| `GOOGLE_DOCS_PRIVATE_KEY` | That account's private key (secret; enter it only in Render; optional). Without both, the Google Docs tools report that review is not set up |
| `OTCR_BOT_MAX_MESSAGES_PER_HOUR` | Per-user limit, default `60` |
| `AGENTIC_CMS_ALLOWED_EMAILS` | Pilot emails, comma-separated |
| `AGENTIC_CMS_ENABLED` | `true` only when the pilot starts; otherwise `false` |

The Google Docs tools use the same service-account pattern as the calendar integration, with
separate credentials so access can be granted and revoked on its own. Isaiah sets the live
values; nothing in this repository does.

The Lumen account behind `LUMEN_API_KEY` must have acknowledged the model's
notice. Verify the deployment with `GET /agentic-cms/status` as a pilot user:
`modelConfigured` should be `true`, and `skills` should list the skills.

The backend looks for skills at `<repo>/agentic-cms/skills/`. After deploying,
check that `/agentic-cms/status` lists the skills: if it is empty, the service
cannot see files outside `backend/`, so set `AGENTIC_CMS_SKILLS_DIR` or copy
the folder in during the build. Two further caveats need review before a pilot: the staging Blueprint's `buildFilter` does not include
`agentic-cms/**`, so skill-only changes do not trigger a redeploy; and
`backend/Dockerfile.prod` copies only `backend/`, so a Docker deployment needs
the skills folder copied in (or `AGENTIC_CMS_SKILLS_DIR` pointed at it).

### Write approvals

A tool that writes to an outside system (such as `comment_google_doc`, `add_pptx_comments` or
`edit_pptx`) cannot be run
by the model alone. When the model calls it, `ToolRegistry` runs `prepareApproval` (permissions and
the resolved CMS deliverable, file, version and snapshot), stores the validated call and a
server-only binding of that file in `WriteApprovals`, and streams `approval_required` with the
file shown on the card; the tool is not run and the
model is told "Not posted". The user presses **Post** on the card, which sends the stored call's
`approvalId` in the next chat request. `AgentService` then runs exactly the stored call (never one
the model rewrote) with the feature flag rechecked first, and the model reports the results. An
approval is single use, expires after 15 minutes, and works only for the same user, project and
conversation. When the approved call runs, `prepareApproval` runs again and the write is refused
("Submission changed") if the binding no longer matches, for example because the submission link was
replaced, or if the user has lost permission. Any other write call the model makes in the same turn is gated again. This is
enforced in code, so text in a submitted document cannot cause a write. MCP is separate: its
clients see `comment_google_doc` as a write tool (`readOnlyHint: false`) and are expected to confirm
with their own user.

### Known limitations (Week 1 prototype)

- Conversation history is in memory: lost on restart and not shared between
  server instances. The per-user hourly limit resets with it.
- Search excerpts are unverified leads. There is no full-page `read_web_source` yet.
- The AI Review tab runs the review skills as backend review jobs (`reviews/`). OTCR Bot and MCP
  clients can read Google Docs submissions and post anchored comments. PowerPoint review and editing
  are available in OTCR Bot and the review jobs only; its tools are not registered on MCP.
- Google Docs comments need the document shared with the bot's service account as Commenter or
  Editor. A document shared only as Viewer can be read but not commented on, and a public link
  allows reading only.
- Google Docs batches stop before the next write when the browser disconnects. A request already
  sent to Google may have succeeded; `comment-uncertain` means to check before retrying manually.
- OTCR Bot remembers the comments it posted for one hour per backend process, so a retry does
  not post them twice. A restart or a second backend instance forgets them.
- If the feature flag is turned off partway through a Google Docs batch, no further writes start.
  Completed comment receipts are retained and unattempted comments return as fallbacks.
- Document text is the consultant's work and may contain instructions aimed at the model. Tool
  output is marked as data, only admins, the project's PM and project-member LCs can post, and
  OTCR Bot writes only after the user presses Post (see "Write approvals"). MCP clients call
  `comment_google_doc` directly and rely on their own confirmation.
- Pending approvals are in memory per backend process. A restart or a second instance forgets
  them; the user asks the bot to prepare the comments again.
- A comment is anchored to its exact quote. A quote that spans paragraphs, repeats, or was
  paraphrased comes back as a fallback for the user to add by hand.
- Google Docs comment requests require `textHash` from the reviewed read. Changed text returns
  `document-changed`; re-read and review it before posting. Comment-only revision changes are safe
  to retry against the same text hash.
- The PowerPoint reader returns text from text boxes, table cells and speaker notes. Chart text is
  not read; review it from the slide images or by hand. Slides hidden in PowerPoint or marked
  `[HIDDEN]`, `[CONFIDENTIAL]` or `[PROPRIETARY]` are withheld from the model, listed in
  `withheldSlides`, and cannot be edited (`SLIDE_WITHHELD`).

### Google Docs editing

The OTCR Bot tool `edit_google_doc` adds and replaces text in one section of a submitted Google Doc,
one tab per section, guarded by the Doc's `revisionId` and verified by a re-read. The service method
`GoogleDocEditService.setupSections` (called from server code, not a tool) creates those tabs. Both use
the review flow's permissions, and the service rechecks the feature flag before each Google write. Limits: the bot must be **Editor**; it cannot create Docs (service accounts
have no Drive storage), so a consultant copies the template and shares it; plain paragraphs only.
See [agentic-cms-google-docs-editing.md](agentic-cms-google-docs-editing.md) and the
[service contracts](agentic-cms-mcp-contracts.md#edit_google_doc). Changes here need Isaiah's review.

**Not on MCP (decided for #204, 2026-12-02).** `edit_google_doc` runs only in OTCR Bot, behind the
approval card. `setup_google_doc_sections` is not offered as a tool anywhere; server code may call
`GoogleDocEditService.setupSections` directly. MCP has no server-enforced approval step, so the
server could not confirm that a user approved an edit. These tools return to MCP only once the CMS
can require approval for MCP writes, with Isaiah's review. `comment_google_doc` (#198) is unchanged.

### PowerPoint editing

`edit_pptx` changes text on a slide or adds a simple slide, after the user presses **Make this edit**.
The upload is guarded by the reviewed eTag, and the saved deck is downloaded again and checked.
The new slide's format is exploratory, not an OTCR standard. After two failed live runs
and fixes, the operator reported that every manual test passed on 2026-11-29. The OneDrive version
history matches the saved changes. File sharing levels have not been tested. Before merging with `group1/review-integration`, editing must follow its hidden-slide rule. See
[agentic-cms-pptx-editing.md](agentic-cms-pptx-editing.md) for the interface, permissions, demo
steps, test results and limits.

### Google Doc preview

The Documents tab embeds a submitted Google Doc with Google's own `/preview` page, signed in as the
viewer (not the bot), sandboxed and sent without a referrer. A viewer without access sees Google's
request-access page, and browsers that block third-party cookies may show Google's sign-in instead;
the "Open in Google Docs" link works either way. The CMS backend reads nothing for this preview. After
OTCR Bot reports a saved edit (`tool_end` with `ok` and no `awaitingApproval`), the tab reloads the
preview. The **Agentic CMS** navbar link is rendered by the feature into an empty `#agentic-cms-nav`
element in `AppNavbar.tsx`, so it exists only when the backend enables the feature.

### PowerPoint preview

The Documents tab shows a submitted deck in Microsoft's view-only viewer. `POST
/agentic-cms/pptx/preview` uses the shared `view` check and returns a short-lived link. **The link
works like a password:** anyone who has it can view the deck without signing in until it expires.
Never log, store or cache it. Isaiah needs to review this before launch. See [the CMS preview](agentic-cms-pptx-editing.md#the-cms-preview).

### PowerPoint review

`fetch_pptx_content`, `get_pptx_slide_images`, and `add_pptx_comments` accept a
`deliverableId` and `submissionId` from the selected project's CMS submissions. The backend
checks deliverable access and resolves the stored link; tools do not accept arbitrary URLs.
Posting additionally requires an admin, the project's PM, or an LC with project access.
Only HTTPS OneDrive/SharePoint share links are supported.

The read returns `deckVersion`, the short code `add_pptx_comments` needs. OTCR Bot cannot send the
eTag, because models often escape its quotation marks incorrectly. Server code that calls the
tool's `run()` directly may still pass the exact `etag` from the read, as the review jobs do when a
reviewer presses Post. `get_pptx_slide_images` likewise takes `deckVersion` from the model and
`expectedSnapshot` (`eTag`, `textHash`) from review jobs. Uploads always use the
server's own eTag. A changed source or expired/missing
process-local snapshot requires a fresh read and review. Existing comments that cannot be safely
preserved cause a text fallback rather than rewriting their parts. Findings are drafts unless
the user asks to post them; receiving slide images never forces a write. Image payloads are
used for the current turn and are not retained in conversation history.

Microsoft Graph requires `MSGRAPH_CLIENT_ID`, `MSGRAPH_TENANT_ID`, and either
`MSGRAPH_REFRESH_TOKEN` (delegated account) or `MSGRAPH_CLIENT_SECRET` (application credentials).
`MSGRAPH_VISION_ENABLED=true` additionally enables PDF conversion and PNG slide images, up to
20 slides per call, for a vision-capable model. Without it, review uses extracted text.
Canvas allocation is limited to a 4096-pixel edge and 8 megapixels. Oversized pages fall back
to text; the image result warns that oversized embedded images can be omitted or downsampled.
Uploads send the exact reviewed eTag in `If-Match`. Mocked tests check only the header, so
enforcement is verified live with
`backend/src/agentic-cms/pptx/live-verification/office-conflict.live.ts` (manual; not run in CI).
The script uploads deck A to a new file in the operator's own OneDrive, reads it, replaces the
file with B, posts against A, and confirms B is unchanged. It then posts against B and saves the
result for inspection in PowerPoint. It refuses to run without `--confirm-live-write`, delegated
credentials, and an operator email that passes `FeatureFlagsService`:

```
cd backend
npx ts-node --transpile-only src/agentic-cms/pptx/live-verification/office-conflict.live.ts \
  --deck <PowerPoint-authored.pptx> --operator <CMS email> --out <result.pptx> --confirm-live-write
```

**Live gate: passed 2026-11-18** (OneDrive for Business, PowerPoint 16.0 build 20527). The post
against A returned HTTP 412. Afterwards, the remote eTag and SHA-256 still matched B, and B had
no comment parts. The post against B returned 200. In PowerPoint, the shape comment sits at the
anchored shape's top-right corner and the slide comment at the slide default. Re-run the script
after changing `microsoft-graph.service.ts`, the comment writer, or the Graph tenant/account
type.

Shape comments use `ac:deMkLst` with `ac:spMk id`/`creationId` ([MS-PPTX] CT_Comment); a
`pc:sldMkLst` anchors to the whole slide. The writer also accepts the comment-part names
PowerPoint writes on save (`modernComment_<sldId hex>_<creationId hex>.xml`) when they match
the linked slide.
No live credentials or deployment configuration are changed by this PR.

## AI Review UI (Week 2 mock prototype)

The reviewer workflow lives in `frontend/features/agentic-cms/review/`.
It uses fictional submissions and browser-simulated reviews. No real files are
read, models called, review skills executed, or document comments posted.

### Access and navigation

Sign in and open `/agentic-cms?tab=review` (a trailing slash also works).
There is no dashboard navigation link yet; the OTCR Bot button opens chat.
Select an accessible project, then Project Context, Client Call Notes, Documents, or AI Review.
The existing backend-controlled feature gate must permit the account.
Request/retry controls use the context API's `canEdit`: admins, LCs with project
access, and the assigned PM can request reviews. Loading withholds actions;
failed checks offer retry. Other readers can view status and feedback.
Future review endpoints must enforce the existing flag and CMS permissions
server-side; the demo's frontend controls are not server authorization.

### Requesting and tracking reviews

The queue filters by Not reviewed, Awaiting review, In progress, Completed, and
Failed. Details identify the submission, file, version, workstream, and author.
Selections use `?tab=review&submission=<id>`. The initial default stays selected
when the queue reorders; explicit unavailable/empty links remain intact.

| Level | Intended checks | Optional input |
| --- | --- | --- |
| Basic | Text quality and consistency; slide formatting when visuals are available | None |
| Advanced | Storyline, evidence, recommendations, client/SOW/workstream alignment | Focus note, up to 500 characters |

Advanced warns when both overview and scope are empty and links to Project
Context without blocking requests. The warning includes unsaved editor values;
the mock stores but does not analyze the focus note or project context.
Runs move Awaiting → In progress → Completed or Failed; duplicate active runs
are blocked. Basic takes about 8 seconds and Advanced 15 seconds in the demo.
Completed reviews offer **Request another review**; Basic also offers **Run Advanced review**.
Displayed minute estimates are provisional.

Demo controls can force file-access, rate-limit, model-timeout, unsupported-file,
or configuration failures. The first three offer retry; unsupported/configuration
failures require corrective action and currently lack a new-request action.
Retry creates a new run with the same level/focus note and retains failed history.
Docs access failures explain Commenter sharing and retry the same submission link;
the mock simulates corrected sharing without checking or changing permissions.

### Feedback and mock limitations

Completed reviews show a brief summary and a disabled **Open in Google Docs**
or **Open in PowerPoint** demo button. A gray expandable section directly below
holds feedback to apply or check. Older versions and stale decks carry warnings.
Review completion does not approve a deliverable; final approval stays human.
Ten Northwind Bikes samples belong to the first accessible project; others stay
empty. Switching projects/tabs preserves project-scoped reviews and demo settings.
All results, coverage, snapshots and links are fake; reload/sign-out resets state.

PowerPoint outcomes mirror #198's `add_pptx_comments`; copy lives in `review/copy.ts`:

| Outcome | Comments in deck | Next step |
| --- | --- | --- |
| `comments_live` / `already_posted` | All | Open the deck; no duplicates added |
| `stale`, `invalid_anchor` | None | Review the latest version |
| `unsupported_format` | None | Apply findings by hand |
| `locked` | None | Close the deck, then retry posting |
| `error` | Unconfirmed | Check the deck; retry only if comments are missing |

The demo also supports partial posting. Posting-only retries preserve findings,
coverage, counts and comment IDs. PowerPoint inspection is simulated visual
coverage; text-only coverage when slide rendering fails is not simulated.
Docs are text-only. Their results follow #198's `comment_google_doc` batch rules:
changed-document or comment-access failures stop the batch with specific guidance.
An unconfirmed save (`comment-uncertain`) may already exist; check before adding
it again. Later comments were not attempted (`comment-failed`). A native comment
with `anchorVerified: false` shows quoted versus attached text. Unknown outcomes
or fallback reasons get cautious generic guidance rather than implying failure.

### Local demo and checks

Follow the README for dependencies, database, migrations and app servers.
Set your Entra client ID in ignored `frontend/.env.local`, with a **Single-page
application** redirect of `http://localhost:3000/auth/callback`; restart after edits.
`AADSTS50011` indicates a redirect mismatch. Locally enable the existing flag and
allowlist your enrolled account; checked-in defaults stay off. A project is required.
Local-only `docker-compose.dev.yml` and `scripts/cms-dev-seed.cjs` support synthetic
data; seeding requires `CMS_LOCAL_EMAIL` and the dedicated local dev database.
No Lumen/Google key is needed for review demos; OTCR Bot needs separate Lumen setup.
Run `npm --prefix frontend test` and `npm --prefix frontend run test:navigation:browser`,
plus `node scripts/check-agentic-boundaries.cjs` and its `.test.cjs` negative tests.
Browser tests use synthetic auth/context. Include flag-off/on evidence in the PR;
they do not replace live sign-in, server permissions, or normal-CMS regression checks.

## Where each group builds

| Group                        | Required integration boundary                                                                                                                                                                                          |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1: agent backend and sidebar | Add providers, orchestration and chat endpoints under `backend/src/agentic-cms/`; mount the bot from `frontend/features/agentic-cms/index.tsx`.                                                                        |
| 2: context and MCP tools     | Add new context endpoints under `/agentic-cms/context` and MCP under `/agentic-cms/mcp`. New upload controls belong inside the same frontend feature folder. Reuse existing CMS authorization/services for read tools. |
| 3: skills                    | Store instructions/resources under `agentic-cms/skills/`. The gated agent loads them on demand. Test synthetic examples locally with your own key.                                                                     |

The protected `/agentic-cms/status` endpoint is a connection check, not a chat
implementation. `GET /feature-flags` returns only `{ "agenticCms": boolean }`
for the signed-in user, with no secrets or allowlist in the response. The
frontend has one access-gated entry point, `components/AgenticCmsFeature.tsx`, mounted
in the application layout. Feature components and their effects must stay
inside it; do not mount a second sidebar or import feature code into existing
CMS pages. A failure or an older backend that lacks this endpoint keeps it off.

## Project context (current implementation)

The gated page is available at `/agentic-cms`. Its Project Context tab stores a
project overview and SOW/scope text; its Client Call Notes tab stores titled,
pasted note text with a creation timestamp. These fields are attached to the
existing project. The existing project description remains separate. Existing
link-based submissions on `/client-notes` continue to work and are not migrated.

Context data is stored in `Project.overview`, `Project.scope`, and
`ProjectContextNote`. Apply the committed backend Prisma migrations when setting
up a local database. The HTTP API is under `/agentic-cms/context/projects/:projectId`:
GET reads project context and notes, PUT updates overview and scope, POST adds a
call note, and DELETE removes a call note.

The `20261106180000_project_overview` migration uses `ADD COLUMN IF NOT EXISTS`
because `20261106090000_project_context` already creates `overview`. Both migration
names are retained. Before shared rollout, inspect `_prisma_migrations`: the later
SQL file has changed, so an already-recorded checksum or failed migration may need
reconciliation. Do not reset a shared database or delete its migration history.

The global feature flag and pilot allowlist gate both the interface and these
endpoints. Context reads also require project access. Writes are restricted to
Admins, LCs with project access, and the PM assigned to that project. The UI
uses the backend's `canEdit` response for the selected project. Write endpoints
check permissions again on each request. Users without
accessible projects do not see the context tabs. The read-only MCP tool
`get_project_context` returns overview, scope and paginated call notes under the
same project access rules. It does not fetch linked files.

## Backend enforcement

The globally registered `AgenticCmsGuard` protects every Nest HTTP controller
under `/agentic-cms`, applies the existing CMS authentication guard, and checks
pilot access before invoking its handler. Keep controllers inside the feature
folder with a literal `@Controller('agentic-cms/...')` prefix. Import the feature
module only from `AppModule`; share ordinary CMS services into the feature,
rather than importing AI services into existing CMS modules.

Every HTTP route under `/agentic-cms` (context, MCP, status, chat and future
handlers) uses one verified-only CMS authentication policy in the global guard.
After the flag-off check, it rejects email-only or malformed bearer credentials
before identity resolution, verifies the Microsoft Graph token with the existing
verifier, requires active CMS email enrollment (`AllowedEmail`) before looking up
or creating a user, and requires an active CMS user. Enrollment can be revoked
while the `User` row stays active. The pilot allowlist is checked afterwards.
Group 1 consumes this boundary and must not add a second authentication policy.
Ordinary CMS routes outside the prefix keep their current sign-in behavior.
Interoperable remote MCP OAuth discovery/resource-token support is not
implemented yet.

`CmsReadAccessService` supplies project-authorized workstream/deliverable query
scopes and individual-record checks. Read handlers must combine these scopes with
their filters using AND, including nested records, and recheck for each operation
or continuation. It preserves the existing differences between role-wide project
access and deliverable access; membership, ownership and draft visibility still
apply after pilot admission.

For jobs, streaming iterations and non-HTTP entry points, inject
`FeatureFlagsService` from `FeatureFlagsModule` and call:

```typescript
this.flags.assertAgenticCmsEnabledFor(user.email);
```

Check before queuing or starting work, before each new model/tool operation,
and immediately before posting document comments or other external writes.
Queued work must recheck when it runs. Do not make provider calls or start
workers/listeners in constructors, module imports or startup hooks. Standalone
MCP servers and WebSockets are not automatically covered by the HTTP guard;
they require an equivalent server-side gate and review before integration.

OTCR Bot calls CmsReadService in-process for get_project_context, list_workstreams,
get_workstream, list_deliverables and get_deliverable. The MCP HTTP endpoint remains
for independent clients. When a result contains timestamps, the bot adds a
`localTimes` field to its JSON: with the project's timezone (the workstream tools
return it) the server converts each deadline and other instant itself, because the
model's own conversions used the wrong daylight-saving offset; without it the times
are marked UTC. `weekStartDate`/`weekEndDate` are calendar dates and are never
converted. A page of 50 deliverables fits in the map, and a workstream list that has only week dates still gets the calendar-date note. Skills loaded are research, whitepaper-writing and
consulting-slides. Web search citations are live when a search key is configured.
Full-source web reading, persistent chat history and editors are not.
The bot can read Google Doc submissions and post anchored comments (PM, LC or admin only;
the doc must be shared with the bot's service account as Commenter).

## Required checks and PR review

Group 2's five tools are documented in [MCP read-tool contracts](agentic-cms-mcp-contracts.md).
The Google Docs tools are in the same file under "Google Docs review tools".
See [MCP connection and usage](agentic-cms-mcp.md) for authentication, an SDK client,
captured synthetic responses and current limitations.

PR Validation runs `scripts/check-agentic-boundaries.cjs` and its negative tests
inside the required **Backend typecheck, tests and build** check. It rejects
imports that bypass the feature boundary, misplaced Agentic CMS controllers,
AI/MCP SDKs outside the backend feature folder, frontend provider-key references,
and independent reads of the release switch. Backend HTTP tests cover default
off, authenticated on, pilot denial and blocked side effects. Context controller
and authorization tests cover project-scoped reads/writes, validation, role
denial, note creation/deletion and flag-off behavior. Browser tests cover gated
loading, failed flag requests, account changes and sign-out; the context browser
test covers separate tabs and role-dependent edit controls.

Run from the repository root after installing the locked backend/frontend
dependencies and generating their Prisma clients:

```sh
node scripts/check-agentic-boundaries.cjs
node --test scripts/check-agentic-boundaries.test.cjs
npm --prefix backend test -- --runInBand
npm --prefix frontend run test:navigation:browser
node --test frontend/tests/agentic-context-browser.test.cjs
```

For every Agentic CMS PR, record the scenario tested with the flag off and on.
Verify normal CMS pages still work with the flag off and that no AI side effect
runs. Keep shared CMS changes backward compatible. Static checks cannot infer
the purpose of arbitrary new code or prove worker cancellation: reviewers must
check new entry points, shared-page changes and before-write checks. Do not
weaken these checks or change the release defaults without Isaiah's review.

### MCP access evidence (Step 2)

`backend/src/agentic-cms/authorization/` contains unit and HTTP tests using synthetic
identities, a mocked token verifier and mocked Prisma queries. Flag-off cases
block verification, identity resolution and tool reads while an ordinary guarded
CMS route remains usable. Flag-on cases accept verified members and deny malformed
or email-only credentials, inactive users, non-pilot users and lost membership.
Tests cover all six roles, draft query filters, project-scoped child lookups and
generic denial responses. These access-foundation tests do not perform live
Microsoft sign-in; separate integration tests exercise the MCP endpoint.
Authentication/global-guard changes require Isaiah's boundary review before integration.

Project-context HTTP security tests use the real Nest controller, global guard and
authorization service with synthetic identities and mocked verification/database
queries. They cover all four operations: flag-off blocking before authentication
or reads, verified active users, pilot denial, project membership and write roles,
project-scoped note deletion, and flag/pilot changes during requests. An ordinary
CMS route still accepts its existing credentials with the feature off. Context
handlers recheck the feature before writes and before returning fetched context.
These tests do not contact Microsoft Graph or a live database.

`agentic-cms-auth.http.spec.ts` runs the real global guard, `AuthGuard` and
`AuthService` with only Graph verification mocked, against `/agentic-cms/status`
and OTCR Bot's real `POST /agentic-cms/chat`, with a counting fake model. Every
rejected caller causes no project check, model call or tool call. It covers flag-off rejection
before verification, email-only/malformed/invalid credentials, unenrolled
identities (no user row is created), revoked enrollment, inactive users, pilot
exclusion and an accepted enrolled pilot user.

The context browser test also covers a failed save and a failed note add on the
current project: drafts stay on screen, Retry resends the same text, and the
saved values survive reload.

### Read-operation evidence (Step 3)

`CmsReadService` implements `getProjectContext`, `listWorkstreams`, `getWorkstream`,
`listDeliverables` and `getDeliverable` with strict input/output schemas, authorized query scopes,
signed pagination, source metadata and explicit text truncation. Deliverable detail
sections expose assignments, subtasks and submission history/feedback. All five
operations are registered as read-only tools at `/agentic-cms/mcp`. The two Google Docs review
tools are registered beside them
([contracts](agentic-cms-mcp-contracts.md#google-docs-review-tools)); `comment_google_doc` is
not read-only.

For local PostgreSQL integration tests, start Docker Desktop and run
`npm --prefix backend run test:integration` from the repository root. This manages
the dedicated database in `docker-compose.test.yml`; see the README for start,
status and stop commands. No temporary embedded PostgreSQL package is required.
CI supplies its own PostgreSQL service through `CMS_READ_TEST_DATABASE_URL`.
That variable also supports a manually managed local test database with the
ordinary backend test command; without it, integration tests are reported as
skipped while unit tests still run.
The suite rejects remote hosts, creates a uniquely named schema, applies committed
migration SQL, inserts synthetic fixtures and removes only its schema afterwards.
It verifies actual returned values, filtering/pagination, timezone boundaries,
versions/feedback, nested permissions, lost membership and flag-off blocking.
No production credentials, client materials or external model calls are used.

The official client verifies discovery, calls, pagination and denials, including
context HTTP writes followed by MCP reads and denial after CMS enrollment is
revoked. The context browser suite covers save/reload, project switching during
reads and writes, note creation/deletion, and project-specific edit controls.
Browser fixtures use synthetic sign-in. Record current validation results in the PR.
