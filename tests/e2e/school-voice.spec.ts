import { test, expect, type Browser, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";

import { E2E_INVITE_CODE } from "./invite-code";

/**
 * Talking to the tutor that actually knows the subject.
 *
 * Voice mode was tested on the coach and nowhere else, and the coach has no
 * tools: it cannot read a syllabus, add an exam or write a flashcard. The
 * page that can is the school one, and that is the page a student talks to.
 * So this covers it there, and covers which voice does the talking —
 * ElevenLabs when a key is set, the browser's own when it is not, and never
 * silence.
 */

type Spoken = { text: string; lang: string };

/**
 * A real, decodable MP3 — 0.3 s of silence, generated with ffmpeg.
 *
 * It has to be genuine audio. Four arbitrary bytes, and even the short
 * base64 frame the hook uses to unlock autoplay, make Chromium's demuxer
 * fail with DEMUXER_ERROR_COULD_NOT_OPEN; the element's `onerror` then fires
 * and the hook falls back to the browser voice — exactly as it should, which
 * is why a fake fixture made this test assert the opposite of the truth.
 */
const SILENT_MP3 = readFileSync(path.join(__dirname, "fixtures", "silent.mp3"));

const VOICES = [
  { name: "Google UK English Female", lang: "en-GB", localService: false, default: true },
  { name: "Google US English", lang: "en-US", localService: false, default: false },
];

/**
 * A browser that can listen and talk, deterministically.
 *
 * Headless Chromium has no speech recognition and no audio device, so
 * without this the page is right to refuse voice mode and there is nothing
 * to test. Audio playback is stubbed for the same reason: a real `play()`
 * rejects here, the hook falls back to the browser voice, and the test
 * would be measuring the container rather than the code.
 */
async function stubSpeech(page: Page) {
  await page.addInitScript((voiceList) => {
    const w = window as unknown as { __spoken: Spoken[]; __played: string[] };
    w.__spoken = [];
    w.__played = [];

    class FakeUtterance {
      text: string;
      lang = "";
      voice: unknown = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }
    (window as unknown as { SpeechSynthesisUtterance: unknown }).SpeechSynthesisUtterance = FakeUtterance;

    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: {
        getVoices: () => voiceList,
        speak: (u: FakeUtterance) => {
          w.__spoken.push({ text: u.text, lang: u.lang });
          setTimeout(() => u.onend?.(), 10);
        },
        cancel: () => {},
        pause: () => {},
        resume: () => {},
        speaking: false,
        pending: false,
        paused: false,
      },
    });

    class FakeRecognition {
      onresult: ((e: unknown) => void) | null = null;
      onerror: ((e: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      continuous = false;
      interimResults = false;
      lang = "en-GB";
      start() {}
      stop() {
        this.onend?.();
      }
    }
    (window as unknown as { SpeechRecognition: unknown }).SpeechRecognition = FakeRecognition;

    // The silent unlock frame plays too; only the real replies are recorded.
    const play = function (this: HTMLMediaElement) {
      if (!this.src.startsWith("data:")) w.__played.push(this.src);
      setTimeout(() => this.onended?.(new Event("ended")), 10);
      return Promise.resolve();
    };
    HTMLMediaElement.prototype.play = play as HTMLMediaElement["play"];
  }, VOICES);
}

async function signedIn(browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await stubSpeech(page);
  await page.goto("/register");
  await page.fill('input[name="name"]', "Voice Test");
  await page.fill('input[name="email"]', `e2e_schoolvoice_${Date.now()}@example.com`);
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
  return page;
}

const spoken = (page: Page) => page.evaluate(() => (window as unknown as { __spoken: Spoken[] }).__spoken);
const played = (page: Page) => page.evaluate(() => (window as unknown as { __played: string[] }).__played);

test("the tutor that has the tools is the one you can talk to", async ({ browser }) => {
  const page = await signedIn(browser);
  await page.goto("/school");

  const button = page.getByTestId("voice-mode");
  await expect(button).toBeVisible();
  await expect(button).toBeEnabled();

  // Voice is never a mode you get stuck in.
  await button.click();
  await expect(page.getByRole("button", { name: /End voice chat/ })).toBeVisible();
  await page.getByRole("button", { name: /End voice chat/ }).click();
  await expect(page.getByTestId("voice-mode")).toBeEnabled();

  await page.context().close();
});

test("with an ElevenLabs key set, the human voice does the talking", async ({ browser }) => {
  const page = await signedIn(browser);

  const asked: string[] = [];
  await page.route("**/api/voice", async (route) => {
    asked.push(String(JSON.parse(route.request().postData() ?? "{}").text ?? ""));
    await route.fulfill({ status: 200, contentType: "audio/mpeg", body: SILENT_MP3 });
  });

  await page.goto("/school");
  await page.getByTestId("voice-mode").click();

  // It opens the conversation itself — there is a turn to answer rather than
  // a silent microphone.
  await expect.poll(async () => asked.length, { timeout: 10_000 }).toBe(1);
  expect(asked[0].length).toBeGreaterThan(0);

  await expect.poll(async () => (await played(page)).length, { timeout: 10_000 }).toBe(1);
  // And the robot voice stays out of it.
  expect(await spoken(page)).toEqual([]);

  await page.context().close();
});

test("with no key set, it says the same thing in the browser's own voice", async ({ browser }) => {
  const page = await signedIn(browser);

  let asked = 0;
  await page.route("**/api/voice", async (route) => {
    asked++;
    await route.fulfill({ status: 503, body: "No human voice configured" });
  });

  await page.goto("/school");
  await page.getByTestId("voice-mode").click();

  await expect.poll(async () => (await spoken(page)).length, { timeout: 10_000 }).toBe(1);
  expect((await spoken(page))[0].text.length).toBeGreaterThan(0);
  expect(await played(page)).toEqual([]);
  expect(asked).toBe(1);

  await page.context().close();
});
