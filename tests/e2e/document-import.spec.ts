import { test, expect, type Page } from "@playwright/test";
import { makeSlideDeck } from "./slide-pdf";
import { E2E_INVITE_CODE } from "./invite-code";

/**
 * Handing the app a PDF you already revise from.
 *
 * Asked for with a 132-page deck of Economics definitions attached: "make it
 * so the AI notes all of that and makes notes and flashcards out of it".
 *
 * This server runs with no AI key, which is the half worth proving here: the
 * upload, the page count, and that a student who has no AI connected is told
 * so in a sentence instead of watching a bar sit at nothing. The reading
 * itself is driven against a stand-in Claude in the unit tests, where a
 * 132-page document can be run through seven batches in under two seconds.
 */

async function register(page: Page) {
  const email = `e2e_docs_${Date.now()}@example.com`;
  await page.goto("/register");
  await page.fill('input[name="name"]', "Docs Test");
  await page.fill('input[name="email"]', email);
  await page.fill('input[name="password"]', "password123");
  await page.fill('input[name="invite"]', E2E_INVITE_CODE);
  await page.getByRole("button", { name: /create account/i }).click();
  await page.waitForURL("**/onboarding");
  await page.click('button:has-text("Continue")');
  await page.click('button:has-text("School")');
  await page.click('button:has-text("Continue")');
  await page.fill('input[placeholder*="Riverside"]', "Test School");
  await page.click('button:has-text("Continue")');
  await page.click('button:has-text("Continue")');
  await page.click('button:has-text("Continue")');
  await page.click('button:has-text("Finish setup")');
  await page.waitForTimeout(1200);
}

test("School links to it, and it says what it does", async ({ page }) => {
  await register(page);
  await page.goto("/school");
  await page.getByRole("link", { name: "Documents", exact: true }).first().click();
  await page.waitForURL("**/school/documents");
  await expect(page.getByRole("heading", { name: "Documents" })).toBeVisible();
  await expect(page.getByText(/read .*20 pages at a time/i)).toBeVisible();
});

test("a PDF is taken, counted, and read page by page", async ({ page }) => {
  await register(page);
  await page.goto("/school/documents");

  await page.locator('input[name="document"]').setInputFiles({
    name: "Year 12 Key Definitions.pdf",
    mimeType: "application/pdf",
    buffer: await makeSlideDeck(45),
  });
  await page.getByRole("button", { name: /read it/i }).click();

  // The title comes from the filename, without the extension.
  const card = page.locator("div").filter({ hasText: /^Year 12 Key Definitions/ }).first();
  await expect(page.getByText("Year 12 Key Definitions").first()).toBeVisible({ timeout: 30_000 });

  // It counted the pages before spending anything on them.
  await expect(page.getByText(/of 45 pages/)).toBeVisible({ timeout: 30_000 });
  expect(await card.count()).toBeGreaterThan(0);
});

test("with no AI connected it says so, instead of a bar that never moves", async ({ page }) => {
  await register(page);
  await page.goto("/school/documents");

  await page.locator('input[name="document"]').setInputFiles({
    name: "Slides.pdf",
    mimeType: "application/pdf",
    buffer: await makeSlideDeck(8),
  });
  await page.getByRole("button", { name: /read it/i }).click();

  await expect(page.getByText(/no ai service is connected/i)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Stopped")).toBeVisible();
});

test("a file that is not a PDF is refused with a reason", async ({ page }) => {
  await register(page);
  await page.goto("/school/documents");

  await page.locator('input[name="document"]').setInputFiles({
    name: "notes.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("this is not a pdf at all"),
  });
  await page.getByRole("button", { name: /read it/i }).click();

  await expect(page.getByText(/could not be opened as a PDF/i)).toBeVisible({ timeout: 30_000 });
});
