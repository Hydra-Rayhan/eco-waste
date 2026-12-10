require('dotenv').config();
const { test, expect } = require('@playwright/test');
const { dhakaDate } = require('../src/lib/time');
const { openContext, registerUser, submitPickup, uniqueId, lookupDistrictId, firstCategoryId } = require('./helpers');

const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const describeFeatures = ADMIN_EMAIL && ADMIN_PASSWORD ? test.describe.serial : test.describe.skip;

// A valid 1x1 PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

async function currentUser(context) {
  const response = await context.request.get('/api/v1/auth/me');
  return response.json();
}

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

describeFeatures('image upload, reports, notifications and activity', () => {
  let adminContext;
  let officerContext;
  let householdContext;
  let categoryId;
  const kg = 5;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(120_000);

    adminContext = await openContext(browser);
    const login = await adminContext.request.post('/api/v1/auth/login', {
      data: { login: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    });
    expect(login.status(), await login.text()).toBe(200);
    const districtId = await lookupDistrictId(adminContext.request, 'Dhaka');
    categoryId = await firstCategoryId(adminContext.request);

    officerContext = await openContext(browser);
    await registerUser(officerContext, { role: 'household', name: 'Feature Officer', district: 'Dhaka' });
    const officer = await currentUser(officerContext);
    const change = await adminContext.request.patch(`/api/v1/admin/users/${officer.id}`, {
      data: { role: 'municipal_officer', district_id: districtId, is_active: true },
    });
    expect(change.status()).toBe(200);

    householdContext = await openContext(browser);
    await registerUser(householdContext, { role: 'household', name: 'Feature Household', district: 'Dhaka' });
    const pickup = await submitPickup(householdContext, { address: `Lane ${uniqueId()}`, quantity: kg, date: dhakaDate(1) });

    const collectorContext = await openContext(browser);
    await registerUser(collectorContext, { role: 'collector', name: 'Feature Collector', district: 'Dhaka' });
    await completePickup(collectorContext, officerContext, pickup.id, kg);
    await collectorContext.close();
  });

  test.afterAll(async () => {
    await Promise.all([adminContext, officerContext, householdContext].map((c) => c?.close()));
  });

  test('officer uploads a photo to Blob and the URL is stored on a listing', async () => {
    const upload = await officerContext.request.post('/api/v1/uploads/image', {
      headers: { 'Content-Type': 'image/png' },
      data: PNG,
    });
    expect(upload.status(), await upload.text()).toBe(201);
    const { url } = await upload.json();
    // The stored URL is the authenticated media route; the bytes come back as the same PNG.
    expect(url).toMatch(/^\/api\/v1\/uploads\/media\?p=listings%2F/);
    const served = await officerContext.request.get(url);
    expect(served.status()).toBe(200);
    expect(served.headers()['content-type']).toBe('image/png');

    const listing = await officerContext.request.post('/api/v1/municipal/listings', {
      data: {
        waste_category_id: categoryId,
        quantity_kg: 1,
        price_per_kg: 30,
        title: `Photo lot ${uniqueId()}`,
        image_url: url,
      },
    });
    expect(listing.status(), await listing.text()).toBe(201);
    expect((await listing.json()).image_url).toBe(url);
  });

  test('upload rejects a file whose content is not the declared image type', async () => {
    const response = await officerContext.request.post('/api/v1/uploads/image', {
      headers: { 'Content-Type': 'image/png' },
      data: Buffer.from('this is plain text, not an image'),
    });
    expect(response.status()).toBe(422);
  });

  test('upload is refused for a collector and allowed for a household under pickups/', async ({ browser }) => {
    const collectorCtx = await openContext(browser);
    await registerUser(collectorCtx, { role: 'collector', name: 'Upload Collector', district: 'Dhaka' });
    const refused = await collectorCtx.request.post('/api/v1/uploads/image', {
      headers: { 'Content-Type': 'image/png' },
      data: PNG,
    });
    expect(refused.status()).toBe(403);
    await collectorCtx.close();

    const allowed = await householdContext.request.post('/api/v1/uploads/image', {
      headers: { 'Content-Type': 'image/png' },
      data: PNG,
    });
    expect(allowed.status()).toBe(201);
    const { url } = await allowed.json();
    expect(url).toMatch(/^\/api\/v1\/uploads\/media\?p=pickups%2F/);
  });

  test('officer generates a pickups CSV report that opens with the expected header', async () => {
    const created = await officerContext.request.post('/api/v1/reports', { data: { kind: 'pickups' } });
    expect(created.status(), await created.text()).toBe(201);
    const report = await created.json();
    expect(report.row_count).toBeGreaterThan(0);

    const listed = await (await officerContext.request.get('/api/v1/reports')).json();
    expect(listed.data.some((r) => r.url === report.url)).toBe(true);

    // Reports are private blobs, so they download through the signed-in route.
    const file = await officerContext.request.get(report.url);
    expect(file.status()).toBe(200);
    const text = await file.text();
    expect(text.split('\r\n')[0]).toBe(
      'id,status,category,district,household,collector,estimated_kg,actual_kg,preferred_date,created_dhaka',
    );
  });

  test('household is notified when its pickup is completed, and can mark it read', async () => {
    const inbox = await (await householdContext.request.get('/api/v1/inbox/notifications')).json();
    expect(inbox.data.some((n) => n.message.includes('is now completed'))).toBe(true);
    expect(inbox.unread).toBeGreaterThan(0);

    const readAll = await householdContext.request.post('/api/v1/inbox/notifications/read-all');
    expect(readAll.status()).toBe(200);
    const after = await (await householdContext.request.get('/api/v1/inbox/notifications')).json();
    expect(after.unread).toBe(0);
  });

  test('household activity history records the submission and the completion', async () => {
    const { data } = await (await householdContext.request.get('/api/v1/inbox/activity')).json();
    const actions = data.map((a) => a.action);
    expect(actions).toContain('pickup_submitted');
    expect(actions).toContain('pickup_completed');
  });

  test('officer activity records the listing they created', async () => {
    const { data } = await (await officerContext.request.get('/api/v1/inbox/activity')).json();
    expect(data.some((a) => a.action === 'listing_created')).toBe(true);
  });
});
