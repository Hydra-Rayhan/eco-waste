require('dotenv').config();
const { test, expect } = require('@playwright/test');
const { openContext, uniqueId } = require('./helpers');

const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

// Signs in once and reuses the page, so the sign-in rate limit (5 per minute) is not reached.
const describeAdmin = ADMIN_EMAIL && ADMIN_PASSWORD ? test.describe.serial : test.describe.skip;

describeAdmin('administrator pages', () => {
  let browser;
  let page;

  test.beforeAll(async ({ browser: b }) => {
    browser = b;
    const context = await openContext(browser);
    page = await context.newPage();
    await page.goto('/login.html');
    await page.fill('#login', ADMIN_EMAIL);
    await page.fill('#password', ADMIN_PASSWORD);
    await page.click('button[type="submit"]');
    await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  });

  test('overview shows the four statistic cards', async () => {
    await page.goto('/admin/');
    await expect(page.locator('#stats .card')).toHaveCount(4);
  });

  test('admin adds a waste category and hides it again', async () => {
    const name = `Test ${uniqueId()}`;
    await page.goto('/admin/categories.html');
    await page.locator('#list table').waitFor();
    await page.fill('#name', name);
    await page.fill('#description', 'Created by the Playwright admin test');
    await page.getByRole('button', { name: 'Add category' }).click();

    const row = page.locator('tr', { hasText: name });
    await expect(row).toBeVisible();
    await expect(row.locator('.badge')).toHaveText('Active');

    await row.getByRole('button', { name: 'Hide' }).click();
    await expect(page.locator('tr', { hasText: name }).locator('.badge')).toHaveText('Hidden');
  });

  test('adding a duplicate category name shows an error', async () => {
    await page.goto('/admin/categories.html');
    await page.locator('#list table').waitFor();
    await page.fill('#name', 'Plastic');
    await page.getByRole('button', { name: 'Add category' }).click();
    // The API puts the reason on the field; the alert only says to check the highlighted fields.
    await expect(page.locator('.field-error')).toContainText('already exists');
  });

  test('users page filters by role', async () => {
    await page.goto('/admin/users.html');
    await expect(page.locator('#list form[data-user-id]').first()).toBeVisible();

    await page.selectOption('#filter-form select[name="role"]', 'collector');
    await page.getByRole('button', { name: 'Filter' }).click();
    await expect(page.locator('#list form[data-user-id]').first()).toBeVisible();

    // Wait for the filtered list to replace the old one, then check every row.
    await expect
      .poll(async () => {
        const roles = await page.locator('#list form[data-user-id] select[name="role"]').evaluateAll((els) =>
          els.map((el) => el.value),
        );
        return roles.length > 0 && roles.every((role) => role === 'collector');
      })
      .toBe(true);
  });

  test('requests page filters by status', async () => {
    await page.goto('/admin/requests.html');
    await page.selectOption('#filter-form select[name="status"]', 'requested');
    await page.getByRole('button', { name: 'Filter' }).click();
    await expect(page.locator('#list .table-wrap, #list .empty')).toBeVisible();
  });
});
