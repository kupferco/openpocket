# Checks by size (OP #723, plan #710 part 4)

`apps/api/src/checkplan.ts` decides how much the pipeline checks a pull request: `skip` (docs only), `light` or `full`.
A change is small (light) when it has at most 5 files and 150 changed lines and none is shared config, a lockfile, types or the
database; database and workflow tasks are always full. Project settings: `checks_by_size` (on), `checks_small_files`, `checks_small_lines`.

`refresh` writes the level to the PR as the label `op-checks-<level>`. `deploy.yml` and `templates/deploy-cloudrun.yml` treat
`op-checks-light` like `op-light` (typecheck, tests of what changed, build; no browser check, no recorded full pass), keep the `check` job name
and the `deploy-production` concurrency group. A push to `main` is never light: it reuses the light pass for typecheck and build and
runs the full tests and the browser check before production.

Not done here: the machine session does not yet read the level (it follows `payload.checks`).
