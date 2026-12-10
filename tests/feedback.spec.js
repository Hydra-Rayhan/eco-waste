require('dotenv').config();
const { test, expect } = require('@playwright/test');
const { dhakaDate } = require('../src/lib/time');
const { query } = require('../src/db');
const { uniqueId, openContext, registerUser, submitPickup, lookupDistrictId } = require('./helpers');

const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const describeMunicipal = ADMIN_EMAIL && ADMIN_PASSWORD ? test.describe : test.describe.skip;

// Each step is a round trip to Neon, so these flows need more than the default 30s.
test.setTimeout(120_000);

async function step(context, id, action, data) {
  const response = await context.request.post(`/api/v1/pickup-requests/${id}/${action}`, { data });
  expect(response.status(), await response.text()).toBeLessThan(300);
}

/** A household, a collector in the same district, and a pickup taken through to "completed". */
async function completedPickup(browser) {
  const household = await openContext(browser);
  await registerUser(household, { role: 'household', name: 'Feedback Household', district: 'Dhaka' });
  const pickup = await submitPickup(household, { address: `Feedback ${uniqueId()}, Mirpur` });

  const collector = await openContext(browser);
  await registerUser(collector, { role: 'collector', name: 'Feedback Collector', district: 'Dhaka' });
  await step(collector, pickup.id, 'accept');
  await step(collector, pickup.id, 'schedule', { scheduled_at: `${dhakaDate(2)}T10:00` });
  await step(collector, pickup.id, 'start');
  await step(collector, pickup.id, 'collection', { actual_quantity_kg: 4 });
  await query("UPDATE pickup_requests SET status = 'completed', verified_quantity_kg = 4 WHERE id = $1", [pickup.id]);
  return { household, collector, pickup };
}

test.describe('household feedback API', () => {
  test('a household rates a completed pickup; it leaves the eligible list and shows in mine', async ({ browser }) => {
    const { household, pickup } = await completedPickup(browser);

    const before = await (await household.request.get('/api/v1/feedback/eligible')).json();
    const eligible = before.data.find((row) => row.pickup_request_id === pickup.id);
    expect(eligible.collector_name).toBe('Feedback Collector');
    expect(eligible.waste_category_name).toBeTruthy();
    expect(eligible.completed_at).toBeTruthy();

    const post = await household.request.post('/api/v1/feedback', {
      data: { pickup_request_id: pickup.id, rating: 4, comment: 'Pickup was on time.' },
    });
    expect(post.status(), await post.text()).toBe(201);
    expect((await post.json()).data.id).toBeGreaterThan(0);

    const mine = await (await household.request.get('/api/v1/feedback/mine')).json();
    const row = mine.data.find((item) => item.pickup_request_id === pickup.id);
    expect(row).toMatchObject({ rating: 4, comment: 'Pickup was on time.', collector_name: 'Feedback Collector' });

    const after = await (await household.request.get('/api/v1/feedback/eligible')).json();
    expect(after.data.find((item) => item.pickup_request_id === pickup.id)).toBeUndefined();

    // A second rating for the same pickup is a conflict.
    const again = await household.request.post('/api/v1/feedback', {
      data: { pickup_request_id: pickup.id, rating: 5, comment: 'Again.' },
    });
    expect(again.status()).toBe(409);
  });

  test('invalid rating or comment is rejected with 422', async ({ browser }) => {
    const { household, pickup } = await completedPickup(browser);
    const bad = [
      { rating: 0, comment: 'ok' },
      { rating: 6, comment: 'ok' },
      { rating: 3.5, comment: 'ok' },
      { rating: 3, comment: '   ' },
    ];
    for (const body of bad) {
      const response = await household.request.post('/api/v1/feedback', {
        data: { pickup_request_id: pickup.id, ...body },
      });
      expect(response.status(), JSON.stringify(body)).toBe(422);
    }
  });

  test('a pickup that is not completed is rejected with 422', async ({ browser }) => {
    const household = await openContext(browser);
    await registerUser(household, { role: 'household', name: 'Early Household', district: 'Dhaka' });
    const pickup = await submitPickup(household, { address: `Early ${uniqueId()}` });
    const response = await household.request.post('/api/v1/feedback', {
      data: { pickup_request_id: pickup.id, rating: 5, comment: 'Too soon.' },
    });
    expect(response.status()).toBe(422);
    expect((await response.json()).errors.pickup_request_id).toBeDefined();
  });

  test('another household’s pickup is a 404', async ({ browser }) => {
    const { pickup } = await completedPickup(browser);
    const stranger = await openContext(browser);
    await registerUser(stranger, { role: 'household', name: 'Stranger', district: 'Dhaka' });
    const response = await stranger.request.post('/api/v1/feedback', {
      data: { pickup_request_id: pickup.id, rating: 5, comment: 'Not mine.' },
    });
    expect(response.status()).toBe(404);
  });

  test('a collector cannot post feedback', async ({ browser }) => {
    const { collector, pickup } = await completedPickup(browser);
    const response = await collector.request.post('/api/v1/feedback', {
      data: { pickup_request_id: pickup.id, rating: 5, comment: 'Self praise.' },
    });
    expect(response.status()).toBe(403);
  });
});

