// GET /preview-route?host=<address>: what the preview Worker asks (OP #798, plan #781 step 2). Signed with the shared route secret
// (`X-Route-Time`, `X-Route-Sig`); no cookie, no session. The answer is the project's route rows, cached by the Worker for 30 s.
import { Router } from 'express';
import { config } from '../config.js';
import { ROUTE_CACHE_SECONDS, routeSecret, verifyLookup } from '../previewroute.js';
import { projectOfLabel, routeRows } from '../previewroutewire.js';

export const previewRouteRoutes = Router();
previewRouteRoutes.get('/preview-route', async (req, res) => {
  const host = typeof req.query.host === 'string' ? req.query.host.toLowerCase().slice(0, 200) : '';
  const ok = !!config.cloudflare.domain && verifyLookup(routeSecret(config.encryptionKey), host, req.header('x-route-time'), req.header('x-route-sig'));
  if (!ok) return void res.status(401).json({ error: 'Not allowed' });
  try {
    const rows = await routeRows(host);
    res.set('Cache-Control', `private, max-age=${ROUTE_CACHE_SECONDS}`).json({ rows, project: rows.length ? null : await projectOfLabel(host) });
  } catch (err) {
    console.error('preview-route', (err as Error).message);
    res.status(500).json({ error: 'Could not read the routes' });
  }
});
