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

The backend defaults to off in production and staging. For the shared staging
pilot, set a nonempty `AGENTIC_CMS_ALLOWED_EMAILS` list in Render before enabling
`AGENTIC_CMS_ENABLED`. The staging Blueprint leaves both values under dashboard
control so a Blueprint sync preserves the pilot settings. Isaiah decides when
to enable the pilot and configures the hosted Lumen key. Consultants use their
own Lumen accounts/keys locally and must read and acknowledge the model notices
in Lumen. Provider credentials remain on the backend. No live credentials or
model requests are needed for CI.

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

## Research workspace foundation (Step 1)

Research is currently a CMS-native, plain-text document stored in PostgreSQL,
with one shared workspace per deliverable. This is the functional storage
fallback while Google Docs integration is being investigated. Relevant Past Data
now has the retrieval/generation workflow described in Step 4. General chat-based
research editing remains a later step. The manual research UI is described below. Existing
project-context editors and submission/approval flows are unchanged.

Apply the committed `20261124202640_research_workspace` migration to a local
development database using the README's `prisma migrate deploy` instructions,
and regenerate the backend Prisma client. No flag default or live configuration
change is necessary. The API remains unavailable unless the existing Agentic CMS
flag and pilot admission permit the signed-in user.

The HTTP base path is
`/agentic-cms/research/projects/:projectId/deliverables/:deliverableId`.
Every request uses the same verified Microsoft authentication/enrollment policy
as the other Agentic CMS endpoints. `ResearchAccessService` reuses CMS deliverable
scopes, preserving membership, project relationships and draft-week visibility.
Existing authorized readers can read research. Writes require an assigned
consultant (including the legacy `assigneeId`), an admin, an LC with project
access, or the project's owning PM. Assignment never overrides lost project
access. Read responses include `canEdit` for the future interface.

| Method / suffix | Behavior |
| --- | --- |
| `POST` base path | Explicitly initialize three empty root sections; repeat calls reuse the existing workspace without resetting content or adding history. Requires write access. |
| `GET` base path | Read saved content and current version; never creates a workspace implicitly. An authorized `WORKSPACE_NOT_INITIALIZED` error includes `canEdit` for the create button. |
| `PUT` base path | Save `{ expectedVersion, document }` as a new revision. |
| `PATCH /sections/:sectionId` | Save `{ expectedVersion, content?, title?, sourceIds? }` to one existing section without replacing other sections. |
| `GET /revisions?limit=20&beforeVersion=…` | List revision metadata newest first; continue with `nextBeforeVersion` until null. Maximum page size is 50. |
| `POST /restore` | Restore `{ expectedVersion, targetVersion }` as a new revision; earlier versions remain available. |

Workspace responses contain `id`, `deliverableId`, `projectId`, `storage: "cms"`,
`version`, `document`, `canEdit`, `createdAt` and `updatedAt`. A document has:

```json
{
  "schemaVersion": 1,
  "sections": [
    { "id": "past-data", "tab": "past-data", "title": "Relevant Past Data", "content": "", "sourceIds": [] },
    { "id": "framework", "tab": "framework", "title": "Framework / Structure", "content": "", "sourceIds": [] },
    { "id": "findings", "tab": "findings", "title": "Findings", "content": "", "sourceIds": [] }
  ],
  "sources": []
}
```

The three root IDs are stable even when titles change. Additional sections can
use distinct stable IDs and one of the three tab values. Array order is display
order; section identity must never depend on its title or index. Sources are
`{ id, title, url }` with HTTP(S) URLs. Each section's `sourceIds` must refer to
the document's stored source registry. Storage validates references but does not
claim to verify source content. Text is plain text; render it safely in the UI.
Documents allow up to 100 sections, 200 sources, 50,000 characters per section,
and 200,000 serialized characters overall; the server's HTTP body limit also
applies. IDs use letters, numbers, underscores or hyphens, up to 100 characters.

Initialization records version 1. Every successful save or restore commits both
the new document and a complete revision snapshot in one database transaction.
Revisions record author, timestamp, action (`INITIALIZE`, `EDIT`, `RESTORE`) and,
for restores, the original version. Sources are part of each snapshot and survive
restarts independently of the bot's in-memory chat history. Versions and history
belong to this research workspace, not the deliverable's submission versions.

