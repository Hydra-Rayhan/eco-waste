const { test, expect } = require('@playwright/test');
const { dhakaDate } = require('../src/lib/time');
const { openContext, registerUser, submitPickup, firstCategoryId, uniqueId } = require('./helpers');

test.describe('photo upload & exact location picker', () => {
  test.setTimeout(60_000);

  test('household can upload a >150KB photo to AI classifier without 100kb payload failure', async ({ browser }) => {
    const context = await openContext(browser);
    await registerUser(context, { role: 'household', name: 'Photo Tester', district: 'Dhaka' });
    const page = await context.newPage();

    // Verify API directly accepts >150KB JSON payload without returning 500 "Something went wrong. Please try again."
    const bigBase64 = Buffer.alloc(180 * 1024, 0x41).toString('base64');
    const apiRes = await context.request.post('/api/v1/ai/classify', {
      data: { imageBase64: bigBase64, mimeType: 'image/jpeg' },
    });
    expect(apiRes.status()).not.toBe(500);
    const body = await apiRes.json();
    expect(body.message || '').not.toContain('Something went wrong. Please try again.');

    await page.goto('/household/new.html');
    await expect(page.locator('#ai_photo')).toBeVisible();

    // Generate a real 1x1 PNG file in the file input and verify the preview and classifier message update
    const pngBuffer = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    );
    await page.setInputFiles('#ai_photo', {
      name: 'bottle.png',
      mimeType: 'image/png',
      buffer: pngBuffer,
    });

    await expect(page.locator('#ai_preview')).toHaveClass(/visible/);
    await expect(page.locator('#ai_classify_btn')).toBeVisible();
    await expect(page.locator('#ai_classify_btn')).toBeEnabled();
    await expect(page.locator('#ai_result')).toContainText('Photo ready');

    await page.click('#ai_classify_btn');
    await expect(page.locator('#ai_status_row')).toHaveClass(/is-success|is-error/, {
      timeout: 15_000,
    });
    await expect(page.locator('#ai_result')).not.toContainText('Something went wrong. Please try again.');

    await context.close();
  });

  test('household photo AI classifier shows visual loader on manual analyze, aborts on photo swap, and handles errors', async ({ browser }) => {
    const context = await openContext(browser);
    await registerUser(context, { role: 'household', name: 'Loader Tester', district: 'Dhaka' });
    const page = await context.newPage();

    const gates = [];
    let classifyCalls = 0;
    await page.route('**/api/v1/ai/classify', async (route) => {
      classifyCalls += 1;
      let release;
      const wait = new Promise((resolve) => { release = resolve; });
      gates.push({ route, release });
      const outcome = await wait;
      try {
        await route.fulfill({
          status: outcome.status || 200,
          contentType: 'application/json',
          body: JSON.stringify(outcome.body),
        });
      } catch {
        // Request was already aborted by client re-upload.
      }
    });

    await page.goto('/household/new.html');
    await expect(page.locator('#waste_category_id option', { hasText: 'Plastic' })).toBeAttached();
    await expect(page.locator('#ai_classify_btn')).toBeDisabled();
    await expect(page.locator('#ai_inline_spinner')).toBeHidden();
    await expect(page.locator('#ai_clear_btn')).toBeHidden();

    const pngBuffer = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    );
    await page.setInputFiles('#ai_photo', {
      name: 'bottle1.png',
      mimeType: 'image/png',
      buffer: pngBuffer,
    });

    await expect(page.locator('#ai_preview')).toHaveClass(/visible/);
    await expect(page.locator('#ai_preview_wrap')).toHaveClass(/visible/);
    await expect(page.locator('#ai_classify_btn')).toBeEnabled();
    await expect(page.locator('#ai_clear_btn')).toBeVisible();
    await expect(page.locator('#ai_inline_spinner')).toBeHidden();
    expect(classifyCalls).toBe(0);

    // Request #1: starts only after clicking Analyze with AI
    await page.click('#ai_classify_btn');
    await expect.poll(() => classifyCalls).toBe(1);
    await expect(page.locator('#ai_preview_wrap')).toHaveClass(/is-loading/);
    await expect(page.locator('#ai_inline_spinner')).toBeVisible();
    await expect(page.locator('#ai_classify_btn')).toBeDisabled();
    await expect(page.locator('#ai_btn_label')).toHaveText('Analyzing…');

    // Re-upload mid-flight aborts request #1 and resets back to manual ready state
    await page.setInputFiles('#ai_photo', {
      name: 'bottle2.png',
      mimeType: 'image/png',
      buffer: pngBuffer,
    });
    await expect(page.locator('#ai_preview_wrap')).not.toHaveClass(/is-loading/);
    await expect(page.locator('#ai_inline_spinner')).toBeHidden();
    await expect(page.locator('#ai_classify_btn')).toBeEnabled();
    await expect(page.locator('#ai_result')).toContainText('Photo ready');
    expect(classifyCalls).toBe(1);

    // Late resolution for aborted request #1 must not overwrite state or select Glass
    gates[0].release({
      status: 200,
      body: { ok: true, data: { category: 'Glass', confidence: 0.99, notes: 'Stale' } },
    });
    await expect(page.locator('#ai_result')).toContainText('Photo ready');

    // Request #2: explicit analyze succeeds and auto-selects Plastic
    await page.click('#ai_classify_btn');
    await expect.poll(() => classifyCalls).toBe(2);
    await expect(page.locator('#ai_preview_wrap')).toHaveClass(/is-loading/);
    await expect(page.locator('#ai_inline_spinner')).toBeVisible();

    gates[1].release({
      status: 200,
      body: { ok: true, data: { category: 'Plastic', confidence: 0.94, notes: 'PET bottle detected.' } },
    });

    await expect(page.locator('#ai_preview_wrap')).not.toHaveClass(/is-loading/);
    await expect(page.locator('#ai_inline_spinner')).toBeHidden();
    await expect(page.locator('#ai_status_row')).toHaveClass(/is-success/);
    await expect(page.locator('#ai_result')).toContainText('Plastic');
    await expect(page.locator('#ai_result')).toContainText('94%');
    await expect(page.locator('#ai_btn_label')).toHaveText('Re-analyze with AI');
    await expect(page.locator('#ai_classify_btn')).toBeEnabled();
    await expect(page.locator('#waste_category_id').locator('..').locator('.eco-select-trigger')).toContainText(/plastic/i);

    // Request #3: 503 error clears loader and falls back gracefully
    await page.click('#ai_classify_btn');
    await expect.poll(() => classifyCalls).toBe(3);
    await expect(page.locator('#ai_preview_wrap')).toHaveClass(/is-loading/);

    gates[2].release({
      status: 503,
      body: { ok: false, message: 'AI classification unavailable.' },
    });

    await expect(page.locator('#ai_preview_wrap')).not.toHaveClass(/is-loading/);
    await expect(page.locator('#ai_inline_spinner')).toBeHidden();
    await expect(page.locator('#ai_status_row')).toHaveClass(/is-error/);
    await expect(page.locator('#ai_result')).toContainText(/select the waste type manually/i);
    await expect(page.locator('#ai_classify_btn')).toBeEnabled();

    // Clear resets preview, buttons, and status text
    await page.click('#ai_clear_btn');
    await expect(page.locator('#ai_preview')).not.toHaveClass(/visible/);
    await expect(page.locator('#ai_classify_btn')).toBeDisabled();
    await expect(page.locator('#ai_clear_btn')).toBeHidden();
    await expect(page.locator('#ai_result')).toHaveText('Upload a photo to auto-suggest the waste category.');

    await context.close();
  });

  test('household can pick exact location via geolocation/map and view it on detail page', async ({ browser }) => {
    const context = await browser.newContext({
      baseURL: `http://localhost:${Number(process.env.PORT) || 3000}`,
      geolocation: { latitude: 23.7461, longitude: 90.3742 },
      permissions: ['geolocation'],
    });
    await registerUser(context, { role: 'household', name: 'Location Tester', district: 'Dhaka' });
    const catId = await firstCategoryId(context.request);
    const page = await context.newPage();

    await page.goto('/household/new.html');
    await expect(page.locator('#location-map')).toBeVisible();
    await expect(page.locator('#use-my-location')).toBeVisible();

    await page.click('#use-my-location');
    await expect(page.locator('#location-coords')).toContainText('23.74610, 90.37420');
    await expect(page.locator('#clear-pin')).toBeVisible();

    await page.fill('#pickup_address', 'House 10, Road 5, Dhanmondi');
    await page.selectOption('#waste_category_id', String(catId));
    await page.fill('#estimated_quantity_kg', '4.5');
    await page.fill('#preferred_pickup_date', dhakaDate(2));
    await page.click('button[type="submit"]');

    await expect(page).toHaveURL(/\/household\/detail\.html\?id=\d+/);
    await expect(page.getByText('23.74610, 90.37420')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open on map' })).toHaveAttribute(
      'href',
      /openstreetmap\.org\/\?mlat=23\.7461&mlon=90\.3742/,
    );

    await context.close();
  });

  test('registration stores actual location and auto-detects nearest district when omitted', async ({ browser }) => {
    const context = await openContext(browser);
    const created = await registerUser(context, {
      role: 'household',
      name: 'Auto District User',
      district: null,
      location_address: 'Dhanmondi 27, Dhaka',
      latitude: 23.7509,
      longitude: 90.3765,
    });
    expect(created.district?.name).toBe('Dhaka');
    expect(created.location_address).toBe('Dhanmondi 27, Dhaka');
    expect(created.latitude).toBeCloseTo(23.7509, 4);
    expect(created.longitude).toBeCloseTo(90.3765, 4);
    await context.close();
  });

  test('collector section auto-sorts nearest pickups first and filters by radius', async ({ browser }) => {
    const stamp = uniqueId();
    const nearAddr = `Near Pin ${stamp}, Dhanmondi 15`;
    const farAddr = `Far Pin ${stamp}, Uttara Sector 10`;

    // Household submits two pickups in Dhaka: one ~0.7 km from Dhanmondi 27, one ~14 km away in Uttara.
    const household = await openContext(browser);
    await registerUser(household, { role: 'household', name: 'Location HH', district: 'Dhaka' });
    const nearPickup = await submitPickup(household, {
      address: nearAddr,
      latitude: 23.7461,
      longitude: 90.3742,
    });
    const farPickup = await submitPickup(household, {
      address: farAddr,
      latitude: 23.8759,
      longitude: 90.3795,
    });

    // Collector located at Dhanmondi 27 (23.7509, 90.3765)
    const collector = await browser.newContext({
      baseURL: `http://localhost:${Number(process.env.PORT) || 3000}`,
      geolocation: { latitude: 23.7509, longitude: 90.3765 },
      permissions: ['geolocation'],
    });
    await registerUser(collector, {
      role: 'collector',
      name: 'Nearest Collector',
      district: 'Dhaka',
      location_address: 'Dhanmondi 27, Dhaka',
      latitude: 23.7509,
      longitude: 90.3765,
    });

    const page = await collector.newPage();
    await page.goto('/collector/?tab=open');

    await expect(page.locator('#collector-location-text')).toContainText('Dhanmondi 27, Dhaka');
    await expect(page.getByText(nearAddr)).toBeVisible();
    await expect(page.getByText(farAddr)).toBeVisible();

    // Verify nearest pickup appears BEFORE the far pickup in the table.
    const rowsText = await page.locator('#list tbody tr').allInnerTexts();
    const nearIdx = rowsText.findIndex((t) => t.includes(nearAddr));
    const farIdx = rowsText.findIndex((t) => t.includes(farAddr));
    expect(nearIdx).toBeGreaterThanOrEqual(0);
    expect(farIdx).toBeGreaterThan(nearIdx);
    expect(rowsText[nearIdx]).toMatch(/\d+\s*m away|0\.\d+\s*km away/);

    // Filter to within 2 km -> near pickup remains visible, far pickup (14 km away) disappears.
    await page.selectOption('#radius-filter', '2');
    await expect(page.getByText(nearAddr)).toBeVisible();
    await expect(page.getByText(farAddr)).toHaveCount(0);

    // Collector detail page shows distance badge and directions link.
    await page.goto(`/collector/detail.html?id=${nearPickup.id}`);
    await expect(page.locator('.distance-badge')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Directions' })).toBeVisible();

    await household.close();
    await collector.close();
  });
});
