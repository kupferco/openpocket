import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

// The list and the live push must send the same extra fields (where a run is, fast-mode view, sketch), task 619.
test('GET /tasks and the live push both take the extra fields from taskExtras', () => {
  assert.match(src('./routes/admin.ts'), /taskExtras\(tasks\)/);
  assert.match(src('./repos/tasks.ts'), /taskExtras\(\[t\]\)/);
  assert.doesNotMatch(src('./routes/admin.ts'), /openRunMachines/);
});
