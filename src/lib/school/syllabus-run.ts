import "server-only";
import { prisma } from "@/lib/db/prisma";
import { fetchSyllabus } from "./syllabus-fetch";
import { findInSyllabus, type ParsedSyllabus, type SyllabusEntry } from "./syllabus-doc";

/**
 * A subject's official syllabus, fetched once and kept.
 *
 * Not a "use server" module: everything here takes a userId, and every
 * export of a "use server" module is callable from the browser by name.
 *
 * The caching is the point. Reading a syllabus means three requests to
 * Cambridge and parsing a seventy-page PDF, and the document changes a few
 * times a year at most. Doing that per question would make the tutor slow
 * at exactly the moment someone is stuck.
 */

/** How long a stored copy stands before it is read again. */
const FRESH_FOR_DAYS = 30;

export type SubjectSyllabus = {
  label: string;
  sourceUrl: string;
  syllabus: ParsedSyllabus;
};

/**
 * The year whose series this subject is being sat in.
 *
 * Their own exam date decides it where they have entered one, because a
 * syllabus is published per series and the wrong one is a different
 * document. Failing that, this year until the summer and the next one
 * after it — a student setting this up in October is working towards next
 * June, not towards a series that has already been sat.
 */
export function seriesYear(examDate: Date | null | undefined, today: Date = new Date()): number {
  if (examDate) return examDate.getFullYear();
  return today.getMonth() >= 7 ? today.getFullYear() + 1 : today.getFullYear();
}

function stored(row: { label: string; sourceUrl: string; content: string }): SubjectSyllabus | null {
  try {
    const syllabus = JSON.parse(row.content) as ParsedSyllabus;
    if (!Array.isArray(syllabus.entries) || syllabus.entries.length === 0) return null;
    return { label: row.label, sourceUrl: row.sourceUrl, syllabus };
  } catch {
    return null;
  }
}

export type SyllabusLookup =
  | { ok: true; subjectName: string; found: SubjectSyllabus }
  | { ok: false; error: string };

/**
 * The syllabus for one of this student's subjects, from store or from
 * Cambridge.
 *
 * Every query is scoped to the account, including the one that reads the
 * subject: a subject id is a caller-supplied id like any other.
 */
export async function syllabusForSubject(userId: string, subjectId: string): Promise<SyllabusLookup> {
  const subject = await prisma.subject.findFirst({
    where: { id: subjectId, userId },
    select: {
      name: true,
      level: true,
      syllabusCode: true,
      exams: { where: { date: { gte: new Date() } }, orderBy: { date: "asc" }, take: 1, select: { date: true } },
    },
  });
  if (!subject) return { ok: false, error: "That subject isn't on this account." };

  const code = subject.syllabusCode?.trim() ?? "";
  if (!code) {
    return {
      ok: false,
      error: `${subject.name} has no Cambridge syllabus code set, so the official syllabus can't be looked up. It is the four-digit number on the student's statement of entry — 9700 for AS & A Level Biology, 0580 for IGCSE Mathematics.`,
    };
  }

  const year = seriesYear(subject.exams[0]?.date);

  const held = await prisma.syllabus.findFirst({
    where: { userId, code, fromYear: { lte: year }, toYear: { gte: year } },
    orderBy: { fromYear: "desc" },
  });
  if (held) {
    const fresh = Date.now() - held.fetchedAt.getTime() < FRESH_FOR_DAYS * 86_400_000;
    const parsed = stored(held);
    if (parsed && fresh) return { ok: true, subjectName: subject.name, found: parsed };
  }

  const fetched = await fetchSyllabus(code, subject.level, year);
  if (!fetched.ok) {
    // A stored copy past its month is still the official document, and
    // better than nothing when Cambridge cannot be reached.
    const fallback = held && stored(held);
    if (fallback) return { ok: true, subjectName: subject.name, found: fallback };
    return { ok: false, error: fetched.error };
  }

  const content = JSON.stringify(fetched.syllabus);
  await prisma.syllabus.upsert({
    where: { userId_code_fromYear: { userId, code, fromYear: fetched.document.from } },
    create: {
      userId,
      code,
      fromYear: fetched.document.from,
      toYear: fetched.document.to,
      label: fetched.label,
      sourceUrl: fetched.document.url,
      content,
    },
    update: { toYear: fetched.document.to, label: fetched.label, sourceUrl: fetched.document.url, content, fetchedAt: new Date() },
  });

  return {
    ok: true,
    subjectName: subject.name,
    found: { label: fetched.label, sourceUrl: fetched.document.url, syllabus: fetched.syllabus },
  };
}

/** How much of one sub-topic's outcomes is worth putting in front of the model. */
const MAX_BODY = 1_600;

/**
 * What the tutor is given to answer from: the matching sub-topics, their
 * learning outcomes verbatim, and where they came from.
 *
 * Verbatim on purpose. The whole value of this over the model's own
 * memory is that it is the examined wording, and a summary of a learning
 * outcome is just the model's memory again with a citation stapled to it.
 */
export function syllabusAnswer(found: SubjectSyllabus, about: string, entries?: SyllabusEntry[]): string {
  const hits = entries ?? findInSyllabus(found.syllabus, about);
  if (hits.length === 0) {
    const units = found.syllabus.units.map((unit) => `${unit.number} ${unit.name}`).join("; ");
    return [
      `Nothing in the ${found.label} matches "${about}".`,
      units ? `Its units are: ${units}.` : "",
      "Say that it is not on this syllabus, or ask which part of it they mean. Do not answer as if it were on there.",
    ]
      .filter(Boolean)
      .join("\n");
  }

  return [
    `From the ${found.label} (${found.sourceUrl}) — this is the examined wording, quote it rather than paraphrasing:`,
    "",
    ...hits.map((entry) =>
      [`${entry.number} ${entry.name}`, entry.body.slice(0, MAX_BODY), ""].join("\n")
    ),
    `Teach exactly what these say and no more: content outside them is not on their paper. Name the sub-topic number when you use it, and say the syllabus years.`,
  ].join("\n");
}