test.describe('household feedback page', () => {
  test('Give feedback: a household rates a completed pickup from the page', async ({ browser }) => {
    const { household } = await completedPickup(browser);
    const page = await household.newPage();
    await page.goto('/household/feedback.html');

    await page.getByLabel('Pickup').selectOption({ index: 1 });
    await page.getByLabel('4 stars').check();
    await page.getByLabel('Your feedback').fill('Easy to book.');
    await page.getByRole('button', { name: 'Send feedback' }).click();

    await expect(page.getByText('Easy to book.')).toBeVisible();
  });
});

test.describe('household feedback review focus', () => {
  test('a scheduled pickup cannot be rated (422)', async ({ browser }) => {
    const household = await openContext(browser);
    await registerUser(household, { role: 'household', name: 'Scheduled Household', district: 'Dhaka' });
    const pickup = await submitPickup(household, { address: `Scheduled ${uniqueId()}, Mirpur` });
    const collector = await openContext(browser);
    await registerUser(collector, { role: 'collector', name: 'Scheduled Collector', district: 'Dhaka' });
    await step(collector, pickup.id, 'accept');
    await step(collector, pickup.id, 'schedule', { scheduled_at: `${dhakaDate(2)}T10:00` });

    const response = await household.request.post('/api/v1/feedback', {
      data: { pickup_request_id: pickup.id, rating: 5, comment: 'Not done yet.' },
    });
    expect(response.status(), await response.text()).toBe(422);
    const stored = await query('SELECT 1 FROM feedback WHERE pickup_request_id = $1', [pickup.id]);
    expect(stored.rows).toHaveLength(0);
  });

  test('rating another household’s completed pickup is a 404 and stores nothing', async ({ browser }) => {
    const { household, pickup } = await completedPickup(browser);
    const stranger = await openContext(browser);
    await registerUser(stranger, { role: 'household', name: 'Stranger Two', district: 'Dhaka' });
    const response = await stranger.request.post('/api/v1/feedback', {
      data: { pickup_request_id: pickup.id, rating: 1, comment: 'Not mine.' },
    });
    expect(response.status(), await response.text()).toBe(404);

    const stored = await query('SELECT 1 FROM feedback WHERE pickup_request_id = $1', [pickup.id]);
    expect(stored.rows).toHaveLength(0);
    const mine = await (await household.request.get('/api/v1/feedback/mine')).json();
    expect(mine.data.find((row) => row.pickup_request_id === pickup.id)).toBeUndefined();
  });

  test('a second rating of the same pickup is a 409 and the first row is unchanged', async ({ browser }) => {
    const { household, pickup } = await completedPickup(browser);
    const first = await household.request.post('/api/v1/feedback', {
      data: { pickup_request_id: pickup.id, rating: 4, comment: 'First word.' },
    });
    expect(first.status(), await first.text()).toBe(201);

    const second = await household.request.post('/api/v1/feedback', {
      data: { pickup_request_id: pickup.id, rating: 1, comment: 'Second word.' },
    });
    expect(second.status(), await second.text()).toBe(409);

    const stored = await query('SELECT rating, comment FROM feedback WHERE pickup_request_id = $1', [pickup.id]);
    expect(stored.rows).toEqual([{ rating: 4, comment: 'First word.' }]);
  });

  test('a completed pickup with no collector is a 422', async ({ browser }) => {
    const { household, pickup } = await completedPickup(browser);
    // The normal flow always assigns a collector, so clear it directly.
    await query('UPDATE pickup_requests SET collector_id = NULL WHERE id = $1', [pickup.id]);

    const response = await household.request.post('/api/v1/feedback', {
      data: { pickup_request_id: pickup.id, rating: 3, comment: 'Who came?' },
    });
    expect(response.status(), await response.text()).toBe(422);
    const stored = await query('SELECT 1 FROM feedback WHERE pickup_request_id = $1', [pickup.id]);
    expect(stored.rows).toHaveLength(0);
  });
});

/** Registers a user, then has the admin API make them a municipal officer of the named district. */
async function officerIn(browser, adminContext, districtName) {
  const context = await openContext(browser);
  await registerUser(context, { role: 'household', name: `Feedback Officer ${districtName}`, district: districtName });
  const me = await (await context.request.get('/api/v1/auth/me')).json();
  const change = await adminContext.request.patch(`/api/v1/admin/users/${me.id}`, {
    data: { role: 'municipal_officer', district_id: await lookupDistrictId(adminContext.request, districtName), is_active: true },
  });
  expect(change.status(), await change.text()).toBe(200);
  return context;
}

