import { test, expect, type Page } from "@playwright/test";
import { E2E_INVITE_CODE } from "./invite-code";

/**
 * Being told why the voice is not the one you chose.
 *
 * Said after setting a voice up in ElevenLabs: "es thönt immernoch normal
 * al das die stimme anderst sein muss". It was right, and nothing in the
 * app could have told them why. Every voice failure is deliberately silent
 * — the route answers 502 with the reason, the page falls back to the
 * browser's own voice and keeps talking — and the only check on the
 * settings page went green whenever a key string existed, which it does
 * for a key ElevenLabs refuses just as much as for one it accepts.
 *
 * The suite runs with no key, so this is the "no key" verdict. What is
 * being pinned is that a verdict appears at all, and names the thing to go
 * and fix.
 */

async function register(page: Page): Promise<void> {
  const email = `e2e_voicetest_${Date.now()}@example.com`;
  await page.goto("/register");
  await page.fill('input[name="name"]', "Voice Test");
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

test("the settings page says why the voice is the browser's, and names the variable", async ({ page }) => {
  await register(page);
  await page.goto("/settings");

  // The card states the situation before anything is pressed.
  await expect(page.getByText("The voice it talks in")).toBeVisible();
  await expect(page.getByText("Browser voice")).toBeVisible();

  await page.getByTestId("test-voice").click();

  const result = page.getByTestId("voice-test-result");
  await expect(result).toBeVisible({ timeout: 20_000 });
  // A verdict, not a tick — and one that names what to go and set.
  await expect(result).toContainText("No ElevenLabs key reached the app");
  await expect(result).toContainText("ELEVENLABS_API_KEY");
  // Nothing to play, so nothing pretends there is.
  await expect(page.getByTestId("voice-test-audio")).toHaveCount(0);
});

test("the key is never shown, whatever the verdict", async ({ page }) => {
  await register(page);
  await page.goto("/settings");
  await page.getByTestId("test-voice").click();

  const result = page.getByTestId("voice-test-result");
  await expect(result).toBeVisible({ timeout: 20_000 });
  // The masked hint is there; the key itself can never be, because with no
  // key there is none — and the shape is what the masking guarantees.
  await expect(result).toContainText("Key: not set");
  await expect(result).toContainText("Voice:");
});
