import { startOfDay } from "date-fns";
import { prisma } from "@/lib/db/prisma";
import { getAIProvider, isRealAIConfigured } from "@/lib/ai/provider";
import { buildAcademicSystemPrompt } from "@/lib/ai/academic-prompt";
import { fallbackPlan, parsePlan, planDates, planPrompt, type PlanDay, type WeakTopic } from "./exam-plan";
import { freePeriodLines } from "./timetable-context";
import { placeStudyBlock, type Interval, type PlacementSlot } from "./plan-session-times";

/**
 * Building the run-up to one exam, away from the form that used to own it.
 *
 * It moved here so the school AI can build one too. Asked in the chat —
 * "mach mir einen Lernplan für die Bio-Prüfung" — exactly the same work has
 * to happen as when the button on the planner is pressed, and two copies of
 * it would have drifted the first time either changed. The same move the
 * podcast made, for the same reason.
 *
 * Not a "use server" file: a tool is not a server action, and this is
 * called from one. The user id is an argument here and comes from the
 * session at every call site, never from anything a model wrote.
 */

/**
 * Putting a finished plan into the planner, as blocks with a time.
 *
 * The plan already says what to do on each day. Until this ran, that was
 * where it stopped: the planner read a different table and showed an empty
 * week, so the one page built to show a day's work never showed any of it.
 *
 * Each day becomes one block, placed in a free period where the timetable
 * has one. Days are walked in order and every block placed is counted as
 * taken, so a second and third plan for other subjects queue up behind the
 * first instead of booking the same forty-five minutes three times.
 *
 * Not fatal: a plan that exists and is readable beats no plan because its
 * blocks could not be written, so a failure here leaves the plan standing.
 */
async function writePlannerBlocks(userId: string, planId: string, slots: PlacementSlot[]): Promise<number> {
  try {
    const plan = await prisma.examPlan.findFirst({
      where: { id: planId, userId },
      select: { subjectId: true, days: { select: { id: true, date: true, focus: true, minutes: true }, orderBy: { date: "asc" } } },
    });
    if (!plan || plan.days.length === 0) return 0;

    const from = plan.days[0].date;
    const to = new Date(plan.days[plan.days.length - 1].date);
    to.setHours(23, 59, 59, 999);

    // What this student already has on those days — blocks they typed, blocks
    // the day planner made, and blocks the other subjects' plans put there.
    const existing = await prisma.studySession.findMany({
      where: { userId, start: { gte: from, lte: to } },
      select: { start: true, end: true },
    });

    const takenByDay = new Map<string, Interval[]>();
    const key = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    for (const session of existing) {
      const list = takenByDay.get(key(session.start)) ?? [];
      list.push({ start: session.start, end: session.end });
      takenByDay.set(key(session.start), list);
    }

    const rows = plan.days.map((day) => {
      const k = key(day.date);
      const taken = takenByDay.get(k) ?? [];
      const placed = placeStudyBlock(day.date, day.minutes, slots, taken);
      taken.push(placed);
      takenByDay.set(k, taken);
      return {
        userId,
        subjectId: plan.subjectId,
        topicLabel: day.focus,
        start: placed.start,
        end: placed.end,
        aiGenerated: true,
        planDayId: day.id,
      };
    });

    await prisma.studySession.createMany({ data: rows });
    return rows.length;
  } catch {
    return 0;
  }
}

export type BuiltPlan = {
  planId: string;
  title: string;
  examDate: Date;
  dayCount: number;
  subjectName: string | null;
  /** True when a plan for this exam was already there and was handed back as it is. */
  alreadyExisted: boolean;
};

export type BuildPlanResult = { ok: true; plan: BuiltPlan } | { ok: false; error: string };

/**
 * Puts live plans away, so a new one can be built.
 *
 * Archiving rather than deleting: a plan is a record of what was done as
 * well as what to do, and the days ticked off on it are the student's own
 * work. It leaves the list and nothing is lost.
 *
 * Here rather than only in the server action because the tutor has to be
 * able to do it. The student asked for exactly that, after the tutor told
 * them: "Archivieren: Pläne löschen oder archivieren kann ich nicht. Das
 * Archivieren musst also du machen." Making someone tap through six plans
 * by hand so the assistant can do its half is not an assistant.
 */
export async function archiveExamPlans(
  userId: string,
  which: { examId?: string | null; all?: boolean }
): Promise<{ titles: string[] }> {
  const plans = await prisma.examPlan.findMany({
    where: {
      userId,
      archivedAt: null,
      ...(which.all ? {} : { examId: which.examId ?? "__none__" }),
    },
    select: { id: true, title: true },
  });
  if (plans.length === 0) return { titles: [] };

  const ids = plans.map((plan) => plan.id);
  await prisma.examPlan.updateMany({
    where: { userId, id: { in: ids } },
    data: { archivedAt: new Date() },
  });

  // An archived plan's blocks go with it. Leaving them would fill the planner
  // with the run-up the student just replaced, and the replacement's own
  // blocks would be placed around ghosts of it.
  await prisma.studySession.deleteMany({
    where: { userId, planDay: { planId: { in: ids } } },
  });

  return { titles: plans.map((plan) => plan.title) };
}