Send the last-read version as `expectedVersion` on every edit/restore. A stale
request returns HTTP 409 / `VERSION_CONFLICT`, with no changes committed; reload
and reconcile rather than blindly retrying. Restore replaces the **whole research
document**, including its sources, and creates a new version. It does not erase
history, alter submissions, or automatically approve work. A later UI should
make the scope of restore clear when multiple consultants share a workspace.

Uninitialized workspaces return 404 / `WORKSPACE_NOT_INITIALIZED`; unknown
sections/revisions return 404; invalid payloads return 400 / `INVALID_ARGUMENT`.
Unauthorized or mismatched parent records return a generic 404 without reading
research content. Access is checked again before writes and before returning
content/history. Storage lives behind `ResearchDocumentAdapter`, implemented by
`CmsResearchDocumentAdapter`. A future Google Docs adapter must preserve these
permissions, conflict checks and durable history; adding a URL alone does not
connect synchronization.

Validation: `research-workspace.http.spec.ts` uses the actual module/global guard
with synthetic authentication and mocked storage. It covers flag-off/default-off
and flag-on operation, ordinary CMS availability, malformed tokens, enrollment,
pilot admission, assigned/read-only users, manager roles and mid-request access
changes. `research-workspace.integration.spec.ts` applies committed migrations to
an isolated local PostgreSQL schema and checks shared initialization, persistence,
source snapshots, concurrent saves, rollback, restore and real permission scopes.
Run `npm --prefix backend run test:integration` to include it in the dedicated
local test database suite. No model, Google API or real client material is used.

### Manual research UI (Step 2)

Run the frontend and backend using the README's local development instructions,
with the research migration applied. Enable the existing backend flag and limit
the pilot allowlist to your account locally. Keep the checked-in flag default
off. No model key is needed to use the manual research workspace. Sign in with
your normal enrolled Microsoft account and open `/agentic-cms`, then choose
**Research**, a project, a workstream and a deliverable within that workstream.
The two research dropdowns group by workstream ID, default to the newest available
workstream, and retain standalone deliverables under **No workstream**. Only
workstreams with visible deliverables appear. Project selection is shared with the
existing context panels. Selecting a deliverable reads its workspace without
creating anything automatically. If it is missing, the server's `canEdit`
response determines whether **Create research workspace** is offered. Other
404s and connection failures show a retry state instead of offering creation.

The three research tabs support manual titles and plain-text content. The
interface displays saved version, last-save time and unsaved status; **Save
research** saves the complete draft across all three tabs. Stored sources are
rendered as links beside their associated section. Relevant Past Data retrieval
is described in Step 4. Automatic framework headings, adding/removing framework
sections and general bot edits arrive in later steps. Saved documents remain CMS-native until an external adapter is
connected.

Switching research tabs or existing Agentic CMS tool tabs preserves the draft.
Switching projects/workstreams/deliverables or reloading saved research asks before discarding
unsaved text; closing/reloading the browser uses the native unsaved-changes
warning. Drafts are held in memory, not local storage. Navigate away only after
saving: internal navigation away from the Agentic CMS page unmounts its editor.
Save failures retain the draft. A version conflict keeps it visible and disables
further saves until the user copies anything needed and explicitly reloads the
latest document. No automatic overwrite or conflict merge is attempted.

**Version history** loads revision metadata in pages. Restoring requires an
explicit confirmation explaining that all three tabs and sources will be
replaced; it creates a new version. Restore is disabled while a draft is unsaved.
Read-only users can view research/history but cannot create, save or restore.
Late read/write responses from a previous selection are ignored. Sign-out,
account change or feature revocation unmounts the gated feature and clears its
in-memory drafts.

`frontend/tests/agentic-research-browser.test.cjs` uses the real gated feature,
editor and API client with synthetic sign-in/API responses. It covers flag-off
blocking before project/research reads, flag-on creation/edit/save/reload,
permissions, pagination, retries, conflicts, restoration, draft protection,
late responses, sign-out/revocation, source links and narrow-screen layout.
It runs as part of `npm --prefix frontend run test:navigation:browser`; it does
not verify live Microsoft sign-in or Google Docs.

### Research initialization on release (Step 3)

