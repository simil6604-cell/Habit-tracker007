import { test, expect, type Page } from "@playwright/test";
import { makeSlideDeck } from "./slide-pdf";
import { E2E_INVITE_CODE } from "./invite-code";

/**
 * Sending the tutor a whole unit of slides.
 *
 * Asked for with a 77-page Economics unit attached: "make it so that when I
 * send this it takes a very big PDF, over 200 pages, and makes notes out of
 * it, analyses it, makes flashcards".
 *
 * A request takes a hundred pages at most and bills every page on every
 * round, so the tutor cannot be handed one. The chat recognises it, keeps it
 * out of the question, and hands it to the reader that already turns a
 * document into notes and cards twenty pages at a time — which is the thing
 * this proves: that the file is recognised, the reading starts in front of
 * the student, and the conversation is told how it ended.
 *
 * This server runs with no AI key, so the reading stops on its first batch
 * with "no AI service is connected". That is the point of the last
 * assertion: it is the path where the student is told, rather than watching
 * a bar sit at nothing. What happens with a key is driven against a stand-in
 * Claude in the unit tests, where seven batches take under two seconds.
 */

async function register(page: Page) {
  const email = `e2e_longpdf_${Date.now()}@example.com`;
  await page.goto("/register");
  await page.fill('input[name="name"]', "Long PDF");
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

async function attach(page: Page, name: string, pages: number) {
  await page.getByTestId("school-ai-photo-input").setInputFiles({
    name,
    mimeType: "application/pdf",
    buffer: await makeSlideDeck(pages),
  });
  await expect(page.getByTestId("school-ai-staged")).toBeVisible({ timeout: 30_000 });
}

/**
 * Holds every server action on the School page for a moment.
 *
 * Needed for one assertion only: with no AI key the reading fails on its
 * first batch, so the progress strip can come and go inside a single polling
 * interval. It did exactly that in a full run — passing on its own and
 * failing among a hundred and forty-four others, which is the signature of a
 * test watching for something transient. Slowing the batch down makes the
 * strip's appearance a fact rather than a coincidence.
 *
 * The stream itself is a route of its own and is not touched, so the answer
 * still arrives at full speed.
 */
async function slowTheBatches(page: Page, ms: number) {
  await page.route(
    (url) => url.pathname === "/school",
    async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      await new Promise((resolve) => setTimeout(resolve, ms));
      return route.continue();
    }
  );
}

test("a whole unit of slides is read into notes and cards, not into the question", async ({ page }) => {
  // Several deliberately slowed server actions; see slowTheBatches.
  test.setTimeout(180_000);
  await register(page);
  await page.goto("/school#school-ai");

  await attach(page, "Unit 1 - Basic economic ideas.pdf", 77);
  await page.fill('input[name="message"]', "make notes and cards from this");
  await slowTheBatches(page, 2_000);
  await page.locator('form:has(input[name="message"])').getByRole("button", { name: "Send" }).click();

  const transcript = page.getByTestId("school-ai-messages");

  // The reply itself says what is being done with it, by the name the
  // student gave the file — and that is written down, so it is still there
  // tomorrow rather than only while the strip is up.
  await expect(transcript).toContainText("Reading this into your notes and cards", { timeout: 90_000 });
  await expect(transcript).toContainText("Unit 1 - Basic economic ideas");
  await expect(transcript).toContainText("77 pages");

  // And it happens in front of them while it runs.
  const reading = page.getByTestId("school-ai-reading");
  await expect(reading).toBeVisible({ timeout: 60_000 });
  await expect(reading).toContainText("Unit 1 - Basic economic ideas");
  await expect(reading).toContainText("77 pages");

  // Then it ends, with the conversation told how — rather than the strip
  // sitting there for ever or vanishing without a word.
  await expect(reading).toBeHidden({ timeout: 90_000 });
  await expect(transcript).toContainText(/couldn.t be read/i, { timeout: 30_000 });
  await expect(transcript).toContainText(/no AI service is connected/i);

  // It is on the Documents page too, where it can be carried on.
  await page.unroute("**/*");
  await page.goto("/school/documents");
  await expect(page.getByText("Unit 1 - Basic economic ideas").first()).toBeVisible({ timeout: 30_000 });
});

test("a short PDF still goes to the tutor as pages to look at", async ({ page }) => {
  await register(page);
  await page.goto("/school#school-ai");

  await attach(page, "Paper 1 2019.pdf", 6);
  await page.fill('input[name="message"]', "what is question 3 asking");
  await page.locator('form:has(input[name="message"])').getByRole("button", { name: "Send" }).click();

  // No reading strip: six pages is a question, not a document to be read.
  await expect(page.getByTestId("school-ai-messages")).toContainText("what is question 3 asking", {
    timeout: 60_000,
  });
  await expect(page.getByTestId("school-ai-reading")).toBeHidden();

  await page.goto("/school/documents");
  await expect(page.getByText("Paper 1 2019")).toHaveCount(0);
});
