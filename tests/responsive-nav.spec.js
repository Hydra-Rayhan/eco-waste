const { test, expect } = require('@playwright/test');
const { openContext, registerUser } = require('./helpers');

test.describe('responsive navigation layout', () => {
  test('desktop uses a collapsible side nav bar and hides mobile hamburger', async ({ browser }) => {
    const context = await openContext(browser);
    await registerUser(context, { role: 'household', name: 'Desktop User', district: 'Dhaka' });
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 800 });

    await page.goto('/household/');
    await expect(page.getByRole('heading', { name: 'My waste requests' })).toBeVisible();

    const hamburger = page.locator('#ew-mobile-open');
    const collapseBtn = page.locator('#ew-sidebar-toggle');
    const header = page.locator('#header');

    await expect(hamburger).toBeHidden();
    await expect(collapseBtn).toBeVisible();
    await expect(collapseBtn).toHaveAttribute('aria-expanded', 'true');

    const expandedBox = await header.boundingBox();
    expect(expandedBox.width).toBe(250);

    await collapseBtn.click();
    await expect(page.locator('body')).toHaveClass(/sidebar-collapsed/);
    await expect(collapseBtn).toHaveAttribute('aria-expanded', 'false');

    // Wait for grid-template-columns transition to finish
    await expect
      .poll(async () => Math.round((await header.boundingBox()).width))
      .toBe(72);

    // Collapsed state persists across navigation
    await page.goto('/inbox.html');
    await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible();
    await expect(page.locator('body')).toHaveClass(/sidebar-collapsed/);
    await expect(page.locator('#ew-sidebar-toggle')).toHaveAttribute('aria-expanded', 'false');

    // Expand again
    await page.locator('#ew-sidebar-toggle').click();
    await expect(page.locator('body')).not.toHaveClass(/sidebar-collapsed/);
    await expect
      .poll(async () => Math.round((await header.boundingBox()).width))
      .toBe(250);

    await context.close();
  });

  test('mobile uses a compact topbar and hamburger drawer instead of desktop sidebar', async ({ browser }) => {
    const context = await openContext(browser);
    await registerUser(context, { role: 'household', name: 'Mobile User', district: 'Dhaka' });
    const page = await context.newPage();
    await page.setViewportSize({ width: 390, height: 844 });

    await page.goto('/household/');
    await expect(page.getByRole('heading', { name: 'My waste requests' })).toBeVisible();

    const mobileBar = page.locator('.mobile-bar');
    const hamburger = page.locator('#ew-mobile-open');
    const collapseBtn = page.locator('#ew-sidebar-toggle');
    const drawer = page.locator('#ew-nav-drawer');
    const subtitle = page.getByText('Track every pickup you have submitted.');

    await expect(mobileBar).toBeVisible();
    await expect(hamburger).toBeVisible();
    await expect(collapseBtn).toBeHidden();
    await expect(drawer).toBeHidden();

    // Compact topbar shouldn't cover or crowd the page heading/subtitle
    const barBox = await mobileBar.boundingBox();
    const subBox = await subtitle.boundingBox();
    expect(barBox.height).toBeLessThanOrEqual(64);
    expect(subBox.y).toBeGreaterThanOrEqual(barBox.y + barBox.height);

    // Open hamburger menu
    await hamburger.click();
    await expect(drawer).toBeVisible();
    await expect(drawer).toHaveAttribute('role', 'dialog');
    await expect(drawer).toHaveAttribute('aria-modal', 'true');
    await expect(hamburger).toHaveAttribute('aria-expanded', 'true');
    await expect(drawer.getByRole('link', { name: 'Submit waste' })).toBeVisible();
    await expect(drawer.locator('[data-sign-out]')).toBeVisible();

    // Escape closes the drawer and restores focus
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(hamburger).toHaveAttribute('aria-expanded', 'false');

    // Re-open and close via backdrop click
    await hamburger.click();
    await expect(drawer).toBeVisible();
    await page.locator('#ew-nav-backdrop').click({ position: { x: 350, y: 400 } });
    await expect(drawer).toBeHidden();

    await context.close();
  });
});
