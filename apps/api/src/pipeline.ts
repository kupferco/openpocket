import type { Repo } from './github.js';

// A repo has a production deploy pipeline when a workflow on its default branch is the deploy
// workflow or reports a deploy back to OpenPocket (the signal OpenPocket waits for after a merge).
export function hasDeployWorkflow(workflows: { path: string; text: string }[]): boolean {
  return workflows.some((w) => /(^|\/)deploy\.ya?ml$/.test(w.path) || /\.github\/actions\/report|hooks\/deploy/.test(w.text));
}

// Detected fresh from the repo's default branch, remembered for a minute. Not stored anywhere,
// so a repo that gains a pipeline switches over by itself. If GitHub can't be read, assume
// there is one (the old behaviour).
const TTL_MS = 60_000;
const cache = new Map<string, { at: number; has: boolean }>();

export async function detectPipeline(repo: Repo, branch: string): Promise<boolean> {
  const key = `${repo.owner}/${repo.name}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.has;
  try {
    const github = await import('./github.js');
    const files: { path: string; text: string }[] = [];
    for (const path of await github.listWorkflowFiles(repo, branch)) {
      const f = await github.getFile(repo, path, branch).catch(() => null);
      if (f) files.push({ path, text: f.text });
    }
    const has = hasDeployWorkflow(files);
    cache.set(key, { at: Date.now(), has });
    return has;
  } catch {
    return true;
  }
}

// For code that can't await (task mapping): true only when a recent detection found none.
export function knownNoPipeline(repoFullName: string): boolean {
  const hit = cache.get(repoFullName);
  return !!hit && Date.now() - hit.at < TTL_MS * 10 && !hit.has;
}

export function forgetPipeline(repoFullName: string): void {
  cache.delete(repoFullName);
}

export function setPipelineForTest(repoFullName: string, has: boolean): void {
  cache.set(repoFullName, { at: Date.now(), has });
}
