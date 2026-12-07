require('dotenv').config();
const { test, expect } = require('@playwright/test');
const { openContext, registerUser, lookupDistrictId } = require('./helpers');

const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const describeUi = ADMIN_EMAIL && ADMIN_PASSWORD ? test.describe : test.describe.skip;

test.describe('AI per-user API rate limiting', () => {
  test('POST /api/v1/ai/classify enforces 10/hour per user without locking out other users', async ({ browser }) => {
    const userA = await openContext(browser);
    await registerUser(userA, { role: 'household', name: 'Rate User A', district: 'Dhaka' });

    const userB = await openContext(browser);
    await registerUser(userB, { role: 'household', name: 'Rate User B', district: 'Dhaka' });

    for (let i = 0; i < 10; i += 1) {
      const res = await userA.request.post('/api/v1/ai/classify', { data: {} });
      expect(res.status()).toBe(400);
      expect(res.headers()['x-ratelimit-limit']).toBe('10');
      expect(res.headers()['x-ratelimit-remaining']).toBe(String(9 - i));
    }

    const blocked = await userA.request.post('/api/v1/ai/classify', { data: {} });
    expect(blocked.status()).toBe(429);
    expect(Number(blocked.headers()['retry-after'])).toBeGreaterThan(0);
    const blockedBody = await blocked.json();
    expect(blockedBody.ok).toBe(false);
    expect(blockedBody.message).toMatch(/limit reached/i);

    // User B still has a fresh independent quota
    const userBRes = await userB.request.post('/api/v1/ai/classify', { data: {} });
    expect(userBRes.status()).toBe(400);
    expect(userBRes.headers()['x-ratelimit-remaining']).toBe('9');

    await userA.close();
    await userB.close();
  });
});

