# Sketch: Feature view with its own task table

Kind: ui (HTML page). Kept version: 13.

## What the owner asked for
Owner idea (30 Nov 2026): the feature window holds the same task table as the Tasks page, pre-filtered to the tasks of that feature, with the same stage chips (Needs action, Coding, Checking, Previewing, ...). Clicking a task in a feature opens the task's own window first, with the feature shown as context. Show the feature page and a task opened from it.

## Last change that made this version
Fix the feature page on mobile: it scrolls sideways when it should not. Make every part of the feature page shrink to the screen width (grid columns, cards, chip row, header pills, preview link, task table) so nothing is wider than the phone.

## Files
- index.html (source)
- SKETCH.md

## Notes
- This is a throwaway sketch, made with fake data and no app code. Integrate it into the real code, wire it into shared files and add tests.
- Remove this drafts folder in your commits; main never keeps drafts.
