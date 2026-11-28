import { describe, expect, it } from "vitest";
import {
  MAX_CARDS_PER_BATCH,
  MAX_PAGES_PER_REQUEST,
  PAGES_PER_BATCH,
  batchPrompt,
  batchRanges,
  cardKey,
  documentTitle,
  importProgress,
  newCards,
  nextBatch,
  parseImportedBatch,
} from "@/lib/school/document-import";

/**
 * Reading a document the student already revises from.
 *
 * The shape of all of this comes from one document: 132 pages of Economics
 * definitions, the kind a school hands out. The API takes at most 100 pages
 * in a request, each page costs its text and an image of itself, and a
 * document inside a tool loop is re-sent in full every round — so the whole
 * thing in one pass is refused, and billed several times over if it isn't.
 * Hence batches, a cursor, and a failure that costs one batch.
 */

describe("splitting a document into batches", () => {
  it("covers every page exactly once, with a short last batch", () => {
    const ranges = batchRanges(132, 20);
    expect(ranges).toHaveLength(7);
    expect(ranges[0]).toEqual({ from: 1, to: 20 });
    expect(ranges.at(-1)).toEqual({ from: 121, to: 132 });

    const pages = ranges.flatMap((r) => Array.from({ length: r.to - r.from + 1 }, (_, i) => r.from + i));
    expect(pages).toEqual(Array.from({ length: 132 }, (_, i) => i + 1));
  });

  it("never asks for more pages than the API takes", () => {
    for (const size of [200, 1_000, Number.MAX_SAFE_INTEGER]) {
      for (const range of batchRanges(500, size)) {
        expect(range.to - range.from + 1).toBeLessThanOrEqual(MAX_PAGES_PER_REQUEST);
      }
    }
  });

  it("handles the documents that are not a nice round number of batches", () => {
    expect(batchRanges(1, 20)).toEqual([{ from: 1, to: 1 }]);
    expect(batchRanges(20, 20)).toEqual([{ from: 1, to: 20 }]);
    expect(batchRanges(21, 20)).toEqual([
      { from: 1, to: 20 },
      { from: 21, to: 21 },
    ]);
    expect(batchRanges(0, 20)).toEqual([]);
  });

  it("the default batch is under the API's ceiling", () => {
    expect(PAGES_PER_BATCH).toBeLessThanOrEqual(MAX_PAGES_PER_REQUEST);
  });
});

describe("the cursor, so a closed tab does not start the bill again", () => {
  it("walks a 132-page document batch by batch and then stops", () => {
    let cursor = 0;
    const seen: string[] = [];
    for (let guard = 0; guard < 20; guard += 1) {
      const batch = nextBatch(cursor, 132);
      if (!batch) break;
      seen.push(`${batch.from}-${batch.to}`);
      cursor = batch.to;
    }
    expect(seen).toEqual(["1-20", "21-40", "41-60", "61-80", "81-100", "101-120", "121-132"]);
    expect(nextBatch(132, 132)).toBeNull();
  });

  it("picks up from where it stopped, not from the start", () => {
    expect(nextBatch(60, 132)).toEqual({ from: 61, to: 80 });
  });

  it("a cursor past the end asks for nothing", () => {
    expect(nextBatch(200, 132)).toBeNull();
  });

  it("never reports more than all of it", () => {
    expect(importProgress(0, 132)).toBe(0);
    expect(importProgress(66, 132)).toBe(50);
    expect(importProgress(132, 132)).toBe(100);
    expect(importProgress(500, 132)).toBe(100);
    expect(importProgress(5, 0)).toBe(100);
  });
});

