import { test, expect, type Page } from "@playwright/test";
import { E2E_INVITE_CODE } from "./invite-code";

/**
 * The plan reaching the planner.
 *
 * Reported in five words while revising: "Bei Study planner steht aber
 * garnichts drauf". Plans were built, days were written, and the one page
 * in the app that shows a day as hours read a different table and stayed
 * empty for ever. The plan said what to do; nothing said when.
 *
 * Built here through the button rather than seeded, because what is being
 * tested is the wiring between the two. The suite runs with no AI key on
 * purpose, so this is the rule-based plan — which is the half that has to
 * work when the key runs out.
 */

async function register(page: Page): Promise<string> {
  const email = `e2e_planner_${Date.now()}@example.com`;
  await page.goto("/register");
  await page.fill('input[name="name"]', "Planner Test");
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
  return email;
}

/** `yyyy-MM-dd`, the given number of days from today. */
function inDays(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

async function addExamAndBuildPlan(page: Page, title: string): Promise<string> {
  await page.goto("/school");
  const card = page.getByTestId("exam-panel");
  await card.locator('input[name="title"]').fill(title);
  await card.locator('input[name="date"]').fill(inDays(10));
  await card.getByRole("button", { name: "Add" }).click();
  await expect(card.getByText(title)).toBeVisible();

  await page.getByTestId("open-plan-builder").click();
  // The only exam this account has, so the first option is it. Its label
  // carries the subject and date too, which is why it is not matched by name.
  await page.getByTestId("plan-exam-select").selectOption({ index: 0 });
  await page.getByRole("button", { name: "Build it" }).click();
  await page.waitForURL("**/school/plan/**", { timeout: 30_000 });
  await expect(page.getByTestId("exam-plan-days").locator("li").first()).toBeVisible();
  return page.url();
}

test("a plan built on the school page turns up in the planner as blocks with a time", async ({ page }) => {
  await register(page);
  await addExamAndBuildPlan(page, "Biology 0610 Paper 3");

  await page.goto("/school/planner");

  // The day the plan ends on is the one with a fixed wording, so it is the
  // one worth pinning: if the blocks never reached this table, it is absent.
  await expect(page.getByText("Final review — no new material")).toBeVisible();

  // A block, not a to-do: it carries a start and an end, which is the whole
  // point of it being here rather than only on the plan page.
  await expect(page.getByText(/\d{1,2}:\d{2}\s*[–-]\s*\d{1,2}:\d{2}/).first()).toBeVisible();

  // And it survives a reload, so it is in the database and not a render.
  await page.reload();
  await expect(page.getByText("Final review — no new material")).toBeVisible();
});

test("deleting the plan takes its blocks out of the planner with it", async ({ page }) => {
  await register(page);
  const planUrl = await addExamAndBuildPlan(page, "Mathematics 0580 Paper 1");

  await page.goto("/school/planner");
  await expect(page.getByText("Final review — no new material")).toBeVisible();

  // Back to the plan and delete the whole thing.
  await page.goto(planUrl);
  await page.getByTestId("delete-plan").click();
  await page.getByTestId("confirm-delete-plan").click();
  await page.waitForURL("**/school", { timeout: 15_000 });

  // The planner is clean again. A deleted plan leaving its hours behind
  // would be worse than never writing them: nothing on screen would say
  // where they came from or how to get rid of them.
  await page.goto("/school/planner");
  await expect(page.getByText("Final review — no new material")).toHaveCount(0);
});
