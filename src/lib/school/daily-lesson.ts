import { format } from "date-fns";

/**
 * One lesson a day, on whatever today's plan says.
 *
 * Asked for in one line: teach me and test me every day, a different topic
 * and a different subject, according to my study plan, until I have actually
 * understood it.
 *
 * Two halves, both here because both are rules rather than requests: which
 * topic today is, and what the tutor is told to do with it. Picking the topic
 * is the part that decides whether this gets used — a lesson that is the same
 * thing three days running is one you stop opening, and a lesson that ignores
 * the run-up to Thursday's paper is one you resent.
 */

export type LessonSource = "plan" | "review" | "weakest";

export type LessonCandidate = {
  /**
   * What makes this "the same lesson" as a previous one.
   *
   * The topic id where there is one, else the focus text: a plan day and a
   * topic can name the same thing, and the point of the key is that it is
   * compared, not displayed.
   */
  key: string;
  focus: string;
  detail: string | null;
  subjectId: string | null;
  subjectName: string | null;
  topicId: string | null;
  source: LessonSource;
};

/**
 * Today's lesson, from the candidates in priority order.
 *
 * The caller builds them in the order it wants them considered: the study
 * plan's own day first, then what is overdue for review, then the weakest
 * topic. This only does the part that is easy to get wrong — not repeating
 * yesterday.
 *
 * `recent` is the keys of the last few lessons, newest first. Anything in it
 * is pushed behind everything that is not; among those that are, the one
 * taught longest ago wins. So three days with only two topics in the whole
 * app still alternates rather than sticking.
 */
export function pickLesson(candidates: LessonCandidate[], recent: string[]): LessonCandidate | null {
  if (candidates.length === 0) return null;

  const ranked = candidates.map((candidate, at) => {
    const seen = recent.indexOf(candidate.key);
    return { candidate, at, seen };
  });

  ranked.sort((a, b) => {
    const aFresh = a.seen === -1;
    const bFresh = b.seen === -1;
    // Something not taught recently beats something that was, whatever the
    // priority order says: a different topic every day is the whole point.
    if (aFresh !== bFresh) return aFresh ? -1 : 1;
    // Both taught recently: the one taught longest ago.
    if (!aFresh && a.seen !== b.seen) return b.seen - a.seen;
    // Otherwise the order the caller put them in, which is the priority.
    return a.at - b.at;
  });

  return ranked[0].candidate;
}

/** How many past lessons count as "recently", for not repeating one. */
export const RECENT_LESSONS = 6;

/** What the lesson conversation is called in the student's list of chats. */
export function lessonTitle(focus: string, subject: string | null, date: Date): string {
  const where = subject ? `${subject} · ` : "";
  return `Lesson ${format(date, "d MMM")} — ${where}${focus}`.slice(0, 120);
}

/**
 * The first thing "said", which the app says rather than the student.
 *
 * A lesson that opens with an empty box and a cursor is a lesson nobody
 * starts. This is sent as their turn so the teaching is already under way
 * when the page finishes loading — and it is written as an instruction
 * rather than as a question, because it is not one of theirs and should not
 * read like one in the transcript afterwards.
 */
export const LESSON_OPENER = "Start today's lesson.";

/** Where the lesson's topic came from, in the student's own words. */
export function sourceLine(source: LessonSource, detail: string | null): string {
  const why =
    source === "plan"
      ? "from your revision plan for today"
      : source === "review"
        ? "because it is due for review"
        : "because it is the one you are furthest from";
  return detail ? `${why} — ${detail}` : why;
}

/**
 * What the tutor is told it is doing today.
 *
 * The shape of this is the whole feature. Without "one question at a time"
 * it writes a worksheet of eight questions and the student answers none of
 * them. Without "do not give the answer before they have tried" it teaches,
 * asks, and answers itself in the same message. Without the material it
 * teaches the topic from training rather than from their teacher's slides,
 * which is the thing they asked to stop happening.
 */
export function lessonDirection(lesson: {
  focus: string;
  detail: string | null;
  subjectName: string | null;
  source: LessonSource;
  material: string;
  date: Date;
}): string {
  const subject = lesson.subjectName ? ` in ${lesson.subjectName}` : "";
  const lines = [
    "## Today's lesson",
    "",
    `This conversation is one lesson, on one thing: **${lesson.focus}**${subject}.`,
    `It was chosen ${sourceLine(lesson.source, lesson.detail)}.`,
    "",
    "You are teaching it and then finding out whether it landed. How that goes:",
    "",
    "1. Open with one line on what this is and why it matters. Not a list of what you are about to cover.",
    "2. Teach it in short pieces. After each piece, ask ONE question and stop. One question per message, every time —",
    "   a worksheet of eight questions is a worksheet they will not do.",
    "3. Wait for their answer. Never answer your own question in the same message you ask it, and never put the",
    "   answer in brackets after it.",
    "4. Mark what they say: what was right, what was missing, and the words the mark scheme wants. If it was wrong,",
    "   do not simply give the answer — ask a smaller question that gets them there.",
    "5. Go back over anything they got wrong before the lesson ends, in a different form. A topic is understood when",
    "   they can answer without being led, not when they have seen the answer.",
    "6. Keep it to about fifteen minutes of their time.",
    "",
    "When it is done: say plainly whether they have it, use `rate_topic` to set where they actually are, and",
    "`log_confusion` for anything still not landing. Then one line on what to look at next time. If they ask to stop",
    "early, stop — and still record where they got to.",
  ];

  if (lesson.material) {
    lines.push(
      "",
      "### Their own material on this",
      "",
      "Teach from THIS, not from your own account of the topic: these are their teacher's definitions, their",
      "examples and the wording their exam board wants. Where your knowledge goes further, add it — but where it",
      "disagrees with their material, their material is what they will be marked against, so say so rather than",
      "quietly correcting it.",
      "",
      lesson.material
    );
  } else {
    lines.push(
      "",
      "They have nothing imported or written on this yet, so teach it from your own knowledge — and say so in a",
      "line, so they know why it is not in their notes. Offer to make them cards on it at the end."
    );
  }

  return lines.join("\n");
}
