import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ManualSteps } from './StepList.tsx';
import { stepParts } from './tasks.ts';

test('every OpenPocket-Step line is rendered as visible, numbered text', () => {
  const lines = [
    'In Vercel, choose Add New > Project, import acme/webapp, and set Root Directory to apps/landing',
    'On your Pi, run `git checkout feat/x`',
  ];
  const html = renderToStaticMarkup(createElement(ManualSteps, { steps: lines.map(stepParts) }));
  assert.match(html, /Your steps \(2\)/);
  assert.match(html, /1\.<\/span> In Vercel, choose Add New &gt; Project, import acme\/webapp, and set Root Directory to apps\/landing/);
  assert.match(html, /2\.<\/span> On your Pi, run/);
  assert.match(html, /git checkout feat\/x/);
  assert.ok(!html.includes('<details'), 'steps are not hidden in a fold');
});
