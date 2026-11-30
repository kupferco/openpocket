import { Router, type Response } from 'express';
import { config } from '../config.js';
import { getSketch, getVersion, setVersionArtifacts, versionNumbers } from '../repos/sketches.js';
import { getObject, putObject, storageEnabled } from '../storage.js';
import { FRAME_CSP, SCREENSHOT, SHELL_CSP, framePage, isImage, isModel, screenshotHtml, shellPage } from '../sketchview.js';

// Public, unguessable viewing links (no session): /sketch/<id>/<version>. See sketchview.ts for the safety model.
export const sketchRoutes = Router();

const common = (res: Response, csp: string) => {
  res.setHeader('Content-Security-Policy', csp);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
};
const num = (s: string | undefined) => (/^\d{1,4}$/.test(s ?? '') ? Number(s) : 0);
const idOk = (s: string | undefined) => /^[A-Za-z0-9_-]{6,32}$/.test(s ?? '');

async function load(id: string | undefined, v: string | undefined) {
  if (!idOk(id) || !num(v)) return null;
  const sketch = await getSketch(id!);
  const row = sketch ? await getVersion(id!, num(v)) : null;
  return sketch && row ? { sketch, row } : null;
}

sketchRoutes.get('/sketch/:id', async (req, res) => {
  if (!idOk(req.params.id)) return void res.status(404).end();
  const s = await getSketch(req.params.id);
  if (!s || !s.currentVersion) return void res.status(404).end();
  res.redirect(302, `/sketch/${s.id}/${s.currentVersion}`);
});

sketchRoutes.get('/sketch/:id/:v', async (req, res) => {
  const f = await load(req.params.id, req.params.v);
  if (!f) return void res.status(404).type('text/plain').send('This sketch is gone or never existed.');
  common(res, SHELL_CSP);
  res.type('html').send(shellPage(f.sketch, await versionNumbers(f.sketch.id), f.row));
});

sketchRoutes.get('/sketch/:id/:v/frame', async (req, res) => {
  const f = await load(req.params.id, req.params.v);
  if (!f || f.sketch.kind === 'cad') return void res.status(404).end();
  common(res, FRAME_CSP);
  res.type('html').send(framePage(f.sketch.kind, f.row.source, f.sketch.before));
});

sketchRoutes.get('/sketch/:id/:v/file/:name', async (req, res) => {
  const f = await load(req.params.id, req.params.v);
  const a = f?.row.artifacts.find((x) => x.name === req.params.name);
  if (!f || !a || !storageEnabled()) return void res.status(404).end();
  const data = await getObject(a.key).catch(() => null);
  if (!data) return void res.status(404).end();
  common(res, "default-src 'none'; sandbox");
  // Only known-safe types are sent with their own type; anything else downloads as bytes.
  res.type(isImage(a) ? a.contentType : isModel(a) ? 'model/gltf-binary' : 'application/octet-stream').send(data);
});

// Cached screenshot of a UI/copy version (for the conversation and the board). Made on first ask, then kept in the bucket.
sketchRoutes.get('/sketch/:id/:v/shot.png', async (req, res) => {
  const f = await load(req.params.id, req.params.v);
  if (!f || f.sketch.kind === 'cad') return void res.status(404).end();
  if (!storageEnabled()) return void res.status(404).end();
  const have = f.row.artifacts.find((x) => x.name === SCREENSHOT);
  let png = have ? await getObject(have.key).catch(() => null) : null;
  if (!png) {
    png = await screenshotHtml(`http://127.0.0.1:${config.port}/sketch/${f.sketch.id}/${f.row.version}/frame`);
    if (!png) return void res.status(404).end();
    const key = `sketches/${f.sketch.id}/v${f.row.version}/${SCREENSHOT}`;
    await putObject(key, png, 'image/png');
    await setVersionArtifacts(f.sketch.id, f.row.version, [...f.row.artifacts.filter((x) => x.name !== SCREENSHOT), { name: SCREENSHOT, key, contentType: 'image/png', bytes: png.length }]);
  }
  common(res, "default-src 'none'; sandbox");
  res.type('image/png').send(png);
});
