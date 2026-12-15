"use server";

import { revalidatePath } from "next/cache";
import { requireUserId } from "@/lib/auth/require-user";
import { prisma } from "@/lib/db/prisma";
import { deleteUploadedImage, saveUploadedDocument, saveUploadedImage } from "@/lib/uploads/save-image";
import { MAX_EDIT_CHARS } from "./school-ai";
import { attachmentKind, MAX_PHOTOS_PER_MESSAGE, ownedUploadPaths, parseImagePaths } from "./school-ai-photos";
import {
  adoptLooseMessages,
  answerInChat,
  currentChatId,
  SCHOOL_AI_HISTORY_LIMIT,
  SCHOOL_PAGES,
  splitChatAttachments,
} from "./school-ai-run";
import { chatLabel, cleanChatTitle } from "./chat-titles";
import { writeImportNotebookPage } from "./document-import-run";
import { lessonBriefFor, openTodaysLesson, type LessonState } from "./lesson-run";

export type SchoolAIMessageEntry = {
  id: string;
  role: "USER" | "ASSISTANT";
  content: string;
  imagePaths: string[];
  createdAt: Date;
};


function toEntry(m: { id: string; role: string; content: string; imagePaths: string | null; createdAt: Date }): SchoolAIMessageEntry {
  return {
    id: m.id,
    role: m.role as "USER" | "ASSISTANT",
    content: m.content,
    imagePaths: parseImagePaths(m.imagePaths),
    createdAt: m.createdAt,
  };
}

/**
 * The conversation, oldest turn first.
 *
 * Fetched newest-first and then reversed, because `orderBy: asc` with a `take`
 * returns the OLDEST 200 rows, not the newest. Past that many messages the
 * chat would have frozen: new replies land in the database and never appear,
 * and nothing about it looks like a bug from the outside.
 *
 * The id breaks a tie on createdAt — two rows written in the same millisecond
 * could otherwise come back with the answer above the question.
 */
