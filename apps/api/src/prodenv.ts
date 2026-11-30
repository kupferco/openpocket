// Final production approval (OP #661). The prod deploy job names its GitHub environment from the repo variable
// OPENPOCKET_PROD_ENVIRONMENT, falling back to "production" (the protected one, with required reviewers) when the
// variable is not set. A project on "OpenPocket approval is enough" points the job at an environment that has no
// reviewers; "Also require approval on GitHub" points it back at "production". Changing the variable needs the
// token's "Variables: read and write" permission, which OpenPocket already uses for OPENPOCKET_PREVIEW_HOST.
import type { ProdApproval } from './repos/projects.js';

export const PROD_ENV_VARIABLE = 'OPENPOCKET_PROD_ENVIRONMENT';
export const PROTECTED_ENV = 'production';
export const OPEN_ENV = 'production-openpocket';

export function prodEnvironmentFor(a: ProdApproval): string {
  return a === 'github_approval' ? PROTECTED_ENV : OPEN_ENV;
}

/** The History line for a change, or null when nothing changed. Going to "OpenPocket approval is enough" says what stops. */
export function approvalChangeNote(from: ProdApproval, to: ProdApproval, via: string): string | null {
  if (from === to) return null;
  const where = via === 'web' ? 'in the web app' : via === 'mcp' ? 'through MCP' : `by ${via}`;
  return to === 'voice_confirm'
    ? `Final production approval was set to "OpenPocket approval is enough" ${where}. Production deploys no longer wait for a review on GitHub.`
    : `Final production approval was set to "Also require approval on GitHub" ${where}. Production deploys wait for a review on GitHub.`;
}
