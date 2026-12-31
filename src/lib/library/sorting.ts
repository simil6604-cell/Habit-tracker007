import { normalizeForSearch } from "./library";

/**
 * Deciding where things go, without touching the database.
 *
 * The library had folders and it had things, and the only way to get one into
 * the other was a dropdown on each card — sixty of them, for a deck the app
 * itself wrote and already knew was Biology. The rules for doing that in one
 * go live here, so the button on the page and the tutor's tools cannot
 * disagree about which shelf a thing belongs on.
 */

export type SortTable = "flashcard" | "note" | "log" | "recording" | "page";

export type SortableItem = {
  table: SortTable;
  id: string;
  subjectId: string | null;
  topic: string | null;
  /** What a word search looks through: title, answer, notes. */
  text: string;
  folderId: string | null;
  sectionId: string | null;
};

/** Case, accents, brackets and the four ways anyone here writes "maths". */
function foldName(name: string): string {
  return normalizeForSearch(name)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/^(math|maths|mathe|mathematik)\b/, "mathematics");
}

function startsWithWords(longer: string, shorter: string): boolean {
  return shorter !== "" && longer.startsWith(`${shorter} `);
}

/**
 * The folder a subject already has, or null when it needs one made.
 *
 * "English Language" belongs in a folder called "English", because a second
 * folder beside it is the opposite of tidying. Only when nothing else has the
 * better claim: with a subject that is simply "English" as well, that folder
 * is taken, and with two folders that both fit there is no right guess.
 */
export function folderForSubject<F extends { name: string }>(
  subject: string,
  folders: F[],
  allSubjects: string[] = []
): F | null {
  const wanted = foldName(subject);
  const exact = folders.find((folder) => foldName(folder.name) === wanted);
  if (exact) return exact;

  const taken = new Set(allSubjects.map(foldName));
  const close = folders.filter((folder) => {
    const name = foldName(folder.name);
    if (taken.has(name)) return false;
    return startsWithWords(wanted, name) || startsWithWords(name, wanted);
  });
  return close.length === 1 ? close[0] : null;
}

export type ItemMatch = { subjectId?: string | null; topic?: string | null; about?: string | null };

/** Whether a match says anything at all. An empty one would mean "everything". */
export function isEmptyMatch(match: ItemMatch): boolean {
  return !match.subjectId && !match.topic?.trim() && !match.about?.trim();
}

/** Everything given has to fit; an empty match fits nothing rather than everything. */
export function matchesItem(item: SortableItem, match: ItemMatch): boolean {
  if (isEmptyMatch(match)) return false;
  if (match.subjectId && item.subjectId !== match.subjectId) return false;

  const topic = normalizeForSearch(match.topic ?? "");
  if (topic && !normalizeForSearch(item.topic ?? "").includes(topic)) return false;

  const words = normalizeForSearch(match.about ?? "").split(/\s+/).filter(Boolean);
  if (words.length > 0) {
    const haystack = normalizeForSearch(`${item.topic ?? ""} ${item.text}`);
    if (!words.every((word) => haystack.includes(word))) return false;
  }
  return true;
}

/**
 * Whether an item may be put there without being asked twice.
 *
 * Unfiled things may go anywhere, and something lying loose in a folder may go
 * into one of that folder's sections. Anything else was put where it is by
 * someone, so it only moves when moving filed things was the request.
 */
export function mayMove(
  item: SortableItem,
  target: { folderId: string; sectionId: string | null },
  moveFiled: boolean
): boolean {
  if (item.folderId === target.folderId && item.sectionId === target.sectionId) return false;
  if (item.folderId === null) return true;
  if (item.folderId === target.folderId && item.sectionId === null) return true;
  return moveFiled;
}
