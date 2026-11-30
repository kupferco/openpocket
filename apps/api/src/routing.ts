// Engine routing (OP T22, plan 6.3). Pure: what engine a new task of a project uses.
//  1. the project's engine, when set;
//  2. hosted (multi): the engine the user chose; Copilot not assignable on the repo means "add a Claude API key";
//  3. single (self-host): the configured default (DEFAULT_ENGINE).
// Subscription tokens are rejected in hosted mode (apikey.ts, and the boot check in config.ts).
import { CLAUDE_ACTIONS } from './engine.js';
import { COPILOT } from './copilotengine.js';

export interface RouteInput {
  mode: 'single' | 'multi';
  projectEngine: string | null;
  userEngine: string | null;
  configuredDefault: string;
  /** Whether Copilot can be assigned on this repo; null = not checked yet. */
  copilotAssignable: boolean | null;
  hasApiKey: boolean;
}

export type Route = { engine: string; rule: 1 | 2 | 3 } | { engine: null; rule: 2; needs: 'api_key'; reason: string };

export function routeEngine(i: RouteInput): Route {
  if (i.projectEngine) return { engine: i.projectEngine, rule: 1 };
  if (i.mode === 'multi') {
    const chosen = i.userEngine ?? (i.hasApiKey ? CLAUDE_ACTIONS : null);
    if (chosen === COPILOT && i.copilotAssignable === false) {
      return i.hasApiKey
        ? { engine: CLAUDE_ACTIONS, rule: 2 }
        : { engine: null, rule: 2, needs: 'api_key', reason: 'Copilot is not available on this repo. Add a Claude API key to use Claude instead.' };
    }
    if (chosen) return { engine: chosen, rule: 2 };
    return { engine: null, rule: 2, needs: 'api_key', reason: 'Choose how OpenPocket should do the coding: your Claude API key, or GitHub Copilot.' };
  }
  return { engine: i.configuredDefault, rule: 3 };
}
