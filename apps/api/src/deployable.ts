// Whether a pull request is something that can be deployed, or only notes
// (findings). Docs-only is not enough to say "notes": for some apps the docs
// folder is the app.

const NOTES = /(\.(md|mdx|txt|rst)$)|(^|\/)(docs?|notes?)\//i;

// "docs/" or "docs" = everything under docs; otherwise a glob (* ** ?).
export function globToRegExp(glob: string): RegExp {
  let g = glob.trim().replace(/^\.?\//, '');
  if (g.endsWith('/')) g += '**';
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i]!;
    if (c === '*') {
      if (g[i + 1] === '*') {
        i++;
        if (g[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

export function matchesPath(file: string, patterns: string[]): boolean {
  return patterns.some((p) => {
    const t = p.trim();
    if (!t || t.startsWith('!')) return false;
    // A bare folder name ("docs") also means the folder.
    return globToRegExp(t).test(file) || (!/[*?]/.test(t) && !t.endsWith('/') && file.startsWith(`${t.replace(/^\.?\//, '')}/`));
  });
}

// The `paths:` filters of push / pull_request triggers in one workflow file.
// A small reader for the usual shapes (block list or inline list); workflows
// with no filter give nothing.
export function workflowPathFilters(yaml: string): string[] {
  const out: string[] = [];
  const stack: { indent: number; key: string }[] = [];
  const unq = (s: string) => s.trim().replace(/\s+#.*$/, '').replace(/^(['"])(.*)\1$/, '$2');
  for (const raw of yaml.split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;
    const line = raw.trim();
    const item = /^-\s+(.*)$/.exec(line);
    if (item) {
      const top = stack[stack.length - 1];
      const ev = stack[stack.length - 2];
      const on = stack[stack.length - 3];
      if (top?.key === 'paths' && ev && /^(push|pull_request|pull_request_target)$/.test(ev.key) && on && /^["']?(on|true)["']?$/.test(on.key)) {
        const v = unq(item[1]!);
        if (v) out.push(v);
      }
      continue;
    }
    const kv = /^["']?([\w.-]+)["']?\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    while (stack.length && stack[stack.length - 1]!.indent >= indent) stack.pop();
    const key = kv[1]!;
    stack.push({ indent, key });
    const ev = stack[stack.length - 2];
    const on = stack[stack.length - 3];
    if (key === 'paths' && ev && /^(push|pull_request|pull_request_target)$/.test(ev.key) && on && /^(on|true)$/.test(on.key)) {
      const inline = /^\[(.*)\]$/.exec(kv[2]!.trim());
      if (inline) for (const v of inline[1]!.split(',')) if (unq(v)) out.push(unq(v));
    }
  }
  return out;
}

export interface DeployableInput {
  files: string[];
  // A preview was reported for the branch.
  hasPreview: boolean;
  // The project's "app paths" setting.
  appPaths: string[];
  // Path filters read from the repo's deploy workflows.
  workflowPaths: string[];
}

// True when the PR has something to deploy. Only false (findings) when the
// files are all notes and none of the other signals apply. No files at all
// changes nothing.
export function isDeployable(i: DeployableInput): boolean {
  if (i.files.length === 0) return false;
  if (i.files.some((f) => !NOTES.test(f))) return true;
  if (i.hasPreview) return true;
  if (i.files.some((f) => matchesPath(f, i.appPaths))) return true;
  return i.files.some((f) => matchesPath(f, i.workflowPaths));
}

// Newline- or comma-separated text from the web form.
export function parseAppPaths(text: string): string[] {
  return [...new Set(text.split(/[\n,]/).map((s) => s.trim()).filter(Boolean))];
}