Successful calls to the existing `PATCH /projects/:id/sprints/:sprintId/status`
with `status: "RELEASED"` now initialize research for each deliverable in that
project/week. The `ResearchReleaseInterceptor`, registered from AgenticCmsModule,
observes that exact controller handler after it succeeds. Shared CMS controllers,
pages and release services do not import feature code. Draft changes and failed
release requests do not start preparation.

The hook checks the existing flag/pilot before any research operation, then reuses
`AuthGuard.canActivate(context, { verifiedOnly: true })`: the same verified-only
Microsoft token, enrollment and active-user policy used by Agentic CMS routes.
Legacy email credentials can still release an ordinary week, but cannot start
research. Non-pilot users and users without project/deliverable access cannot
prepare research. The ordinary release result and notifications stay independent:
disabled/denied/failed preparation does not fail a successful release. This
non-prefix entry point needs Isaiah's boundary review before integration.

Apply migration `20261124210930_research_preparation` and regenerate Prisma before
running the updated backend. `ResearchPreparation` stores one status record per
deliverable, attempts, timestamps, a generic failure code and a two-minute claim
lease. It stores no bearer tokens, prompts or client content. Atomic claims and
the workspace's unique deliverable key prevent duplicate initialization. Each
workspace and its first revision are still created together; repeated releases,
retries or manual initialization preserve existing text, sources and history.

Workspace preparation creates the three blank sections and runs inline after
release. Step 4 then queues optional Relevant Past Data generation separately;
the release response does not await the model. There is no startup worker,
scheduler or automatic retry. Existing
released weeks are not backfilled at startup. Releasing a week again prepares
missing workspaces. A newly added deliverable after release needs manual creation,
a preparation retry, or another release request.

Project access, assignment/manager write permission, pilot access and the week's
released status are rechecked before initialization and status writes. Changing
the flag, membership or week back to draft stops further preparation writes. A
claim left by interrupted work becomes retryable after two minutes; old claim
owners cannot overwrite the new claim's status. Durable status is recoverable
through the APIs below, not by resuming background work automatically.

| Method / suffix on the existing research base path | Behavior |
| --- | --- |
| `GET /preparation` | Return `state`, `attempts`, timestamps, `interrupted`, generic `message` and server-calculated `canRetry`. |
| `POST /preparation/retry` | Retry initialization for an authorized editor of a released deliverable; return the current preparation status. |

States are `NOT_STARTED`, `PENDING`, `PREPARING`, `READY` and `FAILED`. An existing
workspace is authoritative for `READY`, including manually created research or a
successful initialization whose final status write failed. An active lease cannot
be claimed by another retry. Failures after a claim are recorded when access and
storage allow it; loss of access leaves the lease untouched for later recovery.
If storage fails before a status record can be created, the UI may show not
started or a status-read error rather than a recorded failure.

The Research tab shows workspace preparation status and an authorized retry
button for failed, pending or interrupted work. It polls only active preparation,
stops on unmount/revocation, and opens newly prepared research without replacing
an existing editor draft. Manual creation remains available for older workspaces
and permitted draft deliverables.

Validation includes the real release controller, global guard and interceptor
with synthetic verification, plus PostgreSQL integration cases for actual
release-to-workspace creation with the flag off/on. Tests cover independent
release success, legacy-credential exclusion, revoked enrollment/pilot, role
denial, concurrent initialization, failure/retry, active/expired claims,
preserving saved research and mid-operation access changes. Browser tests cover
status display, retry, polling and read-only access. No live model or external
document operation is used.

### Relevant Past Data first pass (Step 4)

The dedicated workflow uses the existing OTCR Bot `MODEL_CLIENT` and on-demand
`relevant-past-data` skill. It performs retrieval before generation rather than
running a free-form chat/tool loop. There is no vector index, embedding service,
web search, linked-file reader or Google Docs dependency in this pass.

The input is the selected deliverable title/brief, workstream notes, project
overview/scope, and an optional consultant focus (maximum 1000 characters).
Retrieval stays within the current project. It considers:

- Project overview and scope, plus the 60 most recent available pasted call notes.
- Notes from up to 20 earlier **released** workstreams.
- Up to 60 deliverables in earlier released workstreams: assignment descriptions,
  up to three recorded feedback entries each, and saved Framework/Findings text.
- No current/future workstream outputs, unreleased workstreams, linked submission
  contents or recursively copied Past Data summaries.

