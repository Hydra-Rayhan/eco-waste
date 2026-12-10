const { Router } = require('express');
const { pool, query } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { notify, logActivity } = require('../lib/events');

const router = Router();
router.use(requireAuth(['collector']));

router.use((req, res, next) => {
  if (!req.user.district) return res.status(403).json({ message: 'Your account has no district yet.' });
  return next();
});

// Lists unbatched collected pickups and submitted/verified/paid delivery batches.
router.get('/deliveries', async (req, res) => {
  const { rows: unbatched } = await query(
    `SELECT pr.id, pr.waste_category_id, wc.name AS category_name,
            pr.actual_quantity_kg, pr.pickup_address, pr.photo_url, pr.updated_at,
            h.name AS household_name
       FROM pickup_requests pr
       JOIN waste_categories wc ON wc.id = pr.waste_category_id
       JOIN users h ON h.id = pr.household_id
      WHERE pr.collector_id = $1
        AND pr.status = 'collected'
        AND pr.delivery_batch_id IS NULL
      ORDER BY wc.name, pr.updated_at DESC`,
    [req.user.id],
  );

  const { rows: batches } = await query(
    `SELECT db.id, db.waste_category_id, wc.name AS category_name,
            db.claimed_kg, db.intake_kg, db.is_flagged, db.flag_note,
            db.status, db.verified_at, db.created_at,
            cp.id AS payout_id, cp.amount AS payout_amount, cp.status AS payout_status,
            cp.payment_method, cp.transaction_id
       FROM delivery_batches db
       JOIN waste_categories wc ON wc.id = db.waste_category_id
       LEFT JOIN collector_payouts cp ON cp.delivery_batch_id = db.id
      WHERE db.collector_id = $1
      ORDER BY db.created_at DESC, db.id DESC`,
    [req.user.id],
  );

  return res.json({
    unbatched_pickups: unbatched.map((r) => ({
      id: r.id,
      waste_category: { id: r.waste_category_id, name: r.category_name },
      actual_quantity_kg: Number(r.actual_quantity_kg),
      pickup_address: r.pickup_address,
      photo_url: r.photo_url || null,
      household_name: r.household_name,
      updated_at: new Date(r.updated_at).toISOString(),
    })),
    batches: batches.map((b) => ({
      id: b.id,
      waste_category: { id: b.waste_category_id, name: b.category_name },
      claimed_kg: Number(b.claimed_kg),
      intake_kg: b.intake_kg === null ? null : Number(b.intake_kg),
      is_flagged: Boolean(b.is_flagged),
      flag_note: b.flag_note || null,
      status: b.status,
      verified_at: b.verified_at ? new Date(b.verified_at).toISOString() : null,
      created_at: new Date(b.created_at).toISOString(),
      payout: b.payout_id
        ? {
            id: b.payout_id,
            amount: Number(b.payout_amount),
            status: b.payout_status,
            payment_method: b.payment_method,
            transaction_id: b.transaction_id,
          }
        : null,
    })),
  });
});

// Groups one or more collected pickups (same category) into a delivery batch for the municipal center.
router.post('/deliveries', async (req, res) => {
  const rawIds = Array.isArray(req.body?.pickup_ids) ? req.body.pickup_ids : [];
  const pickupIds = [...new Set(rawIds.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0))];
  if (pickupIds.length === 0) {
    return res.status(422).json({
      message: 'Select at least one collected pickup to deliver.',
      errors: { pickup_ids: ['Select at least one collected pickup.'] },
    });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: pickups } = await client.query(
      `SELECT id, collector_id, district_id, waste_category_id, actual_quantity_kg, status, delivery_batch_id
         FROM pickup_requests
        WHERE id = ANY($1::int[])
        FOR UPDATE`,
      [pickupIds],
    );

    if (pickups.length !== pickupIds.length) {
      await client.query('ROLLBACK');
      return res.status(422).json({ message: 'One or more pickup requests could not be found.' });
    }

    const firstCategory = pickups[0].waste_category_id;
    const firstDistrict = pickups[0].district_id;
    for (const p of pickups) {
      if (p.collector_id !== req.user.id) {
        await client.query('ROLLBACK');
        return res.status(403).json({ message: 'You can only deliver your own collected pickups.' });
      }
      if (p.status !== 'collected' || p.delivery_batch_id !== null) {
        await client.query('ROLLBACK');
        return res.status(422).json({ message: `Pickup #${p.id} is not available for batching.` });
      }
      if (p.waste_category_id !== firstCategory || p.district_id !== firstDistrict) {
        await client.query('ROLLBACK');
        return res.status(422).json({ message: 'All pickups in a delivery batch must share the same waste category and district.' });
      }
    }

    const claimedKg = Math.round(pickups.reduce((sum, p) => sum + Number(p.actual_quantity_kg || 0), 0) * 100) / 100;
    const { rows: batchRows } = await client.query(
      `INSERT INTO delivery_batches (collector_id, district_id, waste_category_id, claimed_kg, status)
       VALUES ($1, $2, $3, $4, 'submitted')
       RETURNING id, created_at`,
      [req.user.id, firstDistrict, firstCategory, claimedKg],
    );
    const batch = batchRows[0];

    await client.query(
      `UPDATE pickup_requests SET delivery_batch_id = $1, updated_at = now() WHERE id = ANY($2::int[])`,
      [batch.id, pickupIds],
    );

    const run = client.query.bind(client);
    const { rows: officers } = await client.query(
      `SELECT id FROM users WHERE role = 'municipal_officer' AND district_id = $1 AND is_active = TRUE`,
      [firstDistrict],
    );
    for (const off of officers) {
      await notify(
        off.id,
        `${req.user.name} submitted delivery batch #${batch.id} (${claimedKg.toFixed(2)} kg) for intake verification.`,
        '/municipal/deliveries.html',
        run,
      );
    }
    await logActivity(
      req.user.id,
      req.user.id,
      'delivery_submitted',
      `Submitted delivery batch #${batch.id} with ${pickupIds.length} pickup(s) (${claimedKg.toFixed(2)} kg).`,
      run,
    );

    await client.query('COMMIT');
    return res.status(201).json({
      id: batch.id,
      waste_category_id: firstCategory,
      claimed_kg: claimedKg,
      pickup_ids: pickupIds,
      status: 'submitted',
      created_at: new Date(batch.created_at).toISOString(),
    });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
});