describeMunicipal('municipal feedback API', () => {
  test('an officer sees only their own district, can filter by rating, and rejects a bad rating', async ({ browser }) => {
    const adminContext = await openContext(browser);
    const login = await adminContext.request.post('/api/v1/auth/login', {
      data: { login: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    });
    expect(login.status(), await login.text()).toBe(200);

    const { household, pickup } = await completedPickup(browser);
    const post = await household.request.post('/api/v1/feedback', {
      data: { pickup_request_id: pickup.id, rating: 2, comment: 'Late pickup.' },
    });
    expect(post.status(), await post.text()).toBe(201);

    const officerA = await officerIn(browser, adminContext, 'Dhaka');
    const officerB = await officerIn(browser, adminContext, 'Gazipur');

    const all = await officerA.request.get('/api/v1/municipal/feedback');
    expect(all.status(), await all.text()).toBe(200);
    const body = await all.json();
    expect(body.data.find((row) => row.pickup_request_id === pickup.id)).toMatchObject({
      rating: 2,
      comment: 'Late pickup.',
      collector_name: 'Feedback Collector',
      household_name: 'Feedback Household',
    });
    expect(body.total).toBe(body.data.length);
    expect(typeof body.average_rating).toBe('number');

    const twos = await (await officerA.request.get('/api/v1/municipal/feedback?rating=2')).json();
    expect(twos.data.some((row) => row.pickup_request_id === pickup.id)).toBe(true);
    expect(twos.data.every((row) => row.rating === 2)).toBe(true);
    expect(twos.average_rating).toBe(2);

    const fives = await (await officerA.request.get('/api/v1/municipal/feedback?rating=5')).json();
    expect(fives.data.find((row) => row.pickup_request_id === pickup.id)).toBeUndefined();

    const empty = await (await officerA.request.get('/api/v1/municipal/feedback?rating=')).json();
    expect(empty.data.some((row) => row.pickup_request_id === pickup.id)).toBe(true);

    for (const bad of ['0', '6', 'abc', '2.5']) {
      const response = await officerA.request.get(`/api/v1/municipal/feedback?rating=${bad}`);
      expect(response.status(), bad).toBe(422);
      const errorBody = await response.json();
      expect(Array.isArray(errorBody.errors.rating), bad).toBe(true);
    }

    const other = await (await officerB.request.get('/api/v1/municipal/feedback')).json();
    expect(other.data.find((row) => row.pickup_request_id === pickup.id)).toBeUndefined();
  });
});

describeMunicipal('municipal feedback page', () => {
  test('municipal sees Collector feedback and can filter by rating', async ({ browser }) => {
    const adminContext = await openContext(browser);
    const login = await adminContext.request.post('/api/v1/auth/login', {
      data: { login: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    });
    expect(login.status(), await login.text()).toBe(200);

    const { household, pickup } = await completedPickup(browser);
    const post = await household.request.post('/api/v1/feedback', {
      data: { pickup_request_id: pickup.id, rating: 2, comment: 'Late pickup.' },
    });
    expect(post.status(), await post.text()).toBe(201);

    const officer = await officerIn(browser, adminContext, 'Dhaka');
    const page = await officer.newPage();
    await page.goto('/municipal/feedback.html');

    // Earlier runs leave identical rows behind, so match the first one.
    await expect(page.getByText('Late pickup.').first()).toBeVisible();

    await page.getByLabel('Filter by rating').selectOption('5');
    await expect(page.getByText('Late pickup.')).toHaveCount(0);
  });
});

describeMunicipal('municipal feedback district scoping page', () => {
  test('an officer in another district sees "No feedback yet." for district A feedback', async ({ browser }) => {
    const adminContext = await openContext(browser);
    const login = await adminContext.request.post('/api/v1/auth/login', {
      data: { login: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    });
    expect(login.status(), await login.text()).toBe(200);

    const { household, pickup } = await completedPickup(browser);
    const post = await household.request.post('/api/v1/feedback', {
      data: { pickup_request_id: pickup.id, rating: 2, comment: 'Dhaka only.' },
    });
    expect(post.status(), await post.text()).toBe(201);

    const officerB = await officerIn(browser, adminContext, 'Gazipur');
    const page = await officerB.newPage();
    await page.goto('/municipal/feedback.html');
    await expect(page.getByText('No feedback yet.')).toBeVisible();
    await expect(page.getByText('Dhaka only.')).toHaveCount(0);
  });
});
