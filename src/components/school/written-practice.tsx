"use client";

import { useState } from "react";
import { useSafeTransition } from "@/lib/hooks/use-safe-transition";
import { Button } from "@/components/ui/button";
import { AIMessageContent } from "@/components/shared/ai-message";
import { gradeWrittenAnswer, type WrittenVerdict } from "@/lib/school/study-mode-actions";

type Card = { id: string; front: string; topic: string | null };

/**
 * Writing the answer out, and being told where the gaps are.
 *
 * The third mode, and the one closest to the papers that carry most of the
 * marks: Biology Paper 3 and every Economics paper are written, and the
 * marks there go to saying the thing in the words the mark scheme uses, not
 * to having recognised it.
 *
 * The card's own answer is always shown afterwards, whether or not the AI
 * had anything to say. Writing something and then reading what it should
 * have said is the exercise; a verdict without it would be a worse card.
 */
export function WrittenPractice({ cards }: { cards: Card[] }) {
  const [index, setIndex] = useState(0);
  const [text, setText] = useState("");
  const [verdict, setVerdict] = useState<WrittenVerdict | null>(null);
  const [pending, startTransition] = useSafeTransition();

  if (cards.length === 0) {
    return <p className="py-6 text-center text-sm text-muted">No cards yet. Add one below and it can be written out here.</p>;
  }

  const card = cards[Math.min(index, cards.length - 1)];

  function check() {
    startTransition(async () => setVerdict(await gradeWrittenAnswer(card.id, text)));
  }

  function nextCard() {
    setVerdict(null);
    setText("");
    setIndex((i) => (i + 1) % cards.length);
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between text-xs text-muted">
        <span>
          {Math.min(index + 1, cards.length)} / {cards.length}
        </span>
        {card.topic && <span>{card.topic}</span>}
      </div>

      <p className="text-lg font-medium">{card.front}</p>

      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={5}
        disabled={verdict !== null}
        placeholder="Write the answer as you would in the exam — full sentences, the terms the mark scheme wants."
        data-testid="written-answer"
        className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-accent disabled:opacity-70"
      />

      {verdict === null ? (
        <div className="flex items-center gap-2">
          <Button size="sm" disabled={pending || !text.trim()} onClick={check} data-testid="written-check">
            {pending ? "Marking…" : "Mark it"}
          </Button>
          <Button size="sm" variant="ghost" onClick={nextCard}>
            Skip
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-3" data-testid="written-verdict">
          <div className="rounded-lg border border-border bg-surface-muted p-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">What the card says</p>
            <p className="mt-1 text-sm">{verdict.expected}</p>
          </div>

          <div className="rounded-lg border border-border p-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">
              Terms you did not use — {verdict.overlap}% of the answer&apos;s wording
            </p>
            {verdict.missing.length === 0 ? (
              <p className="mt-1 text-sm">You used every term the card does. 👏</p>
            ) : (
              <ul className="mt-2 flex flex-wrap gap-1.5" data-testid="written-missing">
                {verdict.missing.map((word) => (
                  <li key={word} className="rounded-full border border-warning/50 bg-warning/10 px-2 py-0.5 text-xs">
                    {word}
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-2 text-xs text-muted">
              A word match, not a mark — it only points at what to go back to. Saying it another way still counts.
            </p>
          </div>

          {verdict.feedback && (
            <div className="rounded-lg border border-accent/40 bg-accent/5 p-3 text-sm">
              <AIMessageContent content={verdict.feedback} />
            </div>
          )}
          {verdict.aiError && <p className="text-xs text-danger">{verdict.aiError}</p>}

          <Button size="sm" variant="secondary" onClick={nextCard} data-testid="written-next">
            Next card
          </Button>
        </div>
      )}
    </div>
  );
}
