// One rule for renaming a task or a feature (OP #702). Pure: the same check for the web, MCP and the service.
// Only the title changes. The ref (OP-12, OP-F31), the branch and the PR stay as they are.
export const MAX_TITLE = 120;

export type TitleCheck = { ok: true; title: string } | { ok: false; error: string };

export function checkTitle(raw: unknown): TitleCheck {
  if (typeof raw !== 'string') return { ok: false, error: 'Give it a name.' };
  const title = raw.replace(/\s+/g, ' ').trim();
  if (!title) return { ok: false, error: 'The name can\'t be empty.' };
  if (title.length > MAX_TITLE) return { ok: false, error: `The name is too long: ${MAX_TITLE} characters at most (this one is ${title.length}).` };
  return { ok: true, title };
}

export const renamedLine = (from: string, to: string): string => `Renamed from ${from} to ${to}`;
