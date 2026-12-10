const { Router } = require('express');
const { pool, query } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { dhakaDate, parseDhakaDateTime, formatDhakaDateTime } = require('../lib/time');
const { notify, logActivity } = require('../lib/events');
const { parseCoords, haversineKm } = require('../lib/geo');
const { MEDIA_ROUTE } = require('../lib/media');

const isHttpUrl = (value) => {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
};

const PICKUP_LABELS = {
  requested: 'requested',
  accepted: 'accepted',
  scheduled: 'scheduled',
  in_progress: 'in progress',
  collected: 'collected',
  verified: 'verified',
  completed: 'completed',
  cancelled: 'cancelled',
};

const router = Router();
router.use(requireAuth());

const PICKUP_SELECT = `
  SELECT pr.id, pr.status, pr.household_id, pr.district_id, pr.collector_id,
         pr.estimated_quantity_kg, pr.actual_quantity_kg, pr.verified_quantity_kg,
         pr.delivery_batch_id, pr.photo_url, pr.pickup_address,
         pr.pickup_latitude, pr.pickup_longitude, pr.description,
         to_char(pr.preferred_pickup_date, 'YYYY-MM-DD') AS preferred_pickup_date,
         pr.scheduled_at, pr.created_at,
         wc.id AS category_id, wc.name AS category_name,
         d.name AS district_name,
         h.name AS household_name, h.phone AS household_phone,
         c.name AS collector_name
    FROM pickup_requests pr
    JOIN waste_categories wc ON wc.id = pr.waste_category_id
    JOIN districts d ON d.id = pr.district_id
    JOIN users h ON h.id = pr.household_id
    LEFT JOIN users c ON c.id = pr.collector_id`;

function toPickup(r, timeline) {
  const out = {
    id: r.id,
    status: r.status,
    waste_category: { id: r.category_id, name: r.category_name },
    district: { id: r.district_id, name: r.district_name },
    household: { id: r.household_id, name: r.household_name, phone: r.household_phone },
    collector: r.collector_id ? { id: r.collector_id, name: r.collector_name } : null,
    pickup_address: r.pickup_address,
    pickup_latitude: r.pickup_latitude === null || r.pickup_latitude === undefined ? null : Number(r.pickup_latitude),
    pickup_longitude: r.pickup_longitude === null || r.pickup_longitude === undefined ? null : Number(r.pickup_longitude),
    photo_url: r.photo_url || null,
    description: r.description,
    estimated_quantity_kg: Number(r.estimated_quantity_kg),
    actual_quantity_kg: r.actual_quantity_kg === null ? null : Number(r.actual_quantity_kg),
    verified_quantity_kg: r.verified_quantity_kg === null || r.verified_quantity_kg === undefined ? null : Number(r.verified_quantity_kg),
    delivery_batch_id: r.delivery_batch_id || null,
    preferred_pickup_date: r.preferred_pickup_date,
    scheduled_at: r.scheduled_at ? new Date(r.scheduled_at).toISOString() : null,
    created_at: new Date(r.created_at).toISOString(),
  };
  if (timeline) out.timeline = timeline;
  return out;
}

async function fetchTimeline(id) {
  const { rows } = await query(
    'SELECT to_status AS status, created_at FROM pickup_request_status_logs WHERE pickup_request_id = $1 ORDER BY id',
    [id],
  );
  return rows.map((row) => ({ status: row.status, created_at: new Date(row.created_at).toISOString() }));
}

/** Resolves the collector's reference coordinates from query params or saved profile. */
function resolveOrigin(req) {
  const qCoords = parseCoords(req.query.lat, req.query.lng);
  if (qCoords.provided && qCoords.valid) {
    return { latitude: qCoords.latitude, longitude: qCoords.longitude };
  }
  if (req.user && req.user.latitude !== null && req.user.longitude !== null) {
    return { latitude: req.user.latitude, longitude: req.user.longitude };
  }
  return null;
}

function withDistance(pickup, origin) {
  if (!origin || pickup.pickup_latitude === null || pickup.pickup_longitude === null) {
    return { ...pickup, distance_km: null };
  }
  return {
    ...pickup,
    distance_km: haversineKm(origin.latitude, origin.longitude, pickup.pickup_latitude, pickup.pickup_longitude),
  };
}

function compareNearest(a, b) {
  if (a.distance_km !== null && b.distance_km !== null) {
    if (a.distance_km !== b.distance_km) return a.distance_km - b.distance_km;
  } else if (a.distance_km !== null) {
    return -1;
  } else if (b.distance_km !== null) {
    return 1;
  }
  return 0;
}

