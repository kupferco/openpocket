import { config } from './config.js';
import { pool } from './db.js';
import { loadConversion } from './conversionstore.js';
import { passwordLoginAllowed } from './conversion.js';

// Only a converted instance (a `conversion` row) turns the web password off, and only after the claim. A preview keeps its test login.
// Kept out of the route file: handlers reach the database only through scope() (scope.test.ts).
export async function passwordLoginOpen(): Promise<boolean> {
  if (config.isPreview) return true;
  const rec = await loadConversion(pool);
  return rec === null ? true : passwordLoginAllowed(config.mode, rec);
}