export async function getSchoolAIMessages(chatId?: string): Promise<SchoolAIMessageEntry[]> {
  const userId = await requireUserId();
  const messages = await prisma.schoolAIMessage.findMany({
    // The account scope is written here rather than built into a variable:
    // it has to be readable at the call site, by a person and by the test
    // that walks these queries looking for exactly this.
    where: { userId, ...(chatId ? { chatId } : {}) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: SCHOOL_AI_HISTORY_LIMIT,
  });
  return messages.reverse().map(toEntry);
}

export type UploadResult = { paths: string[]; error?: string };

/**
 * Saves a batch of photos and hands back the paths, without sending anything.
 *
 * Upload and ask are deliberately two steps: someone photographing four pages
 * of a question wants to see all four land, and be able to drop the blurry one,
 * before spending a turn on them.
 */
export async function uploadSchoolAIPhotos(formData: FormData): Promise<UploadResult> {
  const userId = await requireUserId();
  const files = formData.getAll("photos").filter((f): f is File => f instanceof File && f.size > 0);
  if (files.length === 0) return { paths: [], error: "Choose at least one photo." };
  if (files.length > MAX_PHOTOS_PER_MESSAGE) {
    return { paths: [], error: `That's ${files.length} photos — send up to ${MAX_PHOTOS_PER_MESSAGE} at a time.` };
  }

  await sweepAbandonedUploads(userId);

  const paths: string[] = [];
  const problems: string[] = [];

  for (const file of files) {
    // An iPhone's default HEIC saves fine but the vision API can't read it, so
    // it would sit in the thread as a photo the tutor silently never saw. Say
    // so at the point where it can still be re-taken.
    const kind = attachmentKind(file.type);
    if (!kind) {
      problems.push(
        `${file.name || "that file"} is ${file.type || "an unknown format"}, which the AI can't read. Send a JPEG, PNG or PDF — on iPhone: Settings → Camera → Formats → Most Compatible, or send a screenshot instead.`
      );
      continue;
    }
    try {
      // A PDF is stored beside the photos and sent as a document block, so a
      // past paper can be asked about as the real pages rather than as a
      // photograph of a screen.
      const path = kind === "document" ? await saveUploadedDocument(file, userId) : await saveUploadedImage(file, userId);
      if (path) {
        // Recorded as staged, which is what later tells this file apart from
        // every other photo sitting in the same directory.
        await prisma.schoolAIUpload.create({
          // The name they chose is kept beside the file, because the file is
          // a UUID: a long PDF becomes a set of notes filed under a title,
          // and "0f3c…b1.pdf" is not one.
          data: { userId, path, filename: (file.name || "").slice(0, 200) || null },
        });
        paths.push(path);
      }
    } catch (err) {
      problems.push(`${file.name || "a file"}: ${err instanceof Error ? err.message : "couldn't be saved"}`);
    }
  }

  return { paths, error: problems.length > 0 ? problems.join(" ") : undefined };
}

/**
 * Drops a photo that was uploaded but not yet sent.
 *
 * The path arrives from the browser, so it is caller-supplied input reaching a
 * delete. Being under this user's own upload directory is not enough to act
 * on: that is equally true of their progress photos and their note photos, and
 * a crafted call would have deleted one of those, leaving the row behind and
 * the picture gone. The staged row is the proof, and it only exists for a file
 * this user uploaded here and has not sent.
 */
export async function discardSchoolAIPhoto(imagePath: string): Promise<void> {
  const userId = await requireUserId();
  const [owned] = ownedUploadPaths([imagePath], userId);
  if (!owned) return;

  const { count } = await prisma.schoolAIUpload.deleteMany({ where: { userId, path: owned } });
  if (count === 0) return;
  await deleteUploadedImage(owned);
}

/** Staged photos older than this were abandoned — the tab was closed, or the question never got asked. */
const STAGED_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Deletes staged photos nobody came back for.
 *
 * Only ever rows in this table, so it can never reach a photo that belongs to
 * something else. Without it every abandoned upload stays on the disk for the
 * life of the deployment, unreachable and unnameable.
 */
async function sweepAbandonedUploads(userId: string): Promise<void> {
  const cutoff = new Date(Date.now() - STAGED_UPLOAD_TTL_MS);
  const stale = await prisma.schoolAIUpload.findMany({ where: { userId, createdAt: { lt: cutoff } } });
  if (stale.length === 0) return;

  await prisma.schoolAIUpload.deleteMany({ where: { id: { in: stale.map((row) => row.id) } } });
  for (const row of stale) await deleteUploadedImage(row.path);
}


/**
 * Fixes a question you have already sent, and asks it again.
 *
 * Everything after it goes. That is not tidiness: the answer below was an
 * answer to the old wording, and the turns after it were a conversation
 * about that answer. Left in place they would be sent back to Claude as
 * though they followed from the new question, and it would be reasoning
 * from a conversation that never happened.
 *
 * Photos stay attached. The usual reason to edit is a typo in the question
 * asked about a photographed worksheet, and making someone take the picture
 * again for a missing letter is not a feature.
 */
export async function editSchoolAIMessage(
  messageId: string,
  content: string
): Promise<SchoolAIMessageEntry[]> {
  const userId = await requireUserId();

  const message = await prisma.schoolAIMessage.findFirst({
    where: { id: messageId, userId },
    select: { id: true, chatId: true, role: true, createdAt: true, imagePaths: true },
  });
  // Only your own, and only your own questions: an edited answer would be
  // this app putting words in Claude's mouth and then reading them back to
  // it as its own.
  if (!message || message.role !== "USER" || !message.chatId) return getSchoolAIMessages();

  const trimmed = content.trim().slice(0, MAX_EDIT_CHARS);
  const photos = parseImagePaths(message.imagePaths);
  if (!trimmed && photos.length === 0) return getSchoolAIMessages(message.chatId);

  // The conversation up to this question, which is what it was asked in the
  // light of. Newest-first then reversed, for the reason getSchoolAIMessages
  // explains.
  const history = (
    await prisma.schoolAIMessage.findMany({
      where: {
        userId,
        chatId: message.chatId,
        OR: [
          { createdAt: { lt: message.createdAt } },
          // Same millisecond: the id breaks the tie the same way the list
          // does, so what is "before" here and there cannot disagree.
          { createdAt: message.createdAt, id: { lt: message.id } },
        ],
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: SCHOOL_AI_HISTORY_LIMIT,
    })
  ).reverse();

  await prisma.schoolAIMessage.updateMany({
    where: { id: message.id, userId },
    data: { content: trimmed || "(sent photos without a question)" },
  });

  await prisma.schoolAIMessage.deleteMany({
    where: {
      userId,
      chatId: message.chatId,
      OR: [
        { createdAt: { gt: message.createdAt } },
        { createdAt: message.createdAt, id: { gt: message.id } },
      ],
    },
  });

  /*
   * A long PDF on the edited message is not read again.
   *
   * It was read the first time the message was sent — the notes and the cards
   * are already in their deck — and fixing a typo in the question is not a
   * reason to spend a second document's worth of reading. It is left off the
   * request for the same reason it was the first time: it does not fit in one.
   */
  const { attach } = await splitChatAttachments(photos);
  await answerInChat(
    userId,
    message.chatId,
    {
      question: trimmed,
      photos,
      attach,
      study: [],
      refused: [],
      // A question edited inside a lesson is still inside that lesson.
      lesson: await lessonBriefFor(userId, message.chatId),
      history,
    },
    false
  );
  for (const page of SCHOOL_PAGES) revalidatePath(page);
  return getSchoolAIMessages(message.chatId);
}

/**
 * Takes one message out of the conversation.
 *
 * The rule is the narrow one, because a chat is a record and deleting more
 * than was asked for is how a record stops being trusted:
 *
 *   - a question goes with the answers that followed it, because an answer
 *     to a question that is no longer there is nonsense on the screen and
 *     worse in the history the tutor is given back
 *   - an answer goes on its own, and the question stays, so a bad answer can
 *     be removed without losing what was asked
 *
 * Anything that came after the next question is untouched: those were other
 * exchanges and they still make sense.
 */
export async function deleteSchoolAIMessage(messageId: string): Promise<SchoolAIMessageEntry[]> {
  const userId = await requireUserId();

  // Only your own: an id on its own is never enough to delete a row.
  const message = await prisma.schoolAIMessage.findFirst({
    where: { id: messageId, userId },
    select: { id: true, chatId: true, role: true, createdAt: true, imagePaths: true },
  });
  if (!message) return getSchoolAIMessages();

  const doomed = [message];
  if (message.role === "USER" && message.chatId) {
    const after = await prisma.schoolAIMessage.findMany({
      where: {
        userId,
        chatId: message.chatId,
        OR: [
          { createdAt: { gt: message.createdAt } },
          // Same millisecond: the id breaks the tie the way the list does.
          { createdAt: message.createdAt, id: { gt: message.id } },
        ],
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, role: true, imagePaths: true, chatId: true, createdAt: true },
    });
    for (const row of after) {
      if (row.role === "USER") break;
      doomed.push(row);
    }
  }

  await prisma.schoolAIMessage.deleteMany({ where: { userId, id: { in: doomed.map((row) => row.id) } } });
  // The photos belonged to those messages and nothing else points at them.
  for (const row of doomed) {
    for (const path of parseImagePaths(row.imagePaths)) await deleteUploadedImage(path);
  }

  revalidatePath("/school/ai");
  return getSchoolAIMessages(message.chatId ?? undefined);
}

export async function clearSchoolAIChat(chatId?: string): Promise<SchoolAIMessageEntry[]> {
  const userId = await requireUserId();
  // Empties the conversation in front of them, not every conversation they
  // have ever had — which is what this used to do, back when there was only
  // one.
  const messages = await prisma.schoolAIMessage.findMany({
    where: { userId, ...(chatId ? { chatId } : {}) },
  });
  await prisma.schoolAIMessage.deleteMany({
    where: { userId, ...(chatId ? { chatId } : {}) },
  });
  // The photos belonged to this conversation and nothing else points at them,
  // so clearing it takes them off the disk too rather than leaving a pile of
  // orphaned files no screen in the app can ever show again.
  for (const message of messages) {
    for (const path of parseImagePaths(message.imagePaths)) {
      await deleteUploadedImage(path);
    }
  }
  revalidatePath("/school/ai");
  return [];
}

export type SchoolAIChatSummary = {
  id: string;
  /** What the student called it, if they did. */
  title: string | null;
  /** What to show: their name, else one made from the first question. */
  label: string;
  messageCount: number;
  updatedAt: Date;
};

export async function listSchoolAIChats(): Promise<SchoolAIChatSummary[]> {
  const userId = await requireUserId();
  await adoptLooseMessages(userId);

  const chats = await prisma.schoolAIChat.findMany({
    where: { userId },
    orderBy: { updatedAt: "desc" },
    take: 50,
    include: {
      _count: { select: { messages: true } },
      // The first question, for a name when there is no typed one.
      messages: { where: { role: "USER" }, orderBy: { createdAt: "asc" }, take: 1, select: { content: true } },
    },
  });

  return chats.map((chat) => ({
    id: chat.id,
    title: chat.title,
    label: chatLabel({ title: chat.title, firstQuestion: chat.messages[0]?.content ?? null }),
    messageCount: chat._count.messages,
    updatedAt: chat.updatedAt,
  }));
}

/**
 * The conversation to open, making one if there is none.
 *
 * An empty conversation is reused rather than added to: pressing "new chat"
 * twice should not leave two blank rows in the list.
 */
export async function currentSchoolAIChatId(): Promise<string> {
  return currentChatId(await requireUserId());
}

export async function createSchoolAIChat(): Promise<{ chats: SchoolAIChatSummary[]; chatId: string }> {
  const userId = await requireUserId();
  const empty = await prisma.schoolAIChat.findFirst({
    where: { userId, messages: { none: {} } },
    orderBy: { updatedAt: "desc" },
  });
  // Already sitting on a blank one — touch it so it is at the top, rather
  // than stacking up empties.
  const chat = empty
    ? await prisma.schoolAIChat.update({ where: { id: empty.id }, data: { updatedAt: new Date() } })
    : await prisma.schoolAIChat.create({ data: { userId } });

  revalidatePath("/school");
  // The id is returned rather than left to be guessed from the top of the
  // list. Both this and the conversation just used are updated "now", and
  // which of them sorts first is not defined — picking the wrong one puts
  // the next question into the chat the student thought they had left.
  return { chats: await listSchoolAIChats(), chatId: chat.id };
}

export async function renameSchoolAIChat(chatId: string, title: string): Promise<SchoolAIChatSummary[]> {
  const userId = await requireUserId();
  // Scoped to the account: an id on its own is never enough to rename a row.
  await prisma.schoolAIChat.updateMany({ where: { id: chatId, userId }, data: { title: cleanChatTitle(title) } });
  revalidatePath("/school");
  return listSchoolAIChats();
}

export async function deleteSchoolAIChat(chatId: string): Promise<SchoolAIChatSummary[]> {
  const userId = await requireUserId();
  const owned = await prisma.schoolAIChat.findFirst({ where: { id: chatId, userId }, select: { id: true } });
  if (owned) {
    // The photos belonged to this conversation and nothing else points at
    // them, so they come off the disk with it.
    const messages = await prisma.schoolAIMessage.findMany({ where: { chatId, userId } });
    for (const message of messages) {
      for (const path of parseImagePaths(message.imagePaths)) await deleteUploadedImage(path);
    }
    await prisma.schoolAIChat.delete({ where: { id: owned.id } });
  }
  revalidatePath("/school");
  return listSchoolAIChats();
}

/**
 * Writes the end of a long document's reading into the conversation it
 * arrived in.
 *
 * The reading itself is driven from the browser, a batch of pages at a time,
 * because it is minutes of requests. This is what closes it off: the notes go
 * into the student's own notebook, and the chat gets a line saying what came
 * out of it — so the thread is still the record of what happened, rather than
 * a question whose answer turned up on three other pages.
 *
 * Called once, at the end of the loop. It writes what it is told to write and
 * does not check whether it has run before: the alternative is a marker
 * column whose only job is to protect against a caller this app does not
 * have, and a duplicate line in a chat is not worth that.
 */
export async function recordChatDocumentRead(chatId: string, importId: string): Promise<SchoolAIMessageEntry[]> {
  const userId = await requireUserId();

  const chat = await prisma.schoolAIChat.findFirst({ where: { id: chatId, userId }, select: { id: true } });
  if (!chat) return getSchoolAIMessages();

  const row = await prisma.documentImport.findFirst({
    where: { id: importId, userId },
    select: {
      id: true,
      title: true,
      pageCount: true,
      nextPage: true,
      status: true,
      problem: true,
      cardCount: true,
      _count: { select: { sections: true } },
    },
  });
  if (!row) return getSchoolAIMessages(chatId);

  // Somewhere they can write on, which is what notes are for. An import whose
  // pages held nothing worth keeping gets no page, and says so below.
  const pageId = await writeImportNotebookPage(userId, row.id);

  /*
   * Three different things to say, not one with zeros in it.
   *
   * "Stopped at page 0 of 77 — 0 sets of notes, 0 new cards" is what the
   * one-shape version produced when nothing could be read at all, and it
   * reads as a broken counter rather than as a reason. No emphasis markers
   * either: the transcript renders bold and lists, and an underscore it does
   * not render is an underscore the student sees.
   */
  const sections = row._count.sections;
  const parts: string[] = [];
  const read = sections > 0 || row.cardCount > 0;

  if (row.status === "DONE") {
    parts.push(`**${row.title}** — read, all ${row.pageCount} pages.`);
  } else if (!read) {
    parts.push(`**${row.title}** — couldn't be read.`);
    if (row.problem) parts.push(row.problem);
    parts.push("", "Nothing was lost. It is on your Documents page, ready to try again.");
  } else {
    parts.push(`**${row.title}** — stopped at page ${row.nextPage} of ${row.pageCount}.`);
    if (row.problem) parts.push(row.problem);
    parts.push("", "What it read up to there is saved. Carry it on from your Documents page.");
  }

  if (read) {
    parts.push(
      "",
      `- ${sections} ${sections === 1 ? "set" : "sets"} of notes${
        pageId ? ", in your notebook and on your Documents page" : ", on your Documents page"
      }`,
      `- ${row.cardCount} ${row.cardCount === 1 ? "new card" : "new cards"} in your deck`
    );
  }

  await prisma.schoolAIMessage.create({
    data: { userId, chatId, role: "ASSISTANT", content: parts.join("\n") },
  });
  await prisma.schoolAIChat.updateMany({ where: { id: chatId, userId }, data: { updatedAt: new Date() } });
  for (const page of SCHOOL_PAGES) revalidatePath(page);
  revalidatePath("/school/notebook");
  revalidatePath("/school/documents");

  return getSchoolAIMessages(chatId);
}

/**
 * Today's lesson: the one topic the app is teaching and testing today.
 *
 * Made on the first look of the day rather than by a schedule — this app has
 * no cron and a student who does not open it on Sunday does not want six
 * lessons waiting on Monday. Null when there is genuinely nothing to teach,
 * which the panel turns into a line about adding a subject.
 */
export async function todaysLesson(): Promise<LessonState | null> {
  return openTodaysLesson(await requireUserId());
}