/** Returns the request with its timeline when the user may see it, otherwise null. */
async function visiblePickup(id, user, origin = null) {
  const { rows } = await query(`${PICKUP_SELECT} WHERE pr.id = $1`, [id]);
  const row = rows[0];
  if (!row) return null;

  const allowed =
    user.role === 'admin' ||
    (user.role === 'household' && row.household_id === user.id) ||
    ((user.role === 'collector' || user.role === 'municipal_officer') && user.district && row.district_id === user.district.id);

  if (!allowed) return null;
  const pickup = toPickup(row, await fetchTimeline(id));
  return user.role === 'collector' ? withDistance(pickup, origin) : pickup;
}

class ApiError extends Error {
  constructor(status, message, errors) {
    super(message);
    this.status = status;
    this.errors = errors;
  }
}

/**
 * Runs a status change inside a transaction. The row is locked with FOR UPDATE so two
 * collectors cannot accept the same request at the same time.
 */
async function transition(req, res, handler) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(404).json({ message: 'Request not found.' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query('SELECT * FROM pickup_requests WHERE id = $1 FOR UPDATE', [id]);
    const current = rows[0];

    if (!current || !canSee(current, req.user)) {
      throw new ApiError(404, 'Request not found.');
    }

    await handler(client, current, req.body || {});
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    if (error instanceof ApiError) {
      return res.status(error.status).json({ message: error.message, errors: error.errors || {} });
    }
    throw error;
  } finally {
    client.release();
  }

  return res.json(await visiblePickup(id, req.user));
}

function canSee(row, user) {
  return (
    user.role === 'admin' ||
    (user.role === 'household' && row.household_id === user.id) ||
    ((user.role === 'collector' || user.role === 'municipal_officer') && user.district && row.district_id === user.district.id)
  );
}

async function moveTo(client, row, actorId, toStatus, extra = {}) {
  const sets = ['status = $2', 'updated_at = now()'];
  const values = [row.id, toStatus];
  for (const [column, value] of Object.entries(extra)) {
    values.push(value);
    sets.push(`${column} = $${values.length}`);
  }
  await client.query(`UPDATE pickup_requests SET ${sets.join(', ')} WHERE id = $1`, values);
  await client.query(
    `INSERT INTO pickup_request_status_logs (pickup_request_id, actor_id, from_status, to_status)
     VALUES ($1, $2, $3, $4)`,
    [row.id, actorId, row.status, toStatus],
  );

  // The household sees each change in its notifications and activity history.
  const run = client.query.bind(client);
  const label = PICKUP_LABELS[toStatus] || toStatus;
  let notifyText = `Your pickup request #${row.id} is now ${label}.`;
  let activityText = `Pickup request #${row.id} is now ${label}.`;
  if (toStatus === 'scheduled' && extra.scheduled_at) {
    const whenText = formatDhakaDateTime(extra.scheduled_at);
    notifyText = `Your pickup request #${row.id} is scheduled for ${whenText}.`;
    activityText = `Pickup request #${row.id} scheduled for ${whenText}.`;
  }
  await notify(row.household_id, notifyText, '/household/detail.html?id=' + row.id, run);
  await logActivity(row.household_id, actorId, `pickup_${toStatus}`, activityText, run);
}

function requireAssignedCollector(row, user, expectedStatus) {
  if (user.role !== 'collector' || row.collector_id !== user.id) {
    throw new ApiError(403, 'Only the collector assigned to this request can do this.');
  }
  if (row.status !== expectedStatus) {
    throw new ApiError(422, `This request is ${row.status.replace('_', ' ')}, so this step is not allowed.`);
  }
}

// ---- Household -------------------------------------------------------------

router.get('/', async (req, res) => {
  if (req.user.role !== 'household') return res.status(403).json({ message: 'Only households have requests.' });
  const { rows } = await query(`${PICKUP_SELECT} WHERE pr.household_id = $1 ORDER BY pr.created_at DESC`, [
    req.user.id,
  ]);
  res.json(rows.map((row) => toPickup(row)));
});

