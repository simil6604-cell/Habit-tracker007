import { test, expect, type Page } from "@playwright/test";
import { E2E_INVITE_CODE } from "./invite-code";

/**
 * The notebook: a blank page you write on yourself.
 *
 * Everything else under School is something the app made — cards it
 * generated, notes it read out of a PDF, a plan it built. This is the one
 * you write, and it was asked for with a picture of OneNote: pages down the
 * side, a formatting bar, and a pen you can draw over the words with.
 *
 * What these tests are really for is the saving. A notebook that loses a
 * lesson's notes is worse than no notebook, so every one of them below
 * reloads the page and looks again.
 */

async function register(page: Page) {
  await page.goto("/register");
  await page.fill('input[name="name"]', "Notebook Test");
  await page.fill('input[name="email"]', `e2e_notebook_${Date.now()}@example.com`);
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

/**
 * The page is written down on a timer, so "saved" is the thing to wait for.
 *
 * On the attribute rather than on the words: "Saved 09:30" stays on screen
 * while you keep typing, so a test that waited for that text passed
 * instantly against a page whose last sentence had not been sent anywhere —
 * which is how this helper was written the first time, and how a test came
 * back green over a page that had lost half its words.
 */
async function waitForSave(page: Page) {
  await expect(page.getByTestId("notebook-save-state")).toHaveAttribute("data-dirty", "false", { timeout: 15_000 });
  await expect(page.getByTestId("notebook-save-state")).toContainText(/Saved/, { timeout: 15_000 });
}

test("a page is opened, written on, and still there after a reload", async ({ page }) => {
  await register(page);
  await page.goto("/school/notebook");

  const first = page.getByTestId("notebook-block").first();
  await expect(first).toBeVisible();

  await page.getByTestId("notebook-title").fill("Biology — osmosis");
  await first.click();
  await page.keyboard.type("Water moves to the higher concentration");
  await waitForSave(page);

  await page.reload();
  await expect(page.getByTestId("notebook-title")).toHaveValue("Biology — osmosis");
  await expect(page.getByTestId("notebook-sheet")).toContainText("Water moves to the higher concentration");
  // And it is findable from the list, by the name it was given.
  await expect(page.getByTestId("notebook-pages")).toContainText("Biology — osmosis");
  // And the page says so. It used to come back from a reload claiming
  // "Nothing written yet" over a full page of notes, because only a save in
  // this tab ever set the stamp.
  await expect(page.getByTestId("notebook-save-state")).toContainText(/Saved/);
});

test("Enter starts a new line and the toolbar changes what a line is", async ({ page }) => {
  await register(page);
  await page.goto("/school/notebook");

  await page.getByTestId("notebook-block").first().click();
  await page.keyboard.type("Key terms");
  await page.getByTestId("notebook-block-h1").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Diffusion");
  await page.getByTestId("notebook-block-bullet").click();

  await expect(page.getByTestId("notebook-block")).toHaveCount(2);
  await waitForSave(page);

  await page.reload();
  const blocks = page.getByTestId("notebook-block");
  await expect(blocks).toHaveCount(2);
  await expect(blocks.nth(0)).toContainText("Key terms");
  await expect(blocks.nth(1)).toContainText("Diffusion");
  // The heading is still a heading, which is the half that lives in the data
  // rather than in the browser's own undo stack.
  await expect(blocks.nth(0)).toHaveClass(/text-2xl/);
});

test("bold survives the round trip to the database", async ({ page }) => {
  await register(page);
  await page.goto("/school/notebook");

  const block = page.getByTestId("notebook-block").first();
  await block.click();
  await page.keyboard.type("important");
  // Select the word, then press the button. The button must not steal the
  // caret, or it formats nothing at all.
  await page.keyboard.press("Shift+Home");
  await page.getByTestId("notebook-bold").click();
  await waitForSave(page);

  await page.reload();
  await expect(page.getByTestId("notebook-block").first().locator("strong")).toContainText("important");
});

test("a second page is its own page", async ({ page }) => {
  await register(page);
  await page.goto("/school/notebook");

  await page.getByTestId("notebook-block").first().click();
  await page.keyboard.type("First page");
  await waitForSave(page);

  await page.getByTestId("notebook-new-page").click();
  await expect(page.getByTestId("notebook-sheet")).not.toContainText("First page");
  await page.getByTestId("notebook-block").first().click();
  await page.keyboard.type("Second page");
  await waitForSave(page);

  await page.reload();
  const list = page.getByTestId("notebook-pages");
  await expect(list).toContainText("First page");
  await expect(list).toContainText("Second page");

  // Opening the other one brings its own words back, not the ones on screen.
  await list.getByRole("button", { name: /First page/ }).click();
  await expect(page.getByTestId("notebook-sheet")).toContainText("First page");
  await expect(page.getByTestId("notebook-sheet")).not.toContainText("Second page");
});

test("what is drawn with the pencil is still drawn after a reload", async ({ page }) => {
  await register(page);
  await page.goto("/school/notebook");

  const sheet = page.getByTestId("notebook-sheet");
  const box = await sheet.boundingBox();
  if (!box) throw new Error("the sheet has no size");

  await page.getByTestId("notebook-tool-pencil").click();
  await page.mouse.move(box.x + 60, box.y + 160);
  await page.mouse.down();
  for (let step = 1; step <= 10; step += 1) {
    await page.mouse.move(box.x + 60 + step * 14, box.y + 160 + (step % 2) * 20);
  }
  await page.mouse.up();

  await expect(page.getByTestId("notebook-drawing").locator("polyline")).toHaveCount(1);
  await waitForSave(page);

  await page.reload();
  await expect(page.getByTestId("notebook-drawing").locator("polyline")).toHaveCount(1);
});

test("the eraser takes a stroke off, and typing still reaches the words underneath", async ({ page }) => {
  await register(page);
  await page.goto("/school/notebook");

  const sheet = page.getByTestId("notebook-sheet");
  const box = await sheet.boundingBox();
  if (!box) throw new Error("the sheet has no size");

  await page.getByTestId("notebook-tool-marker").click();
  await page.mouse.move(box.x + 80, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x + 200, box.y + 200);
  await page.mouse.up();
  await expect(page.getByTestId("notebook-drawing").locator("polyline")).toHaveCount(1);

  await page.getByTestId("notebook-tool-eraser").click();
  await page.mouse.move(box.x + 140, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x + 150, box.y + 200);
  await page.mouse.up();
  await expect(page.getByTestId("notebook-drawing").locator("polyline")).toHaveCount(0);

  // Back to Type, and the film is transparent to the caret again — which is
  // the one thing that would make this page unusable if it broke.
  await page.getByTestId("notebook-tool-type").click();
  await page.getByTestId("notebook-block").first().click();
  await page.keyboard.type("still typing");
  await expect(page.getByTestId("notebook-sheet")).toContainText("still typing");
});

test("a written page is findable in My Library", async ({ page }) => {
  await register(page);
  await page.goto("/school/notebook");

  await page.getByTestId("notebook-block").first().click();
  await page.keyboard.type("Enzyme inhibition notes");
  await waitForSave(page);

  await page.goto("/library");
  await expect(page.getByText("Enzyme inhibition notes").first()).toBeVisible();
});
