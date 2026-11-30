// CAD sketches (plan: docs/plans/sketch-stage.md, part 4). OpenPocket's server calls the CAD render
// connector itself, so a sketch works from any client with nothing for the person to set up.
// Contract (HTTP, JSON): POST CAD_RENDER_URL { script, views: ['iso','front','top','side'], glb: true }
//   -> { images: [{ name, base64 }], glb?: { name?, base64 } }   (Authorization: Bearer CAD_RENDER_TOKEN if set)
// The script is a standalone CadQuery script; the connector's sandbox cannot import repo modules.
import { config } from './config.js';
import type { ArtifactInput } from './sketch.js';
import type { Outcome } from './sketch.js';

export const CAD_VIEWS = ['iso', 'front', 'top', 'side'] as const;
export const CAD_RENDER_TIMEOUT_MS = 90_000; // plan: first visual under 60 s for CAD

export const cadRenderEnabled = (): boolean => !!config.cadRenderUrl;

interface RenderReply { images?: { name?: string; base64?: string }[]; glb?: { name?: string; base64?: string } }

// Pure: turn the connector's reply into artifacts, dropping anything malformed. PNG names are forced to the
// view names so the viewer order is stable (iso, front, top, side), the GLB is always `model.glb`.
export function artifactsFromReply(reply: unknown): ArtifactInput[] {
  const r = (reply ?? {}) as RenderReply;
  const out: ArtifactInput[] = [];
  const images = Array.isArray(r.images) ? r.images : [];
  images.forEach((img, i) => {
    if (typeof img?.base64 !== 'string' || !img.base64) return;
    const view = CAD_VIEWS.find((v) => img.name?.toLowerCase().includes(v)) ?? CAD_VIEWS[i] ?? `view${i + 1}`;
    if (out.some((o) => o.name === `${view}.png`)) return;
    out.push({ name: `${view}.png`, contentType: 'image/png', base64: img.base64 });
  });
  out.sort((a, b) => viewRank(a.name) - viewRank(b.name));
  if (typeof r.glb?.base64 === 'string' && r.glb.base64) out.push({ name: 'model.glb', contentType: 'model/gltf-binary', base64: r.glb.base64 });
  return out;
}
const viewRank = (n: string) => { const i = CAD_VIEWS.findIndex((v) => `${v}.png` === n); return i < 0 ? 99 : i; };

export async function renderCad(script: string, fetchFn: typeof fetch = fetch): Promise<Outcome<ArtifactInput[]>> {
  if (!config.cadRenderUrl) {
    return { ok: false, message: 'OpenPocket has no CAD renderer configured (CAD_RENDER_URL), so it can\'t render this script. Pass the renders as artifacts, or set the renderer up.' };
  }
  try {
    const res = await fetchFn(config.cadRenderUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(config.cadRenderToken ? { authorization: `Bearer ${config.cadRenderToken}` } : {}) },
      body: JSON.stringify({ script, views: CAD_VIEWS, glb: true }),
      signal: AbortSignal.timeout(CAD_RENDER_TIMEOUT_MS),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300);
      return { ok: false, message: `The CAD renderer refused the script (${res.status})${detail ? `: ${detail}` : ''}. Fix the script and try again.` };
    }
    const files = artifactsFromReply(await res.json().catch(() => null));
    if (!files.length) return { ok: false, message: 'The CAD renderer returned no images. Check that the script builds a solid and try again.' };
    return { ok: true, value: files };
  } catch (err) {
    const timedOut = (err as Error).name === 'TimeoutError' || (err as Error).name === 'AbortError';
    return { ok: false, message: timedOut ? 'The CAD renderer took longer than 90 seconds. Try a simpler script.' : `The CAD renderer could not be reached: ${(err as Error).message}` };
  }
}
