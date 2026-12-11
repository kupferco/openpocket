# Design brief: onboarding journey matches the sketch (task 793)

## Goal
The whole signed-out journey looks and reads like the sketch "Landing page and signup" (id Wtn_BKQ3k9oa, version 19): landing, sign in, allow access, choose your AI, start a project, then the board with its tour. One definition of the steps, used by every screen.

## Decisions
- The steps live once in `JOURNEY` (`apps/web/src/firstrun.ts`): Landing, Sign in (GitHub), Allow access (GitHub), Choose your AI (AI provider), Start a project (Hosting provider). The progress bar reads `SETUP_STEPS`, everything after the landing page, as in the sketch (four segments, landing has none).
- Landing top bar: the right-hand "GitHub" link is "Log in" (`/?login=1`); the purple Sign up button stays (`site/index.html`).
- `/login` on a hosted instance is the same screen as step 2 (`FirstRun`), not a bare card. `/signup` redirects to `/welcome`; there is no second sign-up page.
- Steps 2 to 5 are built from the sketch's markup and wording in `FirstRunPage.tsx` (real) and `MockFirstRun.tsx` (clickable mock, made-up data); both use the same `StepBar`, `Pick`, `Tick` and `TourTip`.
- Each step leads to the next: sign in, GitHub app install and back, AI, project, then `/?tour=1`.
- Mock route: `/mock/first-run` (`?step=1..3` jumps to a step).
