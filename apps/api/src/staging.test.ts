import assert from 'node:assert/strict';
import { test } from 'node:test';
import { backBlocker, effectiveRules, nextForStaging, nextStep, prodBlocker, qaBlocker, queuePosition, stageAnnouncement, stagingBlocker, stagingQueue, type SlotView } from './staging.js';

const off = { useStaging: false, requireQa: false };
const stg = { useStaging: true, requireQa: false };
const qa = { useStaging: true, requireQa: true };

test('turning staging off turns QA off', () => {
  assert.deepEqual(effectiveRules({ useStaging: false, requireQa: true }), off);
  assert.deepEqual(effectiveRules(qa), qa);
});

test('Next is labelled by what it does and prod is locked until QA approves', () => {
  assert.deepEqual([nextStep(off, 'building').action, nextStep(off, 'building').label], ['to_prod', 'Approve']);
  assert.equal(nextStep(stg, 'building').label, 'Deploy to staging');
  assert.equal(nextStep(stg, 'building').canSkipStaging, true);
  assert.equal(nextStep(qa, 'building').label, 'Ready for QA');
  assert.equal(nextStep(qa, 'building').canSkipStaging, false);
  assert.match(nextStep(qa, 'ready_for_qa').held ?? '', /locked until QA approves/);
  assert.equal(nextStep(qa, 'qa_approved').action, 'to_prod');
  assert.equal(nextStep(stg, 'on_staging').action, 'to_prod');
  assert.equal(nextStep(qa, 'live').action, 'none');
});

test('prod: staging off goes straight; QA required needs QA; staging without QA may be skipped (prod first)', () => {
  assert.equal(prodBlocker(off, 'building', false), null);
  assert.match(prodBlocker(qa, 'building', true) ?? '', /QA approval is required/);
  assert.match(prodBlocker(qa, 'ready_for_qa', false) ?? '', /locked/);
  assert.equal(prodBlocker(qa, 'qa_approved', false), null);
  assert.match(prodBlocker(stg, 'building', false) ?? '', /staging first/);
  assert.equal(prodBlocker(stg, 'building', true), null);
  assert.equal(prodBlocker(stg, 'on_staging', false), null);
});

test('back and QA decisions', () => {
  assert.equal(backBlocker('open', 'ready_for_qa'), null);
  assert.match(backBlocker('open', 'building') ?? '', /already building/);
  assert.match(backBlocker('going_out', 'qa_approved') ?? '', /going out/);
  assert.equal(qaBlocker(qa, 'open', 'ready_for_qa'), null);
  assert.match(qaBlocker(stg, 'open', 'on_staging') ?? '', /not required/);
  assert.match(qaBlocker(qa, 'open', 'building') ?? '', /not waiting/);
  assert.match(qaBlocker(qa, 'open', 'qa_approved') ?? '', /already approved/);
});

test('staging holds one feature; the queue is in request order', () => {
  const f = (id: number, stagingState: string | null, at: string | null): SlotView => ({ id, number: id, state: 'open', stagingState, stagingRequestedAt: at });
  const all = [f(1, 'on_staging', null), f(2, 'queued', '2026-01-01T10:05:00Z'), f(3, 'queued', '2026-01-01T10:01:00Z'), f(4, null, null)];
  assert.equal(stagingBlocker(all, 2), 'Staging is busy with feature #1.');
  assert.equal(stagingBlocker(all, 1), null, 'the holder is not blocked by itself');
  assert.deepEqual(stagingQueue(all).map((r) => r.id), [3, 2]);
  assert.equal(nextForStaging(all), null, 'nobody goes in while the slot is held');
  const freed = all.map((r) => (r.id === 1 ? { ...r, stagingState: null } : r));
  assert.equal(nextForStaging(freed)?.id, 3);
  assert.equal(queuePosition(freed, 2), 2);
  assert.equal(queuePosition(freed, 4), null);
});

test('stage announcements are four-part and carry the reason when given', () => {
  const a = stageAnnouncement('ready_for_qa', { number: 3, title: 'Checkout' }, null);
  assert.equal(a.status, 'Feature ready for QA');
  assert.equal(a.body, null);
  assert.match(a.summary, /feature #3 Checkout/);
  assert.equal(stageAnnouncement('qa_sent_back', { number: 3, title: 'Checkout' }, 'Button is blue').body, 'Reason: Button is blue');
});
