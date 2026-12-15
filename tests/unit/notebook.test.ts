import { describe, expect, it } from "vitest";
import {
  cleanPageTitle,
  emptyNote,
  MAX_BLOCK_CHARS,
  noteIsEmpty,
  notePreview,
  noteText,
  pageLabel,
  parseNoteDoc,
  serializeNoteDoc,
  UNTITLED_PAGE,
  type NoteDoc,
} from "@/lib/notebook/note-doc";
import {
  ERASER_RADIUS,
  parseStrokes,
  PEN_COLORS,
  pointsAttribute,
  serializeStrokes,
  strokeHit,
  type Stroke,
} from "@/lib/notebook/strokes";

/**
 * A page of the notebook, read back.
 *
 * The reason this is tested as hard as it is: these two parsers are the only
 * thing standing between what is in the database and what is drawn on the
 * screen. A page can come back from a backup file, from an older version of
 * this app, or from a row somebody edited by hand, and every one of those
 * has to end up as text and marks or as an empty page — never as a block
 * type the renderer has no case for, and never as a colour that was not
 * offered.
 */

const doc = (blocks: NoteDoc["blocks"]): string => JSON.stringify({ blocks });

describe("reading a stored page", () => {
  it("keeps a page that is exactly what it should be", () => {
    const stored = doc([
      { id: "a", type: "h1", spans: [{ text: "Osmosis", marks: [] }], done: false },
      { id: "b", type: "p", spans: [{ text: "Water moves", marks: ["bold"] }], done: false },
    ]);
    expect(parseNoteDoc(stored).blocks).toEqual([
      { id: "a", type: "h1", spans: [{ text: "Osmosis", marks: [] }], done: false },
      { id: "b", type: "p", spans: [{ text: "Water moves", marks: ["bold"] }], done: false },
    ]);
  });

  it("gives an empty page back rather than throwing, whatever is in the column", () => {
    for (const bad of [null, "", "not json", "[]", '{"blocks":"nope"}', '{"blocks":[]}', "7"]) {
      expect(parseNoteDoc(bad).blocks).toHaveLength(1);
      expect(noteIsEmpty(parseNoteDoc(bad))).toBe(true);
    }
  });

  it("turns a block type it cannot draw into an ordinary line", () => {
    // The renderer has a case per type. One it has never heard of would draw
    // nothing at all, and the words on that line would simply be gone.
    const parsed = parseNoteDoc(doc([{ id: "a", type: "script" as never, spans: [{ text: "hi", marks: [] }], done: false }]));
    expect(parsed.blocks[0].type).toBe("p");
    expect(parsed.blocks[0].spans).toEqual([{ text: "hi", marks: [] }]);
  });

  it("drops a mark it has no styling for, and keeps the words", () => {
    const parsed = parseNoteDoc(
      doc([{ id: "a", type: "p", spans: [{ text: "hi", marks: ["bold", "onclick" as never, "bold"] }], done: false }])
    );
    expect(parsed.blocks[0].spans).toEqual([{ text: "hi", marks: ["bold"] }]);
  });

  it("only lets a to-do be ticked", () => {
    const parsed = parseNoteDoc(
      doc([
        { id: "a", type: "p", spans: [{ text: "x", marks: [] }], done: true },
        { id: "b", type: "todo", spans: [{ text: "y", marks: [] }], done: true },
      ])
    );
    expect(parsed.blocks[0].done).toBe(false);
    expect(parsed.blocks[1].done).toBe(true);
  });

  it("gives two blocks that share an id different ones", () => {
    // React keys them by id: two the same and the browser reuses the wrong
    // element while typing, which looks like text jumping between lines.
    const parsed = parseNoteDoc(
      doc([
        { id: "same", type: "p", spans: [{ text: "one", marks: [] }], done: false },
        { id: "same", type: "p", spans: [{ text: "two", marks: [] }], done: false },
      ])
    );
    expect(parsed.blocks[0].id).not.toBe(parsed.blocks[1].id);
  });

  it("empties a divider, which has no text of its own", () => {
    const parsed = parseNoteDoc(doc([{ id: "a", type: "divider", spans: [{ text: "x", marks: [] }], done: false }]));
    expect(parsed.blocks[0].spans).toEqual([]);
  });

  it("caps one block rather than storing a page somebody pasted a book into", () => {
    const parsed = parseNoteDoc(
      doc([{ id: "a", type: "p", spans: [{ text: "x".repeat(MAX_BLOCK_CHARS + 500), marks: [] }], done: false }])
    );
    expect(parsed.blocks[0].spans[0].text).toHaveLength(MAX_BLOCK_CHARS);
  });

  it("survives a round trip through the database unchanged", () => {
    const original = parseNoteDoc(
      doc([
        { id: "a", type: "h2", spans: [{ text: "Key terms", marks: ["bold", "highlight"] }], done: false },
        { id: "b", type: "todo", spans: [{ text: "Learn them", marks: [] }], done: true },
      ])
    );
    expect(parseNoteDoc(serializeNoteDoc(original))).toEqual(original);
  });
});

