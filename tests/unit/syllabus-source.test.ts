import { describe, expect, it } from "vitest";
import {
  findSubjectPage,
  findSyllabusDocument,
  indexFor,
  syllabusLabel,
  SUBJECT_INDEXES,
} from "@/lib/school/syllabus-source";

/**
 * Picking the right document off Cambridge's own pages.
 *
 * The href fragments below are copied out of the live pages. They are the
 * only part of this that can change under us, which is why the matching is
 * on the syllabus code and the years rather than on anything editorial.
 */

const INDEX = `
  <a href="/programmes-and-qualifications/cambridge-igcse-accounting-0452/">Accounting</a>
  <a href="/programmes-and-qualifications/cambridge-igcse-accounting-9-1-0985/">Accounting (9-1)</a>
  <a href="/programmes-and-qualifications/cambridge-igcse-biology-0610/">Biology</a>
  <a href="/programmes-and-qualifications/cambridge-igcse-9-1-computer-science-0984/">Computer Science (9-1)</a>
`;

/** Biology 9700 carries three at once, which is the normal case. */
const SUBJECT = `
  <a href="/Images/664560-2025-2027-syllabus.pdf">Syllabus 2025-2027</a>
  <a href="/Images/744622-2028-2030-syllabus.pdf">Syllabus 2028-2030</a>
  <a href="/Images/766557-2025-2027-syllabus-update.pdf">Syllabus update</a>
  <a href="/Images/730313-2025-2027-grade-descriptions-a-level.pdf">Grade descriptions</a>
`;

describe("finding a subject's page", () => {
  it("matches on the code, not the name", () => {
    expect(findSubjectPage(INDEX, "0610")).toBe(
      "https://www.cambridgeinternational.org/programmes-and-qualifications/cambridge-igcse-biology-0610/"
    );
    // Two Accounting entries exist and only their codes separate them.
    expect(findSubjectPage(INDEX, "0985")).toContain("accounting-9-1-0985");
    expect(findSubjectPage(INDEX, "0452")).toContain("accounting-0452");
  });

  it("says nothing rather than something for a code that is not listed", () => {
    expect(findSubjectPage(INDEX, "9999")).toBeNull();
    expect(findSubjectPage(INDEX, "061")).toBeNull();
    expect(findSubjectPage(INDEX, "biology")).toBeNull();
  });
});

describe("choosing which syllabus to read", () => {
  it("takes the one that covers the exam year, not the newest", () => {
    // Sitting in 2027 and handed the 2028-2030 document is how you revise
    // content that is not on your paper.
    expect(findSyllabusDocument(SUBJECT, 2027)?.url).toContain("664560-2025-2027");
    expect(findSyllabusDocument(SUBJECT, 2029)?.url).toContain("744622-2028-2030");
  });

  it("never mistakes the update note for the syllabus", () => {
    const update = `<a href="/Images/766557-2025-2027-syllabus-update.pdf">Update</a>`;
    expect(findSyllabusDocument(update, 2027)).toBeNull();
  });

  it("falls back to the nearest rather than nothing", () => {
    expect(findSyllabusDocument(SUBJECT, 2035)?.url).toContain("2028-2030");
    expect(findSyllabusDocument(SUBJECT, 2001)?.url).toContain("2025-2027");
  });

  it("has nothing to offer for a page with no syllabus on it", () => {
    expect(findSyllabusDocument("<p>Coming soon</p>", 2027)).toBeNull();
  });
});

describe("which index a subject is listed in", () => {
  it("sends both halves of a staged qualification to the same place", () => {
    expect(indexFor("AS_LEVEL")).toBe(SUBJECT_INDEXES.A_LEVEL);
    expect(indexFor("A_LEVEL")).toBe(SUBJECT_INDEXES.A_LEVEL);
    expect(indexFor("IGCSE_CORE")).toBe(SUBJECT_INDEXES.IGCSE);
    expect(indexFor("IGCSE_EXTENDED")).toBe(SUBJECT_INDEXES.IGCSE);
  });

  it("has no index for a qualification Cambridge does not set", () => {
    expect(indexFor("OTHER")).toBeNull();
    expect(indexFor(null)).toBeNull();
  });
});

describe("how a syllabus is labelled", () => {
  it("always says which years it is for", () => {
    // "The Cambridge syllabus" is the sentence that has someone revising a
    // series that has already been sat.
    expect(syllabusLabel("9700", { url: "x", from: 2025, to: 2027 })).toBe(
      "Cambridge 9700 syllabus for 2025–2027"
    );
  });
});
