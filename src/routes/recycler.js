const { Router } = require('express');
const { pool, query } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { notify, logActivity } = require('../lib/events');
const { districtCoords, parseCoords, haversineKm } = require('../lib/geo');
const { MEDIA_ROUTE } = require('../lib/media');
const { getCreditBalance } = require('../lib/credits');

const isHttpUrl = (value) => {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
};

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
    credits_applied: Number(r.credits_applied || 0),
    cash_amount: r.cash_amount === null || r.cash_amount === undefined ? Number(r.total_price) : Number(r.cash_amount),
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
  const useCredits = Boolean(req.body?.use_credits);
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
    if (listing.status !== 'active' || remaining <= 0) {
      await client.query('ROLLBACK');
      return res.status(422).json({ message: 'This listing is no longer available.', errors: {} });
    }

    const price = Number(listing.price_per_kg);
    const total = Number.isFinite(quantity) && quantity >= 0.1 ? Math.round(quantity * price * 100) / 100 : 0;
    let creditsApplied = 0;
    if (useCredits && total > 0) {
      await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [req.user.id]);
      const balance = await getCreditBalance(req.user.id, client.query.bind(client));
      creditsApplied = Math.min(balance, total);
      creditsApplied = Math.round(creditsApplied * 100) / 100;
    }
    const cashAmount = Math.max(0, Math.round((total - creditsApplied) * 100) / 100);
    if (cashAmount > 0 && transactionId.length < 4) {
      errors.transaction_id = ['Enter a valid Transaction ID (at least 4 characters).'];
    }

    if (Object.keys(errors).length > 0) {
      await client.query('ROLLBACK');
      return res.status(422).json({ message: 'Please check the highlighted fields.', errors });
    }

    const finalTxId = cashAmount === 0 && !transactionId ? 'CREDIT-OFFSET' : transactionId;
    const left = Math.round((remaining - quantity) * 100) / 100;
    await client.query(
      `UPDATE marketplace_listings
          SET remaining_kg = $2, status = CASE WHEN $2::numeric = 0 THEN 'sold_out' ELSE status END, updated_at = now()
        WHERE id = $1`,
      [id, left],
    );
    const inserted = await client.query(
      `INSERT INTO marketplace_transactions
         (listing_id, buyer_id, quantity_kg, price_per_kg, total_price, credits_applied, cash_amount, payment_method, transaction_id, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending') RETURNING id`,
      [id, req.user.id, quantity, price, total, creditsApplied, cashAmount, paymentMethod, finalTxId],
    );

    if (creditsApplied > 0) {
      await client.query(
        `INSERT INTO credit_ledger (user_id, amount, kind, reference_type, reference_id, note)
         VALUES ($1, $2, 'material_offset', 'marketplace_transaction', $3, $4)`,
        [req.user.id, -creditsApplied, inserted.rows[0].id, `Applied ${creditsApplied.toFixed(2)} reimbursed credits to material purchase #${inserted.rows[0].id}.`],
      );
    }

    const run = client.query.bind(client);
    const summary = `${quantity.toFixed(2)} kg of "${listing.title}" for BDT ${total.toFixed(2)}`;
    const methodLabel = paymentMethod === 'nagad' ? 'Nagad' : 'bKash';
    await notify(
      listing.seller_id,
      `${req.user.name} submitted a ${methodLabel} payment (${finalTxId}) for ${summary}. Please verify.`,
      '/municipal/',
      run,
    );
    await logActivity(listing.seller_id, req.user.id, 'sale_pending', `Pending ${methodLabel} payment (${finalTxId}) for ${summary}.`, run);
    await logActivity(req.user.id, req.user.id, 'purchase', `Submitted ${methodLabel} payment (${finalTxId}) for ${summary}.`, run);

    await client.query('COMMIT');
    return res.status(201).json({
      id: inserted.rows[0].id,
      quantity_kg: quantity,
      total_price: total,
      credits_applied: creditsApplied,
      cash_amount: cashAmount,
      payment_method: paymentMethod,
      transaction_id: finalTxId,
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
            mt.credits_applied, mt.cash_amount,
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

// ---- Recycled goods sold by recycler to households -------------------------

router.get('/products', async (req, res) => {
  const { rows } = await query(
    `SELECT rp.id, rp.title, rp.description, rp.image_url, rp.unit_price, rp.stock_units, rp.status, rp.created_at,
            d.name AS district_name
       FROM recycled_products rp
       JOIN districts d ON d.id = rp.district_id
      WHERE rp.recycler_id = $1
      ORDER BY rp.created_at DESC, rp.id DESC`,
    [req.user.id],
  );
  res.json({
    data: rows.map((p) => ({
      id: p.id,
      title: p.title,
      description: p.description,
      image_url: p.image_url || null,
      unit_price: Number(p.unit_price),
      stock_units: p.stock_units,
      status: p.status,
      district_name: p.district_name,
      created_at: new Date(p.created_at).toISOString(),
    })),
  });
});

router.post('/products', async (req, res) => {
  if (!req.user.district) return res.status(403).json({ message: 'Your account has no district yet.' });
  const body = req.body || {};
  const errors = {};
  const title = String(body.title || '').trim();
  const description = String(body.description || '').trim() || null;
  const imageUrl = String(body.image_url || '').trim() || null;
  const unitPrice = Number(body.unit_price);
  const stockUnits = Number(body.stock_units);

  if (!title || title.length > 120) errors.title = ['Enter a product title (up to 120 characters).'];
  if (description && description.length > 500) errors.description = ['Description can be at most 500 characters.'];
  const ownUpload = imageUrl && imageUrl.startsWith(`${MEDIA_ROUTE}?p=${encodeURIComponent(`products/${req.user.id}/`)}`);
  if (imageUrl && (imageUrl.length > 500 || !(ownUpload || isHttpUrl(imageUrl)))) {
    errors.image_url = ['Upload a photo or enter an http(s) URL.'];
  }
  if (!(unitPrice >= 0.01 && unitPrice <= 100000)) errors.unit_price = ['Enter a price between 0.01 and 100000 BDT.'];
  if (!Number.isInteger(stockUnits) || stockUnits < 1 || stockUnits > 100000) {
    errors.stock_units = ['Enter a whole number of at least 1 unit.'];
  }

  if (Object.keys(errors).length > 0) {
    return res.status(422).json({ message: 'Please check the highlighted fields.', errors });
  }

  const { rows } = await query(
    `INSERT INTO recycled_products (recycler_id, district_id, title, description, image_url, unit_price, stock_units)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, title, description, image_url, unit_price, stock_units, status, created_at`,
    [req.user.id, req.user.district.id, title, description, imageUrl, unitPrice, stockUnits],
  );
  const p = rows[0];
  await logActivity(req.user.id, req.user.id, 'product_created', `Listed recycled product "${title}" (${stockUnits} units at BDT ${unitPrice.toFixed(2)}).`);
  return res.status(201).json({
    id: p.id,
    title: p.title,
    description: p.description,
    image_url: p.image_url || null,
    unit_price: Number(p.unit_price),
    stock_units: p.stock_units,
    status: p.status,
    created_at: new Date(p.created_at).toISOString(),
  });
});

router.post('/products/:id/withdraw', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(404).json({ message: 'Product not found.' });
  const { rows } = await query(
    `UPDATE recycled_products SET status = 'withdrawn', updated_at = now()
      WHERE id = $1 AND recycler_id = $2 AND status = 'active'
      RETURNING id`,
    [id, req.user.id],
  );
  if (rows.length === 0) {
    return res.status(422).json({ message: 'This product cannot be withdrawn.' });
  }
  await logActivity(req.user.id, req.user.id, 'product_withdrawn', `Withdrew recycled product #${id}.`);
  return res.json({ id, status: 'withdrawn' });
});

router.get('/orders', async (req, res) => {
  const { rows } = await query(
    `SELECT po.id, po.product_id, po.household_id, po.quantity, po.unit_price, po.subtotal,
            po.credits_used, po.cash_amount, po.payment_method, po.transaction_id,
            po.status, po.verified_at, po.created_at,
            rp.title AS product_title, h.name AS household_name
       FROM product_orders po
       JOIN recycled_products rp ON rp.id = po.product_id
       JOIN users h ON h.id = po.household_id
      WHERE rp.recycler_id = $1
      ORDER BY (po.status = 'pending') DESC, po.created_at DESC, po.id DESC`,
    [req.user.id],
  );
  res.json({
    data: rows.map((o) => ({
      id: o.id,
      product: { id: o.product_id, title: o.product_title },
      household: { id: o.household_id, name: o.household_name },
      quantity: o.quantity,
      unit_price: Number(o.unit_price),
      subtotal: Number(o.subtotal),
      credits_used: Number(o.credits_used),
      cash_amount: Number(o.cash_amount),
      payment_method: o.payment_method,
      transaction_id: o.transaction_id,
      status: o.status,
      verified_at: o.verified_at ? new Date(o.verified_at).toISOString() : null,
      created_at: new Date(o.created_at).toISOString(),
    })),
  });
});

router.post('/orders/:id/verify', async (req, res) => {
  const id = Number(req.params.id);
  const action = String(req.body?.action || '').trim().toLowerCase();
  if (!Number.isInteger(id)) return res.status(404).json({ message: 'Order not found.' });
  if (action !== 'confirm' && action !== 'reject') {
    return res.status(422).json({ message: 'Invalid action.', errors: { action: ['Action must be confirm or reject.'] } });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT po.id, po.product_id, po.household_id, po.quantity, po.subtotal, po.credits_used, po.cash_amount, po.status,
              rp.recycler_id, rp.title AS product_title
         FROM product_orders po
         JOIN recycled_products rp ON rp.id = po.product_id
        WHERE po.id = $1
        FOR UPDATE`,
      [id],
    );
    const order = rows[0];
    if (!order || order.recycler_id !== req.user.id) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Order not found.' });
    }
    if (order.status !== 'pending') {
      await client.query('ROLLBACK');
      return res.status(422).json({ message: 'This order has already been verified.' });
    }

    const nextStatus = action === 'confirm' ? 'confirmed' : 'rejected';
    await client.query(
      `UPDATE product_orders SET status = $2, verified_by = $3, verified_at = now() WHERE id = $1`,
      [id, nextStatus, req.user.id],
    );

    const creditsUsed = Number(order.credits_used || 0);
    const run = client.query.bind(client);

    if (action === 'confirm') {
      if (creditsUsed > 0) {
        await client.query(
          `INSERT INTO credit_ledger (user_id, amount, kind, reference_type, reference_id, note)
           VALUES ($1, $2, 'recycler_reimbursed', 'product_order', $3, $4)`,
          [req.user.id, creditsUsed, id, `Reimbursed ${creditsUsed.toFixed(2)} credits from confirmed order #${id}.`],
        );
      }
      await notify(
        order.household_id,
        `Your order #${id} (${order.quantity} × "${order.product_title}") was confirmed!`,
        '/household/shop.html',
        run,
      );
      await logActivity(req.user.id, req.user.id, 'order_confirmed', `Confirmed order #${id} ("${order.product_title}").`, run);
    } else {
      await client.query(
        `UPDATE recycled_products
            SET stock_units = stock_units + $2,
                status = CASE WHEN status = 'sold_out' THEN 'active' ELSE status END,
                updated_at = now()
          WHERE id = $1`,
        [order.product_id, order.quantity],
      );
      if (creditsUsed > 0) {
        await client.query(
          `INSERT INTO credit_ledger (user_id, amount, kind, reference_type, reference_id, note, expires_at)
           VALUES ($1, $2, 'order_refunded', 'product_order', $3, $4, now() + interval '12 months')`,
          [order.household_id, creditsUsed, id, `Refunded ${creditsUsed.toFixed(2)} credits from rejected order #${id}.`],
        );
      }
      await notify(
        order.household_id,
        `Your order #${id} ("${order.product_title}") was rejected. Stock and any credits were restored.`,
        '/household/shop.html',
        run,
      );
      await logActivity(req.user.id, req.user.id, 'order_rejected', `Rejected order #${id} ("${order.product_title}").`, run);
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
