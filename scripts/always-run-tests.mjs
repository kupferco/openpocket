// OP #637: the tests that always run, whatever changed. They read files they do not import (the whole repo, the workflows,
// the docs), so an import graph cannot see what breaks them.
//
// OP #778: a test file that scans the repo is found by reading it (`SCANNING_PATTERNS`, applied in `affected-tests.mjs`), so
// it is always-run without anyone remembering to list it. This list is only for guards the patterns cannot see.
export const ALWAYS_RUN = [
  'apps/api/src/guides.test.ts',
  'apps/api/src/stagingsync.test.ts',
];

// A test file that does any of these looks at files by walking the repo or a directory, not by importing them.
export const SCANNING_PATTERNS = [/['"]ls-files['"]/, /\breaddirSync\(/, /\breaddir\(/, /\bglobSync\(/];

export const isScanningTest = (src) => SCANNING_PATTERNS.some((p) => p.test(src));
