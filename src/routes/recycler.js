const { Router } = require('express');
const { pool, query } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { notify, logActivity } = require('../lib/events');
const { districtCoords, parseCoords, haversineKm } = require('../lib/geo');

const router = Router();
router.use(requireAuth(['recycler']));

const LISTING_SELECT = `
  SELECT ml.id, ml.title, ml.description, ml.image_url, ml.status, ml.quantity_kg, ml.remaining_kg,
         ml.price_per_kg, ml.created_at,
         wc.id AS category_id, wc.name AS category_name,
         d.id AS district_id, d.name AS district_name,
         s.name AS seller_name, s.location_address AS seller_location_address,
         s.latitude AS seller_latitude, s.longitude AS seller_longitude
    FROM marketplace_listings ml
    JOIN waste_categories wc ON wc.id = ml.waste_category_id
    JOIN districts d ON d.id = ml.district_id
    JOIN users s ON s.id = ml.seller_id`;

function toListing(r, origin = null) {
  const fallbackCoords = districtCoords(r.district_name);
  const lat = r.seller_latitude !== null && r.seller_latitude !== undefined
    ? Number(r.seller_latitude)
    : (fallbackCoords ? fallbackCoords.latitude : null);
  const lng = r.seller_longitude !== null && r.seller_longitude !== undefined
    ? Number(r.seller_longitude)
    : (fallbackCoords ? fallbackCoords.longitude : null);
  const distance_km = origin && lat !== null && lng !== null
    ? haversineKm(origin.latitude, origin.longitude, lat, lng)
    : null;

  return {
    id: r.id,
    title: r.title,
    description: r.description,
    image_url: r.image_url,
    status: r.status,
    waste_category: { id: r.category_id, name: r.category_name },
    district: { id: r.district_id, name: r.district_name },
    seller: { name: r.seller_name, location_address: r.seller_location_address || null },
    latitude: lat,
    longitude: lng,
    distance_km,
    remaining_kg: Number(r.remaining_kg),
    price_per_kg: Number(r.price_per_kg),
    created_at: new Date(r.created_at).toISOString(),
  };
}

function toPurchase(r) {
  return {
    id: r.id,
    listing: { id: r.listing_id, title: r.listing_title },
    waste_category: { name: r.category_name },
    district: { name: r.district_name },
    seller: { name: r.seller_name },
    quantity_kg: Number(r.quantity_kg),
    price_per_kg: Number(r.price_per_kg),
    total_price: Number(r.total_price),
    payment_method: r.payment_method,
    transaction_id: r.transaction_id,
    status: r.status,
    verified_at: r.verified_at ? new Date(r.verified_at).toISOString() : null,
    created_at: new Date(r.created_at).toISOString(),
  };
}

// Open listings with weight left to buy.
router.get('/listings', async (req, res) => {
  const categoryId = Number(req.query.category_id) || null;
  const districtId = Number(req.query.district_id) || null;
  const qCoords = parseCoords(req.query.lat, req.query.lng);
  const origin = qCoords.provided && qCoords.valid
    ? { latitude: qCoords.latitude, longitude: qCoords.longitude }
    : (req.user.latitude !== null && req.user.longitude !== null
      ? { latitude: req.user.latitude, longitude: req.user.longitude }
      : null);
  const sortMode = req.query.sort === 'recent' ? 'recent' : 'nearest';

  const { rows } = await query(
    `${LISTING_SELECT}
      WHERE ml.status = 'active' AND ml.remaining_kg > 0
        AND ($1::int IS NULL OR ml.waste_category_id = $1)
        AND ($2::int IS NULL OR ml.district_id = $2)
      ORDER BY ml.created_at DESC`,
    [categoryId, districtId],
  );
  const listings = rows.map((row) => toListing(row, origin));
  if (origin && sortMode !== 'recent') {
    listings.sort((a, b) => {
      if (a.distance_km !== null && b.distance_km !== null) return a.distance_km - b.distance_km;
      if (a.distance_km !== null) return -1;
      if (b.distance_km !== null) return 1;
      return 0;
    });
  }
  res.json({ data: listings });
});

