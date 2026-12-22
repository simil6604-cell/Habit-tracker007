import { test, expect, type Page } from "@playwright/test";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { E2E_INVITE_CODE } from "./invite-code";

/**
 * The exams you are actually revising for.
 *
 * The list held a fortnight. A Cambridge candidate books papers more than
 * a year out, so in December the card for a June series was simply empty —
 * and because the row in that card is the only way to delete an exam, a
 * wrong entry could be neither seen nor removed. The window hid the
 * mistake and the means of fixing it at the same time.
 */

function testPrisma() {
  return new PrismaClient({
    datasources: { db: { url: `file:${path.join(__dirname, "..", "..", "prisma", "test.db")}` } },
  });
}

async function register(page: Page): Promise<string> {
  const email = `e2e_horizon_${Date.now()}@example.com`;
  await page.goto("/register");
  await page.fill('input[name="name"]', "Horizon Test");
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

function examCard(page: Page) {
  return page.getByTestId("exam-panel");
}

/** June the 7th, so many years from now. Written as the date input wants it. */
function juneIn(yearsAhead: number): { value: string; year: number } {
  const year = new Date().getFullYear() + yearsAhead;
  return { value: `${year}-06-07`, year };
}

async function addExam(page: Page, title: string, date: string) {
  const card = examCard(page);
  await card.locator('input[name="title"]').fill(title);
  await card.locator('input[name="date"]').fill(date);
  await card.getByRole("button", { name: "Add" }).click();
  // Wait for the row before touching the form again: the server action
  // re-renders the page and clears whatever was typed in the meantime,
  // which shows up as the browser refusing an empty required field.
  await expect(card.getByText(title)).toBeVisible();
}

test("an exam a year and a half away is in the list, and can be deleted from it", async ({ page }) => {
  const email = await register(page);
  await page.goto("/school");

  const june = juneIn(1);
  await addExam(page, "Economics 9708 Paper 3", june.value);

  // Visible at all, which is what the fortnight window took away.
  const card = examCard(page);
  await expect(card.getByText("Economics 9708 Paper 3")).toBeVisible();

  // And removable: this row holds the only delete in the app.
  await card.locator("li", { hasText: "Economics 9708 Paper 3" }).locator('button[type="submit"]').click();
  await expect(card.getByText("Economics 9708 Paper 3")).toHaveCount(0);

  const prisma = testPrisma();
  try {
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(await prisma.exam.findMany({ where: { userId: user.id } })).toEqual([]);
  } finally {
    await prisma.$disconnect();
  }
});

test("the same day in two different years does not read the same", async ({ page }) => {
  await register(page);
  await page.goto("/school");

  const as = juneIn(1);
  const aLevel = juneIn(2);
  await addExam(page, "Economics AS Paper 2", as.value);
  await addExam(page, "Economics A Level Paper 4", aLevel.value);

  // Both are the 7th of June. Without the year on the badge a student
  // reads two identical dates and cannot tell which paper is next year's.
  const card = examCard(page);
  await expect(card.getByText(`Jun 7, ${as.year}`)).toBeVisible();
  await expect(card.getByText(`Jun 7, ${aLevel.year}`)).toBeVisible();
});
