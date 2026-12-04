// Fast feature page (OP #731): reads never wait on GitHub or loop per task. These guards fail when a slow path comes back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = (f: string): string => readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8');
const between = (s: string, from: string, to: string): string => { const a = s.indexOf(from); assert.ok(a >= 0, `missing ${from}`); const b = s.indexOf(to, a + from.length); return s.slice(a, b < 0 ? undefined : b); };

test('GET /tasks reads no GitHub: reconcileRun and settleProdTasks are not in the route', () => {
  const route = between(src('./routes/admin.ts'), "admin.get('/tasks',", '// The Sketches area');
  assert.doesNotMatch(route, /reconcileRun|settleProdTasks|settleProd\b|refresh\(/);
});

test('the sweep does the GitHub reads the route used to do', () => {
  assert.match(src('./index.ts'), /\['settle prod', settleProdSweep\]/);
  assert.match(src('./service.ts'), /export async function settleProdSweep/);
});

test('the feature detail loads its tasks in one query and carries the finished rows', () => {
  const api = src('./featureapi.ts');
  const detail = between(api, 'const detail = async', 'const label = async');
  assert.match(detail, /getTasksByIds\(/);
  assert.doesNotMatch(detail, /await getTask\(/);
  assert.match(detail, /\brows\b/);
  assert.doesNotMatch(detail, /engine\.markGone/);
});

test('the Features list counts tasks in one grouped query, not per feature', () => {
  const api = src('./featureapi.ts');
  const view = between(api, 'const view = async', 'const runsWithOf');
  assert.doesNotMatch(view, /listReleaseTasks|markGone/);
  assert.match(between(api, 'list: async', 'get: detail'), /countReleaseTasks\(/);
  assert.match(src('./repos/releases.ts'), /GROUP BY rt\.release_id/);
});

test('marking gone tasks is one query for all of them', () => {
  assert.doesNotMatch(between(src('./releaseengine.ts'), 'export async function markGone', 'Out of this feature'), /await getTask\(/);
});

test('the feature page does not load the board list', () => {
  const web = readFileSync(fileURLToPath(new URL('../../web/src/features.tsx', import.meta.url)), 'utf8');
  assert.doesNotMatch(between(web, 'export function FeatureScreen', 'if (err && !f)'), /api\.tasks\(/);
});

// Timing check: with 150 merged tasks and a GitHub read of 20 ms each, the sweep helper takes the seconds,
// which is why it must never sit on a read path. A route that calls it would fail the test above.
test('timing: reading 150 merged tasks from GitHub is sequential work that belongs to the sweep', async () => {
  const { settleProd } = await import('./sweep.js');
  const tasks = Array.from({ length: 150 }, (_, i) => ({ id: i + 1, state: 'merged' as const, prodState: 'deploying' as const }));
  const t0 = Date.now();
  await settleProd(tasks, () => new Promise((r) => setTimeout(r, 20)), new Map());
  assert.ok(Date.now() - t0 >= 150 * 20 * 0.9, 'sequential reads, so the sweep owns them');
});
