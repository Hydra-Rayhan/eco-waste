require('dotenv').config();
const { test, expect } = require('@playwright/test');
const { dhakaDate } = require('../src/lib/time');
const { openContext, registerUser, submitPickup, firstCategoryId, uniqueId, lookupDistrictId } = require('./helpers');

const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const describeMarket = ADMIN_EMAIL && ADMIN_PASSWORD ? test.describe.serial : test.describe.skip;

async function currentUser(context) {
  const response = await context.request.get('/api/v1/auth/me');
  expect(response.status()).toBe(200);
  return response.json();
}

/** Moves a registered user to another role and district through the admin API. */
async function assignRole(adminContext, userId, role, districtId) {
  const response = await adminContext.request.patch(`/api/v1/admin/users/${userId}`, {
    data: { role, district_id: districtId, is_active: true },
  });
  expect(response.status(), await response.text()).toBe(200);
}

/** Runs one pickup through to completed via collector batch + officer intake verify & payout. */
async function completePickup(collectorContext, officerContext, pickupId, kg) {
  const base = `/api/v1/pickup-requests/${pickupId}`;
  const steps = [
    ['accept', undefined],
    ['schedule', { scheduled_at: `${dhakaDate(1)} 10:00` }],
    ['start', undefined],
    ['collection', { actual_quantity_kg: kg }],
  ];
  for (const [step, body] of steps) {
    const response = await collectorContext.request.post(`${base}/${step}`, { data: body });
    expect(response.status(), `${step}: ${await response.text()}`).toBe(200);
  }
  const batchRes = await collectorContext.request.post('/api/v1/collector/deliveries', {
    data: { pickup_ids: [pickupId] },
  });
  expect(batchRes.status(), await batchRes.text()).toBe(201);
  const batch = await batchRes.json();

  const verifyRes = await officerContext.request.post(`/api/v1/municipal/deliveries/${batch.id}/verify`, {
    data: { intake_kg: kg },
  });
  expect(verifyRes.status(), await verifyRes.text()).toBe(200);

  const payRes = await officerContext.request.post(`/api/v1/municipal/deliveries/${batch.id}/payout`, {
    data: { payment_method: 'bkash', transaction_id: `PAY${uniqueId()}` },
  });
  expect(payRes.status(), await payRes.text()).toBe(201);
}

