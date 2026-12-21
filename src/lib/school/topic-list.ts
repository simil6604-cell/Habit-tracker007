/**
 * Turning a list of proposed topic names into rows worth writing.
 *
 * Topics arrive two ways, and both need the same tidying. From the student's
 * own syllabus document they come as headings, which carry numbering ("1.1
 * Scarcity, choice and opportunity cost") and are mixed in with pages of a
 * syllabus that are not topics at all — contents, command words, assessment
 * objectives, a page about Cambridge. From the tutor drafting a syllabus they
 * come clean but can repeat what the subject already has.
 *
 * Writing either straight into the table gives a revision list where "1.1"
 * and "Scarcity, choice and opportunity cost" are different topics, and where
 * "Glossary" is something to revise. So: strip the numbering, drop what is
 * not a topic, drop what is already there, and cap it — a syllabus is twenty
 * or thirty topics, and a model asked for "all of them" will happily produce
 * two hundred.
 */

/** Per call, so one "add every topic" cannot fill the table. */
export const MAX_TOPICS_PER_CALL = 40;

export type ProposedTopic = {
  name: string;
  /** The unit or paper it sits under, when the syllabus groups them. */
  unit?: string | null;
};

/**
 * Numbering at the front of a heading, in the shapes syllabus documents use.
 *
 * Deliberately narrow, and the narrowness is the point: a four-digit number
 * is a topic, not a heading number. "1984 and dystopia" is a Literature set
 * text, and a greedier rule turns it into "and dystopia". So numbering is
 * dotted ("1.1 "), punctuated ("1. ", "3) "), word-led ("Unit 2 — "), or a
 * number of at most two digits — which is every syllabus ever written, and
 * not a year.
 */
const NUMBERING =
  /^(?:(?:unit|topic|chapter|section|part|paper|module)\s*)?(?:\d+(?:\.\d+)+|\d+\s*[.)\]:–—-]|\d{1,2}(?=\s+\D))\s*[.)\]:–—-]?\s*/i;

/** And a word-led one with no number at all: "Unit — The macroeconomy". */
const WORD_NUMBERING = /^(?:unit|topic|chapter|section|part|paper|module)\s*[:–—-]\s*/i;

/**
 * Headings that appear in a syllabus document and are not things to revise.
 *
 * Matched on the whole cleaned name, lowercased, so a real topic that merely
 * contains one of these words survives: "Assessment of market failure" is a
 * topic, "Assessment objectives" is not.
 */
const NOT_A_TOPIC = new Set([
  "contents",
  "introduction",
  "overview",
  "syllabus overview",
  "why choose this syllabus",
  "about cambridge",
  "about this syllabus",
  "changes to this syllabus",
  "assessment overview",
  "assessment objectives",
  "assessment at a glance",
  "scheme of assessment",
  "command words",
  "glossary",
  "appendix",
  "index",
  "bibliography",
  "further information",
  "support for teachers",
  "teacher support",
  "key concepts",
  "prior knowledge",
  "grade descriptions",
  "mathematical requirements",
  "safety",
  "copyright",
  "notes",
  "summary",
]);

/** The shortest thing that can be a topic. "pH" is two characters. */
const MIN_NAME = 2;
/** And the longest. Past this it is a sentence, not a topic. */
const MAX_NAME = 120;

/** A heading with its numbering and trailing punctuation taken off. */
export function cleanTopicName(raw: string): string {
  let name = raw.replace(/\s+/g, " ").trim();
  name = name.replace(NUMBERING, "");
  name = name.replace(WORD_NUMBERING, "");
  // Trailing punctuation a heading carries and a topic should not.
  name = name.replace(/[\s.,;:–—-]+$/, "").trim();
  return name;
}

/** Whether a cleaned name is a topic at all. */
export function isUsableTopicName(name: string): boolean {
  if (name.length < MIN_NAME || name.length > MAX_NAME) return false;
  if (NOT_A_TOPIC.has(name.toLowerCase())) return false;
  // Something that is only digits and punctuation is a heading number whose
  // text did not survive, which is worse than nothing in a revision list.
  if (!/[\p{L}]/u.test(name)) return false;
  return true;
}

/** How two names are compared for "they are the same topic". */
function key(name: string): string {
  return name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/**
 * The topics worth creating, out of what was proposed.
 *
 * `existing` is what the subject already holds, so running this twice on the
 * same syllabus adds nothing the second time — the student asking again after
 * importing one more document should get the difference, not a duplicate of
 * everything.
 */
export function newTopics(
  proposed: ProposedTopic[],
  existing: string[],
  limit: number = MAX_TOPICS_PER_CALL
): ProposedTopic[] {
  const seen = new Set(existing.map(key));
  const kept: ProposedTopic[] = [];

  for (const topic of proposed) {
    if (kept.length >= Math.max(0, limit)) break;
    const name = cleanTopicName(topic.name ?? "");
    if (!isUsableTopicName(name)) continue;
    const k = key(name);
    if (seen.has(k)) continue;
    seen.add(k);

    const unit = topic.unit == null ? null : cleanTopicName(topic.unit);
    kept.push({ name, unit: unit && isUsableTopicName(unit) && key(unit) !== k ? unit : null });
  }

  return kept;
}
