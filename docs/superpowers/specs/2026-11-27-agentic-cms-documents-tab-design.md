# Agentic CMS Documents tab (short design)

Approved by Satya, 2026-11-27.

## Why
Satya wants to test Google Docs editing end to end inside the real CMS, not a separate demo page:
open the Agentic CMS from the navbar, see the submitted Doc, ask OTCR Bot for an edit, approve it,
and watch the Doc change.

## Goals
- A navbar item **Agentic CMS** that appears only when the backend says the feature is on for the
  signed-in user, and disappears when it turns off.
- A **Documents** tab on `/agentic-cms`, beside Project Context and Client Call Notes: pick a
  deliverable, then one of its Google Doc submissions, and see the Doc embedded.
- The embedded Doc reloads after an approved `edit_google_doc` succeeds.

## Non-goals and anti-goals
- No new backend endpoint, no AI call from this tab, no browser-side flag or bypass.
- No editing inside the frame; edits go through the bot and its approval card.
- Must not change what existing CMS pages show when the flag is off (no nav item, no tab, no request).

## Constraints
- The frontend boundary check allows importing the feature only through the gate
  (`components/AgenticCmsFeature.tsx`, CODEOWNED by Isaiah). The navbar must not import the feature.
- Submissions come from the existing `GET /deliverables?projectId=…`, so CMS permissions apply as they
  do on the Deliverables page.
- The frame shows the Doc with the viewer's own Google session, not the bot's access. A viewer without
  access sees Google's "Request access"; browsers that block third-party cookies may show sign-in.

## Approaches
1. **Portal (chosen).** The navbar renders an empty mount point. The feature module, which mounts
   only when the backend permits it, portals the nav link into it, the same way it already portals the
   page into `#agentic-cms-root`. Neither the gate file nor the boundary rule changes.
2. Lift the flag into a React context shared by the gate and the navbar. Changes the CODEOWNED gate
   file and exposes the flag state outside the feature.
3. Put the Doc on the Deliverables page. Spreads Agentic CMS UI into a core page, which the flag-off
   rule makes harder to keep clean.

## Design
- `AppNavbar.tsx`: an empty `<span id="agentic-cms-nav" />` at the end of the nav row.
- `features/agentic-cms/NavLink.tsx`: portals a link styled like the other nav items (active on
  `/agentic-cms`), watching for the mount point the way `index.tsx` does.
- `features/agentic-cms/DocumentsPanel.tsx`: deliverable and submission selects (only submissions whose
  link parses as a Google Doc, newest first), an iframe of `https://docs.google.com/document/d/<id>/preview`
  (plus `?tab=` when the link has one), and an "Open in Google Docs" link. Reloads the frame on a
  `agentic-cms:doc-edited` window event.
- `OtcrBot.tsx`: remembers each tool's name from `tool_start`; on `tool_end` ok for `edit_google_doc`,
  dispatches `agentic-cms:doc-edited`. Takes the Documents tab's selected deliverable as `deliverableId`
  (my call: the bot then knows which deliverable you mean).
- The approve button sends "Post the approved comments." for every card; for an edit card it should
  say "Make the approved edit." (my call; the backend ignores the wording, but the transcript reads wrong).

## Left to the builder
Styling details, empty/error states, and tests in the existing frontend test style.
