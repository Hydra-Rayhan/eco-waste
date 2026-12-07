const { Router } = require('express');
const { query } = require('../db');
const { requireAuth } = require('../middleware/auth');

const router = Router();
router.use(requireAuth(['household']));

// Completed pickups of this household that have a collector and no rating yet.
// No column stores the completion time, so updated_at (set by the final status change) stands in.
router.get('/eligible', async (req, res) => {
  const { rows } = await query(
    `SELECT pr.id AS pickup_request_id, c.name AS collector_name, wc.name AS waste_category_name,
            pr.updated_at AS completed_at
       FROM pickup_requests pr
       JOIN users c ON c.id = pr.collector_id
       JOIN waste_categories wc ON wc.id = pr.waste_category_id
      WHERE pr.household_id = $1 AND pr.status = 'completed'
        AND NOT EXISTS (SELECT 1 FROM feedback f WHERE f.pickup_request_id = pr.id)
      ORDER BY pr.updated_at DESC`,
    [req.user.id],
  );
  res.json({
    data: rows.map((r) => ({
      pickup_request_id: r.pickup_request_id,
      collector_name: r.collector_name,
      waste_category_name: r.waste_category_name,
      completed_at: new Date(r.completed_at).toISOString(),
    })),
  });
});

router.get('/mine', async (req, res) => {
  const { rows } = await query(
    `SELECT f.id, f.pickup_request_id, c.name AS collector_name, f.rating, f.comment, f.created_at
       FROM feedback f
       JOIN users c ON c.id = f.collector_id
      WHERE f.household_id = $1
      ORDER BY f.created_at DESC`,
    [req.user.id],
  );
  res.json({
    data: rows.map((r) => ({
      id: r.id,
      pickup_request_id: r.pickup_request_id,
      collector_name: r.collector_name,
      rating: r.rating,
      comment: r.comment,
      created_at: new Date(r.created_at).toISOString(),
    })),
  });
});

router.post('/', async (req, res) => {
  const body = req.body || {};
  const pickupId = body.pickup_request_id;
  const rating = body.rating;
  const comment = typeof body.comment === 'string' ? body.comment.trim() : '';

  const errors = {};
  if (!Number.isInteger(pickupId)) errors.pickup_request_id = ['Choose a pickup to rate.'];
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) errors.rating = ['Choose a rating from 1 to 5.'];
  if (comment.length < 1 || comment.length > 1000) errors.comment = ['Write a comment of 1 to 1000 characters.'];
  if (Object.keys(errors).length > 0) {
    return res.status(422).json({ message: 'Please check the highlighted fields.', errors });
  }

  const { rows } = await query(
    'SELECT id, household_id, collector_id, district_id, status FROM pickup_requests WHERE id = $1',
    [pickupId],
  );
  const pickup = rows[0];
  if (!pickup || pickup.household_id !== req.user.id) {
    return res.status(404).json({ message: 'Request not found.' });
  }
  if (pickup.status !== 'completed' || pickup.collector_id === null) {
    return res.status(422).json({
      message: 'Only completed pickups can be rated.',
      errors: { pickup_request_id: ['Only completed pickups can be rated.'] },
    });
  }

  try {
    const inserted = await query(
      `INSERT INTO feedback (pickup_request_id, household_id, collector_id, district_id, rating, comment)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [pickup.id, pickup.household_id, pickup.collector_id, pickup.district_id, rating, comment],
    );
    return res.status(201).json({ message: 'Thank you for your feedback.', data: { id: inserted.rows[0].id } });
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({ message: 'You have already rated this pickup.' });
    }
    throw error;
  }
});

module.exports = router;