describe("reading what came back", () => {
  const good = JSON.stringify({
    heading: "Scarcity, choice and opportunity cost",
    notes: "## The fundamental economic problem\nUnlimited wants but scarce resources.",
    cards: [
      { front: "The fundamental economic problem", back: "Unlimited wants but scarce resources, so choices have to be made." },
      { front: "Opportunity cost", back: "The next best alternative forgone when a choice is made." },
    ],
  });

  it("reads a plain JSON answer", () => {
    const batch = parseImportedBatch(good);
    expect(batch?.heading).toBe("Scarcity, choice and opportunity cost");
    expect(batch?.cards).toHaveLength(2);
    expect(batch?.cards[1].back).toContain("next best alternative");
  });

  it("reads one wrapped in a code fence", () => {
    expect(parseImportedBatch("Here you go:\n\n```json\n" + good + "\n```")?.cards).toHaveLength(2);
  });

  it("reads one with a sentence in front of it", () => {
    expect(parseImportedBatch("Sure! " + good)?.cards).toHaveLength(2);
  });

  it("drops half-written cards rather than storing a blank side", () => {
    const batch = parseImportedBatch(
      JSON.stringify({ heading: "x", notes: "n", cards: [{ front: "Only a front" }, { back: "Only a back" }, { front: "Real", back: "Answer" }] })
    );
    expect(batch?.cards).toEqual([{ front: "Real", back: "Answer" }]);
  });

  it("caps a batch that has started inventing cards", () => {
    const many = Array.from({ length: 500 }, (_, i) => ({ front: `Q${i}`, back: `A${i}` }));
    expect(parseImportedBatch(JSON.stringify({ heading: "h", notes: "n", cards: many }))?.cards).toHaveLength(
      MAX_CARDS_PER_BATCH
    );
  });

  it("gives back nothing for an answer with nothing in it", () => {
    expect(parseImportedBatch("I couldn't read those pages.")).toBeNull();
    expect(parseImportedBatch(JSON.stringify({ heading: "h", notes: "", cards: [] }))).toBeNull();
  });

  it("keeps a batch that is notes only — a contents page has no cards in it", () => {
    const batch = parseImportedBatch(JSON.stringify({ heading: "Unit 1", notes: "Topics 1.1–1.6.", cards: [] }));
    expect(batch?.notes).toBe("Topics 1.1–1.6.");
    expect(batch?.cards).toEqual([]);
  });

  it("survives a truncated answer without throwing", () => {
    expect(() => parseImportedBatch('{"heading":"x","notes":"y","cards":[{"front":"a","back"')).not.toThrow();
  });
});

describe("not writing the same card twice", () => {
  it("skips a card the deck already holds", () => {
    const cards = [
      { front: "Opportunity cost", back: "The next best alternative forgone." },
      { front: "Positive statement", back: "A statement of fact that can be tested." },
    ];
    expect(newCards(cards, ["opportunity cost"])).toEqual([cards[1]]);
  });

  it("treats punctuation and spacing as the same question", () => {
    expect(cardKey("Opportunity cost?")).toBe(cardKey("  opportunity   COST  "));
    expect(newCards([{ front: "Opportunity cost?", back: "b" }], ["Opportunity cost"])).toEqual([]);
  });

  it("drops a duplicate inside one batch too", () => {
    const cards = [
      { front: "Scarcity", back: "One" },
      { front: "scarcity", back: "Two" },
    ];
    expect(newCards(cards, [])).toEqual([cards[0]]);
  });

  it("keeps everything when the deck is empty", () => {
    const cards = [{ front: "A", back: "1" }, { front: "B", back: "2" }];
    expect(newCards(cards, [])).toEqual(cards);
  });
});

describe("what the pages are asked for", () => {
  it("says which pages these are and that there are others", () => {
    const prompt = batchPrompt({ from: 21, to: 40 }, 132, "Year 12 Key Definitions");
    expect(prompt).toContain("pages 21–40");
    expect(prompt).toContain("132-page");
    expect(prompt).toContain("Year 12 Key Definitions");
    expect(prompt).toMatch(/one batch of several/i);
  });

  it("asks for the content rather than a description of it", () => {
    const prompt = batchPrompt({ from: 1, to: 20 }, 132, "x");
    expect(prompt).toMatch(/do not write that the pages/i);
    expect(prompt).toMatch(/title pages, contents/i);
  });
});

describe("the name it is filed under", () => {
  it("turns a downloaded filename into something readable", () => {
    expect(documentTitle("Year_12_Key_Definitions_Flashcards.pdf")).toBe("Year 12 Key Definitions Flashcards");
  });

  it("leaves a name that is already fine alone", () => {
    expect(documentTitle("Economics paper 2 mark scheme.pdf")).toBe("Economics paper 2 mark scheme");
  });

  it("drops the extension whatever case it is in", () => {
    expect(documentTitle("Slides.PDF")).toBe("Slides");
  });

  it("falls back rather than filing something under nothing", () => {
    expect(documentTitle(".pdf")).toBe("Document");
    expect(documentTitle("   ")).toBe("Document");
  });
});
