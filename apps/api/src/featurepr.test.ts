import test from 'node:test';
import assert from 'node:assert/strict';
import { featurePrUrl } from './featurepr.js';

const base = { repoOwner: 'acme', repoName: 'shop', branch: 'release/3-new-cart', prNumber: null, headSha: 'abc' };

test('a stored pull request number links to the pull request, open or merged', () => {
  assert.equal(featurePrUrl({ ...base, prNumber: 42 }), 'https://github.com/acme/shop/pull/42');
});
test('without a pull request the compare page of the release branch', () => {
  assert.equal(featurePrUrl(base), 'https://github.com/acme/shop/compare/main...release/3-new-cart');
});
test('no release branch yet shows nothing', () => {
  assert.equal(featurePrUrl({ ...base, headSha: null }), null);
  assert.equal(featurePrUrl({ ...base, branch: '', headSha: null }), null);
});
test('uses the project repo, never a fixed one', () => {
  assert.match(featurePrUrl({ ...base, repoOwner: 'other', repoName: 'app' })!, /^https:\/\/github\.com\/other\/app\//);
  assert.equal(featurePrUrl({ ...base, repoOwner: '' }), null);
});
