# End-to-end signup checklist

Fresh GitHub account (no OpenPocket, no earlier installs), a browser with no OpenPocket cookies, a private test Anthropic key with a small spend limit.
Run `node scripts/e2e-signup.mjs https://app.openpocket.cloud` first (the one instance, `docs/hosted-deployment.md`); it must pass. Write the time next to each step and stop at the first failure.

1. [ ] Landing page: opens, **Sign up** goes to `https://app.openpocket.cloud/signup` (only once `APP_URL` is set, the last switch step); terms and privacy link work.
2. [ ] `/signup`: facts shown (GitHub used to find repos and open PRs; bring your own key). **Continue with GitHub**.
3. [ ] GitHub asks to authorise OpenPocket; back on `/welcome`, step 1 Done, org and default workspace named after the login.
4. [ ] Install the App on **selected repositories**; return to `/welcome`, step 2 Done.
5. [ ] Choose the AI: tick Claude, paste the key; "Key ending …1234 works"; "How do I get this?" opens in a modal. The repo shows the `ANTHROPIC_API_KEY` secret.
6. [ ] Start a project from the starter (private repo created). Progress bar completes; the setup PR is open.
7. [ ] Merge the setup PR; task one "Set up <name>" runs, preview is Ready, tour highlights each step.
8. [ ] Open the preview link; the landing-page demo task shows "Here's your landing page preview".
9. [ ] Approve; "It's live now" with a working `*.vercel.app` link.
10. [ ] Board: only this user's project and tasks are visible; sign out and in again keeps them.
11. [ ] A second fresh account sees none of the first account's data.
12. [ ] Disconnect: delete the account (`delete_my_account`), then confirm the repo secret and the App install are removed.

Record: date, app URL (`https://app.openpocket.cloud`), account, result per step, what broke.
