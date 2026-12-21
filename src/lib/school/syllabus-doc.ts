/**
 * The official Cambridge syllabus and exam timetable, read as documents.
 *
 * Asked for in one line: "wenn ich etwas nicht verstehe frage ich die KI, die
 * KI greift zu den Daten bei Cambridge zu um meine Fragen zu beantworten".
 *
 * These are Cambridge's own published PDFs — free, public, and the actual
 * specification the papers are written from. That matters more than it
 * sounds: a tutor answering from memory will tell you what biology says,
 * which is not the same as what 9700 examines, and the gap between those two
 * is exactly where marks are lost. The learning outcomes are the marks.
 *
 * Nothing here fetches anything. It takes text that has already been pulled
 * out of a PDF and turns it into something the tutor can quote, so the whole
 * thing can be tested against real documents without a network.
 *
 * Two layouts had to be handled, found by running this against the real
 * files rather than by guessing:
 *
 *  - AS & A Level (9700) puts the sub-topic name in a left column and the
 *    learning outcomes in a right one, headed "Learning outcomes", and
 *    repeats the heading with "(continued)" when a sub-topic spans pages.
 *  - IGCSE (0610) has no such header at all: it splits every sub-topic into
 *    "Core" and "Supplement" columns, and its outcomes are numbered in a way
 *    that is indistinguishable from a unit heading.
 *
 * So the columns are deliberately NOT reconstructed. The numbering — 1, 1.1,
 * 1.2 — is the one thing both layouts agree on, and it is what the structure
 * is built from. Everything between one sub-topic heading and the next is
 * kept as text, in reading order. A model reads text perfectly well; what it
 * cannot do is quote an outcome that a clever column parser dropped on a
 * layout nobody tested. Economics and Maths have their own layouts again,
 * and this has to work on those too.
 */

/** One sub-topic of the syllabus: "1.2 Cells as the basic units of living organisms". */
export type SyllabusEntry = {
  /** "1.2", exactly as the document numbers it. */
  number: string;
  /** The unit it belongs to, from its own number. */
  unit: number;
  name: string;
  /** The syllabus text for it, furniture stripped, in reading order. */
  body: string;
};

export type SyllabusUnit = { number: number; name: string };

export type ParsedSyllabus = { units: SyllabusUnit[]; entries: SyllabusEntry[] };

/** One paper of one syllabus in one series, off the official timetable. */
export type PaperSitting = {
  /** "9700/12" — the syllabus code and the paper's variant number. */
  paper: string;
  /** "1h 15m", as the timetable writes it. Null when it does not say. */
  duration: string | null;
  /** The date, as a plain Y-M-D string: timetables are local to a centre. */
  date: string;
  /** Morning, afternoon or evening session. */
  session: "AM" | "PM" | "EV";
};

/** A syllabus code is four digits. Anything else is not one. */
export function isSyllabusCode(raw: string | null | undefined): boolean {
  return /^\d{4}$/.test((raw ?? "").trim());
}

/**
 * Page furniture, which appears between any two lines of real content.
 *
 * Left in, the running header would land in the middle of a learning
 * outcome and the tutor would quote it back as if it were one.
 */
const FURNITURE =
  /^\s*(?:Back to contents page.*|.*www\.cambridgeinternational\.org.*|.*syllabus for 20\d\d.*|\d{1,3})\s*$/;

/**
 * "1.2 Cells as the basic units of" / "3 Enzymes" / "E6.3 Exact trigonometric
 * values" — the numbering every layout shares.
 *
 * The optional letter is IGCSE Mathematics, which numbers the same unit
 * twice: C6.3 is the Core version of a sub-topic and E6.3 the Extended one.
 * They are different content and a student sits one of them, so the letter
 * is kept as part of the number rather than thrown away.
 */
