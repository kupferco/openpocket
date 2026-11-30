import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// OP #669 step 3: our own production lock and queue are gone. The only thing that keeps two production deploys of one
// project apart is GitHub's concurrency group on the deploy job. If it ever cancels in progress, two features approved
// close together would cancel each other. This test is the documented check.
const files = ['../../../.github/workflows/deploy.yml', '../../../templates/deploy-cloudrun.yml'];

for (const f of files) {
  test(`${f}: the production deploy job queues on GitHub and never cancels a running deploy`, () => {
    const text = readFileSync(new URL(f, import.meta.url), 'utf8');
    const lines = text.split('\n');
    const at = lines.findIndex((l) => /group:.*deploy-production/.test(l));
    assert.ok(at > 0, 'a concurrency group named deploy-production exists');
    const next = lines[at + 1] ?? '';
    const m = /cancel-in-progress:\s*(.+)$/.exec(next);
    assert.ok(m, 'cancel-in-progress follows the group');
    const v = m![1]!.trim();
    if (f.endsWith('deploy.yml') && v.includes('${{')) {
      // OpenPocket's own file shares one job between branches: main must evaluate to false (only other branches cancel).
      assert.match(v, /github\.ref_name != 'main'/, 'cancels only for branches other than main');
      assert.match(lines[at]!, /github\.ref_name == 'main' && 'deploy-production'/);
    } else {
      assert.equal(v, 'false');
    }
  });
}
