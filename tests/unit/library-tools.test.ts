import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";

/**
 * The tutor putting the library in order, against a real database.
 *
 * The other tools are tested with Prisma mocked, because all they do is add a
 * row. These move rows that are already there — which ones moved, which stayed,
 * and whose they were is the whole question, and a mock would only repeat back
 * what the test told it.
 */

const dir = mkdtempSync(path.join(tmpdir(), "momentum-library-"));
let prisma: PrismaClient;
let schoolAITools: typeof import("@/lib/school/ai-tools").schoolAITools;

beforeAll(async () => {
  process.env.DATABASE_URL = `file:${path.join(dir, "test.db")}`;
  execFileSync("npx", ["prisma", "db", "push", "--skip-generate"], { env: process.env, stdio: "pipe" });
  ({ prisma } = await import("@/lib/db/prisma"));
  ({ schoolAITools } = await import("@/lib/school/ai-tools"));
}, 60_000);

afterAll(async () => {
  await prisma?.$disconnect();
  rmSync(dir, { recursive: true, force: true });
});

/** Sixty Biology cards on two topics, one English page, one card of no subject. */
async function student(email: string): Promise<string> {
  const { id: userId } = await prisma.user.create({ data: { email, name: "Test", passwordHash: "x" } });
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
  return userId;
}

it("can look, tidy, and split a subject into sections by topic", async () => {
  const userId = await student("me@example.com");
  const stranger = await student("them@example.com");
  const { tools, done } = schoolAITools(userId);
  const run = (name: string, input: Record<string, unknown>) => tools.find((t) => t.name === name)!.run(input);
  const move = (over: Record<string, string>) => ({ subject: "", topic: "", about: "", folder: "Biology", section: "", ...over });

  const looked = await run("look_at_library", {});
  expect(looked.message).toContain("62 things in the library, 62 of them in no folder");
  expect(looked.message).toContain("Movement into and out of cells (40); Enzymes (20)");
  expect(done, "looking is not doing").toEqual([]);

  const tidied = await run("tidy_library", { subject: "" });
  expect(tidied.message).toContain("60 into Biology");

  const split = await run("file_in_library", {
    moves: [
      move({ subject: "Bio", topic: "Enzymes", section: "Enzymes" }),
      move({ subject: "Biology", topic: "movement into", section: "Movement in cells" }),
      move({ subject: "Chemistry", folder: "Science" }),
      move({ topic: "Photosynthesis", folder: "Plants" }),
      move({ folder: "Past papers" }),
    ],
    move_filed: false,
  });
  expect(split.ok).toBe(true);
  expect(split.message).toContain("Biology → Enzymes: 20 moved");
  expect(split.message).toContain("Biology → Movement in cells: 40 moved");
  expect(split.message).toContain('No subject called "Chemistry"');

  // The one asked for on its own exists; the two that matched nothing do not.
  const names = (await prisma.libraryFolder.findMany({ where: { userId } })).map((folder) => folder.name).sort();
  expect(names).toEqual(["Biology", "English Language", "Past papers"]);

  // What is sorted stays sorted unless moving it is what was asked for.
  const again = { moves: [move({ topic: "Enzymes", folder: "Revision" })] };
  expect((await run("file_in_library", { ...again, move_filed: false })).ok).toBe(false);
  expect((await run("file_in_library", { ...again, move_filed: true })).message).toContain("Revision: 20 moved");

  expect(done.join("\n")).toContain("60 into Biology");
  // Sixty-two things of somebody else's, all exactly as loose as they were.
  expect(await prisma.flashcard.count({ where: { userId: stranger, folderId: null } })).toBe(61);
  expect(await prisma.libraryFolder.count({ where: { userId: stranger } })).toBe(0);
});
