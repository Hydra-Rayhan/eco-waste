const { Router } = require('express');
const { query, pool } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { logActivity, notify } = require('../lib/events');
const { MEDIA_ROUTE } = require('../lib/media');
const { DEFAULT_COLLECTOR_RATE, DEFAULT_CREDIT_RATE } = require('../lib/credits');

const router = Router();
router.use(requireAuth(['municipal_officer']));

// Sales are only possible for stock collected in the officer's own district.
router.use((req, res, next) => {
  if (!req.user.district) return res.status(403).json({ message: 'Your account has no district yet.' });
  return next();
});

const isHttpUrl = (value) => {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
};

/**
 * Collected weight not yet listed, for one category in a district ($1 = district, $2 = category).
 * Completed pickups add stock. Listed weight is held back, except the part of a withdrawn
 * listing that was never sold, which goes back to stock.
 */
// categoryRef is a SQL expression for the category id (a placeholder or a column reference).
const availableSql = (categoryRef) => `
  COALESCE((SELECT SUM(COALESCE(pr.verified_quantity_kg, pr.actual_quantity_kg)) FROM pickup_requests pr
             WHERE pr.district_id = $1 AND pr.waste_category_id = ${categoryRef} AND pr.status IN ('verified', 'completed')), 0)
  - COALESCE((SELECT SUM(CASE WHEN ml.status = 'withdrawn' THEN ml.quantity_kg - ml.remaining_kg
                              ELSE ml.quantity_kg END)
                FROM marketplace_listings ml
               WHERE ml.district_id = $1 AND ml.waste_category_id = ${categoryRef}), 0)`;

router.get('/overview', async (req, res) => {
  const { rows } = await query(
    `SELECT
       (SELECT COUNT(*) FROM pickup_requests
         WHERE district_id = $1 AND status IN ('requested', 'accepted', 'scheduled', 'in_progress', 'collected'))::int AS open_requests,
       (SELECT COUNT(*) FROM pickup_requests WHERE district_id = $1 AND status = 'completed')::int AS completed_requests,
       (SELECT COALESCE(SUM(COALESCE(verified_quantity_kg, actual_quantity_kg)), 0) FROM pickup_requests
         WHERE district_id = $1 AND status IN ('collected', 'verified', 'completed')) AS collected_kg,
       (SELECT COUNT(*) FROM marketplace_listings WHERE district_id = $1 AND status = 'active')::int AS active_listings,
       (SELECT COALESCE(SUM(mt.total_price), 0) FROM marketplace_transactions mt
          JOIN marketplace_listings ml ON ml.id = mt.listing_id
         WHERE ml.district_id = $1 AND mt.status <> 'rejected') AS sales_total,
       (SELECT COALESCE(SUM(cp.amount), 0) FROM collector_payouts cp
         WHERE cp.district_id = $1 AND cp.status <> 'disputed') AS payouts_total`,
    [req.user.district.id],
  );
  const r = rows[0];
  const salesTotal = Number(r.sales_total);
  const payoutsTotal = Number(r.payouts_total);
  res.json({
    open_requests: r.open_requests,
    completed_requests: r.completed_requests,
    collected_kg: Number(r.collected_kg),
    active_listings: r.active_listings,
    sales_total: salesTotal,
    payouts_total: payoutsTotal,
    net_margin: Math.round((salesTotal - payoutsTotal) * 100) / 100,
  });
});

// Household ratings of collectors in this district, optionally for one star rating.
router.get('/feedback', async (req, res) => {
  const raw = String(req.query.rating ?? '').trim();
  const rating = raw === '' ? null : Number(raw);
  if (rating !== null && !(Number.isInteger(rating) && rating >= 1 && rating <= 5)) {
    return res.status(422).json({ message: 'Rating must be a whole number from 1 to 5.', errors: { rating: ['Rating must be a whole number from 1 to 5.'] } });
  }

  const { rows } = await query(
    `SELECT f.id, f.pickup_request_id, c.name AS collector_name, h.name AS household_name,
            f.rating, f.comment, f.created_at
       FROM feedback f
       JOIN users c ON c.id = f.collector_id
       JOIN users h ON h.id = f.household_id
      WHERE f.district_id = $1 AND ($2::int IS NULL OR f.rating = $2)
      ORDER BY f.created_at DESC, f.id DESC`,
    [req.user.district.id, rating],
  );
  const { rows: stats } = await query(
    `SELECT ROUND(AVG(rating)::numeric, 1) AS average_rating
       FROM feedback WHERE district_id = $1 AND ($2::int IS NULL OR rating = $2)`,
    [req.user.district.id, rating],
  );
  const average = stats[0].average_rating;
  return res.json({
    data: rows.map((r) => ({
      id: r.id,
      pickup_request_id: r.pickup_request_id,
      collector_name: r.collector_name,
      household_name: r.household_name,
      rating: r.rating,
      comment: r.comment,
      created_at: new Date(r.created_at).toISOString(),
    })),
    average_rating: average === null ? null : Number(average),
    total: rows.length,
  });
});

