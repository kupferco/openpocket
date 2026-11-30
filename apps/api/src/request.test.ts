import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeBrief, describeTask, formatRequests, splitPlan, summarizeBrief } from './request.js';
import { TASKS, roundsFor } from './seed.js';

test('summary: first two plain sentences of the brief', () => {
  const s = summarizeBrief('# Title\n\nAdd an **Export CSV** button to the [invoice list](https://x.y). It should respect filters. Also do more.\n\n- detail');
  assert.equal(s, 'Add an Export CSV button to the invoice list.');
});

test('description: 3-5 sentences, done-means last', () => {
  const d = describeBrief('Goal: show the brief. The owner forgot what #22 was. Add a section. Show it on the card. Hide it on previews. Done means every task shows it.');
  assert.equal(d.split(/(?<=\.)\s/).length, 5);
  assert.match(d, /Done means every task shows it\.$/);
  assert.ok(d.startsWith('show the brief.'));
});

test('description: a long follow-up adds a labelled sentence, a short one does not', () => {
  const brief = 'Add a button. It exports CSV. Done means it works.';
  assert.equal(describeTask(brief, ['Make it blue']), describeBrief(brief));
  assert.match(describeTask(brief, ['Also export PDF files for every invoice, with the same filters applied, and name them by customer, so finance can file them without renaming anything. More.']), /Later changed: Also export PDF/);
});

test('summary: long or sentence-less briefs are cut, empty stays empty', () => {
  assert.ok(summarizeBrief('word '.repeat(200)).length <= 280);
  assert.equal(summarizeBrief('no full stop here'), 'no full stop here');
  assert.equal(summarizeBrief('```\ncode only\n```'), '');
  assert.equal(summarizeBrief(''), '');
});

test('splitPlan: brief first, then dated follow-ups in order', () => {
  const r = splitPlan('Brief\n\n## Follow-up 2026-01-02 09:30\n\nBlue\n\n## Follow-up 2026-01-02 15:00\n\nRound');
  assert.equal(r.brief, 'Brief');
  assert.deepEqual(r.followups.map((f) => f.text), ['Blue', 'Round']);
  assert.equal(r.followups[0]!.at.toISOString(), '2026-01-02T09:30:00.000Z');
  assert.deepEqual(splitPlan('').followups, []);
});

test('formatRequests: summary, brief and every follow-up with status; not recorded when missing', () => {
  const t = formatRequests({
    summary: 'Add a button.', brief: 'Add a button.\nMore.',
    followups: [
      { kind: 'followup', text: 'Make it blue', status: 'ran', createdAt: '2026-01-02T09:30:00Z', runUrl: 'https://r/1' },
      { kind: 'steer', text: 'Stop, do X', status: 'dropped', createdAt: '2026-01-02T10:00:00Z' },
    ],
  });
  assert.match(t, /What was asked for: Add a button\./);
  assert.match(t, /Original brief:\nAdd a button\.\nMore\./);
  assert.match(t, /1\. Follow-up, 2026-01-02T09:30:00Z \(ran\) https:\/\/r\/1:\nMake it blue/);
  assert.match(t, /2\. Steer, .* \(dropped\):\nStop, do X/);
  assert.match(formatRequests({ summary: null, brief: null, followups: [] }), /Brief not recorded/);
});

test('seed: every follow-up round has a request to show', () => {
  const rounds = TASKS.flatMap((t) => roundsFor(t)).filter((r) => r.kind === 'followup' || r.kind === 'steer');
  assert.ok(rounds.length > 0 && rounds.every((r) => r.brief));
});
