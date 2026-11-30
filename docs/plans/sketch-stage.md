# Sketch stage before tasks

Status: plan only (task #246). Nothing here is built. It is written for OpenPocket (the open-source
release); the first app is just the first instance that uses it.

## Problem

A design tweak today costs a whole coding task: dispatch a GitHub Actions run, merge main, code, run
checks, open a PR, deploy a preview. That is minutes to tens of minutes and a full session of
subscription time for something the owner could judge in seconds ("make the handle longer",
"put the total above the button"). The owner wants to *look and react* first, and only pay for a
real task once a direction is chosen.

## Idea in one paragraph

Add a **sketch** stage that lives in the conversation (voice or chat over MCP), before any task.
The agent makes quick, throwaway, always-visual previews; the owner reacts; they iterate. Nothing
touches the repo while iterating. When the owner likes one version, **only that version** is saved
as a draft in the repo (a drafts area on a drafts branch) and handed to **one** normal task that
makes it real: integrates it, tests it, previews it, deploys it. Sketches are not tasks and never
deploy.

Not for changes that are mostly wiring across many files. The agent should say so and start a
normal task instead (see "When not to sketch").

## Principles

- **Previews are always visual, never code.** A sketch result is a PNG, a GLB or a rendered HTML
  page opened in a browser. Code is never offered as the thing to look at (same rule as the `cad`
  preview type, `cad.ts`).
- **Throwaway by default.** A sketch costs nothing to abandon. Only an explicit "keep this" writes
  to the repo.
- **One task per kept sketch.** The task is a normal change task; the draft is its brief's
  starting point, not a shortcut around checks, preview or deploy.
- **Lives in OpenPocket, not in a project.** Tools, storage and board are OpenPocket features;
  per-project config only selects which kinds apply and how rendering is done.
- **Fast or not at all.** Target: first visual in under 30 s for UI, under 60 s for CAD; a revision
  in under 20 s. If a kind can't meet that, it is not offered.

## Sketch kinds and MCP tools

One session object (a *sketch*) with a kind, and a small shared tool set plus per-kind create
tools. Names follow the existing MCP style (`start_task`, `task_status`, ...).

### Shared tools

| Tool | What it does |
|---|---|
| `start_sketch` | `{project, kind: cad|ui|copy, title, brief}` creates a sketch, makes version 1 and returns a link to look at. |
| `revise_sketch` | `{sketch_id, instruction}` makes the next version from the last one plus the owner's reaction. Versions are kept in order so "go back to the second one" works. |
| `show_sketch` | `{sketch_id, version?}` returns the viewing link (and for voice, one sentence describing it). |
| `keep_sketch` | `{sketch_id, version}` saves that version as the draft (see Storage). Nothing else is saved. |
| `make_sketch_real` | `{sketch_id, brief?}` keeps (if not yet kept) and starts ONE task from the draft. Returns the task. |
| `discard_sketch` | Deletes the sketch and its versions. |
| `list_sketches` | Open and kept sketches, optionally per project. |

Voice rule from CLAUDE.md applies: every reply leads with one plain sentence that reads well aloud.

### CAD

- Engine: the **external CAD render connector** (CadQuery rendered to PNG/GLB, under a minute). The agent
  writes a standalone CadQuery script; the connector renders four views (iso, front, top, side) and a GLB.
- Limitation to design around: the connector's sandbox **cannot import repo modules**. So a CAD sketch
  is a standalone script. Where the real part depends on shared repo geometry (e.g. mating dimensions),
  the agent copies the needed constants into the sketch as parameters at the top of the script and says
  so. The follow-up task is what wires it into the shared CAD files (`make_sketch_real` brief says
  this explicitly).
- Preview: the PNGs inline and the GLB in OpenPocket's existing 3D viewer (the `cad` preview type
  already does this for tasks).
- Draft saved: the script plus the last renders.
- OpenPocket does not call the CAD connector itself in the first version; the agent in the conversation does, and
  hands the resulting files to `keep_sketch`. Whether OpenPocket should call it directly is Q3.

