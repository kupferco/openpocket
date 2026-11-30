# Spike T24: Neon branches and Vercel per-branch env

Status: **done. Live run 2026-11-18. Recommendation: GO on option B** (OpenPocket-managed
Neon branches plus Vercel branch-scoped env vars), with the three constraints below.

Run against a Neon project "OpenPocket Spike" (AWS eu-west-2, branch `preview-seed` only as parent)
and a throwaway Vercel project `openpocket-spike` in the Kupferco team. Both are cleaned up
(see "Cleanup"). Scratch runners lived in `/tmp`; the repo clients were used unchanged
except the 423 retry fix noted below.

## What was built

- `apps/api/src/vercelspike.ts`: `VercelClient` with `setBranchEnv` (upsert a Preview env var
  scoped to one git branch), `listBranchEnvs`, `deleteEnv`, `cleanupBranch`.
- `apps/api/src/neonspike.ts`: `NeonClient` with `createPreviewBranch` (`preview/pr-<n>` forked
  only from `preview-seed`, refusing if it is missing or primary), `connectionUri`,
  `deletePreviewBranch` (refuses the primary branch).
- `apps/api/src/spikehttp.ts`: shared JSON call with retry on 423/429/5xx (4 retries, short backoff), errors
  carry the status only (never the token or response body); 401/403 is `unauthorized`.
- Tests: `neonvercelspike.test.ts` against fixtures in `apps/api/src/spike-fixtures/`.
  The fixtures are hand-written from the public API docs, not recorded from live calls yet.

## Pasted-token path

Both providers accept a bearer token pasted by the user: a Vercel token (optionally with
`teamId`) and a Neon API key. This works until the partner/OAuth approvals land (T53).
Revocation shows as 401/403 (`ApiError.unauthorized`) so T25/T27 can mark the connection revoked.

## Calls used

| Step | Call |
|---|---|
| Neon branch | `POST /projects/{id}/branches` `{branch:{name,parent_id}, endpoints:[{type:"read_write"}]}` |
| Neon URL | `GET /projects/{id}/connection_uri?branch_id&database_name&role_name&pooled=true` |
| Neon cleanup | `DELETE /projects/{id}/branches/{branch_id}` |
| Vercel set | `POST /v10/projects/{id}/env?upsert=true` `{key,value,type:"encrypted",target:["preview"],gitBranch}` |
| Vercel list | `GET /v9/projects/{id}/env?gitBranch=` |
| Vercel cleanup | `DELETE /v9/projects/{id}/env/{envId}` |

## Measured (live, 2026-11-18)

| Question | Measured |
|---|---|
| Does a branch-scoped Preview `DATABASE_URL` win over the all-branches Preview one? | **Yes, at build and at runtime.** A preview deployment on that branch with an all-branches Preview value `ALL_PREVIEW` and a branch value `BRANCH_V2` wrote `BRANCH_V2` into the build output and returned it from a serverless function. |
| Does `upsert=true` replace an existing branch-scoped var? | **Replaces.** Two upserts of the same key and branch returned the same env id and left one branch-scoped var. |
| Time from `POST branches` to a usable endpoint? | Create call returned in ~0.6 s; first successful query on the pooled URI ~3.1 s after the POST (one connect attempt, no retries needed). The branch had 0 public tables (the seed is empty). |
| Time for an env change to reach the next deployment? | The env change is **not** applied to an existing deployment (it kept `BRANCH_V2` after the var was set to `BRANCH_V3`); the next deployment picks it up. A redeploy of a trivial project took ~16 s to READY. |
| Limits and rate limits? | Neon (Launch plan): 20 sequential create+delete cycles took 19.9 s with no 429. 12 concurrent creates: 10 succeeded, 2 got **423** (project busy with another operation). No cap on branches hit at 12. Vercel: 60 env writes and deletes in 12.9 s, no 429. Vercel Hobby env var limits not measured (the team is not on Hobby). |
| Does cleanup leave anything behind after 20 cycles? | **No.** Neon: after 20 cycles and a 12-branch burst, only `preview-seed` and `production` remain and 2 endpoints (one each). Vercel: 20 cycles of 3 branch vars each plus `cleanupBranch` left no branch-scoped var. |
| Does a revoked token give 401 or 403? | Not tested with a truly revoked token (would have killed the spike token). An invalid token gives **401 on Neon and 403 on Vercel**; `ApiError.unauthorized` already covers both. |

## Things the live run found (constraints for T25/T27)

1. **Vercel only accepts `gitBranch` for a branch that already exists in the project's connected
   Git repository**, and refuses the production branch. Without a connected repo the call is a 400
   ("does not have a connected Git repository"). So the branch var must be set after the task
   branch is pushed, and the app's Vercel project must be Git-linked. The client does not yet
   surface this message (errors carry the status only), so T25 should map 400 on this call to a clear
   "branch not pushed or project not linked" error.
2. **Neon answers 423 to a create while another operation runs on the project.** 2 of 12 concurrent
   creates failed. Fixed in `spikehttp.ts`: 423 is retried with backoff. Serialising creates per
   project in T25 would be safer.
3. **Neon org id is needed to list projects** with an org-scoped key (`org_id`); fine when the
   project id is stored, as planned.
4. A deployment's env is fixed at build time: after a branch var changes, a redeploy is required.

## Recommendation

**GO on option B.** None of the no-go triggers fired: the branch-scoped var overrides, cleanup leaks
nothing, and 10 concurrent preview branches worked (12 with retry on 423). Keep option A (the official
Neon-Vercel integration, plan section 5.3) as the fallback if the git-link requirement (1) is
unacceptable for a customer's Vercel project.

## Cleanup

Vercel project `openpocket-spike` deleted (with its env vars and 2 deployments; it was briefly
linked to a repo with Git deployments disabled, nothing was pushed to any repo). Neon: every
`preview/pr-*` branch deleted, `preview-seed` and `production` untouched. The Vercel token expires
around 24 Nov; revoke both tokens when T24 is merged.
