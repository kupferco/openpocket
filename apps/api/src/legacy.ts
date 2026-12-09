// The alias layer from the Viber → OpenPocket rename. Everything that still
// answers to an old "viber" name lives here, so it can be removed in one go
// (plan step D2). Old names keep working for one release and log a warning.

const warned = new Set<string>();

// The new name wins; the old one is read (and warned about once) when the new one is unset.
export function envWithAlias(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const oldName = name.replace(/^OPENPOCKET_/, 'VIBER_');
  const current = env[name];
  if (current !== undefined && current !== '') return current;
  const old = env[oldName];
  if (old !== undefined && old !== '') {
    if (!warned.has(oldName)) {
      warned.add(oldName);
      console.warn(`${oldName} is the old name of ${name}. It still works for now; rename it.`);
    }
    return old;
  }
  return current;
}

// Old workflow file: apps onboarded before the rename still have it, and runs that
// started under it are still found.
export const LEGACY_WORKFLOW_FILE = 'viber.yml';

// The old session cookie, so signing in survives the upgrade.
export const LEGACY_COOKIE = 'viber_session';

// Prefix of the lines the coding session ends its final message with
// (`OpenPocket-Todo:`), of the `-Task:` trailer in PR bodies and of task titles
// ("OpenPocket #12: ..."). The old "Viber" form is still read, never written.
export const NAME = '(?:OpenPocket|Viber)';

// The marker an app's deploy prints when only the owner can continue.
export const MANUAL_MARKERS = ['::openpocket-manual::', '::viber-manual::'];

// Marker comments of the CLAUDE.md block written into apps before the rename.
export const LEGACY_BLOCK = { start: '<!-- viber:start -->', end: '<!-- viber:end -->' };

// The repo secrets onboarding used to write, still written next to the new ones.
export const LEGACY_SECRETS = (url: string, hookSecret: string, pushToken: string): Array<[string, string]> => [
  ['VIBER_URL', url],
  ['VIBER_HOOK_SECRET', hookSecret],
  ['VIBER_PUSH_TOKEN', pushToken],
];

// Old secret names the workflow also reads, so they can't be listed as extra secrets.
export const LEGACY_SECRET_NAMES = ['VIBER_URL', 'VIBER_HOOK_SECRET', 'VIBER_PUSH_TOKEN'];

/** The old product name as a word, built from pieces so only this file spells it. Used to keep it out of written text (project memory). */
export const mentionsLegacyName = (text: string): boolean => new RegExp(`\\b${['vi', 'ber'].join('')}`, 'i').test(text);
