import test from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN_SECTIONS, SETUP_STEPS, TOUR, canContinue, dotState, freshSetup, suggestCode, suggestSlug, taskKeyHelp, timelineFill, skipStep, tourDone, tourFor, tourNext, EMPTY_TOUR } from './firstrun.ts';

test('onboarding has four steps and the demo steps live in the tour', () => {
  assert.equal(SETUP_STEPS.length, 4);
  assert.equal(TOUR.length, 10);
});

test('the last tour step points at Machines in the admin menu', () => {
  const last = TOUR[TOUR.length - 1]!;
  assert.equal(last.target, 'admin-machines');
  assert.equal(last.section, 'machines');
  assert.ok(ADMIN_SECTIONS.some(([id]) => id === 'machines'));
  assert.ok(tourDone(tourNext(TOUR.length - 1)));
});

test('timeline fill and dots follow the step', () => {
  assert.equal(timelineFill(0), 0);
  assert.equal(timelineFill(3), 75);
  assert.equal(timelineFill(9), 75);
  assert.deepEqual([0, 1, 2, 3].map((n) => dotState(n, 2)), ['done', 'done', 'now', 'todo']);
});

test('AI step needs a choice, and the chosen option really set up', () => {
  const s = { ...freshSetup(), step: 2 };
  assert.equal(canContinue(s), false);
  assert.equal(canContinue({ ...s, ai: { copilot: true, key: false } }), false, 'Copilot chosen but not connected');
  assert.equal(canContinue({ ...s, ai: { copilot: true, key: false }, copilotOk: true }), true);
  assert.equal(canContinue({ ...s, ai: { copilot: false, key: true } }), false);
  assert.equal(canContinue({ ...s, ai: { copilot: false, key: true }, keyOk: true }), true);
  assert.equal(canContinue({ ...s, ai: { copilot: true, key: true }, keyOk: true }), false, 'both chosen, Copilot not connected');
});

test('project step needs a project and a hosting choice (Vercel connected, or skipped)', () => {
  const s = { ...freshSetup(), step: 3, name: 'Bakery', types: ['website' as const], slug: 'bakery', code: 'BAK' };
  assert.equal(canContinue({ ...s, host: 'skip', slug: 'Bad Slug' }), false, 'repo name must be a slug');
  assert.equal(canContinue({ ...s, host: 'skip', code: 'x' }), false, 'task code must be 2-8 letters or digits');
  assert.equal(freshSetup().host, null, 'neither hosting choice is selected at first');
  assert.equal(canContinue(s), false);
  assert.equal(canContinue({ ...s, host: 'skip' }), true);
  assert.equal(canContinue({ ...s, host: 'now' }), false);
  assert.equal(canContinue({ ...s, host: 'now', hostConnected: true }), true);
  assert.equal(canContinue({ ...s, mode: 'existing', pick: null, host: 'skip' }), false);
  assert.equal(canContinue({ ...s, mode: 'existing', pick: 'Recipe Box', host: 'skip' }), true);
});

test('repo name and task code are suggested from the project name', () => {
  assert.equal(suggestSlug('Bakery Orders!'), 'bakery-orders');
  assert.equal(suggestSlug('  Café  Menu '), 'cafe-menu');
  assert.equal(suggestCode('Bakery orders'), 'BO');
  assert.equal(suggestCode('Bakery'), 'BAK');
  assert.equal(suggestCode(''), '');
});

test('the tour points at targets the real board has', () => {
  assert.deepEqual(TOUR.map((t) => t.target), ['create', 'views', 'task', 'preview', 'approve', 'tab-live', 'menu-admin', 'admin-stats', 'admin-side', 'admin-machines']);
});

test('an empty account gets a short tour: welcome, New task, List/Board, Create task', () => {
  const steps = tourFor(false);
  assert.deepEqual(steps.map((t) => t.target), ['', 'create', 'views', 'create-empty']);
  assert.equal(steps, EMPTY_TOUR);
  // Nothing that needs a task, the live tab or the admin pages: no step can land over unrelated parts of the page.
  for (const bad of ['task', 'preview', 'approve', 'tab-live', 'menu-admin']) assert.ok(!steps.some((t) => t.target === bad), bad);
  assert.ok(steps.every((t) => t.view === 'board'));
});

test('an account with tasks keeps the full tour', () => {
  assert.equal(tourFor(true), TOUR);
  assert.equal(tourFor(true).length, 10);
});

test('a step with no target on screen is dropped, so the count follows the steps shown', () => {
  const r = skipStep(TOUR, 2);
  assert.equal(r.steps.length, 9);
  assert.equal(r.steps[r.i]!.target, 'preview');
  assert.ok(!r.steps.some((t) => t.target === 'task'));
  const b = skipStep(r.steps, 2, true);
  assert.equal(b.i, 1);
  assert.ok(tourDone(tourNext(3, EMPTY_TOUR), EMPTY_TOUR));
});

test('the progress bar says what the sketch says', () => {
  assert.deepEqual(SETUP_STEPS.map((x) => [x.label, x.badge]), [['Sign in', 'GitHub'], ['Allow access', 'GitHub'], ['Choose your AI', 'AI provider'], ['Start a project', 'Hosting provider']]);
});

test('task key: initials of up to four words, or the first three letters of one word', () => {
  assert.equal(suggestCode('Bakery orders'), 'BO');
  assert.equal(suggestCode('My very big bakery shop'), 'MVBB');
  assert.equal(suggestCode('Bakery'), 'BAK');
  assert.equal(suggestCode('Io'), 'IO');
});

test('the task key help follows the key and keeps the settings sentence', () => {
  assert.match(taskKeyHelp(''), /like BO-1, BO-2\./);
  assert.match(taskKeyHelp('MVBB'), /like MVBB-1, MVBB-2\. You can change it later in project settings\.$/);
});

test('"Allow access" waits for the GitHub install; CAD and Something else are not part of the saved types', () => {
  const s = { ...freshSetup(), step: 1 };
  assert.equal(canContinue(s, false), false);
  assert.equal(canContinue(s, true), true);
  const p = { ...freshSetup(), step: 3, name: 'Bakery', slug: 'bakery', code: 'BAK', host: 'skip' as const };
  assert.equal(canContinue({ ...p, types: [], also: ['cad'] }), false, 'only CAD ticked: nothing the project data can hold');
  assert.equal(canContinue({ ...p, types: ['website'], also: ['cad', 'other'] }), true);
});

test('the journey is defined once: landing, then four steps with the sketch labels', async () => {
  const { JOURNEY } = await import('./firstrun.ts');
  assert.deepEqual(JOURNEY.map((j) => j.label), ['Landing', 'Sign in', 'Allow access', 'Choose your AI', 'Start a project']);
  assert.deepEqual(SETUP_STEPS.map((j) => j.badge), ['GitHub', 'GitHub', 'AI provider', 'Hosting provider']);
});
