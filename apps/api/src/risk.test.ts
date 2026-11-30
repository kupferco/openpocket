import { describe, it, test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreRisk, updateRisk, riskLevel, sensitiveAreas, AI_FIX_POINTS } from './risk.js';

describe('scoreRisk', () => {
  it('orders kinds by risk', () => {
    const s = (kind: any) => scoreRisk({ kind, kindAlso: [], files: ['a.ts'] }).score;
    assert.ok((s('planning')) < (s('review')));
    assert.ok((s('review')) < (s('preview')));
    assert.ok((s('preview')) < (s('workflow')));
    assert.ok((s('workflow')) < (s('database')));
  });
  it('uses the riskiest of kind and also', () => {
    assert.equal(scoreRisk({ kind: 'preview', kindAlso: ['database'], files: [] }).score, 0.8);
  });
  it('scores money, privacy and security paths high', () => {
    for (const f of ['src/payments/charge.ts', 'api/stripe.ts', 'src/gdpr/erase.ts', 'src/auth/session.ts', '.env.example']) {
      const r = scoreRisk({ kind: 'review', kindAlso: [], files: [f] });
      assert.ok((r.score) >= (0.85));
      assert.equal(riskLevel(r.score), 'high');
      assert.ok((r.reasons.join()).includes('touches'));
    }
  });
  it('does not flag harmless paths', () => {
    assert.deepEqual(sensitiveAreas(['src/ui/Button.tsx', 'README.md', 'src/authors.ts']), []);
  });
  it('adds a little for big diffs and stays within 0..1', () => {
    const many = Array.from({ length: 50 }, (_, i) => `f${i}.ts`);
    const r = scoreRisk({ kind: 'database', kindAlso: [], files: [...many, 'auth/x.ts'] });
    assert.ok((r.score) <= (1));
    assert.equal(scoreRisk({ kind: 'preview', kindAlso: [], files: many }).score, 0.45);
  });
  it('treats an unknown kind like preview', () => {
    assert.equal(scoreRisk({ kind: null, kindAlso: [], files: [] }).score, 0.35);
  });
});

describe('updateRisk', () => {
  const prev = { score: 0.35, reasons: ['preview change'] };
  const low = { score: 0.1, reasons: ['review change'] };
  it('lowers for preview, review and planning', () => {
    for (const k of ['preview', 'review', 'planning'] as const) assert.partialDeepStrictEqual(updateRisk(prev, low, k, []), { score: 0.1, lowered: true });
  });
  it('never lowers database or workflow, also in also', () => {
    assert.equal(updateRisk({ score: 0.8, reasons: ['x'] }, low, 'database', []).score, 0.8);
    assert.equal(updateRisk(prev, low, 'workflow', []).score, 0.35);
    assert.partialDeepStrictEqual(updateRisk(prev, low, 'review', ['database']), { score: 0.35, lowered: false });
  });
  it('raises freely and starts from nothing', () => {
    assert.partialDeepStrictEqual(updateRisk(low, prev, 'database', []), { score: 0.35, lowered: false });
    assert.partialDeepStrictEqual(updateRisk(null, low, 'review', []), { score: 0.1 });
  });
});

test('an AI fix adds risk points and says so', () => {
  const a = scoreRisk({ kind: 'preview', kindAlso: [], files: ['a.ts'] });
  const b = scoreRisk({ kind: 'preview', kindAlso: [], files: ['a.ts'], aiFixes: 2 });
  assert.equal(b.score, Math.round((a.score + 2 * AI_FIX_POINTS) * 100) / 100);
  assert.match(b.reasons.join(), /2 AI fixes/);
});