// Categories with the stock still available to list in this district.
router.get('/stock', async (req, res) => {
  const { rows } = await query(
    `SELECT wc.id, wc.name, (${availableSql('wc.id')}) AS available_kg
       FROM waste_categories wc
      WHERE wc.is_active = TRUE
      ORDER BY wc.name`,
    [req.user.district.id],
  );
  res.json({ data: rows.map((r) => ({ id: r.id, name: r.name, available_kg: Number(r.available_kg) })) });
});

function toListing(r) {
  return {
    id: r.id,
    title: r.title,
    description: r.description,
    image_url: r.image_url,
    status: r.status,
    waste_category: { id: r.category_id, name: r.category_name },
    quantity_kg: Number(r.quantity_kg),
    remaining_kg: Number(r.remaining_kg),
    sold_kg: Number(r.quantity_kg) - Number(r.remaining_kg),
    price_per_kg: Number(r.price_per_kg),
    created_at: new Date(r.created_at).toISOString(),
  };
}

router.get('/listings', async (req, res) => {
  const { rows } = await query(
    `SELECT ml.*, wc.name AS category_name
       FROM marketplace_listings ml
       JOIN waste_categories wc ON wc.id = ml.waste_category_id
      WHERE ml.seller_id = $1
      ORDER BY ml.created_at DESC`,
    [req.user.id],
  );
  res.json({ data: rows.map(toListing) });
});

// Validates that an imageUrl is either the officer's upload, a verified pickup photo in this district, or an http(s) URL.
async function validateListingImageUrl(imageUrl, user) {
  if (!imageUrl) return null;
  if (imageUrl.length > 500) return false;
  const ownUpload = imageUrl.startsWith(`${MEDIA_ROUTE}?p=${encodeURIComponent(`listings/${user.id}/`)}`);
  if (ownUpload || isHttpUrl(imageUrl)) return imageUrl;
  const pickupMatch = await query(
    `SELECT photo_url FROM pickup_requests
      WHERE district_id = $1 AND status IN ('verified', 'completed') AND photo_url = $2
      LIMIT 1`,
    [user.district.id, imageUrl],
  );
  if (pickupMatch.rowCount > 0) return imageUrl;
  return false;
}

router.get('/category-photos', async (req, res) => {
  const categoryId = Number(req.query.waste_category_id || 0);
  if (!Number.isInteger(categoryId) || categoryId <= 0) {
    return res.json({ data: [] });
  }
  const { rows } = await query(
    `SELECT DISTINCT ON (photo_url) id AS pickup_id, photo_url, created_at
       FROM pickup_requests
      WHERE district_id = $1 AND waste_category_id = $2
        AND status IN ('verified', 'completed')
        AND photo_url IS NOT NULL
      ORDER BY photo_url, id DESC
      LIMIT 12`,
    [req.user.district.id, categoryId],
  );
  return res.json({ data: rows });
});