### UI screens

- Engine: the agent writes a **single self-contained HTML file** (inline CSS and a little JS, no build,
  no network, fake data) of one page or one flow ("ordering flow in three screens", clickable).
- Viewing: OpenPocket serves it from a sandboxed route (`/sketch/<id>/<version>`, a random
  unguessable id, `Content-Security-Policy` that blocks network and scripts from outside, iframe
  `sandbox`). Opens on the phone with no install. Cached screenshot (PNG) generated for the
  conversation and the board.
- Style: the agent reads the project's design tokens (colours, fonts, spacing) from the repo with
  `read_file` so the mock looks like the app, but it never imports app code.
- Draft saved: the HTML file plus a PNG screenshot per screen.

### Copy and docs

- Engine: the draft text itself, rendered as a **styled page** (rendered markdown, in context where
  it applies, e.g. the button text shown on a mock button) rather than a raw diff.
- Viewing: same sandboxed route; side-by-side "before / after" when an existing file is being changed.
- Draft saved: the markdown/text file at the target path hint.

### When not to sketch

If the request touches more than about three files, needs a database change, a pipeline change or
real data, the agent answers "that is mostly wiring, I'll start a task instead" and uses `start_task`.
This is guidance in the tool descriptions plus a cheap check in `start_sketch` (the brief is
classified; `kindpredict.ts` is a model for this).

## Storage and linking

### Where sketches live while iterating

OpenPocket's Postgres, two new additive tables (schema stays `IF NOT EXISTS`):

- `sketches`: id, project, kind, title, state (`open`, `kept`, `made_real`, `discarded`), current
  version, kept version, `task_id` (null until made real), timestamps, owner.
- `sketch_versions`: sketch id, version number, instruction that produced it, source text
  (HTML / CadQuery / markdown), artifact references (PNG, GLB), created at.

