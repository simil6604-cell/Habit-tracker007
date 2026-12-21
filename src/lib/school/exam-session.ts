/**
 * Which half of the day an exam is sat in.
 *
 * A session rather than a clock time, because that is what an exam board
 * publishes — Cambridge's timetables say AM or PM and never 09:00 — and
 * because a session carries no timezone to get wrong. The rest of this app
 * reads a midnight timestamp as "no time given", which quietly stops being
 * true for any row written outside UTC.
 *
 * A plain module, not part of the "use server" one next door: every export
 * of that is an endpoint the browser can call by name, and they all have to
 * be async.
 */

export type ExamSession = "AM" | "PM";

/**
 * The session out of whatever was submitted, or none.
 *
 * Anything that is not one of the two is "not stated" rather than an error:
 * the session is extra information about an exam, and losing it is not a
 * reason to lose the exam.
 */
export function readSession(raw: unknown): ExamSession | null {
  const session = String(raw ?? "").trim().toUpperCase();
  return session === "AM" || session === "PM" ? session : null;
}

/** "AM" as a student reads it, for the one place it is shown. */
export function sessionLabel(session: string | null | undefined): string | null {
  const read = readSession(session);
  if (!read) return null;
  return read === "AM" ? "morning" : "afternoon";
}
