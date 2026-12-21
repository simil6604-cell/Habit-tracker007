import { describe, expect, it } from "vitest";
import { readSession, sessionLabel } from "@/lib/school/exam-session";

/**
 * Which half of the day an exam is sat in.
 *
 * It exists because the alternative — a clock time on the exam's own
 * timestamp — is wrong twice over here: an exam board publishes AM and PM
 * and never 09:00, and this app already reads a midnight timestamp as "no
 * time given", which is only true while every row is written in UTC.
 */
describe("reading an exam session", () => {
  it("takes the two sessions there are", () => {
    expect(readSession("AM")).toBe("AM");
    expect(readSession("PM")).toBe("PM");
  });

  it("takes them however they were typed", () => {
    expect(readSession("am")).toBe("AM");
    expect(readSession(" pm ")).toBe("PM");
  });

  /** A lost session is a missing detail; a lost exam is a missed exam. */
  it("reads anything else as not stated rather than refusing", () => {
    for (const raw of ["", "  ", "morning", "09:00", "AMPM", "A", null, undefined, 7, {}]) {
      expect(readSession(raw)).toBeNull();
    }
  });

  it("says it the way a student reads it", () => {
    expect(sessionLabel("AM")).toBe("morning");
    expect(sessionLabel("PM")).toBe("afternoon");
    expect(sessionLabel(null)).toBeNull();
    expect(sessionLabel("whenever")).toBeNull();
  });
});
