# Inline screenshots on task cards

Planning task #252. No code in this round.

## Goal

For tasks that change something you look at in a browser, the card and task page show a strip of
screenshots (phone and desktop, light and dark where it matters, key states) that open full size.
You can review static screens without opening the preview. The preview link stays for anything
interactive. Task 209 (Stable task list order) showed this works: its screenshots were the
quickest way to review it.

## What exists already

- `media.ts` (`detectMedia`, `mediaLinks`) already finds changed `.png` files in a PR (max 20) and
  OpenPocket serves them from the task branch with its own GitHub access (`/api/tasks/:id/file`,
  cache-busted with `v=<rev>`). Nothing public, no token in a URL. Built for CAD renders (task 243).
- `cad.ts` `cadRules()` adds a rules block to the brief of every CAD task asking for renders.
  Screenshots can use the same mechanism: a rules block, then PNGs committed on the branch.
- `scripts/ui-check.mjs` already drives Chromium (Playwright) at phone and desktop width, light and
  dark, and writes `docs/screenshots/`. It is the model for what a project's capture script does.
- `changetype.ts` already says which tasks are "app" changes; `projects.has_preview` and
  `preview_kind` say whether a project has a preview.

So the first version needs almost no new server code: the session commits PNGs, OpenPocket shows them.

## Design

### 1. Which pages and states to capture

Each project declares them in a file in its repo, `.openpocket/screenshots.json`, written by
onboarding (a starter version) and kept by the session like any other code:

```json
{
  "command": "npm run screenshots",
  "viewports": ["phone", "desktop"],
  "themes": ["light", "dark"],
  "pages": [
    { "name": "tasks", "path": "/", "states": ["collapsed", "expanded"] }
  ]
}
```

- The repo's own script (Playwright, like `ui:check`) does the capturing; OpenPocket does not
  run a browser. The JSON is the contract: names, routes, viewports, themes.
- The brief tells the session: run the script for the pages the change touched (all if unsure),
  and add a page or state to the file when the change introduces a new screen.
- Projects without a file get one proposed by a first "set up screenshots" task (one per project).
  Until then the session captures what it can with Playwright and says so.
- Only `app` change type tasks (and database changes with UI) get the rule. Repo-only and pipeline
  tasks never do, so "code never counts as a preview" keeps working.

### 2. Where images are stored

Options:

- **A. Committed on the task branch** under `docs/screenshots/task-<n>/` (recommended first
  version). Reuses `media.ts` and file serving, needs no new storage or secrets, shows in the PR
  files view too. Cost: PNGs enter git history and reach `main` on merge.
- **B. Workflow artifact**, uploaded by the run and read by OpenPocket. Keeps the repo clean, but
  artifacts expire (90 days default), need a download API and don't show in the PR.
- **C. Object storage** (a bucket). Cleanest long term, but new infrastructure, cost and a secret.

Plan: start with A, with a limit (at most 24 images, PNG compressed, around 300 KB each) and a
cleanup: the session deletes `docs/screenshots/task-<n>/` before merge is NOT possible (the owner
merges), so instead a small step in the deploy/merge path removes the folder from `main` in a
follow-up commit, or the images live on a separate orphan branch `openpocket-screenshots` (option A2,
see Q2). That keeps `main` free of binary growth.

### 3. Before / after comparison

- **After** is the task branch's capture.
- **Before** is the same capture on `main`. Cheapest way: the workflow runs the project's screenshot
  command on `main` once, in a throwaway checkout, before the session starts, writing to a
  `before/` folder. The session's run then writes `after/`. Same names, so pairs match by file name.
- The card shows pairs as a toggle (Before / After) first; a side-by-side or slider can come later.
- Pixel diff highlighting is a nice extra, not part of the first version (see tools below).
- A before shot is only taken for pages that exist on `main`; a new page shows "New" instead.

### 4. Mobile layout of the strip

- Task card: a single row of fixed-height thumbnails (about 72 px), horizontally scrollable with
  snap, never wrapping, at most 4 visible plus "+n more". Labelled by name and viewport on long press / in the viewer.
- Task page: the full strip grouped by page, with filter chips for Phone / Desktop and Light / Dark
  (default: phone + current theme).
- Tap opens a full-size viewer (same pattern as the 3D `/viewer`): swipe between images, pinch
  zoom, Before / After toggle, close returns to the card. Images are lazy-loaded and use
  the existing `v=<rev>` cache busting.
- Cards with no screenshots show nothing extra (no empty strip). A UI task without screenshots
  shows a small "No screenshots" note with the reason from the session, like "No preview yet".

### 5. Existing visual testing tool or build our own?

| Tool | Fits? |
| --- | --- |
| Playwright `toHaveScreenshot` | Already in use; free; baselines live in the repo; diff built in. Good for the capture and the diff. |
| Percy / Chromatic | Hosted review UI and storage, very good, but paid, send app screens to a third party, and their UI is not ours. |
| Argos / reg-suit | Open source diff and storage on S3/own server; more moving parts than we need now. |
| Lost Pixel / BackstopJS | Config-driven page lists, similar to our JSON; a heavy extra dependency per app. |

Recommendation: capture with plain Playwright (already known to the sessions), keep the
page list in our JSON, show images in OpenPocket's own card. Do not adopt a hosted service now. Revisit
Playwright snapshot diffs only if before/after highlighting proves wanted.

### 6. Per project

