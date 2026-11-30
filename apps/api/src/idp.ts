// Identity providers for /authorize (OP T10, T11).
import { config } from './config.js';
import { safeEqual } from './crypto.js';
import { SINGLE_USER_ID } from './scope.js';
import { registerProvider } from './oauth.js';
import { GithubApp } from './githubapp.js';
import { githubProvider } from './routes/githubauth.js';

let app: GithubApp | null | undefined;
export function githubApp(): GithubApp | null {
  if (app === undefined) app = config.githubApp ? new GithubApp(config.githubApp) : null;
  return app;
}

export function registerBuiltInProviders(): void {
  // Single mode: the owner's admin password signs in as the implicit user.
  if (config.mode === 'single') {
    registerProvider({
      id: 'password',
      label: 'Sign in',
      fields: [{ name: 'password', label: 'Admin password', type: 'password' }],
      authenticate: async (input) => (safeEqual(input.password ?? '', config.adminPassword) ? SINGLE_USER_ID : null),
    });
  }
  // Multi mode: Sign in with GitHub (the GitHub App), once it is configured.
  const gh = config.mode === 'multi' ? githubApp() : null;
  if (gh) registerProvider(githubProvider(gh, () => config.publicUrl));
}
