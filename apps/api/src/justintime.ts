// Just-in-time prompts (OP T35, plan 3.1 steps 10 and 12, decision 7). MCP replies ask for a provider only at the moment
// it is needed, never earlier and never twice after a "no": the Vercel account at the first preview or publish, a free Neon
// database when the task needs one. Pure over a state read by the caller, so the journeys are tested with mocks.

import { previewDatabaseReason } from './status.js';

export type Moment = 'start' | 'preview' | 'publish' | 'database';
export type Provider = 'vercel' | 'neon';

export interface JitState {
  moment: Moment;
  /** The project runs on the hosted Vercel flow (so a preview needs a Vercel account). Existing Cloud Run apps do not. */
  hostedVercel: boolean;
  vercelConnected: boolean;
  /** This project is linked to a Vercel project (needed before a database can set its variables). */
  projectLinked: boolean;
  neonConnected: boolean;
  /** The project's Neon database (branches and variables) already exists. */
  dbReady: boolean;
  /** `needs_database` was detected on the task. */
  needsDatabase: boolean;
  /** Providers the person already said no to on this task. */
  declined: readonly string[];
  vercelUrl: string;
  neonUrl: string;
}

export type Prompt = { provider: Provider; text: string } | null;

export const vercelPrompt = (moment: 'preview' | 'publish', url: string): string =>
  `${moment === 'preview' ? 'To show you a preview' : 'To publish this'} I need your Vercel account. Open this link to connect it: ${url}`;
export const neonRecommend = 'This app needs a database. I can set up a free Neon database for it, with fake data for previews and staging. Say yes to set it up.';
export const neonConnectPrompt = (url: string): string => `To set up the database I need your Neon account. Open this link, create an API key and connect it: ${url} Then say yes again.`;

/** What, if anything, to add to this reply. At most one prompt, and nothing that is not needed yet. */
export function jitPrompt(s: JitState): Prompt {
  if (s.moment === 'start') return null; // starting a task never needs a provider
  if (s.moment === 'preview' || s.moment === 'publish') {
    if (!s.hostedVercel || s.vercelConnected || s.declined.includes('vercel')) return null;
    return { provider: 'vercel', text: vercelPrompt(s.moment, s.vercelUrl) };
  }
  // database
  if (!s.needsDatabase || s.dbReady || s.declined.includes('neon')) return null;
  if (s.hostedVercel && !s.vercelConnected && !s.declined.includes('vercel')) return { provider: 'vercel', text: vercelPrompt('preview', s.vercelUrl) }; // the database sets Vercel variables: that first
  return { provider: 'neon', text: neonRecommend };
}

export type DatabaseAnswer =
  | { action: 'decline'; text: string }
  | { action: 'connect'; provider: Provider; text: string }
  | { action: 'setup' }
  | { action: 'nothing'; text: string };

/** The "yes" / "no" to the database recommendation, including "Connect Neon" when it is absent. */
export function answerDatabase(answer: 'yes' | 'no', s: Omit<JitState, 'moment'>): DatabaseAnswer {
  if (!s.needsDatabase || s.dbReady) return { action: 'nothing', text: s.dbReady ? 'The database is already set up.' : 'This task does not need a database, so nothing was set up.' };
  if (answer === 'no') return { action: 'decline', text: 'Okay, I will not set up a database for this task and will not ask again.' };
  if (s.hostedVercel && !s.vercelConnected) return { action: 'connect', provider: 'vercel', text: vercelPrompt('preview', s.vercelUrl) };
  // OP #679: no Vercel link is no dead end: previews on a machine use a local database.
  if (!s.projectLinked) return { action: 'nothing', text: previewDatabaseReason({ kind: 'local_database' }) };
  if (!s.neonConnected) return { action: 'connect', provider: 'neon', text: neonConnectPrompt(s.neonUrl) };
  return { action: 'setup' };
}