Keyword overlap with the assignment and optional focus ranks candidates, with
extra weight for focus terms and project constraints retained. Up to 24 source
excerpts of 2400 characters each reach the model. These are candidate leads:
the model can reject irrelevant material or return zero items. The preview and
saved diagnostics expose counts, query terms and whether limits were reached;
this is explicitly not exhaustive semantic search. Limits and stopwords live in
`past-data-retrieval.service.ts`, not a browser switch.

The skill distinguishes client decisions from assumptions, prior assignment
briefs and preliminary findings. Model output is bounded JSON containing at
most eight source-linked items and six gaps. Every item must name a supplied
source ID and quote a continuous verbatim substring of its supplied text. The
backend rejects fabricated IDs, duplicate IDs, invented quotations, malformed
JSON and tool calls. This validates traceability, not the truth or entailment of
every paraphrase: consultants must still review summaries against their sources.
Sparse results explicitly state that little history was found in the searched
records. The input is wrapped as untrusted `<tool_data>`; only the repository
skill is passed as instructions.

Generation is auto-scheduled after release prepares each workspace, only if its
Past Data is blank and it has never had a generation record. Repeat releases
do not regenerate existing results or overwrite manual past data. Existing
released workstreams can use the manual button. No model call runs while the
release flag is off, pilot access is denied, enrollment is revoked, the actor is
inactive, project/assignment access is lost or the target workstream is not
released. Actor permissions and original sources are rechecked after generation
and before saving. Changed sources/assignment or a changed workspace version
cause a conflict instead of overwriting work.

`ResearchPastData` stores durable status, focus, attempts, request token, base
workspace version, last successful result and retrieval diagnostics. New work
starts only from an authorized release/action; a single in-process drain limits
model concurrency to one per backend instance, with a 45-second model timeout
and two-minute running lease. There is no restart-time worker. Interrupted queued
requests become manually retryable after 30 seconds; interrupted running work
after lease expiry. A new request token invalidates superseded requests. Missing
Lumen configuration creates a clear failure, never a fake summary, and does not
block manual editing or source preview. The queue is a prototype, not a
distributed job processor; restarting the backend can require a manual retry.

Successful output changes only the `past-data` root section and its source
registry. Framework/Findings and extra manual sections remain intact. The new
workspace revision and successful generation status commit in one transaction.
Refresh confirms replacement of saved past data, is disabled with unsaved edits,
and remains undoable through Version history. Failed runs keep the previous
document/result. The UI never replaces an unsaved draft when a newer bot save
arrives; it tells the consultant to copy needed text and reload explicitly.

| Method / suffix on the research base path | Behavior |
| --- | --- |
| `GET /past-data` | Current generation status, configuration availability and last successful result; read-only viewers cannot generate. |
| `POST /past-data/preview` | `{ focus? }`: retrieve authorized candidate sources without a model call or document write. Requires edit access and a released target. |
| `POST /past-data/generate` | `{ focus?, expectedVersion }`: queue a version-checked generation/refresh and return status. |
| `GET /past-data/source?kind=…&recordId=…` | Read a bounded current source excerpt with fresh project, record and release checks. |

Source links open the gated `/agentic-cms` source viewer using project,
deliverable, source kind and record IDs. They never put bearer tokens or client
text in the URL. The viewer shows the current source/date, explicitly warns that
an earlier summary may refer to an older version, and denies deleted, moved,
unreleased or inaccessible source records. A source link is not a claim that a
linked native document was read.

Apply migration `20261124214831_research_past_data` and regenerate the backend
Prisma client before running this step. Continue to use your own Lumen key in
the backend's ignored local environment. No new provider/release switch is added.

#### Local test and tuning walkthrough

1. Add two synthetic Client Call Notes in the same project: one clear relevant
   decision (e.g. “Exclude enterprise buyers because rollout exceeds budget”),
   and one irrelevant note (e.g. lunch logistics). Add useful Findings to an
   earlier released deliverable if you want to test research reuse.
2. Choose a later released workstream and deliverable in Research. Click
   **Preview sources**. Check that relevant notes/history appear, foreign or
   unreleased records do not, and **Open source record** shows the original text.
   This works without a model key.
