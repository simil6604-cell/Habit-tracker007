import { prisma } from "@/lib/db/prisma";
import { notePreview, parseNoteDoc } from "@/lib/notebook/note-doc";
import { MAX_FOLDER_NAME, normalizeForSearch, parseFolderName } from "./library";
import {
  folderForSubject,
  isEmptyMatch,
  matchesItem,
  mayMove,
  type ItemMatch,
  type SortableItem,
  type SortTable,
} from "./sorting";

/**
 * Putting the library in order, for the button and for the tutor.
 *
 * Not a "use server" module, on purpose: every function here takes the user id
 * as an argument, and an exported action is callable from any browser by name.
 * The callers establish who is asking — `tidyLibrary` in library-actions, and
 * the tool set, which closes over the signed-in id.
 *
 * Nothing here deletes, and nothing is copied. A thing that moves still lives
 * on the page that made it.
 */

/** Everything that can be filed, with its subject wherever that is recorded. */
export async function sortableItems(userId: string): Promise<SortableItem[]> {
  const [flashcards, notes, log, recordings, pages] = await Promise.all([
    prisma.flashcard.findMany({
      where: { userId },
      select: { id: true, front: true, back: true, topic: true, subjectId: true, folderId: true, sectionId: true },
    }),
    prisma.notePhoto.findMany({
      where: { userId },
      select: { id: true, summary: true, folderId: true, sectionId: true, topic: { select: { name: true, subjectId: true } } },
    }),
    prisma.learningLogEntry.findMany({
      where: { userId },
      select: { id: true, content: true, folderId: true, sectionId: true, topic: { select: { name: true, subjectId: true } } },
    }),
    prisma.classRecording.findMany({
      where: { userId },
      // The notes, not the transcript: an hour of speech mentions everything.
      select: {
        id: true,
        title: true,
        summary: true,
        subjectId: true,
        folderId: true,
        sectionId: true,
        topic: { select: { name: true, subjectId: true } },
      },
    }),
    prisma.notebookPage.findMany({
      where: { userId },
      select: { id: true, title: true, body: true, subjectId: true, folderId: true, sectionId: true },
    }),
  ]);

  const place = (row: { id: string; folderId: string | null; sectionId: string | null }) => ({
    id: row.id,
    folderId: row.folderId,
    sectionId: row.sectionId,
  });

  return [
    ...flashcards.map((row) => ({
      ...place(row),
      table: "flashcard" as const,
      subjectId: row.subjectId,
      topic: row.topic,
      text: `${row.front} ${row.back}`,
    })),
    ...notes.map((row) => ({
      ...place(row),
      table: "note" as const,
      subjectId: row.topic.subjectId,
      topic: row.topic.name,
      text: row.summary ?? "",
    })),
    ...log.map((row) => ({
      ...place(row),
      table: "log" as const,
      subjectId: row.topic.subjectId,
      topic: row.topic.name,
      text: row.content,
    })),
    ...recordings.map((row) => ({
      ...place(row),
      table: "recording" as const,
      subjectId: row.topic?.subjectId ?? row.subjectId,
      topic: row.topic?.name ?? null,
      text: `${row.title ?? ""} ${row.summary ?? ""}`,
    })),
    ...pages.map((row) => ({
      ...place(row),
      table: "page" as const,
      subjectId: row.subjectId,
      topic: null,
      text: `${row.title ?? ""} ${notePreview(parseNoteDoc(row.body))}`,
    })),
  ];
}

/** SQLite takes a bounded number of parameters, and a deck can outgrow it. */
const IDS_PER_WRITE = 400;

async function putItems(
  userId: string,
  items: SortableItem[],
  folderId: string,
  sectionId: string | null
): Promise<number> {
  const byTable = new Map<SortTable, string[]>();
  for (const item of items) byTable.set(item.table, [...(byTable.get(item.table) ?? []), item.id]);

  const data = { folderId, sectionId };
  let moved = 0;
  for (const [table, all] of byTable) {
    for (let from = 0; from < all.length; from += IDS_PER_WRITE) {
      const ids = all.slice(from, from + IDS_PER_WRITE);
      const { count } =
        table === "flashcard"
          ? await prisma.flashcard.updateMany({ where: { userId, id: { in: ids } }, data })
          : table === "note"
            ? await prisma.notePhoto.updateMany({ where: { userId, id: { in: ids } }, data })
            : table === "log"
              ? await prisma.learningLogEntry.updateMany({ where: { userId, id: { in: ids } }, data })
              : table === "recording"
                ? await prisma.classRecording.updateMany({ where: { userId, id: { in: ids } }, data })
                : await prisma.notebookPage.updateMany({ where: { userId, id: { in: ids } }, data });
      moved += count;
    }
  }
  return moved;
}

