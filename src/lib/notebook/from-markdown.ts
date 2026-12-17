import { blockId, MAX_BLOCKS, type Block, type Mark, type NoteDoc, type Span } from "./note-doc";

/**
 * Markdown the AI wrote, turned into notebook blocks.
 *
 * The reader that goes through a document writes its notes in markdown,
 * because that is what a model writes well. The notebook does not store
 * markup — it stores typed blocks, on purpose, so nothing written into a page
 * can ever be parsed as a tag. This is the join between the two, and it is a
 * conversion rather than a parse: every line becomes exactly one block, the
 * handful of markers a model actually uses are recognised, and anything else
 * stays as the characters it is.
 *
 * Deliberately small. A full markdown parser here would be a second renderer
 * to keep honest, and the notes it is fed are headings, bullets and sentences.
 * What it does not recognise, it does not mangle: `<b>hello</b>` comes out as
 * the text `<b>hello</b>` in a paragraph, never as a bold run and never as a
 * tag.
 */

/** `**bold**` and `*italic*`, which is all a model reaches for in notes. */
function spansOf(line: string): Span[] {
  const spans: Span[] = [];
  const pattern = /\*\*([^*]+)\*\*|(?<!\*)\*([^*]+)\*(?!\*)|__([^_]+)__|(?<!_)_([^_]+)_(?!_)/g;
  let at = 0;

  const push = (text: string, marks: Mark[]) => {
    if (!text) return;
    const last = spans[spans.length - 1];
    // Two runs with the same formatting are one run, so a line does not come
    // back out of the database in more pieces than it went in.
    if (last && last.marks.length === marks.length && last.marks.every((m, i) => m === marks[i])) {
      last.text += text;
      return;
    }
    spans.push({ text, marks });
  };

  for (let match = pattern.exec(line); match; match = pattern.exec(line)) {
    push(line.slice(at, match.index), []);
    const bold = match[1] ?? match[3];
    const italic = match[2] ?? match[4];
    if (bold !== undefined) push(bold, ["bold"]);
    else if (italic !== undefined) push(italic, ["italic"]);
    at = match.index + match[0].length;
  }
  push(line.slice(at), []);

  return spans;
}

function block(type: Block["type"], line: string): Block {
  return { id: blockId(), type, spans: type === "divider" ? [] : spansOf(line), done: false };
}

/**
 * One line of markdown as one block.
 *
 * `###` and below become subheadings rather than nothing: the notebook has
 * two heading levels and a third level of heading is still a heading.
 */
function lineToBlock(raw: string): Block | null {
  const line = raw.replace(/\s+$/, "");
  const trimmed = line.trim();
  if (trimmed === "") return null;

  if (/^(-{3,}|_{3,}|\*{3,})$/.test(trimmed)) return block("divider", "");

  const heading = trimmed.match(/^(#{1,6})\s+(.*)$/);
  if (heading) return block(heading[1].length === 1 ? "h1" : "h2", heading[2]);

  const todo = trimmed.match(/^[-*+]\s+\[([ xX])\]\s+(.*)$/);
  if (todo) {
    const made = block("todo", todo[2]);
    made.done = todo[1].toLowerCase() === "x";
    return made;
  }

  const bullet = trimmed.match(/^[-*+]\s+(.*)$/);
  if (bullet) return block("bullet", bullet[1]);

  const numbered = trimmed.match(/^\d+[.)]\s+(.*)$/);
  if (numbered) return block("numbered", numbered[1]);

  // A quote keeps its text and loses the marker: there is no quote block, and
  // a line starting with "> " on screen would read as a typo.
  const quote = trimmed.match(/^>\s*(.*)$/);
  if (quote) return block("p", quote[1]);

  return block("p", trimmed);
}

/**
 * A page built from markdown, with a heading above each piece.
 *
 * Takes the sections in the order they were read, so the page runs in the
 * order of the document it came from. Blank lines are dropped rather than
 * kept as empty paragraphs — a page of notes with a gap every other line is
 * harder to revise from, and the spacing is the renderer's job.
 */
export function noteFromSections(sections: { heading: string; notes: string }[]): NoteDoc {
  const blocks: Block[] = [];

  for (const section of sections) {
    if (blocks.length > 0) blocks.push(block("divider", ""));
    const heading = section.heading.trim();
    if (heading) blocks.push(block("h1", heading));
    for (const line of section.notes.split("\n")) {
      const made = lineToBlock(line);
      if (made) blocks.push(made);
      if (blocks.length >= MAX_BLOCKS) return { blocks };
    }
  }

  if (blocks.length === 0) blocks.push(block("p", ""));
  return { blocks: blocks.slice(0, MAX_BLOCKS) };
}
