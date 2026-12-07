require('dotenv').config();
const { test, expect } = require('@playwright/test');
const { openContext, registerUser, lookupDistrictId } = require('./helpers');

const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const describeAllRoles = ADMIN_EMAIL && ADMIN_PASSWORD ? test.describe : test.describe.skip;

test.describe('AI Chatbot API & Floating Chat Head', () => {
  test.setTimeout(90_000);

  test('POST /api/v1/ai/chat requires auth, validates input, and enforces 20/hour per-user limit', async ({ browser, request }) => {
    const unauth = await request.post('/api/v1/ai/chat', { data: { message: 'Hello' } });
    expect(unauth.status()).toBe(401);

    const userA = await openContext(browser);
    await registerUser(userA, { role: 'household', name: 'Chat Limit A', district: 'Dhaka' });

    const userB = await openContext(browser);
    await registerUser(userB, { role: 'household', name: 'Chat Limit B', district: 'Dhaka' });

    for (let i = 0; i < 20; i += 1) {
      const res = await userA.request.post('/api/v1/ai/chat', { data: { message: '   ' } });
      expect(res.status()).toBe(422);
      expect(res.headers()['x-ratelimit-limit']).toBe('20');
      expect(res.headers()['x-ratelimit-remaining']).toBe(String(19 - i));
    }

    const blocked = await userA.request.post('/api/v1/ai/chat', { data: { message: 'Hello?' } });
    expect(blocked.status()).toBe(429);
    expect(Number(blocked.headers()['retry-after'])).toBeGreaterThan(0);
    const blockedBody = await blocked.json();
    expect(blockedBody.ok).toBe(false);
    expect(blockedBody.message).toMatch(/limit reached/i);

    const userBRes = await userB.request.post('/api/v1/ai/chat', { data: { message: '   ' } });
    expect(userBRes.status()).toBe(422);
    expect(userBRes.headers()['x-ratelimit-remaining']).toBe('19');

    await userA.close();
    await userB.close();
  });

  test('public landing page does not mount the signed-in Chat Head', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Turn Waste Into Worth.' })).toBeVisible();
    await expect(page.locator('.chathead')).toHaveCount(0);
  });

  test('household Chat Head supports drag, edge-snap, threads, cross-page history, 429 handling, and dismiss/restore', async ({ browser }) => {
    const context = await openContext(browser);
    await registerUser(context, { role: 'household', name: 'Chathead Household', district: 'Dhaka' });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await page.setViewportSize({ width: 1280, height: 800 });

    const gates = [];
    let chatCalls = 0;
    await page.route('**/api/v1/ai/chat', async (route) => {
      chatCalls += 1;
      let release;
      const wait = new Promise((resolve) => { release = resolve; });
      gates.push(release);
      const outcome = await wait;
      await route.fulfill({
        status: outcome.status,
        contentType: 'application/json',
        body: JSON.stringify(outcome.body),
      });
    });

    await page.goto('/household/');
    const mainBtn = page.locator('#chathead-main-btn');
    const panel = page.locator('#chathead-panel');
    await expect(mainBtn).toBeVisible();
    await expect(mainBtn.locator('img.chathead-avatar-img')).toHaveAttribute('src', '/images/ecowaste-ai-avatar.jpg');
    await expect.poll(() => mainBtn.locator('img.chathead-avatar-img').evaluate((img) => img.complete && img.naturalWidth > 0)).toBe(true);
    await expect(panel).toBeHidden();
    expect(chatCalls).toBe(0);

    // Drag collapsed Chat Head toward center -> dismiss zone activates; release -> stays visible on edge
    const startBox = await mainBtn.boundingBox();
    await page.mouse.move(startBox.x + startBox.width / 2, startBox.y + startBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(640, 380, { steps: 8 });
    await expect(page.locator('#chathead-del')).toHaveClass(/on/);
    await page.mouse.up();
    await expect(page.locator('#chathead-del')).not.toHaveClass(/on/);
    await expect(mainBtn).toBeVisible();
    await expect(panel).toBeHidden();
    expect(chatCalls).toBe(0);

    // Wait for spring animation to settle, then click to expand
    await expect(page.locator('body')).not.toHaveClass(/chathead-flying/);
    await mainBtn.click();
    await expect(panel).toBeVisible();
    await expect(panel.locator('.chathead-header-avatar')).toBeVisible();
    await expect(page.locator('#chathead-veil')).toBeVisible();
    await expect(page.locator('.chathead-role-pill')).toHaveText('Household');
    await expect(page.locator('[data-chip]').first()).toBeVisible();

    // Click starter chip -> typing spinner visible while request #1 is pending
    await page.locator('[data-chip]').first().click();
    await expect.poll(() => chatCalls).toBe(1);
    await expect(page.locator('#chathead-send-btn')).toBeDisabled();
    await expect(page.locator('.chathead-msg--typing progress.ai-spinner')).toBeVisible();

    gates[0]({
      status: 200,
      body: { ok: true, data: { reply: 'Rinse plastic bottles before submitting a pickup request.', role: 'household' } },
    });

    await expect(page.locator('.chathead-msg--typing')).toHaveCount(0);
    await expect(page.locator('#chathead-messages')).toContainText('Rinse plastic bottles');
    await expect(page.locator('#chathead-send-btn')).toBeEnabled();

    // Open second thread with '+' bubble, then switch back to thread 1
    await page.click('#chathead-new-btn');
    await expect(page.locator('#chathead-bubbles .chathead[data-thread-id]')).toHaveCount(2);
    await expect(page.locator('#chathead-messages')).not.toContainText('Rinse plastic bottles');
    await expect(page.locator('[data-chip]').first()).toBeVisible();

    await page.locator('#chathead-bubbles .chathead[data-thread-id]').first().click();
    await expect(page.locator('#chathead-messages')).toContainText('Rinse plastic bottles');

    // Navigate to another page -> thread history persists in sessionStorage
    await page.goto('/household/new.html');
    await expect(page.locator('#chathead-main-btn')).toBeVisible();
    await page.locator('#chathead-main-btn').click();
    await expect(page.locator('#chathead-messages')).toContainText('Rinse plastic bottles');

    // Sending a message that hits 429 displays inline error bubble cleanly
    await page.fill('#chathead-input', 'Test rate limit error');
    await page.click('#chathead-send-btn');
    await expect.poll(() => chatCalls).toBe(2);
    gates[1]({
      status: 429,
      body: { ok: false, message: 'AI chat limit reached (20 per hour).' },
    });
    await expect(page.locator('.chathead-msg--error')).toContainText('20 per hour');

    // Escape minimizes drawer -> both thread bubbles are visible and independently draggable
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(page.locator('body')).not.toHaveClass(/chathead-flying/);
    await expect(page.locator('#chathead-bubbles .chathead[data-thread-id]')).toHaveCount(2);

    // Drag the second chat head to the left side -> it snaps to the left edge while the first stays on the right
    const secondBubble = page.locator('#chathead-bubbles .chathead[data-thread-id]').nth(1);
    const secondBox = await secondBubble.boundingBox();
    await page.mouse.move(secondBox.x + secondBox.width / 2, secondBox.y + secondBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(80, 300, { steps: 10 });
    await page.mouse.up();
    await expect(page.locator('body')).not.toHaveClass(/chathead-flying/);
    const snappedLeftBox = await secondBubble.boundingBox();
    expect(snappedLeftBox.x).toBeLessThan(100);

    // Drag both chat heads onto bottom-center trash zone one by one -> restore pill appears after last is dismissed
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(page.locator('body')).not.toHaveClass(/chathead-flying/);
      const bubble = page.locator('#chathead-bubbles .chathead[data-thread-id]').first();
      const box = await bubble.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(640, 800 - 60, { steps: 12 });
      await expect(page.locator('#chathead-del')).toHaveClass(/hot/);
      await page.mouse.up();
    }

    await expect(page.locator('#chathead-main-btn')).toHaveCount(0);
    await expect(page.locator('#chathead-restore')).toBeVisible();

    // Clicking restore pill brings the Chat Head & drawer back
    await page.click('#chathead-restore');
    await expect(panel).toBeVisible();
    await expect(page.locator('#chathead-restore')).toBeHidden();

    // Expanded mode: add a 2nd thread and hold-drag the 2nd top bubble straight down to '#' dismiss zone
    await page.click('#chathead-new-btn');
    await expect(page.locator('#chathead-bubbles .chathead[data-thread-id]')).toHaveCount(2);
    const expandedSecond = page.locator('#chathead-bubbles .chathead[data-thread-id]').nth(1);
    const expBox = await expandedSecond.boundingBox();
    await page.mouse.move(expBox.x + expBox.width / 2, expBox.y + expBox.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(200);
    await expect(page.locator('#chathead-del')).toHaveClass(/on/);
    await page.mouse.move(640, 800 - 60, { steps: 12 });
    await expect(page.locator('#chathead-del')).toHaveClass(/hot/);
    await page.mouse.up();
    await expect(panel).toBeVisible();
    await expect(page.locator('#chathead-bubbles .chathead[data-thread-id]')).toHaveCount(1);

    expect(pageErrors).toEqual([]);
    await context.close();
  });

  test('collector gets role-specific Chat Head assistant and starter prompts', async ({ browser }) => {
    const context = await openContext(browser);
    await registerUser(context, { role: 'collector', name: 'Chathead Collector', district: 'Dhaka' });
    const page = await context.newPage();

    await page.route('**/api/v1/ai/chat', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          data: { reply: 'Check the Open requests tab to accept pickups in Dhaka.', role: 'collector' },
        }),
      });
    });

    await page.goto('/collector/');
    await expect(page.locator('#chathead-main-btn')).toBeVisible();
    await page.click('#chathead-main-btn');
    await expect(page.locator('#chathead-panel')).toBeVisible();
    await expect(page.locator('.chathead-role-pill')).toHaveText('Collector');
    await expect(page.locator('[data-chip]').first()).toContainText(/open pickups/i);

    await page.locator('[data-chip]').first().click();
    await expect(page.locator('#chathead-messages')).toContainText('Open requests tab');

    await context.close();
  });
});

