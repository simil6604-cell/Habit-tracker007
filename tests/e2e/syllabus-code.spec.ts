import { test, expect, type Page } from "@playwright/test";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { E2E_INVITE_CODE } from "./invite-code";

/**
 * The four digits the whole syllabus lookup turns on.
 *
 * Without a code the app has only a subject's name, and Cambridge publishes
 * several syllabuses under most names — IGCSE Biology is 0610 and 0970,
 * Mathematics 0580 and 0980 — which are different papers. So the code has
 * to be settable, has to survive a reload, and has to refuse anything that
 * is not a code: it goes into a URL the app composes.
 */

function testPrisma() {
  return new PrismaClient({
    datasources: { db: { url: `file:${path.join(__dirname, "..", "..", "prisma", "test.db")}` } },
  });
}

async function register(page: Page): Promise<string> {
  const email = `e2e_syllabus_${Date.now()}@example.com`;
  await page.goto("/register");
  await page.fill('input[name="name"]', "Syllabus Test");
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

async function aSubjectFor(email: string) {
  const prisma = testPrisma();
  try {
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    const subject = await prisma.subject.create({
      data: { userId: user.id, name: "Biology", level: "A_LEVEL", isExamSubject: true },
    });
    return subject.id;
  } finally {
    await prisma.$disconnect();
  }
}

async function storedCode(email: string, subjectId: string) {
  const prisma = testPrisma();
  try {
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    const subject = await prisma.subject.findFirstOrThrow({ where: { id: subjectId, userId: user.id } });
    return subject.syllabusCode;
  } finally {
    await prisma.$disconnect();
  }
}

test("a syllabus code can be set and comes back after a reload", async ({ page }) => {
  const email = await register(page);
  const subjectId = await aSubjectFor(email);

  await page.goto(`/school/subjects/${subjectId}`);
  const field = page.getByTestId(`syllabus-code-${subjectId}`);
  await expect(field).toBeVisible();

  await field.fill("9700");
  await field.blur();
  await expect(page.getByText("Reading syllabus 9700")).toBeVisible();

  // Written, not just shown.
  expect(await storedCode(email, subjectId)).toBe("9700");
  await page.reload();
  await expect(page.getByTestId(`syllabus-code-${subjectId}`)).toHaveValue("9700");
});

test("anything that is not a code never reaches the database", async ({ page }) => {
  const email = await register(page);
  const subjectId = await aSubjectFor(email);

  await page.goto(`/school/subjects/${subjectId}`);
  const field = page.getByTestId(`syllabus-code-${subjectId}`);

  // The box itself keeps out everything but digits, and caps at four, so
  // the one thing left to try is too few of them.
  await field.fill("Biology 9700/12");
  await expect(field).toHaveValue("9700");

  await field.fill("97");
  await field.blur();
  await expect(page.getByText(/four digits/i)).toBeVisible();
  expect(await storedCode(email, subjectId)).toBeNull();
});
