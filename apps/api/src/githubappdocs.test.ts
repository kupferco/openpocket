import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const doc = readFileSync(new URL('../../../docs/github-app.md', import.meta.url), 'utf8');
const manifest = JSON.parse(readFileSync(new URL('../../../docs/github-app-manifest.json', import.meta.url), 'utf8'));

const PLAN_EVENTS = ['installation', 'installation_repositories', 'pull_request', 'issue_comment', 'check_suite', 'workflow_run', 'workflow_job', 'deployment_status', 'github_app_authorization'];
const PERMISSION_NAMES = ['Contents', 'Pull requests', 'Issues', 'Actions', 'Checks', 'Commit statuses', 'Metadata', 'Workflows', 'Secrets', 'Administration', 'Email addresses'];

test('the manifest has the plan\'s events, callback, setup and webhook URLs, OAuth on install', () => {
  assert.deepEqual(manifest.default_events, PLAN_EVENTS);
  assert.deepEqual(manifest.callback_urls, ['https://openpocket.example.com/auth/github/callback']);
  assert.equal(manifest.setup_url, 'https://openpocket.example.com/github/installed');
  assert.equal(manifest.hook_attributes.url, 'https://openpocket.example.com/hooks/github');
  assert.equal(manifest.request_oauth_on_install, true);
  assert.equal(manifest.setup_on_update, true);
  assert.equal(manifest.default_permissions.metadata, 'read');
  assert.deepEqual(['administration', 'secrets', 'workflows'].map((k) => manifest.default_permissions[k]), ['write', 'write', 'write'], 'repo creation (T14), API-key secret and workflow file (T22)');
  assert.ok(!JSON.stringify({ ...manifest, default_permissions: undefined }).match(/secret|private_key|token/i), 'no secret values (the Secrets permission name is allowed)');
});

test('the doc lists every permission and every event, and the settings the plan names', () => {
  for (const p of PERMISSION_NAMES) assert.ok(doc.includes(`**${p}**`), `permission ${p}`);
  for (const e of PLAN_EVENTS) assert.ok(doc.includes(`\`${e}\``), `event ${e}`);
  for (const s of ['Request user authorization (OAuth) during installation', 'Expire user authorization tokens', '/auth/github/callback', '/github/installed', '/hooks/github', 'GITHUB_APP_PRIVATE_KEY', 'GITHUB_WEBHOOK_SECRET']) {
    assert.ok(doc.includes(s), s);
  }
  // Every permission the manifest asks for is in the table.
  for (const key of Object.keys(manifest.default_permissions)) {
    const name = { pull_requests: 'Pull requests', statuses: 'Commit statuses' }[key] ?? key[0]!.toUpperCase() + key.slice(1);
    assert.ok(doc.includes(`**${name}**`), `manifest permission ${key}`);
  }
});