// One admin login only (the sign-in limit is 5 per minute). Other accounts reuse their registration session.
describeMarket('municipal officer and recycler marketplace', () => {
  let browser;
  let adminContext;
  let officerContext;
  let recyclerContext;
  let householdContext;
  let categoryId;
  const districtName = 'Dhaka';
  const kg = 12;

  test.beforeAll(async ({ browser: b }) => {
    // Setup registers four accounts and runs a whole pickup; Neon can be slow under a full run.
    test.setTimeout(120_000);
    browser = b;

    adminContext = await openContext(browser);
    const login = await adminContext.request.post('/api/v1/auth/login', {
      data: { login: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    });
    expect(login.status(), await login.text()).toBe(200);

    const districtId = await lookupDistrictId(adminContext.request, districtName);
    categoryId = await firstCategoryId(adminContext.request);

    // Officer and recycler register as households first, then the admin changes their role.
    officerContext = await openContext(browser);
    await registerUser(officerContext, { role: 'household', name: 'Officer Test', district: districtName });
    await assignRole(adminContext, (await currentUser(officerContext)).id, 'municipal_officer', districtId);

    recyclerContext = await openContext(browser);
    await registerUser(recyclerContext, { role: 'household', name: 'Recycler Test', district: districtName });
    await assignRole(adminContext, (await currentUser(recyclerContext)).id, 'recycler', districtId);

    // A household submits waste; a collector in the same district completes the pickup.
    householdContext = await openContext(browser);
    await registerUser(householdContext, { role: 'household', name: 'Household Test', district: districtName });
    const pickup = await submitPickup(householdContext, { address: `Road ${uniqueId()}`, quantity: kg, date: dhakaDate(1) });

    const collectorContext = await openContext(browser);
    await registerUser(collectorContext, { role: 'collector', name: 'Collector Test', district: districtName });
    await completePickup(collectorContext, officerContext, pickup.id, kg);
    await collectorContext.close();
  });

  test.afterAll(async () => {
    await Promise.all([adminContext, officerContext, recyclerContext, householdContext].map((c) => c?.close()));
  });

  const availableKg = async (context) => {
    const { data } = await (await context.request.get('/api/v1/municipal/stock')).json();
    return data.find((c) => c.id === categoryId).available_kg;
  };

  test('officer sees stock from completed pickups and lists some of it', async () => {
    const before = await availableKg(officerContext);
    expect(before).toBeGreaterThanOrEqual(kg);

    const response = await officerContext.request.post('/api/v1/municipal/listings', {
      data: {
        waste_category_id: categoryId,
        quantity_kg: 10,
        price_per_kg: 50,
        title: `Test lot ${uniqueId()}`,
        description: 'Created by the marketplace test',
      },
    });
    expect(response.status(), await response.text()).toBe(201);
    expect(await availableKg(officerContext)).toBeCloseTo(before - 10, 2);
  });

  test('officer cannot list more than the unlisted stock', async () => {
    const response = await officerContext.request.post('/api/v1/municipal/listings', {
      data: { waste_category_id: categoryId, quantity_kg: 100000, price_per_kg: 10, title: 'Too much' },
    });
    expect(response.status()).toBe(422);
    expect((await response.json()).errors.quantity_kg[0]).toContain('kg of this waste');
  });

  test('recycler buys part of a listing; the rest stays on sale and overselling is refused', async () => {
    const mine = (await (await officerContext.request.get('/api/v1/municipal/listings')).json()).data;
    const listing = mine.find((l) => l.status === 'active' && l.remaining_kg === 10);
    expect(listing).toBeTruthy();

    const browse = await (await recyclerContext.request.get(`/api/v1/recycler/listings?category_id=${categoryId}`)).json();
    expect(browse.data.some((l) => l.id === listing.id)).toBe(true);

    const bought = await recyclerContext.request.post(`/api/v1/recycler/listings/${listing.id}/purchase`, {
      data: { quantity_kg: 4, payment_method: 'bkash', transaction_id: `BK${uniqueId()}` },
    });
    expect(bought.status(), await bought.text()).toBe(201);
    const boughtBody = await bought.json();
    expect(boughtBody.total_price).toBe(200);
    expect(boughtBody.status).toBe('pending');

    const tooMuch = await recyclerContext.request.post(`/api/v1/recycler/listings/${listing.id}/purchase`, {
      data: { quantity_kg: 7, payment_method: 'bkash', transaction_id: `BK${uniqueId()}` },
    });
    expect(tooMuch.status()).toBe(422);

    const rest = await recyclerContext.request.post(`/api/v1/recycler/listings/${listing.id}/purchase`, {
      data: { quantity_kg: 6, payment_method: 'nagad', transaction_id: `NG${uniqueId()}` },
    });
    expect(rest.status()).toBe(201);

    const after = await (await recyclerContext.request.get(`/api/v1/recycler/listings?category_id=${categoryId}`)).json();
    expect(after.data.some((l) => l.id === listing.id)).toBe(false);
  });

  test('withdrawing an active listing returns the unsold weight to stock', async () => {
    const before = await availableKg(officerContext);

    const created = await officerContext.request.post('/api/v1/municipal/listings', {
      data: { waste_category_id: categoryId, quantity_kg: 2, price_per_kg: 20, title: `Withdraw ${uniqueId()}` },
    });
    expect(created.status()).toBe(201);
    const listing = await created.json();

    const withdraw = await officerContext.request.post(`/api/v1/municipal/listings/${listing.id}/withdraw`);
    expect(withdraw.status()).toBe(200);
    expect(await availableKg(officerContext)).toBeCloseTo(before, 2);
  });

  test('recycler purchase history lists the purchases with totals and status', async () => {
    const { data } = await (await recyclerContext.request.get('/api/v1/recycler/purchases')).json();
    expect(data.length).toBeGreaterThanOrEqual(2);
    expect(data[0].total_price).toBeGreaterThan(0);
    expect(data[0].status).toBe('pending');
    expect(['bkash', 'nagad']).toContain(data[0].payment_method);
  });

  test('municipal officer can confirm and reject pending manual payments via UI and API', async () => {
    // Create a fresh listing for UI 2-step Buy modal + municipal verification
    const title = `ManualPay ${uniqueId()}`;
    const created = await officerContext.request.post('/api/v1/municipal/listings', {
      data: { waste_category_id: categoryId, quantity_kg: 5, price_per_kg: 30, title },
    });
    expect(created.status()).toBe(201);
    const listing = await created.json();

    // Recycler uses the 2-step Buy modal on /recycler/
    const rPage = await recyclerContext.newPage();
    await rPage.goto('/recycler/');
    const row = rPage.locator('.item-card', { hasText: title });
    await expect(row).toBeVisible();
    await row.locator('button[data-buy-open]').click();

    await expect(rPage.locator('#buy-modal')).toBeVisible();
    await rPage.locator('#buy-qty').fill('2');
    await expect(rPage.locator('#buy-total')).toContainText('BDT 60.00');
    await rPage.locator('#buy-next').click();

    await rPage.locator('input[name="payment_method"][value="nagad"]').check();
    const txId = `NGD${uniqueId()}`;
    await rPage.locator('#buy-tx-id').fill(txId);
    await rPage.locator('#buy-submit').click();

    await expect(rPage.locator('#buy-modal')).toBeHidden();
    await expect(rPage.locator('#alert')).toContainText('Pending verification');
    await rPage.close();

    // Municipal officer sees it in Payment Verifications and confirms it
    const mPage = await officerContext.newPage();
    await mPage.goto('/municipal/');
    const vRow = mPage.locator('#verifications .item-card', { hasText: txId });
    await expect(vRow).toBeVisible();
    await vRow.locator('button[data-verify-action="confirm"]').click();
    await expect(vRow).toContainText('Confirmed');
    await mPage.close();

    // Also test reject restores stock via API
    const rejectPurchase = await recyclerContext.request.post(`/api/v1/recycler/listings/${listing.id}/purchase`, {
      data: { quantity_kg: 3, payment_method: 'bkash', transaction_id: `REJ${uniqueId()}` },
    });
    expect(rejectPurchase.status()).toBe(201);
    const rejBody = await rejectPurchase.json();

    const rejected = await officerContext.request.post(`/api/v1/municipal/purchases/${rejBody.id}/verify`, {
      data: { action: 'reject' },
    });
    expect(rejected.status()).toBe(200);
    expect((await rejected.json()).status).toBe('rejected');

    // Listing should be active again with 3 kg remaining
    const browseAfter = await (await recyclerContext.request.get(`/api/v1/recycler/listings?category_id=${categoryId}`)).json();
    const restored = browseAfter.data.find((l) => l.id === listing.id);
    expect(restored).toBeTruthy();
    expect(restored.remaining_kg).toBeCloseTo(3, 2);
  });

  test('a household cannot open the recycler marketplace API', async () => {
    const response = await householdContext.request.get('/api/v1/recycler/listings');
    expect(response.status()).toBe(403);
  });
});
