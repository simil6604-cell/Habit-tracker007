"use server";

import { revalidatePath } from "next/cache";
import { requireUserId } from "@/lib/auth/require-user";
import { prisma } from "@/lib/db/prisma";
import { shelfForNewCard } from "@/lib/library/organise";
import { readUploadedImage, saveUploadedDocument, deleteUploadedImage } from "@/lib/uploads/save-image";
import { getAIProvider, isRealAIConfigured } from "@/lib/ai/provider";
import { aiFailureMessage } from "@/lib/ai/api-key";
import { buildAcademicSystemPrompt } from "@/lib/ai/academic-prompt";
import { pdfPageCount, slicePdfPages } from "./pdf-pages";
import { writeImportNotebookPage } from "./document-import-run";
import {
  MAX_DOCUMENT_PAGES,
  batchPrompt,
  documentTitle,
  importProgress,
  newCards,
  nextBatch,
  parseImportedBatch,
} from "./document-import";

const SCHOOL_PAGES = ["/school", "/school/documents", "/school/flashcards", "/school/notebook"];

export type ImportState = {
  id: string;
  title: string;
  pageCount: number;
  nextPage: number;
  status: string;
  problem: string | null;
  cardCount: number;
  progress: number;
  subjectName: string | null;
  createdAt: Date;
  sections: { id: string; heading: string; notes: string; fromPage: number; toPage: number; cardCount: number }[];
};

function toState(row: {
  id: string;
  title: string;
  pageCount: number;
  nextPage: number;
  status: string;
  problem: string | null;
  cardCount: number;
  createdAt: Date;
  subject: { name: string } | null;
  sections: { id: string; heading: string; notes: string; fromPage: number; toPage: number; cardCount: number }[];
}): ImportState {
  return {
    id: row.id,
    title: row.title,
    pageCount: row.pageCount,
    nextPage: row.nextPage,
    status: row.status,
    problem: row.problem,
    cardCount: row.cardCount,
    progress: importProgress(row.nextPage, row.pageCount),
    subjectName: row.subject?.name ?? null,
    createdAt: row.createdAt,
    sections: row.sections,
  };
}

const WITH_SECTIONS = {
  subject: { select: { name: true } },
  sections: {
    orderBy: { fromPage: "asc" },
    select: { id: true, heading: true, notes: true, fromPage: true, toPage: true, cardCount: true },
  },
} as const;

/** Everything this student has imported, newest first. */
export async function listDocumentImports(): Promise<ImportState[]> {
  const userId = await requireUserId();
  const rows = await prisma.documentImport.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: 20,
    include: WITH_SECTIONS,
  });
  return rows.map(toState);
}

/** One import, or null if it is not this student's. */
export async function getDocumentImport(importId: string): Promise<ImportState | null> {
  const userId = await requireUserId();
  const row = await prisma.documentImport.findFirst({ where: { id: importId, userId }, include: WITH_SECTIONS });
  return row ? toState(row) : null;
}

export type StartResult = { importId?: string; error?: string };

/**
 * Takes the file, counts its pages, and writes down that the reading has not
 * started. It deliberately does not read anything yet: counting pages is free
 * and instant, and an upload that sits there spending money before the
 * student has seen how many pages it found is the wrong order.
 */
export async function startDocumentImport(formData: FormData): Promise<StartResult> {
  const userId = await requireUserId();

  const file = formData.get("document");
  if (!(file instanceof File) || file.size === 0) return { error: "No file arrived — pick a PDF and try again." };

  const subjectId = typeof formData.get("subjectId") === "string" ? String(formData.get("subjectId")) : "";
  const subject = subjectId
    ? await prisma.subject.findFirst({ where: { id: subjectId, userId }, select: { id: true } })
    : null;
  if (subjectId && !subject) return { error: "That subject isn't yours." };

  let filePath: string | null;
  try {
    filePath = await saveUploadedDocument(file, userId);
  } catch (err) {
    return { error: err instanceof Error ? err.message : "That file could not be saved." };
  }
  if (!filePath) return { error: "That file could not be saved." };

  const bytes = await readUploadedImage(filePath);
  const pageCount = bytes ? await pdfPageCount(bytes) : null;
  if (!pageCount) {
    await deleteUploadedImage(filePath);
    return { error: "That file could not be opened as a PDF. If it is a scan, try exporting it again." };
  }
  if (pageCount > MAX_DOCUMENT_PAGES) {
    await deleteUploadedImage(filePath);
    return {
      error: `That document is ${pageCount} pages, and ${MAX_DOCUMENT_PAGES} is the most one import takes. Split it and import the parts.`,
    };
  }

  const title = documentTitle(file.name || "Document");
  const created = await prisma.documentImport.create({
    data: { userId, title, filePath, pageCount, subjectId: subject?.id ?? null },
    select: { id: true },
  });

  for (const page of SCHOOL_PAGES) revalidatePath(page);
  return { importId: created.id };
}

