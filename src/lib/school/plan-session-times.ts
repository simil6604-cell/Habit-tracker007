/**
 * Giving an exam-plan day a time of day.
 *
 * A plan says what to do on the 7th of March. The planner shows a day as
 * hours, so until now the two never met: plans were built, the planner stayed
 * empty, and the student was told to work from one page and tick off on
 * another. "Bei Study planner steht aber garnichts drauf" — exactly that.
 *
 * Placing a block is not a formality. Put it at a fixed hour and it lands in
 * a double lesson twice a week; put every subject at the same free period and
 * four plans book the same forty-five minutes. So this reads the timetable
 * for that weekday, joins the free periods that touch into runs long enough
 * to work in, and skips what is already booked — including blocks other plans
 * placed in the same pass.
 *
 * Pure on purpose: dates and rows in, two dates out. No clock, no database,
 * so a plan placed in a test lands where the test says and not where today
 * happens to be.
 */

/** 0 = Monday … 6 = Sunday, as TimetableSlot stores it. */
export type PlacementSlot = {
  dayOfWeek: number;
  /** "HH:MM", 24-hour. */
  startTime: string;
  endTime: string;
  periodType: string;
};

export type Interval = { start: Date; end: Date };

/** The period types that are time the student can actually work in. */
const WORKABLE = new Set(["FREE", "STUDY"]);

/** When there is no timetable to go by: after school, and later on a weekend. */
const DEFAULT_WEEKDAY_HOUR = 17;
const DEFAULT_WEEKEND_HOUR = 10;

/** The latest a block may be made to start when everything else is taken. */
const LATEST_HOUR = 21;

/** Monday-first weekday, matching TimetableSlot.dayOfWeek. */
export function weekdayIndex(date: Date): number {
  return (date.getDay() + 6) % 7;
}

/** "08:30" → 510. Returns null for anything that is not a time. */
export function minutesOfDay(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

function at(date: Date, minutes: number): Date {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  d.setMinutes(minutes);
  return d;
}

/**
 * The stretches of a weekday this student is free, longest-usable first in
 * time order, with periods that touch joined into one.
 *
 * Two free periods back to back are forty-five minutes of work, not two
 * halves of nothing — and a plan that cannot see that puts an hour of
 * revision after school instead.
 */
export function freeRuns(weekday: number, slots: PlacementSlot[]): Array<{ from: number; to: number }> {
  const usable = slots
    .filter((s) => s.dayOfWeek === weekday && WORKABLE.has(s.periodType))
    .map((s) => ({ from: minutesOfDay(s.startTime), to: minutesOfDay(s.endTime) }))
    .filter((s): s is { from: number; to: number } => s.from !== null && s.to !== null && s.to > s.from)
    .sort((a, b) => a.from - b.from);

  const runs: Array<{ from: number; to: number }> = [];
  for (const slot of usable) {
    const last = runs[runs.length - 1];
    if (last && slot.from <= last.to) last.to = Math.max(last.to, slot.to);
    else runs.push({ ...slot });
  }
  return runs;
}

/**
 * Where one plan day's work goes.
 *
 * `taken` is everything already booked that day, this pass included, so four
 * subjects planning the same date queue up instead of landing on top of one
 * another.
 */
export function placeStudyBlock(
  date: Date,
  minutes: number,
  slots: PlacementSlot[],
  taken: Interval[] = []
): Interval {
  const length = Math.max(5, Math.round(minutes));
  const busy = taken
    .map((t) => ({ from: t.start.getHours() * 60 + t.start.getMinutes(), to: t.end.getHours() * 60 + t.end.getMinutes() }))
    .filter((t) => t.to > t.from)
    .sort((a, b) => a.from - b.from);

  /** The earliest free minute at or after `from` that fits, inside `to`. */
  function fitIn(from: number, to: number): number | null {
    let cursor = from;
    for (const block of busy) {
      if (block.to <= cursor) continue;
      if (block.from >= cursor + length) break;
      cursor = block.to;
    }
    return cursor + length <= to ? cursor : null;
  }

  const weekday = weekdayIndex(date);
  for (const run of freeRuns(weekday, slots)) {
    const start = fitIn(run.from, run.to);
    if (start !== null) return { start: at(date, start), end: at(date, start + length) };
  }

  // Nothing in the timetable, or nothing left in it: after the school day,
  // behind whatever is already booked.
  const fallbackFrom = (weekday <= 4 ? DEFAULT_WEEKDAY_HOUR : DEFAULT_WEEKEND_HOUR) * 60;
  const start = fitIn(fallbackFrom, LATEST_HOUR * 60 + length) ?? fallbackFrom;
  return { start: at(date, start), end: at(date, start + length) };
}
