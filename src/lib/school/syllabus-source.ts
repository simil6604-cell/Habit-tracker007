/**
 * Finding the right Cambridge document, without guessing a URL.
 *
 * A syllabus PDF lives at /Images/664560-2025-2027-syllabus.pdf, and that
 * number is not derivable from anything — not the subject, not the code,
 * not the years. So the address is never constructed: the subject index
 * lists every syllabus with its code in the link, and the subject's own
 * page lists its documents. Two pages read, no guessing, and a subject
 * that is not there comes back as not there rather than as a 404 the
 * student has to interpret.
 *
 * Pure string work, so the whole lookup can be tested against saved pages.
 */

import type { EducationSystem } from "@/lib/data/cambridge";

/** Where every syllabus of one qualification is listed. */
export const SUBJECT_INDEXES: Record<"IGCSE" | "A_LEVEL", string> = {
  IGCSE: "https://www.cambridgeinternational.org/programmes-and-qualifications/cambridge-upper-secondary/cambridge-igcse/subjects/",
  A_LEVEL:
    "https://www.cambridgeinternational.org/programmes-and-qualifications/cambridge-advanced/cambridge-international-as-and-a-levels/subjects/",
};

const ORIGIN = "https://www.cambridgeinternational.org";

/**
 * Which index a subject's level is listed in.
 *
 * AS Level and A Level share one index — they are one syllabus with one
 * code, sat in stages. IGCSE Core and Extended likewise.
 */
export function indexFor(level: EducationSystem | string | null | undefined): string | null {
  switch (level) {
    case "IGCSE":
    case "IGCSE_CORE":
    case "IGCSE_EXTENDED":
      return SUBJECT_INDEXES.IGCSE;
    case "AS_LEVEL":
    case "A_LEVEL":
      return SUBJECT_INDEXES.A_LEVEL;
    default:
      return null;
  }
}

/**
 * The subject page for a syllabus code, out of an index page.
 *
 * Matched on the code at the end of the path rather than on the subject's
 * name: Cambridge's own naming ("Mathematics - Additional", "First
 * Language English (9-1)") is not what a student types, and the code is
 * exact. Several entries can share a name; none share a code.
 */
export function findSubjectPage(indexHtml: string, code: string): string | null {
  if (!/^\d{4}$/.test(code)) return null;
  const pattern = new RegExp(`href="(/programmes-and-qualifications/[a-z0-9-]*-${code}/)"`, "i");
  const found = pattern.exec(indexHtml);
  return found ? `${ORIGIN}${found[1]}` : null;
}

export type SyllabusDocument = { url: string; from: number; to: number };

/**
 * The syllabus for the series a student is sitting, off the subject's page.
 *
 * A subject page carries several at once — the one running out, the one in
 * force, and the next one, each stamped with the years it covers. Picking
 * the newest would hand a student sitting in 2027 the 2028-2030 syllabus,
 * which is a different document with different content. So the years are
 * read and matched against the exam year.
 *
 * "...-syllabus-update.pdf" is deliberately not matched: it is a page of
 * changes, not the syllabus.
 */
export function findSyllabusDocument(subjectHtml: string, examYear: number): SyllabusDocument | null {
  const pattern = /href="(\/Images\/\d+-(\d{4})-(\d{4})-syllabus\.pdf)"/gi;
  const documents: SyllabusDocument[] = [];
  for (const match of subjectHtml.matchAll(pattern)) {
    documents.push({ url: `${ORIGIN}${match[1]}`, from: Number(match[2]), to: Number(match[3]) });
  }
  if (documents.length === 0) return null;

  const covering = documents.filter((doc) => examYear >= doc.from && examYear <= doc.to);
  if (covering.length > 0) {
    // Where two cover the year, the one that starts later is the newer
    // version of the same content.
    return covering.sort((a, b) => b.from - a.from)[0];
  }

  // Nothing covers it: a year beyond every published syllabus gets the
  // newest, and one before them all gets the oldest, rather than nothing.
  const sorted = [...documents].sort((a, b) => a.from - b.from);
  return examYear > sorted.at(-1)!.to ? sorted.at(-1)! : sorted[0];
}

/**
 * How a syllabus document should be labelled wherever it is shown.
 *
 * Always with its years. "The Cambridge syllabus" is the sentence that
 * makes a student revise content that was examined two series ago.
 */
export function syllabusLabel(code: string, document: SyllabusDocument): string {
  return `Cambridge ${code} syllabus for ${document.from}–${document.to}`;
}