router.post('/listings', async (req, res) => {
  const body = req.body || {};
  const errors = {};
  const title = String(body.title || '').trim();
  const description = String(body.description || '').trim() || null;
  const rawImageUrl = String(body.image_url || '').trim() || null;
  const categoryId = Number(body.waste_category_id || 0);
  const quantity = Number(body.quantity_kg);
  const price = Number(body.price_per_kg);

  if (!title || title.length > 120) errors.title = ['Enter a title (up to 120 characters).'];
  if (description && description.length > 500) errors.description = ['Description can be at most 500 characters.'];
  const validatedImage = await validateListingImageUrl(rawImageUrl, req.user);
  if (validatedImage === false) {
    errors.image_url = ['Upload a photo, select a pickup photo, or enter a web address starting with http:// or https://.'];
  }
  if (!(price >= 0.01 && price <= 100000)) errors.price_per_kg = ['Enter a price between 0.01 and 100000 per kg.'];
  if (!(quantity >= 0.1 && quantity <= 100000)) errors.quantity_kg = ['Enter a weight between 0.1 and 100000 kg.'];

  if (Object.keys(errors).length === 0) {
    const category = await query('SELECT id FROM waste_categories WHERE id = $1 AND is_active = TRUE', [categoryId]);
    if (category.rowCount === 0) {
      errors.waste_category_id = ['Select a waste type.'];
    } else {
      const { rows } = await query(`SELECT (${availableSql('$2')}) AS available_kg`, [req.user.district.id, categoryId]);
      const available = Number(rows[0].available_kg);
      if (quantity > available) {
        errors.quantity_kg = [`Only ${available.toFixed(2)} kg of this waste is collected and unlisted in your district.`];
      }
    }
  } else if (!errors.waste_category_id && !(categoryId > 0)) {
    errors.waste_category_id = ['Select a waste type.'];
  }

  if (Object.keys(errors).length > 0) {
    return res.status(422).json({ message: 'Please check the highlighted fields.', errors });
  }

  const { rows } = await query(
    `INSERT INTO marketplace_listings
       (seller_id, district_id, waste_category_id, title, description, image_url,
        quantity_kg, remaining_kg, price_per_kg)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8)
     RETURNING id`,
    [req.user.id, req.user.district.id, categoryId, title, description, validatedImage, quantity, price],
  );
  await logActivity(req.user.id, req.user.id, 'listing_created', `Listed ${quantity.toFixed(2)} kg as "${title}" at BDT ${price.toFixed(2)} per kg.`);
  const created = await query(
    `SELECT ml.*, wc.name AS category_name FROM marketplace_listings ml
       JOIN waste_categories wc ON wc.id = ml.waste_category_id WHERE ml.id = $1`,
    [rows[0].id],
  );
  return res.status(201).json(toListing(created.rows[0]));
});

router.patch('/listings/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(404).json({ message: 'Listing not found.' });
  const existing = await query(
    'SELECT id, seller_id, title, description, image_url FROM marketplace_listings WHERE id = $1 AND seller_id = $2',
    [id, req.user.id],
  );
  if (existing.rowCount === 0) return res.status(404).json({ message: 'Listing not found.' });

  const body = req.body || {};
  const errors = {};
  const title = body.title !== undefined ? String(body.title || '').trim() : existing.rows[0].title;
  const description = body.description !== undefined ? (String(body.description || '').trim() || null) : existing.rows[0].description;
  const hasImageField = Object.prototype.hasOwnProperty.call(body, 'image_url');
  const rawImageUrl = hasImageField ? (String(body.image_url || '').trim() || null) : existing.rows[0].image_url;

  if (!title || title.length > 120) errors.title = ['Enter a title (up to 120 characters).'];
  if (description && description.length > 500) errors.description = ['Description can be at most 500 characters.'];
  const validatedImage = hasImageField ? await validateListingImageUrl(rawImageUrl, req.user) : rawImageUrl;
  if (validatedImage === false) {
    errors.image_url = ['Upload a photo, select a pickup photo, or enter a web address starting with http:// or https://.'];
  }
  if (Object.keys(errors).length > 0) {
    return res.status(422).json({ message: 'Please check the highlighted fields.', errors });
  }

  await query(
    `UPDATE marketplace_listings SET title = $2, description = $3, image_url = $4, updated_at = now() WHERE id = $1`,
    [id, title, description, validatedImage],
  );
  await logActivity(req.user.id, req.user.id, 'listing_updated', `Updated listing #${id} ("${title}").`);
  const updated = await query(
    `SELECT ml.*, wc.name AS category_name FROM marketplace_listings ml
       JOIN waste_categories wc ON wc.id = ml.waste_category_id WHERE ml.id = $1`,
    [id],
  );
  return res.json(toListing(updated.rows[0]));
});

