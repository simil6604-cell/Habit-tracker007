import { describe, expect, it } from "vitest";
import { noteFromSections } from "@/lib/notebook/from-markdown";
import { noteBlockText, parseNoteDoc, serializeNoteDoc, type Block } from "@/lib/notebook/note-doc";

/**
 * The notes a document reader wrote, becoming a page you can write on.
 *
 * The one rule that is not about tidiness: the notebook stores typed blocks
 * rather than markup, and this is the only thing that converts text into
 * them. If it ever produced a mark from something that was not a mark, or
 * carried markup through as markup, the page would be the place AI-written
 * text reaches the DOM.
 */

const types = (blocks: Block[]) => blocks.map((block) => block.type);
const texts = (blocks: Block[]) => blocks.map(noteBlockText);

describe("markdown notes as notebook blocks", () => {
  it("makes one block per line", () => {
    const { blocks } = noteFromSections([{ heading: "", notes: "One\nTwo\nThree" }]);
    expect(texts(blocks)).toEqual(["One", "Two", "Three"]);
    expect(types(blocks)).toEqual(["p", "p", "p"]);
  });

  it("recognises the lines a model actually writes", () => {
    const { blocks } = noteFromSections([
      {
        heading: "",
        notes: ["# Scarcity", "## Key terms", "- Unlimited wants", "1. Define it", "> Remember this", "---", "Body"].join(
          "\n"
        ),
      },
    ]);
    expect(types(blocks)).toEqual(["h1", "h2", "bullet", "numbered", "p", "divider", "p"]);
    expect(texts(blocks)).toEqual([
      "Scarcity",
      "Key terms",
      "Unlimited wants",
      "Define it",
      "Remember this",
      "",
      "Body",
    ]);
  });

  it("turns a deeper heading into a subheading rather than losing it", () => {
    const { blocks } = noteFromSections([{ heading: "", notes: "### Opportunity cost" }]);
    expect(types(blocks)).toEqual(["h2"]);
    expect(texts(blocks)).toEqual(["Opportunity cost"]);
  });

  it("reads a checklist, ticks and all", () => {
    const { blocks } = noteFromSections([{ heading: "", notes: "- [ ] Learn it\n- [x] Done it" }]);
    expect(types(blocks)).toEqual(["todo", "todo"]);
    expect(blocks.map((block) => block.done)).toEqual([false, true]);
    expect(texts(blocks)).toEqual(["Learn it", "Done it"]);
  });

  it("keeps bold and italic as marks", () => {
    const { blocks } = noteFromSections([{ heading: "", notes: "The **next best** alternative *forgone*." }]);
    expect(blocks[0].spans).toEqual([
      { text: "The ", marks: [] },
      { text: "next best", marks: ["bold"] },
      { text: " alternative ", marks: [] },
      { text: "forgone", marks: ["italic"] },
      { text: ".", marks: [] },
    ]);
  });

  it("leaves markup as the characters it is", () => {
    // The whole reason this file exists rather than storing the notes as
    // HTML: whatever the model wrote, it is text, and it stays text.
    const { blocks } = noteFromSections([
      { heading: "", notes: '<b>bold</b> and <img src=x onerror="alert(1)"> and <script>alert(2)</script>' },
    ]);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("p");
    expect(noteBlockText(blocks[0])).toBe('<b>bold</b> and <img src=x onerror="alert(1)"> and <script>alert(2)</script>');
    expect(blocks[0].spans.every((span) => span.marks.length === 0)).toBe(true);
  });

  it("drops blank lines rather than keeping them as empty paragraphs", () => {
    const { blocks } = noteFromSections([{ heading: "", notes: "One\n\n\nTwo" }]);
    expect(texts(blocks)).toEqual(["One", "Two"]);
  });

  it("puts a heading above each section and a rule between them", () => {
    const { blocks } = noteFromSections([
      { heading: "Scarcity", notes: "Wants exceed resources." },
      { heading: "Opportunity cost", notes: "The next best alternative." },
    ]);
    expect(types(blocks)).toEqual(["h1", "p", "divider", "h1", "p"]);
    expect(texts(blocks)[0]).toBe("Scarcity");
    expect(texts(blocks)[3]).toBe("Opportunity cost");
  });

  it("is never an empty page", () => {
    const { blocks } = noteFromSections([]);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("p");
  });

  it("survives the round trip through the database unchanged", () => {
    const made = noteFromSections([
      { heading: "Key definitions", notes: "## Scarcity\n- **Scarcity**: wants exceed resources\n- [x] learnt" },
    ]);
    const back = parseNoteDoc(serializeNoteDoc(made));
    expect(types(back.blocks)).toEqual(types(made.blocks));
    expect(texts(back.blocks)).toEqual(texts(made.blocks));
    expect(back.blocks.map((b) => b.done)).toEqual(made.blocks.map((b) => b.done));
  });
});