/**
 * Reads the next batch of pages and writes down what they came to.
 *
 * One batch per call, on purpose. A 132-page document is seven requests and
 * several minutes; done in one action it would be one request that the host
 * times out halfway through, with nothing to show and the whole bill spent.
 * Done a batch at a time, the student watches the notes appear, a failure
 * costs one batch rather than all of them, and closing the page stops it
 * rather than wasting it — `nextPage` is where it will carry on from.
 */
export async function continueDocumentImport(importId: string): Promise<ImportState | null> {
  const userId = await requireUserId();
  const row = await prisma.documentImport.findFirst({
    where: { id: importId, userId },
    include: { subject: { select: { id: true, name: true, level: true } } },
  });
  if (!row) return null;

  const batch = nextBatch(row.nextPage, row.pageCount);
  if (!batch) {
    await prisma.documentImport.updateMany({
      where: { id: row.id, userId },
      data: { status: "DONE", problem: null },
    });
    await writeImportNotebookPage(userId, row.id);
    return getDocumentImport(row.id);
  }

  if (!isRealAIConfigured) {
    await prisma.documentImport.updateMany({
      where: { id: row.id, userId },
      data: { status: "FAILED", problem: "No AI service is connected, so there is nothing to read the pages." },
    });
    return getDocumentImport(row.id);
  }

  const bytes = await readUploadedImage(row.filePath);
  const slice = bytes ? await slicePdfPages(bytes, batch.from, batch.to) : null;
  if (!slice) {
    await prisma.documentImport.updateMany({
      where: { id: row.id, userId },
      data: { status: "FAILED", problem: `Pages ${batch.from}–${batch.to} could not be read out of the file.` },
    });
    return getDocumentImport(row.id);
  }

  let reply: string;
  try {
    reply = await getAIProvider().generate(batchPrompt(batch, row.pageCount, row.title), {
      system: buildAcademicSystemPrompt(null, row.subject ? { name: row.subject.name, level: row.subject.level } : null),
      documents: [{ base64: slice.toString("base64"), title: `${row.title} pp.${batch.from}-${batch.to}` }],
      // Notes for twenty pages plus up to sixty cards, and the thinking that
      // goes with them, all come out of this one ceiling.
      maxTokens: 16_000,
    });
  } catch (err) {
    await prisma.documentImport.updateMany({
      where: { id: row.id, userId },
      data: { status: "FAILED", problem: aiFailureMessage(err) },
    });
    return getDocumentImport(row.id);
  }

  const parsed = parseImportedBatch(reply);
  if (!parsed) {
    // Nothing usable, but the pages are paid for and the batches before this
    // one are good: skip past it with a note rather than failing the import.
    await prisma.documentImport.updateMany({
      where: { id: row.id, userId },
      data: {
        nextPage: batch.to,
        status: batch.to >= row.pageCount ? "DONE" : "READING",
        problem: `Nothing readable came back for pages ${batch.from}–${batch.to}.`,
      },
    });
    return getDocumentImport(row.id);
  }

  // Cards the deck already holds are not written twice — a student who
  // imports the same slides again should end up with one card each.
  const existing = await prisma.flashcard.findMany({
    where: { userId, ...(row.subject ? { subjectId: row.subject.id } : {}) },
    select: { front: true },
    take: 2_000,
  });
  const cards = newCards(
    parsed.cards,
    existing.map((card) => card.front)
  );

  const heading = parsed.heading || `Pages ${batch.from}–${batch.to}`;
  const topic = heading.slice(0, 120);
  // Asked only when there is a card to file, or an import with nothing new in
  // it would leave an empty folder behind.
  const shelf = cards.length > 0 ? await shelfForNewCard(userId, row.subject?.id, topic) : {};
  for (const card of cards) {
    await prisma.flashcard.create({
      data: {
        userId,
        subjectId: row.subject?.id ?? null,
        topic,
        front: card.front,
        back: card.back,
        ...shelf,
      },
    });
  }

  await prisma.documentImportSection.create({
    data: {
      importId: row.id,
      heading,
      notes: parsed.notes,
      fromPage: batch.from,
      toPage: batch.to,
      cardCount: cards.length,
    },
  });

  const done = batch.to >= row.pageCount;
  await prisma.documentImport.update({
    where: { id: row.id },
    data: {
      nextPage: batch.to,
      status: done ? "DONE" : "READING",
      problem: null,
      cardCount: { increment: cards.length },
    },
  });

  // Finished reading means the notes exist in full, so they go where notes
  // are written: a page of their own in the notebook, which they can then add
  // to in the lesson. The Documents page keeps its own read-only copy.
  if (done) await writeImportNotebookPage(userId, row.id);

  for (const page of SCHOOL_PAGES) revalidatePath(page);
  return getDocumentImport(row.id);
}

/** Throws the import away. The cards it made stay — they are in the deck now. */
export async function deleteDocumentImport(importId: string): Promise<ImportState[]> {
  const userId = await requireUserId();
  const row = await prisma.documentImport.findFirst({
    where: { id: importId, userId },
    select: { id: true, filePath: true },
  });
  if (row) {
    await deleteUploadedImage(row.filePath);
    await prisma.documentImport.deleteMany({ where: { id: row.id, userId } });
  }
  for (const page of SCHOOL_PAGES) revalidatePath(page);
  return listDocumentImports();
}
