const { test, expect } = require('@playwright/test');
const { dhakaDate } = require('../src/lib/time');
const { query } = require('../src/db');
const { openContext, registerUser, submitPickup, firstCategoryId, uniqueId, lookupDistrictId } = require('./helpers');

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

async function currentUser(context) {
  const res = await context.request.get('/api/v1/auth/me');
  expect(res.status()).toBe(200);
  return res.json();
}

async function assignRole(userId, role, districtId) {
  await query('UPDATE users SET role = $1, district_id = $2 WHERE id = $3', [role, districtId, userId]);
}

async function collectPickup(collectorContext, pickupId, kg) {
  const base = `/api/v1/pickup-requests/${pickupId}`;
  for (const [step, body] of [
    ['accept', undefined],
    ['schedule', { scheduled_at: `${dhakaDate(1)} 10:00` }],
    ['start', undefined],
    ['collection', { actual_quantity_kg: kg }],
  ]) {
    const r = await collectorContext.request.post(`${base}/${step}`, { data: body });
    expect(r.status(), `${step}: ${await r.text()}`).toBe(200);
  }
}

test.describe.serial('delivery batches, intake verification, photo persistence, and collector payouts', () => {
  test.setTimeout(120_000);
  let officerContext;
  let otherOfficerContext;
  let collectorContext;
  let householdContext;
  let categoryId;
  let pickupPhotoUrl;
  let batch1Id;
  let batch2Id;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(120_000);
    const setupCtx = await openContext(browser);
    const dhakaId = await lookupDistrictId(setupCtx.request, 'Dhaka');
    const sylhetId = await lookupDistrictId(setupCtx.request, 'Sylhet');
    categoryId = await firstCategoryId(setupCtx.request);
    await setupCtx.close();

    officerContext = await openContext(browser);
    await registerUser(officerContext, { role: 'household', name: 'Payout Officer', district: 'Dhaka' });
    await assignRole((await currentUser(officerContext)).id, 'municipal_officer', dhakaId);

    otherOfficerContext = await openContext(browser);
    await registerUser(otherOfficerContext, { role: 'household', name: 'Sylhet Officer', district: 'Sylhet' });
    await assignRole((await currentUser(otherOfficerContext)).id, 'municipal_officer', sylhetId);

    collectorContext = await openContext(browser);
    await registerUser(collectorContext, { role: 'collector', name: 'Payout Collector', district: 'Dhaka' });

    householdContext = await openContext(browser);
    await registerUser(householdContext, { role: 'household', name: 'Payout Household', district: 'Dhaka' });
  });

  test.afterAll(async () => {
    await Promise.all([officerContext, otherOfficerContext, collectorContext, householdContext].map((c) => c?.close()));
  });

  test('household uploads waste photo, collector collects two pickups and submits delivery batch', async () => {
    const up = await householdContext.request.post('/api/v1/uploads/image', {
      headers: { 'Content-Type': 'image/png' },
      data: PNG,
    });
    expect(up.status(), await up.text()).toBe(201);
    pickupPhotoUrl = (await up.json()).url;
    expect(pickupPhotoUrl).toMatch(/^\/api\/v1\/uploads\/media\?p=pickups%2F/);

    const p1Res = await householdContext.request.post('/api/v1/pickup-requests', {
      data: {
        waste_category_id: categoryId,
        pickup_address: `Photo Lane ${uniqueId()}`,
        estimated_quantity_kg: 6,
        preferred_pickup_date: dhakaDate(1),
        photo_url: pickupPhotoUrl,
      },
    });
    expect(p1Res.status(), await p1Res.text()).toBe(201);
    const p1 = await p1Res.json();
    expect(p1.photo_url).toBe(pickupPhotoUrl);

    const p2 = await submitPickup(householdContext, { address: `Batch Lane ${uniqueId()}`, quantity: 4, date: dhakaDate(1) });

    await collectPickup(collectorContext, p1.id, 6);
    await collectPickup(collectorContext, p2.id, 4);

    // Officer can read household's uploaded pickup photo.
    const mediaRes = await officerContext.request.get(pickupPhotoUrl);
    expect(mediaRes.status()).toBe(200);

    const batchRes = await collectorContext.request.post('/api/v1/collector/deliveries', {
      data: { pickup_ids: [p1.id, p2.id] },
    });
    expect(batchRes.status(), await batchRes.text()).toBe(201);
    const batch = await batchRes.json();
    expect(batch.claimed_kg).toBeCloseTo(10, 2);
    batch1Id = batch.id;
  });

  test('officer sets rates, verifies intake with >10% shortfall flag, and awards proportional credits', async () => {
    const rateRes = await officerContext.request.put('/api/v1/municipal/rates', {
      data: { waste_category_id: categoryId, rate_per_kg: 20, credit_per_kg: 3 },
    });
    expect(rateRes.status(), await rateRes.text()).toBe(200);

    // Wrong-district officer cannot verify batch1.
    const wrongRes = await otherOfficerContext.request.post(`/api/v1/municipal/deliveries/${batch1Id}/verify`, {
      data: { intake_kg: 9 },
    });
    expect(wrongRes.status()).toBe(404);

    const verifyRes = await officerContext.request.post(`/api/v1/municipal/deliveries/${batch1Id}/verify`, {
      data: { intake_kg: 8.5, flag_note: 'Moisture loss' },
    });
    expect(verifyRes.status(), await verifyRes.text()).toBe(200);
    const verified = await verifyRes.json();
    expect(verified.is_flagged).toBe(true);
    expect(verified.intake_kg).toBeCloseTo(8.5, 2);

    // Household earned 8.5 * 3 = 25.5 eco-credits.
    const credRes = await householdContext.request.get('/api/v1/shop/credits');
    expect(credRes.status()).toBe(200);
    const cred = await credRes.json();
    expect(cred.balance).toBeGreaterThanOrEqual(25.5);
  });

  test('officer picks verified pickup photo for a listing and can edit it', async () => {
    const photosRes = await officerContext.request.get(`/api/v1/municipal/category-photos?waste_category_id=${categoryId}`);
    expect(photosRes.status()).toBe(200);
    const photos = (await photosRes.json()).data;
    expect(photos.some((p) => p.photo_url === pickupPhotoUrl)).toBe(true);

    const listRes = await officerContext.request.post('/api/v1/municipal/listings', {
      data: {
        waste_category_id: categoryId,
        quantity_kg: 2,
        price_per_kg: 45,
        title: `Picked Photo Lot ${uniqueId()}`,
        image_url: pickupPhotoUrl,
      },
    });
    expect(listRes.status(), await listRes.text()).toBe(201);
    const listing = await listRes.json();
    expect(listing.image_url).toBe(pickupPhotoUrl);

    const patchRes = await officerContext.request.patch(`/api/v1/municipal/listings/${listing.id}`, {
      data: { image_url: 'https://example.com/updated-lot.jpg' },
    });
    expect(patchRes.status(), await patchRes.text()).toBe(200);
    expect((await patchRes.json()).image_url).toBe('https://example.com/updated-lot.jpg');
  });

  test('officer pays collector, collector confirms; second batch payout can be disputed; payouts report works', async () => {
    const payRes = await officerContext.request.post(`/api/v1/municipal/deliveries/${batch1Id}/payout`, {
      data: { payment_method: 'bkash', transaction_id: `BK${uniqueId()}` },
    });
    expect(payRes.status(), await payRes.text()).toBe(201);
    const payout1 = await payRes.json();
    expect(payout1.amount).toBeCloseTo(170, 2); // 8.5 kg * 20 BDT/kg
    expect(payout1.status).toBe('pending');

    const confirmRes = await collectorContext.request.post(`/api/v1/collector/payouts/${payout1.id}/confirm`);
    expect(confirmRes.status(), await confirmRes.text()).toBe(200);
    expect((await confirmRes.json()).status).toBe('confirmed');

    // Second batch for dispute flow.
    const p3 = await submitPickup(householdContext, { address: `Dispute Lane ${uniqueId()}`, quantity: 5, date: dhakaDate(1) });
    await collectPickup(collectorContext, p3.id, 5);
    const b2Res = await collectorContext.request.post('/api/v1/collector/deliveries', { data: { pickup_ids: [p3.id] } });
    expect(b2Res.status()).toBe(201);
    batch2Id = (await b2Res.json()).id;

    await officerContext.request.post(`/api/v1/municipal/deliveries/${batch2Id}/verify`, { data: { intake_kg: 5 } });
    const pay2Res = await officerContext.request.post(`/api/v1/municipal/deliveries/${batch2Id}/payout`, {
      data: { payment_method: 'nagad', transaction_id: `NG${uniqueId()}` },
    });
    expect(pay2Res.status()).toBe(201);
    const payout2 = await pay2Res.json();

    const disputeRes = await collectorContext.request.post(`/api/v1/collector/payouts/${payout2.id}/dispute`, {
      data: { note: 'Transfer not received yet' },
    });
    expect(disputeRes.status(), await disputeRes.text()).toBe(200);
    expect((await disputeRes.json()).status).toBe('disputed');

    const ovRes = await officerContext.request.get('/api/v1/municipal/overview');
    expect(ovRes.status()).toBe(200);
    const ov = await ovRes.json();
    expect(ov.payouts_total).toBeGreaterThanOrEqual(170);
    expect(typeof ov.net_margin).toBe('number');

    const repRes = await officerContext.request.post('/api/v1/reports', { data: { kind: 'payouts' } });
    expect(repRes.status(), await repRes.text()).toBe(201);
    const rep = await repRes.json();
    const csvRes = await officerContext.request.get(rep.url);
    expect(csvRes.status()).toBe(200);
    expect(await csvRes.text()).toMatch(/^id,batch_id,category/);
  });
});
