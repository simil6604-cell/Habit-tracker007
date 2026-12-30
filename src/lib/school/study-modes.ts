/**
 * Three ways of being tested on the same card.
 *
 * A deck of cards tests recall, and nothing else. Asked for: cards, then
 * multiple choice on its own, then writing the answer out and being told
 * where the gaps are. They are not decorations on one another — Biology
 * Paper 1 is thirty per cent of the grade and is entirely multiple choice,
 * and Paper 3 is entirely written. Practising only the middle of those is
 * practising for neither.
 *
 * Everything here is pure: cards in, questions out, no clock and no
 * database. The wrong answers in a multiple choice come from the student's
 * own other cards, so the mode needs no AI and keeps working when the key
 * runs out — and the distractors are real statements about the same topic
 * rather than invented nonsense, which is what makes the question hard.
 */

export type StudyCard = {
  id: string;
  front: string;
  back: string;
  topic: string | null;
  subjectId: string | null;
};

export type ChoiceQuestion = {
  cardId: string;
  question: string;
  topic: string | null;
  options: string[];
  correctIndex: number;
};

/** Four options where the deck allows, never fewer than three. */
export const MAX_OPTIONS = 4;
const MIN_OPTIONS = 3;

/** Same answer written twice is not a distractor; it is a trick with no right answer. */
export function sameAnswer(a: string, b: string): boolean {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ").replace(/[.;:!?]+$/, "");
  return norm(a) === norm(b);
}

/** Fisher-Yates, with the randomness passed in so a test can pin the order. */
export function shuffle<T>(items: T[], rand: () => number = Math.random): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * One multiple-choice question from one card.
 *
 * Wrong answers are drawn from the nearest cards first — same topic, then
 * same subject, then anything — because a question whose three wrong
 * answers are obviously from another subject answers itself.
 *
 * Returns null when the deck cannot furnish two distinct wrong answers: a
 * question with one of each is a coin toss and teaches nothing.
 */
export function buildChoiceQuestion(
  card: StudyCard,
  pool: StudyCard[],
  rand: () => number = Math.random
): ChoiceQuestion | null {
  const usable = pool.filter(
    (other) => other.id !== card.id && other.back.trim() !== "" && !sameAnswer(other.back, card.back)
  );

  const tiers = [
    usable.filter((o) => card.topic !== null && o.topic === card.topic),
    usable.filter((o) => card.subjectId !== null && o.subjectId === card.subjectId),
    usable,
  ];

  const wrong: string[] = [];
  for (const tier of tiers) {
    for (const other of shuffle(tier, rand)) {
      if (wrong.length >= MAX_OPTIONS - 1) break;
      if (wrong.some((w) => sameAnswer(w, other.back))) continue;
      wrong.push(other.back);
    }
    if (wrong.length >= MAX_OPTIONS - 1) break;
  }

  if (wrong.length < MIN_OPTIONS - 1) return null;

  const options = shuffle([card.back, ...wrong], rand);
  return {
    cardId: card.id,
    question: card.front,
    topic: card.topic,
    options,
    correctIndex: options.findIndex((o) => o === card.back),
  };
}

/** A round of multiple choice, longest-overdue first, skipping cards with no usable distractors. */
export function buildChoiceRound(
  cards: StudyCard[],
  count: number,
  rand: () => number = Math.random
): ChoiceQuestion[] {
  const out: ChoiceQuestion[] = [];
  for (const card of cards) {
    if (out.length >= count) break;
    const question = buildChoiceQuestion(card, cards, rand);
    if (question) out.push(question);
  }
  return out;
}

/**
 * Words too common to count as knowing something, in both languages this
 * app is used in. Without them every answer is "missing" the word "the".
 */
const STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "of", "to", "in", "is", "are", "was", "were", "be", "been", "being",
  "it", "its", "this", "that", "these", "those", "for", "from", "by", "with", "as", "at", "on", "into",
  "can", "will", "would", "when", "which", "they", "them", "their", "there", "then", "than", "more",
  "der", "die", "das", "den", "dem", "des", "ein", "eine", "einer", "eines", "einem", "einen",
  "und", "oder", "von", "zu", "im", "in", "ist", "sind", "war", "waren", "sein", "wird", "werden",
  "es", "sie", "er", "man", "auf", "mit", "für", "aus", "bei", "dass", "wenn", "auch", "nicht", "sich",
]);

/** The content words of a line, lowercased, without punctuation or noise. */
export function contentWords(text: string): string[] {
  return [
    ...new Set(
      text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s-]/gu, " ")
        .split(/\s+/)
        .map((w) => w.replace(/^-+|-+$/g, ""))
        .filter((w) => w.length > 3 && !STOPWORDS.has(w))
    ),
  ];
}

/**
 * Whether a word turned up, allowing for the ending being different.
 *
 * Matched on a prefix rather than whole, because this student writes in
 * German about material written in English: "Membran" for "membrane",
 * "Zellen" for "Zelle", "respiratory" for "respiration". Compared whole,
 * an answer that is entirely right in the other language comes back as
 * having missed every single word, which is worse than saying nothing.
 *
 * Six characters, not four: "diffusion" and "different" agree on four.
 *
 * And found anywhere inside the written word, not only at its start, because
 * German builds compounds: "Zellmembran" is where "membrane" is, and a
 * prefix match looks straight past it. Only stems of six or more are hunted
 * for inside a word, so short ones cannot turn up by accident.
 *
 * It errs towards counting a word as said. This is a hint about what to go
 * back to, never a mark, and nagging about a term the student did write is
 * the way to make them stop reading the hints.
 */
function wordIsPresent(word: string, written: string[]): boolean {
  return written.some((other) => {
    const k = Math.max(4, Math.min(6, word.length, other.length));
    if (word.slice(0, k) === other.slice(0, k)) return true;
    const stem = word.slice(0, 6);
    return stem.length >= 6 && other.includes(stem);
  });
}

/**
 * Which parts of the expected answer are not in what the student wrote.
 *
 * Crude on purpose, and only ever used to point at something — it is the
 * no-AI half of the written mode, and "you did not mention osmosis" is
 * worth having even when nothing can judge the sentence around it. Never
 * presented as a mark.
 */
export function missingKeyTerms(expected: string, written: string): string[] {
  const got = contentWords(written);
  return contentWords(expected).filter((word) => !wordIsPresent(word, got));
}

/** How much of the expected answer's vocabulary turned up, 0–100. */
export function overlapPercent(expected: string, written: string): number {
  const want = contentWords(expected);
  if (want.length === 0) return written.trim() ? 100 : 0;
  const missing = missingKeyTerms(expected, written).length;
  return Math.round(((want.length - missing) / want.length) * 100);
}