describeAllRoles('Chat Head across municipal officer, recycler, and admin roles', () => {
  test.setTimeout(90_000);

  let adminContext;
  let officerContext;
  let recyclerContext;

  test.beforeAll(async ({ browser }) => {
    adminContext = await openContext(browser);
    const login = await adminContext.request.post('/api/v1/auth/login', {
      data: { login: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    });
    expect(login.status(), await login.text()).toBe(200);
    const districtId = await lookupDistrictId(adminContext.request, 'Dhaka');

    officerContext = await openContext(browser);
    await registerUser(officerContext, { role: 'household', name: 'Chathead Officer', district: 'Dhaka' });
    const officer = await (await officerContext.request.get('/api/v1/auth/me')).json();
    await adminContext.request.patch(`/api/v1/admin/users/${officer.id}`, {
      data: { role: 'municipal_officer', district_id: districtId, is_active: true },
    });

    recyclerContext = await openContext(browser);
    await registerUser(recyclerContext, { role: 'household', name: 'Chathead Recycler', district: 'Dhaka' });
    const recycler = await (await recyclerContext.request.get('/api/v1/auth/me')).json();
    await adminContext.request.patch(`/api/v1/admin/users/${recycler.id}`, {
      data: { role: 'recycler', district_id: districtId, is_active: true },
    });
  });

  test.afterAll(async () => {
    await Promise.all([adminContext, officerContext, recyclerContext].map((c) => c?.close()));
  });

  test('municipal officer, recycler, and admin each receive their role-scoped Chat Head', async () => {
    const checks = [
      [officerContext, '/municipal/', 'Municipal officer'],
      [recyclerContext, '/recycler/', 'Recycler'],
      [adminContext, '/admin/', 'Administrator'],
    ];
    for (const [ctx, url, roleLabel] of checks) {
      const page = await ctx.newPage();
      await page.goto(url);
      await expect(page.locator('#chathead-main-btn')).toBeVisible();
      await page.click('#chathead-main-btn');
      await expect(page.locator('#chathead-panel')).toBeVisible();
      await expect(page.locator('.chathead-role-pill')).toHaveText(roleLabel);
      await page.close();
    }
  });
});

test('Chat Head History viewer lists saved conversations and resumes with thread_id', async ({ browser }) => {
  const context = await openContext(browser);
  await registerUser(context, { role: 'household', name: 'Chathead History User', district: 'Dhaka' });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  let capturedPostBody = null;
  await page.route('**/api/v1/ai/chat/history', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        data: [
          {
            id: 42,
            title: 'How do I schedule a plastic pickup?',
            updated_at: new Date().toISOString(),
            message_count: 2,
          },
        ],
      }),
    });
  });

  await page.route('**/api/v1/ai/chat/history/42', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        data: {
          thread: { id: 42, title: 'How do I schedule a plastic pickup?' },
          messages: [
            { id: 1, role: 'user', content: 'How do I schedule a plastic pickup?' },
            { id: 2, role: 'assistant', content: 'Visit /household/new.html to submit a pickup request.' },
          ],
        },
      }),
    });
  });

  await page.route('**/api/v1/ai/chat', async (route) => {
    capturedPostBody = route.request().postDataJSON();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        data: {
          thread_id: 42,
          reply: 'You can also upload a photo for AI classification.',
          role: 'household',
          model: 'gemini-2.5-flash',
        },
      }),
    });
  });

  await page.goto('/household/');
  await page.click('#chathead-main-btn');
  await expect(page.locator('#chathead-panel')).toBeVisible();

  await page.click('#chathead-history-btn');
  const historyItem = page.locator('.chathead-history-item[data-history-id="42"]');
  await expect(historyItem).toBeVisible();
  await expect(historyItem).toContainText('How do I schedule a plastic pickup?');
  await expect(historyItem).toContainText('2 msgs');

  await historyItem.click();
  await expect(page.locator('#chathead-history-view')).toBeHidden();
  await expect(page.locator('#chathead-messages')).toContainText('Visit /household/new.html to submit a pickup request.');

  await page.fill('#chathead-input', 'Can I upload a photo?');
  await page.click('#chathead-send-btn');
  await expect(page.locator('#chathead-messages')).toContainText('You can also upload a photo for AI classification.');
  expect(capturedPostBody).toBeTruthy();
  expect(capturedPostBody.thread_id).toBe(42);
  expect(pageErrors).toEqual([]);

  await context.close();
});
