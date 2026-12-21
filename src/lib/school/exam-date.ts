import { format } from "date-fns";

/**
 * When an exam is, in words, and never ambiguous about the year.
 *
 * The exam list used to hold only the next fortnight, so "Apr 26" could
 * mean exactly one April and the year was noise. It now holds everything
 * still to come — a Cambridge candidate books papers eighteen months out —
 * and someone sitting Economics in June 2027 and the A Level papers in
 * June 2028 would otherwise read two identical badges.
 *
 * So the year appears whenever it is not the current one, and stays out of
 * the way when it is. Pure, and given `now` explicitly, so the turn of the
 * year can be tested rather than waited for.
 */
export function examDateLabel(date: Date, now: Date = new Date()): string {
  const thisYear = date.getFullYear() === now.getFullYear();
  return format(date, thisYear ? "MMM d" : "MMM d, yyyy");
}
