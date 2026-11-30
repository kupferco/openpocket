import { githubApp } from './idp.js';
import type { ProviderRevoke } from './account.js';

// Provider-side revoke where one exists: GitHub's user-to-server token (needs the App credentials,
// so only when the App is configured). The token goes to GitHub and nowhere else.
export const providerRevoke: ProviderRevoke = async (provider, token) => {
  if (provider !== 'github') return;
  await githubApp()?.revokeUserToken(token);
};