const NUMBERED = /^\s{2,}([CE]?\d{1,2}(?:\.\d{1,2})?)\s{1,10}([A-Z(]\S?.*?)\s*$/;

/** The unit a number belongs to, whichever way the document writes it. */
function unitOf(number: string): number {
  return Number(number.replace(/^[CE]/, "").split(".")[0]);
}

/**
 * The right-hand column's own heading, which is not part of a sub-topic's name.
 *
 * One per layout: "Learning outcomes" on AS & A Level, "Core"/"Supplement"
 * on IGCSE, "Notes and examples" on IGCSE Mathematics.
 */
const COLUMN_HEADERS = /\s{2,}(?:Learning outcomes|Core|Supplement|Notes and examples)\s*$/;

/**
 * The one layout whose sub-topic names wrap into the column below them.
 *
 * AS & A Level gives the left column just enough width for a name and lets
 * it run onto the next line beside the first outcomes. IGCSE and IGCSE
 * Mathematics both fit the name on the heading line and use the left column
 * for content underneath — so applying the A Level rule to them turns
 * "Types of number" into "Types of number Identify and use: natural
 * numbers...". The column's own heading says which layout this is, which is
 * the only thing on the page that does.
 */
const WRAPPING_LAYOUT = "Learning outcomes";

/** Where the examined content starts and stops. Both documents number these the same. */
const CONTENT_START = /^\s*3\s+Subject content\s*$/;
const CONTENT_END = /^\s*4\s+Details of the assessment\s*$/;

/**
 * How long a heading can be before it is a sentence that happens to be
 * numbered.
 *
 * Two limits, because the two kinds of heading are at different risk. A
 * sub-topic is numbered 7.4 and nothing else on the page is, so it can be
 * allowed to run long — and it does: Economics 9708 has "Government
 * policies to achieve efficient resource allocation and correct market
 * failure", which is 86 characters and was silently dropped by a single
 * 70-character limit, along with 7.4. A unit heading is a bare number, and
 * on the IGCSE layout so is every learning outcome, so that one stays
 * short.
 */
const MAX_SUBTOPIC_HEADING = 140;
const MAX_UNIT_HEADING = 70;

function tidy(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * A sub-topic's name, out of however many times the document repeated it.
 *
 * A sub-topic that runs over a page break restates its own heading with
 * "(continued)", so the parts collected for one number can hold the same
 * words two or three times over.
 */
function mergeName(blockNames: string[]): string {
  const seen: string[] = [];
  for (const part of blockNames) {
    // "(continued)" on one layout, a bare "continued" on the other.
    const name = tidy(part.replace(/\(continued\)/gi, "").replace(/\s+continued\s*$/i, ""));
    if (name && !seen.includes(name)) seen.push(name);
  }
  // Each page restates the heading, and a page can cut it short. The fullest
  // version is the heading.
  return seen.sort((a, b) => b.length - a.length)[0] ?? "";
}

/**
 * The lines between "3 Subject content" and "4 Details of the assessment",
 * or none when the document has no such section.
 *
 * The table of contents names both headings before the sections do, so the
 * LAST match is the section itself rather than its entry in the contents.
 */
function contentWindow(raw: string): string[] | null {
  const lines = raw.split("\n");
  const start = lines.reduce((at, line, i) => (CONTENT_START.test(line) ? i : at), -1);
  const end = lines.reduce((at, line, i) => (CONTENT_END.test(line) ? i : at), -1);
  if (start < 0 || end <= start) return null;
  return lines.slice(start + 1, end);
}

/**
 * The examined content of a syllabus document, as units and sub-topics.
 *
 * Numbered content first, because that is what most syllabuses have and it
 * carries the real structure. A syllabus with none of it is not broken —
 * English Language 9093 is a skills subject and numbers nothing — so the
 * heading-based reading is tried before giving up.
 *
 * Returns empty rather than guessing when the document is neither: a wrong
 * but confident topic list is the one outcome worth avoiding, since it
 * would be shown as the official syllabus.
 */
export function parseSyllabus(raw: string): ParsedSyllabus {
  const numbered = parseNumberedSyllabus(raw);
  if (numbered.entries.length > 0) return numbered;
  return parseSkillsSyllabus(raw);
}

/** The reading for a syllabus that numbers its content: 1, 1.1, 1.2, C6.1. */
export function parseNumberedSyllabus(raw: string): ParsedSyllabus {
  const body = contentWindow(raw);
  if (!body) return { units: [], entries: [] };

  // Every numbered line, before deciding which of them are headings. The
  // decision needs to see what comes after a line, so it cannot be made
  // while walking forwards once.
  const numbered = body.map((line) => {
    const matched = NUMBERED.exec(line);
    if (!matched) return null;
    const heading = tidy(matched[2].replace(COLUMN_HEADERS, ""));
    const limit = matched[1].includes(".") ? MAX_SUBTOPIC_HEADING : MAX_UNIT_HEADING;
    if (!heading || heading.length > limit) return null;
    return { number: matched[1], heading };
  });

  /**
   * Which bare numbers are unit headings.
   *
   * On the IGCSE layout every learning outcome is a bare number followed by
   * a capitalised sentence, so "2 Describe a species as a group of
   * organisms" looks exactly like "2 Biological molecules" does on the A
   * Level one. What separates them is what follows: a real unit heading is
   * the first thing before its own sub-topics, so the next sub-topic after
   * it is one of its own, and none of its own came before it.
   */
  const unitHeadings = new Map<number, string>();
  const subAt = numbered.map((entry) => (entry && entry.number.includes(".") ? entry.number : null));
  for (let i = 0; i < numbered.length; i++) {
    const entry = numbered[i];
    if (!entry || entry.number.includes(".")) continue;
    const unit = unitOf(entry.number);

    const next = subAt.slice(i + 1).find((number): number is string => number !== null);
    if (!next || unitOf(next) !== unit) continue;
    if (subAt.slice(0, i).some((number) => number !== null && unitOf(number) === unit)) continue;

    // Overwritten rather than kept: several lines can pass the test, and the
    // real heading is the one closest to the sub-topics it introduces. An
    // outcome numbered 18 inside the previous unit passes too, and sits
    // further back.
    unitHeadings.set(unit, entry.heading);
  }

  type Block = { number: string; nameParts: string[]; lines: string[] };
  const blocks: Block[] = [];
  /**
   * Where the right-hand column starts on the page being read, or -1.
   *
   * The A Level layout wraps a sub-topic's name onto the lines below its
   * heading, in the left column, beside the first learning outcomes. Taken
   * literally those lines are body text, and the name comes out as "1.1 The
   * microscope in cell" with "studies" filed under the outcomes.
   */
  let nameColumn = -1;

  for (let i = 0; i < body.length; i++) {
    const line = body[i];
    const entry = numbered[i];

    if (entry) {
      if (entry.number.includes(".")) {
        const header = COLUMN_HEADERS.exec(line);
        nameColumn = header?.[0].trim() === WRAPPING_LAYOUT ? line.indexOf(WRAPPING_LAYOUT) : -1;
        blocks.push({ number: entry.number, nameParts: [entry.heading], lines: [] });
        continue;
      }
      if (unitHeadings.get(unitOf(entry.number)) === entry.heading) continue;
    }

    if (FURNITURE.test(line)) continue;
    const current = blocks.at(-1);
    if (!current || !line.trim()) continue;

    /**
     * Still inside the wrapped name.
     *
     * Only on the layout that wraps names, and only while there is text on
     * both sides: once the left column falls silent the name has ended and
     * everything after it is content.
     */
    if (nameColumn > 0) {
      const left = line.slice(0, nameColumn).trim();
      const right = line.slice(nameColumn).trim();
      if (left && right) {
        current.nameParts.push(left);
        current.lines.push(right);
        continue;
      }
      nameColumn = -1;
    }

    current.lines.push(line.trim());
  }

  const unitNames = unitHeadings;

  // Page breaks split one sub-topic into several blocks under one number.
  const merged = new Map<string, { nameParts: string[]; lines: string[] }>();
  const order: string[] = [];
  for (const block of blocks) {
    let held = merged.get(block.number);
    if (!held) {
      held = { nameParts: [], lines: [] };
      merged.set(block.number, held);
      order.push(block.number);
    }
    // Joined per block, not pooled: a block's parts are one heading broken
    // over lines, and two blocks are the same heading printed twice.
    held.nameParts.push(block.nameParts.join(" "));
    held.lines.push(...block.lines);
  }

  const entries: SyllabusEntry[] = order.map((number) => ({
    number,
    unit: unitOf(number),
    name: mergeName(merged.get(number)!.nameParts),
    body: merged
      .get(number)!
      .lines.join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
  }));

  const units: SyllabusUnit[] = [...new Set(entries.map((e) => e.unit))]
    .sort((a, b) => a - b)
    .map((number) => ({ number, name: unitNames.get(number) ?? "" }));

  return { units, entries };
}

/**
 * "Paper 1 – Reading" — how a skills subject divides its content.
 *
 * English Language 9093 has no numbered content at all: there is nothing to
 * learn in the sense that 0610 has 61 things to learn, only things to be
 * able to do. Its subject content is organised by the paper that examines
 * it, and the paper number is the only number in it.
 */
const SKILLS_PAPER = /^\s{2,}Paper (\d{1,2})\s*[–—-]\s*(\S.*?)\s*$/;

/**
 * The headings inside one paper's content.
 *
 * Two fixed ones, which every paper has, and the section headings that
 * Papers 3 and 4 add above them. Nothing else counts: the prose between
 * them is content, and a line of it capitalised like a heading must not
 * start a new entry.
 */
const SKILLS_HEADING =
  /^\s{2,}(Knowledge and understanding|Skills and techniques|Section [A-Z]:\s*\S.*?)(\s+continued)?\s*$/;

/** A section heading governs the Knowledge/Skills headings beneath it. */
const SKILLS_SECTION = /^Section [A-Z]:/;

/**
 * "A Level content (Paper 3 and Paper 4)" — the stage divider.
 *
 * It is not a paper, so it was not closing the entry above it, and Paper
 * 2's skills list came out with the whole A Level preamble stuck on the
 * end. For a student sitting AS this year that is not a harmless extra: it
 * is content they are not examined on, quoted inside content they are.
 */
const SKILLS_STAGE = /^\s{2,}(?:AS|A) Level content\b/;

/**
 * The reading for a syllabus that numbers nothing and lists skills instead.
 *
 * The result is shaped like the numbered one on purpose — a unit per paper,
 * an entry per heading — so that searching, quoting and everything
 * downstream works without knowing which kind of document it came from.
 * The entry name carries its paper and, on Papers 3 and 4, its section,
 * because "Skills and techniques" on its own says nothing about which
 * skills.
 */
export function parseSkillsSyllabus(raw: string): ParsedSyllabus {
  const body = contentWindow(raw);
  if (!body) return { units: [], entries: [] };

  const units: SyllabusUnit[] = [];
  const entries: SyllabusEntry[] = [];
  let paper: { number: number; name: string } | null = null;
  let section = "";
  /**
   * Where the entry being filled sits in `entries`, rather than "the last
   * one pushed".
   *
   * A paper's own introduction sits between its heading and its first
   * sub-heading, and belongs to neither. Closing against the last entry
   * pushed wrote that introduction over the final entry of the PREVIOUS
   * paper — Paper 1's "Skills and techniques" came out holding Paper 2's
   * opening paragraph.
   */
  let open = -1;
  let lines: string[] = [];

  const close = () => {
    if (open >= 0) entries[open].body = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
    open = -1;
    lines = [];
  };

  for (const line of body) {
    if (SKILLS_STAGE.test(line)) {
      close();
      paper = null;
      section = "";
      continue;
    }

    const header = SKILLS_PAPER.exec(line);
    if (header) {
      close();
      const number = Number(header[1]);
      paper = { number, name: tidy(header[2]) };
      section = "";
      if (!units.some((unit) => unit.number === number)) units.push({ number, name: paper.name });
      continue;
    }
    if (!paper) continue;

    const heading = SKILLS_HEADING.exec(line);
    if (heading) {
      const what = tidy(heading[1]);
      if (SKILLS_SECTION.test(what)) section = what;
      const name = [paper.name, SKILLS_SECTION.test(what) ? "" : section, what]
        .filter(Boolean)
        .join(" — ");

      // "Knowledge and understanding continued" after a page break, and the
      // same heading reprinted on the next page, are both the same entry.
      if (open >= 0 && entries[open].name === name) continue;

      close();
      const within = entries.filter((entry) => entry.unit === paper!.number).length + 1;
      open = entries.push({ number: `${paper.number}.${within}`, unit: paper.number, name, body: "" }) - 1;
      continue;
    }

    if (FURNITURE.test(line) || !line.trim() || open < 0) continue;
    lines.push(line.trim());
  }
  close();

  // A heading with nothing under it is a layout artefact, not content, and a
  // paper left with no content at all is not a unit of anything.
  const kept = entries.filter((entry) => entry.body);
  return { units: units.filter((unit) => kept.some((entry) => entry.unit === unit.number)), entries: kept };
}

/**
 * The sub-topics worth putting in front of the model for one question.
 *
 * The whole subject content of a syllabus is tens of thousands of words, and
 * sending all of it for "explain osmosis" is both slow and paid for by the
 * student. Scored in JS rather than in SQL because this text is not in the
 * database and, where it is, SQLite has no case-insensitive `contains`.
 */
export function findInSyllabus(syllabus: ParsedSyllabus, question: string, limit = 4): SyllabusEntry[] {
  const terms = [
    ...new Set(
      question
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((term) => term.length > 3 && !STOPWORDS.has(term))
    ),
  ];
  if (terms.length === 0) return [];

  /**
   * How many of the question's words have to appear in a sub-topic's body
   * for it to count as being about that sub-topic.
   *
   * One is right for "osmosis" and wrong for a whole sentence, where some
   * word of it appears in every one of forty pages. Two is the floor as
   * soon as the question has two words to spare.
   */
  const needed = Math.min(terms.length, 2);

  const scored = syllabus.entries.map((entry) => {
    const name = entry.name.toLowerCase();
    const body = entry.body.toLowerCase();
    let score = 0;
    let inName = 0;
    let inBody = 0;
    for (const term of terms) {
      // A hit in the heading is what the sub-topic is about; a hit in the
      // body is only that the word appears somewhere in it.
      if (name.includes(term)) {
        score += 10;
        inName += 1;
      }
      // Counted, not just noticed. A sub-topic that is about osmosis says
      // the word several times; one that mentions it in passing says it
      // once, and with presence alone those two tie and the order between
      // them comes down to which number sorts first.
      const mentions = body.split(term).length - 1;
      if (mentions > 0) {
        score += Math.min(mentions, MAX_MENTIONS);
        inBody += 1;
      }
    }
    return { entry, score, inName, inBody };
  });

  return (
    scored
      /**
       * One stray word in a body is not a match.
       *
       * Without this floor every question returns four sub-topics, because
       * somewhere in forty pages of syllabus the word "water" appears. The
       * tutor would then quote Potential dividers at a question about
       * osmosis, with the full authority of the official document behind
       * it — which is worse than finding nothing and saying so.
       */
      .filter((row) => row.inName > 0 || row.inBody >= needed)
      .sort(
        (a, b) =>
          b.score - a.score ||
          // Numerically: "4.2" comes before "12.1", which the plain string
          // comparison gets backwards.
          a.entry.unit - b.entry.unit ||
          a.entry.number.localeCompare(b.entry.number, "en", { numeric: true })
      )
      .slice(0, limit)
      .map((row) => row.entry)
  );
}

/** Past this, saying a word again says nothing more about the sub-topic. */
const MAX_MENTIONS = 4;

/** Words that are in every question, and so distinguish nothing. */
const STOPWORDS = new Set([
  "about",
  "answer",
  "doesn",
  "dont",
  "explain",
  "have",
  "help",
  "mean",
  "means",
  "question",
  "really",
  "should",
  "something",
  "that",
  "them",
  "there",
  "they",
  "this",
  "understand",
  "what",
  "when",
  "where",
  "which",
  "with",
  "would",
]);

/** "Wednesday 09 June 2027" as it appears, to 2027-06-09. */
const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

const SITTING =
  /(\d{4})\/(\d{2})\s+((?:\d+h)?\s*(?:\d+\s*m)?)\s+[A-Z][a-z]+day\s+(\d{1,2})\s+([A-Z][a-z]+)\s+(\d{4})\s+(AM|PM|EV)/g;

/**
 * One syllabus's papers out of a zone timetable.
 *
 * The timetable is laid out two columns to a page, so a line holds one
 * entry, two entries, or half of each — which is why this matches entries
 * wherever they fall rather than reading line by line. Only the requested
 * code is returned: a whole series is two thousand papers and none of the
 * others are theirs.
 */
export function parseTimetable(raw: string, code: string): PaperSitting[] {
  if (!isSyllabusCode(code)) return [];

  const found = new Map<string, PaperSitting>();
  for (const match of raw.matchAll(SITTING)) {
    const [, syllabus, variant, duration, day, monthName, year, session] = match;
    if (syllabus !== code) continue;

    const month = MONTHS.indexOf(monthName.toLowerCase());
    if (month < 0) continue;

    // Keyed by paper, because the same sitting is printed twice: once in
    // the weekly view and again in the syllabus view.
    found.set(`${syllabus}/${variant}`, {
      paper: `${syllabus}/${variant}`,
      duration: tidy(duration).replace(/\s+/g, " ") || null,
      date: `${year}-${String(month + 1).padStart(2, "0")}-${day.padStart(2, "0")}`,
      session: session as PaperSitting["session"],
    });
  }

  return [...found.values()].sort((a, b) => a.date.localeCompare(b.date) || a.paper.localeCompare(b.paper));
}
