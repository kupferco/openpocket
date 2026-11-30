import type { DomainStatus, VercelApi } from './vercelapi.js';

// Custom domain (OP T34, plan 3.1 step 14d). The domain goes on the Vercel production project, optionally
// `staging.<domain>` on the staging branch domain. Vercel says what DNS records are needed and whether the
// domain is verified; OpenPocket shows them in plain words and never touches the user's DNS.
// Vercel and storage are injected, so this is tested with mocks and no database.

export type DomainState = 'pending' | 'verified' | 'error';

export interface DnsInstruction { type: 'CNAME' | 'A' | 'TXT'; name: string; value: string; text: string }
export interface DomainResult { state: DomainState; instructions: DnsInstruction[]; message: string }

const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** Lowercase, no scheme, path or trailing dot; throws a plain sentence when it is not a domain name. */
export function normalizeDomain(input: string): string {
  const d = input.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.$/, '');
  if (!HOST.test(d)) throw new Error('That does not look like a domain name. Use something like example.com or www.example.com.');
  if (d.endsWith('.vercel.app')) throw new Error('Use your own domain here. Vercel already gives the app a vercel.app address.');
  return d;
}

/** True for `example.com`, false for `www.example.com` (naive: two labels, or a known two-part suffix). */
export function isApex(domain: string): boolean {
  const labels = domain.split('.');
  if (labels.length <= 2) return true;
  return labels.length === 3 && /^(co|com|org|net|gov|ac)$/.test(labels[1] ?? '') && (labels[2] ?? '').length === 2;
}

/** The record name to type at the provider: `@` for the bare domain, else the part before the zone. */
function recordName(host: string, zoneLabels: number): string {
  const l = host.split('.');
  return l.length <= zoneLabels ? '@' : l.slice(0, l.length - zoneLabels).join('.');
}

export function instructionsFor(host: string, s: DomainStatus): DnsInstruction[] {
  const out: DnsInstruction[] = [];
  const apex = isApex(host);
  const zone = apex ? host.split('.').length : host.split('.').length - 1;
  const name = recordName(host, zone);
  for (const v of s.verification) {
    out.push({ type: 'TXT', name: recordName(v.name, zone), value: v.value, text: `Add this record at your domain provider to prove the domain is yours: type TXT, name ${v.name === host ? '@' : recordName(v.name, zone)}, value ${v.value}.` });
  }
  if (apex) {
    const value = s.ipv4 ?? '76.76.21.21';
    out.push({ type: 'A', name: '@', value, text: `Add this record at your domain provider: type A, name @ (the bare domain ${host}), value ${value}.` });
  } else {
    const value = s.cname ?? 'cname.vercel-dns.com';
    out.push({ type: 'CNAME', name, value, text: `Add this record at your domain provider: type CNAME, name ${name}, value ${value}.` });
  }
  return out;
}

export function stateOf(s: DomainStatus): DomainState {
  return s.verified && !s.misconfigured ? 'verified' : 'pending';
}

function describe(host: string, state: DomainState, ins: DnsInstruction[]): string {
  if (state === 'verified') return `${host} works. Vercel has verified it.`;
  return `${ins.map((i) => i.text).join(' ')} I'll tell you when ${host} works.`;
}

export interface DomainTarget { vercelProjectId: string }
export interface DomainStore {
  save(p: { customDomain: string | null; state: DomainState | null; stagingSubdomain?: string | null; instructions: DnsInstruction[] | null }): Promise<void>;
}

/** Saves the field: adds the domain (and `staging.<domain>` when asked) and reads what Vercel wants. */
export async function setCustomDomain(
  vercel: VercelApi, store: DomainStore, t: DomainTarget, o: { domain: string; staging?: boolean },
): Promise<DomainResult & { domain: string; stagingSubdomain: string | null }> {
  const domain = normalizeDomain(o.domain);
  try {
    await vercel.addProjectDomain(t.vercelProjectId, domain);
    let stagingSubdomain: string | null = null;
    if (o.staging && isApex(domain)) {
      stagingSubdomain = `staging.${domain}`;
      await vercel.addProjectDomain(t.vercelProjectId, stagingSubdomain, 'main');
    }
    const s = await vercel.domainStatus(t.vercelProjectId, domain);
    let ins = instructionsFor(domain, s);
    let state = stateOf(s);
    if (stagingSubdomain) {
      const ss = await vercel.domainStatus(t.vercelProjectId, stagingSubdomain);
      ins = [...ins, ...instructionsFor(stagingSubdomain, ss)];
      if (stateOf(ss) !== 'verified') state = 'pending';
    }
    if (state === 'verified') ins = [];
    await store.save({ customDomain: domain, state, stagingSubdomain, instructions: ins });
    return { domain, stagingSubdomain, state, instructions: ins, message: describe(domain, state, ins) };
  } catch (err) {
    const message = `Vercel could not add ${domain}: ${(err as Error).message}`;
    await store.save({ customDomain: domain, state: 'error', instructions: null });
    return { domain, stagingSubdomain: null, state: 'error', instructions: [], message };
  }
}

/** One check of a saved domain (the recheck job calls this until it is verified). */
export async function recheckDomain(
  vercel: VercelApi, store: DomainStore, t: DomainTarget,
  o: { domain: string; stagingSubdomain?: string | null; previous: DomainState | null; notify: (message: string) => Promise<void> },
): Promise<DomainResult> {
  const hosts = [o.domain, ...(o.stagingSubdomain && o.stagingSubdomain.startsWith('staging.') ? [o.stagingSubdomain] : [])];
  let state: DomainState = 'verified';
  let ins: DnsInstruction[] = [];
  try {
    for (const h of hosts) {
      const s = await vercel.domainStatus(t.vercelProjectId, h);
      if (stateOf(s) !== 'verified') { state = 'pending'; ins = [...ins, ...instructionsFor(h, s)]; }
    }
  } catch (err) {
    const message = `Vercel could not check ${o.domain}: ${(err as Error).message}`;
    await store.save({ customDomain: o.domain, state: 'error', stagingSubdomain: o.stagingSubdomain, instructions: null });
    return { state: 'error', instructions: [], message };
  }
  await store.save({ customDomain: o.domain, state, stagingSubdomain: o.stagingSubdomain, instructions: state === 'verified' ? [] : ins });
  const message = describe(o.domain, state, ins);
  if (state === 'verified' && o.previous !== 'verified') await o.notify(message);
  return { state, instructions: ins, message };
}

/** Empty field: takes the domain (and the staging subdomain) off the project and clears the stored state. */
export async function removeCustomDomain(
  vercel: VercelApi, store: DomainStore, t: DomainTarget, o: { domain: string; stagingSubdomain?: string | null },
): Promise<{ message: string }> {
  await vercel.removeProjectDomain(t.vercelProjectId, o.domain);
  if (o.stagingSubdomain && o.stagingSubdomain.startsWith('staging.')) await vercel.removeProjectDomain(t.vercelProjectId, o.stagingSubdomain);
  await store.save({ customDomain: null, state: null, stagingSubdomain: null, instructions: null });
  return { message: `Removed ${o.domain} from the project. Your DNS records are untouched; delete them at your domain provider if you no longer need them.` };
}

/** Whether the recheck job should look again: only while pending. Delay grows from 1 minute to 30. */
export function recheckDelayMs(attempt: number): number {
  return Math.min(60_000 * 2 ** Math.max(0, attempt), 30 * 60_000);
}
