/**
 * What a page of the notebook is made of.
 *
 * Deliberately not HTML. A rich-text editor is the obvious place to store
 * markup and hand it back to the browser, and it is also the shortest route
 * to writing someone's own notes into the page as live markup — the thing
 * this app's SVG sanitizer exists to prevent, one layer further in. So a
 * page is typed data: a list of blocks, each a run of text with marks from a
 * closed set. Nothing stored here can become a tag, because nothing stored
 * here is ever parsed as one — the renderer builds React elements from the
 * marks, and an unknown mark is simply not drawn.
 *
 * It is also the shape worth having for its own sake: the tutor can be
 * handed these notes as text without a parser, and a backup restores them
 * without trusting what was in the file.
 */

/** The formatting a run of text may carry. Anything else is dropped on the way in. */
export const MARKS = ["bold", "italic", "underline", "strike", "highlight"] as const;
export type Mark = (typeof MARKS)[number];

/** The kinds of line a page can hold. */
export const BLOCK_TYPES = ["h1", "h2", "p", "bullet", "numbered", "todo", "divider"] as const;
export type BlockType = (typeof BLOCK_TYPES)[number];

/** A run of text that is all formatted the same way. */
export type Span = { text: string; marks: Mark[] };

export type Block = {
  id: string;
  type: BlockType;
  spans: Span[];
  /** Ticked, for a to-do line. Meaningless on every other type. */
  done: boolean;
};

export type NoteDoc = { blocks: Block[] };

/**
 * Limits, so one page cannot become the whole database.
 *
 * Generous on purpose — a full lesson's notes is a lot of lines — but not
 * unbounded: this is stored in one column and read back on every keystroke's
 * worth of autosave.
 */
export const MAX_BLOCKS = 2_000;
export const MAX_BLOCK_CHARS = 20_000;
export const MAX_TITLE_CHARS = 200;

/** What an empty page is, so "new page" and "unreadable page" agree. */
export function emptyNote(): NoteDoc {
  return { blocks: [{ id: blockId(), type: "p", spans: [], done: false }] };
}

/**
 * An id for a new block.
 *
 * Only ever used to keep React's list stable while a page is being edited —
 * nothing is ever looked up by it, so it needs to be unique within a page
 * and nothing more.
 */
export function blockId(): string {
  return `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function cleanMarks(value: unknown): Mark[] {
  if (!Array.isArray(value)) return [];
  const kept: Mark[] = [];
  for (const mark of value) {
    if (typeof mark !== "string") continue;
    if (!(MARKS as readonly string[]).includes(mark)) continue;
    if (kept.includes(mark as Mark)) continue;
    kept.push(mark as Mark);
  }
  return kept;
}

function cleanSpans(value: unknown): Span[] {
  if (!Array.isArray(value)) return [];
  const spans: Span[] = [];
  let chars = 0;
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const { text, marks } = entry as { text?: unknown; marks?: unknown };
    if (typeof text !== "string" || text === "") continue;
    if (chars >= MAX_BLOCK_CHARS) break;
    const trimmed = text.slice(0, MAX_BLOCK_CHARS - chars);
    chars += trimmed.length;
    spans.push({ text: trimmed, marks: cleanMarks(marks) });
  }
  return spans;
}

function cleanBlock(value: unknown, index: number): Block | null {
  if (!value || typeof value !== "object") return null;
  const { id, type, spans, done } = value as Record<string, unknown>;
  const kind = (BLOCK_TYPES as readonly string[]).includes(type as string) ? (type as BlockType) : "p";
  return {
    // A missing or repeated id is replaced rather than refused: an id here is
    // a React key, and a page is not worth losing over one.
    id: typeof id === "string" && id ? id : `b${index}-${blockId()}`,
    type: kind,
    spans: kind === "divider" ? [] : cleanSpans(spans),
    done: done === true && kind === "todo",
  };
}

/**
 * Reads a stored page back, keeping whatever of it makes sense.
 *
 * Never throws and never returns null: a page that cannot be read is an
 * empty page, which the student can see and type into, rather than a screen
 * that says something went wrong with notes they can no longer reach.
 */
export function parseNoteDoc(stored: string | null | undefined): NoteDoc {
  if (!stored) return emptyNote();
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return emptyNote();
  }
  const raw = (parsed as { blocks?: unknown })?.blocks;
  if (!Array.isArray(raw)) return emptyNote();

  const seen = new Set<string>();
  const blocks: Block[] = [];
  for (const [index, entry] of raw.entries()) {
    if (blocks.length >= MAX_BLOCKS) break;
    const block = cleanBlock(entry, index);
    if (!block) continue;
    // Two blocks with one id would have React reuse the wrong element while
    // typing, which looks like text jumping between lines.
    if (seen.has(block.id)) block.id = `${block.id}-${index}`;
    seen.add(block.id);
    blocks.push(block);
  }

  return blocks.length > 0 ? { blocks } : emptyNote();
}

/** The page as it goes into the database — cleaned on the way out too. */
export function serializeNoteDoc(doc: NoteDoc): string {
  return JSON.stringify(parseNoteDoc(JSON.stringify(doc)));
}

/** Everything written on the page, as plain text. One line per block. */
export function noteText(doc: NoteDoc): string {
  return doc.blocks
    .map((block) => {
      if (block.type === "divider") return "—";
      const text = block.spans.map((span) => span.text).join("");
      if (block.type === "bullet") return `• ${text}`;
      if (block.type === "todo") return `${block.done ? "[x]" : "[ ]"} ${text}`;
      return text;
    })
    .join("\n")
    .trim();
}

/**
 * The line of the page shown under its name in the list.
 *
 * The first thing actually written, not the first block: a page that opens
 * with a blank line or a divider would otherwise be previewed as nothing at
 * all, and every page would look identical in the list.
 */
export function notePreview(doc: NoteDoc, limit = 90): string {
  for (const block of doc.blocks) {
    const text = block.spans.map((span) => span.text).join("").trim();
    if (text) return text.length > limit ? `${text.slice(0, limit).trimEnd()}…` : text;
  }
  return "";
}

/** Whether there is anything on the page at all. */
export function noteIsEmpty(doc: NoteDoc): boolean {
  return doc.blocks.every((block) => block.type !== "divider" && noteBlockText(block) === "");
}

export function noteBlockText(block: Block): string {
  return block.spans.map((span) => span.text).join("").trim();
}

/** What an untitled page is called, in one place so the list and the page agree. */
export const UNTITLED_PAGE = "Untitled";

export function cleanPageTitle(raw: string): string {
  return raw.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_CHARS);
}

/**
 * A name for a page that was never given one.
 *
 * Taken from its first line, the way every notes app does it: a page called
 * "Untitled" is findable only by the date beside it, and three of them are
 * findable not at all.
 */
export function pageLabel(title: string | null, doc: NoteDoc): string {
  const named = cleanPageTitle(title ?? "");
  if (named) return named;
  const first = notePreview(doc, 40);
  return first || UNTITLED_PAGE;
}
