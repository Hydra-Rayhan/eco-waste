/**
 * Notifications and activity history. Both take a query function so they can run inside
 * a transaction (pass client.query) or on their own (pass the default query).
 */
const { query: defaultQuery } = require('../db');

/** Tells one user something happened. `link` is an in-app path such as /household/. */
async function notify(userId, message, link = null, run = defaultQuery) {
  if (!userId) return;
  await run('INSERT INTO notifications (user_id, message, link) VALUES ($1, $2, $3)', [userId, message, link]);
}

/** Records an entry in the activity history of one user. */
async function logActivity(userId, actorId, action, detail, run = defaultQuery) {
  if (!userId) return;
  await run('INSERT INTO activity_logs (user_id, actor_id, action, detail) VALUES ($1, $2, $3, $4)', [
    userId,
    actorId || null,
    action,
    detail,
  ]);
}

module.exports = { notify, logActivity };
