import { config } from './config.js';

// Progress events come from a coding session that can read env files and
// print them. Nothing that looks like a credential is stored: this runs on
// every event before it touches the database.

const PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  // Vercel (vcp_, vci_, vca_, vcr_, vck_), Neon (napi_, npg_), GitHub App user/installation/refresh tokens
  // are covered above by gh[pousr]_.
  /\bvc[piarkt]_[A-Za-z0-9]{20,}/g,
  /\bnapi_[A-Za-z0-9]{20,}/g,
  /\bnpg_[A-Za-z0-9]{8,}/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g,
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  // user:password@host in URLs
  /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi,
];

// NAME=value, NAME: value, "name": "value" where the name suggests a secret.
const NAMED =
  /(\b[\w.-]*(?:token|secret|passw(?:or)?d|passwd|pwd|api[_-]?key|apikey|private[_-]?key|credential|authorization|auth|cookie|database_url|connection_string)[\w.-]*["']?\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s"',;]+)/gi;

// Long unbroken hex or base64-ish runs are almost always keys or hashes of
// secrets.
const LONG = /\b(?:[A-Fa-f0-9]{40,}|[A-Za-z0-9+/_-]{48,}={0,2})\b/g;

export function redact(input: string): string {
  let out = input;
  for (const re of PATTERNS) out = out.replace(re, (m, g1) => (typeof g1 === 'string' && m.includes('://') ? `${g1}[redacted]@` : '[redacted]'));
  out = out.replace(NAMED, '$1[redacted]');
  out = out.replace(LONG, '[redacted]');
  for (const s of [config.hookSecret, config.mcpSecret, config.claudeOauthToken, config.anthropicApiKey, config.xaiApiKey, config.githubToken]) {
    if (s && s.length >= 8) out = out.split(s).join('[redacted]');
  }
  return out;
}

// The last `max` characters, on the assumption that the end of the output is
// where the result or error is.
export function tail(text: string, max: number): string {
  return text.length > max ? `…${text.slice(text.length - max)}` : text;
}
