import test from 'node:test';
import assert from 'node:assert/strict';
import { hostLink, hostOnline, hostPreview, isHostLink, previewHostValue } from './previewtasklink.js';

const base = { served: true, hostOnline: true, slot: 'warm' as const, slotSha: 'abc1234', headSha: 'abc1234', githubUrl: null };

test('a warm version on the branch head is Ready from the host', () => {
  assert.deepEqual(hostPreview(base), { source: 'host', ready: true, reason: null });
});
test('not served, or host offline: today\'s preview, never Ready without a link', () => {
  assert.deepEqual(hostPreview({ ...base, served: false, githubUrl: 'https://gh/p' }), { source: 'github', ready: true, reason: null });
  assert.deepEqual(hostPreview({ ...base, hostOnline: false, githubUrl: 'https://gh/p' }), { source: 'github', ready: true, reason: null });
  assert.equal(hostPreview({ ...base, hostOnline: false }).ready, false);
  assert.equal(hostPreview({ ...base, served: false }).source, 'none');
});
test('cold, starting, failed or behind: not Ready without a GitHub preview, with a reason', () => {
  for (const slot of ['cold', 'starting', 'evicted', null] as const) {
    const r = hostPreview({ ...base, slot, hostName: 'Mac mini' });
    assert.equal(r.ready, false);
    assert.match(r.reason!, /starting on Mac mini/);
  }
  assert.match(hostPreview({ ...base, slot: 'failed' }).reason!, /could not start/);
  assert.match(hostPreview({ ...base, slotSha: 'old1234' }).reason!, /catching up/);
});
test('the GitHub preview that exists makes it Ready while the host warms up', () => {
  assert.deepEqual(hostPreview({ ...base, slot: 'starting', githubUrl: 'https://gh/p' }), { source: 'github', ready: true, reason: null });
});
test('the link is the fixed address with the version and route', () => {
  assert.equal(hostLink({ label: 'vib', domain: 'Preview.Example.com', taskNumber: 475, path: '/settings' }), 'https://vib.preview.example.com/?task=475&path=%2Fsettings');
  assert.equal(hostLink({ label: 'vib', domain: 'p.example.com', taskNumber: 7, path: '//evil.com' }), 'https://vib.p.example.com/?task=7');
});
test('host links are recognised by the preview domain', () => {
  assert.equal(isHostLink('https://vib.p.example.com/?task=1', 'p.example.com'), true);
  assert.equal(isHostLink('https://app-preview-3.run.app/', 'p.example.com'), false);
  assert.equal(isHostLink(null, 'p.example.com'), false);
});
test('the repo variable is 1 only while served and online', () => {
  assert.equal(previewHostValue(true, true), '1');
  assert.equal(previewHostValue(true, false), '0');
  assert.equal(previewHostValue(false, true), '0');
});
test('a host is online with its tunnel up and a recent heartbeat', () => {
  const now = 1_000_000;
  assert.equal(hostOnline({ tunnelUp: true, lastSeenAt: now - 60_000, now }), true);
  assert.equal(hostOnline({ tunnelUp: true, lastSeenAt: now - 10 * 60_000, now }), false);
  assert.equal(hostOnline({ tunnelUp: false, lastSeenAt: now, now }), false);
  assert.equal(hostOnline({ tunnelUp: true, lastSeenAt: null, now }), false);
});
