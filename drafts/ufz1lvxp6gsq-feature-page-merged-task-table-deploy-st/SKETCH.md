# Sketch: Feature page: merged (task table, deploy status, queue)

Kind: ui (HTML page). Kept version: 8.

## What the owner asked for
Merge of "Feature view with its own task table" (version 13) and "Feature page: deploy status, queue and reorder" (version 5). Base is the feature view: Progress with feature preview and Back / Approve feature, filter chips, task table, Runs with, Project rules. Added: going-out status inside the Live step (waiting its turn, deploying, deploy failed), the header pill, the Release queue with Go first, Checks inside Project rules, and a GitHub status chip in Progress once the feature is approved (yellow dot, GitHub, what it is doing: which checks are running, then deploying now). Moving a task lives in the task window, not on the table rows.

## Last change that made this version
Make Delete feature its own separate card (box) directly under the Tasks in this feature card, in the left column, marked New, instead of a row inside the Tasks card. Same content: one button at a time, chosen by the Delete feature switch. Everything else unchanged.

## Files
- index.html (source)
- SKETCH.md

## Notes
- This is a throwaway sketch, made with fake data and no app code. Integrate it into the real code, wire it into shared files and add tests.
- Remove this drafts folder in your commits; main never keeps drafts.