3. Configure your own `LUMEN_API_KEY` locally and restart the backend if needed.
   Click **Generate past data**, or release a new draft workstream to test the
   automatic path. Model errors should be visible without affecting release.
4. Review the saved summary: does it retain the relevant decision, explain its
   effect on the assignment, avoid irrelevant notes, and quote/link real sources?
   Open **Last bot retrieval** to inspect the focus, model, source count and limits.
5. Try a focus such as “Prior client constraints and rejected customer segments”.
   Preview again, then refresh. Compare the result and use Version history to
   undo. Clear focus to test the assignment-only baseline.
6. Improve the brief/workstream notes first. If good sources are retrieved but
   summarized poorly, edit `agentic-cms/skills/relevant-past-data/SKILL.md` and
   rerun (skills load on demand). If sources are missing from preview, inspect
   dates/release state, keywords and `PAST_DATA_LIMITS`; backend code changes
   require a rebuild/restart. Keep a small before/after example rather than
   increasing retrieval limits blindly.

Tests use a counting fake model only inside test files and synthetic PostgreSQL
schemas. Coverage includes source isolation, flag-off blocking, enrollment,
permissions, output/citation validation, sparse history, injection markers,
conflicts, revoked access, status/save atomicity, automatic scheduling and repeat
release behavior. HTTP tests exercise the existing global guard. Browser tests
cover preview/source links, missing configuration, generation and draft safety.
Run the same backend/integration/browser commands documented above. No live model
quality evaluation or production/client-material upload is performed by tests.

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

### Research step 5: Framework / Structure

The Framework tab keeps its blank writing area and adds a structured editor:
objective → buckets → research questions, each with an evidence-needed
note. Existing schema-v1 documents remain valid. Optional `framework` and
`frameworkSuggestion` fields live in the same PostgreSQL JSON document and revision
history; no database migration or Google Docs dependency is required.

`POST /agentic-cms/research/projects/:projectId/deliverables/:deliverableId/framework/generate`
accepts `{expectedVersion, focus?}` (focus ≤1000 characters). It uses the same
verified guard, backend feature flag, active enrollment, project access and assigned
editor checks. Generation requires a released workstream. The request runs one
45-second-bounded Lumen call, no tools or web fetches, and loads
`agentic-cms/skills/research-framework/SKILL.md` on demand. Context is the authorized
brief, scope, workstream notes, saved Past Data and planning notes. It does not
retrieve history again or research answers. Suggestions are provisional plans,
not sourced findings. At most one framework generation per user per backend
instance can run concurrently; this prototype does not use a durable job queue.
A restart interrupts the request; retry manually. No generation happens at startup
or automatically on release.

Strict output validation rejects malformed trees and more than 30 questions; the
server assigns IDs. The assignment and access are checked again before the
existing version-checked revision save. Generation only replaces the suggestion.
Errors, changed assignments or concurrent saves preserve the existing document.
The UI blocks generation with unsaved edits and disables editing while the request
is pending. A successful suggestion is auto-saved; adoption and manual framework
edits are drafts until **Save research**.

Consultants can adopt all or selected buckets, or build a tree manually without a
model. Chosen questions create empty Findings sections linked by stable
`frameworkQuestionId`. Renaming or reordering updates headings without changing
content, IDs or citations. Removing a question/bucket asks for confirmation;
nonempty findings or sections with citations become **Unassigned findings**.
Empty removed sections are discarded. Existing freeform Findings and Framework
text remain available. Rename linked headings through the framework editor.
Restore uses the existing whole-document revision flow, including both trees and
all findings.

Local manual checks:
1. Open `/agentic-cms`, select Research → a released workstream → deliverable →
   Framework / Structure. Optionally generate Past Data first.
2. Enter a focus, Generate framework; inspect question relevance, scope,
   assumptions, evidence methods and missing-context questions.
3. Adopt selected buckets, Save research, then open Findings. Each question has
   an empty writing area under its bucket label.
4. Write and save a finding. Rename/reorder its question in Framework, save, and
   verify the content survives. Remove the question, save, and verify its text
   remains as Unassigned findings.
5. Reload; check persistence. Use Version history to restore the whole document.
6. Without generation, Add bucket → Add question should also work.

