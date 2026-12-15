import { MARKS, type Mark, type Span } from "./note-doc";

/**
 * Reading what was typed out of the browser's own editing surface.
 *
 * A contentEditable element is the only practical way to get real
 * rich-text editing — selection, the caret, the phone keyboard, dictation —
 * and what it produces is markup the browser chose, including whatever came
 * in with a paste from a website. None of that is stored. This walks the
 * element and keeps two things only: the text, and which of five marks each
 * run of it carries. A tag with no mark contributes its text and nothing
 * else; an attribute contributes nothing at all.
 *
 * So the dangerous direction is closed at the door rather than at the
 * renderer: there is no path from what the browser produced to what is
 * written down except through this function's closed set.
 */

const TAG_MARKS: Record<string, Mark> = {
  B: "bold",
  STRONG: "bold",
  I: "italic",
  EM: "italic",
  U: "underline",
  INS: "underline",
  S: "strike",
  STRIKE: "strike",
  DEL: "strike",
  MARK: "highlight",
};

/**
 * Tags whose contents are not words.
 *
 * Found by a test that pasted `<script>alert(1)</script>` in. Nothing
 * dangerous came of it — it was stored as text and written back as a text
 * node — but the note then had "alert(1)" typed into it, and a paste from a
 * real web page would bring a stylesheet's worth of braces with it. The
 * element is skipped whole rather than walked.
 */
const NOT_WORDS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "IFRAME", "OBJECT", "HEAD", "TITLE"]);

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;

/**
 * Highlighting, as the browser writes it.
 *
 * `execCommand("hiliteColor")` is the only command that produces a
 * highlight, and what it leaves behind is a span with a background colour
 * rather than a tag of its own. The colour itself is thrown away — the app
 * has one highlight and the stored mark says "highlight", not "#fef08a", so
 * no colour out of a pasted page can reach a style attribute later.
 */
function hasHighlight(el: Element): boolean {
  const style = (el as HTMLElement).style;
  const background = style?.backgroundColor?.trim();
  if (!background) return false;
  return background !== "transparent" && !/^rgba\([^)]*,\s*0\s*\)$/.test(background);
}

function withMark(marks: Mark[], mark: Mark): Mark[] {
  return marks.includes(mark) ? marks : [...marks, mark];
}

function sameMarks(a: Mark[], b: Mark[]): boolean {
  return a.length === b.length && a.every((mark) => b.includes(mark));
}

function walk(node: Node, marks: Mark[], out: Span[]): void {
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === TEXT_NODE) {
      const text = child.textContent ?? "";
      if (text) push(out, text, marks);
      continue;
    }
    if (child.nodeType !== ELEMENT_NODE) continue;

    const el = child as Element;
    const tag = el.tagName.toUpperCase();
    if (NOT_WORDS.has(tag)) continue;
    // A line break inside a block: Enter makes a new block, so this is only
    // ever a paste. One space keeps the words apart without inventing a line.
    if (tag === "BR") {
      push(out, " ", marks);
      continue;
    }
    let inherited = marks;
    const tagMark = TAG_MARKS[tag];
    if (tagMark) inherited = withMark(inherited, tagMark);
    if (hasHighlight(el)) inherited = withMark(inherited, "highlight");
    walk(el, inherited, out);
  }
}

function push(out: Span[], text: string, marks: Mark[]): void {
  const last = out[out.length - 1];
  // Runs that are formatted the same way are one run: otherwise every
  // keystroke in the middle of a word could split a span in two, and the
  // page would grow a span per character.
  if (last && sameMarks(last.marks, marks)) {
    last.text += text;
    return;
  }
  out.push({ text, marks: marks.filter((mark) => (MARKS as readonly string[]).includes(mark)) });
}

/** The spans inside one editable block, in order. */
export function readSpans(root: Node | null | undefined): Span[] {
  if (!root) return [];
  const out: Span[] = [];
  walk(root, [], out);
  return out.filter((span) => span.text !== "");
}
