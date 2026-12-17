import { test, expect } from '@playwright/test';

test.describe('Mobile Navigation (app-e2e)', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test('mobile menu opens and allows navigation', async ({ page }) => {
    await page.goto('/');
    const nav = page.locator('nav[aria-label="Hauptnavigation"]');
    await expect(nav).toBeVisible({ timeout: 10_000 });

    const hamburger = nav.getByRole('button', { name: 'Menü öffnen' });
    await hamburger.click();

    // Mobile menu should open — the simplified nav items become visible
    // («So funktioniert's» und «Neuigkeiten» stehen seit 17.12.2026 nur noch im Footer).
    const kursAnbieten = nav.getByRole('link', { name: 'Kurs anbieten' });
    await expect(kursAnbieten).toBeVisible({ timeout: 3_000 });
    await expect(nav.getByRole('link', { name: 'Anbieter', exact: true })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Teamevents' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Anmelden' })).toBeVisible();

    // Navigate to «Kurs anbieten»
    await kursAnbieten.click();

    // Should navigate to /teacher-hub
    await expect(page).toHaveURL(/teacher-hub/, { timeout: 5_000 });
    await expect(page.locator('h1').first()).toBeVisible({ timeout: 10_000 });
  });

  test('mobile menu closes after navigation', async ({ page }) => {
    await page.goto('/');
    const nav = page.locator('nav[aria-label="Hauptnavigation"]');
    await expect(nav).toBeVisible({ timeout: 10_000 });

    const hamburger = nav.getByRole('button', { name: 'Menü öffnen' });
    await hamburger.click();
    const anbieter = nav.getByRole('link', { name: 'Anbieter', exact: true });
    await expect(anbieter).toBeVisible({ timeout: 3_000 });

    // Navigate to the provider search
    await anbieter.click();
    await expect(page).toHaveURL(/\/search\?.*tab=anbieter/, { timeout: 5_000 });

    // After navigation, the hamburger menu should be closed
    await page.waitForTimeout(500);
    await expect(nav.getByRole('link', { name: 'Kurs anbieten' })).not.toBeVisible();
  });
});
