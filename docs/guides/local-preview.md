---
title: Local preview on your own machine
summary: What a project provides so any version can be previewed on a preview machine, and what happens when something is missing.
---
A preview machine runs each version of a project (a task's branch) next to your browser. It works the same for every project. The project only has to say how it starts.

1. Add `.openpocket/dev.sh` to the repository's **default branch**. It is a bash script, run in the version's folder.
2. Serve the app on `PORT` (host `HOST`, always `127.0.0.1`). A second process, if you need one, can use `OPENPOCKET_API_PORT`.
3. If the app has a database, read it from `DATABASE_URL`. Without Neon or a preview database server, the machine makes one itself: a throwaway local Postgres (install it once with `brew install postgresql@16`). It loads `db/schema.sql` (or the file named in `.openpocket/project.json`), runs your seed command, and only then starts the version. Declare it with `"database": { "schema": "db/schema.sql", "seed": "npm run seed" }` in `.openpocket/project.json`; `"database": false` says none. A project with no database never gets one (and no `DATABASE_URL`).
4. Also set for you: `OPENPOCKET_PREVIEW_TASK` (the task number), `APP_ENV=preview`, and the project's preview-only secrets.

**What the machine does when something is missing**

- A version with no `.openpocket/dev.sh` of its own (its branch is older than the script) runs the one from the default branch. It is copied in when the version starts and never committed.
- Still none: it runs the `dev` (or `start`) script of `package.json`.
- Still none: the version fails with a message that names what is missing and where it goes (`.openpocket/dev.sh` on the default branch).
- A version folder that is not a valid git checkout is deleted and cloned again by itself.
- If the database cannot be made (for example Postgres is not installed on the machine), the version says so in plain words, with the install command, instead of crashing on a missing variable.
- The local database is thrown away when the version is evicted or its task ends, and made again when the schema or the seed changes.

**Check it worked:** open the project's preview address and pick a version. It shows "Starting", then the app.

**If it did not work**

- The page and the "The preview could not start" dialog show the last 30 lines of the preview's log. Press **Copy log** to paste it into a chat or a task.
- The full log is on the machine at `~/.openpocket/preview/<owner__repo>/<task id>.log`.
- If the change needs no preview (a text change, a plan), choose **Approve without preview** in the dialog. It is recorded in the task's History and never happens by itself.
- Other choices: **Build the preview on GitHub instead**, **Keep trying on the machine**, **Decide later**.
