"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { answerChoiceQuestion } from "@/lib/school/study-mode-actions";
import { buildChoiceRound, shuffle, type ChoiceQuestion, type StudyCard } from "@/lib/school/study-modes";

const ROUND = 10;

/**
 * Multiple choice, on its own.
 *
 * Biology Paper 1 is thirty per cent of the grade and is nothing but this,
 * and recognising an answer among four is a different skill from producing
 * it — so it is a mode, not a button on the card.
 *
 * The round is built after mount rather than while rendering: it is drawn
 * at random, and a server and a browser drawing differently is a hydration
 * error rather than a quiz.
 */
export function ChoiceQuiz({ cards }: { cards: StudyCard[] }) {
  const [round, setRound] = useState<ChoiceQuestion[] | null>(null);
  const [index, setIndex] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [score, setScore] = useState(0);

  const deal = useCallback(() => {
    setRound(buildChoiceRound(shuffle(cards), ROUND));
    setIndex(0);
    setPicked(null);
    setScore(0);
  }, [cards]);

  useEffect(() => deal(), [deal]);

  if (cards.length < 3) {
    return (
      <p className="py-6 text-center text-sm text-muted">
        Multiple choice needs at least three cards, so there is something to choose between. Add a few below, or
        make some from your weak topics.
      </p>
    );
  }
  if (round === null) return <p className="py-6 text-center text-sm text-muted">Dealing a round…</p>;
  if (round.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-muted">
        Your cards are too alike for this to be a question worth asking — every wrong answer would give itself away.
      </p>
    );
  }

  if (index >= round.length) {
    return (
      <div className="flex flex-col items-center gap-3 py-6">
        <p className="text-3xl font-semibold tabular-nums">
          {score} / {round.length}
        </p>
        <p className="text-sm text-muted">
          {score === round.length
            ? "Every one. The ones you only recognised are still worth writing out in Theory."
            : "The ones you got wrong are due again today — they will come back in the cards."}
        </p>
        <Button size="sm" variant="secondary" onClick={deal}>
          Another round
        </Button>
      </div>
    );
  }

  const q = round[index];
  const answered = picked !== null;

  function choose(i: number) {
    if (answered) return;
    setPicked(i);
    if (i === q.correctIndex) setScore((s) => s + 1);
    // The page already knows which was right. This tells the card.
    void answerChoiceQuestion(q.cardId, q.options[i]).catch(() => {});
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between text-xs text-muted">
        <span>
          {index + 1} / {round.length}
        </span>
        <span className="tabular-nums">{score} right</span>
      </div>

      {q.topic && <p className="text-center text-xs text-muted">{q.topic}</p>}
      <p className="text-center text-lg font-medium">{q.question}</p>

      <ul className="flex flex-col gap-2">
        {q.options.map((option, i) => {
          const isRight = i === q.correctIndex;
          const state = !answered
            ? "border-border hover:border-accent"
            : isRight
              ? "border-success bg-success/10"
              : i === picked
                ? "border-danger bg-danger/10"
                : "border-border opacity-55";
          return (
            <li key={`${q.cardId}-${i}`}>
              <button
                type="button"
                onClick={() => choose(i)}
                disabled={answered}
                data-testid={`choice-${i}`}
                className={`w-full rounded-lg border px-3 py-2.5 text-left text-sm transition ${state}`}
              >
                <span className="mr-2 font-semibold text-muted">{"ABCD"[i]}</span>
                {option}
              </button>
            </li>
          );
        })}
      </ul>

      {answered && (
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm font-medium" data-testid="choice-verdict">
            {picked === q.correctIndex ? "✅ Right" : "❌ Not that one"}
          </p>
          <Button
            size="sm"
            variant="secondary"
            data-testid="choice-next"
            onClick={() => {
              setPicked(null);
              setIndex((i) => i + 1);
            }}
          >
            {index + 1 === round.length ? "See the score" : "Next"}
          </Button>
        </div>
      )}
    </div>
  );
}
