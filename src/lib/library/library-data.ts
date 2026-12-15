import { prisma } from "@/lib/db/prisma";
import { preview, type LibraryItem } from "./library";
import { notePreview, pageLabel, parseNoteDoc } from "@/lib/notebook/note-doc";

/**
 * Everything this account has made, as one flat list.
 *
 * Five tables, one shape. Each row keeps a link back to the page that owns it,
 * so the library is a way of finding things rather than a second place they
 * live — opening a flashcard still takes you to the flashcards page.
 *
 * The preview text is cut here rather than in CSS: a transcript can be tens of
 * thousands of characters, and sending all of it to the browser to show two
 * lines is a page that takes a second to load for no visible reason.
 */

export type LibrarySectionRow = { id: string; name: string; count: number };
export type LibraryFolderRow = { id: string; name: string; count: number; sections: LibrarySectionRow[] };

export async function getLibrary(userId: string): Promise<{ items: LibraryItem[]; folders: LibraryFolderRow[] }> {
  const [flashcards, notePhotos, recordings, written, notebookPages, folders] = await Promise.all([
    prisma.flashcard.findMany({
      where: { userId },
      select: { id: true, front: true, back: true, topic: true, createdAt: true, folderId: true, sectionId: true, subject: { select: { name: true } } },
    }),
    prisma.notePhoto.findMany({
      where: { userId },
      select: { id: true, summary: true, createdAt: true, folderId: true, sectionId: true, topic: { select: { id: true, name: true, subjectId: true } } },
    }),
    prisma.classRecording.findMany({
      where: { userId },
      select: {
        id: true,
        summary: true,
        transcript: true,
        createdAt: true,
        folderId: true,
        sectionId: true,
        topic: { select: { id: true, name: true, subjectId: true } },
        // A lesson recorded from the school AI has a subject at most, and
        // often not even that.
        subject: { select: { id: true, name: true } },
      },
    }),
    prisma.learningLogEntry.findMany({
      where: { userId },
      select: { id: true, type: true, content: true, createdAt: true, folderId: true, sectionId: true, topic: { select: { id: true, name: true, subjectId: true } } },
    }),
    prisma.notebookPage.findMany({
      where: { userId },
      select: { id: true, title: true, body: true, createdAt: true, folderId: true, sectionId: true, subject: { select: { name: true } } },
    }),
    prisma.libraryFolder.findMany({
      where: { userId },
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        // The dividers inside the folder, in the order they were made.
        sections: { orderBy: [{ order: "asc" }, { name: "asc" }], select: { id: true, name: true } },
      },
    }),
  ]);

  const items: LibraryItem[] = [
    ...flashcards.map((card): LibraryItem => ({
      id: `flashcard-${card.id}`,
      type: "FLASHCARD",
      kind: "Flashcard",
      title: preview(card.front),
      detail: preview(card.back),
      context: card.subject?.name ?? card.topic ?? null,
      createdAt: card.createdAt,
      href: "/school/flashcards",
      folderId: card.folderId,
      sectionId: card.sectionId,
    })),
    ...notePhotos.map((note): LibraryItem => ({
      id: `note-${note.id}`,
      type: "NOTE",
      kind: "Photo of notes",
      title: preview(note.summary) || `Notes on ${note.topic.name}`,
      detail: "",
      context: note.topic.name,
      createdAt: note.createdAt,
      href: `/school/subjects/${note.topic.subjectId}`,
      folderId: note.folderId,
      sectionId: note.sectionId,
    })),
    ...written.map((entry): LibraryItem => ({
      id: `log-${entry.id}`,
      type: "NOTE",
      kind:
        entry.type === "CONFUSED" ? "Didn't get this" : entry.type === "QUESTION" ? "Question" : "Understood",
      title: preview(entry.content),
      detail: "",
      context: entry.topic.name,
      createdAt: entry.createdAt,
      href: `/school/subjects/${entry.topic.subjectId}`,
      folderId: entry.folderId,
      sectionId: entry.sectionId,
    })),
    ...recordings.map((rec): LibraryItem => ({
      id: `recording-${rec.id}`,
      type: "RECORDING",
      kind: "Class recording",
      title: preview(rec.summary) || `Recording from ${rec.topic?.name ?? rec.subject?.name ?? "a lesson"}`,
      detail: preview(rec.transcript),
      // A lesson recorded from the school AI has no topic, and may have no
      // subject either — it is still a recording and still belongs in here.
      context: rec.topic?.name ?? rec.subject?.name ?? "Lesson",
      createdAt: rec.createdAt,
      href: rec.topic ? `/school/subjects/${rec.topic.subjectId}` : "/school#school-ai",
      folderId: rec.folderId,
      sectionId: rec.sectionId,
    })),
    ...notebookPages.map((page): LibraryItem => {
      const doc = parseNoteDoc(page.body);
      return {
        id: `page-${page.id}`,
        type: "PAGE",
        kind: "Notebook page",
        title: pageLabel(page.title, doc),
        detail: notePreview(doc),
        context: page.subject?.name ?? null,
        createdAt: page.createdAt,
        href: "/school/notebook",
        folderId: page.folderId,
        sectionId: page.sectionId,
      };
    }),
  ];

  const counts = new Map<string, number>();
  const sectionCounts = new Map<string, number>();
  for (const item of items) {
    if (item.folderId) counts.set(item.folderId, (counts.get(item.folderId) ?? 0) + 1);
    if (item.sectionId) sectionCounts.set(item.sectionId, (sectionCounts.get(item.sectionId) ?? 0) + 1);
  }

  return {
    items,
    folders: folders.map((folder) => ({
      ...folder,
      count: counts.get(folder.id) ?? 0,
      sections: folder.sections.map((section) => ({ ...section, count: sectionCounts.get(section.id) ?? 0 })),
    })),
  };
}

/** Just the size of the library, for the count beside it in the sidebar. */
export async function countLibrary(userId: string): Promise<number> {
  const [flashcards, notePhotos, recordings, written, pages] = await Promise.all([
    prisma.flashcard.count({ where: { userId } }),
    prisma.notePhoto.count({ where: { userId } }),
    prisma.classRecording.count({ where: { userId } }),
    prisma.learningLogEntry.count({ where: { userId } }),
    prisma.notebookPage.count({ where: { userId } }),
  ]);
  return flashcards + notePhotos + recordings + written + pages;
}
