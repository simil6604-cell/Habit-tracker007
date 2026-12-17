import type { Mark, Span } from "./note-doc";

/**
 * Putting a stored block back into the editable surface.
 *
 * Built out of real nodes rather than a string of HTML. There is no escaping
 * to get wrong this way: a span's text becomes a text node, which the
 * browser never parses as markup, and the only elements that can appear are
 * the five below.
 */
const MARK_TAGS: Record<Mark, string> = {
  bold: "strong",
  italic: "em",
  underline: "u",
  strike: "s",
  highlight: "mark",
};

/** The order marks nest in, so the same formatting always produces the same tree. */
const NESTING: Mark[] = ["highlight", "bold", "italic", "underline", "strike"];

function nodeFor(span: Span, doc: Document): Node {
  let node: Node = doc.createTextNode(span.text);
  for (const mark of NESTING) {
    if (!span.marks.includes(mark)) continue;
    const wrapper = doc.createElement(MARK_TAGS[mark]);
    wrapper.appendChild(node);
    node = wrapper;
  }
  return node;
}

/** Replaces everything in the element with these spans. */
export function writeSpans(el: HTMLElement, spans: Span[]): void {
  const doc = el.ownerDocument;
  el.replaceChildren(...spans.filter((span) => span.text !== "").map((span) => nodeFor(span, doc)));
}
