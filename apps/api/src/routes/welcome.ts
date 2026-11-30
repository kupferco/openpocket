// /signup (plan #481 task 3): public, open to everyone, no allow-list. Server-rendered like /account.
// The first-run journey itself (/welcome) is the web app's FirstRun screens (OP #500), fed by routes/firstrun.ts.
import { Router } from 'express';

// The legal pages are served by this app (routes/landing.ts), so they work on previews too.
export function signupPage(signIn: string, landing = ''): string {
  return `<p class="lead">OpenPocket is open to everyone. Sign up with your GitHub account.</p>
<p class="cta"><a class="btn primary block" role="button" href="${signIn}">Continue with GitHub</a></p>
<ul class="cards">
<li><strong>GitHub, only for your repos</strong><span>OpenPocket finds your repos and opens pull requests. Nothing else.</span></li>
<li><strong>Bring your own AI key</strong><span>Claude, GitHub Copilot or Codex. There is no free trial.</span></li>
<li><strong>Runs in your GitHub Actions</strong><span>The work happens in your own account, and you approve every change.</span></li>
</ul>
<p class="muted">Already signed up? <a href="/?login=1">Sign in</a></p>
<p class="quiet">By continuing you agree to the <a href="${landing}/terms">terms of service</a> and the <a href="${landing}/privacy">privacy policy</a>.</p>`;
}

// Same page shell and stylesheet as the legal pages (site/src/style.css, served at /legal/style.css).
export function signupDocument(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<link rel="stylesheet" href="/legal/style.css"></head><body>
<header><a class="brand" href="/">OpenPocket</a><a href="/?login=1">Sign in</a></header>
<main class="hero"><p class="eyebrow">Sign up</p><h1>${title}.<span>Build and ship apps from your phone.</span></h1>${body}</main>
<footer><a href="/terms">Terms of service</a> · <a href="/privacy">Privacy policy</a></footer>
</body></html>`;
}

export function signupRoutes(): Router {
  const r = Router();
  r.get('/signup', (_req, res) => {
    res.status(200)
      .setHeader('Content-Type', 'text/html; charset=utf-8')
      .setHeader('Cache-Control', 'no-store')
      .setHeader('X-Frame-Options', 'DENY')
      .setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'")
      .send(signupDocument('Sign up for OpenPocket', signupPage('/account/signin?next=/welcome')));
  });
  return r;
}
