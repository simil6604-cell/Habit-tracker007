import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Walks the schema on every run and fails when a table this account owns is
 * missing from the backup, the wipe, or the restore.
 *
 * This is the bug class that has no symptom until it matters. A new model gets
 * added, the feature works, the backup downloads without complaint — and the
 * day someone restores it, that feature's data is simply not there. It cost
 * the timetable once already (three separate faces of the same miss), and it
 * had just cost the school-AI conversation and the saved drill videos when
 * this test was written.
 */

const root = path.join(__dirname, "..", "..");
const schema = readFileSync(path.join(root, "prisma", "schema.prisma"), "utf8");
const backupSrc = readFileSync(path.join(root, "src", "lib", "export", "backup.ts"), "utf8");
const restoreSrc = readFileSync(path.join(root, "src", "lib", "export", "restore.ts"), "utf8");

/**
 * Tables deliberately left out of part of this, each with the reason and the
 * exact checks it opts out of.
 *
 * Granular on purpose: "not in the backup" and "not wiped by a restore" are
 * different decisions, and a single opt-out would quietly excuse both.
 */
type Skip = "backup" | "wipe" | "restore";
const EXCLUDED: Record<string, { reason: string; skip: Skip[] }> = {
  Account: {
    reason: "sign-in credentials — stripped from every backup on purpose, and a restore must not touch how you sign in",
    skip: ["backup", "wipe", "restore"],
  },
  Session: {
    reason: "live sign-in sessions — stripped from every backup, and wiping them would sign you out mid-restore",
    skip: ["backup", "wipe", "restore"],
  },
  GoogleAccount: {
    reason:
      "live Google access and refresh tokens — a backup is a file that gets downloaded, emailed to yourself and left in a folder, and a refresh token in one is a working key to a school Google account, so it is stripped exactly like the sign-in credentials above. Not wiped either: a restore writes none of this back, so wiping would silently disconnect Google with nothing in the restored file to explain why, and the connection is one button to make again.",
    skip: ["backup", "wipe", "restore"],
  },
  TimetableSlot: {
    reason:
      "has a userId but no relation on User, so it cannot be included through the user query — loaded and restored by its own query instead",
    skip: ["backup", "restore"],
  },
  Syllabus: {
    reason:
      "a cached copy of Cambridge's own published syllabus, which is public, identical for everyone sitting it, and re-read on demand. Backing it up would put a hundred kilobytes of someone else's document into every backup, per subject, to preserve nothing that cannot be fetched again in a second. It IS wiped, so a restore leaves no half-stale copy behind — the next question re-reads it from Cambridge.",
    skip: ["backup", "restore"],
  },
  SchoolAIUpload: {
    reason:
      "photos uploaded to the school AI but not yet sent — scratch that lives for hours, so backing it up would carry rows whose files a restore never writes. Not wiped either: a restore deletes no photo files, so dropping the rows would strand their files with nothing left that knows they exist. Left alone, the sweep takes row and file together within a day.",
    skip: ["backup", "wipe", "restore"],
  },
};

function skips(model: string, check: Skip): boolean {
  return EXCLUDED[model]?.skip.includes(check) ?? false;
}

type Model = { name: string; body: string };

const models: Model[] = [...schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)].map((m) => ({
  name: m[1],
  body: m[2],
}));

const userBody = models.find((m) => m.name === "User")?.body ?? "";

/** The field name a model hangs off User by, e.g. SchoolAIMessage → schoolAIMessages. */
function relationField(model: string): string | null {
  const match = userBody.match(new RegExp(`^\\s*(\\w+)\\s+${model}(\\[\\]|\\?)?\\s*$`, "m"));
  return match ? match[1] : null;
}

/** How Prisma Client names the model: first letter lowercased. */
function clientName(model: string): string {
  return model.charAt(0).toLowerCase() + model.slice(1);
}

const ownedModels = models.filter((m) => m.name !== "User" && /^\s*userId\s+String/m.test(m.body)).map((m) => m.name);

