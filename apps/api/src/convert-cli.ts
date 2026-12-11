// npm run convert -w @openpocket/api -- <dry-run|revert|recover> (OP #725). Talks to DATABASE_URL directly; reads no other config.
//   dry-run   applies the schema to a COPY of the database, runs the whole single -> multi conversion and rolls it back, and prints
//             what it found. Needs --copy: the schema step writes, so never point it at production.
//   revert    before the owner's claim: back to single mode (only the mode row, the conversion row and user 1's login change).
//   recover   command-line emergency recovery after the claim: the web password login works for 30 minutes.
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { convertToMulti, openRecovery, revertConversion } from './conversionstore.js';
import { formatReport } from './conversion.js';

const [cmd, ...flags] = process.argv.slice(2);
const url = process.env.DATABASE_URL;
if (!url || !['dry-run', 'revert', 'recover'].includes(cmd ?? '')) {
  console.error('Usage: DATABASE_URL=... OWNER_GITHUB_LOGIN=... convert-cli <dry-run --copy | revert | recover>');
  process.exit(2);
}
if (cmd === 'dry-run' && !flags.includes('--copy')) {
  console.error('dry-run applies the schema first, so run it on a copy of the database and say so with --copy.');
  process.exit(2);
}

const db = new pg.Client({ connectionString: url, ssl: /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: true } });
await db.connect();
try {
  if (cmd === 'dry-run') {
    await db.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
    const report = await convertToMulti(db, { ownerLogin: process.env.OWNER_GITHUB_LOGIN, dryRun: true });
    console.log(report ? formatReport(report) : 'Nothing to convert: this database is not a single instance (or is already converted).');
  } else if (cmd === 'revert') {
    await revertConversion(db);
    console.log('Reverted: the database is a single instance again. Redeploy the previous revision with OPENPOCKET_MODE=single.');
  } else {
    console.log(`Password sign-in on the web is open until ${await openRecovery(db)}. Sign in, fix what is wrong, and it closes by itself.`);
  }
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await db.end();
}
