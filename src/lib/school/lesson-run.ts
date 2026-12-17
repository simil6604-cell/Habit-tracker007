import "server-only";
import { startOfDay } from "date-fns";
import { prisma } from "@/lib/db/prisma";
import { findStudyMaterial } from "./study-material";
import { materialBlock } from "./material-search";
import {
  lessonDirection,
  lessonTitle,
  pickLesson,
  RECENT_LESSONS,
  type LessonCandidate,
  type LessonSource,
} from "./daily-lesson";

/**
 * Finding today's lesson, and telling the tutor what it is.
 *
 * Not a "use server" module: everything here takes a user id, which is the
 * one argument such a module must never have — each of its exports is an
 * endpoint the browser can call by name.
 */

export type LessonState = {
  chatId: string;
  focus: string;
  detail: string | null;
  subjectName: string | null;
  source: LessonSource;
  /** Whether anything has been said in it yet, which is "start" vs "carry on". */
  started: boolean;
  done: boolean;
  date: Date;
};

/** How many of each kind are considered. Enough to rotate, few enough to read. */
const CONSIDER = 4;

/**
 * What today could be about, in the order it should be considered.
 *
 * The plan comes first because it is the thing they built and the thing with
 * a date on it. Then what is overdue, because a topic with a review date that
 * has passed is one the app already decided they were losing. Then the
 * weakest, which is what to do on an ordinary Tuesday with nothing due.
 */
export async function lessonCandidates(userId: string, today: Date): Promise<LessonCandidate[]> {
  const day = startOfDay(today);
  const tomorrow = new Date(day.getTime() + 24 * 60 * 60 * 1000);

  const [planDays, due, weakest, subjects] = await Promise.all([
    prisma.examPlanDay.findMany({
      where: {
        plan: { userId, archivedAt: null },
        date: { gte: day, lt: tomorrow },
        done: false,
      },
      take: CONSIDER,
      // A plan carries a subject id but has no relation to the row, so the
      // names are read once below rather than joined here.
      select: { focus: true, detail: true, plan: { select: { subjectId: true } } },
    }),
    prisma.topic.findMany({
      where: { subject: { userId }, nextReview: { lte: tomorrow } },
      orderBy: { nextReview: "asc" },
      take: CONSIDER,
      select: { id: true, name: true, weaknessNote: true, subjectId: true, subject: { select: { name: true } } },
    }),
    prisma.topic.findMany({
      where: { subject: { userId } },
      orderBy: [{ progressPct: "asc" }, { examRelevance: "desc" }],
      take: CONSIDER,
      select: { id: true, name: true, weaknessNote: true, subjectId: true, subject: { select: { name: true } } },
    }),
    prisma.subject.findMany({ where: { userId }, select: { id: true, name: true } }),
  ]);

  const subjectName = new Map(subjects.map((subject) => [subject.id, subject.name]));

  const candidates: LessonCandidate[] = [];
  const seen = new Set<string>();
  const add = (candidate: LessonCandidate) => {
    if (seen.has(candidate.key)) return;
    seen.add(candidate.key);
    candidates.push(candidate);
  };

  for (const planDay of planDays) {
    add({
      key: `plan:${planDay.focus.toLowerCase()}`,
      focus: planDay.focus,
      detail: planDay.detail,
      subjectId: planDay.plan.subjectId,
      subjectName: planDay.plan.subjectId ? (subjectName.get(planDay.plan.subjectId) ?? null) : null,
      topicId: null,
      source: "plan",
    });
  }
  for (const topic of due) {
    add({
      key: topic.id,
      focus: topic.name,
      detail: topic.weaknessNote,
      subjectId: topic.subjectId,
      subjectName: topic.subject?.name ?? null,
      topicId: topic.id,
      source: "review",
    });
  }
  for (const topic of weakest) {
    add({
      key: topic.id,
      focus: topic.name,
      detail: topic.weaknessNote,
      subjectId: topic.subjectId,
      subjectName: topic.subject?.name ?? null,
      topicId: topic.id,
      source: "weakest",
    });
  }

  return candidates;
}