router.post('/listings/:id/withdraw', async (req, res) => {
  const id = Number(req.params.id);
  const { rows } = await query(
    `UPDATE marketplace_listings SET status = 'withdrawn', updated_at = now()
      WHERE id = $1 AND seller_id = $2 AND status = 'active'
      RETURNING id`,
    [id, req.user.id],
  );
  if (rows.length === 0) {
    return res.status(422).json({ message: 'This listing cannot be withdrawn. It may be sold out or not yours.' });
  }
  await logActivity(req.user.id, req.user.id, 'listing_withdrawn', `Withdrew listing #${id}.`);
  return res.json({ message: 'Listing withdrawn. Unsold weight is back in stock.' });
});

// Manual payment verification queue for listings owned by this municipal officer.
router.get('/purchases', async (req, res) => {
  const { rows } = await query(
    `SELECT mt.id, mt.listing_id, mt.buyer_id, mt.quantity_kg, mt.price_per_kg, mt.total_price,
            mt.payment_method, mt.transaction_id, mt.status, mt.verified_at, mt.created_at,
            ml.title AS listing_title, b.name AS buyer_name
       FROM marketplace_transactions mt
       JOIN marketplace_listings ml ON ml.id = mt.listing_id
       JOIN users b ON b.id = mt.buyer_id
      WHERE ml.seller_id = $1
      ORDER BY (mt.status = 'pending') DESC, mt.created_at DESC`,
    [req.user.id],
  );
  res.json({
    data: rows.map((r) => ({
      id: r.id,
      listing: { id: r.listing_id, title: r.listing_title },
      buyer: { id: r.buyer_id, name: r.buyer_name },
      quantity_kg: Number(r.quantity_kg),
      price_per_kg: Number(r.price_per_kg),
      total_price: Number(r.total_price),
      payment_method: r.payment_method,
      transaction_id: r.transaction_id,
      status: r.status,
      verified_at: r.verified_at ? new Date(r.verified_at).toISOString() : null,
      created_at: new Date(r.created_at).toISOString(),
    })),
  });
});

router.post('/purchases/:id/verify', async (req, res) => {
  const id = Number(req.params.id);
  const action = String(req.body?.action || '').trim().toLowerCase();
  if (!Number.isInteger(id)) return res.status(404).json({ message: 'Transaction not found.' });
  if (action !== 'confirm' && action !== 'reject') {
    return res.status(422).json({ message: 'Invalid action.', errors: { action: ['Action must be confirm or reject.'] } });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT mt.id, mt.listing_id, mt.buyer_id, mt.quantity_kg, mt.total_price,
              mt.credits_applied, mt.payment_method, mt.transaction_id, mt.status,
              ml.seller_id, ml.title AS listing_title, ml.status AS listing_status
         FROM marketplace_transactions mt
         JOIN marketplace_listings ml ON ml.id = mt.listing_id
        WHERE mt.id = $1
        FOR UPDATE`,
      [id],
    );
    const tx = rows[0];
    if (!tx || tx.seller_id !== req.user.id) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Transaction not found.' });
    }
    if (tx.status !== 'pending') {
      await client.query('ROLLBACK');
      return res.status(422).json({ message: 'This payment has already been verified.' });
    }

    const nextStatus = action === 'confirm' ? 'confirmed' : 'rejected';
    await client.query(
      `UPDATE marketplace_transactions
          SET status = $2, verified_by = $3, verified_at = now()
        WHERE id = $1`,
      [id, nextStatus, req.user.id],
    );

    const qty = Number(tx.quantity_kg);
    const total = Number(tx.total_price);
    const summary = `${qty.toFixed(2)} kg of "${tx.listing_title}" (BDT ${total.toFixed(2)}, ${tx.payment_method.toUpperCase()} ${tx.transaction_id || ''})`;
    const run = client.query.bind(client);

    if (action === 'confirm') {
      await notify(tx.buyer_id, `Your payment for ${summary} was confirmed.`, '/recycler/', run);
      await logActivity(req.user.id, req.user.id, 'payment_confirmed', `Confirmed payment for ${summary}.`, run);
      await logActivity(tx.buyer_id, req.user.id, 'payment_confirmed', `Payment confirmed for ${summary}.`, run);
    } else {
      await client.query(
        `UPDATE marketplace_listings
            SET remaining_kg = remaining_kg + $2,
                status = CASE WHEN status = 'sold_out' THEN 'active' ELSE status END,
                updated_at = now()
          WHERE id = $1`,
        [tx.listing_id, qty],
      );
      const creditsApplied = Number(tx.credits_applied || 0);
      if (creditsApplied > 0) {
        await client.query(
          `INSERT INTO credit_ledger (user_id, amount, kind, reference_type, reference_id, note)
           VALUES ($1, $2, 'recycler_reimbursed', 'marketplace_transaction', $3, $4)`,
          [tx.buyer_id, creditsApplied, id, `Refunded BDT ${creditsApplied.toFixed(2)} offset from rejected purchase #${id}.`],
        );
      }
      await notify(tx.buyer_id, `Your payment for ${summary} was rejected and stock was restored.`, '/recycler/', run);
      await logActivity(req.user.id, req.user.id, 'payment_rejected', `Rejected payment for ${summary}.`, run);
      await logActivity(tx.buyer_id, req.user.id, 'payment_rejected', `Payment rejected for ${summary}.`, run);
    }

    await client.query('COMMIT');
    return res.json({ id, status: nextStatus });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
});

