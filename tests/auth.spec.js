const { test, expect } = require('@playwright/test');
const { openContext, registerUser, uniqueId } = require('./helpers');

// Browser tests for registration, sign-in and sign-out (the behaviour in public/register.html,
// public/login.html and src/routes/auth.js). Existing spec: tests/smoke.spec.js.
// Each run uses fresh accounts so the tests can repeat against the same Neon database.
const stamp = Date.now();
const phone = `017${String(stamp).slice(-8)}`;
const email = `household.${stamp}@example.test`;
const password = 'TestPass123';

test('visitor is sent to sign in from a protected page', async ({ page }) => {
  await page.goto('/household/');
  await expect(page).toHaveURL(/\/login\.html\?next=/);
});

test('household registers, reaches its dashboard, and signs out', async ({ page }) => {
  await page.goto('/register.html');

  // District list loads from /api/v1/locations.
  await expect(page.locator('#district_id optgroup')).not.toHaveCount(0);
  await page.selectOption('#district_id', { label: 'Dhaka' });

  await page.fill('#name', 'Test Household');
  await page.fill('#email', email);
  await page.fill('#phone', phone);
  await page.fill('#password', password);
  await page.fill('#password_confirmation', password);
  await page.click('button[type="submit"]');

  await expect(page.getByRole('heading', { name: 'My waste requests' })).toBeVisible();

  await page.click('[data-sign-out]');
  await expect(page).toHaveURL(/\/login\.html$/);
});

test('sign-in rejects a wrong password with a message', async ({ page }) => {
  await page.goto('/login.html');
  await page.fill('#login', email);
  await page.fill('#password', 'wrong-password');
  await page.click('button[type="submit"]');
  await expect(page.getByRole('alert')).toContainText('do not match our records');
});

test('registered household can sign in with mobile number', async ({ page }) => {
  await page.goto('/login.html');
  await page.fill('#login', phone);
  await page.fill('#password', password);
  await page.click('button[type="submit"]');
  await expect(page.getByRole('heading', { name: 'My waste requests' })).toBeVisible();
});

test('user opens Settings from nav bar and updates profile, location, and password', async ({ browser }) => {
  const context = await browser.newContext({
    baseURL: `http://localhost:${Number(process.env.PORT) || 3000}`,
    geolocation: { latitude: 23.7509, longitude: 90.3765 },
    permissions: ['geolocation'],
  });
  const created = await registerUser(context, { role: 'collector', name: 'Settings User', district: 'Dhaka' });
  const page = await context.newPage();

  await page.goto('/collector/');
  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page).toHaveURL(/\/settings\.html$/);
  await expect(page.locator('#profile-form')).toHaveAttribute('data-ready', '1');
  await expect(page.locator('#email')).toHaveValue(created.email);

  const updatedName = `Updated User ${uniqueId()}`;
  await page.fill('#name', updatedName);
  await page.click('#use-my-location');
  await expect(page.locator('#location-coords')).toContainText('23.75090, 90.37650');
  await page.fill('#location_address', 'Dhanmondi 27, Dhaka');
  await page.getByRole('button', { name: 'Save profile' }).click();

  await expect(page.getByRole('status')).toContainText('Settings saved.');
  await expect(page.locator('#header .who .name')).toHaveText(updatedName);
  await expect(page.locator('#header .who .role')).toContainText('Dhanmondi 27, Dhaka');

  await page.reload();
  await expect(page.locator('#profile-form')).toHaveAttribute('data-ready', '1');
  await expect(page.locator('#name')).toHaveValue(updatedName);
  await expect(page.locator('#location_address')).toHaveValue('Dhanmondi 27, Dhaka');

  // Update password
  await page.fill('#current_password', 'TestPass123');
  await page.fill('#password', 'NewPass1234');
  await page.fill('#password_confirmation', 'NewPass1234');
  await page.getByRole('button', { name: 'Update password' }).click();
  await expect(page.locator('#password-alert')).toContainText('Password updated.');

  // Sign out and verify new password works
  await page.click('[data-sign-out]');
  await expect(page).toHaveURL(/\/login\.html$/);
  await page.fill('#login', created.email);
  await page.fill('#password', 'NewPass1234');
  await page.click('button[type="submit"]');
  await expect(page).toHaveURL(/\/collector\/$/);

  await context.close();
});
