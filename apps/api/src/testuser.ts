import { createHmac } from 'node:crypto';
import { config } from './config.js';

// The preview test login: one fixed, flagged test user per app, offered on
// preview builds only. OpenPocket derives each app's password from its own key, so
// it is stable (re-syncing never changes it), never stored, and never in code.

export const TEST_USER_EMAIL = 'preview-test@openpocket.invalid';
export const TEST_SECRET_NAME = 'PREVIEW_TEST_PASSWORD';

export const testPassword = (repo: { owner: string; name: string }): string =>
  createHmac('sha256', config.encryptionKey).update(`preview-test-user:${repo.owner}/${repo.name}`).digest('base64url').slice(0, 32);

export const TEST_USER_RULES = `## Preview test login

Every preview build offers a one-tap sign-in as a shared test user, so the
reviewer never types credentials on a throwaway URL. When you touch login,
auth or seed data, keep these rules:

- **Preview only.** Show the credentials (prefilled, or a "Sign in as test
  user" button) only when the app runs as a preview (\`APP_ENV=preview\` or
  the equivalent) AND the secret \`PREVIEW_TEST_PASSWORD\` is set. Decide it
  on the server, or in a build flag that production builds cannot set. Never
  derive it from the URL or a query parameter. It must be off in staging and
  production, and a test must prove that.
- **The real login still runs.** The button fills in or submits the normal
  form. Do not add a bypass, a magic token or a second auth path.
- **One fixed user, never one per preview.** Email \`${TEST_USER_EMAIL}\`,
  password from \`PREVIEW_TEST_PASSWORD\`. Create it in the preview seed, not
  at runtime, and never in production or staging.
- **Never in code.** The password is the repo Actions secret
  \`PREVIEW_TEST_PASSWORD\`, which OpenPocket manages. The preview deploy passes
  it to the preview service as an environment variable; do not commit it,
  log it, or add it to a non-preview deploy.
- **Marked as a test account.** Give the user an \`is_test\` flag (or claim)
  and leave it out of analytics, metrics, user counts and exports.
- **Only its own sample data.** The test user sees only seeded fake data in
  the preview database, never real user data, never prod or staging data.
  Where an app holds personal, health or billing data, scope every query by
  the user so the test user cannot see anyone else's rows.`;

export const rolloutBrief = (projectName: string): string => `# Add the preview test login

${projectName} has no one-tap test login on its preview builds yet. Add one,
following the "Preview test login" section of CLAUDE.md, which OpenPocket has just
written into this repo (read it first). The goal: whoever opens a preview URL
signs in as the shared test user with one tap, instead of typing credentials
on a URL their password manager doesn't know.

Do:
1. Find how the app signs users in, and add the preview-only affordance to
   the login screen: credentials prefilled, or a "Sign in as test user"
   button. It goes through the normal login flow.
2. Gate it on the server (or a preview-only build flag) being a preview
   build AND \`PREVIEW_TEST_PASSWORD\` being set. Add a test that proves it is
   off for production, staging and unset environments.
3. Seed one fixed test user (${TEST_USER_EMAIL}, password from
   \`PREVIEW_TEST_PASSWORD\`) as part of the preview seed, flagged \`is_test\`,
   with its own fake sample data. If the app has no preview seed, add a small
   idempotent one that only ever runs against the preview database.
4. Exclude \`is_test\` users from analytics, metrics, user counts and
   reports.
5. Make sure the test user can only ever see its own seeded data.
6. In the deploy workflow's preview job only, pass the repo secret
   \`PREVIEW_TEST_PASSWORD\` to the preview service (and to the seed command)
   as an environment variable. Never to staging or production.

Don't change how preview URLs work: one unique URL per preview stays. Never
put the password in code. If the app's auth makes any of this unsafe (for
example no way to keep the test user away from real data), change nothing
and say why in the pull request description.`;
