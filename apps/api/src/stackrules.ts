// The stack rules every OpenPocket app repo carries for its coding agents, rendered from
// one template. The starter (templates/starter) holds the same files at its root;
// stackrules.test.ts fails if they drift apart.

export const STACK_START = '<!-- openpocket-stack:start -->';
export const STACK_END = '<!-- openpocket-stack:end -->';

export const STACK_FILES = ['CLAUDE.md', 'AGENTS.md', '.github/copilot-instructions.md'] as const;

export function stackRules(): string {
  return `## App stack rules (OpenPocket)

- Use the stack that is already here: Node (LTS), TypeScript, npm, Vite with React for the
  front end, Node functions in \`api/*.ts\` for the back end (Vercel). One repo, one \`package.json\`.
- Never add Next.js, and never switch the front end framework, bundler or package manager.
- The database schema lives only in \`db/schema.sql\`, as declarative SQL. Edit that file for
  any schema change. Never write migration files.
- Put \`needs_database\` (on its own line) in the pull request description when the change
  needs a database or changes the schema. Leave it out otherwise.
- No secrets in code, tests, logs, commits or pull request text. Read them from environment
  variables and list the names you need in the pull request description.
- Do not deploy, and do not touch production or any deployed database. Pushing the branch is
  enough; previews are built from it.
- Add or update a test for what you change, and run typecheck, tests and build before you finish.`;
}

// The block written into one rules file, between markers so it can be updated in place.
export function stackBlock(): string {
  return `${STACK_START}\n${stackRules()}\n${STACK_END}`;
}

export function withStackBlock(current: string | null, file: string): string {
  const block = stackBlock();
  if (!current) {
    const title = file === 'AGENTS.md' ? '# Agent instructions' : file === 'CLAUDE.md' ? '# Working notes for Claude' : '# Copilot instructions';
    return `${title}\n\n${block}\n`;
  }
  const marked = new RegExp(`${STACK_START}[\\s\\S]*?${STACK_END}`);
  return marked.test(current) ? current.replace(marked, block) : `${current.replace(/\s*$/, '')}\n\n${block}\n`;
}

// What to ask before touching an existing repo: the starter's vercel.json and api/ are
// only added to a repo with a package.json if the person says yes.
export function starterQuestion(has: { packageJson: boolean; vercelJson: boolean; apiDir: boolean }): string | null {
  if (!has.packageJson) return null;
  const missing = [!has.vercelJson && '`vercel.json`', !has.apiDir && 'an `api/` folder'].filter(Boolean);
  if (missing.length === 0) return null;
  return `Question: this repo already has a package.json. Add ${missing.join(' and ')} from the starter? Nothing was added; say yes in a task and it will be.`;
}
