# Editing PowerPoint from the CMS

Group 4 prototype, branch `feat/deliverable-editing`, built on `feat/docs-editing-prototype`.
Google Docs editing is in [its own guide](agentic-cms-google-docs-editing.md).

**Status (2026-11-30):** built and tested. In the live demo late on 2026-11-29, the operator
**reported that every manual test passed**. The OneDrive version history matches the saved changes
and shows that no manual edits were lost. Two earlier live runs failed and led to fixes. The sharing
tests have no recorded results. See [What has been tested](#what-has-been-tested).

## How it works

1. `fetch_pptx_content` reads the deck. It returns `deckVersion` (a short code for the exact version), slide IDs
   (`sldId`), shape numbers, text, and the `layouts` a new slide can use.
2. The bot calls `edit_pptx`. This saves nothing. The backend checks access, confirms the deck is
   still the version that was read, and builds the edit in memory. If that works, the user sees an
   approval card with the file, the slide, and every word that will be written.
3. The user presses **Make this edit**. The backend repeats those checks, then uploads with
   `If-Match` and the eTag it stored when the deck was read, so a deck that changed in the meantime is not overwritten.
4. The backend downloads the deck again. It reports `saved: true` only if slide order, layouts,
   notes, text, shape IDs and positions match the approved edit. This does not check how slides
   look: open the deck in PowerPoint for that.

Read the deck again before each new edit. Reads expire after 30 minutes. For long decks, call
`fetch_pptx_content` again with `startSlide` set to `nextStartSlide` until it is `null`.

## `edit_pptx`

Every call needs `deliverableId`, `submissionId` and `deckVersion`. The model copies that instead of the
`eTag` because the eTag contains quotation marks, which the model escaped incorrectly. `deckVersion`
only shows which read an edit is based on; the server's own eTag protects the upload. The project comes from the chat, and
the file link comes from the CMS submission, never from the model.

Revise text on one slide. This also fills in the cover title:

```json
{ "deliverableId": "…", "submissionId": "…", "deckVersion": "a41f09c27be3", "op": "revise_slide", "slideId": "256",
  "changes": [{ "shapeId": "49", "before": "Sample Workstream Title", "after": "Market Sizing" }] }
```

- `before` must match exactly once, within one paragraph of that shape. Leave it empty only to fill
  a shape that has no text. `after` is one line.
- Up to 10 changes per call. All are made or none are.
- Formatting is kept. An edit is refused if its text mixes formatting or includes a link, line break
  or automatic field. Runs that differ only in spelling, language or editing marks count as the same.

Add a slide for a finding:

```json
{ "deliverableId": "…", "submissionId": "…", "deckVersion": "a41f09c27be3", "op": "add_slide",
  "afterSlideId": "257", "layoutId": "slideLayout3",
  "title": "A full-sentence takeaway", "text": ["First paragraph", "Second paragraph"],
  "source": "Where the finding comes from" }
```

- `source` is required. It goes in the layout's source placeholder, or in a small text
  box at the bottom left if there isn't one. It is labelled "Source:" unless the text
  already has a label.
- Limits: title and source 140 characters each; 6 paragraphs of up to 400 characters, 900 in total.

Result: `{ "schemaVersion": "1", "saved": true, "reason": null, "slideId": "…" }`

| Result | What it means | What to do |
|---|---|---|
| `READ_REQUIRED` | No recent read: never read, over 30 minutes old, already edited, or the server restarted. Nothing saved | Read the deck |
| `VERSION_MISMATCH` | `deckVersion` is not from the latest read. **This does not mean the deck changed.** Nothing saved | Copy it from the latest read |
| `DECK_CHANGED` | The file, its contents or its link changed. Nothing saved. The backend log says which | Read again and propose a new edit |
| `DECK_LOCKED` | Microsoft says the file is locked. Nothing saved | Close it in PowerPoint and read again |
| `DECK_NO_EDIT_ACCESS` | The bot's Microsoft account cannot edit it. Nothing saved | Ask the owner for edit access |
| `DECK_SAVE_FAILED` | Microsoft refused the upload. Nothing saved | Check the file and link |
| `TARGET_NOT_FOUND`, `TEXT_NOT_FOUND`, `TEXT_AMBIGUOUS` | Refused before upload | Read again and correct the request |
| `FORMAT_UNSUPPORTED` | Refused to protect formatting or the file | Edit in PowerPoint |
| `saved: false`, `not-verified` | **The edit may have been saved** | Check the deck. Do not retry first |
| "Submission changed" | The file or submission changed after the card appeared. Nothing saved | Read again |

### The new slide's format is a placeholder

**The slide format is exploratory, not an OTCR standard.** The right format depends on the slide's
purpose, and that has not been decided. For now, the bot adds the layout's title, one 16 pt text box,
the source and, if the layout has a place for one, an automatic page number. Any subheading strip is
left empty. To change this, edit
`EXPLORATORY_SLIDE` and `newSlideXml` in `backend/src/agentic-cms/pptx/pptx-editor.service.ts`.

Slides are built from the deck's **layouts**, not from the template's example slides, because
consultants delete the examples they do not need. **Layouts can disappear too:** when someone deletes
the last slide that uses a layout, PowerPoint can remove the layout as well. This happens in the SP26
template, whose layouts are not marked to be preserved. The bot therefore does not depend on any one
layout. A layout is offered if it has:

- exactly one title placeholder;
- at most one source placeholder: a `body` placeholder starting in the bottom 15% of the slide and
  at least 10% as wide as the slide (narrower ones are treated as page numbers); and
- no placeholder where the text box goes, or where a source text box would go if it needs one.

Layouts with a source placeholder are listed first. In the SP26 template, that is
`2_Title and Content`. `Title and Content` also works, using a text box for the source.

If `layouts` is empty, `layoutsNote` says whether the deck has no suitable layout or its layouts could
not be read. The bot can still try to revise text. To restore a missing layout, copy a slide that uses
it from the template and paste it with **Keep Source Formatting**. To keep a layout, preserve its slide
master in PowerPoint's Slide Master view (**not tested here**), or keep a slide that uses it.
These checks look at placeholders only, so artwork in another layout could sit behind the text box.

### The workstream title

A deck's workstream title is the title on its **cover slide**. In the OTCR template it reads
"Sample Workstream Title" until it is filled in. If the user has not given a title, the bot is told
to ask, not to guess from a week label or deliverable name. The user approves the edit either way.

## Who can do what

**In the CMS**, Docs and PowerPoint use the same check, `CmsReadAccessService.assertDocumentAccess`.
It applies after the feature flag, sign-in and pilot list:

| Action | Who |
|---|---|
| View (read, slide images) | Anyone with access to the deliverable |
| Comment, edit | Admins, LCs who are project members, and the project's PM, if they can access the deliverable |

Only admins, LCs and PMs can access deliverables in draft workstreams or with no workstream.
As with Docs, access is not limited to the workstream selected in chat. There are no
per-person or per-tool grants, and consultants cannot use the bot to edit, even on deliverables
assigned to them. An unrecognized action needs comment/edit access.

Access and the flag are checked before any Microsoft call, again after approval, and again right
before the upload.

**In OneDrive or SharePoint**, permissions are separate:

- **The bot uses the server's Microsoft account or app, not the CMS user's account.** Removing
  someone's CMS access does not remove their access to the file, and sharing a file does not give
  anyone CMS access.
- Bot comments and edits both upload the whole `.pptx`. Expect both to need edit access.
- Microsoft lists ["Can review"][review] as Word-only. For PowerPoint, plan on view or edit.
- `scripts/msgraph-signin.cjs` requests `Files.ReadWrite`. Microsoft lists it as the
  [least-privileged delegated permission for uploads][upload]. Whether it is enough for files owned
  by someone else has not been tested. Do not add permissions without approval.

| Sharing with the bot's account | Read | Comment | Edit |
|---|---|---|---|
| No access | Not tested | Not tested | Not tested |
| View only | Not tested | Not tested | Not tested |
| Edit, file owned by the bot's account | Not tested here | Worked 2026-11-18 (see below) | Not tested |
| Edit, file owned by someone else | Not tested | Not tested | Not tested |

## Manual editing happens outside the CMS

The flow is: **preview in the CMS → approve bot edits in the CMS → open the same file in PowerPoint
for manual edits.**

### The CMS preview

On the Agentic CMS page, open **Documents** and choose a PowerPoint submission. Microsoft's view-only
viewer shows the **saved** deck next to OTCR Bot. The approval card still shows proposed edits as text,
because Microsoft can preview only saved files. The preview reloads after an approved `edit_pptx`
finishes, including when the result is `not-verified`. After a manual edit, save and close the deck,
then choose **Refresh preview**. Microsoft may take a moment to show changes. **Open in PowerPoint**
uses the submitted link, so it needs the user's own Microsoft access.

`POST /agentic-cms/pptx/preview` takes `projectId`, `deliverableId` and `submissionId`, and returns
`{ "url": "…" }`. It never accepts a file link. It uses the shared `view` check, so **anyone who can ask
the bot to read the deck can preview it**. It accepts only `.pptx` files from OneDrive for Business or
SharePoint. It checks access, the submission link and the flag before contacting Microsoft, again just
before creating the link, and again before returning it. The editing tools' 25 MB limit does not apply,
but large decks have not been tested.

**Security: Isaiah needs to review these points before launch.**

- **The link works like a password.** It contains a token. In testing, a signed-out browser could open
  the deck with it. The token says it lasts about 5 minutes. Microsoft refused an old link with a 401
  error about 31 minutes after it was created; the exact cutoff was not tested. Removing someone's CMS
  access does not cancel a link they already have.
- **A preview that is already open can stay on screen** after its link expires. One was still showing its
  first slide about 30 minutes later. Moving between slides after expiry was not tested.
- **It uses the bot's Microsoft access.** Someone with CMS access can see the deck even if it is not
  shared with their Microsoft account.
- **The link reaches the user's browser**, so they can copy it. The CMS does not store, log or cache it,
  and creates a new one for each load. The response is `no-store`, and the iframe sends no referrer.
  Browser developer tools, extensions and network monitoring could still see it.
- **The iframe allows only scripts, same-origin and forms.** Slides do not load without forms. Downloads,
  pop-ups and navigating the CMS page are not allowed. In one failed preview, Microsoft's page showed the
  file name and a Download button. It was not clicked, and the download block has not been tested. Someone
  could also open a copied link outside the iframe, where these limits do not apply.
- **Hidden and confidential slides:** Group 1's rule hides these slides **from the bot**. The preview is
  for people and does not apply that rule. Decide whether it should, because Microsoft's viewer cannot
  hide individual slides.
- There is no separate limit on how often a user can request a preview.

The options below are from Microsoft's documentation, checked 2026-11-29:

| Option | What Microsoft says |
|---|---|
| [Graph preview][preview] | Returns a temporary link that can be embedded. OneDrive for Business and SharePoint only. View only in v1.0: the beta `allowEdit` option is deprecated and will not be added to v1.0 |
| [Edit link][link] | Opens the file in PowerPoint for the web. This is the fallback for manual edits. `embed` links are for personal OneDrive only |
| [Office editing inside another app (WOPI)][wopi] | Requires a program for cloud storage companies. It is not open to Microsoft 365 customers directly, so OTCR probably does not qualify. Confirm with Microsoft before ruling it out |

A manual edit makes the bot's last read out of date. The bot must read the deck again before editing.

## Demo steps

Use a disposable copy of the template. **Get the operator's approval before any live edit**, and check
that the deck can be sent to the configured model. Remove example slides that may contain client
work: in the SP26 template, check slides 22 and 91, and review the rest.

| # | Where | Step |
|---|---|---|
| 1 | **Outside the CMS** | Copy the template to OneDrive/SharePoint, share it with the bot's account, and submit its link to a test deliverable |
| 2 | CMS | Ask the bot to fill in the workstream title. Approve it and check for "Edit saved" |
| 3 | **Outside the CMS** | Edit a slide in PowerPoint, save, and close the file |
| 4 | CMS | Ask the bot to read the deck again and add a slide from a sourced finding. Approve it |
| 5 | CMS | Ask the bot to read it again and revise an existing slide. Approve it |
| 6 | Both | Prepare another edit, change the deck in PowerPoint and save it, then approve the bot's edit. It must not save, and the manual change must remain |
| 7 | **Outside the CMS** | Open the deck in desktop PowerPoint. Check for a repair prompt, then check every edit, the source, layout, fonts, positions and comments |
| 8 | CMS | Try it as a user without edit access. Then set `AGENTIC_CMS_ENABLED=false`, restart the backend, and check that the bot is gone and normal pages work |

Also try step 5 with the deck open in desktop PowerPoint, and again in PowerPoint for the web. Record
what happens, then fill in the sharing table above.

## What has been tested

| Check | Result |
|---|---|
| Docs and PowerPoint access: six roles × three project relationships × three workstream states | Passed. Docs and PowerPoint match, and refused users cause no Google or Microsoft calls |
| Approval, changed decks, failed or unclear uploads, simultaneous edits, flag turned off | Passed in automated tests with a **simulated** OneDrive file |
| OTCR SP26 template (103 slides), **offline copy**: title filled, slide added and revised, comment added after an edit | Passed. In each edit, parts that were not meant to change stayed byte-for-byte identical |
| The title, new slide and revision from that run, opened in desktop PowerPoint 16.0 (build 20625) through automation, without a window | Opened without an error. The two exported slides looked right. **This does not rule out a repair prompt in normal use** |
| `If-Match` blocks an outdated upload | Passed live on 2026-11-18, using comments, on OneDrive for Business. Microsoft's [upload page][upload] does not list `If-Match`, so **test each other account type before relying on it**. The script is in [PowerPoint review](agentic-cms.md#powerpoint-review) |
| Live run that could not add a slide, reported 2026-11-29 | **Failed**: the bot reported no layouts, so nothing was changed. An offline copy trimmed in PowerPoint gave the same result after its last `2_Title and Content` slide was deleted. That is one possible cause. **The deck in that run was not identified or inspected:** the test project may already have been removed, so the bot may have read a deck from another project |
| **Live demo after the fixes**, 2026-11-29, 11:38–11:59 PM, on a 4-slide copy of the SP26 template in OneDrive for Business | **The operator reported that every manual test passed**, including the refused overwrite and the PowerPoint check with no repair prompt. A read-only check of OneDrive versions 3–9 found, in order: title and starting sentence, manual edit 1, added slide, revised sentence, manual edit 2, "monthly" sentence, and comment. Every earlier change was kept, apart from the sentence that was meant to change. **Overwrite test: passed.** The operator confirmed that the bot detected manual edit 2 and refused the first "monthly" edit, and that they approved the edit only after that. The history matches: "monthly" was saved after manual edit 2, which was kept. **The history alone does not show** the refusal (the operator saw it), how it looked in PowerPoint, or which changes the bot made: every version has the same editor |
| Second failed live run on the test deck, reported 2026-11-29 (`Invalid request`, then `Deck changed` three times) | **Failed, with no approval card, so nothing was saved.** Three read-only checks found that the deck had not changed. With made-up data, `gemma-4-31b-it` caused both errors: in 2 of 4 tries it escaped the eTag incorrectly, and in the other 2 it sent an unused `slideId`. The edit tool now uses `deckVersion`, separate errors, and ignores that field. `add_pptx_comments` had the same eTag problem (1 of 6 tries) and now uses `deckVersion` too. See the live demo after the fixes |
| That trimmed copy after the fix, **offline** | Passed: the slide was added using `Title and Content`. A second trimmed copy that kept `2_Title and Content` also passed. PowerPoint opened both through automation, and the source stayed on one line. Adding a slide was later tested live, using `2_Title and Content`. The `Title and Content` fallback has only been tested offline |
| First live editing demo through OTCR Bot (demo steps 1–7), local CMS, 2026-11-29, before the failed run | **Not confirmed.** The operator reported that the title fill, manual edit, added slide, revised slide, overwrite protection and final PowerPoint check worked, but kept no logs, versions or screenshots. A later read-only check of the current test deck (created 9:40 PM, before that report) found the placeholder title, no added slide or revised sentence, and two OneDrive versions: 9:40 PM, and 10:52 PM, after the report. The current deck contains the manual-edit text. The report may have been about another deck or only some steps. **Do not count this as a pass** |
| Live access check with a user who cannot edit, (demo step 8) | **Not confirmed.** Covered by automated tests. Flag off: see the 2026-12-02 row below |
| **After merging #201**, 2026-12-02, 3:45–4:13 AM CST, local CMS (signed in), live 5-slide test deck in OneDrive for Business. A read-only script recorded the deck's eTag, SHA-256, comment count and OneDrive version count every 20 seconds (69 readings) | See the next five rows. Every change below matches one action, and the eTag never moved during a read |
| Review queue: Basic review, then **Post** (the review job passes its stored `etag`) | **Passed.** One upload: eTag 39 → 40, comments 1 → 6, versions 23 → 24 |
| Review queue: review completed, deck **edited and saved in PowerPoint**, then **Post** | **Passed.** The panel showed "The deck changed during review" and **Review latest version**. The deck stayed at eTag 42 / 6 comments / 25 versions (the manual save) with no upload. **Review latest version** then read the edited deck, and its Post added 6 comments (eTag 43, versions 26) |
| Chat: read, prepare one comment, approve the card (`deckVersion`) | **Passed.** eTag 43 → 44, comments 12 → 13 |
| Chat: card prepared, deck **edited and saved in PowerPoint**, then **Post** | **Passed.** The deck stayed at eTag 46 / 13 comments / 28 versions (the manual save) with no upload. The bot said the deck had changed, read it again and prepared a new card. Approving that card added exactly one comment (eTag 47, comments 14, versions 29) |
| Flag off (`AGENTIC_CMS_ENABLED=false`, backend restarted) | **Passed.** Without a sign-in, every `/agentic-cms` route tried (status, PowerPoint preview, review queue, MCP, chat) returned 404. Signed in, the operator confirmed that the navbar link and OTCR Bot were gone, `/agentic-cms` showed the "not enabled" message, and Deliverables still worked. The deck was unchanged afterwards (eTag 47, last modified before the restart). Denied-user and hidden-slide checks were **not run live**; they are covered by automated tests |
| **CMS preview**, 2026-11-30, with the live test deck | Passed, using the real backend preview service and the iframe settings from `DeckPreview.tsx` in a signed-out headless browser. The bot's existing Microsoft permissions were enough. Slide 1 loaded at desktop and phone sizes, the next button showed the slide the bot added, and creating links did not change the deck. The iframe settings used for Google Docs do **not** work because they block forms |
| CMS preview: automated tests | Passed: flag, sign-in, pilot, role and draft checks; changes while a link is being created; error messages and logs never include the link; and, in the browser tests, reloading, errors and switching decks. Microsoft is simulated in these tests |
| CMS preview on the signed-in Documents tab, 2026-11-30 | **The operator reported that the preview appeared and worked.** Results for the full preview test have not been recorded |
| CMS preview: **no recorded result** | A live reload after a bot edit, blocked downloads, the exact expiry time, other browsers, large decks, and decks owned by another account |
| File sharing levels, other account types, locking and co-authoring | **Not tested** |

## Limits

- **25 MB per deck.** A finished 47 MB OTCR deck was refused. A higher limit needs memory testing and
  longer timeouts (currently 30 seconds). Decks can have up to 200 slides.
- Only text boxes and placeholders can be edited, including those in groups. Edit tables, charts,
  SmartArt, images and speaker notes in PowerPoint. Macro-enabled and signed decks are refused.
- The limits on text length reduce overflow but cannot rule it out. Check new slides in PowerPoint.
- OTCR slides often have **typed page numbers**. Adding a slide does not update them, so they can
  disagree with the new slide's automatic number.
- Most shapes in OTCR decks lack the IDs needed to anchor a comment, so those comments attach to the
  whole slide. Shapes the bot adds have them.
- The bot cannot create decks or CMS submissions, or delete, move or duplicate slides.
- Reads, approvals and write locks are in memory, per backend process. After a restart, read the deck
  again. `If-Match` is the only protection between processes.
- If the browser disconnects or the flag is turned off during an upload, the edit may still be saved
  and the result may not reach the user. Check the deck before trying again.
- `edit_pptx` is not available over MCP, which has no approval card.

This work also fixed a bug: decks that use PowerPoint **sections** could not be read at all, even for
review. New slides join the section of the slide they follow.

## Handoff

**Group 1 — merged with `group1/review-integration` (#201).** Slides hidden in PowerPoint or marked
`[HIDDEN]`, `[CONFIDENTIAL]` or `[PROPRIETARY]` are withheld from the bot by one shared rule,
`pptx/pptx-withheld.ts`. `fetch_pptx_content` lists them in `withheldSlides`, using the whole deck,
not just the returned page. `PptxEditService` refuses to revise them with `SLIDE_WITHHELD` before it
builds the edit, so a guessed `before` cannot confirm hidden text and no card shows it. A new slide may
still follow a withheld one.

The review jobs call `add_pptx_comments.run()` directly with the `etag` they stored from the read, and
`get_pptx_slide_images.run()` with `expectedSnapshot`. OTCR Bot sends `deckVersion` for both. The
compiler and the mocked review-job tests would not notice if the direct path stopped working, so the
read still returns `eTag` and `textHash`, `run()` still accepts them, and the outcome names have not
changed. Keep this until the jobs switch to `deckVersion`.

**Group 3.** A finding needs a full-sentence title, 1–6 short paragraphs, and a real source. Please
recommend which slide format suits each kind of finding, to replace the placeholder format.

**UI owners and Satya.** The Documents tab now lists Google Docs and PowerPoint files. Most of the new UI
is in `DeckPreview.tsx`, with smaller changes to `DocumentsPanel.tsx` and `documents.ts`. `previewSubmissions`
replaces `docSubmissions`. `isDocEdit` now includes `edit_pptx`, so both previews reload after either kind
of edit. The Google Docs preview and its iframe settings have not changed. `lib/api.ts` skips the cache
clear after a preview request, because creating a link does not change CMS data. Edits still use the
existing approval card.

**Satya.** The Google Docs services now call the shared access check. Who can do what has not changed.

**Isaiah.** Please review the new external write tool, the shared access check, and the preview's
[security points](#the-cms-preview). Creating a preview link does not edit the deck, but it gives anyone
with the link temporary access to view it.

[preview]: https://learn.microsoft.com/en-us/graph/api/driveitem-preview?view=graph-rest-1.0
[link]: https://learn.microsoft.com/en-us/graph/api/driveitem-createlink?view=graph-rest-1.0
[upload]: https://learn.microsoft.com/en-us/graph/api/driveitem-put-content?view=graph-rest-1.0
[review]: https://support.microsoft.com/en-us/onedrive/sharepoint/manage-sharing-and-permissions-in-onedrive-and-sharepoint
[wopi]: https://learn.microsoft.com/en-us/microsoft-365/cloud-storage-partner-program/online/overview