router.post('/', async (req, res) => {
  if (req.user.role !== 'household' || !req.user.district) {
    return res.status(403).json({ message: 'Only households can submit waste.' });
  }

  const body = req.body || {};
  const errors = {};
  const categoryId = Number(body.waste_category_id || 0);
  const address = String(body.pickup_address || '').trim();
  const coords = parseCoords(body.pickup_latitude, body.pickup_longitude);
  const quantity = Number(body.estimated_quantity_kg);
  const date = String(body.preferred_pickup_date || '');
  const description = String(body.description || '').trim();
  const photoUrl = String(body.photo_url || '').trim() || null;

  const category = await query('SELECT id FROM waste_categories WHERE id = $1 AND is_active = TRUE', [categoryId]);
  if (category.rowCount === 0) errors.waste_category_id = ['Select a waste type.'];
  if (!address || address.length > 255) errors.pickup_address = ['Enter the pickup address (up to 255 characters).'];
  if (coords.provided && !coords.valid) {
    errors.pickup_address = ['Pick a valid location on the map.'];
  }
  if (!(quantity >= 0.1 && quantity <= 10000)) errors.estimated_quantity_kg = ['Enter a weight between 0.1 and 10000 kg.'];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < dhakaDate(1) || date > dhakaDate(30)) {
    errors.preferred_pickup_date = ['Choose a date from tomorrow up to 30 days ahead.'];
  }
  if (description.length > 500) errors.description = ['Notes can be at most 500 characters.'];
  const ownUpload = photoUrl && photoUrl.startsWith(`${MEDIA_ROUTE}?p=${encodeURIComponent(`pickups/${req.user.id}/`)}`);
  if (photoUrl && (photoUrl.length > 500 || !(ownUpload || isHttpUrl(photoUrl)))) {
    errors.photo_url = ['Upload a valid photo or enter an http(s) URL.'];
  }

  if (Object.keys(errors).length > 0) {
    return res.status(422).json({ message: 'Please check the highlighted fields.', errors });
  }

  const { rows } = await query(
    `INSERT INTO pickup_requests
       (household_id, district_id, waste_category_id, estimated_quantity_kg, pickup_address,
        pickup_latitude, pickup_longitude, photo_url, description, preferred_pickup_date)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
    [req.user.id, req.user.district.id, categoryId, quantity, address, coords.latitude, coords.longitude, photoUrl, description || null, date],
  );
  await query(
    `INSERT INTO pickup_request_status_logs (pickup_request_id, actor_id, from_status, to_status)
     VALUES ($1, $2, NULL, 'requested')`,
    [rows[0].id, req.user.id],
  );
  await logActivity(req.user.id, req.user.id, 'pickup_submitted', `Submitted pickup request #${rows[0].id}.`);

  res.status(201).json(await visiblePickup(rows[0].id, req.user));
});

// ---- Collector queues ------------------------------------------------------

router.get('/available', async (req, res) => {
  if (req.user.role !== 'collector' || !req.user.district) {
    return res.status(403).json({ message: 'Only collectors can view open requests.' });
  }
  const categoryId = Number(req.query.category_id) || null;
  const radiusKm = Number(req.query.radius_km);
  const hasRadius = Number.isFinite(radiusKm) && radiusKm > 0;
  const sortMode = req.query.sort === 'date' ? 'date' : 'nearest';
  const origin = resolveOrigin(req);

  // Open requests in the collector's own district that this collector has not declined.
  const { rows } = await query(
    `${PICKUP_SELECT}
      WHERE pr.district_id = $1 AND pr.status = 'requested' AND pr.collector_id IS NULL
        AND ($3::int IS NULL OR pr.waste_category_id = $3)
        AND NOT EXISTS (
          SELECT 1 FROM pickup_request_rejections rj
           WHERE rj.pickup_request_id = pr.id AND rj.collector_id = $2)
      ORDER BY pr.preferred_pickup_date, pr.created_at`,
    [req.user.district.id, req.user.id, categoryId],
  );

  let items = rows.map((row) => withDistance(toPickup(row), origin));
  if (origin && hasRadius) {
    items = items.filter((item) => item.distance_km !== null && item.distance_km <= radiusKm);
  }
  if (origin && sortMode !== 'date') {
    items.sort(compareNearest);
  }
  res.json(items);
});

router.get('/assigned', async (req, res) => {
  if (req.user.role !== 'collector') return res.status(403).json({ message: 'Only collectors have assignments.' });
  const origin = resolveOrigin(req);
  const sortMode = req.query.sort === 'recent' ? 'recent' : 'nearest';
  const { rows } = await query(`${PICKUP_SELECT} WHERE pr.collector_id = $1 ORDER BY pr.updated_at DESC`, [
    req.user.id,
  ]);
  const items = rows.map((row) => withDistance(toPickup(row), origin));
  if (origin && sortMode !== 'recent') {
    items.sort(compareNearest);
  }
  res.json(items);
});

