const { test, expect } = require('@playwright/test');
const { dhakaDate, formatDhakaDateTime } = require('../src/lib/time');
const {
  uniqueId,
  openContext,
  registerUser,
  submitPickup,
  firstCategoryId,
} = require('./helpers');

// The status badge that sits at the top of a request's detail card.
const statusBadge = (page) => page.locator('.detail-layout .card').first().locator('.badge');

test.describe('district isolation and access', () => {
  test('a collector sees open requests only in their own district', async ({ browser }) => {
    const address = `Road ${uniqueId()}, Dhanmondi`;

    const household = await openContext(browser);
    await registerUser(household, { role: 'household', name: 'Dhaka Household', district: 'Dhaka' });
    const pickup = await submitPickup(household, { address });

    const dhakaCollector = await openContext(browser);
    await registerUser(dhakaCollector, { role: 'collector', name: 'Dhaka Collector', district: 'Dhaka' });
    const dhakaPage = await dhakaCollector.newPage();
    await dhakaPage.goto('/collector/?tab=open');
    await expect(dhakaPage.getByText(address)).toBeVisible();

    const sylhetCollector = await openContext(browser);
    await registerUser(sylhetCollector, { role: 'collector', name: 'Sylhet Collector', district: 'Sylhet' });
    const sylhetPage = await sylhetCollector.newPage();
    await sylhetPage.goto('/collector/?tab=open');
    await expect(sylhetPage.locator('#list .table-wrap, #list .empty')).toBeVisible();
    await expect(sylhetPage.getByText(address)).toHaveCount(0);

    // Opening the request directly is refused as well.
    await sylhetPage.goto(`/collector/detail.html?id=${pickup.id}`);
    await expect(sylhetPage.getByRole('alert')).toContainText('Request not found.');
  });

  test('a household cannot open another household’s request', async ({ browser }) => {
    const owner = await openContext(browser);
    await registerUser(owner, { role: 'household', name: 'Owner', district: 'Dhaka' });
    const pickup = await submitPickup(owner, { address: `Private ${uniqueId()}` });

    const stranger = await openContext(browser);
    await registerUser(stranger, { role: 'household', name: 'Stranger', district: 'Dhaka' });
    const response = await stranger.request.get(`/api/v1/pickup-requests/${pickup.id}`);
    expect(response.status()).toBe(404);
  });

  test('a household is redirected away from the admin area', async ({ browser }) => {
    const household = await openContext(browser);
    await registerUser(household, { role: 'household', name: 'Not Admin', district: 'Dhaka' });
    const page = await household.newPage();
    await page.goto('/admin/');
    await expect(page).toHaveURL(/\/household\/$/);
  });

  test('a pickup date outside the 30-day window is rejected by the API', async ({ browser }) => {
    const household = await openContext(browser);
    await registerUser(household, { role: 'household', name: 'Date Check', district: 'Dhaka' });
    const response = await household.request.post('/api/v1/pickup-requests', {
      data: {
        waste_category_id: await firstCategoryId(household.request),
        pickup_address: 'Somewhere',
        estimated_quantity_kg: 2,
        preferred_pickup_date: dhakaDate(60),
      },
    });
    expect(response.status()).toBe(422);
    expect((await response.json()).errors.preferred_pickup_date).toBeDefined();
  });
});

