import { missingTask, refOrId } from './taskref.js';
// read_file: the text of a file in an onboarded repo, for the assistant to
// read itself. Pure helpers here; the GitHub read is injected so tests don't
// need the network.

export const DEFAULT_LIMIT = 12000;
export const MAX_LIMIT = 40000;

// Rejects absolute paths, "..", and anything that is not a plain repo path.
export function cleanPath(p: string): string | null {
  const path = p.trim().replace(/^\.?\/+/, '');
  if (!path || path.includes('\0') || path.includes('\\')) return null;
  const parts = path.split('/');
  if (parts.some((s) => s === '' || s === '.' || s === '..')) return null;
  if (parts[0]!.toLowerCase() === '.git') return null;
  return path;
}

export function looksBinary(buf: Buffer): boolean {
  const head = buf.subarray(0, 8000);
  if (head.includes(0)) return true;
  return buf.toString('utf8').includes('�') && head.toString('utf8').split('�').length > 4;
}

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;

// One markdown section: from the matching heading to the next heading of the
// same or a higher level. The heading matches by exact text, then by leading
// number ("8" finds "8. Open questions"), then by containing the words.
// Headings inside code fences don't count.
export function extractSection(text: string, wanted: string): string | null {
  const lines = text.split('\n');
  const heads: { i: number; level: number; title: string }[] = [];
  let fence = false;
  lines.forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    if (fence) return;
    const m = HEADING.exec(l);
    if (m) heads.push({ i, level: m[1]!.length, title: m[2]! });
  });
  const w = wanted.trim().replace(/^#+\s*/, '').toLowerCase();
  if (!w) return null;
  const norm = (s: string) => s.toLowerCase();
  const found =
    heads.find((h) => norm(h.title) === w) ??
    heads.find((h) => new RegExp(`^(section\\s+)?${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u').test(norm(h.title))) ??
    heads.find((h) => norm(h.title).includes(w));
  if (!found) return null;
  const next = heads.find((h) => h.i > found.i && h.level <= found.level);
  return lines.slice(found.i, next ? next.i : lines.length).join('\n').replace(/\s+$/, '');
}

export function headingList(text: string): string[] {
  let fence = false;
  const out: string[] = [];
  for (const l of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    if (!fence && HEADING.test(l)) out.push(l.trim());
  }
  return out;
}

// A window of the text, with where it ends and the next offset when cut off.
export function pageText(text: string, offset = 0, limit = DEFAULT_LIMIT): { text: string; total: number; start: number; end: number; next: number | null } {
  const total = text.length;
  const start = Math.min(Math.max(0, Math.floor(offset)), total);
  const size = Math.min(Math.max(1, Math.floor(limit)), MAX_LIMIT);
  const end = Math.min(total, start + size);
  return { text: text.slice(start, end), total, start, end, next: end < total ? end : null };
}

export interface FileRead {
  kind: 'file' | 'dir' | 'missing';
  buffer?: Buffer;
}

export interface ReadFileArgs {
  path: string;
  ref: string;
  section?: string;
  offset?: number;
  limit?: number;
}

// The reply text. `read` fetches the file at the ref.
export async function readFileReply(args: ReadFileArgs, read: (path: string, ref: string) => Promise<FileRead>): Promise<string> {
  const path = cleanPath(args.path);
  if (!path) return `"${args.path}" is not a path inside the repository.`;
  const r = await read(path, args.ref);
  if (r.kind === 'dir') return `${path} is a folder, not a file.`;
  if (r.kind === 'missing' || !r.buffer) return `There's no file ${path} at ${args.ref}. Check the path and the branch or ref.`;
  if (looksBinary(r.buffer)) return `${path} is a binary file (${r.buffer.length} bytes), so it can't be read as text.`;
  let body = r.buffer.toString('utf8');
  let label = '';
  if (args.section) {
    const s = extractSection(body, args.section);
    if (s === null) {
      const heads = headingList(body).slice(0, 40);
      return `${path} at ${args.ref} has no section "${args.section}".${heads.length ? ` Headings:\n${heads.join('\n')}` : ' It has no headings.'}`;
    }
    body = s;
    label = `, section "${args.section}"`;
  }
  const p = pageText(body, args.offset, args.limit);
  const head = `${path} at ${args.ref}${label}: ${p.total} characters in total${p.total ? `, showing ${p.start} to ${p.end}` : ''}.`;
  const more = p.next !== null ? `\n\n[Cut off. ${p.total - p.end} characters remain: call read_file again with offset ${p.next}.]` : '';
  return `${head}\n\n${p.text}${more}`;
}

export interface ReadDeps {
  findProject: (spoken: string) => Promise<{ id: number; name: string; repoOwner: string; repoName: string; defaultBranch: string; enabled: boolean } | null>;
  listProjects: () => Promise<{ id: number; name: string; repoOwner: string; repoName: string; defaultBranch: string; enabled: boolean }[]>;
  getTask: (id: number) => Promise<{ id: number; projectId: number; branch: string } | null>;
  read: (repo: { owner: string; name: string }, path: string, ref: string) => Promise<FileRead>;
}

export interface ReadInput {
  project: string;
  path: string;
  ref?: string;
  task_id?: number;
  section?: string;
  offset?: number;
  limit?: number;
}

// Only repos onboarded in OpenPocket can be read ("owner/name" works as well as a name or slug).
export async function readProjectFile(i: ReadInput, d: ReadDeps): Promise<string> {
  const spoken = i.project.trim();
  const byRepo = /^[\w.-]+\/[\w.-]+$/.test(spoken)
    ? (await d.listProjects()).find((p) => `${p.repoOwner}/${p.repoName}`.toLowerCase() === spoken.toLowerCase()) ?? null
    : null;
  const p = byRepo ?? (await d.findProject(spoken));
  if (!p) return `"${i.project}" is not a project in OpenPocket, so I can't read its files.`;
  let ref = i.ref?.trim();
  if (!ref && i.task_id) {
    const t = await d.getTask(i.task_id);
    if (!t) return missingTask(i.task_id);
    if (t.projectId !== p.id) return `Task ${refOrId(t)} belongs to a different project than ${p.name}.`;
    ref = t.branch;
  }
  ref ||= p.defaultBranch;
  return readFileReply({ path: i.path, ref, section: i.section, offset: i.offset, limit: i.limit }, (path, r) => d.read({ owner: p.repoOwner, name: p.repoName }, path, r));
}