Automated flag-off/on evidence: framework integration cases in
`research-past-data.integration.spec.ts` cover no model access with flag off,
project/editor/release boundaries, malformed output, concurrent edits, revocation,
revision restore and linked-section validation. `research-past-data.http.spec.ts`
checks the real module's framework route authentication and flag boundary.
Research browser tests cover selection/adoption, manual editing, rename/reorder,
non-destructive removal and viewer restrictions with mocked API responses.

The framework editor uses expandable bucket cards. Select suggested buckets using
their highlighted checkboxes, expand Questions & evidence to inspect them, then
adopt the selection. Chosen bucket cards expand to edit names, questions and
evidence notes. A top disclosure makes clear
that adoption keeps questions editable. The old freeform title editor is hidden
in this tab; existing text remains editable under Additional framework notes
(optional). Legacy subgroup-shaped trees are normalized on read/restore into
bucket-level questions with stable question IDs, preserving linked findings and
revision history. No database migration or content deletion is required.

### Research step 6: Context-aware bucket findings

In Framework / Structure, expand a chosen bucket and select **Research this
bucket** to open Findings with that bucket selected. Save framework/manual drafts
before starting. The Findings panel accepts an optional focus and offers **Add
findings** (default) or **Revise findings**, with confirmation before replacement.
Results auto-save as one research revision. Other buckets and tabs are preserved;
whole-document Version history provides undo. A question with no newly supported
claims keeps its previous findings, even in Revise mode, and receives a gap note.

Routes under the existing research project/deliverable base:
- `GET /findings/capabilities` checks access, release, model and search availability.
- `POST /findings/buckets/:bucketId/research` accepts
  `{expectedVersion, mode: "add" | "revise", focus?}`. Verified server identity,
  active enrollment, backend feature flag/pilot and project/editor permissions are
  enforced. Only released workstreams and adopted buckets with 1–8 questions can
  run. No startup jobs, automatic bucket research, new flags or browser bypasses.

The pipeline uses the existing `research` skill's evidence/appraisal/attribution
standards with a CMS JSON output protocol. Search planning now receives the
brief, project scope/overview, workstream notes, research objective, bucket,
questions/evidence requirements, optional focus, saved Past Data/planning notes,
and bounded prior project context. Large context fields are clipped to bound
model input. All records and web material are untrusted data. The planner must
turn that context into public topic queries, omitting private client identity,
internal quotations, secrets, emails and private URLs.

1. Plan up to **6 focused initial searches** (fewer for narrow/private questions).
   A malformed/oversized plan gets one bounded correction, then an explicit
   `INVALID_SEARCH_PLAN` error if still invalid.
2. Search through the existing Tavily client, at most **2 calls concurrently**.
   Deduplicate equivalent/tracking URLs and sample results across queries so the
   first query cannot consume the entire page budget. Extract up to **8 initial
   public pages** through Tavily's fixed extraction endpoint.
3. Assess evidence coverage against the brief, geography, every question and
   compared company. If needed, make **one follow-up round**, at most **2 additional
   queries and 4 additional pages**. Duplicate queries/pages are not repeated.
   Total maximum: **8 searches / 12 extracted pages**. If optional coverage review
   fails, keep available evidence and disclose that limitation.
4. Synthesize each chosen question from the combined evidence. Search snippets
   and unread pages are leads, never claim evidence. No linked client files or
   interviews are read/performed. Without a Tavily key, use authorized project
   records and report missing external evidence.
5. Validate and recover before a single version-checked document save.

Claim text may be paraphrased. Its supporting quotation must match a continuous
span of a known retrieved source. Differences only in layout whitespace are
accepted, then replaced with the actual source span for storage. Changed words,
joined passages and unknown source IDs are not accepted as quotations. A draft gets at most one correction turn, for unreadable JSON/schema formatting or
for untraceable citations. Each question may contain up to eight claims/gaps;
multiple supported comparison details are not rejected by the old three-claim cap. If a claim still
cannot be verified, omit that claim and add an explicit gap while retaining
supported claims and other questions. Missing/duplicate question answers become
gaps; unknown question IDs are never used as write targets. An implication is
removed when it could depend on an omitted claim. An unreadable overall JSON
response still fails safely without replacing saved research.

