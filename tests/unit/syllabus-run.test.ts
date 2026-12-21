import { describe, expect, it } from "vitest";
import { seriesYear, syllabusAnswer } from "@/lib/school/syllabus-run";
import type { ParsedSyllabus } from "@/lib/school/syllabus-doc";

const SYLLABUS: ParsedSyllabus = {
  units: [
    { number: 1, name: "Cell structure" },
    { number: 4, name: "Cell membranes and transport" },
  ],
  entries: [
    {
      number: "4.2",
      unit: 4,
      name: "Movement into and out of cells",
      body: "1 describe and explain the processes of diffusion and osmosis\n2 investigate osmosis in plant tissue",
    },
  ],
};

const found = { label: "Cambridge 9700 syllabus for 2025–2027", sourceUrl: "https://example.org/9700.pdf", syllabus: SYLLABUS };

/**
 * Which series a student is working towards.
 *
 * Getting this wrong is not a rounding error: syllabuses are published per
 * series, and 2028-2030 Biology is a different document from the one on
 * their paper.
 */
describe("the series year", () => {
  it("is the year of their own exam, when they have entered one", () => {
    expect(seriesYear(new Date(2027, 5, 9), new Date(2026, 11, 21))).toBe(2027);
  });

  it("looks forward to next summer once this one has been sat", () => {
    // In December nobody is revising for the June that has gone.
    expect(seriesYear(null, new Date(2026, 11, 21))).toBe(2027);
    expect(seriesYear(null, new Date(2026, 8, 1))).toBe(2027);
  });

  it("is this year while this year's series is still ahead", () => {
    expect(seriesYear(null, new Date(2027, 0, 15))).toBe(2027);
    expect(seriesYear(null, new Date(2027, 4, 1))).toBe(2027);
  });
});

describe("what the tutor is handed", () => {
  it("gives the outcomes word for word, with the document named", () => {
    const answer = syllabusAnswer(found, "osmosis");
    expect(answer).toContain("Cambridge 9700 syllabus for 2025–2027");
    expect(answer).toContain("https://example.org/9700.pdf");
    expect(answer).toContain("4.2 Movement into and out of cells");
    expect(answer).toContain("describe and explain the processes of diffusion and osmosis");
    // A paraphrase of a learning outcome is the model's own memory with a
    // citation stapled to it, so it is told not to make one.
    expect(answer).toMatch(/quote it rather than paraphrasing/i);
  });

  it("says a thing is not on the syllabus rather than inventing a place for it", () => {
    const answer = syllabusAnswer(found, "the Krebs cycle in fungi");
    expect(answer).toMatch(/Nothing in the Cambridge 9700 syllabus/);
    // And gives it something true to say instead.
    expect(answer).toContain("1 Cell structure");
    expect(answer).toContain("4 Cell membranes and transport");
    expect(answer).toMatch(/Do not answer as if it were on there/);
  });

  it("does not send a whole unit's outcomes into one answer", () => {
    const long: ParsedSyllabus = {
      units: [],
      entries: [{ number: "1.1", unit: 1, name: "Osmosis", body: "osmosis ".repeat(2000) }],
    };
    const answer = syllabusAnswer({ ...found, syllabus: long }, "osmosis");
    expect(answer.length).toBeLessThan(2_500);
  });
});