// ---- Collector rates & delivery intake verification / payouts ------------

router.get('/rates', async (req, res) => {
  const { rows } = await query(
    `SELECT wc.id AS waste_category_id, wc.name AS category_name,
            COALESCE(cr.rate_per_kg, $2) AS rate_per_kg,
            COALESCE(cr.credit_per_kg, $3) AS credit_per_kg,
            cr.updated_at
       FROM waste_categories wc
       LEFT JOIN collector_rates cr
         ON cr.waste_category_id = wc.id AND cr.district_id = $1
      WHERE wc.is_active = TRUE
      ORDER BY wc.name`,
    [req.user.district.id, DEFAULT_COLLECTOR_RATE, DEFAULT_CREDIT_RATE],
  );
  res.json({
    data: rows.map((r) => ({
      waste_category_id: r.waste_category_id,
      category_name: r.category_name,
      rate_per_kg: Number(r.rate_per_kg),
      credit_per_kg: Number(r.credit_per_kg),
      updated_at: r.updated_at ? new Date(r.updated_at).toISOString() : null,
    })),
  });
});

router.put('/rates', async (req, res) => {
  const body = req.body || {};
  const categoryId = Number(body.waste_category_id || 0);
  const ratePerKg = Number(body.rate_per_kg);
  const creditPerKg = body.credit_per_kg !== undefined ? Number(body.credit_per_kg) : DEFAULT_CREDIT_RATE;
  const errors = {};

  const cat = await query('SELECT id FROM waste_categories WHERE id = $1 AND is_active = TRUE', [categoryId]);
  if (cat.rowCount === 0) errors.waste_category_id = ['Select a valid waste category.'];
  if (!(ratePerKg >= 0 && ratePerKg <= 10000)) errors.rate_per_kg = ['Enter a collector rate between 0 and 10000 BDT/kg.'];
  if (!(creditPerKg >= 0 && creditPerKg <= 10000)) errors.credit_per_kg = ['Enter a credit rate between 0 and 10000 per kg.'];
  if (Object.keys(errors).length > 0) {
    return res.status(422).json({ message: 'Please check the highlighted fields.', errors });
  }

  const { rows } = await query(
    `INSERT INTO collector_rates (district_id, waste_category_id, rate_per_kg, credit_per_kg, updated_by, updated_at)
     VALUES ($1, $2, $3, $4, $5, now())
     ON CONFLICT (district_id, waste_category_id)
     DO UPDATE SET rate_per_kg = EXCLUDED.rate_per_kg,
                   credit_per_kg = EXCLUDED.credit_per_kg,
                   updated_by = EXCLUDED.updated_by,
                   updated_at = now()
     RETURNING waste_category_id, rate_per_kg, credit_per_kg, updated_at`,
    [req.user.district.id, categoryId, ratePerKg, creditPerKg, req.user.id],
  );
  await logActivity(
    req.user.id,
    req.user.id,
    'rate_updated',
    `Updated rates for category #${categoryId}: collector BDT ${ratePerKg.toFixed(2)}/kg, household ${creditPerKg.toFixed(2)} credits/kg.`,
  );
  const r = rows[0];
  return res.json({
    waste_category_id: r.waste_category_id,
    rate_per_kg: Number(r.rate_per_kg),
    credit_per_kg: Number(r.credit_per_kg),
    updated_at: new Date(r.updated_at).toISOString(),
  });
});

