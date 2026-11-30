// A task is never Ready for you without a link to check the work. This holds
// the pieces for projects whose preview is not a Cloud Run service OpenPocket
// hears about: reading a Firebase channel URL, and the fallback links.

// Firebase Hosting preview channels: https://<site>--<channel>-<hash>.web.app (or .firebaseapp.com).
const FIREBASE = /https:\/\/[a-z0-9-]+--[a-z0-9-]+\.(?:web\.app|firebaseapp\.com)[^\s)>"'\]]*/i;

// The newest comment that carries a channel URL wins (the deploy action edits or re-posts it).
export function firebaseChannelUrl(comments: string[]): string | null {
  for (const c of [...comments].reverse()) {
    const m = FIREBASE.exec(c);
    if (m) return m[0].replace(/[.,;]+$/, '');
  }
  return null;
}

const MEDIA = /\.(png|jpe?g|gif|webp|svg|pdf|stl|step|stp|obj|glb|gltf|dxf|csv|json)$/i;

// Direct GitHub links to the changed render/file paths, for when there is no preview.
export function changedFileLinks(repo: { owner: string; name: string }, branch: string, files: { path: string }[], max = 5): string[] {
  const enc = (p: string) => p.split('/').map(encodeURIComponent).join('/');
  return files
    .filter((f) => MEDIA.test(f.path))
    .slice(0, max)
    .map((f) => `https://github.com/${repo.owner}/${repo.name}/blob/${encodeURIComponent(branch).replace(/%2F/g, '/')}/${enc(f.path)}`);
}

// What to show instead of a preview: the pull request and any changed files.
export function fallbackLines(prUrl: string | null, links: string[]): string {
  return [prUrl ? `Pull request: ${prUrl}` : '', links.length ? `Changed files: ${links.join(' ')}` : ''].filter(Boolean).join(' ');
}
