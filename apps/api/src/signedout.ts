// OP #792: the one rule for what a signed-out visitor sees first (shared with the web app).
// The address carries login=1 (the landing page's Log in link): open on sign-in. Anything else: sign-up.
export type SignedOutStep = 'signin' | 'signup';

export function signedOutStep(search: string): SignedOutStep {
  return new URLSearchParams(search).get('login') === '1' ? 'signin' : 'signup';
}

// Where each step lives on a hosted instance. Sign-in is the GitHub sign-in route itself, not a second system.
export const SIGNED_OUT_PATH: Record<SignedOutStep, string> = {
  signin: '/account/signin?next=/',
  signup: '/signup',
};
