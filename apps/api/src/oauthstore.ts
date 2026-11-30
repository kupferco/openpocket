import { pool } from './db.js';
import type { Client, CodeRow, OAuthStore, TokenRow } from './oauth.js';

const ms = (d: Date | null): number | null => (d ? d.getTime() : null);
const at = (n: number | null): Date | null => (n === null ? null : new Date(n));

const codeRow = (r: Record<string, any>): CodeRow => ({
  clientId: r.client_id, userId: Number(r.user_id), familyId: r.family_id, redirectUri: r.redirect_uri,
  codeChallenge: r.code_challenge, expiresAt: r.expires_at.getTime(), usedAt: ms(r.used_at),
});
const tokenRow = (r: Record<string, any>): TokenRow => ({
  kind: r.kind, familyId: r.family_id, clientId: r.client_id, userId: Number(r.user_id),
  expiresAt: r.expires_at.getTime(), usedAt: ms(r.used_at), revokedAt: ms(r.revoked_at),
});

export const pgOAuthStore: OAuthStore = {
  async saveClient(c: Client) {
    await pool.query('INSERT INTO oauth_clients (client_id, client_name, redirect_uris) VALUES ($1, $2, $3)', [c.clientId, c.clientName, c.redirectUris]);
  },
  async getClient(id) {
    const { rows } = await pool.query('SELECT client_id, client_name, redirect_uris FROM oauth_clients WHERE client_id = $1', [id]);
    return rows[0] ? { clientId: rows[0].client_id, clientName: rows[0].client_name, redirectUris: rows[0].redirect_uris } : null;
  },
  async saveCode(hash, r) {
    await pool.query(
      'INSERT INTO oauth_codes (code_hash, client_id, user_id, family_id, redirect_uri, code_challenge, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [hash, r.clientId, r.userId, r.familyId, r.redirectUri, r.codeChallenge, at(r.expiresAt)],
    );
  },
  async getCode(hash) {
    const { rows } = await pool.query('SELECT * FROM oauth_codes WHERE code_hash = $1', [hash]);
    return rows[0] ? codeRow(rows[0]) : null;
  },
  async claimCode(hash) {
    const { rows } = await pool.query('UPDATE oauth_codes SET used_at = now() WHERE code_hash = $1 AND used_at IS NULL RETURNING *', [hash]);
    return rows[0] ? codeRow(rows[0]) : null;
  },
  async saveToken(hash, r) {
    await pool.query(
      'INSERT INTO oauth_tokens (token_hash, kind, family_id, client_id, user_id, expires_at) VALUES ($1,$2,$3,$4,$5,$6)',
      [hash, r.kind, r.familyId, r.clientId, r.userId, at(r.expiresAt)],
    );
  },
  async getToken(hash) {
    const { rows } = await pool.query('SELECT * FROM oauth_tokens WHERE token_hash = $1', [hash]);
    return rows[0] ? tokenRow(rows[0]) : null;
  },
  async claimRefresh(hash) {
    const { rows } = await pool.query(
      "UPDATE oauth_tokens SET used_at = now() WHERE token_hash = $1 AND kind = 'refresh' AND used_at IS NULL AND revoked_at IS NULL RETURNING *",
      [hash],
    );
    return rows[0] ? tokenRow(rows[0]) : null;
  },
  async revokeFamily(familyId) {
    await pool.query('UPDATE oauth_tokens SET revoked_at = now() WHERE family_id = $1 AND revoked_at IS NULL', [familyId]);
  },
  async revokeUser(userId) {
    await pool.query('UPDATE oauth_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
  },
  async userActive(userId) {
    const { rows } = await pool.query("SELECT 1 FROM users WHERE id = $1 AND status = 'active'", [userId]);
    return rows.length > 0;
  },
};
