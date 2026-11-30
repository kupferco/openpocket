# Diagnosis: Why 502 preview skips landing

- Task: #620
- Title: Why 502 preview skips landing
- Date: 2026-11-29
- Link: https://<your-instance>/?task=620

## Summary
The redirect works: a request to the 502 preview's root with no cookies gets a 302 to the landing page. The owner most likely still has a valid preview session cookie from an earlier test login in that browser, so the server counts them as signed in and serves the app; I am fairly sure, but could not see their browser.

## Timeline
- 2026-11-28 15:26 `35f6ce2`: legal pages served by the app. Root unchanged.
- 2026-11-28 16:06 `b67947a`: signed-out root shows `/signup` (client-side redirect in `App.tsx`). Preview run 46163375409 succeeded.
- 2026-11-28 16:41 `014722e`: client redirect removed, server redirect added to `GET /` in `apps/api/src/index.ts`. The preview run for this commit (46166516661) **failed** after 2 min, so this code did not reach the preview at that time.
- 2026-11-28 20:02 run 46184273604 (merge `a5ed5d3`): first successful deploy containing the server redirect.
- 2026-11-28 21:21 run 46191133102, and 2026-11-29 09:46 run 46249076031 (head `d36bb7e`): successful. Revision `viber-preview-502-00008-hbd` serves 100% of traffic (log line "has been deployed and is serving 100 percent of traffic").
- 2026-11-29 09:59 UTC, live check with no cookies: `GET /` on the preview returns `302`, `location: https://getopenpocket.vercel.app`. `GET /signup` returns 200. `GET /?login=1` returns 200 with the web app.

## Root cause
The server rule is correct and deployed. `apps/api/src/index.ts` (branch `feat/landing-page-and-legal-pages`, the "built web app" block):

```
app.get('/', (req, res, next) => {
  if (config.landingUrl && !('login' in req.query) && sessionUserId(req) === null) { res.redirect(302, config.landingUrl); return; }
  next();
});
```

It redirects only when there is no session. `sessionUserId` (`apps/api/src/routes/admin.ts`) returns a user when the browser sends a valid `openpocket_session` cookie (single mode) or a valid GitHub-style session cookie, which a preview also honours for the fresh test user (`freshLoginEnabled` is true for every preview). Those cookies last 7 days (`WEEK`) or the session TTL, are set on the preview host, and the host name is the same across every redeploy (`viber-preview-502`). A browser that used the one-tap test login on this preview, or the "fresh user" login, stays signed in across all four follow-up rounds, so `/` falls through to `express.static` and the SPA (`index.html`) and shows the app. A signed-out visitor never gets there.

Other things that make the root look like "straight to the app" for a visitor who is not signed in: none found. The preview does not auto-sign anyone in on the server: the login options are shown on the login screen and need a tap, and the deploy's check step only tests that the login works. The deploy with the redirect failed once (run 46166516661), so one round could not show it at all.

Also true, and worth knowing: the server redirect is the only guard. `ui:check` asserts the redirect only for a logged-out `fetch('/')`, never for a browser that arrives with a cookie, so every round passed while the owner's real browser behaved differently. The PR comment says "Not checked in a real browser".

Config is not the cause: `scripts/deploy.sh` does not set `LANDING_URL` for previews, so the default `https://getopenpocket.vercel.app` applies (confirmed by the live `location` header). The landing site answers 200 and does not redirect back.

Confidence: likely

## Could not confirm
- The owner's actual cookies and the exact URL they opened. One check settles it: open the preview root in a private window (or `curl -sI <preview>/`); if it lands on the landing page, the normal window just has a session cookie. In the normal window, DevTools > Application > Cookies shows `openpocket_session` or the GitHub session cookie.
- Whether OpenPocket's "Open preview" link adds a path or `?login=1` (the task's `preview_path`). A link to `/?login=1` or `/signup` would also skip the redirect by design. Live task data is not readable from here.
- Cloud Run logs for the root requests: not read (no logs needed once the live 302 was confirmed).

## Suggested fixes
1. Say it on the page (size: small, risk: low, kind: preview): when a preview is signed in, show a small "Signed in as test user, Sign out" bar, so a cookie is never invisible.
2. Add a visible sign-out that ends the session and goes to `/` (size: small, risk: low, kind: preview): lets reviewers see the signed-out path without private windows.
3. Make the preview's `Open preview` link for a landing task open the root with `?signed_out=1` that clears the session cookie first (size: small, risk: low, kind: preview): general "view as visitor" switch for any preview.
4. Test the signed-in case too (size: small, risk: low, kind: review): add `ui:check` cases for `/` with a session cookie (expects the app) and without (expects 302), so the two outcomes are described and not confused.
5. Brief-time note (size: small, risk: low, kind: review): in task summaries for visitor-facing changes, say "check in a private window".

## Ruled out
- `LANDING_URL` unset or empty on the preview: the live response has the default `location`.
- Redirect code not deployed: revision 00008 returns the 302 now; run 46249076031 succeeded on head `d36bb7e`.
- Static file serving answering `/` first: the `GET /` handler is registered before `express.static`, and `index: false` is set.
- Service worker or HTTP cache: a 302 is not cached, the app has no service worker for the root, and `index.html` is `no-cache`.
- Server-side auto sign-in on previews: none; the test login is a tap and a POST.
- The landing site redirecting back to the app: it returns 200 with its own page.
- Client route in `App.tsx`: the earlier client redirect to `/signup` was removed in `014722e`.
