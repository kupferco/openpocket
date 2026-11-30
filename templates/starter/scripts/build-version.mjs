// Writes public/build-version.json at build time. The page polls it to notice a new build.
import { mkdirSync, writeFileSync } from 'node:fs';

const version = process.env.VERCEL_GIT_COMMIT_SHA || process.env.GITHUB_SHA || String(Date.now());
mkdirSync('public', { recursive: true });
writeFileSync('public/build-version.json', JSON.stringify({ version, builtAt: new Date().toISOString() }) + '\n');
console.log(`build-version.json: ${version.slice(0, 7)}`);
