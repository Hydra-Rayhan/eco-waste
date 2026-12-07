const { Router } = require('express');
const { query, pool } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { logActivity, notify } = require('../lib/events');
const { MEDIA_ROUTE } = require('../lib/media');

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
  COALESCE((SELECT SUM(pr.actual_quantity_kg) FROM pickup_requests pr
             WHERE pr.district_id = $1 AND pr.waste_category_id = ${categoryRef} AND pr.status = 'completed'), 0)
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
       (SELECT COALESCE(SUM(actual_quantity_kg), 0) FROM pickup_requests
         WHERE district_id = $1 AND status IN ('collected', 'verified', 'completed')) AS collected_kg,
       (SELECT COUNT(*) FROM marketplace_listings WHERE district_id = $1 AND status = 'active')::int AS active_listings,
       (SELECT COALESCE(SUM(mt.total_price), 0) FROM marketplace_transactions mt
          JOIN marketplace_listings ml ON ml.id = mt.listing_id
         WHERE ml.district_id = $1) AS sales_total`,
    [req.user.district.id],
  );
  const r = rows[0];
  res.json({
    open_requests: r.open_requests,
    completed_requests: r.completed_requests,
    collected_kg: Number(r.collected_kg),
    active_listings: r.active_listings,
    sales_total: Number(r.sales_total),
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

router.post('/listings', async (req, res) => {
  const body = req.body || {};
  const errors = {};
  const title = String(body.title || '').trim();
  const description = String(body.description || '').trim() || null;
  const imageUrl = String(body.image_url || '').trim() || null;
  const categoryId = Number(body.waste_category_id || 0);
  const quantity = Number(body.quantity_kg);
  const price = Number(body.price_per_kg);

  if (!title || title.length > 120) errors.title = ['Enter a title (up to 120 characters).'];
  if (description && description.length > 500) errors.description = ['Description can be at most 500 characters.'];
  // A photo is either an uploaded file owned by this officer or an external http(s) link.
  const ownUpload = imageUrl && imageUrl.startsWith(`${MEDIA_ROUTE}?p=${encodeURIComponent(`listings/${req.user.id}/`)}`);
  if (imageUrl && (imageUrl.length > 500 || !(ownUpload || isHttpUrl(imageUrl)))) {
    errors.image_url = ['Upload a photo, or enter a web address starting with http:// or https://.'];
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

  let finalImageUrl = imageUrl;
  if (!finalImageUrl) {
    try {
      const pickupPhoto = await query(
        `SELECT photo_url FROM pickup_requests
         WHERE district_id = $1 AND waste_category_id = $2
           AND status IN ('collected', 'verified', 'completed')
           AND photo_url IS NOT NULL
         ORDER BY id DESC LIMIT 1`,
        [req.user.district.id, categoryId],
      );
      if (pickupPhoto.rowCount > 0) {
        finalImageUrl = pickupPhoto.rows[0].photo_url;
      }
    } catch (_) {
      // pickup_requests may not have a photo_url column in this schema
    }
  }

  const { rows } = await query(
    `INSERT INTO marketplace_listings
       (seller_id, district_id, waste_category_id, title, description, image_url,
        quantity_kg, remaining_kg, price_per_kg)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8)
     RETURNING id`,
    [req.user.id, req.user.district.id, categoryId, title, description, finalImageUrl, quantity, price],
  );
  await logActivity(req.user.id, req.user.id, 'listing_created', `Listed ${quantity.toFixed(2)} kg as "${title}" at BDT ${price.toFixed(2)} per kg.`);
  const created = await query(
    `SELECT ml.*, wc.name AS category_name FROM marketplace_listings ml
       JOIN waste_categories wc ON wc.id = ml.waste_category_id WHERE ml.id = $1`,
    [rows[0].id],
  );
  return res.status(201).json(toListing(created.rows[0]));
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
              mt.payment_method, mt.transaction_id, mt.status,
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

module.exports = router;
