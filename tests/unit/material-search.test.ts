import { describe, expect, it } from "vitest";
import {
  materialBlock,
  MAX_MATERIAL_TOTAL,
  rankMaterial,
  searchTerms,
  type MaterialItem,
} from "@/lib/school/material-search";

/**
 * The tutor reaching the student's own material.
 *
 * Asked to explain opportunity cost it used to explain opportunity cost in
 * general, from training — correct, and not what their teacher's slides say
 * or what the exam board wants. The whole point of reading a document into
 * notes and cards is that there is something of theirs to explain from.
 *
 * What has to hold: a question phrased as a question finds the same thing as
 * a search box would, material about something else never comes back at all,
 * and nothing here grows a prompt without limit.
 */

const notes = (title: string, body: string): MaterialItem => ({ kind: "notes", title, body });
const page = (title: string, body: string): MaterialItem => ({ kind: "page", title, body });
const card = (title: string, body: string): MaterialItem => ({ kind: "card", title, body });
const confusion = (title: string, body: string): MaterialItem => ({ kind: "confusion", title, body });

describe("the words worth matching on", () => {
  it("takes the content words out of a question", () => {
    // "can you explain opportunity cost to me" has to find what "opportunity
    // cost" finds, or their notes are only reachable by typing like a search
    // box.
    expect(searchTerms("Can you explain opportunity cost to me?")).toEqual(["opportunity", "cost"]);
  });

  it("drops the asking words and the short ones", () => {
    expect(searchTerms("what does PED mean")).toEqual(["ped"]);
    expect(searchTerms("why is this so")).toEqual([]);
  });

  it("keeps German words, because that is how they ask", () => {
    expect(searchTerms("erklär mir Opportunitätskosten")).toContain("opportunitätskosten");
  });

  it("says a word once, however often it was typed", () => {
    expect(searchTerms("elasticity elasticity elasticity")).toEqual(["elasticity"]);
  });
});

describe("ranking what they have against what they asked", () => {
  const library: MaterialItem[] = [
    notes("Unit 1 — Scarcity and choice", "Scarcity means there are not enough resources to satisfy all wants."),
    notes("Unit 1 — Opportunity cost", "Opportunity cost is the next best alternative forgone when a choice is made."),
    page("Biology — osmosis", "Water moves from high to low water potential."),
    card("Opportunity cost", "What is opportunity cost?\nThe next best alternative forgone."),
    confusion("Elasticity", "I never know which way revenue goes when price rises."),
  ];

  it("brings back the piece that is about it", () => {
    const [first] = rankMaterial(library, "explain opportunity cost", 3);
    expect(first.title).toBe("Unit 1 — Opportunity cost");
  });

  it("never brings back material about something else", () => {
    // Half a page about osmosis in front of a tutor is worse than nothing:
    // it will dutifully explain whatever it was handed.
    const found = rankMaterial(library, "opportunity cost", 10);
    expect(found.map((item) => item.title)).not.toContain("Biology — osmosis");
  });

  it("comes back empty rather than guessing", () => {
    expect(rankMaterial(library, "photosynthesis", 5)).toEqual([]);
    expect(rankMaterial(library, "the", 5)).toEqual([]);
  });

  it("prefers the whole phrase to its words scattered about", () => {
    const items = [
      notes("Costs", "Fixed cost, variable cost, average cost. An opportunity for revision."),
      notes("Choice", "Opportunity cost is the next best alternative forgone."),
    ];
    expect(rankMaterial(items, "opportunity cost", 1)[0].title).toBe("Choice");
  });

  it("puts a document's notes above a single card when they score the same", () => {
    // Handed two equally-matching things, the tutor should get the one with
    // the most in it.
    const items = [card("Osmosis", "Osmosis"), notes("Osmosis", "Osmosis")];
    expect(rankMaterial(items, "osmosis", 2).map((i) => i.kind)).toEqual(["notes", "card"]);
  });

  it("gives back no more than it was asked for", () => {
    expect(rankMaterial(library, "opportunity cost scarcity elasticity", 2)).toHaveLength(2);
  });
});

describe("the block the prompt carries", () => {
  it("says where each piece came from, because that changes its authority", () => {
    const block = materialBlock([
      notes("Unit 1 — Opportunity cost", "The next best alternative forgone."),
      confusion("Elasticity", "I never know which way revenue goes."),
    ]);
    expect(block).toContain("Notes from a document they imported");
    expect(block).toContain("Something they marked as not understood");
    expect(block).toContain("The next best alternative forgone.");
  });

  it("is empty when there is nothing, rather than a heading with nothing under it", () => {
    expect(materialBlock([])).toBe("");
  });

  it("stops before it can grow the prompt without limit", () => {
    const huge = Array.from({ length: 50 }, (_, i) => notes(`Section ${i}`, "x".repeat(5_000)));
    const block = materialBlock(huge);
    expect(block.length).toBeLessThanOrEqual(MAX_MATERIAL_TOTAL + 500);
    // And what it did take is whole pieces, not a sentence cut in half
    // between two of them.
    expect(block.startsWith("--- Notes from a document they imported")).toBe(true);
  });
});
