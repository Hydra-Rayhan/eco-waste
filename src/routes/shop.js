const { Router } = require('express');
const { pool, query } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { notify, logActivity } = require('../lib/events');
const { getCreditBalance, getCreditHistory } = require('../lib/credits');

const router = Router();
router.use(requireAuth(['household', 'recycler']));

// Current eco-credit balance and ledger history (1 credit = 1 BDT).
router.get('/credits', async (req, res) => {
  const [balance, history] = await Promise.all([
    getCreditBalance(req.user.id),
    getCreditHistory(req.user.id),
  ]);
  res.json({ balance, history });
});

// Active recycled products available for households to buy.
router.get('/products', requireAuth(['household']), async (req, res) => {
  const districtId = Number(req.query.district_id) || null;
  const { rows } = await query(
    `SELECT rp.id, rp.title, rp.description, rp.image_url, rp.unit_price, rp.stock_units, rp.status, rp.created_at,
            d.id AS district_id, d.name AS district_name,
            r.id AS recycler_id, r.name AS recycler_name
       FROM recycled_products rp
       JOIN districts d ON d.id = rp.district_id
       JOIN users r ON r.id = rp.recycler_id
      WHERE rp.status = 'active' AND rp.stock_units > 0
        AND ($1::int IS NULL OR rp.district_id = $1)
      ORDER BY rp.created_at DESC, rp.id DESC`,
    [districtId],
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
      district: { id: p.district_id, name: p.district_name },
      recycler: { id: p.recycler_id, name: p.recycler_name },
      created_at: new Date(p.created_at).toISOString(),
    })),
  });
});

// Household places an order for recycled goods, optionally applying eco-credits up to 50% of subtotal.
router.post('/products/:id/order', requireAuth(['household']), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(404).json({ message: 'Product not found.' });

  const quantity = Number(req.body?.quantity);
  const creditsRequested = req.body?.credits_to_use !== undefined && req.body?.credits_to_use !== ''
    ? Number(req.body.credits_to_use)
    : 0;
  const paymentMethod = String(req.body?.payment_method || 'bkash').trim().toLowerCase();
  const transactionId = String(req.body?.transaction_id || '').trim();

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: prodRows } = await client.query(
      `SELECT id, recycler_id, title, unit_price, stock_units, status
         FROM recycled_products
        WHERE id = $1
        FOR UPDATE`,
      [id],
    );
    const product = prodRows[0];
    if (!product) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Product not found.' });
    }

    // Lock user row to serialize concurrent credit deductions.
    await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [req.user.id]);
    const balance = await getCreditBalance(req.user.id, client.query.bind(client));

    const errors = {};
    if (product.status !== 'active' || product.stock_units <= 0) {
      await client.query('ROLLBACK');
      return res.status(422).json({ message: 'This product is no longer available.', errors: {} });
    }
    if (!Number.isInteger(quantity) || quantity < 1) {
      errors.quantity = ['Enter a whole number of at least 1 unit.'];
    } else if (quantity > product.stock_units) {
      errors.quantity = [`Only ${product.stock_units} unit(s) left in stock.`];
    }

    const unitPrice = Number(product.unit_price);
    const subtotal = Number.isInteger(quantity) && quantity >= 1
      ? Math.round(quantity * unitPrice * 100) / 100
      : 0;
    const maxCredits = Math.round(subtotal * 0.5 * 100) / 100;
    const creditsUsed = Number.isFinite(creditsRequested) ? Math.round(creditsRequested * 100) / 100 : -1;

    if (creditsUsed < 0) {
      errors.credits_to_use = ['Credits cannot be negative.'];
    } else if (subtotal > 0 && creditsUsed > maxCredits) {
      errors.credits_to_use = [`You can use at most ${maxCredits.toFixed(2)} credits (50% of subtotal).`];
    } else if (creditsUsed > balance) {
      errors.credits_to_use = [`Insufficient eco-credits. Your balance is ${balance.toFixed(2)}.`];
    }

    const cashAmount = Math.max(0, Math.round((subtotal - Math.max(0, creditsUsed)) * 100) / 100);
    if (paymentMethod !== 'bkash' && paymentMethod !== 'nagad') {
      errors.payment_method = ['Select bKash or Nagad.'];
    }
    if (cashAmount > 0 && transactionId.length < 4) {
      errors.transaction_id = ['Enter a valid Transaction ID (at least 4 characters).'];
    }

    if (Object.keys(errors).length > 0) {
      await client.query('ROLLBACK');
      return res.status(422).json({ message: 'Please check the highlighted fields.', errors });
    }

    const remainingUnits = product.stock_units - quantity;
    await client.query(
      `UPDATE recycled_products
          SET stock_units = $2,
              status = CASE WHEN $2 = 0 THEN 'sold_out' ELSE status END,
              updated_at = now()
        WHERE id = $1`,
      [id, remainingUnits],
    );

    const { rows: orderRows } = await client.query(
      `INSERT INTO product_orders
         (product_id, household_id, quantity, unit_price, subtotal, credits_used, cash_amount, payment_method, transaction_id, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending')
       RETURNING id, created_at`,
      [id, req.user.id, quantity, unitPrice, subtotal, creditsUsed, cashAmount, paymentMethod, transactionId || null],
    );
    const order = orderRows[0];

    if (creditsUsed > 0) {
      await client.query(
        `INSERT INTO credit_ledger (user_id, amount, kind, reference_type, reference_id, note)
         VALUES ($1, $2, 'order_spent', 'product_order', $3, $4)`,
        [req.user.id, -creditsUsed, order.id, `Used ${creditsUsed.toFixed(2)} credits on order #${order.id} ("${product.title}")`],
      );
    }

    const run = client.query.bind(client);
    const methodLabel = paymentMethod === 'nagad' ? 'Nagad' : 'bKash';
    await notify(
      product.recycler_id,
      `${req.user.name} ordered ${quantity} × "${product.title}" (BDT ${cashAmount.toFixed(2)} via ${methodLabel}${creditsUsed > 0 ? ` + ${creditsUsed.toFixed(2)} credits` : ''}). Please verify payment.`,
      '/recycler/products.html',
      run,
    );
    await logActivity(
      req.user.id,
      req.user.id,
      'product_ordered',
      `Ordered ${quantity} × "${product.title}" (total BDT ${subtotal.toFixed(2)}, credits ${creditsUsed.toFixed(2)}).`,
      run,
    );

    await client.query('COMMIT');
    return res.status(201).json({
      id: order.id,
      product_id: id,
      quantity,
      unit_price: unitPrice,
      subtotal,
      credits_used: creditsUsed,
      cash_amount: cashAmount,
      payment_method: paymentMethod,
      transaction_id: transactionId || null,
      status: 'pending',
      created_at: new Date(order.created_at).toISOString(),
    });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
});

// Household order history.
router.get('/orders', requireAuth(['household']), async (req, res) => {
  const { rows } = await query(
    `SELECT po.id, po.quantity, po.unit_price, po.subtotal, po.credits_used, po.cash_amount,
            po.payment_method, po.transaction_id, po.status, po.verified_at, po.created_at,
            rp.id AS product_id, rp.title AS product_title,
            r.name AS recycler_name
       FROM product_orders po
       JOIN recycled_products rp ON rp.id = po.product_id
       JOIN users r ON r.id = rp.recycler_id
      WHERE po.household_id = $1
      ORDER BY po.created_at DESC, po.id DESC`,
    [req.user.id],
  );
  res.json({
    data: rows.map((o) => ({
      id: o.id,
      product: { id: o.product_id, title: o.product_title },
      recycler: { name: o.recycler_name },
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

module.exports = router;
