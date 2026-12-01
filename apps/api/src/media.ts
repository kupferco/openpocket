import { idParam } from './taskref.js';
// 3D models and PNG renders in a pull request. GitHub can't show a GLB, so
// OpenPocket hosts a viewer (web /viewer) and serves the bytes itself from the
// task branch with its own GitHub access. Nothing public, no token in a URL.

export interface MediaFiles { models: string[]; images: string[] }

const MODEL = /\.(glb|gltf)$/i;
const IMAGE = /\.png$/i;
const MAX_EACH = 20;

// Changed files that can be shown: models and PNG renders (removed files can't be).
export function detectMedia(files: { path: string; status?: string }[]): MediaFiles {
  const live = files.filter((f) => f.status !== 'removed').map((f) => f.path);
  return {
    models: live.filter((p) => MODEL.test(p)).slice(0, MAX_EACH),
    images: live.filter((p) => IMAGE.test(p)).slice(0, MAX_EACH),
  };
}

export const hasModels = (m: MediaFiles | null | undefined): boolean => !!m && m.models.length > 0;

export const mediaType = (path: string): string | null =>
  /\.glb$/i.test(path) ? 'model/gltf-binary' : /\.gltf$/i.test(path) ? 'model/gltf+json' : IMAGE.test(path) ? 'image/png' : null;

export interface MediaLink { path: string; name: string; url: string; fileUrl: string }

const q = (s: string) => encodeURIComponent(s);
const nameOf = (p: string) => p.split('/').pop() ?? p;

// base is OpenPocket's public URL ('' = relative, for the web app itself).
export function mediaLinks(taskId: number, m: MediaFiles | null | undefined, base: string, rev: string | null): { models: MediaLink[]; images: MediaLink[] } {
  const v = rev ? `&v=${q(rev)}` : '';
  const file = (p: string) => `${base}/api/tasks/${taskId}/file?path=${q(p)}${v}`;
  const mk = (p: string, viewer: boolean): MediaLink => ({
    path: p, name: nameOf(p), fileUrl: file(p),
    url: viewer ? `${base}/viewer?task=${idParam(taskId)}&path=${q(p)}${v}` : file(p),
  });
  return { models: (m?.models ?? []).map((p) => mk(p, true)), images: (m?.images ?? []).map((p) => mk(p, false)) };
}

// A path the file endpoint may serve for a task: only a model or image that the PR changed.
export function allowedMedia(m: MediaFiles | null | undefined, path: string): boolean {
  return !!m && (m.models.includes(path) || m.images.includes(path));
}

// For the assistant: the viewer links to hand over, one per model, and the renders' links.
export function mediaText(t: { models: MediaLink[]; images: MediaLink[] }): string {
  const parts: string[] = [];
  if (t.models.length) parts.push(`3D models, open on a phone: ${t.models.map((m) => `${m.name} ${m.url}`).join('; ')}.`);
  if (t.images.length) parts.push(`Renders: ${t.images.map((m) => `${m.name} ${m.url}`).join('; ')}.`);
  return parts.join(' ');
}