Binary artifacts (PNG, GLB) go in object storage (a bucket OpenPocket already has access to via
Cloud Run's account; Q4 asks whether to use the database instead) with a cleanup: unkept sketches
and their artifacts are deleted 3 days after the last activity; versions other than the kept one
are deleted 7 days after keeping.

### Where the kept draft goes in the repo

- A **drafts area**, `drafts/<sketch-id>-<slug>/`, holding the source, the artifacts and a small
  `SKETCH.md` (what the owner asked for, which version, assumptions such as copied CAD constants,
  target files it should end up in).
- On a **drafts branch**, `drafts/<sketch-id>-<slug>`, from `main`. Not `wip/*`-style hidden
  magic: it is a normal branch deploying nowhere (the branch rules say only `main`, `staging` and
  `feat/*` deploy; `drafts/*` is added to the "deploys nowhere" list next to `wip/*`, and the
  app template's `deploy` workflow ignores it).
- Written by OpenPocket through the GitHub API (it already writes plan answers to a task's branch),
  so keeping a sketch needs no coding session and no Actions minutes.

### How a task links to its draft

- `tasks.sketch_id` (nullable) and `sketches.task_id` point to each other.
- `make_sketch_real` creates the task's feature branch `feat/<name>` **from the drafts branch**
  (the same mechanism as `after_ready` dependencies using the workflow's `base` input), so the draft
  files are already in the tree. The brief starts with the owner's intent, the final version number,
  and the instruction: "integrate the draft in `drafts/...` into the real code, wire it into shared
  files, add tests, remove the drafts folder in your commits".
- The task's History start round records the sketch (title, kept version, thumbnail).
- The PR deletes `drafts/<id>-<slug>/` so main never gets draft folders; if a sketch is kept and
  never made real, the branch is deleted 30 days later (Q6).

## Sketch becomes a task ("make this real")

1. Owner says "make this real" or taps the button on the sketch card.
2. OpenPocket keeps the chosen version if needed and creates the drafts branch.
3. It calls the existing `start_task` path with: the draft as the base branch, a brief generated
   from `SKETCH.md` plus any extra the owner said, `task_type: change`, and the project's normal
   rules (`cadRules()` for CAD, so renders in assembly context are still produced).
4. From then on it is an ordinary task: checks, PR preview, Deploy to prod with codes and
   approvals. Nothing about the production safety rules changes.
5. The sketch moves to `made_real` and links to the task; the task links back.

One task can take several kept sketches (Q7, in the first build): `make_sketch_real` takes a list,
the agent links the drafts into one drafts branch and writes one brief.

## Cost and speed versus a full task

| | Sketch | Full task |
|---|---|---|
| Time to first visual | 10-30 s (UI/copy), 30-60 s (CAD) | 5-20 min (dispatch, run, PR, preview deploy) |
| Revision | 10-20 s | another full run |
| Runs on | The conversation's model, one tool call, no Actions | `claude-code-action` in GitHub Actions on the subscription |
| Touches repo | Only on keep (one commit on a drafts branch) | Branch, PR, CI, preview service |
| Cloud cost | Almost none (PNG/HTML storage) | Cloud Run preview build and service |
| Failure cost | Discard | Failed run to diagnose |

Expected effect: three to six sketch rounds replace one to three throwaway tasks. The sketch is
not free in model time (each revision is a model call), so the plan keeps a per-project soft cap
(10 versions per sketch) and shows the count (Q8).

## How it shows on the board

- A sketch is **not a task**: it does not get a task number, notifications, a History round or
  a deploy button.
- New **Sketches** area on the board, beside Backlog, listed above the task tabs as small cards: a
  thumbnail (always an image), title, project, kind icon, version number, state. Tapping opens the
  viewer with versions as a strip and the buttons **Revise** (text box), **Keep**, **Make this
  real**, **Discard**.
- A kept sketch stays there as "Kept" until made real; once made real, the card disappears and the
  linked task card shows the thumbnail and a "From sketch" line.
- Sketches never appear in the Needs action count and never send ntfy pushes. Exception: a long
  render failing shows a plain error in the conversation, not the board.
- The same Project and search filters apply.
- Archive: sketches have no archive; they expire (see Storage).

## Security and safety

- Sketch HTML is untrusted model output: served from a separate origin or sandboxed iframe with a
  strict CSP, no cookies, no network. The viewer URL is unguessable and expires.
- Secrets and real data never go into a sketch; the agent uses fake data. Redaction (`redact.ts`)
  runs over stored source.
- No sketch can deploy; the only bridge to production is the existing task path.
- Project must be onboarded for the kind; `OPENPOCKET_ENV` non-production rules (no GitHub writes)
  apply to keeping.

## Open source release notes

- No project-specific names; kinds are configured per project (`projects.sketch_kinds`).
- The rendering engine for CAD is pluggable: "external connector (external)", "local CadQuery in a
  container" later. The first build assumes the agent has the connector.
- Docs: `docs/sketches.md` for users, next to `docs/task-types.md`.

## Suggested tasks

1. Sketch storage: tables `sketches` and `sketch_versions`, service functions, expiry sweep, plus MCP `start_sketch`, `revise_sketch`, `show_sketch`, `list_sketches`, `discard_sketch`.
2. Sketch viewer: sandboxed route that serves HTML and image/GLB versions on the phone with the version strip and screenshot generation (after 1)
3. UI and copy sketches: tool guidance, design-token reading, before/after copy view, "mostly wiring" check (after 2)
4. CAD sketches: store CAD renders and GLB as versions and show them in the existing 3D viewer (after 2)
5. Keep a sketch: `keep_sketch` writes `drafts/<id>-<slug>/` on a `drafts/*` branch through the GitHub API, and `drafts/*` deploys nowhere (after 1)
6. Make this real: `make_sketch_real`, task from the drafts branch, `tasks.sketch_id`, brief from `SKETCH.md`, History start round (after 3, 4, 5)
7. Board: Sketches area with thumbnail cards, buttons, "From sketch" line on the task card, UI check screenshots (after 6)
8. Onboarding and docs: per-project sketch kinds, app CLAUDE.md block rules for drafts, template workflow ignores `drafts/*`, `docs/sketches.md` (after 5)

## Open questions

### Q1. Should a sketch be a separate object from a task, with its own board area and no task number?
Context: Making sketches tasks would reuse everything but adds numbers, notifications and noise for throwaway work.
Assumed: Yes, separate object, own Sketches area, no number, no notifications.
Answer: Yes, separate object, own Sketches area, no number, no notifications. Sketches happen in the conversation (no cloud run, branch, PR or checks); only the kept one becomes a real task.

### Q2. Which sketch kinds ship first?
Context: Each kind needs its own viewing path; CAD depends on the CAD connector, UI is the cheapest and most useful.
Assumed: UI screens first, then CAD, then copy and docs.
Answer: CAD first (full tasks keep getting CAD layouts wrong, e.g. an earlier CAD task), then UI screens, then copy and docs. Order is build order only; all kinds end up available.

### Q3. Should OpenPocket call the external CAD render connector itself, or should the agent in the conversation call it and pass the files in?
Context: Calling it ourselves makes sketches work from any client and cuts steps; relying on the agent is far less to build.
Assumed: The agent calls it; OpenPocket only stores the files. Revisit after the first CAD sketches.
Answer: OpenPocket's server calls the CAD renderer itself, so it works straight away with nothing extra for people to set up. Speed is about the same either way.

### Q4. Where should sketch images and GLB files be stored while iterating?
Context: The database is simplest but bloats; a bucket is cleaner but is new infrastructure and cost.
Assumed: A Cloud Storage bucket, with expiry rules, and sources in Postgres.
Answer: A Cloud Storage bucket, with expiry rules, and sources in Postgres.

### Q5. Is `drafts/<id>-<slug>/` on a `drafts/*` branch the right place for kept sketches?
Context: It must not deploy and must not pollute main; the alternative is a separate drafts repo or a PR-less branch per project only.
Assumed: Yes, a folder on a `drafts/*` branch, removed by the task's PR.
Answer: Yes, a folder on a `drafts/*` branch, removed by the task's PR.

### Q6. How long should unkept sketches and kept-but-unused drafts live?
Context: Short expiry keeps storage and branches clean; too short loses an idea the owner meant to come back to.
Assumed: Unkept: 3 days after last activity. Kept but not made real: 30 days, then the branch is deleted (the owner is told first).
Answer: Unkept: 3 days after last activity. Kept but not made real: 30 days, then the branch is deleted (the owner is told first). A sketch is kept when the owner says anything meaning "keep this one" (not exact words); the agent asks if it's unclear.

### Q7. Should "make these two sketches real together" be supported in the first build?
Context: It is useful for a screen plus its copy, but needs merging drafts and complicates the link between task and sketch.
Assumed: No, one sketch per task at first.
Answer: Yes, from the start. One task can take several kept sketches; the agent links the drafts and writes one brief.

### Q8. Should there be a cap on sketch versions per sketch or per day?
Context: Each revision is a model call; a soft cap prevents runaway loops and cost.
Assumed: Soft cap of 20 versions per sketch; the agent asks before going past it.
Answer: Soft cap of 10 versions per sketch; the agent asks before going past it.

### Q9. How strict should the "this is mostly wiring, start a task instead" rule be?
Context: A refusal that is too eager blocks useful sketches; too loose wastes time on things a sketch can't show.
Assumed: Advise only: the agent recommends a task but starts the sketch if the owner insists.
Answer: Advice only: the agent suggests a task but still sketches if the owner insists.

### Q10. Should sketches be allowed to read the project's real design tokens and components, and how much?
Context: Looking like the app makes reactions meaningful, but reading the repo costs time and risks leaking code details into the mock.
Assumed: Yes, read colours, fonts and spacing only (via `read_file`); never copy component code.
Answer: Sketches may read the project's design tokens only (colours, fonts, spacing, corner radius) via `read_file`; never read or copy component code.