router.get('/deliveries', async (req, res) => {
  const { rows: batches } = await query(
    `SELECT db.id, db.collector_id, db.waste_category_id, db.claimed_kg, db.intake_kg,
            db.is_flagged, db.flag_note, db.status, db.verified_at, db.created_at,
            c.name AS collector_name, c.phone AS collector_phone,
            wc.name AS category_name,
            COALESCE(cr.rate_per_kg, $2) AS current_rate_per_kg,
            cp.id AS payout_id, cp.amount AS payout_amount, cp.rate_per_kg AS payout_rate,
            cp.payment_method, cp.transaction_id, cp.status AS payout_status, cp.dispute_note
       FROM delivery_batches db
       JOIN users c ON c.id = db.collector_id
       JOIN waste_categories wc ON wc.id = db.waste_category_id
       LEFT JOIN collector_rates cr ON cr.district_id = db.district_id AND cr.waste_category_id = db.waste_category_id
       LEFT JOIN collector_payouts cp ON cp.delivery_batch_id = db.id
      WHERE db.district_id = $1
      ORDER BY (db.status = 'submitted') DESC, (db.status = 'verified') DESC, db.created_at DESC, db.id DESC`,
    [req.user.district.id, DEFAULT_COLLECTOR_RATE],
  );

  const batchIds = batches.map((b) => b.id);
  const pickupsByBatch = new Map();
  if (batchIds.length > 0) {
    const { rows: pickupRows } = await query(
      `SELECT pr.id, pr.delivery_batch_id, pr.actual_quantity_kg, pr.verified_quantity_kg,
              pr.photo_url, pr.pickup_address, pr.status, h.name AS household_name
         FROM pickup_requests pr
         JOIN users h ON h.id = pr.household_id
        WHERE pr.delivery_batch_id = ANY($1::int[])
        ORDER BY pr.id`,
      [batchIds],
    );
    for (const p of pickupRows) {
      if (!pickupsByBatch.has(p.delivery_batch_id)) pickupsByBatch.set(p.delivery_batch_id, []);
      pickupsByBatch.get(p.delivery_batch_id).push({
        id: p.id,
        household_name: p.household_name,
        pickup_address: p.pickup_address,
        actual_quantity_kg: Number(p.actual_quantity_kg),
        verified_quantity_kg: p.verified_quantity_kg === null ? null : Number(p.verified_quantity_kg),
        photo_url: p.photo_url || null,
        status: p.status,
      });
    }
  }

  res.json({
    data: batches.map((b) => ({
      id: b.id,
      collector: { id: b.collector_id, name: b.collector_name, phone: b.collector_phone },
      waste_category: { id: b.waste_category_id, name: b.category_name },
      claimed_kg: Number(b.claimed_kg),
      intake_kg: b.intake_kg === null ? null : Number(b.intake_kg),
      is_flagged: Boolean(b.is_flagged),
      flag_note: b.flag_note || null,
      status: b.status,
      current_rate_per_kg: Number(b.current_rate_per_kg),
      verified_at: b.verified_at ? new Date(b.verified_at).toISOString() : null,
      created_at: new Date(b.created_at).toISOString(),
      pickups: pickupsByBatch.get(b.id) || [],
      payout: b.payout_id
        ? {
            id: b.payout_id,
            amount: Number(b.payout_amount),
            rate_per_kg: Number(b.payout_rate),
            payment_method: b.payment_method,
            transaction_id: b.transaction_id,
            status: b.payout_status,
            dispute_note: b.dispute_note || null,
          }
        : null,
    })),
  });
});

