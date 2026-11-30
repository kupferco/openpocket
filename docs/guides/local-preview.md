---
title: Local preview on your own machine
summary: What a project provides so any version can be previewed on a preview machine, and what happens when something is missing.
---
A preview machine runs each version of a project (a task's branch) next to your browser. It works the same for every project. The project only has to say how it starts.

1. Add `.openpocket/dev.sh` to the repository's **default branch**. It is a bash script, run in the version's folder.
2. Serve the app on `PORT` (host `HOST`, always `127.0.0.1`). A second process, if you need one, can use `OPENPOCKET_API_PORT`.
3. If the app has a database, read it from `DATABASE_URL`. OpenPocket makes the preview database first (the shared preview copy, or the task's own copy for a database task) and only then starts the version. A project with no database never gets one.
4. Also set for you: `OPENPOCKET_PREVIEW_TASK` (the task number), `APP_ENV=preview`, and the project's preview-only secrets.

**What the machine does when something is missing**

- A version with no `.openpocket/dev.sh` of its own (its branch is older than the script) runs the one from the default branch. It is copied in when the version starts and never committed.
- Still none: it runs the `dev` (or `start`) script of `package.json`.
- Still none: the version fails with a message that names what is missing and where it goes (`.openpocket/dev.sh` on the default branch).
- A version folder that is not a valid git checkout is deleted and cloned again by itself.
- If `DATABASE_URL` is needed and the database cannot be made, the version says so in plain words instead of crashing on a missing variable.

**Check it worked:** open the project's preview address and pick a version. It shows "Starting", then the app.

**If it did not work**

- The page and the "The preview could not start" dialog show the last 30 lines of the preview's log. Press **Copy log** to paste it into a chat or a task.
- The full log is on the machine at `~/.openpocket/preview/<owner__repo>/<task id>.log`.
- If the change needs no preview (a text change, a plan), choose **Approve without preview** in the dialog. It is recorded in the task's History and never happens by itself.
- Other choices: **Build the preview on GitHub instead**, **Keep trying on the machine**, **Decide later**.