describeUi('on-demand AI triggers & loaders for recycler and municipal officer', () => {
  test.setTimeout(90_000);

  let adminContext;
  let recyclerContext;
  let officerContext;

  test.beforeAll(async ({ browser }) => {
    adminContext = await openContext(browser);
    const login = await adminContext.request.post('/api/v1/auth/login', {
      data: { login: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    });
    expect(login.status(), await login.text()).toBe(200);

    const districtId = await lookupDistrictId(adminContext.request, 'Dhaka');

    recyclerContext = await openContext(browser);
    await registerUser(recyclerContext, { role: 'household', name: 'OnDemand Recycler', district: 'Dhaka' });
    const recycler = await (await recyclerContext.request.get('/api/v1/auth/me')).json();
    const promoteRecycler = await adminContext.request.patch(`/api/v1/admin/users/${recycler.id}`, {
      data: { role: 'recycler', district_id: districtId, is_active: true },
    });
    expect(promoteRecycler.status()).toBe(200);

    officerContext = await openContext(browser);
    await registerUser(officerContext, { role: 'household', name: 'OnDemand Officer', district: 'Dhaka' });
    const officer = await (await officerContext.request.get('/api/v1/auth/me')).json();
    const promoteOfficer = await adminContext.request.patch(`/api/v1/admin/users/${officer.id}`, {
      data: { role: 'municipal_officer', district_id: districtId, is_active: true },
    });
    expect(promoteOfficer.status()).toBe(200);
  });

  test.afterAll(async () => {
    await Promise.all([adminContext, recyclerContext, officerContext].map((c) => c?.close()));
  });

  test('recycler marketplace waits for Get AI Recommendations click, shows loader, and handles 429', async () => {
    const page = await recyclerContext.newPage();
    const gates = [];
    let recsCalls = 0;

    await page.route('**/api/v1/ai/recommendations', async (route) => {
      recsCalls += 1;
      let release;
      const wait = new Promise((resolve) => { release = resolve; });
      gates.push(release);
      const outcome = await wait;
      try {
        await route.fulfill({
          status: outcome.status,
          contentType: 'application/json',
          body: JSON.stringify(outcome.body),
        });
      } catch {
        // Ignore if page closed before fulfillment.
      }
    });

    await page.goto('/recycler/');
    await expect(page.locator('#list .table-wrap, #list .empty')).toBeVisible();
    await expect(page.locator('#ai-recs-btn')).toBeVisible();
    await expect(page.locator('#ai-recs-btn')).toBeEnabled();
    await expect(page.locator('#ai-recs-spinner')).toBeHidden();
    expect(recsCalls).toBe(0);

    await page.click('#ai-recs-btn');
    await expect.poll(() => recsCalls).toBe(1);
    await expect(page.locator('#ai-recs-btn')).toBeDisabled();
    await expect(page.locator('#ai-recs-spinner')).toBeVisible();
    await expect(page.locator('#ai-recs-out .ai-status-row.is-loading')).toBeVisible();

    gates[0]({
      status: 200,
      body: {
        ok: true,
        data: {
          recommendations: [{ listing_id: 1, title: 'Clean PET Bottles', reason: 'Matches your district.' }],
        },
      },
    });

    await expect(page.locator('#ai-recs-out')).toContainText('Clean PET Bottles');
    await expect(page.locator('#ai-recs-btn')).toBeEnabled();
    await expect(page.locator('#ai-recs-spinner')).toBeHidden();
    await expect(page.locator('#ai-recs-btn-label')).toHaveText('Refresh Recommendations');

    await page.click('#ai-recs-btn');
    await expect.poll(() => recsCalls).toBe(2);
    gates[1]({
      status: 429,
      body: { ok: false, message: 'AI recommendation limit reached (10 per hour).' },
    });

    await expect(page.locator('#ai-recs-out .ai-status-row.is-error')).toContainText('10 per hour');
    await expect(page.locator('#ai-recs-btn')).toBeEnabled();
    await page.close();
  });

  test('municipal forecast button disables with loader while pending and handles 429', async () => {
    const page = await officerContext.newPage();
    const gates = [];
    let forecastCalls = 0;

    await page.route('**/api/v1/ai/forecast', async (route) => {
      forecastCalls += 1;
      let release;
      const wait = new Promise((resolve) => { release = resolve; });
      gates.push(release);
      const outcome = await wait;
      try {
        await route.fulfill({
          status: outcome.status,
          contentType: 'application/json',
          body: JSON.stringify(outcome.body),
        });
      } catch {
        // Ignore if page closed before fulfillment.
      }
    });

    await page.goto('/municipal/');
    await expect(page.locator('#stats .card').first()).toBeVisible();
    await expect(page.locator('#ai-forecast-btn')).toBeVisible();
    await expect(page.locator('#ai-forecast-btn')).toBeEnabled();
    await expect(page.locator('#ai-forecast-spinner')).toBeHidden();
    expect(forecastCalls).toBe(0);

    await page.click('#ai-forecast-btn');
    await expect.poll(() => forecastCalls).toBe(1);
    await expect(page.locator('#ai-forecast-btn')).toBeDisabled();
    await expect(page.locator('#ai-forecast-spinner')).toBeVisible();
    await expect(page.locator('#ai-forecast-out .ai-status-row.is-loading')).toBeVisible();

    gates[0]({
      status: 200,
      body: {
        ok: true,
        data: {
          summary: 'Steady recyclable demand expected.',
          forecast: [{ category: 'Plastic', predicted_kg: 42, trend: 'up' }],
        },
      },
    });

    await expect(page.locator('#ai-forecast-out')).toContainText('Steady recyclable demand expected.');
    await expect(page.locator('#ai-forecast-out table')).toContainText('Plastic');
    await expect(page.locator('#ai-forecast-btn')).toBeEnabled();
    await expect(page.locator('#ai-forecast-spinner')).toBeHidden();
    await expect(page.locator('#ai-forecast-btn-label')).toHaveText('Regenerate Forecast');

    await page.click('#ai-forecast-btn');
    await expect.poll(() => forecastCalls).toBe(2);
    gates[1]({
      status: 429,
      body: { ok: false, message: 'AI forecast limit reached (10 per hour).' },
    });

    await expect(page.locator('#ai-forecast-out .ai-status-row.is-error')).toContainText('10 per hour');
    await expect(page.locator('#ai-forecast-btn')).toBeEnabled();
    await page.close();
  });
});
