import "server-only";
import { prisma } from "@/lib/db/prisma";
import { copyUploadedDocument, deleteUploadedImage, readUploadedImage } from "@/lib/uploads/save-image";
import { noteFromSections } from "@/lib/notebook/from-markdown";
import { serializeNoteDoc } from "@/lib/notebook/note-doc";
import { pdfPageCount } from "./pdf-pages";
import { documentTitle, MAX_DOCUMENT_PAGES } from "./document-import";

/**
 * The parts of reading a document that take a user id rather than a session.
 *
 * Not a "use server" module, and that is the whole reason it exists: every
 * export of one of those is an endpoint the browser can call by name, so a
 * function whose first argument is "which account" cannot live in one. These
 * are called by the chat, which has already established who is asking.
 */

export type StartedImport = { importId: string; title: string; pageCount: number };

/**
 * How many pages this upload has, or null if it will not open as a PDF.
 *
 * Counting is free and instant — it reads the page tree, not the pages — so
 * the chat can decide what to do with a file before spending anything on it.
 */
export async function uploadPageCount(uploadPath: string): Promise<number | null> {
  const bytes = await readUploadedImage(uploadPath);
  if (!bytes) return null;
  return pdfPageCount(bytes);
}

/**
 * Hands a PDF the student already uploaded to the reader, without reading it.
 *
 * The row is created and left at page zero, exactly as an upload on the
 * Documents page is: the reading itself is driven a batch at a time from the
 * browser, because a document is minutes of requests and a server action that
 * long is a request the host gives up on halfway.
 */
export async function beginImportFromUpload(
  userId: string,
  uploadPath: string,
  filename: string | null,
  pageCount: number,
  subjectId: string | null
): Promise<StartedImport | null> {
  if (pageCount <= 0 || pageCount > MAX_DOCUMENT_PAGES) return null;

  // Its own copy: deleting the import deletes its file, and the chat message
  // this arrived on keeps its attachment for as long as the thread does.
  const filePath = await copyUploadedDocument(uploadPath, userId);
  if (!filePath) return null;

  const title = documentTitle(filename || "Document");
  try {
    const created = await prisma.documentImport.create({
      data: { userId, title, filePath, pageCount, subjectId },
      select: { id: true },
    });
    return { importId: created.id, title, pageCount };
  } catch {
    // Nothing was written, so nothing should be left on disk either.
    await deleteUploadedImage(filePath);
    return null;
  }
}

/**
 * The notes from a finished import, as a page in the student's own notebook.
 *
 * The Documents page already shows these, read-only, section by section. A
 * notebook page is the same words somewhere they can be written on — which is
 * what notes are for, and what was asked for: send the slides, get notes you
 * can add to in the lesson.
 *
 * Idempotent through `importId`: an import that is finished twice — a retry, a
 * second press of Carry on — updates its page instead of making another.
 */
export async function writeImportNotebookPage(userId: string, importId: string): Promise<string | null> {
  const row = await prisma.documentImport.findFirst({
    where: { id: importId, userId },
    select: {
      id: true,
      title: true,
      subjectId: true,
      notebookPageId: true,
      sections: { orderBy: { fromPage: "asc" }, select: { heading: true, notes: true } },
    },
  });
  if (!row) return null;

  const sections = row.sections.filter((section) => section.notes.trim() !== "");
  if (sections.length === 0) return null;

  const body = serializeNoteDoc(noteFromSections(sections));

  if (row.notebookPageId) {
    const { count } = await prisma.notebookPage.updateMany({
      where: { id: row.notebookPageId, userId },
      data: { body, title: row.title },
    });
    if (count > 0) return row.notebookPageId;
    // The page was deleted by hand since. Writing it again would put back
    // something they threw away, so this stops here.
    return null;
  }

  const page = await prisma.notebookPage.create({
    data: { userId, title: row.title, body, subjectId: row.subjectId },
    select: { id: true },
  });
  await prisma.documentImport.updateMany({
    where: { id: row.id, userId },
    data: { notebookPageId: page.id },
  });
  return page.id;
}