async function makeSubjectFolder(userId: string, subjectName: string): Promise<{ id: string; name: string }> {
  const name = subjectName.trim().slice(0, MAX_FOLDER_NAME).trim();
  return prisma.libraryFolder.upsert({
    where: { userId_name: { userId, name } },
    create: { userId, name },
    update: {},
    select: { id: true, name: true },
  });
}

export type Shelf = { folderId: string | null; sectionId: string | null };

/**
 * Where a new card goes, so that it never arrives loose.
 *
 * The same folder the tidy button would pick, made if it is missing. And when
 * that folder has a section named after the card's topic — which is what it
 * looks like once the tutor has split it up — that section, so the next card
 * on enzymes joins the others. Only on the exact name: a card in the wrong
 * section is harder to find than one lying in the right folder.
 *
 * Never throws. The card is what was asked for and the shelf is a courtesy;
 * a card that cannot be filed is still written, and the button still finds it.
 */
export async function shelfForNewCard(
  userId: string,
  subjectId: string | null | undefined,
  topic?: string | null
): Promise<Shelf> {
  const loose: Shelf = { folderId: null, sectionId: null };
  if (!subjectId) return loose;
  try {
    const [subjects, folders] = await Promise.all([
      prisma.subject.findMany({ where: { userId }, select: { id: true, name: true } }),
      prisma.libraryFolder.findMany({ where: { userId }, select: { id: true, name: true } }),
    ]);
    const subject = subjects.find((row) => row.id === subjectId);
    if (!subject) return loose;

    const names = subjects.map((row) => row.name);
    const folder =
      folderForSubject(subject.name, folders, names) ?? (await makeSubjectFolder(userId, subject.name));

    const wanted = normalizeForSearch(topic ?? "");
    if (!wanted) return { folderId: folder.id, sectionId: null };
    const sections = await prisma.librarySection.findMany({
      where: { userId, folderId: folder.id },
      select: { id: true, name: true },
    });
    const section = sections.find((row) => normalizeForSearch(row.name) === wanted);
    return { folderId: folder.id, sectionId: section?.id ?? null };
  } catch (err) {
    console.error("[library] a new card could not be filed", err);
    return loose;
  }
}

export type TidyResult = {
  moved: { folder: string; count: number }[];
  /** Loose things with no subject recorded. Guessing would be worse than leaving them. */
  withoutSubject: number;
};

/**
 * Every loose thing into its subject's folder.
 *
 * Only loose things: whatever is already in a folder was put there, and a
 * button that rearranges it would be the last time anyone pressed it. A folder
 * is made only for a subject that has something to put in it.
 */
