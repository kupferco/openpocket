import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertWriteAllowed, parseOwners, repoOfPath, type WritePolicy } from './writeguard.js';

const policy: WritePolicy = { tokenUser: 'me', allowedOwners: ['my-org'], upstreamRepo: 'upstream-org/openpocket', allowUpstream: false };
const ok = (m: string | undefined, p: string, pol = policy) => assert.doesNotThrow(() => assertWriteAllowed(m, p, pol));
const refused = (m: string | undefined, p: string, re: RegExp, pol = policy) => assert.throws(() => assertWriteAllowed(m, p, pol), re);

test('reads are never refused', () => {
  ok('GET', '/repos/someone-else/x/pulls');
  ok(undefined, '/repos/upstream-org/openpocket');
});

test('writes to the token user and to allowed owners pass, case-insensitively', () => {
  ok('POST', '/repos/me/app/pulls');
  ok('PUT', '/repos/ME/app/contents/a.md');
  ok('PATCH', '/repos/my-org/app/pulls/3');
});

test('a write to another owner fails in plain words', () => {
  refused('POST', '/repos/stranger/app/issues/1/comments', /not the GitHub token's user and is not in ALLOWED_OWNERS/);
});

test('a task on a fork never targets the upstream remote', () => {
  // Even though a fork's owner may be allowed, the upstream repo itself is not.
  refused('POST', '/repos/upstream-org/openpocket/pulls', /upstream project/);
  refused('PUT', '/repos/Upstream-Org/OpenPocket/pulls/1/merge', /upstream project/);
  refused('POST', '/repos/upstream-org/openpocket/pulls', /upstream project/, { ...policy, allowedOwners: ['upstream-org'] });
  ok('POST', '/repos/me/openpocket/pulls'); // the fork
});

test('ALLOW_UPSTREAM lets the upstream through, if its owner is allowed', () => {
  const p = { ...policy, allowUpstream: true, allowedOwners: ['upstream-org'] };
  ok('POST', '/repos/upstream-org/openpocket/pulls', p);
  refused('POST', '/repos/upstream-org/openpocket/pulls', /not the GitHub token's user/, { ...p, allowedOwners: [] });
});

test('an unknown token user leaves only ALLOWED_OWNERS', () => {
  refused('POST', '/repos/me/app/pulls', /ALLOWED_OWNERS/, { ...policy, tokenUser: null });
});

test('writes outside /repos are refused', () => {
  refused('POST', '/user/repos', /outside a repository/);
});

test('helpers', () => {
  assert.deepEqual(parseOwners('A, b  c,,'), ['a', 'b', 'c']);
  assert.deepEqual(repoOfPath('/repos/o/n/git/refs?x=1'), { owner: 'o', name: 'n' });
});

test('every write in the GitHub client goes through gh(), which is guarded', () => {
  const src = readFileSync(new URL('./github.ts', import.meta.url), 'utf8');
  // fetch is called only inside rawGh and the GET-only raw file read.
  const fetches = src.split('\n').filter((l) => /\bfetch\(/.test(l));
  assert.equal(fetches.length, 2);
  assert.match(src, /async function gh<T>[\s\S]*?assertWriteAllowed[\s\S]*?return rawGh/);
  assert.doesNotMatch(src.slice(src.indexOf('export async function readFileBytes')), /method:\s*'(POST|PUT|PATCH|DELETE)'[\s\S]{0,0}raw/);
  // Other modules never call the GitHub API with a write method themselves.
  for (const f of ['details.ts']) assert.doesNotMatch(readFileSync(new URL(`./${f}`, import.meta.url), 'utf8'), /method:\s*'(POST|PUT|PATCH|DELETE)'/);
});
