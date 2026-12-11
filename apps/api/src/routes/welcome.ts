// /signup (plan #481 task 3, OP #793): public, open to everyone, no allow-list. It is the same screen as sign in:
// step 2 of the journey (web FirstRun at /welcome, fed by routes/firstrun.ts), so there is no second sign-up page.
// Kept as an address because the landing page, the legal pages and old links point at it.
import { Router } from 'express';

export function signupRoutes(): Router {
  const r = Router();
  r.get('/signup', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store').redirect(302, '/welcome');
  });
  return r;
}
