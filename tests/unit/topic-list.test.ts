import { describe, expect, it } from "vitest";
import { cleanTopicName, isUsableTopicName, newTopics, MAX_TOPICS_PER_CALL } from "@/lib/school/topic-list";

/**
 * The topic list a syllabus turns into.
 *
 * Asked for: "give me exactly the right topics so I revise the right things".
 * The failure mode is not an empty table, it is a table that looks right —
 * "1.1" next to "Scarcity, choice and opportunity cost" as two topics, a
 * "Glossary" to revise, and every topic twice because the syllabus was
 * imported again.
 */

describe("cleaning a heading into a topic name", () => {
  it("takes dotted syllabus numbering off the front", () => {
    expect(cleanTopicName("1.1 Scarcity, choice and opportunity cost")).toBe(
      "Scarcity, choice and opportunity cost"
    );
    expect(cleanTopicName("2.3.4  Price elasticity of supply")).toBe("Price elasticity of supply");
  });

  it("takes punctuated and word-led numbering off too", () => {
    expect(cleanTopicName("3) Government intervention")).toBe("Government intervention");
    expect(cleanTopicName("Unit 2 — The price system")).toBe("The price system");
    expect(cleanTopicName("Topic 4: Enzymes")).toBe("Enzymes");
  });

  it("leaves a number that is part of the topic alone", () => {
    // A greedier rule turns a Literature set text into "and dystopia".
    expect(cleanTopicName("1984 and dystopia")).toBe("1984 and dystopia");
    expect(cleanTopicName("1984")).toBe("1984");
    expect(cleanTopicName("20th century poetry")).toBe("20th century poetry");
  });

  it("drops trailing punctuation and collapses whitespace", () => {
    expect(cleanTopicName("  The   macroeconomy :  ")).toBe("The macroeconomy");
  });
});

describe("whether a heading is a topic at all", () => {
  it("keeps real topics, including short ones", () => {
    expect(isUsableTopicName("pH")).toBe(true);
    expect(isUsableTopicName("Osmosis")).toBe(true);
  });

  it("drops the pages of a syllabus that are not topics", () => {
    for (const heading of ["Contents", "Command words", "Assessment objectives", "Glossary", "Key concepts"]) {
      expect(isUsableTopicName(heading), heading).toBe(false);
    }
  });

  it("keeps a topic that merely contains one of those words", () => {
    // "Assessment objectives" is not a topic; "Assessment of market failure" is.
    expect(isUsableTopicName("Assessment of market failure")).toBe(true);
    expect(isUsableTopicName("Glossary of economic terms")).toBe(true);
  });

  it("drops what is left when a heading was only a number", () => {
    expect(isUsableTopicName(cleanTopicName("4.2"))).toBe(false);
    expect(isUsableTopicName("—")).toBe(false);
  });

  it("drops a sentence that wandered in", () => {
    expect(isUsableTopicName("x".repeat(200))).toBe(false);
  });
});

describe("choosing what to write", () => {
  it("writes the cleaned names", () => {
    const made = newTopics([{ name: "1.1 Scarcity and choice" }], []);
    expect(made).toEqual([{ name: "Scarcity and choice", unit: null }]);
  });

  it("does not add a topic the subject already has, whatever the case or punctuation", () => {
    const made = newTopics(
      [{ name: "Price elasticity of demand" }, { name: "Opportunity cost" }],
      ["price elasticity of demand!"]
    );
    expect(made.map((t) => t.name)).toEqual(["Opportunity cost"]);
  });

  it("does not add the same topic twice from one syllabus", () => {
    // A syllabus names a topic in its contents and again in its body.
    const made = newTopics([{ name: "1 Enzymes" }, { name: "Enzymes" }], []);
    expect(made).toHaveLength(1);
  });

  it("keeps the unit a topic sits under, and drops it when it just repeats the topic", () => {
    expect(newTopics([{ name: "Scarcity", unit: "1 Basic economic ideas" }], [])).toEqual([
      { name: "Scarcity", unit: "Basic economic ideas" },
    ]);
    expect(newTopics([{ name: "Enzymes", unit: "Enzymes" }], [])[0].unit).toBeNull();
  });

  it("caps what one call can write", () => {
    const many = Array.from({ length: 200 }, (_, i) => ({ name: `Topic number ${i}` }));
    expect(newTopics(many, [])).toHaveLength(MAX_TOPICS_PER_CALL);
    expect(newTopics(many, [], 5)).toHaveLength(5);
  });

  it("writes nothing rather than rubbish when a syllabus had none", () => {
    expect(newTopics([{ name: "Contents" }, { name: "4.2" }, { name: "   " }], [])).toEqual([]);
  });
});
