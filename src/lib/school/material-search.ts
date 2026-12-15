/**
 * Finding the student's own material by what it is about.
 *
 * Everything imported, written or marked as confusing ends up as text in this
 * app: the notes a document was read into, the pages of the notebook, the
 * cards in the deck, the things they said they did not understand. What was
 * missing is the tutor being able to reach any of it — asked "explain
 * opportunity cost" it explained opportunity cost in general, from training,
 * rather than from the slides their teacher handed out, with their examples
 * and their wording.
 *
 * The search is a ranking rather than a database query on purpose. SQLite
 * through Prisma has no case-insensitive `contains`, and a personal app's
 * whole library is a few hundred rows — so the rows are read and scored here,
 * where the scoring is a pure function with tests rather than a LIKE clause
 * nobody can check.
 */

export type MaterialKind = "notes" | "page" | "card" | "confusion";

export type MaterialItem = {
  kind: MaterialKind;
  /** What it is called, which is also the strongest thing to match on. */
  title: string;
  /** The words themselves. */
  body: string;
  /** Where to send them to see the whole thing. */
  href?: string;
  subject?: string | null;
};

/** Words too short or too common to tell two pieces of material apart. */
const STOP_WORDS = new Set([
  "the", "and", "for", "with", "what", "whats", "that", "this", "from", "about", "into", "your", "you",
  "can", "could", "would", "please", "explain", "tell", "give", "show", "help", "understand", "mean",
  "means", "meaning", "why", "how", "does", "did", "was", "were", "are", "but", "not", "all", "any",
  "some", "more", "most", "when", "where", "which", "who", "whom", "them", "they", "their", "there",
  "has", "have", "had", "been", "being", "its", "it", "one", "two", "out", "off", "over", "under",
]);

/**
 * The words worth matching on, from something a person typed.
 *
 * Lowercased, stripped of punctuation, and with the asking words removed —
 * "can you explain opportunity cost to me" has to find the same thing as
 * "opportunity cost", or the tutor reaches their notes only when they phrase
 * the question like a search box.
 */
export function searchTerms(query: string): string[] {
  const terms: string[] = [];
  for (const word of query.toLowerCase().split(/[^a-z0-9äöüß]+/)) {
    if (word.length < 3) continue;
    if (STOP_WORDS.has(word)) continue;
    if (terms.includes(word)) continue;
    terms.push(word);
  }
  return terms;
}

/** A title match is worth three body matches: it is what the thing is called. */
const TITLE_WEIGHT = 3;
/** And the whole phrase appearing is worth more than its words appearing apart. */
const PHRASE_BONUS = 6;

/**
 * How well one piece of material answers a question, as a number.
 *
 * Zero means "not about this", and the caller drops it: half a page about
 * something else is worse than nothing in front of a tutor, because it will
 * dutifully explain whatever it was handed.
 */
export function scoreMaterial(item: MaterialItem, terms: string[], phrase: string): number {
  if (terms.length === 0) return 0;
  const title = item.title.toLowerCase();
  const body = item.body.toLowerCase();

  let score = 0;
  for (const term of terms) {
    if (title.includes(term)) score += TITLE_WEIGHT;
    if (body.includes(term)) score += 1;
  }
  if (phrase.length >= 4 && (title.includes(phrase) || body.includes(phrase))) score += PHRASE_BONUS;
  return score;
}

/**
 * The best few pieces of material for a question, best first.
 *
 * Ties are broken by kind rather than left to the order rows came back in:
 * notes read out of a document and pages of the notebook are what someone
 * revises from, a card is one fact, and a recorded confusion is a note to
 * self. Handed three equally-scoring things, the tutor should get the one
 * with the most in it.
 */
const KIND_ORDER: Record<MaterialKind, number> = { notes: 0, page: 1, card: 2, confusion: 3 };

export function rankMaterial(items: MaterialItem[], query: string, limit: number): MaterialItem[] {
  const terms = searchTerms(query);
  const phrase = query.trim().toLowerCase();
  const scored: { item: MaterialItem; score: number; at: number }[] = [];

  items.forEach((item, at) => {
    const score = scoreMaterial(item, terms, phrase);
    if (score > 0) scored.push({ item, score, at });
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const kind = KIND_ORDER[a.item.kind] - KIND_ORDER[b.item.kind];
    if (kind !== 0) return kind;
    return a.at - b.at;
  });

  return scored.slice(0, Math.max(0, limit)).map((entry) => entry.item);
}

/** How much of one piece of material is worth putting in front of the tutor. */
export const MAX_MATERIAL_CHARS = 2_000;
/** And how much of all of them together. */
export const MAX_MATERIAL_TOTAL = 12_000;

const KIND_LABEL: Record<MaterialKind, string> = {
  notes: "Notes from a document they imported",
  page: "A page of their notebook",
  card: "A card in their deck",
  confusion: "Something they marked as not understood",
};

/**
 * The material as text for the prompt.
 *
 * Labelled by where each piece came from, because that changes what the tutor
 * should do with it: notes from their teacher's slides are the authority on
 * what they are expected to know, and a line they wrote themselves at eleven
 * at night is not.
 */
export function materialBlock(items: MaterialItem[]): string {
  if (items.length === 0) return "";
  const parts: string[] = [];
  let total = 0;

  for (const item of items) {
    const body = item.body.length > MAX_MATERIAL_CHARS ? `${item.body.slice(0, MAX_MATERIAL_CHARS)}…` : item.body;
    const where = item.subject ? ` · ${item.subject}` : "";
    const piece = `--- ${KIND_LABEL[item.kind]}: "${item.title}"${where} ---\n${body}`;
    if (total + piece.length > MAX_MATERIAL_TOTAL) break;
    total += piece.length;
    parts.push(piece);
  }

  return parts.join("\n\n");
}
