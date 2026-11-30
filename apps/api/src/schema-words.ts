// Turns an Atlas plan (SQL) into short sentences that read well aloud, and
// says which changes lose data. Unrecognised statements are still counted,
// so nothing in a plan is ever silently left out of the description.

const NAME = String.raw`(?:"?[\w]+"?\.)?"?([\w]+)"?`;
const re = (s: string) => new RegExp(s, 'i');

export interface PlanWords {
  lines: string[];
  destructive: string[];
}

function clauses(alter: string): string[] {
  // ALTER TABLE t ADD COLUMN a ..., DROP COLUMN b, ... — split on the commas
  // that start a new clause, not the ones inside types or defaults.
  return alter.split(/,\s*(?=(?:ADD|DROP|ALTER|RENAME)\s)/i);
}

export function describePlan(plan: string): PlanWords {
  // Keep SQL only: drop comments, and anything before the first statement
  // (the deploy script's "Planning against prod…" line, say).
  const sqlStart = /^\s*(CREATE|ALTER|DROP|TRUNCATE|DELETE|INSERT|UPDATE|COMMENT|GRANT|REVOKE|SET|DO)\b/i;
  const lines0 = plan.split('\n').filter((l) => !/^\s*--/.test(l));
  const first = lines0.findIndex((l) => sqlStart.test(l));
  const statements = (first < 0 ? [] : lines0.slice(first))
    .join('\n')
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);
  const lines: string[] = [];
  const destructive: string[] = [];
  let other = 0;

  for (const st of statements) {
    let m: RegExpMatchArray | null;
    if ((m = st.match(re(`^CREATE TABLE\\s+(?:IF NOT EXISTS\\s+)?${NAME}`)))) {
      lines.push(`adds a table, ${m[1]}`);
    } else if ((m = st.match(re(`^DROP TABLE\\s+(?:IF EXISTS\\s+)?${NAME}`)))) {
      const s = `removes the table ${m[1]} and everything in it`;
      lines.push(s);
      destructive.push(s);
    } else if ((m = st.match(re(`^ALTER TABLE\\s+(?:ONLY\\s+)?${NAME}\\s+([\\s\\S]*)$`)))) {
      const table = m[1];
      for (const c of clauses(m[2] ?? '')) {
        let k: RegExpMatchArray | null;
        if ((k = c.match(re(`^ADD COLUMN\\s+${NAME}`)))) lines.push(`adds a column, ${k[1]}, to ${table}`);
        else if ((k = c.match(re(`^DROP COLUMN\\s+${NAME}`)))) {
          const s = `removes the column ${k[1]} from ${table}, and its data`;
          lines.push(s);
          destructive.push(s);
        } else if ((k = c.match(re(`^ALTER COLUMN\\s+${NAME}\\s+(?:SET DATA\\s+)?TYPE`)))) {
          const s = `changes the type of ${table}.${k[1]}, which can lose or reject data`;
          lines.push(s);
          destructive.push(s);
        } else if ((k = c.match(re(`^ALTER COLUMN\\s+${NAME}\\s+SET NOT NULL`)))) {
          lines.push(`makes ${table}.${k[1]} required`);
        } else if ((k = c.match(re(`^RENAME COLUMN\\s+${NAME}\\s+TO\\s+${NAME}`)))) {
          lines.push(`renames ${table}.${k[1]} to ${k[2]}`);
        } else if (re('^(ADD|DROP)\\s+CONSTRAINT').test(c)) lines.push(`changes a rule on ${table}`);
        else other++;
      }
    } else if ((m = st.match(re(`^CREATE (?:UNIQUE )?INDEX\\s+(?:CONCURRENTLY\\s+)?(?:IF NOT EXISTS\\s+)?${NAME}\\s+ON\\s+${NAME}`)))) {
      lines.push(`adds an index on ${m[2]}`);
    } else if (re('^DROP INDEX').test(st)) {
      lines.push('removes an index');
    } else if (re('^TRUNCATE').test(st) || re('^DELETE\\s').test(st)) {
      const s = 'deletes rows';
      lines.push(s);
      destructive.push(s);
    } else other++;
  }
  if (other) lines.push(`${other} other change${other === 1 ? '' : 's'}`);
  return { lines, destructive };
}

// "adds a table, x; adds a column, y, to z; and removes …"
export function sayPlan(plan: string): string {
  const { lines } = describePlan(plan);
  if (lines.length === 0) return 'no recognisable changes';
  if (lines.length === 1) return lines[0]!;
  return `${lines.slice(0, -1).join('; ')}; and ${lines[lines.length - 1]}`;
}