test.describe('collector workflow', () => {
  // Each step is a round trip to Neon, so the multi-step flows need more than the default 30s.
  test.setTimeout(120_000);

  test('collector accepts, schedules, collects and completes a request', async ({ browser }) => {
    const address = `Lane ${uniqueId()}, Mirpur`;

    const household = await openContext(browser);
    await registerUser(household, { role: 'household', name: 'Lifecycle Household', district: 'Dhaka' });
    const pickup = await submitPickup(household, { address, quantity: 8 });

    const collector = await openContext(browser);
    await registerUser(collector, { role: 'collector', name: 'Lifecycle Collector', district: 'Dhaka' });
    const page = await collector.newPage();
    await page.goto(`/collector/detail.html?id=${pickup.id}`);

    await page.getByRole('button', { name: 'Accept request' }).click();
    await expect(statusBadge(page)).toHaveText('Accepted');

    await page.fill('input[name="scheduled_at"]', `${dhakaDate(2)}T10:00`);
    await page.getByRole('button', { name: 'Schedule pickup' }).click();
    await expect(statusBadge(page)).toHaveText('Pickup scheduled');

    await page.getByRole('button', { name: 'Start pickup' }).click();
    await expect(statusBadge(page)).toHaveText('In progress');

    await page.fill('input[name="actual_quantity_kg"]', '7.5');
    await page.getByRole('button', { name: 'Record collection' }).click();
    await expect(statusBadge(page)).toHaveText('Collected');
    await expect(page.locator('a[href="/collector/earnings.html"]').first()).toBeVisible();

    // Direct verify/complete by collector is refused (403); officer verifies delivery batches.
    const verifyRes = await collector.request.post(`/api/v1/pickup-requests/${pickup.id}/verify`);
    expect(verifyRes.status()).toBe(403);

    // The household sees the collected status and actual weight.
    const householdPage = await household.newPage();
    await householdPage.goto(`/household/detail.html?id=${pickup.id}`);
    await expect(statusBadge(householdPage)).toHaveText('Collected');
    await expect(householdPage.getByText('7.5 kg')).toBeVisible();
  });

  test('a declining collector stops seeing the request; others in the district still do', async ({ browser }) => {
    const address = `Gate ${uniqueId()}, Uttara`;

    const household = await openContext(browser);
    await registerUser(household, { role: 'household', name: 'Decline Household', district: 'Dhaka' });
    const pickup = await submitPickup(household, { address });

    const decliner = await openContext(browser);
    await registerUser(decliner, { role: 'collector', name: 'Decliner', district: 'Dhaka' });
    const declinerPage = await decliner.newPage();
    await declinerPage.goto(`/collector/detail.html?id=${pickup.id}`);
    await declinerPage.getByRole('button', { name: 'Decline' }).click();
    await declinerPage.getByRole('button', { name: 'Confirm' }).click();
    await expect(statusBadge(declinerPage)).toHaveText('Requested');

    await declinerPage.goto('/collector/?tab=open');
    await expect(declinerPage.locator('#list .table-wrap, #list .empty')).toBeVisible();
    await expect(declinerPage.getByText(address)).toHaveCount(0);

    const other = await openContext(browser);
    await registerUser(other, { role: 'collector', name: 'Other Collector', district: 'Dhaka' });
    const otherPage = await other.newPage();
    await otherPage.goto('/collector/?tab=open');
    await expect(otherPage.getByText(address)).toBeVisible();
  });

  test('a collector cannot accept a request twice', async ({ browser }) => {
    const household = await openContext(browser);
    await registerUser(household, { role: 'household', name: 'Race Household', district: 'Dhaka' });
    const pickup = await submitPickup(household, { address: `Race ${uniqueId()}` });

    const first = await openContext(browser);
    await registerUser(first, { role: 'collector', name: 'First', district: 'Dhaka' });
    const second = await openContext(browser);
    await registerUser(second, { role: 'collector', name: 'Second', district: 'Dhaka' });

    const accepted = await first.request.post(`/api/v1/pickup-requests/${pickup.id}/accept`);
    expect(accepted.status()).toBe(200);

    const rejected = await second.request.post(`/api/v1/pickup-requests/${pickup.id}/accept`);
    expect(rejected.status()).toBe(422);
    expect((await rejected.json()).message).toContain('already been accepted');
  });

  test('a household can cancel a request that no collector has accepted', async ({ browser }) => {
    const household = await openContext(browser);
    await registerUser(household, { role: 'household', name: 'Cancel Household', district: 'Dhaka' });
    const pickup = await submitPickup(household, { address: `Cancel ${uniqueId()}` });

    const page = await household.newPage();
    await page.goto(`/household/detail.html?id=${pickup.id}`);
    await page.getByRole('button', { name: 'Cancel request' }).click();
    await page.getByRole('button', { name: 'Confirm' }).click();
    await expect(statusBadge(page)).toHaveText('Cancelled');
  });

  test('household sees the scheduled pickup date and time across list, detail, and inbox', async ({ browser }) => {
    const address = `Sched ${uniqueId()}, Banani`;
    const futureDay = dhakaDate(2);
    const expectedText = formatDhakaDateTime(`${futureDay}T10:30:00+06:00`);

    const household = await openContext(browser);
    await registerUser(household, { role: 'household', name: 'Schedule Household', district: 'Dhaka' });
    const pickup = await submitPickup(household, { address });

    const collector = await openContext(browser);
    await registerUser(collector, { role: 'collector', name: 'Schedule Collector', district: 'Dhaka' });
    const collectorPage = await collector.newPage();
    await collectorPage.goto(`/collector/detail.html?id=${pickup.id}`);
    await collectorPage.getByRole('button', { name: 'Accept request' }).click();
    await expect(statusBadge(collectorPage)).toHaveText('Accepted');

    await collectorPage.fill('input[name="scheduled_at"]', `${futureDay}T10:30`);
    await collectorPage.getByRole('button', { name: 'Schedule pickup' }).click();
    await expect(statusBadge(collectorPage)).toHaveText('Pickup scheduled');

    const householdPage = await household.newPage();
    await householdPage.goto('/household/');
    await expect(householdPage.locator('.item-card', { hasText: address })).toContainText(expectedText);

    await householdPage.goto(`/household/detail.html?id=${pickup.id}`);
    await expect(householdPage.locator('.alert-info')).toContainText(expectedText);
    await expect(householdPage.locator('.timeline')).toContainText(`For ${expectedText}`);

    await householdPage.goto('/inbox.html');
    await expect(householdPage.locator('#notifications')).toContainText(`scheduled for ${expectedText}`);
  });
});
