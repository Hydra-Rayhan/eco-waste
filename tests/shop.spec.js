const { test, expect } = require('@playwright/test');
const { dhakaDate } = require('../src/lib/time');
const { query } = require('../src/db');
const { openContext, registerUser, submitPickup, firstCategoryId, uniqueId, lookupDistrictId } = require('./helpers');

async function currentUser(context) {
  const res = await context.request.get('/api/v1/auth/me');
  expect(res.status()).toBe(200);
  return res.json();
}

async function assignRole(userId, role, districtId) {
  await query('UPDATE users SET role = $1, district_id = $2 WHERE id = $3', [role, districtId, userId]);
}

test.describe.serial('recycled goods shop and eco-credit reimbursement loop', () => {
  test.setTimeout(120_000);
  let officerContext;
  let collectorContext;
  let recyclerContext;
  let householdContext;
  let categoryId;
  let productId;
  let listingId;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(120_000);
    const setupCtx = await openContext(browser);
    const dhakaId = await lookupDistrictId(setupCtx.request, 'Dhaka');
    categoryId = await firstCategoryId(setupCtx.request);
    await setupCtx.close();

    officerContext = await openContext(browser);
    await registerUser(officerContext, { role: 'household', name: 'Shop Officer', district: 'Dhaka' });
    await assignRole((await currentUser(officerContext)).id, 'municipal_officer', dhakaId);

    recyclerContext = await openContext(browser);
    await registerUser(recyclerContext, { role: 'household', name: 'Shop Recycler', district: 'Dhaka' });
    await assignRole((await currentUser(recyclerContext)).id, 'recycler', dhakaId);

    collectorContext = await openContext(browser);
    await registerUser(collectorContext, { role: 'collector', name: 'Shop Collector', district: 'Dhaka' });

    householdContext = await openContext(browser);
    await registerUser(householdContext, { role: 'household', name: 'Shop Household', district: 'Dhaka' });

    // Household completes a 50 kg pickup -> earns 50 * 2 = 100 eco-credits.
    await officerContext.request.put('/api/v1/municipal/rates', {
      data: { waste_category_id: categoryId, rate_per_kg: 15, credit_per_kg: 2 },
    });
    const pickup = await submitPickup(householdContext, { address: `Shop Road ${uniqueId()}`, quantity: 50, date: dhakaDate(1) });
    for (const [step, body] of [
      ['accept', undefined],
      ['schedule', { scheduled_at: `${dhakaDate(1)} 10:00` }],
      ['start', undefined],
      ['collection', { actual_quantity_kg: 50 }],
    ]) {
      await collectorContext.request.post(`/api/v1/pickup-requests/${pickup.id}/${step}`, { data: body });
    }
    const batchRes = await collectorContext.request.post('/api/v1/collector/deliveries', { data: { pickup_ids: [pickup.id] } });
    const batch = await batchRes.json();
    await officerContext.request.post(`/api/v1/municipal/deliveries/${batch.id}/verify`, { data: { intake_kg: 50 } });

    const listRes = await officerContext.request.post('/api/v1/municipal/listings', {
      data: { waste_category_id: categoryId, quantity_kg: 10, price_per_kg: 25, title: `Shop Mat ${uniqueId()}` },
    });
    expect(listRes.status(), await listRes.text()).toBe(201);
    listingId = (await listRes.json()).id;
  });

  test.afterAll(async () => {
    await Promise.all([officerContext, collectorContext, recyclerContext, householdContext].map((c) => c?.close()));
  });

  test('recycler publishes product; household orders with 50% credit cap; recycler gets reimbursed and offsets material purchase', async () => {
    const prodRes = await recyclerContext.request.post('/api/v1/recycler/products', {
      data: { title: `Recycled Tote ${uniqueId()}`, unit_price: 100, stock_units: 5, description: 'Upcycled bag' },
    });
    expect(prodRes.status(), await prodRes.text()).toBe(201);
    productId = (await prodRes.json()).id;

    // Using >50% credits (150 on 200 subtotal) is refused.
    const tooManyCredits = await householdContext.request.post(`/api/v1/shop/products/${productId}/order`, {
      data: { quantity: 2, credits_to_use: 150, payment_method: 'bkash', transaction_id: `SHP${uniqueId()}` },
    });
    expect(tooManyCredits.status()).toBe(422);

    // Valid order: 2 units = 200 BDT, 50 credits + 150 cash.
    const orderRes = await householdContext.request.post(`/api/v1/shop/products/${productId}/order`, {
      data: { quantity: 2, credits_to_use: 50, payment_method: 'bkash', transaction_id: `SHP${uniqueId()}` },
    });
    expect(orderRes.status(), await orderRes.text()).toBe(201);
    const order = await orderRes.json();
    expect(order.credits_used).toBe(50);
    expect(order.cash_amount).toBe(150);

    // Confirm order -> recycler receives +50 reimbursed credits.
    const confirmRes = await recyclerContext.request.post(`/api/v1/recycler/orders/${order.id}/verify`, {
      data: { action: 'confirm' },
    });
    expect(confirmRes.status(), await confirmRes.text()).toBe(200);

    const rCred = await (await recyclerContext.request.get('/api/v1/shop/credits')).json();
    expect(rCred.balance).toBeCloseTo(50, 2);

    // Recycler applies reimbursed credits to municipal material purchase (4 kg * 25 = 100 - 50 = 50 cash).
    const matRes = await recyclerContext.request.post(`/api/v1/recycler/listings/${listingId}/purchase`, {
      data: { quantity_kg: 4, payment_method: 'nagad', transaction_id: `MAT${uniqueId()}`, use_credits: true },
    });
    expect(matRes.status(), await matRes.text()).toBe(201);
    const mat = await matRes.json();
    expect(mat.credits_applied).toBeCloseTo(50, 2);
    expect(mat.cash_amount).toBeCloseTo(50, 2);
  });

  test('rejecting a household order restores product stock and refunds eco-credits', async () => {
    const beforeBal = (await (await householdContext.request.get('/api/v1/shop/credits')).json()).balance;
    const ord2 = await householdContext.request.post(`/api/v1/shop/products/${productId}/order`, {
      data: { quantity: 1, credits_to_use: 20, payment_method: 'nagad', transaction_id: `REJ${uniqueId()}` },
    });
    expect(ord2.status(), await ord2.text()).toBe(201);
    const o2 = await ord2.json();

    const rejRes = await recyclerContext.request.post(`/api/v1/recycler/orders/${o2.id}/verify`, {
      data: { action: 'reject' },
    });
    expect(rejRes.status(), await rejRes.text()).toBe(200);

    const afterBal = (await (await householdContext.request.get('/api/v1/shop/credits')).json()).balance;
    expect(afterBal).toBeCloseTo(beforeBal, 2);

    const prods = (await (await householdContext.request.get('/api/v1/shop/products')).json()).data;
    const found = prods.find((p) => p.id === productId);
    expect(found.stock_units).toBe(3);
  });
});
