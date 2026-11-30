import { pool } from '../db.js';
import { redact } from '../redact.js';

// audit_log writes (OP T25 starts them; T15 adds the rest). `detail` is never a secret.
export type AuditAction = 'connect' | 'disconnect' | 'deploy' | 'delete' | 'token_use' | 'revoke_all';

export async function writeAudit(userId: number | null, actor: string, action: AuditAction, detail = ''): Promise<void> {
  try {
    await pool.query(`INSERT INTO audit_log (user_id, actor, action, detail) VALUES ($1,$2,$3,$4)`, [userId, actor, action, redact(detail).slice(0, 500)]);
  } catch (err) {
    console.error('audit_log write failed', (err as Error).message);
  }
}
