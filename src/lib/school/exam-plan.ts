import { addDays, differenceInCalendarDays, format, startOfDay } from "date-fns";

/**
 * The run-up to one exam, day by day.
 *
 * Two things this is careful about, because both are ways a study plan becomes
 * a thing you ignore by Wednesday:
 *
 * It does not plan every remaining day. A plan with no gaps is one you break on
 * the first evening something comes up, and a broken plan gets abandoned rather
 * than adjusted. Longer run-ups get rest days on purpose.
 *
 * And the last day before the paper is never new material. Cramming something
 * for the first time the night before is how the things you did know get
 * crowded out.
 */

export type PlanDay = { date: Date; focus: string; detail?: string; minutes: number };

/**
 * How far before the exam the plan aims to have them ready.
 *
 * Asked for in one line: "so viel dass ich 1-2 Monate vor den Prüfungen
 * vorbereitet bin". Six weeks is the middle of that, and it changes the shape
 * of a long run-up rather than just its wording: new material has to stop
 * somewhere, and if it stops the night before the paper then the last weeks
 * are spent meeting things for the first time instead of getting them right.
 *
 * So a long plan has two phases. Up to the ready-by date, learn the syllabus.
 * After it, nothing new — past papers, and the weaknesses that are still
 * weak.
 */
export const READY_BEFORE_DAYS = 42;

/**
 * Below this the run-up is too short to split, and pretending otherwise would
 * leave one day of learning and a month of "consolidation" with nothing
 * learned to consolidate.
 */
const MIN_DAYS_FOR_PHASES = 28;

/**
 * Where the plan stops teaching and starts polishing, as an index into its
 * own dates — or null when the exam is too close for the question to mean
 * anything.
 */
export function consolidationFrom(dates: Date[], examDate: Date): number | null {
  if (dates.length < MIN_DAYS_FOR_PHASES) return null;
  const cut = addDays(startOfDay(examDate), -READY_BEFORE_DAYS);
  const index = dates.findIndex((date) => startOfDay(date) >= cut);
  // Needs real days on both sides of the line, or it is not two phases.
  if (index <= 0 || index >= dates.length - 1) return null;
  return index;
}

/**
 * The steps of a day, stored in the one column a day has.
 *
 * A day used to carry "one or two sentences on what to actually do", and a
 * sentence is where a plan goes vague: "revise elasticity" is not something
 * you can start. Steps are stored as lines so nothing in the database or the
 * editing form has to change, and a plan written before this still reads
 * correctly — it simply has no steps and shows its sentence.
 */
export function stepsToDetail(steps: string[]): string {
  return steps
    .map((step) => step.replace(/^[-•*\s]+/, "").trim())
    .filter(Boolean)
    .map((step) => `- ${step}`)
    .join("\n");
}

/**
 * How much of a day's instructions is kept, in the database and in the form
 * that edits them.
 *
 * It was 400, which was right for one or two sentences and is not right for
 * five steps: the editor would silently drop the last two the moment you
 * opened it to fix a typo in the first.
 */
export const MAX_DETAIL = 1_000;

/** The steps back out of a stored detail. Empty for a day written as prose. */
export function detailSteps(detail: string | null | undefined): string[] {
  if (!detail) return [];
  const steps = detail
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^[-•*]\s+/.test(line))
    .map((line) => line.replace(/^[-•*]\s+/, "").trim())
    .filter(Boolean);
  return steps;
}

/** Below this, every remaining day is needed; above it, the plan can afford to breathe. */
const REST_DAY_THRESHOLD = 8;
/** Every Nth day off, once the run-up is long enough to have them. */
const REST_EVERY = 4;

export const MIN_MINUTES = 20;
export const MAX_MINUTES = 180;
export const MAX_PLAN_DAYS = 120;

/**
 * The days a plan should cover: today up to the day before the exam.
 *
 * Exam day itself is not a study day — whatever happens that morning, it is not
 * the plan's business.
 */
