"use server";

import { revalidatePath } from "next/cache";
import { requireUserId } from "@/lib/auth/require-user";
import { prisma } from "@/lib/db/prisma";
import {
  cleanPageTitle,
  emptyNote,
  MAX_BLOCKS,
  notePreview,
  pageLabel,
  parseNoteDoc,
  serializeNoteDoc,
  type NoteDoc,
} from "./note-doc";
import { parseStrokes, serializeStrokes, type Stroke } from "./strokes";

/**
 * The student's own notebook.
 *
 * Nothing here is written by the AI and nothing here is sent anywhere: this
 * is the page you write on in a lesson. What that means for these actions is
 * that the stored value is never trusted on the way in either — a block
 * document and a set of strokes both go through their cleaner before they
 * reach the database, so a request built by hand can add neither a block
 * type this app does not render nor a colour it did not offer.
 */

export type NotebookPageSummary = {
  id: string;
  title: string | null;
  /** What to show in the list: their name for it, else its first line. */
  label: string;
  preview: string;
  subjectId: string | null;
  updatedAt: Date;
};

export type NotebookPageDetail = {
  id: string;
  title: string | null;
  doc: NoteDoc;
  strokes: Stroke[];
  subjectId: string | null;
  updatedAt: Date;
};

/** Enough pages for a school year; past this the list is the thing that needs fixing. */
const MAX_PAGES = 500;

function toSummary(row: {
  id: string;
  title: string | null;
  body: string;
  subjectId: string | null;
  updatedAt: Date;
}): NotebookPageSummary {
  const doc = parseNoteDoc(row.body);
  return {
    id: row.id,
    title: row.title,
    label: pageLabel(row.title, doc),
    preview: notePreview(doc),
    subjectId: row.subjectId,
    updatedAt: row.updatedAt,
  };
}

export async function listNotebookPages(): Promise<NotebookPageSummary[]> {
  const userId = await requireUserId();
  const rows = await prisma.notebookPage.findMany({
    where: { userId },
    orderBy: { updatedAt: "desc" },
    take: MAX_PAGES,
    select: { id: true, title: true, body: true, subjectId: true, updatedAt: true },
  });
  return rows.map(toSummary);
}

/**
 * One page, or null.
 *
 * Scoped to the account rather than fetched by id and checked afterwards:
 * an id on its own is never enough to read a row in this app.
 */
export async function getNotebookPage(pageId: string): Promise<NotebookPageDetail | null> {
  const userId = await requireUserId();
  const row = await prisma.notebookPage.findFirst({
    where: { id: pageId, userId },
    select: { id: true, title: true, body: true, strokes: true, subjectId: true, updatedAt: true },
  });
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    doc: parseNoteDoc(row.body),
    strokes: parseStrokes(row.strokes),
    subjectId: row.subjectId,
    updatedAt: row.updatedAt,
  };
}

/**
 * Opens the notebook, making a page if it is the first time.
 *
 * A blank page is reused rather than added to, so pressing "new page" twice
 * does not leave two empty rows in the list — the same rule the AI chats
 * follow next door.
 */
export async function openNotebook(): Promise<{ pages: NotebookPageSummary[]; pageId: string }> {
  const userId = await requireUserId();
  const newest = await prisma.notebookPage.findFirst({
    where: { userId },
    orderBy: { updatedAt: "desc" },
    select: { id: true },
  });
  const pageId =
    newest?.id ?? (await prisma.notebookPage.create({ data: { userId, body: serializeNoteDoc(emptyNote()) } })).id;
  return { pages: await listNotebookPages(), pageId };
}

export async function createNotebookPage(subjectId?: string): Promise<{ pages: NotebookPageSummary[]; pageId: string }> {
  const userId = await requireUserId();
  // Their subject, or none. A subject id from the browser is as
  // caller-supplied as any other, so it is checked before it is stored.
  const subject = subjectId
    ? await prisma.subject.findFirst({ where: { id: subjectId, userId }, select: { id: true } })
    : null;

  const blank = await prisma.notebookPage.findFirst({
    where: { userId, body: { in: ["", serializeNoteDoc(emptyNote())] }, title: null },
    orderBy: { updatedAt: "desc" },
    select: { id: true },
  });

  const page = blank
    ? await prisma.notebookPage.update({
        where: { id: blank.id },
        data: { updatedAt: new Date(), subjectId: subject?.id ?? null },
      })
    : await prisma.notebookPage.create({
        data: { userId, body: serializeNoteDoc(emptyNote()), subjectId: subject?.id ?? null },
      });

  revalidatePath("/school/notebook");
  return { pages: await listNotebookPages(), pageId: page.id };
}

/**
 * Saves what is on the page.
 *
 * Called on a timer while they type, so it has to be cheap and it has to be
 * safe to call with the same content twice. Both the document and the
 * strokes are re-cleaned here rather than being taken as sent.
 */
export async function saveNotebookPage(
  pageId: string,
  doc: NoteDoc,
  strokes: Stroke[],
  title: string | null
): Promise<{ savedAt: Date } | null> {
  const userId = await requireUserId();
  const cleanedDoc = parseNoteDoc(JSON.stringify(doc));
  if (cleanedDoc.blocks.length > MAX_BLOCKS) cleanedDoc.blocks.length = MAX_BLOCKS;

  // Scoped to the account: updateMany with the owner in the filter, so an id
  // belonging to somebody else matches nothing rather than being written.
  const { count } = await prisma.notebookPage.updateMany({
    where: { id: pageId, userId },
    data: {
      body: serializeNoteDoc(cleanedDoc),
      strokes: serializeStrokes(strokes),
      title: title === null ? null : cleanPageTitle(title) || null,
    },
  });
  if (count === 0) return null;

  return { savedAt: new Date() };
}

export async function renameNotebookPage(pageId: string, title: string): Promise<NotebookPageSummary[]> {
  const userId = await requireUserId();
  await prisma.notebookPage.updateMany({
    where: { id: pageId, userId },
    data: { title: cleanPageTitle(title) || null },
  });
  revalidatePath("/school/notebook");
  return listNotebookPages();
}

export async function setNotebookPageSubject(pageId: string, subjectId: string | null): Promise<NotebookPageSummary[]> {
  const userId = await requireUserId();
  const subject = subjectId
    ? await prisma.subject.findFirst({ where: { id: subjectId, userId }, select: { id: true } })
    : null;
  await prisma.notebookPage.updateMany({
    where: { id: pageId, userId },
    data: { subjectId: subject?.id ?? null },
  });
  revalidatePath("/school/notebook");
  return listNotebookPages();
}

export async function deleteNotebookPage(pageId: string): Promise<NotebookPageSummary[]> {
  const userId = await requireUserId();
  await prisma.notebookPage.deleteMany({ where: { id: pageId, userId } });
  revalidatePath("/school/notebook");
  return listNotebookPages();
}
