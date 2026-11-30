// A node test reporter that names what failed (plan #633, part 1). Used next to the normal reporter:
//   --test-reporter=spec --test-reporter-destination=stdout --test-reporter=<this file> --test-reporter-destination=stdout
// It prints nothing while tests run. At the end it prints one line per failure, the last lines of the log:
//   FAIL apps/api/src/foo.test.ts > suite > test name: assertion message (apps/api/src/foo.test.ts:12)
// and, when GitHub sets them, writes the same list to the job summary and as ::error annotations.
// OPENPOCKET_TEST_RESULT=<file> also stores {tests, passed, failed, seconds, failures} as JSON, which is where
// "tests selected / total" and test seconds are recorded for the task flow efficiency score (#423).
// The process exit code is not touched: node sets it from the results.
import { appendFileSync, writeFileSync } from 'node:fs';
import { relative, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

export const repoPath = (file, root = REPO_ROOT) => {
  if (!file) return '';
  const p = String(file).startsWith('file:') ? fileURLToPath(file) : String(file);
  const rel = isAbsolute(p) ? relative(root, p) : p;
  return rel.split(sep).join('/');
};

// First useful line of an error: the assertion message, not the diff or the stack.
export function errorMessage(err) {
  if (!err) return '';
  const inner = err.cause && typeof err.cause === 'object' ? err.cause : err;
  // Assertion messages put the values on a later line ("Expected values to be strictly equal:", "1 !== 2").
  const lines = String(inner.message ?? inner).split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 2);
  return lines.join(' ').replace(/\s+/g, ' ').slice(0, 240);
}

// A test:fail event that names a leaf failure. A suite fails with "N subtests failed" when a child failed;
// the child has its own event, so the suite would only repeat it.
export function isLeafFailure(data) {
  const type = data?.details?.error?.failureType ?? data?.details?.error?.cause?.failureType;
  return type !== 'subtestsFailed';
}

// One failure as a record: { file, line, name, message }. `path` is the suite chain when known.
export function toFailure(data, path = [], root = REPO_ROOT) {
  return {
    file: repoPath(data.file, root),
    line: data.line ?? null,
    name: [...path, data.name].join(' > '),
    message: errorMessage(data.details?.error),
  };
}

export const failureLine = (f) => `FAIL ${f.file ? `${f.file} > ` : ''}${f.name}${f.message ? `: ${f.message}` : ''}${f.file && f.line ? ` (${f.file}:${f.line})` : ''}`;

const esc = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
export const annotation = (f) => `::error file=${esc(f.file).replace(/,/g, '%2C')}${f.line ? `,line=${f.line}` : ''},title=${esc('Test failed').replace(/,/g, '%2C')}::${esc(f.name + (f.message ? `: ${f.message}` : ''))}`;

export function summaryMarkdown(r, label = '') {
  const head = `### Tests${label ? ` (${label})` : ''}: ${r.failed ? `${r.failed} failed of ${r.tests}` : `${r.passed} passed`} in ${r.seconds}s`;
  if (!r.failures.length) return `${head}\n`;
  const rows = r.failures.map((f) => `- \`${f.file || 'unknown file'}\` > ${f.name.replace(/`/g, "'")}${f.message ? `: ${f.message.replace(/`/g, "'")}` : ''}`);
  return `${head}\n\n${rows.join('\n')}\n`;
}

export function finish(state, { env = process.env, write = (s) => process.stdout.write(s), append = appendFileSync, save = writeFileSync } = {}) {
  const r = { tests: state.tests, passed: state.passed, failed: state.failures.length, seconds: Math.round((state.end - state.start) / 100) / 10, failures: state.failures };
  const out = [];
  if (r.failures.length) {
    out.push('', `${r.failures.length} test${r.failures.length === 1 ? '' : 's'} failed:`, ...r.failures.map(failureLine));
    if (env.GITHUB_ACTIONS) out.push(...r.failures.map(annotation));
  }
  write(out.length ? out.join('\n') + '\n' : '');
  try { if (env.GITHUB_STEP_SUMMARY) append(env.GITHUB_STEP_SUMMARY, summaryMarkdown(r, env.OPENPOCKET_TEST_LABEL ?? '') + '\n'); } catch { /* the summary is a nicety */ }
  try { if (env.OPENPOCKET_TEST_RESULT) save(env.OPENPOCKET_TEST_RESULT, JSON.stringify(r)); } catch { /* so is the record */ }
  return r;
}

export default async function* reporter(source) {
  const state = { tests: 0, passed: 0, failures: [], start: Date.now(), end: Date.now() };
  const lines = [];
  const sink = (s) => lines.push(s);
  for await (const { type, data } of source) {
    if (type === 'test:pass' && data.details?.type !== 'suite') { state.tests++; state.passed++; }
    if (type === 'test:fail') {
      if (data.details?.type !== 'suite') state.tests++;
      if (isLeafFailure(data)) state.failures.push(toFailure(data, []));
    }
  }
  state.end = Date.now();
  finish(state, { write: sink });
  yield lines.join('');
}