export function planDates(from: Date, examDate: Date, today: Date = new Date()): Date[] {
  const start = startOfDay(from < today ? today : from);
  const last = addDays(startOfDay(examDate), -1);
  const span = differenceInCalendarDays(last, start);
  if (span < 0) return [];

  const all = Array.from({ length: span + 1 }, (_, i) => addDays(start, i));
  if (all.length < REST_DAY_THRESHOLD) return all;

  // Rest days counted back from the exam, so the last few days before the
  // paper are always working days however the run-up divides up.
  const window = all.slice(Math.max(0, all.length - MAX_PLAN_DAYS));
  const dense = window.filter((_, i) => (window.length - 1 - i) % REST_EVERY !== REST_EVERY - 1);

  const early = all.slice(0, all.length - window.length);
  if (early.length === 0) return dense;

  // A run-up longer than the plan can hold day by day used to be cut off at
  // 120 days, which left the plan ending months before the paper — and with
  // it, the whole ready-by phase, exactly in the case it was meant for (a
  // June series planned at Christmas). Instead the early months keep their
  // place at a lighter cadence, and the real run-up stays day by day.
  const budget = Math.max(1, MAX_PLAN_DAYS - dense.length);
  const every = Math.max(REST_EVERY, Math.ceil(early.length / budget));
  const lead = early.filter((_, i) => (early.length - 1 - i) % every === 0);
  return [...lead, ...dense];
}

/** Minutes per day, rising as the exam gets closer. */
export function minutesFor(dayIndex: number, totalDays: number, base = 45): number {
  if (totalDays <= 1) return clampMinutes(base + 30);
  const share = dayIndex / (totalDays - 1);
  // The last week is worth more than the first, so the curve leans late
  // without ever asking for a whole evening on day one.
  return clampMinutes(Math.round((base + share * base) / 5) * 5);
}

export function clampMinutes(minutes: number): number {
  if (!Number.isFinite(minutes)) return MIN_MINUTES;
  return Math.max(MIN_MINUTES, Math.min(MAX_MINUTES, Math.round(minutes)));
}

export type WeakTopic = {
  name: string;
  progressPct: number;
  /**
   * What is actually wrong with it, in their words — the weakness note on the
   * topic, or what they logged as not understood.
   *
   * Without it a plan can only say "you rate this 30%". With it the day can
   * say what to fix, which is the difference between revising a topic again
   * and getting past the thing that stopped you.
   */
  note?: string | null;
};

/**
 * A plan built from the student's own topics, without an AI.
 *
 * This is not a placeholder for when the key is missing — it is the honest
 * floor. It uses real topic names and real self-rated progress, weakest first,
 * and repeats the weakest ones rather than padding with invented material.
 */
export function fallbackPlan(
  dates: Date[],
  topics: WeakTopic[],
  subjectName: string,
  examDate?: Date
): PlanDay[] {
  if (dates.length === 0) return [];

  const ordered = [...topics].sort((a, b) => a.progressPct - b.progressPct);
  const pool: WeakTopic[] =
    ordered.length > 0 ? ordered : [{ name: `${subjectName} — whole syllabus`, progressPct: 0 }];
  const split = examDate ? consolidationFrom(dates, examDate) : null;

  return dates.map((date, i) => {
    const minutes = minutesFor(i, dates.length);
    const last = i === dates.length - 1;

    if (last) {
      return {
        date,
        focus: "Final review — no new material",
        detail: stepsToDetail([
          `Skim your own notes on ${pool.slice(0, 3).map((t) => t.name).join(", ")} — no new reading`,
          "Do one past-paper question on each and mark it against the mark scheme",
          "Write down the three things you are still least sure of, and read only those",
        ]),
        minutes,
      };
    }

    const topic = pool[i % pool.length];

    // After the ready-by date nothing new is introduced: the syllabus is
    // supposed to be covered by now, and what is left is proving it.
    if (split !== null && i >= split) {
      return {
        date,
        focus: `Past paper — ${topic.name}`,
        detail: stepsToDetail([
          `Do a full past-paper question on ${topic.name}, timed, with no notes open`,
          "Mark it yourself against the mark scheme and count the marks you missed",
          topic.note
            ? `Re-read only the part that cost you marks — last time it was: ${topic.note}`
            : "Re-read only the part that cost you marks, not the whole topic",
          "If you lost marks for the same reason twice, log it as not understood so it comes back",
        ]),
        minutes,
      };
    }

    return {
      date,
      focus: topic.name,
      detail: stepsToDetail([
        topic.note
          ? `Start with what tripped you up: ${topic.note}`
          : `Read your own notes on ${topic.name} and close them`,
        "Write the definition and the key steps from memory, then check them against your notes",
        "Work through one example with the notes open",
        "Answer one exam question with the notes closed, then mark it",
        topic.progressPct > 0
          ? `Rate yourself again afterwards — you are on ${topic.progressPct}% here`
          : "Rate yourself afterwards so the plan knows whether to come back to this",
      ]),
      minutes,
    };
  });
}