describe("what the page is called and what it says", () => {
  it("reads the page out as plain text, markers and all", () => {
    const page = parseNoteDoc(
      doc([
        { id: "a", type: "h1", spans: [{ text: "Osmosis", marks: [] }], done: false },
        { id: "b", type: "bullet", spans: [{ text: "water", marks: [] }], done: false },
        { id: "c", type: "todo", spans: [{ text: "revise", marks: [] }], done: true },
        { id: "d", type: "divider", spans: [], done: false },
      ])
    );
    expect(noteText(page)).toBe("Osmosis\n• water\n[x] revise\n—");
  });

  it("previews the first line that has anything on it", () => {
    // Not the first block: a page that opens with a blank line would be
    // previewed as nothing, and every page would look the same in the list.
    const page = parseNoteDoc(
      doc([
        { id: "a", type: "p", spans: [], done: false },
        { id: "b", type: "p", spans: [{ text: "  Enzymes  ", marks: [] }], done: false },
      ])
    );
    expect(notePreview(page)).toBe("Enzymes");
  });

  it("cuts a long preview with an ellipsis", () => {
    const page = parseNoteDoc(doc([{ id: "a", type: "p", spans: [{ text: "x".repeat(200), marks: [] }], done: false }]));
    expect(notePreview(page, 20)).toBe(`${"x".repeat(20)}…`);
  });

  it("names a page after its first line when it was never given a name", () => {
    const page = parseNoteDoc(doc([{ id: "a", type: "h1", spans: [{ text: "Cell division", marks: [] }], done: false }]));
    expect(pageLabel(null, page)).toBe("Cell division");
    expect(pageLabel("  Mitosis  ", page)).toBe("Mitosis");
    expect(pageLabel(null, emptyNote())).toBe(UNTITLED_PAGE);
  });

  it("flattens whitespace in a typed name", () => {
    expect(cleanPageTitle("  Cell\n\n division ")).toBe("Cell division");
  });
});

/**
 * The handwriting.
 *
 * Stored as numbers and nothing else, which is what makes it safe to draw a
 * page somebody else's backup wrote: a stroke can only ever become a line.
 */
describe("reading stored handwriting", () => {
  const stroke = (over: Partial<Stroke> = {}): Stroke => ({
    tool: "pencil",
    color: PEN_COLORS[0],
    width: 2.5,
    points: [0, 0, 10, 10],
    ...over,
  });

  it("keeps a stroke that is what it should be", () => {
    expect(parseStrokes(JSON.stringify([stroke()]))).toEqual([stroke()]);
  });

  it("gives nothing back rather than throwing, whatever is in the column", () => {
    for (const bad of [null, "", "not json", '{"a":1}', "7"]) expect(parseStrokes(bad)).toEqual([]);
  });

  it("refuses a colour this app does not offer", () => {
    const parsed = parseStrokes(JSON.stringify([stroke({ color: "url(javascript:alert(1))" })]));
    expect(parsed[0].color).toBe(PEN_COLORS[0]);
  });

  it("throws away a whole stroke with a coordinate that is not a number", () => {
    // null is what Infinity and NaN both become through JSON, and either one
    // inside a polyline silently blanks the entire line.
    expect(parseStrokes(JSON.stringify([stroke({ points: [0, 0, null as never, 5] })]))).toEqual([]);
  });

  it("drops a dangling coordinate, which is half a point", () => {
    expect(parseStrokes(JSON.stringify([stroke({ points: [1, 2, 3] })]))[0].points).toEqual([1, 2]);
  });

  it("falls back to the pen's own width for a width that makes no sense", () => {
    expect(parseStrokes(JSON.stringify([stroke({ width: -5 })]))[0].width).toBe(2.5);
    expect(parseStrokes(JSON.stringify([stroke({ width: 10_000 })]))[0].width).toBe(40);
  });

  it("treats an unknown tool as a pencil", () => {
    expect(parseStrokes(JSON.stringify([stroke({ tool: "airbrush" as never })]))[0].tool).toBe("pencil");
  });

  it("survives a round trip unchanged", () => {
    const strokes = parseStrokes(JSON.stringify([stroke(), stroke({ tool: "marker", width: 14 })]));
    expect(parseStrokes(serializeStrokes(strokes))).toEqual(strokes);
  });

  it("writes the points out the way SVG wants them", () => {
    expect(pointsAttribute([1, 2, 3, 4])).toBe("1,2 3,4");
    expect(pointsAttribute([1, 2, 3])).toBe("1,2");
    expect(pointsAttribute([])).toBe("");
  });
});

describe("the eraser", () => {
  const line: Stroke = { tool: "pencil", color: PEN_COLORS[0], width: 2, points: [0, 0, 50, 0] };

  it("catches a stroke it is dragged over", () => {
    expect(strokeHit(line, 50, 0, ERASER_RADIUS)).toBe(true);
  });

  it("catches it in the middle, where there is no recorded point at all", () => {
    // One fast straight drag is two points a long way apart. Comparing the
    // eraser to the points rather than to the line between them let it pass
    // straight through the middle and take nothing off.
    expect(strokeHit(line, 25, 1, ERASER_RADIUS)).toBe(true);
  });

  it("does not catch a line it is level with but past the end of", () => {
    expect(strokeHit(line, 200, 0, ERASER_RADIUS)).toBe(false);
  });

  it("catches a single dot", () => {
    expect(strokeHit({ ...line, points: [10, 10] }, 11, 11, ERASER_RADIUS)).toBe(true);
  });

  it("leaves one it is nowhere near", () => {
    expect(strokeHit(line, 50, 400, ERASER_RADIUS)).toBe(false);
  });

  it("reaches further for a fatter stroke, which covers more of the page", () => {
    const fat: Stroke = { ...line, width: 30 };
    const justOutside = ERASER_RADIUS + line.width / 2 + 2;
    expect(strokeHit(line, 0, justOutside, ERASER_RADIUS)).toBe(false);
    expect(strokeHit(fat, 0, justOutside, ERASER_RADIUS)).toBe(true);
  });
});
