import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { TaskTable } from './TaskTable.tsx';
import { FEATURE_COLUMNS, listColumns, rowKeyOpens, rowTapOpens } from './tasktablerules.ts';

const task = (id: number, feature: boolean) => ({ id, ref: `OP-${id}`, title: `Task ${id}`, projectName: 'P', status: { key: 'ready', stage: 'Review', label: 'Ready' }, state: 'ready', updatedAt: new Date(0).toISOString(), feature: feature ? { id: 3, number: 31, title: 'Big feature' } : null }) as never;

/** Every element in the tree TaskTable returns, found by calling the component (it has no hooks). */
function walk(n: ReactNode, out: ReactElement<Record<string, unknown>>[] = []) {
  if (Array.isArray(n)) n.forEach((c) => walk(c, out));
  else if (isValidElement(n)) { out.push(n as ReactElement<Record<string, unknown>>); walk((n.props as { children?: ReactNode }).children, out); }
  return out;
}
const rowsOf = (columns: Parameters<typeof TaskTable>[0]['columns'], onOpen: (t: never) => void) =>
  walk(TaskTable({ columns, rows: [{ task: task(7, true), status: 'ok', stage: 'x' }], onOpen: onOpen as never, now: 0 })).filter((e) => e.type === 'tr' && (e.props.className as string)?.includes('click'));
const target = (selectors: string[]) => ({ closest: (sel: string) => (selectors.some((s) => sel.split(', ').includes(s)) ? {} : null) });

test('both pages render their rows through the one TaskTable and own no row, click or layout code', () => {
  for (const f of ['App.tsx', 'features.tsx']) {
    const src = readFileSync(new URL(`./${f}`, import.meta.url), 'utf8');
    assert.match(src, /<TaskTable\b/, `${f} renders TaskTable`);
    assert.doesNotMatch(src, /<table\b|<tr\b/, `${f} has no table markup of its own`);
  }
  assert.doesNotMatch(readFileSync(new URL('./features.tsx', import.meta.url), 'utf8'), /closest\(/, 'the feature page has no click guard of its own');
  assert.doesNotMatch(readFileSync(new URL('./features.css', import.meta.url), 'utf8'), /\.ft \.bd-table/, 'the feature page has no layout rules for the table');
  assert.doesNotMatch(readFileSync(new URL('./board.css', import.meta.url), 'utf8'), /@media[^{]*\{\s*\.tm \.bd-table \.c-(type|feat)/, 'no hand-written media rule hides the columns');
});

test('a click on a row opens the task window, on the Tasks list columns and the feature page columns alike', () => {
  for (const columns of [listColumns({ selecting: false, showStage: false }), FEATURE_COLUMNS]) {
    const opened: number[] = [];
    const [tr] = rowsOf(columns, (t: { id: number }) => { opened.push(t.id); });
    assert.ok(tr, 'a row renders');
    (tr.props.onClick as (e: unknown) => void)({ target: target([]) }); // the row, a cell or the title button
    assert.deepEqual(opened, [7]);
    (tr.props.onClick as (e: unknown) => void)({ target: target(['a']) }); // the ID link keeps its own job
    (tr.props.onClick as (e: unknown) => void)({ target: target(['.bd-rowact']) }); // a decision button keeps its own
    assert.deepEqual(opened, [7]);
    assert.equal(tr.props.tabIndex, 0);
    (tr.props.onKeyDown as (e: unknown) => void)({ key: 'Enter', target: 'row', currentTarget: 'row', preventDefault() {} });
    assert.deepEqual(opened, [7, 7]);
  }
});

test('the tap and key rules', () => {
  assert.equal(rowTapOpens(target([])), true);
  assert.equal(rowTapOpens(target(['a'])), false);
  assert.equal(rowKeyOpens('Enter'), true);
  assert.equal(rowKeyOpens('a'), false);
});

test('the Feature name shows under the title whenever the table has a Feature column, and not on the feature page', () => {
  const chips = (columns: Parameters<typeof TaskTable>[0]['columns']) => walk(TaskTable({ columns, rows: [{ task: task(7, true), status: 'ok', stage: 'x' }], onOpen: () => undefined, now: 0 })).filter((e) => e.props.className === 'tm-featchip');
  assert.equal(chips(listColumns({ selecting: false, showStage: false })).length, 1);
  assert.equal(chips(FEATURE_COLUMNS).length, 0);
});
