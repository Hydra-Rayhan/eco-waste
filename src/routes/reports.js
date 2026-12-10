const { Router } = require('express');
const { put } = require('@vercel/blob');
const { query } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { mediaUrl } = require('../lib/media');

const router = Router();
router.use(requireAuth(['municipal_officer', 'admin']));

// Officers report on their own district; administrators report on all districts.
const scope = (user) => (user.role === 'admin' ? null : user.district.id);

function csvCell(value) {
  if (value === null || value === undefined) return '';
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function toCsv(header, rows) {
  return [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

async function pickupRows(districtId) {
  const { rows } = await query(
    `SELECT pr.id, pr.status, wc.name AS category, d.name AS district, h.name AS household,
            c.name AS collector, pr.estimated_quantity_kg, pr.actual_quantity_kg,
            to_char(pr.preferred_pickup_date, 'YYYY-MM-DD') AS preferred_date,
            to_char(pr.created_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD HH24:MI') AS created
       FROM pickup_requests pr
       JOIN waste_categories wc ON wc.id = pr.waste_category_id
       JOIN districts d ON d.id = pr.district_id
       JOIN users h ON h.id = pr.household_id
       LEFT JOIN users c ON c.id = pr.collector_id
      WHERE ($1::int IS NULL OR pr.district_id = $1)
      ORDER BY pr.created_at`,
    [districtId],
  );
  const header = ['id', 'status', 'category', 'district', 'household', 'collector',
    'estimated_kg', 'actual_kg', 'preferred_date', 'created_dhaka'];
  return { count: rows.length, csv: toCsv(header, rows.map((r) => [
    r.id, r.status, r.category, r.district, r.household, r.collector,
    r.estimated_quantity_kg, r.actual_quantity_kg, r.preferred_date, r.created,
  ])) };
}

async function salesRows(districtId) {
  const { rows } = await query(
    `SELECT mt.id, ml.title AS listing, wc.name AS category, d.name AS district,
            s.name AS seller, b.name AS buyer, mt.quantity_kg, mt.price_per_kg, mt.total_price,
            to_char(mt.created_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD HH24:MI') AS created
       FROM marketplace_transactions mt
       JOIN marketplace_listings ml ON ml.id = mt.listing_id
       JOIN waste_categories wc ON wc.id = ml.waste_category_id
       JOIN districts d ON d.id = ml.district_id
       JOIN users s ON s.id = ml.seller_id
       JOIN users b ON b.id = mt.buyer_id
      WHERE ($1::int IS NULL OR ml.district_id = $1)
      ORDER BY mt.created_at`,
    [districtId],
  );
  const header = ['id', 'listing', 'category', 'district', 'seller', 'buyer',
    'quantity_kg', 'price_per_kg', 'total_price', 'created_dhaka'];
  return { count: rows.length, csv: toCsv(header, rows.map((r) => [
    r.id, r.listing, r.category, r.district, r.seller, r.buyer,
    r.quantity_kg, r.price_per_kg, r.total_price, r.created,
  ])) };
}

async function payoutRows(districtId) {
  const { rows } = await query(
    `SELECT cp.id, cp.delivery_batch_id, wc.name AS category, d.name AS district,
            c.name AS collector, o.name AS officer, cp.quantity_kg, cp.rate_per_kg,
            cp.amount, cp.payment_method, cp.transaction_id, cp.status,
            to_char(cp.created_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD HH24:MI') AS created
       FROM collector_payouts cp
       JOIN delivery_batches db ON db.id = cp.delivery_batch_id
       JOIN waste_categories wc ON wc.id = db.waste_category_id
       JOIN districts d ON d.id = cp.district_id
       JOIN users c ON c.id = cp.collector_id
       JOIN users o ON o.id = cp.officer_id
      WHERE ($1::int IS NULL OR cp.district_id = $1)
      ORDER BY cp.created_at`,
    [districtId],
  );
  const header = ['id', 'batch_id', 'category', 'district', 'collector', 'officer',
    'quantity_kg', 'rate_per_kg', 'amount', 'payment_method', 'transaction_id', 'status', 'created_dhaka'];
  return { count: rows.length, csv: toCsv(header, rows.map((r) => [
    r.id, r.delivery_batch_id, r.category, r.district, r.collector, r.officer,
    r.quantity_kg, r.rate_per_kg, r.amount, r.payment_method, r.transaction_id, r.status, r.created,
  ])) };
}

router.get('/', async (req, res) => {
  const { rows } = await query(
    `SELECT id, kind, url, row_count, created_at FROM reports WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
    [req.user.id],
  );
  res.json({
    data: rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      url: r.url,
      row_count: r.row_count,
      created_at: new Date(r.created_at).toISOString(),
    })),
  });
});

router.post('/', async (req, res) => {
  const kind = req.body?.kind;
  if (!['pickups', 'sales', 'payouts'].includes(kind)) {
    return res.status(422).json({ message: 'Please check the highlighted fields.', errors: { kind: ['Choose a report.'] } });
  }

  const districtId = scope(req.user);
  const built = kind === 'pickups'
    ? await pickupRows(districtId)
    : (kind === 'payouts' ? await payoutRows(districtId) : await salesRows(districtId));
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const scopeName = req.user.district ? req.user.district.name.toLowerCase().replace(/\s+/g, '-') : 'all';
  const blob = await put(`reports/${req.user.id}/${kind}-${scopeName}-${stamp}.csv`, built.csv, {
    access: 'private',
    contentType: 'text/csv; charset=utf-8',
    addRandomSuffix: true,
  });
  const url = mediaUrl(blob.pathname);

  const { rows } = await query(
    `INSERT INTO reports (user_id, kind, district_id, url, row_count) VALUES ($1, $2, $3, $4, $5)
     RETURNING id, created_at`,
    [req.user.id, kind, districtId, url, built.count],
  );
  return res.status(201).json({
    id: rows[0].id,
    kind,
    url,
    row_count: built.count,
    created_at: new Date(rows[0].created_at).toISOString(),
  });
});

module.exports = router;
