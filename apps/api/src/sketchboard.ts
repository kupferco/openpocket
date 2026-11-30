import { getSketch, getVersion, listSketchRows, type Sketch } from './repos/sketches.js';
import { getProject } from './repos/projects.js';
import { isImage, SCREENSHOT } from './sketchview.js';
import type { Artifact } from './repos/sketches.js';

// What the board shows for sketches: small cards with a thumbnail, and the "From sketch" line on a task.
export interface SketchCard {
  id: string; projectId: number; projectName: string; kind: Sketch['kind']; title: string; state: 'open' | 'kept';
  version: number; versions: number; keptVersion: number | null; link: string; thumb: string | null; lastActivityAt: string;
}
export interface TaskSketch { id: string; title: string; kind: Sketch['kind']; version: number | null; thumb: string | null; link: string }

// Always an image: CAD uses the first stored PNG render, UI and copy the cached page screenshot.
export function thumbPath(s: { id: string; kind: Sketch['kind'] }, version: number, artifacts: Artifact[]): string | null {
  if (!version) return null;
  if (s.kind === 'cad') {
    const png = artifacts.find((a) => isImage(a) && a.name !== SCREENSHOT);
    return png ? `/sketch/${s.id}/${version}/file/${encodeURIComponent(png.name)}` : null;
  }
  return `/sketch/${s.id}/${version}/shot.png`;
}

async function thumbFor(s: Sketch, version: number): Promise<string | null> {
  const row = version ? await getVersion(s.id, version) : null;
  return thumbPath(s, version, row?.artifacts ?? []);
}

export async function sketchCards(projectId?: number, userId?: number): Promise<SketchCard[]> {
  const out: SketchCard[] = [];
  const names = new Map<number, string>();
  for (const s of await listSketchRows(projectId)) {
    if (s.state !== 'open' && s.state !== 'kept') continue;
    if (userId !== undefined && s.userId !== userId) continue;
    if (!names.has(s.projectId)) names.set(s.projectId, (await getProject(s.projectId))?.name ?? 'Project');
    const version = s.state === 'kept' && s.keptVersion ? s.keptVersion : s.currentVersion;
    out.push({
      id: s.id, projectId: s.projectId, projectName: names.get(s.projectId)!, kind: s.kind, title: s.title, state: s.state,
      version, versions: s.currentVersion, keptVersion: s.keptVersion, link: `/sketch/${s.id}/${version}`,
      thumb: await thumbFor(s, version), lastActivityAt: s.lastActivityAt,
    });
  }
  return out;
}

export async function taskSketch(sketchId: string | null): Promise<TaskSketch | null> {
  if (!sketchId) return null;
  const s = await getSketch(sketchId);
  if (!s) return null;
  const version = s.keptVersion ?? s.currentVersion;
  return { id: s.id, title: s.title, kind: s.kind, version: version || null, thumb: await thumbFor(s, version), link: `/sketch/${s.id}/${version}` };
}
