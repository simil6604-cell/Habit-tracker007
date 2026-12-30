import { describe, it, expect } from "vitest";
import {
  buildChoiceQuestion,
  buildChoiceRound,
  contentWords,
  missingKeyTerms,
  overlapPercent,
  shuffle,
  type StudyCard,
} from "@/lib/school/study-modes";

function card(id: string, front: string, back: string, topic: string | null = null, subjectId: string | null = "bio"): StudyCard {
  return { id, front, back, topic, subjectId };
}

/** A fixed sequence, so the shuffle is the same every run. */
function fixedRand(values: number[]): () => number {
  let i = 0;
  return () => values[i++ % values.length];
}

const DECK: StudyCard[] = [
  card("1", "What is osmosis?", "Diffusion of water across a partially permeable membrane", "Transport"),
  card("2", "What is diffusion?", "Net movement of particles from high to low concentration", "Transport"),
  card("3", "What is active transport?", "Movement against a gradient using energy from respiration", "Transport"),
  card("4", "What is a catalyst?", "A substance that speeds up a reaction without being used up", "Enzymes"),
  card("5", "Where is amylase made?", "The salivary glands and the pancreas", "Enzymes"),
];

describe("building a multiple-choice question", () => {
  it("puts the card's own answer among the options and says which it is", () => {
    const q = buildChoiceQuestion(DECK[0], DECK, fixedRand([0.1, 0.5, 0.9, 0.3]));
    expect(q).not.toBeNull();
    expect(q!.question).toBe("What is osmosis?");
    expect(q!.options).toHaveLength(4);
    expect(q!.options[q!.correctIndex]).toBe(DECK[0].back);
  });

  it("never offers the same answer twice", () => {
    const q = buildChoiceQuestion(DECK[0], DECK, fixedRand([0.2, 0.7, 0.4]))!;
    expect(new Set(q.options).size).toBe(q.options.length);
  });

  it("takes its wrong answers from the same topic before anywhere else", () => {
    const q = buildChoiceQuestion(DECK[0], DECK, fixedRand([0.5]))!;
    const sameTopicBacks = DECK.filter((c) => c.topic === "Transport" && c.id !== "1").map((c) => c.back);
    const wrong = q.options.filter((o) => o !== DECK[0].back);
    // Only two other Transport cards exist, so both must be used before
    // an Enzymes card is reached for the fourth slot.
    for (const back of sameTopicBacks) expect(wrong).toContain(back);
  });

  it("refuses a card whose deck cannot supply two different wrong answers", () => {
    const thin = [card("1", "Q", "A"), card("2", "Q2", "A")];
    expect(buildChoiceQuestion(thin[0], thin, fixedRand([0.5]))).toBeNull();
  });

  it("does not treat the same answer written differently as a distractor", () => {
    const deck = [
      card("1", "Q", "Water moves in"),
      card("2", "Q2", "  water moves in.  "),
      card("3", "Q3", "Water moves out"),
      card("4", "Q4", "Nothing moves"),
    ];
    const q = buildChoiceQuestion(deck[0], deck, fixedRand([0.5]))!;
    expect(q.options).not.toContain("  water moves in.  ");
    expect(q.options[q.correctIndex]).toBe("Water moves in");
  });

  it("builds a round and skips what it cannot ask", () => {
    const round = buildChoiceRound(DECK, 3, fixedRand([0.3, 0.6]));
    expect(round).toHaveLength(3);
    expect(round.map((q) => q.cardId)).toEqual(["1", "2", "3"]);
    for (const q of round) expect(q.options[q.correctIndex]).toBeTruthy();
  });

  it("asks for no more than the round length, even with a big deck", () => {
    expect(buildChoiceRound(DECK, 2, fixedRand([0.5]))).toHaveLength(2);
  });
});

describe("shuffling", () => {
  it("keeps every item, exactly once", () => {
    const out = shuffle([1, 2, 3, 4, 5], fixedRand([0.1, 0.9, 0.4, 0.7]));
    expect([...out].sort()).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("what a written answer missed", () => {
  it("ignores the words that mean nothing on their own, in both languages", () => {
    expect(contentWords("Das ist eine Zelle and the membrane")).toEqual(["zelle", "membrane"]);
  });

  it("names the terms that are not there", () => {
    const missing = missingKeyTerms(
      "Diffusion of water across a partially permeable membrane",
      "Wasser bewegt sich durch eine Membran"
    );
    expect(missing).toContain("diffusion");
    expect(missing).toContain("permeable");
    // Answered in German about English material, which is how this student
    // works: "Membran" counts as having said "membrane".
    expect(missing).not.toContain("membrane");
  });

  it("counts a German word for an English one, and an ending that differs", () => {
    // The compound holds "membrane"; it does not hold "cell", because the
    // German for it starts with another letter. Honest either way.
    expect(missingKeyTerms("the cell membrane", "Zellmembran")).toEqual(["cell"]);
    expect(missingKeyTerms("aerobic respiration", "respiratory processes, aerobically")).toEqual([]);
  });

  it("still tells two words apart that merely start alike", () => {
    expect(missingKeyTerms("diffusion happens", "different things happen")).toContain("diffusion");
  });

  it("counts a full answer as full, and an empty one as nothing", () => {
    const expected = "Movement against a gradient using energy";
    expect(overlapPercent(expected, expected)).toBe(100);
    expect(overlapPercent(expected, "")).toBe(0);
  });

  it("is not fooled by capitals or punctuation", () => {
    expect(missingKeyTerms("The Pancreas.", "pancreas")).toEqual([]);
  });

  it("gives a part mark for a part answer", () => {
    const pct = overlapPercent("salivary glands and the pancreas", "the pancreas");
    expect(pct).toBeGreaterThan(0);
    expect(pct).toBeLessThan(100);
  });
});
