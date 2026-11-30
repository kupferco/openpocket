#!/usr/bin/env node
// D1 of plan #366: measure GitHub Actions usage per repo and workflow. Read-only (GET requests only).
//
//   GITHUB_TOKEN=... node scripts/actions-usage.mjs --repos owner/a,owner/b [--days 30] [--budget 60]
//        [--max-runs 1000] [--out docs/actions-usage-baseline.md] [--json file]
//   --owner <login>   all repos of this user/org instead of --repos
//   --billing         also read GitHub's billing usage report (needs a token that may read billing; skipped if not)
//
// Minutes come from each run's timing (billable ms per runner OS); the cost is estimated from published
// runner prices (same as apps/api/src/actionsbilling.ts), slightly low because GitHub rounds each job up.
// "Repeated" = a run of the same workflow on a head sha, or on a different sha with the same git tree,
// that an earlier run already covered with the same conclusion. Re-runnable: same command, new report.
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const RATE = { UBUNTU: 0.008, WINDOWS: 0.016, MACOS: 0.08 };

// Billable minutes and estimated USD of one run's timing body (GET /actions/runs/{id}/timing).
export function runCost(timing) {
  let minutes = 0, usd = 0;
  for (const [os, rate] of Object.entries(RATE)) {
    const ms = timing?.billable?.[os]?.total_ms ?? 0;
    const m = Math.ceil(ms / 60000);
    minutes += m; usd += m * rate;
  }
  return { minutes, usd };
}

// Marks runs that repeated a result: runs [{id, workflow, sha, tree, conclusion, createdAt, minutes, usd}].
// Oldest first per workflow; a run is `sameSha` when an earlier run of that workflow had the same sha and
// conclusion, `sameTree` when it had another sha but the same tree and conclusion.
export function markRepeats(runs) {
  const seenSha = new Set(), seenTree = new Set();
  return [...runs].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((r) => {
    const ks = `${r.workflow}|${r.sha}|${r.conclusion}`;
    const kt = r.tree ? `${r.workflow}|${r.tree}|${r.conclusion}` : null;
    const repeat = seenSha.has(ks) ? 'sameSha' : kt && seenTree.has(kt) ? 'sameTree' : null;
    seenSha.add(ks); if (kt) seenTree.add(kt);
    return { ...r, repeat };
  });
}

// Totals per repo and workflow.
export function summarize(runs) {
  const by = new Map();
  for (const r of runs) {
    const k = `${r.repo}\t${r.workflow}`;
    const s = by.get(k) ?? { repo: r.repo, workflow: r.workflow, runs: 0, minutes: 0, usd: 0, repeatRuns: 0, repeatMinutes: 0, repeatUsd: 0, sameSha: 0, sameTree: 0 };
    s.runs++; s.minutes += r.minutes; s.usd += r.usd;
    if (r.repeat) { s.repeatRuns++; s.repeatMinutes += r.minutes; s.repeatUsd += r.usd; s[r.repeat]++; }
    by.set(k, s);
  }
  return [...by.values()].sort((a, b) => b.usd - a.usd);
}

const f2 = (n) => n.toFixed(2);

export function renderReport({ rows, days, budget, repos, generated, truncated, billing }) {
  const tot = rows.reduce((t, r) => ({ runs: t.runs + r.runs, minutes: t.minutes + r.minutes, usd: t.usd + r.usd, rr: t.rr + r.repeatRuns, rm: t.rm + r.repeatMinutes, ru: t.ru + r.repeatUsd }), { runs: 0, minutes: 0, usd: 0, rr: 0, rm: 0, ru: 0 });
  const monthly = (usd) => (usd / days) * 30;
  const pct = (n) => (budget > 0 ? `${((n / budget) * 100).toFixed(0)}%` : 'n/a');
  const L = [];
  L.push('# GitHub Actions usage baseline', '');
  L.push(`Generated ${generated} by \`scripts/actions-usage.mjs\` (plan #366, step D1). Read-only; re-run to refresh.`, '');
  L.push(`Window: last ${days} days. Repos: ${repos.join(', ') || 'none'}.`, '');
  if (truncated.length) L.push(`Note: capped at the newest runs for ${truncated.join(', ')}; numbers for those are low.`, '');
  L.push('## Summary', '');
  L.push(`- Runs: ${tot.runs}, billable minutes: ${tot.minutes}, estimated cost: $${f2(tot.usd)}.`);
  L.push(`- Projected per month (x30/${days}): $${f2(monthly(tot.usd))} = ${pct(monthly(tot.usd))} of the $${f2(budget)} budget.`);
  L.push(`- Runs that repeated a result on the same sha or tree: ${tot.rr} (${tot.runs ? ((tot.rr / tot.runs) * 100).toFixed(0) : 0}% of runs), ${tot.rm} minutes, $${f2(tot.ru)} (${tot.usd ? ((tot.ru / tot.usd) * 100).toFixed(0) : 0}% of cost).`);
  if (billing) L.push(`- GitHub billing report for the same account: ${billing.minutes} minutes, net $${f2(billing.netUsd)} charged this cycle (gross $${f2(billing.grossUsd)}).`);
  L.push('', '## Per repo and workflow', '', '| Repo | Workflow | Runs | Minutes | Est. $ | Repeated runs | Repeated min | Same sha | Same tree |', '|---|---|---:|---:|---:|---:|---:|---:|---:|');
  for (const r of rows) L.push(`| ${r.repo} | ${r.workflow} | ${r.runs} | ${r.minutes} | ${f2(r.usd)} | ${r.repeatRuns} | ${r.repeatMinutes} | ${r.sameSha} | ${r.sameTree} |`);
  L.push('', '## How it is measured', '',
    '- Minutes: per run, `GET /actions/runs/{id}/timing`, billable ms per OS rounded up to whole minutes (runs are the unit, so GitHub\'s per-job rounding makes this slightly low).',
    '- Cost: ubuntu $0.008, windows $0.016, macos $0.08 per minute; free-tier minutes are not subtracted, so this is the gross, not what is charged.',
    '- Repeated: the same workflow, same head sha, same conclusion as an earlier run, or another sha with an identical git tree (e.g. a merge commit of an already checked branch).',
    '- Unfinished runs and runs with no timing count as 0 minutes.', '');
  return L.join('\n');
}

