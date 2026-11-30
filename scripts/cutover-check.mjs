#!/usr/bin/env node
// Cut-over check for the move to a new repository (OP #653, plan #650, runbook docs/move-to-openpocket.md).
// Reads, never writes: variables, environments, branch protection, repo secrets, the workload-identity
// binding, token access and the repo webhook. The GitHub App and Claude connector cannot be read from
// here, so they are listed as manual lines.
//
//   node scripts/cutover-check.mjs --repo OWNER/NEW [--old OWNER/OLD] [--url https://service-url] [--sa deployer@...]
//   exit 0 = nothing failed (manual lines do not fail), 1 = something failed, 2 = bad usage.
//
// Needs `gh` signed in with repo admin on the repo; `gcloud` for the binding (skipped when absent).
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const REQUIRED_VARS = ['GCP_WIF_PROVIDER', 'GCP_DEPLOY_SA', 'GCP_PROJECT', 'GCP_REGION', 'SERVICE_PREFIX'];
export const ENVIRONMENTS = ['production', 'staging', 'viber-staging'];
export const REQUIRED_SECRETS = ['OPENPOCKET_URL', 'OPENPOCKET_HOOK_SECRET', 'OPENPOCKET_PUSH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'];
export const HOOK_EVENTS = ['check_suite', 'deployment_status', 'pull_request', 'workflow_run'];

const ok = (name, detail = '') => ({ name, status: 'ok', detail });
const fail = (name, detail) => ({ name, status: 'fail', detail });
const manual = (name, detail) => ({ name, status: 'manual', detail });

/** vars: {NAME: value} of the new repo; old: same for the old repo or null. */
export function checkVariables(vars, old = null) {
  const out = [];
  for (const n of REQUIRED_VARS) {
    out.push(vars[n] ? ok(`variable ${n}`) : fail(`variable ${n}`, 'missing or empty'));
  }
  if (old) {
    for (const n of REQUIRED_VARS) {
      if (vars[n] && old[n] && vars[n] !== old[n] && n !== 'GCP_DEPLOY_SA')
        out.push(fail(`variable ${n} differs from the old repo`, 'the same service is deployed, so the values must match'));
    }
  }
  return out;
}

/** After the flip the old repo must not deploy: its GCP_* variables are empty or gone. */
export function checkOldRepoSilenced(old) {
  const left = Object.keys(old).filter((k) => k.startsWith('GCP_') && old[k]);
  return left.length
    ? [fail('old repo no longer deploys', `still set: ${left.join(', ')}. Two repos would deploy one service`)]
    : [ok('old repo no longer deploys')];
}

/** envs: [{name, reviewers: number}] */
export function checkEnvironments(envs) {
  const out = [];
  for (const n of ENVIRONMENTS) {
    const e = envs.find((x) => x.name === n);
    if (!e) { out.push(fail(`environment ${n}`, 'missing')); continue; }
    if (n === 'production' && !e.reviewers) out.push(fail('environment production', 'no required reviewer: prod would deploy without approval'));
    else out.push(ok(`environment ${n}`));
  }
  return out;
}

export function checkSecrets(names) {
  return REQUIRED_SECRETS.map((n) => (names.includes(n) ? ok(`secret ${n}`) : fail(`secret ${n}`, 'missing: re-sync the project to write it')));
}

/** policy: the service account's IAM policy (object from gcloud --format=json). */
export function checkWifBinding(policy, repo) {
  const needle = `attribute.repository/${repo}`;
  const bound = (policy?.bindings ?? []).some((b) => b.role === 'roles/iam.workloadIdentityUser' && (b.members ?? []).some((m) => m.endsWith(needle)));
  return bound
    ? ok('workload identity binding')
    : fail('workload identity binding', `no workloadIdentityUser member for ${repo}: run npm run deploy:ci-setup with REPO=${repo}`);
}

/** hooks: array from GET repos/:repo/hooks. */
export function checkWebhook(hooks, url) {
  const mine = hooks.filter((h) => (h.config?.url ?? '').startsWith(url));
  if (!mine.length) return [fail('repo webhook', `none points at ${url}: run check_project_contract (it creates it)`)];
  const h = mine[0];
  const out = [];
  out.push(h.active ? ok('repo webhook active') : fail('repo webhook active', 'the webhook is switched off'));
  const missing = HOOK_EVENTS.filter((e) => !(h.events ?? []).includes(e));
  out.push(missing.length ? fail('repo webhook events', `missing ${missing.join(', ')}`) : ok('repo webhook events'));
  return out;
}