- **OpenPocket**: `ui:check` already exists; add the JSON and a `screenshots` script that reuses it.
- **Other apps**: each needs a seeded or logged-in state. Previews
  have a one-tap test login (`previewlogin.ts`), so the capture runs against the local build with
  fake data, never prod data. The payments app needs special care: no real financial data in any image.
  The static site is static, so a plain page list is enough. The chat app's pages are unknown to this plan (see Q5).
- CAD projects keep `cadRules()`; this plan does not touch them.

### 7. Server and web changes

- `onboard.ts`: write the screenshot rules into each app's CLAUDE.md (like `HOOK_RULES`) and the
  brief rule for UI tasks.
- `media.ts`: tell screenshots from CAD renders (folder `docs/screenshots/task-<n>/`, name pattern
  `<page>-<state>-<viewport>-<theme>[-before].png`), expose them as `shots` with metadata.
- Task mapping and `task_status` / `task_details`: counts and links, so voice mode can say
  "6 screenshots, 2 pages changed".
- Web: `ShotStrip` component on the card and task page, `ShotViewer` page.
- History: the round records which screenshots it produced.

## Risks

- Repo growth from PNGs (see storage).
- Secrets or personal data inside screenshots (the payments app, the household app): captured only against seeded data; the rule says so.
- Flaky captures (animations, fonts, time): the script must freeze animations and clock; failures are
  reported, not hidden.
- Session time: a full matrix is 8+ images per page; default to touched pages only.
- Overlap with the CAD media code and the `ui:check` screenshots in plan-task-types.md step 6
  ("screenshots in `ui:check`"). That is the OpenPocket-specific part; this plan generalises it.

## Overlap with other plans

- `docs/plans/plan-task-types.md` (step 6) adds screenshots to `ui:check` for the needs-action ordering.
  This plan builds on it and does not contradict it. See Q6.
- `plan-conflict-strategy.md` and `sketch-stage.md` (on their branches) do not touch screenshots.
  The sketch stage could later reuse the strip for mock-ups; left out here.

## Suggested tasks

1. Screenshot contract and brief rules: `.openpocket/screenshots.json` format, rule block for UI tasks, written by onboarding into each app's CLAUDE.md.
2. Screenshots on the card (after 1): detect screenshots in the PR, `ShotStrip` on card and task page, full-size viewer, MCP counts.
3. Before / after (after 2): capture `main` in the workflow, pair by name, Before / After toggle.
4. OpenPocket screenshots script (after 1): `screenshots` script from `ui:check` and a JSON for this project, the first real user.
5. Roll out to other projects (after 2): one "set up screenshots" task per project (the other apps) with seeded data.
6. Storage clean-up (after 2): keep PNGs off `main` (per Q2).

## Open questions

### Q1. Should every UI task be required to include screenshots, or only when you ask?
Context: Required costs session time and tokens on every UI task; optional means they are often missing.
Assumed: Required for app-type changes, skipped for repo-only and pipeline tasks.
Answer: Required whenever the requested change is visual: screenshots of the specific screens and states the task changed. Skipped for non-visual (repo-only, pipeline) tasks. CAD tasks keep their renders plus the inline GLB 3D viewer, which works very well and is the model to follow.

### Q2. Where should the PNGs live: on the task branch, on a separate screenshots branch, or in a bucket?
Context: On the task branch is simplest but adds binaries to `main` after merge; a separate branch or bucket keeps `main` clean but needs more setup.
Assumed: On the task branch first (option A), then move to a separate `openpocket-screenshots` branch in task 6 if repos grow.
Answer: A Cloud Storage bucket from the start, with expiry, same approach as the sketch stage (task 246). Images only matter during review, so never commit PNGs to the task branch or main; binaries in git history bloat the repo forever. Not the assumed option A.

### Q3. Is a Before / After toggle enough, or do you want a pixel-diff highlight too?
Context: Highlighting is more work and noisy on text changes; the toggle covers most review.
Assumed: Toggle only for now.
Answer: Toggle only for now, no pixel-diff highlight.

### Q4. Is plain Playwright with our own page list fine, instead of a hosted tool like Percy or Chromatic?
Context: Hosted tools give diffs and review for money and send app screens to a third party.
Assumed: Yes, plain Playwright and our own strip.
Answer: Yes, plain Playwright and our own strip. No hosted tool.

### Q5. Which projects should get this first, and are there screens that must never be captured?
Context: the payments app and the household app may show personal or financial data even on previews; the chat app's screens are not described anywhere in this repo.
Assumed: OpenPocket first, then the static site, then the household app; the payments app and the chat app only after you confirm they run on seeded fake data.
Answer: All projects: it is a generic OpenPocket feature, not per-project rollout. Each project just declares its page list. Screenshots are only ever taken from previews running on fake seeded data and test logins, never real accounts or real personal/financial data.

### Q6. Should task 252 take over the screenshots step of the task-types plan?
Context: `plan-task-types.md` step 6 adds screenshots to `ui:check` only for OpenPocket's own list; this plan covers that and more, so the two overlap.
Assumed: Yes, step 6 keeps `ui:check` as is and the new screenshots script (Suggested task 4) replaces it for review use.
Answer: Yes, 252 takes over the screenshots step: one screenshots system; ui:check stays as is for checks.

### Q7. Which variants are the default: phone and desktop, light and dark, all four?
Context: All four doubles the images and session time; phone light and desktop light cover most layout review.
Assumed: Phone and desktop in light; dark only when the change touches colours or themes.
Answer: Per project: each project's screenshots config sets its own variants. The general default is all four: phone and desktop, light and dark.
