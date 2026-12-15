import { test, expect, type Page } from "@playwright/test";
import { E2E_INVITE_CODE } from "./invite-code";

/**
 * A lesson a day, taught and then asked about.
 *
 * Asked for in one line: teach me and test me every day, a different topic and
 * a different subject, according to my study plan, until I have understood it.
 *
 * It is the chat the student already has, with a brief: one topic for the day,
 * taught from their own notes and cards, then one question at a time. So what
 * is worth proving here is the part that is this app's rather than the tutor's
 * — that a topic is picked and named, that starting it opens a conversation of
 * its own, and that there is exactly one a day however many times the page is
 * opened.
 *
 * This server runs with no AI key, so the teaching itself comes back as the
 * app's own line about the AI not being connected. What a real lesson sounds
 * like is a prompt, and prompts are tested where they are written.
 */

async function register(page: Page) {
  const email = `e2e_lesson_${Date.now()}@example.com`;
  await page.goto("/register");
  await page.fill('input[name="name"]', "Lesson Test");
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

async function addTopic(page: Page, subject: string, topic: string) {
  await page.goto("/school");
  await page.fill('input[placeholder="Subject name"]', subject);
  await page.click('button:has-text("Add subject")');
  await page.getByText(subject, { exact: true }).first().click();
  await page.fill('input[placeholder="e.g. Algebra"]', topic);
  await page.click('button:has-text("Add topic")');
  await expect(page.getByRole("cell", { name: new RegExp(topic) })).toBeVisible({ timeout: 15_000 });
}

test("with nothing to teach, it offers no lesson rather than an empty one", async ({ page }) => {
  await register(page);
  await page.goto("/school#school-ai");
  // The panel has finished looking: the chat list is always there, the lesson
  // card only when there is something to teach.
  await expect(page.getByTestId("chat-history")).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1_500);
  await expect(page.getByTestId("todays-lesson")).toHaveCount(0);
});

test("a topic is picked, named, and taught in a conversation of its own", async ({ page }) => {
  await register(page);
  await addTopic(page, "Economics", "Price elasticity of demand");

  await page.goto("/school#school-ai");
  const card = page.getByTestId("todays-lesson");
  await expect(card).toBeVisible({ timeout: 30_000 });
  // It says what today is about, and why that is today's.
  await expect(card).toContainText("Price elasticity of demand");
  await expect(card).toContainText("Economics");
  await expect(card).toContainText(/furthest from/);

  await page.getByTestId("start-lesson").click();

  // The lesson begins without the student having to type anything.
  const transcript = page.getByTestId("school-ai-messages");
  await expect(transcript).toContainText("Start today's lesson", { timeout: 60_000 });
  await expect(transcript).toContainText(/needs a connected AI service/i, { timeout: 60_000 });

  // And it is its own conversation, named for the day and the topic.
  await page.getByTestId("chat-history-toggle").click();
  await expect(page.getByTestId("chat-history")).toContainText(/Lesson .* Price elasticity of demand/, {
    timeout: 30_000,
  });
});

test("there is one lesson a day, however many times the page is opened", async ({ page }) => {
  await register(page);
  await addTopic(page, "Economics", "Price elasticity of demand");

  await page.goto("/school#school-ai");
  await expect(page.getByTestId("todays-lesson")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("start-lesson").click();
  await expect(page.getByTestId("school-ai-messages")).toContainText("Start today's lesson", { timeout: 60_000 });

  await page.reload();
  const card = page.getByTestId("todays-lesson");
  await expect(card).toBeVisible({ timeout: 30_000 });
  // The same lesson, carried on rather than started again — a second one
  // would mean the day's topic changed because they refreshed.
  await expect(card).toContainText("Price elasticity of demand");
  await expect(page.getByTestId("start-lesson")).toContainText("Carry on");

  await page.reload();
  await expect(page.getByTestId("todays-lesson")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("chat-history-toggle").click();
  await expect(page.getByTestId("chat-history").getByText(/^Lesson /)).toHaveCount(1);
});
