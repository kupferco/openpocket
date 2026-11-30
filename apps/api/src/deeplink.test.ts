import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parsePreviewPath, cleanPath, withPreviewPath, firstChangedRange, reviewLink } from './deeplink.js';

describe('deep links', () => {
  it('reads the path the session reports', () => {
    assert.equal(parsePreviewPath('Done.\nOpenPocket-Preview-Path: /settings/billing\n'), '/settings/billing');
    assert.equal(parsePreviewPath('nothing here'), null);
  });
  it('refuses anything that is not a same-site path', () => {
    for (const p of ['//evil.com', 'https://evil.com', 'settings', '/']) assert.equal(cleanPath(p), null);
  });
  it('puts the path on the preview url, keeping the host', () => {
    assert.equal(withPreviewPath('https://p.run.app/', '/a/b?x=1#h'), 'https://p.run.app/a/b?x=1#h');
    assert.equal(withPreviewPath('https://p.run.app/', null), 'https://p.run.app/');
    // A preview host's switcher link keeps the version and puts the route in `path`.
    assert.equal(withPreviewPath('https://vib.p.example.com/?task=4', '/a/b?x=1'), 'https://vib.p.example.com/?task=4&path=%2Fa%2Fb%3Fx%3D1');
    assert.equal(withPreviewPath(null, '/a'), null);
  });
  it('finds the first changed lines in a patch', () => {
    assert.deepEqual(firstChangedRange('@@ -1,2 +1,4 @@\n a\n+b\n+c\n d'), [2, 3]);
    assert.equal(firstChangedRange(undefined), null);
  });
  it('opens the changed file at its lines', () => {
    const repo = { owner: 'o', name: 'r' };
    assert.equal(reviewLink(repo, 'feat/x', [{ path: 'src/a.ts', add: 1, del: 0 }, { path: 'README.md', add: 3, del: 0, line: 4, end: 6 }]), 'https://github.com/o/r/blob/feat/x/README.md?plain=1#L4-L6');
    assert.equal(reviewLink(repo, 'feat/x', [{ path: '.github/workflows/a.yml', add: 1, del: 0, line: 9, end: 9 }]), 'https://github.com/o/r/blob/feat/x/.github/workflows/a.yml#L9');
    assert.equal(reviewLink(repo, 'feat/x', []), null);
  });
});

import { cacheBust, parseAgentNote } from './deeplink.js';
it('cacheBust adds v and keeps path, query and hash', () => {
  assert.equal(cacheBust('https://a.test/x?plain=1#L3', 'abc'), 'https://a.test/x?plain=1&v=abc#L3');
  assert.equal(cacheBust('https://a.test/x?v=old', 'new'), 'https://a.test/x?v=new');
  assert.equal(cacheBust(null, 'a'), null);
  assert.equal(cacheBust('https://a.test/', null), 'https://a.test/');
});
it('parseAgentNote joins OpenPocket-Todo lines', () => {
  assert.equal(parseAgentNote('Done.\nOpenPocket-Todo: Hard refresh.\nOpenPocket-Todo: Check billing.\nOpenPocket-Preview-Path: /a'), 'Hard refresh. Check billing.');
  assert.equal(parseAgentNote('Done.'), null);
});

import { parseAgentSteps, parseAgentSafe } from './deeplink.js';
it('parses OpenPocket-Step and OpenPocket-Safe lines', () => {
  assert.deepEqual(JSON.parse(parseAgentSteps('x\nOpenPocket-Step: Run `a`\nOpenPocket-Step: Check log')!), ['Run `a`', 'Check log']);
  assert.equal(parseAgentSteps('x'), null);
  assert.equal(parseAgentSafe('OpenPocket-Safe: Safe to merge.'), 'Safe to merge.');
});
