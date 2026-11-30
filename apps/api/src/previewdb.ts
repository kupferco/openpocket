// Per-task previews each get their own database on the same Postgres server
// as the viber-staging copy: viber_preview_<task number>. No new
// infrastructure; the database is created on first start and dropped by the
// pipeline when the pull request closes.

export function previewDatabaseName(previewId: string): string {
  if (!/^[0-9]+$/.test(previewId)) throw new Error(`Bad preview id "${previewId}"`);
  return `viber_preview_${previewId}`;
}

// The same server and credentials, another database name.
export function withDatabase(url: string, database: string): string {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
}

export const isLocalUrl = (url: string): boolean => /localhost|127\.0\.0\.1/.test(url);
