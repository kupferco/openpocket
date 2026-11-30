import { pool } from './db.js';
import { redact } from './redact.js';
import { accessTokenOf, revokeConnection, listConnections } from './repos/connections.js';
import { getTask, listTasks, updateTask } from './repos/tasks.js';
import { continueTask, stopTask } from './service.js';
import { pgOAuthStore } from './oauthstore.js';
import type { AccountStore } from './account.js';

// Postgres side of account.ts. Tokens only pass through `accessToken` for the provider's revoke call.
export const pgAccountStore: AccountStore = {
  async profile(userId) {
    const r = await pool.query<{ login: string; name: string | null; email: string | null; engine_default: string | null }>(
      `SELECT login, name, email, engine_default FROM users WHERE id = $1 AND status = 'active'`, [userId]);
    return r.rows[0] ? { login: r.rows[0].login, name: r.rows[0].name, email: r.rows[0].email, engineDefault: r.rows[0].engine_default } : null;
  },
  async connections(userId) {
    return (await listConnections(userId)).map((c) => ({ id: c.id, provider: c.provider, status: c.status, createdAt: c.createdAt, revokedAt: c.revokedAt }));
  },
  async apiKey(userId) {
    const r = await pool.query<{ api_key_last4: string | null }>('SELECT api_key_last4 FROM user_settings WHERE user_id = $1', [userId]);
    return { last4: r.rows[0]?.api_key_last4 ?? null };
  },
  async accessToken(userId, id) {
    return accessTokenOf(userId, id);
  },
  async revoke(userId, id) {
    return revokeConnection(userId, id);
  },
  async activeConnectionIds(userId) {
    return (await listConnections(userId)).filter((c) => c.status === 'active').map((c) => c.id);
  },
  async hold(userId, provider) {
    let n = 0;
    for (const t of await listTasks({ userId, activeOnly: true, limit: 200 })) {
      if (t.connectionPause || !['queued', 'working'].includes(t.state)) continue;
      try {
        if (t.runActive) await stopTask(t.id);
      } catch { /* finished on its own, or not reachable: it is held below either way */ }
      const now = await getTask(t.id);
      if (!now || ['merged', 'closed', 'failed', 'no_changes'].includes(now.state)) continue;
      await updateTask(t.id, { state: 'stopped', runActive: false, connectionPause: provider, lastNote: `Paused: ${provider} was disconnected. Reconnect to carry on.` });
      n += 1;
    }
    return n;
  },
  async resume(userId, provider) {
    let n = 0;
    for (const t of await listTasks({ userId, activeOnly: true, limit: 200 })) {
      if (t.connectionPause !== provider || t.state !== 'stopped' || t.runActive) continue;
      try {
        await updateTask(t.id, { connectionPause: null });
        await continueTask(t.id, 'The connection is back. Carry on with the task as described above.', [], 'auto');
        n += 1;
      } catch (err) {
        console.error(`resume of held task ${t.id} failed`, err instanceof Error ? err.message : 'error');
      }
    }
    return n;
  },
  async revokeClientTokens(userId) {
    await pgOAuthStore.revokeUser(userId);
  },
  async audit(userId, actor, action, detail) {
    await pool.query('INSERT INTO audit_log (user_id, actor, action, detail) VALUES ($1,$2,$3,$4)', [userId, actor, action, redact(detail).slice(0, 500)]);
  },
  async recentAudit(userId, limit) {
    const r = await pool.query<{ action: string; detail: string; at: Date }>('SELECT action, detail, at FROM audit_log WHERE user_id = $1 ORDER BY id DESC LIMIT $2', [userId, limit]);
    return r.rows.map((x) => ({ action: x.action, detail: x.detail, at: x.at.toISOString() }));
  },
};