/**
 * Builds the run-up to one exam and stores it.
 *
 * The AI writes the days when a key is configured; without one, the
 * rule-based plan runs on the student's own topics and weakest-first
 * ordering. Either way a full plan comes back — "no AI, no plan" would make
 * the feature a wrapper around a key rather than a thing the app does.
 */
export async function buildExamPlan(
  userId: string,
  options: { examId: string; brief?: string | null; replace?: boolean }
): Promise<BuildPlanResult> {
  // Scoped to the account here, at the call site, where it can be read —
  // an exam id on its own reaches nothing.
  const exam = await prisma.exam.findFirst({
    where: { id: options.examId, userId },
    include: { subject: { include: { topics: true } } },
  });
  if (!exam) return { ok: false, error: "That exam isn't on your list." };

  const dates = planDates(new Date(), exam.date);
  if (dates.length === 0) {
    return { ok: false, error: "That exam is today or in the past — there are no days left to plan." };
  }

  const subjectName = exam.subject?.name ?? null;

  // Asked to replace it, the old one goes away first and the build below
  // runs as though there had never been one.
  if (options.replace) await archiveExamPlans(userId, { examId: exam.id });

  const existing = await prisma.examPlan.findFirst({
    where: { userId, examId: exam.id, archivedAt: null },
    select: { id: true, _count: { select: { days: true } } },
  });
  if (existing) {
    return {
      ok: true,
      plan: {
        planId: existing.id,
        title: exam.title,
        examDate: exam.date,
        dayCount: existing._count.days,
        subjectName,
        alreadyExisted: true,
      },
    };
  }

  /*
   * What goes wrong, not just how far along they are.
   *
   * A percentage says a topic is weak; it does not say why, so a plan built
   * from percentages alone can only tell them to do the topic again. The
   * weakness note and the last thing they logged as not understood are their
   * own account of what stopped them, and a day that starts there is the
   * difference between revising a topic twice and getting past it.
   */
  const confusions = await prisma.learningLogEntry.findMany({
    where: { userId, type: "CONFUSED", topic: { subjectId: exam.subjectId ?? "__none__" } },
    orderBy: { createdAt: "desc" },
    take: 40,
    select: { content: true, topicId: true },
  });
  const confusionByTopic = new Map<string, string>();
  for (const entry of confusions) {
    if (entry.topicId && !confusionByTopic.has(entry.topicId)) confusionByTopic.set(entry.topicId, entry.content);
  }

  const topics: WeakTopic[] = (exam.subject?.topics ?? [])
    .map((t) => ({
      name: t.name,
      progressPct: t.progressPct,
      note: t.weaknessNote?.trim() || confusionByTopic.get(t.id) || null,
    }))
    .sort((a, b) => a.progressPct - b.progressPct)
    .slice(0, 20);

  const trimmedBrief = (options.brief ?? "").trim().slice(0, 500) || null;
  const base = fallbackPlan(dates, topics, subjectName ?? "This subject", exam.date);
  let days: PlanDay[] = base;

  // The timetable, so the plan lands in time they actually have. A plan that
  // books Tuesday afternoon for someone who is in a double lesson then is a
  // plan they stop following on Tuesday. Read once, for two jobs: the prompt
  // reads it as prose, and the blocks written into the planner are placed by
  // it — so a plan built with no AI at all still lands in real free periods.
  const slots = await prisma.timetableSlot.findMany({
    where: { userId },
    orderBy: [{ dayOfWeek: "asc" }, { startTime: "asc" }],
    select: {
      dayOfWeek: true,
      startTime: true,
      endTime: true,
      periodName: true,
      periodType: true,
      label: true,
      subject: { select: { name: true } },
    },
  });

  if (isRealAIConfigured) {
    try {
      const school = await prisma.school.findUnique({ where: { userId } });
      const free = freePeriodLines(
        slots.map((slot) => ({
          dayOfWeek: slot.dayOfWeek,
          startTime: slot.startTime,
          endTime: slot.endTime,
          periodName: slot.periodName,
          periodType: slot.periodType,
          label: slot.label,
          subjectName: slot.subject?.name ?? null,
        }))
      );
      const system = buildAcademicSystemPrompt(school?.educationSystem, exam.subject);
      const reply = await getAIProvider().generate(
        planPrompt(subjectName ?? "This subject", exam.title, exam.date, dates, topics, trimmedBrief, free),
        // Steps for every day of a months-long run-up is several times the
        // reply a sentence a day was. Cut short, the tail of the plan falls
        // back to the rule-based days — a worse plan, for no saving worth
        // having.
        { system, maxTokens: 16_000 }
      );
      days = parsePlan(reply, dates, base);
    } catch {
      // A plan built from their own topics beats no plan and an error message.
      days = base;
    }
  }

  const plan = await prisma.examPlan.create({
    data: {
      userId,
      examId: exam.id,
      subjectId: exam.subjectId,
      title: exam.title,
      examDate: exam.date,
      brief: trimmedBrief,
      days: {
        create: days.map((day) => ({
          date: startOfDay(day.date),
          focus: day.focus,
          detail: day.detail ?? null,
          minutes: day.minutes,
        })),
      },
    },
  });

  await writePlannerBlocks(userId, plan.id, slots);

  return {
    ok: true,
    plan: {
      planId: plan.id,
      title: exam.title,
      examDate: exam.date,
      dayCount: days.length,
      subjectName,
      alreadyExisted: false,
    },
  };
}