export function checkRepo(repo) {
  const out = [];
  out.push(repo.default_branch === 'main' ? ok('default branch main') : fail('default branch main', `is ${repo.default_branch}`));
  out.push(repo.archived ? fail('repo not archived', 'archived repos refuse writes') : ok('repo not archived'));
  return out;
}

export function manualLines(repo) {
  return [
    manual('GitHub App', `open the App's installation settings and confirm ${repo} is covered (all repositories, or add it)`),
    manual('Claude GitHub connector', `add ${repo} to the connector, then ask Claude to read a file, a PR and an Actions run`),
    manual('visibility', 'the new repo stays private until gitleaks and trufflehog are clean on a clean clone'),
  ];
}

export function summarize(results) {
  const failed = results.filter((r) => r.status === 'fail');
  return { failed: failed.length, text: results.map((r) => `${{ ok: 'ok    ', fail: 'FAIL  ', manual: 'MANUAL' }[r.status]} ${r.name}${r.detail ? ` — ${r.detail}` : ''}`).join('\n') };
}

// ---- reading (only when run as a script) ----
const sh = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function readVariables(repo) {
  const raw = sh('gh', ['api', '--paginate', `repos/${repo}/actions/variables`, '--jq', '.variables[] | [.name, .value] | @tsv']);
  return Object.fromEntries(raw.split('\n').filter(Boolean).map((l) => l.split('\t')));
}

function main(argv) {
  const arg = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const repo = arg('--repo');
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) { console.error('Usage: node scripts/cutover-check.mjs --repo OWNER/NEW [--old OWNER/OLD] [--url SERVICE_URL] [--sa DEPLOYER_SA]'); process.exit(2); }
  const old = arg('--old');
  const url = arg('--url');
  const results = [];
  const step = (name, fn) => { try { results.push(...[].concat(fn())); } catch (e) { results.push(fail(name, String(e.stderr || e.message).trim().split('\n')[0])); } };

  step('repo', () => checkRepo(JSON.parse(sh('gh', ['api', `repos/${repo}`]))));
  step('token access', () => { sh('gh', ['api', `repos/${repo}/contents/package.json`, '--jq', '.name']); return ok('token can read the repo'); });
  step('variables', () => checkVariables(readVariables(repo), old ? readVariables(old) : null));
  if (old) step('old repo', () => checkOldRepoSilenced(readVariables(old)));
  step('environments', () => checkEnvironments(
    JSON.parse(sh('gh', ['api', `repos/${repo}/environments`])).environments.map((e) => ({
      name: e.name, reviewers: (e.protection_rules ?? []).filter((p) => p.type === 'required_reviewers').length,
    })),
  ));
  step('branch protection', () => { sh('gh', ['api', `repos/${repo}/branches/main/protection`]); return ok('branch protection on main'); });
  step('secrets', () => checkSecrets(sh('gh', ['api', `repos/${repo}/actions/secrets`, '--jq', '.secrets[].name']).split('\n').filter(Boolean)));
  const sa = arg('--sa') ?? readVariables(repo).GCP_DEPLOY_SA;
  const project = readVariables(repo).GCP_PROJECT;
  if (sa && project) {
    try { sh('gcloud', ['--version']); step('workload identity', () => checkWifBinding(JSON.parse(sh('gcloud', ['iam', 'service-accounts', 'get-iam-policy', sa, '--project', project, '--format=json'])), repo)); }
    catch { results.push(manual('workload identity binding', 'gcloud not available here: check the deployer account policy by hand')); }
  }
  if (url) step('webhook', () => checkWebhook(JSON.parse(sh('gh', ['api', `repos/${repo}/hooks`])), url));
  else results.push(manual('repo webhook', 'pass --url <service url> to check it'));
  results.push(...manualLines(repo));

  const { failed, text } = summarize(results);
  console.log(text);
  console.log(failed ? `\n${failed} check(s) failed.` : '\nNothing failed. Do the manual lines, then continue the runbook.');
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