router.post('/listings/:id/purchase', async (req, res) => {
  const id = Number(req.params.id);
  const quantity = Number(req.body?.quantity_kg);
  const paymentMethod = String(req.body?.payment_method || '').trim().toLowerCase();
  const transactionId = String(req.body?.transaction_id || '').trim();
  if (!Number.isInteger(id)) return res.status(404).json({ message: 'Listing not found.' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Lock the listing so two recyclers cannot buy the same weight at the same time.
    const { rows } = await client.query(
      'SELECT id, seller_id, title, status, remaining_kg, price_per_kg FROM marketplace_listings WHERE id = $1 FOR UPDATE',
      [id],
    );
    const listing = rows[0];
    if (!listing) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Listing not found.' });
    }

    const remaining = Number(listing.remaining_kg);
    const errors = {};
    if (!(quantity >= 0.1)) errors.quantity_kg = ['Enter at least 0.1 kg.'];
    else if (quantity > remaining) errors.quantity_kg = [`Only ${remaining.toFixed(2)} kg is left in this listing.`];
    if (paymentMethod !== 'bkash' && paymentMethod !== 'nagad') {
      errors.payment_method = ['Select bKash or Nagad.'];
    }
    if (transactionId.length < 4) {
      errors.transaction_id = ['Enter a valid Transaction ID (at least 4 characters).'];
    }
    if (listing.status !== 'active' || remaining <= 0) {
      await client.query('ROLLBACK');
      return res.status(422).json({ message: 'This listing is no longer available.', errors: {} });
    }
    if (Object.keys(errors).length > 0) {
      await client.query('ROLLBACK');
      return res.status(422).json({ message: 'Please check the highlighted fields.', errors });
    }

    const price = Number(listing.price_per_kg);
    const total = Math.round(quantity * price * 100) / 100;
    const left = Math.round((remaining - quantity) * 100) / 100;
    await client.query(
      `UPDATE marketplace_listings
          SET remaining_kg = $2, status = CASE WHEN $2::numeric = 0 THEN 'sold_out' ELSE status END, updated_at = now()
        WHERE id = $1`,
      [id, left],
    );
    const inserted = await client.query(
      `INSERT INTO marketplace_transactions (listing_id, buyer_id, quantity_kg, price_per_kg, total_price, payment_method, transaction_id, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending') RETURNING id`,
      [id, req.user.id, quantity, price, total, paymentMethod, transactionId],
    );

    const run = client.query.bind(client);
    const summary = `${quantity.toFixed(2)} kg of "${listing.title}" for BDT ${total.toFixed(2)}`;
    const methodLabel = paymentMethod === 'nagad' ? 'Nagad' : 'bKash';
    await notify(
      listing.seller_id,
      `${req.user.name} submitted a ${methodLabel} payment (${transactionId}) for ${summary}. Please verify.`,
      '/municipal/',
      run,
    );
    await logActivity(listing.seller_id, req.user.id, 'sale_pending', `Pending ${methodLabel} payment (${transactionId}) for ${summary}.`, run);
    await logActivity(req.user.id, req.user.id, 'purchase', `Submitted ${methodLabel} payment (${transactionId}) for ${summary}.`, run);

    await client.query('COMMIT');
    return res.status(201).json({
      id: inserted.rows[0].id,
      quantity_kg: quantity,
      total_price: total,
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

router.get('/purchases', async (req, res) => {
  const { rows } = await query(
    `SELECT mt.id, mt.quantity_kg, mt.price_per_kg, mt.total_price,
            mt.payment_method, mt.transaction_id, mt.status, mt.verified_at, mt.created_at,
            ml.id AS listing_id, ml.title AS listing_title,
            wc.name AS category_name, d.name AS district_name, s.name AS seller_name
       FROM marketplace_transactions mt
       JOIN marketplace_listings ml ON ml.id = mt.listing_id
       JOIN waste_categories wc ON wc.id = ml.waste_category_id
       JOIN districts d ON d.id = ml.district_id
       JOIN users s ON s.id = ml.seller_id
      WHERE mt.buyer_id = $1
      ORDER BY mt.created_at DESC`,
    [req.user.id],
  );
  res.json({ data: rows.map(toPurchase) });
});

module.exports = router;