// Officer records final municipal scale weight for a submitted delivery batch, unlocks stock, and issues household eco-credits.
router.post('/deliveries/:id/verify', async (req, res) => {
  const id = Number(req.params.id);
  const intakeKg = Number(req.body?.intake_kg);
  const flagNote = String(req.body?.flag_note || '').trim() || null;
  if (!Number.isInteger(id)) return res.status(404).json({ message: 'Delivery batch not found.' });
  if (!(intakeKg >= 0.1 && intakeKg <= 100000)) {
    return res.status(422).json({
      message: 'Enter a valid intake weight in kg.',
      errors: { intake_kg: ['Enter a weight between 0.1 and 100000 kg.'] },
    });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: batchRows } = await client.query(
      `SELECT id, collector_id, district_id, waste_category_id, claimed_kg, status
         FROM delivery_batches
        WHERE id = $1
        FOR UPDATE`,
      [id],
    );
    const batch = batchRows[0];
    if (!batch || batch.district_id !== req.user.district.id) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Delivery batch not found.' });
    }
    if (batch.status !== 'submitted') {
      await client.query('ROLLBACK');
      return res.status(422).json({ message: 'This delivery batch has already been verified.' });
    }

    const claimedKg = Number(batch.claimed_kg);
    const roundedIntake = Math.round(intakeKg * 100) / 100;
    const isFlagged = roundedIntake < claimedKg * 0.9;

    await client.query(
      `UPDATE delivery_batches
          SET intake_kg = $2, is_flagged = $3, flag_note = $4,
              status = 'verified', verified_by = $5, verified_at = now()
        WHERE id = $1`,
      [id, roundedIntake, isFlagged, flagNote, req.user.id],
    );

    const { rows: rateRows } = await client.query(
      `SELECT credit_per_kg FROM collector_rates WHERE district_id = $1 AND waste_category_id = $2`,
      [req.user.district.id, batch.waste_category_id],
    );
    const creditRate = rateRows.length > 0 ? Number(rateRows[0].credit_per_kg) : DEFAULT_CREDIT_RATE;

    const { rows: pickups } = await client.query(
      `SELECT id, household_id, actual_quantity_kg, status
         FROM pickup_requests
        WHERE delivery_batch_id = $1
        ORDER BY id
        FOR UPDATE`,
      [id],
    );

    const run = client.query.bind(client);
    const ratio = claimedKg > 0 ? roundedIntake / claimedKg : 1;
    let allocatedSum = 0;

    for (let i = 0; i < pickups.length; i += 1) {
      const p = pickups[i];
      let verifiedKg;
      if (i === pickups.length - 1) {
        verifiedKg = Math.max(0.01, Math.round((roundedIntake - allocatedSum) * 100) / 100);
      } else {
        verifiedKg = Math.max(0.01, Math.round(Number(p.actual_quantity_kg) * ratio * 100) / 100);
        allocatedSum += verifiedKg;
      }

      await client.query(
        `UPDATE pickup_requests
            SET verified_quantity_kg = $2, verified_by = $3, verified_at = now(),
                status = 'verified', updated_at = now()
          WHERE id = $1`,
        [p.id, verifiedKg, req.user.id],
      );
      await client.query(
        `INSERT INTO pickup_request_status_logs (pickup_request_id, actor_id, from_status, to_status, note)
         VALUES ($1, $2, $3, 'verified', $4)`,
        [p.id, req.user.id, p.status, `Municipal intake verified (${verifiedKg.toFixed(2)} kg)`],
      );

      const creditsEarned = Math.round(verifiedKg * creditRate * 100) / 100;
      if (creditsEarned > 0) {
        await client.query(
          `INSERT INTO credit_ledger (user_id, amount, kind, reference_type, reference_id, note, expires_at)
           VALUES ($1, $2, 'pickup_earned', 'pickup_request', $3, $4, now() + interval '12 months')`,
          [p.household_id, creditsEarned, p.id, `Earned from verified pickup #${p.id} (${verifiedKg.toFixed(2)} kg)`],
        );
      }

      await notify(
        p.household_id,
        `Pickup #${p.id} was verified at ${verifiedKg.toFixed(2)} kg. You earned ${creditsEarned.toFixed(2)} eco-credits!`,
        `/household/detail.html?id=${p.id}`,
        run,
      );
      await logActivity(p.household_id, req.user.id, 'pickup_verified', `Verified pickup #${p.id} at ${verifiedKg.toFixed(2)} kg.`, run);
    }

    await notify(
      batch.collector_id,
      `Delivery batch #${id} was verified at ${roundedIntake.toFixed(2)} kg${isFlagged ? ' (flagged: >10% shortfall)' : ''}.`,
      '/collector/earnings.html',
      run,
    );
    await logActivity(
      req.user.id,
      req.user.id,
      'delivery_verified',
      `Verified delivery batch #${id}: intake ${roundedIntake.toFixed(2)} kg vs claimed ${claimedKg.toFixed(2)} kg.`,
      run,
    );

    await client.query('COMMIT');
    return res.json({
      id,
      status: 'verified',
      claimed_kg: claimedKg,
      intake_kg: roundedIntake,
      is_flagged: isFlagged,
    });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
});