// ---- Single request --------------------------------------------------------

router.get('/:id', async (req, res) => {
  const id = Number(req.params.id);
  const origin = req.user.role === 'collector' ? resolveOrigin(req) : null;
  const pickup = Number.isInteger(id) ? await visiblePickup(id, req.user, origin) : null;
  if (!pickup) return res.status(404).json({ message: 'Request not found.' });
  res.json(pickup);
});

router.post('/:id/cancel', (req, res) =>
  transition(req, res, async (client, row) => {
    if (req.user.role !== 'household' || row.household_id !== req.user.id) {
      throw new ApiError(403, 'Only the household that submitted this request can cancel it.');
    }
    if (!['requested', 'accepted', 'scheduled'].includes(row.status)) {
      throw new ApiError(422, 'This request can no longer be cancelled.');
    }
    await moveTo(client, row, req.user.id, 'cancelled');
  }),
);

// ---- Collector actions -----------------------------------------------------

router.post('/:id/accept', (req, res) =>
  transition(req, res, async (client, row) => {
    if (req.user.role !== 'collector') throw new ApiError(403, 'Only collectors can accept requests.');
    if (row.district_id !== req.user.district.id) {
      throw new ApiError(403, 'This request is outside your district.');
    }
    if (row.status !== 'requested' || row.collector_id !== null) {
      throw new ApiError(422, 'This request has already been accepted by another collector.');
    }
    const declined = await client.query(
      'SELECT 1 FROM pickup_request_rejections WHERE pickup_request_id = $1 AND collector_id = $2',
      [row.id, req.user.id],
    );
    if (declined.rowCount > 0) throw new ApiError(422, 'You declined this request earlier.');
    await moveTo(client, row, req.user.id, 'accepted', { collector_id: req.user.id });
  }),
);

router.post('/:id/decline', (req, res) =>
  transition(req, res, async (client, row) => {
    if (req.user.role !== 'collector') throw new ApiError(403, 'Only collectors can decline requests.');
    if (row.district_id !== req.user.district.id || row.status !== 'requested' || row.collector_id !== null) {
      throw new ApiError(422, 'This request is no longer open for you to decline.');
    }
    // The request stays open for other collectors; only this collector stops seeing it.
    await client.query(
      `INSERT INTO pickup_request_rejections (pickup_request_id, collector_id) VALUES ($1, $2)
       ON CONFLICT (pickup_request_id, collector_id) DO NOTHING`,
      [row.id, req.user.id],
    );
  }),
);

router.post('/:id/schedule', (req, res) =>
  transition(req, res, async (client, row, body) => {
    requireAssignedCollector(row, req.user, 'accepted');
    const when = parseDhakaDateTime(body.scheduled_at);
    if (!when) throw new ApiError(422, 'Choose a valid pickup date and time.', { scheduled_at: ['Choose a valid date and time.'] });
    if (when.getTime() <= Date.now()) {
      throw new ApiError(422, 'The pickup time must be in the future.', { scheduled_at: ['Pick a time in the future.'] });
    }
    await moveTo(client, row, req.user.id, 'scheduled', { scheduled_at: when.toISOString() });
  }),
);

router.post('/:id/start', (req, res) =>
  transition(req, res, async (client, row) => {
    requireAssignedCollector(row, req.user, 'scheduled');
    await moveTo(client, row, req.user.id, 'in_progress');
  }),
);

router.post('/:id/collection', (req, res) =>
  transition(req, res, async (client, row, body) => {
    requireAssignedCollector(row, req.user, 'in_progress');
    const actual = Number(body.actual_quantity_kg);
    if (!(actual >= 0.1 && actual <= 10000)) {
      throw new ApiError(422, 'Enter the collected weight in kg.', { actual_quantity_kg: ['Enter a weight between 0.1 and 10000 kg.'] });
    }
    await moveTo(client, row, req.user.id, 'collected', { actual_quantity_kg: actual });
  }),
);

router.post('/:id/verify', (req, res) =>
  res.status(403).json({
    message: 'Verification and completion are handled by the municipal officer when you submit a delivery batch.',
  }),
);

router.post('/:id/complete', (req, res) =>
  res.status(403).json({
    message: 'Verification and completion are handled by the municipal officer when you submit a delivery batch.',
  }),
);

module.exports = router;
