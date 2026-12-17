import "server-only";
import { prisma } from "@/lib/db/prisma";
import { noteText, pageLabel, parseNoteDoc } from "@/lib/notebook/note-doc";
import { materialBlock, rankMaterial, type MaterialItem } from "./material-search";

/**
 * Everything this student has written or imported, as something the tutor can
 * read.
 *
 * The point of the whole import pipeline was that a unit of slides becomes
 * notes and cards. This is the other half: the tutor reaching them. Asked to
 * explain opportunity cost it should answer from the pages their teacher
 * handed out — their definitions, their examples, the sentence the slide put
 * in bold — not from a general account of opportunity cost that happens to be
 * correct and happens not to be what the exam board wants.
 */

/**
 * How many rows of each kind are read before ranking.
 *
 * Generous, because the ranking is what decides and a personal account's whole
 * library is small. Bounded, because this runs inside a question.
 */
const SCAN = { sections: 400, pages: 200, cards: 600, log: 200 } as const;

export type StudyMaterialQuery = {
  /** What they want to know about. */
  about: string;
  /** Narrowed to one subject, when the question named one. */
  subjectId?: string | null;
  /** How many pieces to come back with. */
  limit?: number;
};

/**
 * Reads the library and ranks it against the question.
 *
 * Every query is scoped to the account. Nothing here takes a row id, so there
 * is no id to get wrong — the only input is words.
 */
export async function findStudyMaterial(
  userId: string,
  { about, subjectId = null, limit = 6 }: StudyMaterialQuery
): Promise<MaterialItem[]> {
  const subjectWhere = subjectId ? { subjectId } : {};

  const [sections, pages, cards, log] = await Promise.all([
    prisma.documentImportSection.findMany({
      where: { import: { userId, ...subjectWhere } },
      orderBy: { id: "desc" },
      take: SCAN.sections,
      select: {
        heading: true,
        notes: true,
        fromPage: true,
        toPage: true,
        import: { select: { title: true, subject: { select: { name: true } } } },
      },
    }),
    prisma.notebookPage.findMany({
      where: { userId, ...subjectWhere },
      orderBy: { updatedAt: "desc" },
      take: SCAN.pages,
      select: { id: true, title: true, body: true, subject: { select: { name: true } } },
    }),
    prisma.flashcard.findMany({
      where: { userId, ...subjectWhere },
      orderBy: { createdAt: "desc" },
      take: SCAN.cards,
      select: { front: true, back: true, topic: true, subject: { select: { name: true } } },
    }),
    prisma.learningLogEntry.findMany({
      where: {
        userId,
        type: "CONFUSED",
        ...(subjectId ? { topic: { subjectId } } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: SCAN.log,
      select: { content: true, topic: { select: { name: true, subject: { select: { name: true } } } } },
    }),
  ]);

  const items: MaterialItem[] = [];

  for (const section of sections) {
    items.push({
      kind: "notes",
      title: `${section.import.title} — ${section.heading}`,
      body: section.notes,
      href: "/school/documents",
      subject: section.import.subject?.name ?? null,
    });
  }

  for (const page of pages) {
    const doc = parseNoteDoc(page.body);
    items.push({
      kind: "page",
      title: pageLabel(page.title, doc),
      body: noteText(doc),
      href: "/school/notebook",
      subject: page.subject?.name ?? null,
    });
  }

  for (const card of cards) {
    items.push({
      kind: "card",
      title: card.topic || card.front,
      body: `${card.front}\n${card.back}`,
      href: "/school/flashcards",
      subject: card.subject?.name ?? null,
    });
  }

  for (const entry of log) {
    items.push({
      kind: "confusion",
      title: entry.topic.name,
      body: entry.content,
      subject: entry.topic.subject?.name ?? null,
    });
  }

  return rankMaterial(items, about, limit);
}

/** The same thing, as the block of text a prompt carries. */
export async function studyMaterialBlock(userId: string, query: StudyMaterialQuery): Promise<string> {
  return materialBlock(await findStudyMaterial(userId, query));
}
