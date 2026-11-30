import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

/**
 * Accessibility gate (WP-4). Scans the public auth surfaces with axe-core and
 * fails on serious/critical WCAG 2 A/AA violations. Minor/cosmetic findings
 * are reported but do not fail the build; adding a suppression needs a written
 * reason in this file, reviewed with the change.
 */
const PUBLIC_PAGES = ['/auth/login', '/auth/signup', '/auth/forgot-password'];

test.describe('Public page accessibility', () => {
  for (const path of PUBLIC_PAGES) {
    test(`${path} has no serious/critical WCAG A/AA violations`, async ({ page }) => {
      await page.goto(path, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('h1').first()).toBeVisible();

      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa'])
        .analyze();

      const blocking = results.violations
        .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
        .map((violation) => ({ id: violation.id, targets: violation.nodes.map((node) => node.target) }));

      expect(blocking).toEqual([]);
    });
  }
});