export async function tidyBySubject(userId: string, onlySubjectId?: string | null): Promise<TidyResult> {
  const [subjects, folders, items] = await Promise.all([
    prisma.subject.findMany({ where: { userId }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.libraryFolder.findMany({ where: { userId }, select: { id: true, name: true } }),
    sortableItems(userId),
  ]);
  const loose = items.filter((item) => item.folderId === null);
  const names = subjects.map((subject) => subject.name);
  const moved = new Map<string, number>();

  for (const subject of subjects) {
    if (onlySubjectId && subject.id !== onlySubjectId) continue;
    const mine = loose.filter((item) => item.subjectId === subject.id);
    if (mine.length === 0) continue;

    let folder = folderForSubject(subject.name, folders, names);
    if (!folder) {
      folder = await makeSubjectFolder(userId, subject.name);
      folders.push(folder);
    }
    const count = await putItems(userId, mine, folder.id, null);
    moved.set(folder.name, (moved.get(folder.name) ?? 0) + count);
  }

  return {
    moved: [...moved].map(([folder, count]) => ({ folder, count })),
    withoutSubject: loose.filter((item) => item.subjectId === null).length,
  };
}

export type FilingRequest = ItemMatch & { folder: string; section?: string | null };
export type FilingResult =
  | { ok: true; folder: string; section: string | null; moved: number; matched: number }
  | { ok: false; error: string };

/**
 * Files things by subject, topic or words into a named folder and section,
 * making either one if it is not there.
 *
 * Several at once and in order, and a thing goes with the first request that
 * claims it — so "enzymes here, everything else in Biology there" means what
 * it says. A request that matches nothing makes nothing: an empty folder for a
 * misspelt topic is clutter, not order. One that asks for nothing to be moved
 * is how a folder is made on its own.
 */
export async function fileItems(
  userId: string,
  requests: FilingRequest[],
  moveFiled: boolean
): Promise<FilingResult[]> {
  const items = await sortableItems(userId);
  const claimed = new Set<SortableItem>();
  const results: FilingResult[] = [];

  for (const request of requests) {
    const folderName = parseFolderName(request.folder);
    if (!folderName.ok) {
      results.push({ ok: false, error: folderName.error });
      continue;
    }
    const sectionName = request.section?.trim() ? parseFolderName(request.section) : null;
    if (sectionName && !sectionName.ok) {
      results.push({ ok: false, error: sectionName.error });
      continue;
    }

    const matched = items.filter((item) => !claimed.has(item) && matchesItem(item, request));
    if (matched.length === 0 && !isEmptyMatch(request)) {
      results.push({ ok: false, error: `Nothing in the library matched what was meant for "${folderName.name}".` });
      continue;
    }

    // Compared in JS: SQLite's uniqueness is case-sensitive, so "biology"
    // would otherwise become a second folder beside "Biology".
    const folders = await prisma.libraryFolder.findMany({ where: { userId }, select: { id: true, name: true } });
    const existing = folders.find((row) => row.name.trim().toLowerCase() === folderName.name.toLowerCase());
    if (!existing && !moveFiled && matched.length > 0 && matched.every((item) => item.folderId !== null)) {
      // Nothing would move, so nothing is made either.
      results.push({
        ok: false,
        error: `All ${matched.length} meant for "${folderName.name}" are already filed in another folder, so none were moved.`,
      });
      continue;
    }
    const folder =
      existing ??
      (await prisma.libraryFolder.create({
        data: { userId, name: folderName.name },
        select: { id: true, name: true },
      }));

    let section: { id: string; name: string } | null = null;
    if (sectionName?.ok) {
      const siblings = await prisma.librarySection.findMany({
        where: { userId, folderId: folder.id },
        select: { id: true, name: true },
      });
      section =
        siblings.find((row) => row.name.trim().toLowerCase() === sectionName.name.toLowerCase()) ??
        (await prisma.librarySection.create({
          data: { userId, folderId: folder.id, name: sectionName.name, order: siblings.length },
          select: { id: true, name: true },
        }));
    }

    const target = { folderId: folder.id, sectionId: section?.id ?? null };
    const moving = matched.filter((item) => mayMove(item, target, moveFiled));
    const moved = await putItems(userId, moving, target.folderId, target.sectionId);
    for (const item of moving) {
      claimed.add(item);
      item.folderId = target.folderId;
      item.sectionId = target.sectionId;
    }
    results.push({ ok: true, folder: folder.name, section: section?.name ?? null, moved, matched: matched.length });
  }
  return results;
}

/** Topics listed per subject before the rest are only counted. */
const TOPICS_LISTED = 40;

/** The library as a few lines of text: what the tutor reads before sorting it. */
export async function describeLibrary(userId: string): Promise<string> {
  const [items, folders, subjects] = await Promise.all([
    sortableItems(userId),
    prisma.libraryFolder.findMany({
      where: { userId },
      orderBy: { name: "asc" },
      select: { id: true, name: true, sections: { orderBy: { order: "asc" }, select: { id: true, name: true } } },
    }),
    prisma.subject.findMany({ where: { userId }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);

  const lines = [`${items.length} things in the library, ${items.filter((i) => i.folderId === null).length} of them in no folder.`, "", "Folders:"];
  if (folders.length === 0) lines.push("- none yet");
  for (const folder of folders) {
    const inside = items.filter((item) => item.folderId === folder.id);
    const sections = folder.sections
      .map((section) => `${section.name} (${inside.filter((item) => item.sectionId === section.id).length})`)
      .join(", ");
    lines.push(`- ${folder.name} (${inside.length})${sections ? ` — sections: ${sections}` : ""}`);
  }

  lines.push("", "What there is, by subject and topic:");
  for (const subject of [...subjects, { id: null, name: "No subject recorded" }]) {
    const mine = items.filter((item) => item.subjectId === subject.id);
    if (mine.length === 0) continue;
    const topics = new Map<string, number>();
    for (const item of mine) {
      const topic = item.topic?.trim() || "no topic";
      topics.set(topic, (topics.get(topic) ?? 0) + 1);
    }
    const sorted = [...topics].sort((a, b) => b[1] - a[1]);
    const listed = sorted.slice(0, TOPICS_LISTED).map(([topic, count]) => `${topic} (${count})`);
    const more = sorted.length - listed.length;
    lines.push(`- ${subject.name} (${mine.length}): ${listed.join("; ")}${more > 0 ? `; and ${more} more topics` : ""}`);
  }
  return lines.join("\n");
}
