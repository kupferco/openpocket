# Design brief: board and list with stages (task 540)

Target design: the sketch "Board columns and card chips" (version 8). Built as the real Tasks screen; the old `/mock/stages` mock is gone.

## Board
- Active columns, in order: Needs action, Coding, Checking, Previewing, To staging, Going live, Awaiting, Paused. Eight equal columns fit one desktop screen, no sideways scroll.
- The stage comes from `status.activity.key` (agent, checks, preview) and the status key (staging, deploying) in `apps/api/src/status.ts`; `viewOf` in `apps/web/src/tasks.ts` maps it. No second engine.
- A task never sits in Needs action while checks or tests run: it is in Checking. Approving then says "Tests running, deploy waits".
- To staging holds a task on staging while its pipeline still runs; once staging is up and the owner must approve going live, it is Needs action.

## Views
- Board and List are underlined tabs. Active / Backlog / Live / Archive is a segmented switch on the same line.
- Backlog, Live and Archive are lists: List is selected, Board stays in place, greyed and disabled.
- No Tasks/History pair on the main screen. History for Live and Archive is the existing History in Admin (link under the list, and "View history" on a task).
- Project and Type filters are in the top bar next to "Tasks" and apply to board cards, column counts and list rows.
- List is a table (Task, Project, Stage, Where, Type, Links) with a stage filter row.

## Chips (`cardChips` in `status.ts`)
- A card shows only: where it runs (`Agent: Demo Mac`, `Agent: GitHub`, `Actions: GitHub`, opening the agent log or the Actions run), the ticket type (not a link), and link chips (Preview, Review).
- No stage chip, no status sentence, risk only when the owner has to decide. No link, no chip.
- No Pause or Stop on cards. Pause lives in the task view.

## Pause and Stop
- Pause stops the coding run mid-way (the GitHub run is cancelled or the machine job is stopped); work already pushed stays on the branch and Continue picks it up.
- Checks, preview and deploy runs belong to the app's own pipeline; OpenPocket cannot cancel them. The task view says so.

## Phone
- One column at a time, chosen from one swipeable row of stage tabs with counts. "New task" is a small plus button in the top bar. The list becomes compact rows with a swipeable stage filter.
