// Files a conflict in which is never fixed automatically (schema, auth, secrets, deploy config).
// One list: the resolver script embedded in the workflow and the server's conflict plan both read it.
export const NEVER_AUTO: [source: string, flags: string, why: string][] = [
  ['(^|\\/)(schema\\.sql|schema\\.hcl|atlas\\.hcl|atlas\\.sum)$|(^|\\/)migrations?\\/|(^|\\/)(prisma|drizzle)\\/|\\.sql$', 'i', 'database schema'],
  ['(^|\\/)(auth|oauth|session|login|passport|jwt)[^/]*\\.(ts|tsx|js|jsx|mjs|py|go|rb)$|(^|\\/)(auth|oauth)\\/', 'i', 'auth code'],
  ['(^|\\/)(\\.env[^/]*|[^/]*secrets?[^/]*|[^/]*credentials?[^/]*|[^/]*\\.(pem|key|p12))$', 'i', 'secrets'],
  ['^\\.github\\/workflows\\/(?!openpocket\\.ya?ml$)|(^|\\/)(Dockerfile[^/]*|cloudbuild[^/]*|app\\.yaml|firebase\\.json|fly\\.toml|render\\.yaml|vercel\\.json|netlify\\.toml|deploy[^/]*\\.(sh|yml|yaml))$|^scripts\\/deploy', 'i', 'deploy config'],
];

export function neverAutoReason(file: string): string | null {
  for (const [s, f, why] of NEVER_AUTO) if (new RegExp(s, f).test(file)) return why;
  return null;
}