Source provenance is determined from retrieved metadata, not the model's label.
Internal records are attributed as project records; mixed evidence is labeled
accordingly. A client statement cannot become an independently verified external
fact through a model label. Exact citation checks do not prove semantic entailment,
independent corroboration or source quality: review the source originals before
client use. Geographic relevance is assessed by the planning/coverage/synthesis
instructions, not guaranteed by URL validation.

Feature/pilot and current project/editor access are rechecked before every model,
search, extraction and source read, and immediately before the save. Changed CMS
sources/assignments, permission loss or concurrent saves prevent overwriting the
workspace. Successful partial recovery returns omitted-claim/missing-answer counts,
search/page counts and follow-up status. The UI explicitly reports saved findings
with gaps instead of a whole-run citation failure.

Requests have a **180-second overall deadline**; the browser allows 210 seconds.
Per-instance limits remain one active request/user, two active requests globally,
and 12 runs/user/hour. These counters reset on restart. Requests are synchronous,
not durable jobs: after a disconnect, reload before retrying in case work saved.
Source IDs fingerprint the excerpt; optional `readStatus`, `excerpt`, `accessedAt`
metadata and all findings remain in the existing workspace JSON/revisions. No new
migration is needed. Extraction accepts at most 12 public URLs and bounds provider
responses to 1 MB and individual excerpts to 5000 characters.

Validation includes flag-off/on and real HTTP guard tests; project/editor/release
boundaries; expanded budget/concurrency and fair selection; context passed to the
planner; targeted follow-up; revocation between coverage and search; exact and
whitespace-normalized quotes; missing/unknown citations; partial recovery; existing
answer preservation; concurrent edits, restore and source snapshots. Browser tests
cover normal runs, add/revise, progress, failure/retry, read-only/dirty controls and
successful partial results with visible gap warnings.


### Research step 7: Editing through the existing OTCR Bot popup

Open Research, select a deliverable and use the existing OTCR Bot popup. Its
header names the selected deliverable and version. Type a requested edit to any
combination of Relevant Past Data, Framework / Structure and Findings. Optional
shortcuts fill the normal chat input without running anything. Ordinary questions
remain discussion; edits auto-save. Save manual drafts first. The workstream must
be released and the local Lumen model configured.

The chat request carries a strict optional `research` context: selected
`deliverableId`, `expectedVersion`, `editingBlocked`, and optional original prompt
with up to three clarification answers. Project and workstream stay bound to the
normal verified chat request. The model can choose `edit_research_workspace`, an
argument-free action that uses the actual user message and selected workspace;
it cannot pick a different deliverable, version, author or substitute a prompt.
The editing service checks current membership, assignments, active enrollment,
release status, feature flag/pilot and version before doing work and again before
saving. Browser context and blocked state are UX hints, never authorization.

The action invokes the existing ResearchEditService and its `research-editing`
skill. The internal editing skill is omitted from the general bot's skill menu;
only the editing service loads it. The original bounded `POST
.../deliverables/:deliverableId/bot-edit` API also delegates to this same service.
A targeted operation plan edits section text/titles/citations, objectives, buckets
and questions, including ordering. The server assigns new IDs and creates empty
Findings sections for added questions. Question renames keep linked findings;
removal preserves nonempty findings as unassigned content. Source records stay
intact and citations must reference saved sources. Invalid plans get one
correction, then fail without overwriting saved research. This action edits
existing content; use Research this bucket for new sources or external research.

A `research_edit` stream event reports a saved edit, clarification or no change.
Saved events contain version metadata and a summary, not the document body.
The workspace refreshes after a successful edit and the reply displays changes
and Undo. Clarification uses the same chat input, retaining the original request;
no revision is created until a valid edit is ready. Start a New chat to replace a
pending request. A changed version invalidates its clarification. One turn caches
its edit outcome so repeated tool calls cannot apply the edit twice.

Undo restores all three sections to the version immediately before that edit,
creating another revision. It is available only while that edit is the latest
saved version and there is no manual draft/conflict. After later changes, use
Version history. Workspace controls lock while chat runs, but unsaved drafts
still allow discussion with editing blocked. Switching deliverables, projects or
out of Research resets the chat scope, cancels the old stream and ignores late
results. Closing/reopening the popup retains the current scoped chat. Stop aborts
in-flight editing and checks cancellation before saving; an already completed
save stays in history. A saved edit still shows Undo if the remaining model reply
fails, and does not offer Retry that could blindly repeat that edit.

