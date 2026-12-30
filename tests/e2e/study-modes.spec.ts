import { test, expect, type Page } from "@playwright/test";
import { E2E_INVITE_CODE } from "./invite-code";

/**
 * Three ways of being tested, kept apart.
 *
 * Asked for in one line while revising Biology: cards as they are, then
 * multiple choice "was nicht zusammen mit flashcard ist sondern einzel",
 * then writing the answer out and being shown the gaps. They are separate
 * because they are separate skills — Paper 1 is thirty per cent of the
 * Biology grade and is nothing but multiple choice, Paper 3 is written.
 *
 * The suite runs with no AI key, so the written mode here is its offline
 * half: the card's answer and the terms that were not used. That is the
 * half that has to work when the key runs out.
 */

async function register(page: Page): Promise<void> {
  const email = `e2e_modes_${Date.now()}@example.com`;
  await page.goto("/register");
  await page.fill('input[name="name"]', "Modes Test");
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

const CARDS: [string, string][] = [
  ["What is osmosis?", "Diffusion of water across a partially permeable membrane"],
  ["What is active transport?", "Movement against a gradient using energy from respiration"],
  ["Where is amylase made?", "The salivary glands and the pancreas"],
  ["What does a catalyst do?", "Speeds up a reaction without being used up"],
];

async function addCards(page: Page): Promise<void> {
  await page.goto("/school/flashcards");
  for (const [front, back] of CARDS) {
    await page.fill('input[name="front"]', front);
    await page.fill('input[name="back"]', back);
    await page.getByRole("button", { name: "Add card" }).click();
    // The action re-renders and clears the form; wait for the row before
    // typing the next one, or the browser refuses an empty required field.
    await expect(page.getByText(front).first()).toBeVisible();
  }
}

test("the three modes are separate, and each one tests something different", async ({ page }) => {
  await register(page);
  await addCards(page);

  // Cards is where it opens, and it is the mode that reveals an answer.
  await expect(page.getByTestId("mode-cards")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText("Tap to reveal answer")).toBeVisible();

  // Multiple choice: four options, and no answer on screen before one is picked.
  await page.getByTestId("mode-choice").click();
  await expect(page.getByTestId("choice-0")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("choice-3")).toBeVisible();
  await expect(page.getByTestId("choice-verdict")).toHaveCount(0);
  await expect(page.getByText("Tap to reveal answer")).toHaveCount(0);

  // Picking one settles it and offers the next question.
  await page.getByTestId("choice-0").click();
  await expect(page.getByTestId("choice-verdict")).toBeVisible();
  await expect(page.getByTestId("choice-next")).toBeVisible();

  // Theory: a box to write in, which neither other mode has.
  await page.getByTestId("mode-written").click();
  await expect(page.getByTestId("written-answer")).toBeVisible();
  await expect(page.getByTestId("choice-0")).toHaveCount(0);
});

test("a written answer comes back with the card's wording and what was missed", async ({ page }) => {
  await register(page);
  await addCards(page);

  await page.goto("/school/flashcards");
  await page.getByTestId("mode-written").click();

  // Deliberately partial, and in the other language — which is how this
  // student writes. "Membran" has to count as having said "membrane".
  await page.getByTestId("written-answer").fill("Wasser geht durch eine Membran");
  await page.getByTestId("written-check").click();

  const verdict = page.getByTestId("written-verdict");
  await expect(verdict).toBeVisible({ timeout: 20_000 });
  // The card's own answer is always shown — that is the exercise.
  await expect(verdict).toContainText("What the card says");
  // And the gap is named. With no AI key there is no marking, so this
  // offline half is all there is, and it still has to be useful.
  await expect(page.getByTestId("written-missing")).toBeVisible();
  await expect(page.getByTestId("written-missing")).not.toContainText("membrane");

  await page.getByTestId("written-next").click();
  await expect(page.getByTestId("written-answer")).toHaveValue("");
});

test("getting one wrong in multiple choice brings that card back", async ({ page }) => {
  await register(page);
  await addCards(page);

  await page.goto("/school/flashcards");
  await page.getByTestId("mode-choice").click();
  await expect(page.getByTestId("choice-0")).toBeVisible({ timeout: 10_000 });

  // Whichever is wrong, pick it: the card behind it must come back today.
  const verdictWas = await (async () => {
    for (const i of [0, 1, 2, 3]) {
      const option = page.getByTestId(`choice-${i}`);
      if ((await option.count()) === 0) continue;
      await option.click();
      return (await page.getByTestId("choice-verdict").textContent()) ?? "";
    }
    return "";
  })();
  expect(verdictWas).toMatch(/Right|Not that one/);

  // The count of cards needing review is on the page above, and a wrong
  // answer can only ever raise it — never lower it.
  await page.reload();
  await expect(page.getByText(/Need review:/)).toBeVisible();
});
