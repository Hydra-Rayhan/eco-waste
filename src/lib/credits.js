const { query } = require('../db');

const DEFAULT_COLLECTOR_RATE = 15;
const DEFAULT_CREDIT_RATE = 2;

/**
 * Returns the user's current non-expired eco-credit balance (1 credit = 1 BDT).
 */
async function getCreditBalance(userId, run = query) {
  const { rows } = await run(
    `SELECT COALESCE(SUM(amount), 0) AS balance
       FROM credit_ledger
      WHERE user_id = $1
        AND (expires_at IS NULL OR expires_at > now())`,
    [userId],
  );
  const raw = Number(rows[0]?.balance || 0);
  return Math.max(0, Math.round(raw * 100) / 100);
}

/**
 * Returns recent eco-credit ledger entries for the user.
 */
async function getCreditHistory(userId, limit = 50, run = query) {
  const { rows } = await run(
    `SELECT id, amount, kind, reference_type, reference_id, note, expires_at, created_at
       FROM credit_ledger
      WHERE user_id = $1
      ORDER BY created_at DESC, id DESC
      LIMIT $2`,
    [userId, limit],
  );
  return rows.map((r) => ({
    id: r.id,
    amount: Number(r.amount),
    kind: r.kind,
    reference_type: r.reference_type,
    reference_id: r.reference_id,
    note: r.note,
    expires_at: r.expires_at ? new Date(r.expires_at).toISOString() : null,
    created_at: new Date(r.created_at).toISOString(),
  }));
}

module.exports = {
  DEFAULT_COLLECTOR_RATE,
  DEFAULT_CREDIT_RATE,
  getCreditBalance,
  getCreditHistory,
};
