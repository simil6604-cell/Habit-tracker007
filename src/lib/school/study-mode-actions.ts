"use server";

import { requireUserId } from "@/lib/auth/require-user";
import { prisma } from "@/lib/db/prisma";
import { getAIProvider, isRealAIConfigured } from "@/lib/ai/provider";
import { buildAcademicSystemPrompt } from "@/lib/ai/academic-prompt";
import { aiFailureMessage } from "@/lib/ai/api-key";
import { missingKeyTerms, overlapPercent, sameAnswer } from "./study-modes";

export type ChoiceVerdict = {
  correct: boolean;
  /** The card's own answer, so the page can show it whichever was picked. */
  answer: string;
};

export type WrittenVerdict = {
  /** The card's answer, always shown: the point is to compare, not to be marked. */
  expected: string;
  /** Terms from the answer that the student did not write. May be empty. */
  missing: string[];
  /** How much of the answer's vocabulary turned up, 0–100. */
  overlap: number;
  /** The AI's marking, when there is one. */
  feedback: string | null;
  /** Set when the AI was asked and could not answer. */
  aiError: string | null;
};

/**
 * Marking one multiple-choice answer, and nudging the card if it was wrong.
 *
 * Which option was right is already on the page — the question was built
 * there — so this is not what tells the student. It is here because the
 * page may not decide what a wrong answer costs: it re-derives the verdict
 * from the card itself.
 *
 * A wrong answer brings the card back to today. A right one changes
 * nothing, deliberately: recognising an answer among four is not recalling
 * it, and letting it push a card further away would quietly undo the
 * spacing that the card mode earns honestly.
 */
export async function answerChoiceQuestion(cardId: string, chosen: string): Promise<ChoiceVerdict> {
  const userId = await requireUserId();
  const card = await prisma.flashcard.findFirst({
    where: { id: cardId, userId },
    select: { id: true, back: true },
  });
  if (!card) throw new Error("Card not found");

  const correct = sameAnswer(card.back, chosen);
  if (!correct) {
    await prisma.flashcard.update({
      where: { id: card.id },
      data: { dueDate: new Date(), interval: 1, repetitions: 0, lastResult: "AGAIN" },
    });
  }
  return { correct, answer: card.back };
}

/**
 * Marking what the student wrote out in their own words.
 *
 * Two halves, and the second is not a consolation prize. The AI reads the
 * answer and says where the gap is. The word comparison runs either way and
 * is all there is when no key is configured — "you did not mention active
 * transport" is worth having on its own, and it is the half that cannot
 * fail, run out of credit, or be confidently wrong.
 *
 * The expected answer always comes back. Writing something and then seeing
 * what it should have said is the exercise; a mark without it would be a
 * worse version of the card mode.
 */
export async function gradeWrittenAnswer(cardId: string, written: string): Promise<WrittenVerdict> {
  const userId = await requireUserId();
  const card = await prisma.flashcard.findFirst({
    where: { id: cardId, userId },
    select: { front: true, back: true, topic: true, subject: { select: { name: true, level: true } } },
  });
  if (!card) throw new Error("Card not found");

  const answer = written.trim().slice(0, 4_000);
  const base = {
    expected: card.back,
    missing: missingKeyTerms(card.back, answer),
    overlap: overlapPercent(card.back, answer),
  };

  if (!answer) {
    return { ...base, feedback: null, aiError: null };
  }
  if (!isRealAIConfigured) {
    return { ...base, feedback: null, aiError: null };
  }

  const school = await prisma.school.findUnique({ where: { userId } });
  const system = buildAcademicSystemPrompt(school?.educationSystem, card.subject);
  const prompt = [
    card.subject?.name ? `Subject: ${card.subject.name}` : null,
    card.topic ? `Topic: ${card.topic}` : null,
    "",
    `Question: ${card.front}`,
    `The answer on the card: ${card.back}`,
    `What the student wrote: ${answer}`,
    "",
    "Mark it the way their exam board would. Three short parts, in this order and nothing else:",
    "1. Correct, partially correct, or incorrect — one line.",
    "2. What is missing or wrong — name it, do not list everything they got right.",
    "3. The same answer written as it would earn the marks — short, in the wording the mark scheme uses.",
    "Answer in the language the student wrote in.",
  ]
    .filter((line) => line !== null)
    .join("\n");

  try {
    return { ...base, feedback: await getAIProvider().generate(prompt, { system, maxTokens: 1_200 }), aiError: null };
  } catch (err) {
    return { ...base, feedback: null, aiError: aiFailureMessage(err) };
  }
}
