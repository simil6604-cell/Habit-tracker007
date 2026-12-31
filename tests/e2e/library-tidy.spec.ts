import { test, expect, type Page } from "@playwright/test";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { E2E_INVITE_CODE } from "./invite-code";

/**
 * Order in the library, by subject.
 *
 * Reported with a screenshot: sixty cards the app had written itself, every
 * one labelled Biology, and a Biology folder beside them with nothing in it.
 * The button does it in one tap. The tutor's tools do the same and go further,
 * into sections by topic; they are proven in tests/unit/library-tools.test.ts,
 * because this suite has no AI key to reach for them with.
 */

const DB_URL = `file:${path.join(__dirname, "..", "..", "prisma", "test.db")}`;
const prisma = new PrismaClient({ datasources: { db: { url: DB_URL } } });

test.afterAll(async () => {
  await prisma.$disconnect();
});

async function register(page: Page): Promise<string> {
  const email = `e2e_tidy_${Date.now()}@example.com`;
  await page.goto("/register");
  await page.fill('input[name="name"]', "Tidy Test");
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
  await page.waitForURL("/");
  return (await prisma.user.findUniqueOrThrow({ where: { email } })).id;
}

/** Sixty Biology cards on two topics, one English page, one card of no subject. */
async function seed(userId: string) {
  const biology = await prisma.subject.create({ data: { userId, name: "Biology" } });
  const english = await prisma.subject.create({ data: { userId, name: "English Language" } });
  await prisma.flashcard.createMany({
    data: Array.from({ length: 60 }, (_, i) => ({
      userId,
      subjectId: biology.id,
      topic: i < 40 ? "Movement into and out of cells" : "Enzymes",
      front: `Question ${i + 1}`,
      back: `Answer ${i + 1}`,
    })),
  });
  await prisma.flashcard.create({ data: { userId, front: "Nobody's card", back: "No subject" } });
  await prisma.notebookPage.create({ data: { userId, title: "Tone and register", subjectId: english.id } });
}

test("one tap puts everything loose into its subject, and says what stayed", async ({ page }) => {
  const userId = await register(page);
  await seed(userId);
  // Somebody else's loose card, which has to be exactly where it was after.
  const other = await prisma.user.create({ data: { email: `other_${Date.now()}@example.com`, name: "Other", passwordHash: "x" } });
  const otherSubject = await prisma.subject.create({ data: { userId: other.id, name: "Biology" } });
  const theirs = await prisma.flashcard.create({ data: { userId: other.id, subjectId: otherSubject.id, front: "Q", back: "A" } });

  await page.goto("/library");
  await page.getByTestId("set-up-subjects").click();
  await expect(page.getByTestId("set-up-subjects-result")).toContainText("Added 5 folders");

  // Filed by hand first: the button must leave it alone.
  const german = await prisma.libraryFolder.findFirstOrThrow({ where: { userId, name: "German" } });
  const byHand = await prisma.flashcard.findFirstOrThrow({ where: { userId, front: "Question 1" } });
  await prisma.flashcard.update({ where: { id: byHand.id }, data: { folderId: german.id } });

  await page.getByTestId("sort-by-subject").click();
  const result = page.getByTestId("sort-by-subject-result");
  await expect(result).toContainText("59 into Biology");
  await expect(result).toContainText("1 into English");
  await expect(result).toContainText("1 has no subject");

  const shelves = page.getByTestId("library-folders");
  await expect(shelves.getByRole("link", { name: /^Biology/ })).toContainText("59");
  await expect(shelves.getByRole("link", { name: /^Not in a folder/ })).toContainText("1");
  // "English Language" went into the English folder rather than beside it.
  expect(await prisma.libraryFolder.count({ where: { userId } })).toBe(5);
  expect((await prisma.flashcard.findUniqueOrThrow({ where: { id: byHand.id } })).folderId).toBe(german.id);
  expect((await prisma.flashcard.findUniqueOrThrow({ where: { id: theirs.id } })).folderId).toBeNull();
});

test("a card added by hand goes straight into its subject's folder", async ({ page }) => {
  const userId = await register(page);
  await prisma.subject.create({ data: { userId, name: "Biology" } });

  await page.goto("/school/flashcards");
  await page.fill('input[name="front"]', "What is osmosis?");
  await page.fill('input[name="back"]', "Diffusion of water");
  await page.locator('select[name="subjectId"]').selectOption({ label: "Biology" });
  await page.getByRole("button", { name: "Add card" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "What is osmosis?" })).toBeVisible();

  await page.goto("/library");
  await expect(page.getByTestId("library-folders").getByRole("link", { name: /^Biology/ })).toContainText("1");
  await expect(page.getByTestId("sort-by-subject"), "nothing left to sort").toHaveCount(0);
});
