const { Router } = require('express');
const { query } = require('../db');
const { loadUser } = require('../middleware/auth');
const { districtCoords } = require('../lib/geo');

const router = Router();

// Every API request reads the session cookie (if any) into req.user.
router.use(loadUser);
router.use('/auth', require('./auth'));
router.use('/pickup-requests', require('./pickups'));
router.use('/collector', require('./collector'));
router.use('/admin', require('./admin'));
router.use('/municipal', require('./municipal'));
router.use('/recycler', require('./recycler'));
router.use('/shop', require('./shop'));
router.use('/uploads', require('./uploads'));
router.use('/reports', require('./reports'));
router.use('/inbox', require('./inbox'));
router.use('/ai', require('./ai'));
router.use('/feedback', require('./feedback'));

router.get('/health', async (req, res) => {
  await query('SELECT 1');
  res.json({ status: 'ok' });
});

// Divisions with their districts. Used by the registration and request forms.
router.get('/locations', async (req, res) => {
  const { rows } = await query(
    `SELECT dv.id AS division_id, dv.name AS division_name, d.id AS district_id, d.name AS district_name
       FROM divisions dv
       JOIN districts d ON d.division_id = dv.id
      ORDER BY dv.name, d.name`,
  );

  const divisions = new Map();
  for (const row of rows) {
    if (!divisions.has(row.division_id)) {
      divisions.set(row.division_id, { id: row.division_id, name: row.division_name, districts: [] });
    }
    const coords = districtCoords(row.district_name);
    divisions.get(row.division_id).districts.push({
      id: row.district_id,
      name: row.district_name,
      latitude: coords ? coords.latitude : null,
      longitude: coords ? coords.longitude : null,
    });
  }

  res.json({ data: [...divisions.values()] });
});

router.get('/waste-categories', async (req, res) => {
  const { rows } = await query(
    'SELECT id, name, description FROM waste_categories WHERE is_active = TRUE ORDER BY name',
  );
  res.json({ data: rows });
});

module.exports = router;
