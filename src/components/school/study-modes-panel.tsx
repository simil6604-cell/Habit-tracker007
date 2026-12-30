"use client";

import { useState } from "react";
import { Layers, ListChecks, PenLine } from "lucide-react";
import { FlashcardReview } from "./flashcard-review";
import { ChoiceQuiz } from "./choice-quiz";
import { WrittenPractice } from "./written-practice";
import type { StudyCard } from "@/lib/school/study-modes";

type Mode = "cards" | "choice" | "written";

const MODES: { id: Mode; label: string; icon: typeof Layers; blurb: string }[] = [
  { id: "cards", label: "Cards", icon: Layers, blurb: "Recall it from nothing. This is the one that moves the review schedule." },
  { id: "choice", label: "Multiple choice", icon: ListChecks, blurb: "Pick the right answer out of four — the shape of Biology Paper 1." },
  { id: "written", label: "Theory", icon: PenLine, blurb: "Write it out, then see what the card says and which terms you missed." },
];

/**
 * One deck, three ways of being tested on it.
 *
 * Kept apart on purpose: they are different skills. Recognising an answer
 * among four is not recalling it, and neither is writing it in the words a
 * mark scheme wants. Folding them into one screen would let the easiest of
 * the three stand in for the other two, which is exactly the habit that
 * makes revision feel productive and change nothing.
 */
export function StudyModesPanel({ due, all }: { due: StudyCard[]; all: StudyCard[] }) {
  const [mode, setMode] = useState<Mode>("cards");
  const active = MODES.find((m) => m.id === mode)!;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="How to be tested">
        {MODES.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={mode === id}
            data-testid={`mode-${id}`}
            onClick={() => setMode(id)}
            className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium transition ${
              mode === id
                ? "border-accent bg-accent/10 text-accent"
                : "border-border text-muted hover:border-accent hover:text-foreground"
            }`}
          >
            <Icon size={14} />
            {label}
          </button>
        ))}
      </div>

      <p className="text-xs text-muted">{active.blurb}</p>

      <div className="border-t border-border pt-4">
        {mode === "cards" && <FlashcardReview cards={due.map((c) => ({ id: c.id, front: c.front, back: c.back, topic: c.topic }))} />}
        {mode === "choice" && <ChoiceQuiz cards={all} />}
        {mode === "written" && (
          <WrittenPractice cards={(due.length > 0 ? due : all).map((c) => ({ id: c.id, front: c.front, topic: c.topic }))} />
        )}
      </div>
    </div>
  );
}
