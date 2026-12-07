const { Router } = require('express');
const { query } = require('../db');
const { requireAuth } = require('../middleware/auth');

const router = Router();
router.use(requireAuth(['admin']));

const ROLES = ['household', 'collector', 'municipal_officer', 'recycler', 'admin'];
const STATUSES = ['requested', 'accepted', 'scheduled', 'in_progress', 'collected', 'verified', 'completed', 'cancelled'];

// Empty query-string values (from the filter forms) mean "no filter".
const filter = (value) => (value === undefined || value === '' ? null : value);

router.get('/stats', async (req, res) => {
  const { rows } = await query(`
    SELECT
      (SELECT COUNT(*) FROM users)::int AS users,
      (SELECT COUNT(*) FROM pickup_requests)::int AS requests,
      (SELECT COUNT(*) FROM pickup_requests
        WHERE status IN ('requested', 'accepted', 'scheduled', 'in_progress', 'collected'))::int AS open_requests,
      (SELECT COUNT(*) FROM waste_categories WHERE is_active = TRUE)::int AS active_categories`);
  res.json(rows[0]);
});

router.get('/users', async (req, res) => {
  const role = filter(req.query.role);
  const districtId = filter(req.query.district_id);
  const { rows } = await query(
    `SELECT u.id, u.name, u.email, u.phone, u.role, u.is_active, u.district_id, d.name AS district_name
       FROM users u LEFT JOIN districts d ON d.id = u.district_id
      WHERE ($1::text IS NULL OR u.role = $1)
        AND ($2::int IS NULL OR u.district_id = $2)
      ORDER BY u.created_at DESC`,
    [role, districtId === null ? null : Number(districtId)],
  );
  res.json(
    rows.map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      phone: row.phone,
      role: row.role,
      is_active: row.is_active,
      district: row.district_id ? { id: row.district_id, name: row.district_name } : null,
    })),
  );
});

router.patch('/users/:id', async (req, res) => {
  const id = Number(req.params.id);
  const body = req.body || {};
  const errors = {};

  if (!ROLES.includes(body.role)) errors.role = ['Choose a valid role.'];
  const districtId = body.district_id === null || body.district_id === '' ? null : Number(body.district_id);
  if (body.role !== 'admin' && !districtId) errors.district_id = ['Non-admin users need a district.'];
  if (typeof body.is_active !== 'boolean') errors.is_active = ['Set active or inactive.'];
  if (id === req.user.id && (body.is_active === false || body.role !== 'admin')) {
    errors.role = ['You cannot remove your own administrator access or deactivate yourself.'];
  }

  if (Object.keys(errors).length > 0) {
    return res.status(422).json({ message: 'Please check the highlighted fields.', errors });
  }

  const { rowCount } = await query(
    'UPDATE users SET role = $2, district_id = $3, is_active = $4 WHERE id = $1',
    [id, body.role, districtId, body.is_active],
  );
  if (rowCount === 0) return res.status(404).json({ message: 'User not found.' });
  return res.json({ message: 'User updated.' });
});

router.get('/pickup-requests', async (req, res) => {
  const status = filter(req.query.status);
  if (status !== null && !STATUSES.includes(status)) return res.json([]);

  const { rows } = await query(
    `SELECT pr.id, pr.status, pr.estimated_quantity_kg, pr.actual_quantity_kg, pr.pickup_address,
            to_char(pr.preferred_pickup_date, 'YYYY-MM-DD') AS preferred_pickup_date,
            wc.id AS category_id, wc.name AS category_name,
            d.id AS district_id, d.name AS district_name,
            h.id AS household_id, h.name AS household_name,
            c.id AS collector_id, c.name AS collector_name
       FROM pickup_requests pr
       JOIN waste_categories wc ON wc.id = pr.waste_category_id
       JOIN districts d ON d.id = pr.district_id
       JOIN users h ON h.id = pr.household_id
       LEFT JOIN users c ON c.id = pr.collector_id
      WHERE ($1::text IS NULL OR pr.status = $1)
      ORDER BY pr.created_at DESC`,
    [status],
  );

  res.json(
    rows.map((r) => ({
      id: r.id,
      status: r.status,
      waste_category: { id: r.category_id, name: r.category_name },
      district: { id: r.district_id, name: r.district_name },
      household: { id: r.household_id, name: r.household_name },
      collector: r.collector_id ? { id: r.collector_id, name: r.collector_name } : null,
      estimated_quantity_kg: Number(r.estimated_quantity_kg),
      actual_quantity_kg: r.actual_quantity_kg === null ? null : Number(r.actual_quantity_kg),
      pickup_address: r.pickup_address,
      preferred_pickup_date: r.preferred_pickup_date,
    })),
  );
});

router.get('/waste-categories', async (req, res) => {
  const { rows } = await query('SELECT id, name, description, is_active FROM waste_categories ORDER BY name');
  res.json(rows);
});

router.post('/waste-categories', async (req, res) => {
  const name = String(req.body?.name || '').trim();
  const description = String(req.body?.description || '').trim() || null;
  if (!name || name.length > 80) {
    return res.status(422).json({ message: 'Please check the highlighted fields.', errors: { name: ['Enter a name (up to 80 characters).'] } });
  }

  const existing = await query('SELECT 1 FROM waste_categories WHERE name = $1', [name]);
  if (existing.rowCount > 0) {
    return res.status(422).json({ message: 'Please check the highlighted fields.', errors: { name: ['This category already exists.'] } });
  }

  const { rows } = await query(
    'INSERT INTO waste_categories (name, description) VALUES ($1, $2) RETURNING id, name, description, is_active',
    [name, description],
  );
  return res.status(201).json(rows[0]);
});

router.patch('/waste-categories/:id', async (req, res) => {
  if (typeof req.body?.is_active !== 'boolean') {
    return res.status(422).json({ message: 'Please check the highlighted fields.', errors: { is_active: ['Set active or hidden.'] } });
  }
  const { rows } = await query(
    'UPDATE waste_categories SET is_active = $2 WHERE id = $1 RETURNING id, name, description, is_active',
    [Number(req.params.id), req.body.is_active],
  );
  if (rows.length === 0) return res.status(404).json({ message: 'Category not found.' });
  return res.json(rows[0]);
});

module.exports = router;
