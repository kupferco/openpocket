import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SCREENSHOTS_PATH, SCREENSHOTS_TITLE, screenshotsBrief, parseShotConfig, starterConfigText, shotName, screenshotRules, screenshotBriefRules, wantsScreenshotRules } from './screenshots.js';
import { claudeBlock } from './onboard.js';

test('the starter file is valid and defaults to all four variants', () => {
  const r = parseShotConfig(starterConfigText());
  assert.ok(r.ok);
  if (r.ok) assert.equal(r.config.viewports.length * r.config.themes.length, 4);
});
test('missing viewports and themes mean the default', () => {
  const r = parseShotConfig('{"command":"x","pages":[{"name":"a","path":"/"}]}');
  assert.ok(r.ok && r.config.viewports.length === 2 && r.config.themes.length === 2);
});
test('a project can narrow the variants', () => {
  const r = parseShotConfig('{"command":"x","viewports":["phone"],"themes":["dark"],"pages":[{"name":"a","path":"/","states":["open"]}]}');
  assert.ok(r.ok && r.config.viewports[0] === 'phone' && r.config.themes[0] === 'dark');
});
test('bad files are refused with a reason', () => {
  for (const t of ['nope', '[]', '{"pages":[]}', '{"command":"x","pages":[]}', '{"command":"x","viewports":["tv"],"pages":[{"name":"a","path":"/"}]}',
    '{"command":"x","pages":[{"name":"A b","path":"/"}]}', '{"command":"x","pages":[{"name":"a","path":"x"}]}',
    '{"command":"x","pages":[{"name":"a","path":"/"},{"name":"a","path":"/b"}]}']) {
    assert.equal(parseShotConfig(t).ok, false, t);
  }
});
test('image names', () => {
  assert.equal(shotName('tasks', 'expanded', 'phone', 'dark'), 'tasks-expanded-phone-dark.png');
  assert.equal(shotName('tasks', null, 'desktop', 'light'), 'tasks-desktop-light.png');
});
test('rules forbid committing PNGs and real data, and reach CLAUDE.md', () => {
  for (const t of [screenshotRules(), screenshotBriefRules()]) {
    assert.match(t, /Never commit the PNGs/);
    assert.match(t, /fake seeded data/);
  }
  assert.ok(claudeBlock('Owner', 'acme/pocket').includes('Screenshots for visual changes'));
});
test('the brief rule skips planning, CAD and projects without a preview', () => {
  assert.equal(wantsScreenshotRules({ previewKind: 'cloudrun', hasPreview: true }, 'change'), true);
  assert.equal(wantsScreenshotRules({ previewKind: 'cloudrun', hasPreview: true }, 'planning'), false);
  assert.equal(wantsScreenshotRules({ previewKind: 'cad', hasPreview: true }, 'change'), false);
  assert.equal(wantsScreenshotRules({ previewKind: 'cloudrun', hasPreview: false }, 'change'), false);
});

test('the brief names the config file, fake data and no committed images', () => {
  const b = screenshotsBrief('Demo App');
  assert.match(b, /Demo App/);
  assert.ok(b.includes(SCREENSHOTS_PATH));
  assert.match(b, /Fake data only/);
  assert.match(b, /Never commit images/);
  assert.match(b, /phone and desktop, light and dark/);
  assert.equal(SCREENSHOTS_TITLE, 'Set up screenshots');
});
