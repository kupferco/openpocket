// Vercel previews: Vercel's GitHub app builds every PR and says so in a comment and in a
// GitHub deployment. OpenPocket reads either, so a project on Vercel needs no report hook.

export type VercelState = 'ready' | 'failed' | 'building';
export interface VercelPreview { state: VercelState; url: string | null; inspectUrl: string | null }

export interface DeploymentStatus { state: string; environmentUrl: string | null; targetUrl: string | null }
export interface Deployment { environment: string; statuses: DeploymentStatus[] }

const isVercelHost = (u: string): boolean => { try { return /(^|\.)vercel\.app$/i.test(new URL(u).hostname); } catch { return false; } };
const isInspect = (u: string): boolean => { try { return /(^|\.)vercel\.com$/i.test(new URL(u).hostname); } catch { return false; } };
const clean = (u: string): string => u.replace(/[.,;)>\]]+$/, '');

// The comment from the vercel bot: a table with "Ready"/"Failed"/"Building", an Inspect link on
// vercel.com and a "Visit Preview" link on *.vercel.app. The newest bot comment wins.
export function vercelFromComments(comments: string[]): VercelPreview | null {
  for (const c of [...comments].reverse()) {
    if (!/vercel/i.test(c)) continue;
    const urls = (c.match(/https:\/\/[^\s)>"'\]|]+/g) ?? []).map(clean);
    const inspectUrl = urls.find(isInspect) ?? null;
    const url = urls.find(isVercelHost) ?? null;
    if (!inspectUrl && !url) continue;
    const state: VercelState = /\bfailed\b|\berror\b|❌/i.test(c) ? 'failed' : /\bbuilding\b|\bqueued\b|\binitializing\b|🔄/i.test(c) ? 'building' : /\bready\b|✅/i.test(c) || url ? 'ready' : 'building';
    return { state, url: state === 'ready' ? url : null, inspectUrl };
  }
  return null;
}

// GitHub deployments for the head commit, newest first. Vercel names the environment "Preview"
// (or "Preview – <project>"); each deployment's newest status says how the build went.
export function vercelFromDeployments(deps: Deployment[]): VercelPreview | null {
  for (const d of deps) {
    if (!/^preview/i.test(d.environment)) continue;
    const s = d.statuses[0];
    if (!s) continue;
    const urls = [s.environmentUrl, s.targetUrl].filter((u): u is string => !!u);
    const url = urls.find(isVercelHost) ?? null;
    const inspectUrl = urls.find(isInspect) ?? null;
    if (!url && !inspectUrl) continue;
    if (s.state === 'success') return { state: 'ready', url: url ?? null, inspectUrl };
    if (s.state === 'failure' || s.state === 'error') return { state: 'failed', url: null, inspectUrl: inspectUrl ?? url };
    return { state: 'building', url: null, inspectUrl };
  }
  return null;
}

// Deployments are exact (per commit); the comment is the fallback.
export const pickVercel = (fromDeployments: VercelPreview | null, fromComments: VercelPreview | null): VercelPreview | null => fromDeployments ?? fromComments;

export const vercelFailureNote = (v: VercelPreview): string => `The Vercel build failed${v.inspectUrl ? `: ${v.inspectUrl}` : ''}`;

// One rule for which link a task shows: a Vercel link is read only for a project whose previews are on Vercel.
// Any other project (a Cloud Run app, OpenPocket itself) may have a Vercel project that serves something else,
// such as the public landing page, and its link would open that instead of the app the task built.
export const readsVercelPreview = (previewKind: string | null | undefined): boolean => previewKind === 'vercel';
