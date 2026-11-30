import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanPath, extractSection, looksBinary, pageText, readFileReply, readProjectFile, type ReadDeps } from './readfile.js';
import { cleanAnswer, formatFinalAnswers, shortAnswer, FINAL_ANSWER_MAX } from './finalanswer.js';
import { taskDetails } from './details.js';

const DOC = `# Plan

Intro.

## 7. Risks

Some risks.

## 8. Open questions

1. Licence?
2. Name?

### Sub

Detail.

\`\`\`
## not a heading
\`\`\`

## 9. Next

Later.
`;

test('section extraction by number, text and with sub-sections', () => {
  const s = extractSection(DOC, '8')!;
  assert.ok(s.startsWith('## 8. Open questions'));
  assert.ok(s.includes('Licence?') && s.includes('### Sub') && s.includes('## not a heading'));
  assert.ok(!s.includes('Later.') && !s.includes('Some risks'));
  assert.equal(extractSection(DOC, 'open questions'), s);
  assert.equal(extractSection(DOC, '## 8. Open questions'), s);
  assert.equal(extractSection(DOC, 'nothing'), null);
  assert.equal(extractSection(DOC, '1'), null);
});

test('paging reports total and next offset', () => {
  const p = pageText('abcdefghij', 0, 4);
  assert.deepEqual([p.text, p.total, p.next], ['abcd', 10, 4]);
  const q = pageText('abcdefghij', 4, 100);
  assert.deepEqual([q.text, q.next], ['efghij', null]);
  assert.equal(pageText('abc', 99).text, '');
});

test('paths outside the repo and binary files are rejected', async () => {
  assert.equal(cleanPath('../etc/passwd'), null);
  assert.equal(cleanPath('a/../../b'), null);
  assert.equal(cleanPath('.git/config'), null);
  assert.equal(cleanPath('/docs/a.md'), 'docs/a.md');
  assert.ok(looksBinary(Buffer.from([0x89, 0x50, 0, 1])));
  assert.match(await readFileReply({ path: '../x', ref: 'main' }, async () => ({ kind: 'missing' })), /not a path inside/);
  assert.match(await readFileReply({ path: 'a.png', ref: 'main' }, async () => ({ kind: 'file', buffer: Buffer.from([1, 0, 2]) })), /binary/);
  assert.match(await readFileReply({ path: 'docs', ref: 'main' }, async () => ({ kind: 'dir' })), /folder/);
  assert.match(await readFileReply({ path: 'nope.md', ref: 'main' }, async () => ({ kind: 'missing' })), /no file nope.md/);
});

const project = { id: 1, name: 'Webshop', repoOwner: 'acme', repoName: 'webapp', defaultBranch: 'main', enabled: true };
const deps = (calls: string[] = []): ReadDeps => ({
  findProject: async (s) => (s.toLowerCase() === 'viber' ? project : null),
  listProjects: async () => [project],
  getTask: async (id) => (id === 83 ? { id: 83, projectId: 1, branch: 'feat/x' } : id === 5 ? { id: 5, projectId: 2, branch: 'feat/y' } : null),
  read: async (repo, path, ref) => {
    calls.push(`${repo.owner}/${repo.name}:${path}@${ref}`);
    return { kind: 'file', buffer: Buffer.from(DOC) };
  },
});

test('read_file returns the section with total length, using the task branch', async () => {
  const calls: string[] = [];
  const out = await readProjectFile({ project: 'acme/webapp', path: 'docs/open-source-plan.md', ref: 'feat/open-source-release-plan', section: '8' }, deps(calls));
  assert.deepEqual(calls, ['acme/webapp:docs/open-source-plan.md@feat/open-source-release-plan']);
  assert.match(out, /section "8": \d+ characters in total/);
  assert.ok(out.includes('1. Licence?') && out.includes('2. Name?'));
  await readProjectFile({ project: 'viber', path: 'a.md', task_id: 83 }, deps(calls));
  await readProjectFile({ project: 'viber', path: 'a.md' }, deps(calls));
  assert.deepEqual(calls.slice(1), ['acme/webapp:a.md@feat/x', 'acme/webapp:a.md@main']);
  assert.match(await readProjectFile({ project: 'viber', path: 'a.md', task_id: 5 }, deps()), /different project/);
});

test('read_file truncates and says where to continue', async () => {
  const out = await readProjectFile({ project: 'viber', path: 'a.md', limit: 20 }, deps());
  assert.match(out, /showing 0 to 20/);
  assert.match(out, /offset 20/);
  const rest = await readProjectFile({ project: 'viber', path: 'a.md', offset: 20, limit: 10 }, deps());
  assert.match(rest, /showing 20 to 30/);
});

test('read_file refuses repos that are not onboarded', async () => {
  const calls: string[] = [];
  assert.match(await readProjectFile({ project: 'someone/else', path: 'a.md' }, deps(calls)), /not a project in OpenPocket/);
  assert.match(await readProjectFile({ project: 'unknown', path: 'a.md' }, deps(calls)), /not a project in OpenPocket/);
  assert.deepEqual(calls, []);
});

test('final answers: capped, short version, shown per round', () => {
  assert.ok(cleanAnswer('x'.repeat(20000)).length < FINAL_ANSWER_MAX + 50);
  assert.equal(cleanAnswer('  hi \n'), 'hi');
  assert.ok(shortAnswer('word '.repeat(500)).length <= 401);
  const out = formatFinalAnswers([
    { n: 1, kind: 'start', outcome: 'done', finalAnswer: 'Wrote the plan.' },
    { n: 2, kind: 'followup', outcome: 'done', finalAnswer: 'Nothing to change: the 11 questions are in section 8.' },
  ]);
  assert.match(out, /Final answer, round 1 \(first run, done\):\nWrote the plan\./);
  assert.match(out, /round 2 \(follow-up, done\):\nNothing to change/);
  assert.match(formatFinalAnswers([{ n: 1, kind: 'start', outcome: 'done', finalAnswer: null }]), /none recorded/);
  assert.equal(formatFinalAnswers([]), '');
});

test('task_details shows the last 5 comments in full and older ones short', async () => {
  const comments = Array.from({ length: 7 }, (_, i) => ({ user: { login: 'bot' }, created_at: `2026-01-0${i + 1}T00:00:00Z`, body: `c${i} ` + 'w'.repeat(1000) }));
  const fetcher = async (url: string) => {
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (url.includes('/issues/9/comments')) return json(comments);
    if (url.endsWith('/pulls/9')) return json({ title: 't', body: '', state: 'open', merged_at: null, draft: false, html_url: 'u', head: { ref: 'b' }, base: { ref: 'main' }, additions: 0, deletions: 0, changed_files: 0 });
    if (url.includes('/actions/')) return json({ workflow_runs: [], jobs: [] });
    return json([]);
  };
  const out = await taskDetails({ owner: 'o', name: 'r' }, { id: 1, title: 't', branch: 'b', prNumber: 9 }, { fetcher });
  assert.ok(out.includes('c6 ' + 'w'.repeat(1000)));
  assert.ok(out.includes('c2 ' + 'w'.repeat(1000)));
  assert.ok(!out.includes('c1 ' + 'w'.repeat(1000)));
  assert.ok(out.includes('c0 ') && out.includes('…'));
});