// Lists payouts recorded by municipal officers for this collector.
router.get('/payouts', async (req, res) => {
  const { rows } = await query(
    `SELECT cp.id, cp.delivery_batch_id, cp.quantity_kg, cp.rate_per_kg, cp.amount,
            cp.payment_method, cp.transaction_id, cp.status, cp.dispute_note,
            cp.created_at, cp.confirmed_at,
            wc.name AS category_name, o.name AS officer_name
       FROM collector_payouts cp
       JOIN delivery_batches db ON db.id = cp.delivery_batch_id
       JOIN waste_categories wc ON wc.id = db.waste_category_id
       JOIN users o ON o.id = cp.officer_id
      WHERE cp.collector_id = $1
      ORDER BY cp.created_at DESC, cp.id DESC`,
    [req.user.id],
  );

  let totalConfirmed = 0;
  let totalPending = 0;
  let disputedCount = 0;
  const payouts = rows.map((r) => {
    const amt = Number(r.amount);
    if (r.status === 'confirmed') totalConfirmed += amt;
    else if (r.status === 'pending') totalPending += amt;
    else if (r.status === 'disputed') disputedCount += 1;
    return {
      id: r.id,
      delivery_batch_id: r.delivery_batch_id,
      category_name: r.category_name,
      officer_name: r.officer_name,
      quantity_kg: Number(r.quantity_kg),
      rate_per_kg: Number(r.rate_per_kg),
      amount: amt,
      payment_method: r.payment_method,
      transaction_id: r.transaction_id,
      status: r.status,
      dispute_note: r.dispute_note || null,
      created_at: new Date(r.created_at).toISOString(),
      confirmed_at: r.confirmed_at ? new Date(r.confirmed_at).toISOString() : null,
    };
  });

  return res.json({
    data: payouts,
    summary: {
      total_confirmed: Math.round(totalConfirmed * 100) / 100,
      total_pending: Math.round(totalPending * 100) / 100,
      disputed_count: disputedCount,
    },
  });
});

router.post('/payouts/:id/confirm', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(404).json({ message: 'Payout not found.' });

  const { rows } = await query(
    `UPDATE collector_payouts
        SET status = 'confirmed', confirmed_at = now()
      WHERE id = $1 AND collector_id = $2 AND status = 'pending'
      RETURNING id, officer_id, amount, delivery_batch_id`,
    [id, req.user.id],
  );
  if (rows.length === 0) {
    return res.status(422).json({ message: 'This payout cannot be confirmed.' });
  }
  const p = rows[0];
  await notify(
    p.officer_id,
    `${req.user.name} confirmed receipt of BDT ${Number(p.amount).toFixed(2)} for delivery batch #${p.delivery_batch_id}.`,
    '/municipal/deliveries.html',
  );
  await logActivity(req.user.id, req.user.id, 'payout_confirmed', `Confirmed payout #${p.id} (BDT ${Number(p.amount).toFixed(2)}).`);
  return res.json({ id: p.id, status: 'confirmed' });
});

router.post('/payouts/:id/dispute', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(404).json({ message: 'Payout not found.' });
  const note = String(req.body?.note || '').trim();
  if (note.length < 3 || note.length > 500) {
    return res.status(422).json({
      message: 'Enter a short reason for the dispute (3 to 500 characters).',
      errors: { note: ['Enter a reason (3 to 500 characters).'] },
    });
  }

  const { rows } = await query(
    `UPDATE collector_payouts
        SET status = 'disputed', dispute_note = $3
      WHERE id = $1 AND collector_id = $2 AND status = 'pending'
      RETURNING id, officer_id, amount, delivery_batch_id`,
    [id, req.user.id, note],
  );
  if (rows.length === 0) {
    return res.status(422).json({ message: 'This payout cannot be disputed.' });
  }
  const p = rows[0];
  await notify(
    p.officer_id,
    `${req.user.name} disputed payout #${p.id} (batch #${p.delivery_batch_id}): ${note}`,
    '/municipal/deliveries.html',
  );
  await logActivity(req.user.id, req.user.id, 'payout_disputed', `Disputed payout #${p.id}: ${note}`);
  return res.json({ id: p.id, status: 'disputed', dispute_note: note });
});

module.exports = router;
