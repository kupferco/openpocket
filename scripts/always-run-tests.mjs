// OP #637: the tests that always run, whatever changed. One list, one file.
// They read files they do not import (the whole repo, the workflows, the docs), so an import graph cannot see what
// breaks them. `affected-tests.test.mjs` fails when a test file that scans the repo is missing from this list.
export const ALWAYS_RUN = [
  'apps/api/src/legacy.test.ts',
  'apps/api/src/gates.test.ts',
  'apps/api/src/guides.test.ts',
  'apps/api/src/notifytable.test.ts',
  'apps/api/src/rawstate.test.ts',
  'apps/api/src/transitions.test.ts',
  'apps/api/src/vault.test.ts',
  'apps/api/src/featurefor.test.ts',
  'apps/api/src/refof.test.ts',
  'apps/api/src/scrub.test.ts',
  'apps/api/src/previewdatabase.test.ts',
  // The workflow-reading and config-scanning tests: they read .github/workflows or list every tracked file.
  'apps/api/src/config-guard.test.ts',
  'apps/api/src/stagingsync.test.ts',
  'apps/api/src/conflictengine.test.ts',
  'apps/api/src/previewdatabase.test.ts',
];

// A test file that does any of these looks at files by walking the repo or a directory, not by importing them.
export const SCANNING_PATTERNS = [/['"]ls-files['"]/, /\breaddirSync\(/, /\breaddir\(/, /\bglobSync\(/];
