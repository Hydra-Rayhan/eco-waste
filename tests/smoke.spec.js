const { test, expect } = require('@playwright/test');

test('landing page renders the EcoWaste heading', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle('EcoWaste');
  await expect(page.getByRole('heading', { name: 'Turn Waste Into Worth.' })).toBeVisible();
});

test('health endpoint reports ok and reaches the Neon database', async ({ request }) => {
  const response = await request.get('/api/v1/health');
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ status: 'ok' });
});

test('unknown API path returns JSON 404', async ({ request }) => {
  const response = await request.get('/api/v1/does-not-exist');
  expect(response.status()).toBe(404);
  expect(await response.json()).toEqual({ message: 'Not found.' });
});
