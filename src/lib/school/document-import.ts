/**
 * Turning a document a student already has into notes and cards.
 *
 * The thing that shapes all of this is that a set of lesson slides is not a
 * question — it is 132 pages of them. The API takes at most 100 pages in one
 * request, each page costs both its text and an image of itself, and a
 * document sent into a tool loop is re-sent in full on every round. One pass
 * over a whole deck is therefore refused, or billed several times over.
 *
 * So it is read in batches, each one sent once, and each one answering with
 * its own notes and its own cards. The batch size is a balance: too small and
 * the instructions are re-sent more often than the pages they are about; too
 * big and one failure costs a lot of reading. Twenty pages of slides is a few
 * minutes of revision and about 35,000 tokens.
 *
 * Everything here is pure, so each rule is a test rather than an import that
 * costs money to run.
 */

/** How many pages go into one request. */
export const PAGES_PER_BATCH = 20;

/** The API's own ceiling, which no batch size may cross. */
export const MAX_PAGES_PER_REQUEST = 100;

/** Beyond this a single import is more than anyone revises from. */
export const MAX_DOCUMENT_PAGES = 400;

export type PageRange = { from: number; to: number };

/**
 * A heading a person would write, out of a filename a computer wrote.
 *
 * Seen on the first real import: "7d1c4162-Year_12_Key_Definitions.pdf" as
 * the title of the card. The underscores are what a download does to spaces
 * and the extension is noise, so both go; whatever is left is theirs and is
 * not second-guessed.
 */
export function documentTitle(filename: string): string {
  const cleaned = filename
    .replace(/\.pdf$/i, "")
    .replace(/_+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 150)
    .trim();
  return cleaned || "Document";
}

/**
 * The batches a document of this many pages is read in, 1-based and
 * inclusive — the numbers a person sees in a PDF reader, so the notes can say
 * "pages 21–40" and mean it.
 */
export function batchRanges(pageCount: number, size = PAGES_PER_BATCH): PageRange[] {
  const step = Math.max(1, Math.min(Math.floor(size) || 1, MAX_PAGES_PER_REQUEST));
  const total = Math.max(0, Math.floor(pageCount));
  const ranges: PageRange[] = [];
  for (let from = 1; from <= total; from += step) {
    ranges.push({ from, to: Math.min(from + step - 1, total) });
  }
  return ranges;
}

/** The batch that starts at this cursor, or null when the reading is done. */
export function nextBatch(nextPage: number, pageCount: number, size = PAGES_PER_BATCH): PageRange | null {
  const step = Math.max(1, Math.min(Math.floor(size) || 1, MAX_PAGES_PER_REQUEST));
  const from = Math.max(0, Math.floor(nextPage)) + 1;
  if (from > pageCount) return null;
  return { from, to: Math.min(from + step - 1, pageCount) };
}

/** How far along it is, for a bar that must never read 103%. */
export function importProgress(nextPage: number, pageCount: number): number {
  if (pageCount <= 0) return 100;
  const done = Math.min(Math.max(nextPage, 0), pageCount);
  return Math.round((done / pageCount) * 100);
}

export type ImportedCard = { front: string; back: string };
export type ImportedBatch = { heading: string; notes: string; cards: ImportedCard[] };

/** No card is worth keeping without both sides, and neither side is a paragraph. */
const MAX_FRONT = 600;
const MAX_BACK = 2_000;
const MAX_HEADING = 120;
const MAX_NOTES = 8_000;
/** More than this from twenty pages means it has started inventing them. */
export const MAX_CARDS_PER_BATCH = 60;

function text(value: unknown, limit: number): string {
  return typeof value === "string" ? value.trim().slice(0, limit) : "";
}

/**
 * The JSON object in a reply, even when the reply is not only JSON.
 *
 * Asked for JSON the model usually sends JSON, and sometimes sends it inside
 * a ```json fence or after a line of introduction. A batch of twenty pages is
 * paid for before this function sees it, so throwing it away over a fence
 * would be the expensive kind of strict.
 */
function jsonObject(reply: string): unknown {
  const fenced = reply.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidates = [fenced?.[1], reply];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start === -1 || end <= start) continue;
    try {
      return JSON.parse(candidate.slice(start, end + 1));
    } catch {
      // try the next shape
    }
  }
  return null;
}

/**
 * What one batch came back with, or null if there is nothing usable in it.
 *
 * Null rather than a throw: a batch that produced nothing readable should
 * leave the import standing and say which pages to look at, not undo the
 * batches that worked.
 */
export function parseImportedBatch(reply: string): ImportedBatch | null {
  const parsed = jsonObject(reply);
  if (!parsed || typeof parsed !== "object") return null;
  const row = parsed as Record<string, unknown>;

  const heading = text(row.heading, MAX_HEADING);
  const notes = text(row.notes, MAX_NOTES);
  const rawCards = Array.isArray(row.cards) ? row.cards : [];

  const cards: ImportedCard[] = [];
  for (const entry of rawCards.slice(0, MAX_CARDS_PER_BATCH)) {
    if (!entry || typeof entry !== "object") continue;
    const card = entry as Record<string, unknown>;
    const front = text(card.front, MAX_FRONT);
    const back = text(card.back, MAX_BACK);
    if (!front || !back) continue;
    cards.push({ front, back });
  }

  if (!notes && cards.length === 0) return null;
  return { heading, notes, cards };
}

/** Two fronts are the same question if they differ only in case, spacing or punctuation. */
export function cardKey(front: string): string {
  return front
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * The cards worth writing: the ones this deck does not already hold.
 *
 * A student who imports the same slides twice, or whose deck already has the
 * definitions from a lesson, should end up with one card each, not two. The
 * check is on the question, because that is what a review shows them.
 */
export function newCards(cards: ImportedCard[], existingFronts: string[]): ImportedCard[] {
  const seen = new Set(existingFronts.map(cardKey));
  const kept: ImportedCard[] = [];
  for (const card of cards) {
    const key = cardKey(card.front);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    kept.push(card);
  }
  return kept;
}

/**
 * What to ask of one batch.
 *
 * Written as an instruction about these pages rather than about documents in
 * general: the model is looking at twenty pages and has to be told that the
 * rest exist, or it writes an introduction and a conclusion for every batch.
 */
export function batchPrompt(range: PageRange, pageCount: number, title: string): string {
  return [
    `This is pages ${range.from}–${range.to} of "${title}", a ${pageCount}-page document the student is revising from.`,
    "",
    "Read these pages and answer with one JSON object, and nothing else:",
    "",
    "{",
    '  "heading": "what this run of pages is about, a few words",',
    '  "notes": "the notes, in markdown",',
    '  "cards": [{ "front": "question", "back": "answer" }]',
    "}",
    "",
    "The notes are for revising from later, so they carry the content, not a description of it:",
    "the definitions, the conditions, the formulas, the worked distinctions — in the document's own",
    "terms, under short headings. Do not write that the pages 'cover' or 'introduce' something; write",
    "the thing itself. Leave out title pages, contents and instructions on how to use the document.",
    "",
    "The cards are revised from for real, so each front is a question the student could be asked and",
    "each back is a complete answer they can mark themselves against. Where a page already is a card —",
    "a term with its definition — carry it across exactly rather than rewording it. Make one card per",
    "idea on these pages and no cards for ideas that are not on them.",
    "",
    `This is one batch of several. Do not introduce or summarise the document as a whole; these pages only.`,
    "If these pages carry nothing worth revising, answer with empty notes and an empty card list.",
  ].join("\n");
}