const backedUp = ownedModels.filter((m) => !skips(m, "backup"));
const wiped = ownedModels.filter((m) => !skips(m, "wipe"));
const restored = ownedModels.filter((m) => !skips(m, "restore"));

describe("every table this account owns is in the backup", () => {
  it("finds the schema's user-owned tables at all", () => {
    // A regex that silently matched nothing would make every test below pass.
    expect(ownedModels).toContain("Subject");
    expect(ownedModels).toContain("SchoolAIMessage");
    expect(ownedModels.length).toBeGreaterThan(20);
  });

  it.each(backedUp)("%s hangs off User, so the backup query can reach it", (model) => {
    expect(relationField(model), model).not.toBeNull();
  });

  it.each(backedUp)("%s is included in the backup", (model) => {
    const field = relationField(model);
    expect(field, model).not.toBeNull();
    // Included directly, or nested under a parent that is (topics under
    // subjects, set logs under sessions, and so on).
    expect(backupSrc, `${model} (${field}) missing from loadBackupData`).toMatch(
      new RegExp(`\\b${field}:\\s*(true|\\{)`)
    );
  });

  it.each(wiped)("%s is wiped before a restore writes over it", (model) => {
    expect(restoreSrc, `${model} missing from the restore wipe`).toContain(
      `tx.${clientName(model)}.deleteMany({ where: { userId } })`
    );
  });

  it.each(restored)("%s is written back by a restore", (model) => {
    expect(restoreSrc, `${model} is never created during a restore`).toContain(`tx.${clientName(model)}.create(`);
  });

  it("explains every exclusion, so the list can't become a place to hide things", () => {
    for (const [model, { reason, skip }] of Object.entries(EXCLUDED)) {
      expect(ownedModels, `${model} is excluded but no longer exists`).toContain(model);
      expect(reason.length, model).toBeGreaterThan(20);
      expect(skip.length, `${model} is listed but opts out of nothing`).toBeGreaterThan(0);
    }
  });

  // An exclusion that skips everything is indistinguishable from the table not
  // existing, so a full opt-out has to be a deliberate, stated decision rather
  // than the easy way past a failing row.
  it("keeps checking the parts an exclusion did not opt out of", () => {
    // TimetableSlot opts out of the backup query it cannot be reached through,
    // and is still required to be wiped.
    expect(wiped).toContain("TimetableSlot");
    expect(backedUp).not.toContain("TimetableSlot");
  });

  // Skipping the wipe check only says "don't require it" — it does not stop
  // someone adding one back, and adding one here looks like tidying up. It
  // isn't: a restore deletes no photo files, so dropping these rows strands
  // their files with nothing left that knows they exist.
  it("does not wipe staged uploads, because a restore would strand their files", () => {
    expect(restoreSrc).not.toContain("tx.schoolAIUpload.deleteMany");
    expect(restoreSrc, "the reason has to survive next to the code").toMatch(
      /SchoolAIUpload is deliberately NOT wiped/
    );
  });

  it("never puts a Google token in a backup", () => {
    // The exclusion above is a claim about intent; this is the fact. If the
    // table is ever added to the backup query, a refresh token for a school
    // Google account starts travelling in a file people email to themselves.
    expect(backupSrc).not.toContain("googleAccount");
    expect(backupSrc).not.toContain("refreshToken");
  });

  it("spells out the reasoning for the tables that opt out of everything", () => {
    const total = Object.entries(EXCLUDED).filter(([, e]) => e.skip.length === 3);
    for (const [model, { reason }] of total) {
      // Three checks skipped is the strongest claim on this list, so the
      // reason has to account for all three, not wave at one of them.
      expect(reason.length, `${model} opts out of everything on a one-liner`).toBeGreaterThan(80);
    }
    // Pinned on purpose: a new table that opts out of all three has to be
    // added here by hand, which is the moment someone has to justify it.
    // GoogleAccount joined the list when Classroom was connected — it holds
    // live tokens, which belong with the sign-in credentials, not the data.
    expect(total.map(([m]) => m).sort()).toEqual(["Account", "GoogleAccount", "SchoolAIUpload", "Session"]);
  });
});
