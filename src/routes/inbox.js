const { Router } = require('express');
const { query } = require('../db');
const { requireAuth } = require('../middleware/auth');

const router = Router();
router.use(requireAuth());

router.get('/notifications', async (req, res) => {
  const { rows } = await query(
    `SELECT id, message, link, read_at, created_at FROM notifications
      WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100`,
    [req.user.id],
  );
  const unread = rows.filter((r) => r.read_at === null).length;
  res.json({
    unread,
    data: rows.map((r) => ({
      id: r.id,
      message: r.message,
      link: r.link,
      read: r.read_at !== null,
      created_at: new Date(r.created_at).toISOString(),
    })),
  });
});

router.post('/notifications/read-all', async (req, res) => {
  await query('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [req.user.id]);
  res.json({ message: 'All notifications marked as read.' });
});

router.post('/notifications/:id/read', async (req, res) => {
  const { rowCount } = await query(
    'UPDATE notifications SET read_at = now() WHERE id = $1 AND user_id = $2 AND read_at IS NULL',
    [Number(req.params.id), req.user.id],
  );
  if (rowCount === 0) return res.status(404).json({ message: 'Notification not found.' });
  return res.json({ message: 'Marked as read.' });
});

router.get('/activity', async (req, res) => {
  const { rows } = await query(
    `SELECT al.id, al.action, al.detail, al.created_at, a.name AS actor_name
       FROM activity_logs al
       LEFT JOIN users a ON a.id = al.actor_id
      WHERE al.user_id = $1
      ORDER BY al.created_at DESC LIMIT 200`,
    [req.user.id],
  );
  res.json({
    data: rows.map((r) => ({
      id: r.id,
      action: r.action,
      detail: r.detail,
      actor: r.actor_name,
      created_at: new Date(r.created_at).toISOString(),
    })),
  });
});

module.exports = router;