/** What the AI is asked to fill in, and what it is not allowed to change. */
export function planPrompt(
  subjectName: string,
  examTitle: string,
  examDate: Date,
  dates: Date[],
  topics: WeakTopic[],
  brief: string | null,
  /**
   * When in the school week they are actually free, one line per day.
   *
   * Without it a plan says "45 minutes on Tuesday" to someone who is in
   * lessons until four and at football until seven. With it the day can
   * say where the time comes from, which is the difference between a plan
   * you follow and a plan you read once.
   */
  freePeriods: string[] = []
): string {
  const topicLines = topics.length
    ? topics
        .map(
          (t) =>
            `- ${t.name} (self-rated ${t.progressPct}%)` +
            (t.note ? ` — what goes wrong: ${t.note.replace(/\s+/g, " ").slice(0, 200)}` : "")
        )
        .join("\n")
    : "- (the student hasn't broken this subject into topics yet)";

  const split = consolidationFrom(dates, examDate);
  const readyBy = split !== null ? dates[split] : null;

  return [
    `Build a day-by-day revision plan for one exam.`,
    ``,
    `Exam: ${examTitle}`,
    `Subject: ${subjectName}`,
    `Exam date: ${format(examDate, "EEEE d MMMM yyyy")}`,
    brief ? `In the student's own words: ${brief}` : "",
    ``,
    ...(freePeriods.length > 0
      ? [
          `When they are free during the school day — these repeat every week:`,
          ...freePeriods,
          `Where a day's work can be done in one of those, say which one in the detail, e.g. "in your Tuesday free after break". Otherwise write it as evening work. Never put work in a period they are in a lesson.`,
          ``,
        ]
      : []),
    `Their topics, weakest first. Where a topic says what goes wrong, that is the student's own account of it and the plan must attack exactly that:`,
    topicLines,
    ``,
    ...(readyBy
      ? [
          `READY-BY DATE: ${format(readyBy, "EEEE d MMMM yyyy")}.`,
          `They want to be exam-ready well before the paper, not the night before. So:`,
          `- Every topic above is covered for the FIRST time before that date. New material stops there.`,
          `- From that date to the exam, nothing new is introduced: timed past-paper questions, marking against the mark scheme, and the weaknesses that are still weak.`,
          `- Say which phase a day is in through its focus, e.g. "Past paper — Osmosis" after the ready-by date.`,
          ``,
        ]
      : []),
    `Plan exactly these ${dates.length} dates, in this order, and no others:`,
    dates.map((d) => format(d, "yyyy-MM-dd")).join(", "),
    ``,
    `Rules:`,
    `- Work from the topics listed above. Do not invent syllabus content that isn't there; if the list is empty, split the subject into sensible parts yourself and say so in the focus.`,
    `- Weakest topics get the most days, and come back a second time later in the run-up.`,
    `- Every day is STEPS, not a description. 3 to 5 of them, each one thing to do, in the order to do it, starting with a verb. "Revise elasticity" is not a step — "Answer Q4 of the June 2024 paper with your notes closed, then mark it" is.`,
    `- At least one step a day has to produce something markable — a question answered, a definition written from memory, a past-paper answer — and the next step marks it. A day of only reading cannot tell them whether it worked.`,
    `- Where a topic says what goes wrong, the first step goes at that, by name.`,
    `- Name real things wherever you can: their own notes, a past paper and question number, a specific definition. Never "look over your notes".`,
    `- The final date is review only — no new material.`,
    `- "minutes" is realistic for a school night: between ${MIN_MINUTES} and ${MAX_MINUTES}, and the steps have to fit in it.`,
    ``,
    `Reply with JSON only, no prose, no code fence:`,
    `{"days":[{"date":"YYYY-MM-DD","focus":"short title","steps":["do this","then this","then mark it"],"minutes":45}]}`,
  ]
    .filter((line) => line !== "")
    .join("\n");
}