function toState(chat: {
  id: string;
  lessonFocus: string | null;
  lessonDetail: string | null;
  lessonSource: string | null;
  lessonDate: Date | null;
  lessonSubject: { name: string } | null;
  _count: { messages: number };
}): LessonState {
  return {
    chatId: chat.id,
    focus: chat.lessonFocus ?? "Today's lesson",
    detail: chat.lessonDetail,
    subjectName: chat.lessonSubject?.name ?? null,
    source: (chat.lessonSource as LessonSource) ?? "weakest",
    started: chat._count.messages > 0,
    // A lesson is done when the tutor has had its say and the student has
    // stopped answering — which is not a flag anyone sets, so it is read from
    // the conversation having gone somewhere rather than guessed at.
    done: false,
    date: chat.lessonDate ?? startOfDay(new Date()),
  };
}

const WITH_LESSON = {
  _count: { select: { messages: true } },
  lessonSubject: { select: { name: true } },
} as const;

/**
 * Today's lesson, made if today has not got one.
 *
 * One a day, found by its date rather than by guessing from the chat list:
 * opening the page twice before answering anything must not leave two
 * half-started lessons behind. Null when there is genuinely nothing to teach
 * — no subjects, no topics, no plan — which the page turns into a line about
 * adding a subject rather than an empty conversation.
 */
export async function openTodaysLesson(userId: string, today: Date = new Date()): Promise<LessonState | null> {
  const day = startOfDay(today);

  const existing = await prisma.schoolAIChat.findFirst({
    where: { userId, kind: "LESSON", lessonDate: day },
    include: WITH_LESSON,
  });
  if (existing) return toState(existing);

  const candidates = await lessonCandidates(userId, today);
  if (candidates.length === 0) return null;

  const recent = (
    await prisma.schoolAIChat.findMany({
      where: { userId, kind: "LESSON", lessonDate: { lt: day } },
      orderBy: { lessonDate: "desc" },
      take: RECENT_LESSONS,
      select: { lessonTopicId: true, lessonFocus: true },
    })
  ).map((chat) => chat.lessonTopicId ?? `plan:${(chat.lessonFocus ?? "").toLowerCase()}`);

  const chosen = pickLesson(candidates, recent);
  if (!chosen) return null;

  const created = await prisma.schoolAIChat.create({
    data: {
      userId,
      kind: "LESSON",
      title: lessonTitle(chosen.focus, chosen.subjectName, day),
      lessonDate: day,
      lessonFocus: chosen.focus,
      lessonDetail: chosen.detail,
      lessonSource: chosen.source,
      lessonSubjectId: chosen.subjectId,
      lessonTopicId: chosen.topicId,
    },
    include: WITH_LESSON,
  });
  return toState(created);
}

/**
 * The brief for a conversation, or nothing if it is an ordinary chat.
 *
 * Read on every turn rather than written into the first one: the material is
 * gathered fresh, so a document imported halfway through a lesson is in the
 * tutor's hands by the next question.
 */
export async function lessonBriefFor(userId: string, chatId: string): Promise<string> {
  const chat = await prisma.schoolAIChat.findFirst({
    where: { id: chatId, userId, kind: "LESSON" },
    select: {
      lessonFocus: true,
      lessonDetail: true,
      lessonSource: true,
      lessonDate: true,
      lessonSubjectId: true,
      lessonSubject: { select: { name: true } },
    },
  });
  if (!chat?.lessonFocus) return "";

  const material = materialBlock(
    await findStudyMaterial(userId, { about: chat.lessonFocus, subjectId: chat.lessonSubjectId })
  );

  return lessonDirection({
    focus: chat.lessonFocus,
    detail: chat.lessonDetail,
    subjectName: chat.lessonSubject?.name ?? null,
    source: (chat.lessonSource as LessonSource) ?? "weakest",
    material,
    date: chat.lessonDate ?? new Date(),
  });
}
