import { test, expect, type Page } from "@playwright/test";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { E2E_INVITE_CODE } from "./invite-code";

/**
 * Morning or afternoon, stored as its own thing.
 *
 * Before this it could only be written into the exam's title, where the
 * app cannot read it — and a student with two papers in one day needs to
 * know which of them is first. Cambridge publishes the session and not a
 * clock time, so that is what is stored.
 */

function testPrisma() {
  return new PrismaClient({
    datasources: { db: { url: `file:${path.join(__dirname, "..", "..", "prisma", "test.db")}` } },
  });
}

async function register(page: Page): Promise<string> {
  const email = `e2e_session_${Date.now()}@example.com`;
  await page.goto("/register");
  await page.fill('input[name="name"]', "Session Test");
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

async function storedExams(email: string) {
  const prisma = testPrisma();
  try {
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    return prisma.exam.findMany({ where: { userId: user.id }, orderBy: { title: "asc" } });
  } finally {
    await prisma.$disconnect();
  }
}

/** A date inside the fortnight the School page lists. */
function soon(days: number): string {
  const when = new Date();
  when.setDate(when.getDate() + days);
  return when.toISOString().slice(0, 10);
}

/**
 * The exam card, and nothing else on the page.
 *
 * The homework form one card over has a field called "title" too, so an
 * unscoped fill types the exam into homework and then presses Add on a
 * third form entirely.
 */
function examCard(page: Page) {
  return page.getByTestId("exam-panel");
}

async function addExam(page: Page, title: string, date: string, session: string) {
  const card = examCard(page);
  await card.locator('input[name="title"]').fill(title);
  await card.locator('input[name="date"]').fill(date);
  if (session) await card.locator('select[name="session"]').selectOption(session);
  await card.getByRole("button", { name: "Add" }).click();
  await expect(card.getByText(title)).toBeVisible();
}

test("two papers on one day are told apart by their session", async ({ page }) => {
  const email = await register(page);
  await page.goto("/school");

  const day = soon(5);
  await addExam(page, "Biology Paper 3", day, "AM");
  await addExam(page, "Maths Paper 1", day, "PM");

  // Shown, so the student can see which one is first.
  const card = examCard(page);
  await expect(card.getByText(/morning/)).toBeVisible();
  await expect(card.getByText(/afternoon/)).toBeVisible();

  // Stored, so the rest of the app can read it.
  const exams = await storedExams(email);
  expect(exams.map((e) => [e.title, e.session])).toEqual([
    ["Biology Paper 3", "AM"],
    ["Maths Paper 1", "PM"],
  ]);

  await page.reload();
  await expect(examCard(page).getByText(/morning/)).toBeVisible();
});

test("an exam with no session given is still saved", async ({ page }) => {
  const email = await register(page);
  await page.goto("/school");

  await addExam(page, "Chemistry mock", soon(6), "");

  const exams = await storedExams(email);
  expect(exams).toHaveLength(1);
  expect(exams[0].session).toBeNull();
  await expect(examCard(page).getByText(/morning|afternoon/)).toHaveCount(0);
});