type RawDay = { date?: unknown; focus?: unknown; detail?: unknown; steps?: unknown; minutes?: unknown };

/**
 * A day's instructions out of the model's reply.
 *
 * `steps` is what it is asked for now. `detail` is still read because a
 * model that has been told to write prose for years sometimes does, and a
 * day with a sentence beats a day with nothing — it just does not get to
 * pretend the sentence is a list.
 */
function readInstructions(entry: RawDay): string | undefined {
  if (Array.isArray(entry.steps)) {
    const steps = entry.steps
      .filter((step): step is string => typeof step === "string")
      .map((step) => step.trim().slice(0, 200))
      .filter(Boolean)
      .slice(0, MAX_STEPS_PER_DAY);
    if (steps.length > 0) return stepsToDetail(steps).slice(0, MAX_DETAIL);
  }
  if (typeof entry.detail === "string" && entry.detail.trim()) return entry.detail.trim().slice(0, MAX_DETAIL);
  return undefined;
}

/** More than this on one school night is a list nobody starts. */
const MAX_STEPS_PER_DAY = 6;

/**
 * Reads the model's reply back into days, keeping only dates that were asked
 * for.
 *
 * A plan is a promise about specific days, so a reply that invents a date, or
 * skips one, must not quietly become the plan. Anything missing falls back to
 * the rule-based day for that date — the student gets a full run-up either way.
 */
export function parsePlan(reply: string, dates: Date[], fallback: PlanDay[]): PlanDay[] {
  const byDate = new Map(fallback.map((day) => [format(day.date, "yyyy-MM-dd"), day]));
  const wanted = dates.map((d) => format(d, "yyyy-MM-dd"));

  let parsed: { days?: unknown } | null = null;
  try {
    // Models add a fence even when told not to.
    const cleaned = reply.replace(/```(?:json)?/gi, "").trim();
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    parsed = start >= 0 && end > start ? JSON.parse(cleaned.slice(start, end + 1)) : null;
  } catch {
    parsed = null;
  }

  if (parsed && Array.isArray(parsed.days)) {
    for (const entry of parsed.days as RawDay[]) {
      if (!entry || typeof entry !== "object") continue;
      const key = typeof entry.date === "string" ? entry.date.trim() : "";
      if (!wanted.includes(key)) continue;
      const focus = typeof entry.focus === "string" ? entry.focus.trim() : "";
      if (!focus) continue;
      const existing = byDate.get(key);
      if (!existing) continue;
      byDate.set(key, {
        date: existing.date,
        focus: focus.slice(0, 120),
        // A day the model left without instructions keeps the rule-based
        // ones rather than losing them: the student gets steps either way.
        detail: readInstructions(entry) ?? existing.detail,
        minutes: clampMinutes(typeof entry.minutes === "number" ? entry.minutes : existing.minutes),
      });
    }
  }

  return wanted.map((key) => byDate.get(key)!).filter(Boolean);
}

export type ReadingPoint = { dateKey: string; label: string; readiness: number | null; done: boolean | null };

/**
 * The plan as a line from the day it was made to the exam: how ready it felt,
 * and whether that day's work happened.
 *
 * Days with no reading stay null rather than zero. A day you didn't rate is not
 * a day you felt terrible, and a chart that says otherwise is the reason nobody
 * trusts the chart.
 */
export function readinessSeries(
  dates: Date[],
  checkIns: Map<string, number>,
  doneByDate: Map<string, boolean>
): ReadingPoint[] {
  return dates.map((date) => {
    const key = format(date, "yyyy-MM-dd");
    return {
      dateKey: key,
      label: format(date, "d MMM"),
      readiness: checkIns.get(key) ?? null,
      done: doneByDate.has(key) ? doneByDate.get(key)! : null,
    };
  });
}

/** Where the plan stands right now, in the terms someone actually asks it in. */
export function planProgress(days: { done: boolean; date: Date }[], today: Date = new Date()) {
  const start = startOfDay(today);
  const past = days.filter((d) => startOfDay(d.date) <= start);
  const doneCount = days.filter((d) => d.done).length;
  const missed = past.filter((d) => !d.done).length;
  return {
    total: days.length,
    done: doneCount,
    missed,
    pct: days.length ? Math.round((doneCount / days.length) * 100) : 0,
  };
}
