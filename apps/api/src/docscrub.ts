// Plan and findings documents never contain the address of an OpenPocket instance (OP #677).
// One list of rules, written in the regex subset that JavaScript and `sed -E` share, so the same rules run
// in the prompt header (`scrubInstanceAddresses`) and in the workflow step "Scrub instance addresses" before the push.
export interface ScrubRule { pattern: string; js: string; sed: string }

export const SCRUB_RULES: ScrubRule[] = [
  // A link to a task page on any host becomes the relative form: https://host/?task=12 -> /?task=12
  { pattern: 'https?://[A-Za-z0-9.-]+(:[0-9]+)?/\\?task=([0-9]+)', js: '/?task=$2', sed: '/?task=\\2' },
  // A Cloud Run host of an instance (the [i] keeps the old product name out of the tree; what scrub.test.ts also refuses)
  { pattern: '(https?://)?v[i]ber-[a-z0-9]{10}-[a-z]{2}\\.a\\.run\\.app', js: '(instance address removed)', sed: '(instance address removed)' },
];

export function scrubInstanceAddresses(text: string): string {
  return SCRUB_RULES.reduce((t, r) => t.replace(new RegExp(r.pattern, 'gi'), r.js), text);
}

// The sed script the workflow runs, built from the same rules.
export const SCRUB_SED = SCRUB_RULES.map((r) => `s|${r.pattern}|${r.sed}|gI`).join('; ');

// Paths the guard covers: plan and findings documents.
export const SCRUB_PATHS = /^docs\/(plans|diagnoses)\/.+\.md$/;
