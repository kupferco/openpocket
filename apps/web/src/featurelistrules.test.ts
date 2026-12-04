import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  FEATURE_LIST_CHIPS, defaultFeatureChip, featureArchived, featureChipCounts, featureListStage, featureProgressLabel,
  featureRowsFor, featureScopeCounts, featuresInScope, type FeatureListInput,
} from './featurelistrules';

const NOW = Date.parse('2026-12-10T12:00:00Z');
const DAY = 86_400_000;
const ago = (d: number) => new Date(NOW - d * DAY).toISOString();
const f = (o: Partial<FeatureListInput> = {}): FeatureListInput => ({ state: 'open', stage: 'building', createdAt: ago(30), updatedAt: ago(1), ...o });

describe('feature list rules', () => {
  it('has the chips Building, Deploying, Live and no Needs action or Awaiting', () => {
    expect(FEATURE_LIST_CHIPS.map((c) => c.label)).toEqual(['Building', 'Deploying', 'Live']);
  });
  it('puts an open building feature under Building, empty ones too', () => {
    expect(featureListStage(f(), NOW)).toBe('building');
  });
  it('puts going out, waiting for checks, staging and QA under Deploying', () => {
    expect(featureListStage(f({ state: 'going_out' }), NOW)).toBe('deploying');
    expect(featureListStage(f({ going: true }), NOW)).toBe('deploying');
    expect(featureListStage(f({ prodState: 'checking' }), NOW)).toBe('deploying');
    for (const stage of ['on_staging', 'ready_for_qa', 'qa_approved']) expect(featureListStage(f({ stage }), NOW)).toBe('deploying');
  });
  it('one going out and three waiting all show under Deploying', () => {
    const rows = [f({ state: 'going_out' }), f({ prodState: 'checking' }), f({ stage: 'on_staging' }), f({ stage: 'qa_approved' }), f()];
    expect(featureChipCounts(rows, NOW).map((c) => c.count)).toEqual([1, 4, 0]);
  });
  it('puts live under Live and closed nowhere in Active', () => {
    expect(featureListStage(f({ state: 'live', stage: 'live' }), NOW)).toBe('live');
    expect(featureListStage(f({ state: 'closed' }), NOW)).toBeNull();
  });
  it('archives 7 days after Live or Closed, never an open one', () => {
    expect(featureArchived(f({ state: 'live', updatedAt: ago(6) }), NOW)).toBe(false);
    expect(featureArchived(f({ state: 'live', updatedAt: ago(8) }), NOW)).toBe(true);
    expect(featureArchived(f({ state: 'closed', updatedAt: ago(8) }), NOW)).toBe(true);
    expect(featureArchived(f({ updatedAt: ago(100) }), NOW)).toBe(false);
    expect(featureListStage(f({ state: 'live', updatedAt: ago(8) }), NOW)).toBeNull();
  });
  it('lets a hand choice win either way', () => {
    expect(featureArchived(f({ archiveOverride: 'archived' }), NOW)).toBe(true);
    expect(featureArchived(f({ state: 'live', updatedAt: ago(30), archiveOverride: 'active' }), NOW)).toBe(false);
    expect(featureListStage(f({ state: 'live', updatedAt: ago(30), archiveOverride: 'active' }), NOW)).toBe('live');
  });
  it('scopes: Active, Archive, and an always empty Backlog', () => {
    const rows = [f(), f({ state: 'live', updatedAt: ago(9) }), f({ state: 'closed', updatedAt: ago(1) })];
    expect(featuresInScope('active', rows, NOW)).toHaveLength(1);
    expect(featuresInScope('archive', rows, NOW)).toHaveLength(1);
    expect(featuresInScope('backlog', rows, NOW)).toHaveLength(0);
    expect(featureScopeCounts(rows, NOW)).toEqual({ active: 1, backlog: 0, archive: 1 });
  });
  it('counts add up: every active feature is in exactly one chip', () => {
    const rows = [f(), f({ state: 'going_out' }), f({ state: 'live' }), f({ stage: 'ready_for_qa' })];
    const total = featureChipCounts(rows, NOW).reduce((n, c) => n + c.count, 0);
    expect(total).toBe(featuresInScope('active', rows, NOW).length);
    expect(featureRowsFor('deploying', rows, NOW)).toHaveLength(2);
  });
  it('opens on the first chip with something in it', () => {
    expect(defaultFeatureChip([f()], NOW)).toBe('building');
    expect(defaultFeatureChip([f({ state: 'going_out' }), f({ state: 'live' })], NOW)).toBe('deploying');
    expect(defaultFeatureChip([f({ state: 'live' })], NOW)).toBe('live');
    expect(defaultFeatureChip([], NOW)).toBe('building');
  });
  it('says progress, "1 task" for a one-task feature', () => {
    expect(featureProgressLabel(0, 0)).toBe('No tasks yet');
    expect(featureProgressLabel(1, 1)).toBe('1 task');
    expect(featureProgressLabel(3, 4)).toBe('3 of 4 tasks');
  });
  it('never uses the word solo', () => {
    expect(readFileSync(new URL('./featurelistrules.ts', import.meta.url), 'utf8')).not.toMatch(/\bsolo\b/i);
  });
});