Editing limits remain 90 seconds overall, 55 seconds per model turn, one active
edit per user, two per process, and 20 attempts per hour per user per process.
Constructors do not read skills or start model work. The feature defaults off.
Adding this optional chat write action requires Isaiah's boundary review before
merge; this implementation does not deploy or change live configuration.

Validation includes operation and PostgreSQL tests for stable links, source
checks, server IDs, orphan preservation, auto-save, restore, authorization,
revocation, conflicts and invalid plans. Chat action tests exercise real agent
routing, flag off/on, exact request binding, repeated calls, clarification and
nested input validation. HTTP tests verify authentication and flag boundaries.
Browser tests cover popup edits/refresh/Undo, clarification, discussion with dirty
workspaces, stale replies after switching deliverables, and saved edits followed
by a failed reply. The flag-off browser test makes only the feature-status request.

Manual check: select a released deliverable, save any draft, open OTCR Bot and
request “Shorten Relevant Past Data and rename [existing bucket] to [name].”
Review the workspace and chat summary, then Undo in the reply. Try “Rename it”
for clarification; answer in the normal message box. Switch deliverables and
confirm the popup header changes and a new chat starts for the selected workspace.


Undo polish: each saved edit names the snapshot it will restore and links directly
to Version history. While restoring, the button shows Undoing, workspace inputs
lock, and a synchronous guard prevents duplicate clicks. Success names both the
restored snapshot and its new saved version; the bot edit remains recoverable.
Drafts, read-only access, newer versions and conflicts explain why Undo is blocked.

Failures appear beside Undo in the chat. A version conflict preserves the newer
save and directs the user to reload/history. Other failed responses trigger an
authorized workspace/history read: if the expected next revision is already a
restore of the requested snapshot, it is shown as success without another write.
If the saved version is still unchanged, Try Undo again resends the original
expected version. If the outcome cannot be verified, direct retry stays blocked
and the user is directed to reload/history. A concurrent or later save is never
silently replaced; access revocation clears the workspace. No model call, schema
migration or new backend endpoint is needed for this polish.

Seven browser regression cases cover progress/duplicate clicks, failure/retry,
a committed restore with a lost response, an unknown outcome, a teammate save
racing with Undo, consecutive edits/draft blocking, and recovering the bot edit
from history after a page reload.


## Research / review / Documents integration checkpoint

The integration branch combines research PR #202 (`01103ae`) with the combined
review/document-editing PR #204 (`1636f36`), which includes PR #201 (`f583c8e`).
The shared page retains Project Context, Client Call Notes, Research, Documents,
and AI Review on both `/agentic-cms` and `/agentic-cms/`.

Research remains CMS-native: its document adapter, schema, generation services,
manual editor, auto-save, Undo and revision history are unchanged. Research edits
use `edit_research_workspace`. Google Docs and PowerPoint edits retain their
separate submission access checks and user approval cards; this merge does not
publish research JSON to external documents or grant consultants reviewer writes.

Chat accepts the research context alongside the existing document selection and
approval fields. If both research and selected deliverable IDs are supplied they
must match. Research context cannot be combined with a document approval request;
the popup sends each through its own path. The controller checks selected
research/deliverable visibility before starting the model stream. The agent keeps
both the native research action and the review/document tools, including approval
execution and image-bearing tool results. The internal research-editing skill
continues to be loaded only by its editing service.

Popup scopes reset when switching between research workspaces and selected
Documents deliverables; reopening preserves its open state. Documents selection
initializes the popup's project, and workstreams load when the popup opens.
Research drafts stay mounted across tool tabs and still require confirmation
before switching projects. Review deep links and the research source viewer remain
available.

Automated checkpoint evidence: 1,468 backend tests passed against local test
PostgreSQL; 131 frontend unit tests passed; all 73 shared-page/context/research
browser tests and 41 review browser tests passed. Backend/frontend type checks,
lint and builds and the feature-boundary checker were run for the checkpoint.
Flag-off tests still prevent feature operations, while flag-on tests exercise
research edits/restore and review/document access without broadening permissions.
This evidence uses synthetic fixtures and mocked providers; the planned manual
research and same-project AI Review/Documents walkthroughs remain separate steps.
No live document writes or deployment configuration changes are part of this merge.