// --- network part (not used by tests)
function args(argv) {
  const o = { days: 30, budget: 60, maxRuns: 1000, out: 'docs/actions-usage-baseline.md' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--billing') o.billing = true;
    else if (a.startsWith('--')) o[a.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = argv[++i];
  }
  for (const k of ['days', 'budget', 'maxRuns']) o[k] = Number(o[k]);
  return o;
}

async function main() {
  const o = args(process.argv.slice(2));
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (!token) throw new Error('Set GITHUB_TOKEN (read access to Actions on the repos).');
  const get = async (path, soft) => {
    const res = await fetch(`https://api.github.com${path}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' } });
    if (!res.ok) { if (soft) return null; throw new Error(`GET ${path}: ${res.status}`); }
    return res.json();
  };
  let repos = o.repos ? o.repos.split(',').map((s) => s.trim()).filter(Boolean) : [];
  if (o.owner) {
    for (let p = 1; ; p++) {
      const list = (await get(`/users/${o.owner}/repos?per_page=100&page=${p}`)) ?? [];
      repos.push(...list.map((r) => r.full_name));
      if (list.length < 100) break;
    }
  }
  if (!repos.length) throw new Error('Pass --repos owner/name,... or --owner <login>.');
  const since = new Date(Date.now() - o.days * 86400000).toISOString().slice(0, 10);
  const all = [], truncated = [];
  for (const repo of repos) {
    const runs = [];
    for (let p = 1; runs.length < o.maxRuns; p++) {
      const body = await get(`/repos/${repo}/actions/runs?created=%3E%3D${since}&per_page=100&page=${p}`, true);
      const list = body?.workflow_runs ?? [];
      runs.push(...list);
      if (list.length < 100) break;
    }
    if (runs.length >= o.maxRuns) { runs.length = o.maxRuns; truncated.push(repo); }
    const trees = new Map();
    const done = [];
    for (const r of runs) {
      if (!trees.has(r.head_sha)) trees.set(r.head_sha, (await get(`/repos/${repo}/git/commits/${r.head_sha}`, true))?.tree?.sha ?? null);
      const timing = r.status === 'completed' ? await get(`/repos/${repo}/actions/runs/${r.id}/timing`, true) : null;
      done.push({ repo, id: r.id, workflow: r.path?.split('/').pop() ?? r.name, sha: r.head_sha, tree: trees.get(r.head_sha), conclusion: r.conclusion ?? r.status, createdAt: r.created_at, ...runCost(timing) });
    }
    all.push(...markRepeats(done.map((d) => d)).map((d) => d));
    console.error(`${repo}: ${runs.length} runs`);
  }
  // markRepeats sorts per call; each repo was marked separately so keys never cross repos.
  let billing = null;
  if (o.billing) {
    const who = o.owner ?? repos[0].split('/')[0];
    const body = (await get(`/users/${who}/settings/billing/usage`, true)) ?? (await get(`/organizations/${who}/settings/billing/usage`, true));
    const items = (body?.usageItems ?? []).filter((i) => i.product === 'actions');
    if (items.length) billing = { minutes: items.reduce((s, i) => s + (i.quantity ?? 0), 0), grossUsd: items.reduce((s, i) => s + (i.grossAmount ?? 0), 0), netUsd: items.reduce((s, i) => s + (i.netAmount ?? 0), 0) };
    else console.error('Billing report not readable with this token; skipped.');
  }
  const rows = summarize(all);
  const md = renderReport({ rows, days: o.days, budget: o.budget, repos, generated: new Date().toISOString().slice(0, 10), truncated, billing });
  writeFileSync(o.out, md + '\n');
  if (o.json) writeFileSync(o.json, JSON.stringify({ rows, runs: all }, null, 2));
  console.error(`Wrote ${o.out}`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => { console.error(e.message); process.exit(1); });