// Officer records simulated bKash/Nagad payout to collector for a verified batch and completes its pickups.
router.post('/deliveries/:id/payout', async (req, res) => {
  const id = Number(req.params.id);
  const paymentMethod = String(req.body?.payment_method || '').trim().toLowerCase();
  const transactionId = String(req.body?.transaction_id || '').trim();
  if (!Number.isInteger(id)) return res.status(404).json({ message: 'Delivery batch not found.' });

  const errors = {};
  if (paymentMethod !== 'bkash' && paymentMethod !== 'nagad') {
    errors.payment_method = ['Select bKash or Nagad.'];
  }
  if (transactionId.length < 4) {
    errors.transaction_id = ['Enter a valid Transaction ID (at least 4 characters).'];
  }
  if (Object.keys(errors).length > 0) {
    return res.status(422).json({ message: 'Please check the highlighted fields.', errors });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: batchRows } = await client.query(
      `SELECT id, collector_id, district_id, waste_category_id, intake_kg, status
         FROM delivery_batches
        WHERE id = $1
        FOR UPDATE`,
      [id],
    );
    const batch = batchRows[0];
    if (!batch || batch.district_id !== req.user.district.id) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Delivery batch not found.' });
    }
    if (batch.status !== 'verified') {
      await client.query('ROLLBACK');
      return res.status(422).json({ message: 'Verify the intake weight before recording a payout.' });
    }

    const { rows: rateRows } = await client.query(
      `SELECT rate_per_kg FROM collector_rates WHERE district_id = $1 AND waste_category_id = $2`,
      [req.user.district.id, batch.waste_category_id],
    );
    const ratePerKg = rateRows.length > 0 ? Number(rateRows[0].rate_per_kg) : DEFAULT_COLLECTOR_RATE;
    const qty = Number(batch.intake_kg);
    const amount = Math.round(qty * ratePerKg * 100) / 100;

    const { rows: payoutRows } = await client.query(
      `INSERT INTO collector_payouts
         (delivery_batch_id, collector_id, officer_id, district_id, quantity_kg, rate_per_kg, amount, payment_method, transaction_id, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending')
       RETURNING id`,
      [id, batch.collector_id, req.user.id, batch.district_id, qty, ratePerKg, amount, paymentMethod, transactionId],
    );

    await client.query(`UPDATE delivery_batches SET status = 'paid' WHERE id = $1`, [id]);

    const { rows: pickups } = await client.query(
      `SELECT id, household_id, status FROM pickup_requests WHERE delivery_batch_id = $1 FOR UPDATE`,
      [id],
    );
    const run = client.query.bind(client);
    for (const p of pickups) {
      await client.query(`UPDATE pickup_requests SET status = 'completed', updated_at = now() WHERE id = $1`, [p.id]);
      await client.query(
        `INSERT INTO pickup_request_status_logs (pickup_request_id, actor_id, from_status, to_status)
         VALUES ($1, $2, $3, 'completed')`,
        [p.id, req.user.id, p.status],
      );
      await notify(p.household_id, `Your pickup request #${p.id} is now completed.`, `/household/detail.html?id=${p.id}`, run);
      await logActivity(p.household_id, req.user.id, 'pickup_completed', `Pickup request #${p.id} completed.`, run);
    }

    const methodLabel = paymentMethod === 'nagad' ? 'Nagad' : 'bKash';
    await notify(
      batch.collector_id,
      `Municipal officer sent BDT ${amount.toFixed(2)} via ${methodLabel} (${transactionId}) for batch #${id}. Please confirm receipt.`,
      '/collector/earnings.html',
      run,
    );
    await logActivity(
      req.user.id,
      req.user.id,
      'collector_payout_sent',
      `Paid BDT ${amount.toFixed(2)} (${methodLabel} ${transactionId}) to collector for batch #${id}.`,
      run,
    );

    await client.query('COMMIT');
    return res.status(201).json({
      id: payoutRows[0].id,
      delivery_batch_id: id,
      quantity_kg: qty,
      rate_per_kg: ratePerKg,
      amount,
      payment_method: paymentMethod,
      transaction_id: transactionId,
      status: 'pending',
    });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
});

module.exports = router;
