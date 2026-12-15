// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { readSpans } from "@/lib/notebook/read-block";
import { writeSpans } from "@/lib/notebook/write-block";
import type { Span } from "@/lib/notebook/note-doc";

/**
 * The two ends of the editable surface.
 *
 * A contentEditable element is the only practical way to get a real caret, a
 * real selection and a phone keyboard, and what it hands back is markup the
 * browser chose — including whatever arrived with a paste from a website.
 * `readSpans` is the door: it keeps text and five marks and discards
 * everything else, so there is no path from what the browser produced to
 * what is written down except through it. `writeSpans` is the way back, and
 * it builds nodes rather than markup, so there is no escaping to get wrong.
 */

function editable(html: string): HTMLElement {
  const el = document.createElement("div");
  el.innerHTML = html;
  return el;
}

describe("reading what was typed", () => {
  it("keeps plain text as it is", () => {
    expect(readSpans(editable("Osmosis is passive"))).toEqual([{ text: "Osmosis is passive", marks: [] }]);
  });

  it("reads each of the five marks, whichever tag the browser used for it", () => {
    const cases: [string, string][] = [
      ["<b>x</b>", "bold"],
      ["<strong>x</strong>", "bold"],
      ["<i>x</i>", "italic"],
      ["<em>x</em>", "italic"],
      ["<u>x</u>", "underline"],
      ["<s>x</s>", "strike"],
      ["<strike>x</strike>", "strike"],
      ["<del>x</del>", "strike"],
      ["<mark>x</mark>", "highlight"],
    ];
    for (const [html, mark] of cases) {
      expect(readSpans(editable(html))).toEqual([{ text: "x", marks: [mark] }]);
    }
  });

  it("reads a highlight written as a background colour, which is what execCommand produces", () => {
    expect(readSpans(editable('<span style="background-color: rgb(253, 230, 138)">x</span>'))).toEqual([
      { text: "x", marks: ["highlight"] },
    ]);
  });

  it("does not call a fully transparent background a highlight", () => {
    expect(readSpans(editable('<span style="background-color: rgba(0, 0, 0, 0)">x</span>'))).toEqual([
      { text: "x", marks: [] },
    ]);
  });

  it("carries marks down through nesting", () => {
    expect(readSpans(editable("<b>bold <i>and italic</i></b>"))).toEqual([
      { text: "bold ", marks: ["bold"] },
      { text: "and italic", marks: ["bold", "italic"] },
    ]);
  });

  it("joins runs that are formatted the same way", () => {
    // Otherwise typing in the middle of a word splits a span per keystroke
    // and the stored page grows a span per character.
    expect(readSpans(editable("<b>one</b><b>two</b>"))).toEqual([{ text: "onetwo", marks: ["bold"] }]);
  });

  /*
   * The ones that matter. Everything below is a thing a paste can bring in,
   * and none of it may survive as anything but the words inside it.
   */
  it("keeps the words out of a tag it does not know, and nothing else", () => {
    expect(readSpans(editable('<a href="javascript:alert(1)" onclick="alert(1)">a link</a>'))).toEqual([
      { text: "a link", marks: [] },
    ]);
  });

  it("stores nothing at all from a script, a style or an image", () => {
    const pasted = editable('<script>alert(1)</script><style>body{}</style><img src=x onerror=alert(1)>after');
    expect(readSpans(pasted).map((span) => span.text).join("")).not.toContain("alert");
    expect(readSpans(pasted).map((span) => span.text).join("")).toContain("after");
  });

  it("keeps no attribute of any kind", () => {
    const spans = readSpans(editable('<b class="x" style="position:fixed" data-evil="1">x</b>'));
    expect(spans).toEqual([{ text: "x", marks: ["bold"] }]);
    expect(JSON.stringify(spans)).not.toContain("fixed");
  });

  it("turns a pasted line break into a space rather than a line", () => {
    expect(readSpans(editable("one<br>two"))).toEqual([{ text: "one two", marks: [] }]);
  });

  it("reads an empty element as nothing", () => {
    expect(readSpans(editable(""))).toEqual([]);
    expect(readSpans(editable("<b></b>"))).toEqual([]);
    expect(readSpans(null)).toEqual([]);
  });
});

describe("putting a stored page back", () => {
  const spans: Span[] = [
    { text: "Water ", marks: [] },
    { text: "moves", marks: ["bold", "highlight"] },
  ];

  it("comes back out exactly as it went in", () => {
    const el = document.createElement("div");
    writeSpans(el, spans);
    expect(readSpans(el)).toEqual(spans);
  });

  it("writes text as text, so a stored page can never become markup", () => {
    const el = document.createElement("div");
    writeSpans(el, [{ text: "<img src=x onerror=alert(1)>", marks: [] }]);
    expect(el.querySelector("img")).toBeNull();
    expect(el.textContent).toBe("<img src=x onerror=alert(1)>");
    // And it reads straight back as the same text, not as a tag.
    expect(readSpans(el)).toEqual([{ text: "<img src=x onerror=alert(1)>", marks: [] }]);
  });

  it("replaces whatever was there before", () => {
    const el = editable("old words");
    writeSpans(el, [{ text: "new", marks: [] }]);
    expect(el.textContent).toBe("new");
  });

  it("nests the same formatting the same way every time", () => {
    const first = document.createElement("div");
    const second = document.createElement("div");
    writeSpans(first, [{ text: "x", marks: ["italic", "bold"] }]);
    writeSpans(second, [{ text: "x", marks: ["bold", "italic"] }]);
    expect(first.innerHTML).toBe(second.innerHTML);
  });
});
