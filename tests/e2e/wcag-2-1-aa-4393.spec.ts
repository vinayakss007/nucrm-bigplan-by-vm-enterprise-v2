import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

test.use({ reducedMotion: "reduce" });

const WCAG_2_1_AA_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

async function expectNoWcagViolations(page: Page, path: string) {
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await expect(page.locator("body")).toBeVisible();
  await page.waitForTimeout(250);

  const results = await new AxeBuilder({ page })
    .withTags(WCAG_2_1_AA_TAGS)
    .analyze();
  const violations = results.violations.map((violation) => ({
    id: violation.id,
    impact: violation.impact,
    help: violation.help,
    targets: violation.nodes.map((node) => node.target),
  }));

  expect(violations).toEqual([]);
}

test.describe("WCAG 2.1 AA — marketing, contacts, super-admin (#4393)", () => {
  test.describe("public + marketing", () => {
    for (const path of [
      "/",
      "/pricing",
      "/modules",
      "/auth/login",
      "/auth/signup",
    ]) {
      test(`${path} has no WCAG 2.1 AA violations`, async ({ page }) => {
        await expectNoWcagViolations(page, path);
      });
    }
  });

  test.describe("authenticated", () => {
    test.beforeEach(async ({ page }) => {
      const email = "superadmin@nucrm.com";
      const password = process.env.SEED_PASSWORD ?? "";
      if (!password)
        throw new Error(
          "SEED_PASSWORD is required for authenticated accessibility checks",
        );

      const response = await page.request.post("/api/auth/login", {
        data: { email, password },
      });
      expect(response.status()).toBe(200);
    });

    for (const path of ["/tenant/contacts", "/superadmin"]) {
      test(`${path} has no WCAG 2.1 AA violations`, async ({ page }) => {
        await expectNoWcagViolations(page, path);
      });
    }
  });
});
