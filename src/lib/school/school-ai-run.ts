import "server-only";

import { prisma } from "@/lib/db/prisma";
import { getAIProvider, isRealAIConfigured } from "@/lib/ai/provider";
import { CHAT_EFFORT } from "@/lib/ai/model-config";
import { SPOKEN_BOARD_STYLE } from "@/lib/ai/spoken-mode";
import { speechDirection, writingDirection } from "@/lib/ai/expression";
import type { ProviderDocument, ProviderImage } from "@/lib/ai/anthropic-provider";
import { readUploadedImage } from "@/lib/uploads/save-image";
import { aiFailureMessage } from "@/lib/ai/api-key";
import {
  NO_REAL_AI_MESSAGE,
  buildSchoolAITurns,
  buildSchoolAIMessage,
  buildSchoolAISystemPrompt,
  chatContextTurns,
  type BuiltTurn,
  type SchoolAITurn,
} from "./school-ai";
import {
  isDocumentPath,
  MAX_PHOTOS_PER_MESSAGE,
  ownedUploadPaths,
  visionMediaType,
} from "./school-ai-photos";
import { schoolAITools } from "./ai-tools";
import { ADOPTED_CHAT_TITLE } from "./chat-titles";
import {
  refusedNote,
  splitChatDocuments,
  studyDirection,
  studyNote,
  type ChatDocument,
  type StudyDocument,
} from "./chat-documents";
import { documentTitle, MAX_DOCUMENT_PAGES } from "./document-import";
import { beginImportFromUpload, uploadPageCount } from "./document-import-run";
import { lessonBriefFor } from "./lesson-run";

/**
 * Asking the tutor, and writing down what it said.
 *
 * Out of the "use server" file on purpose. A module marked "use server" may
 * only export async functions, and every one it exports is reachable from the
 * browser by name — so a function that takes a user id as an argument, as
 * this one does, must not live there. Here it is ordinary server code, which
 * both the server action and the streaming route can call while the session
 * check stays where it belongs: at the edge, in the action or the route.
 */

/**
 * How much picture data one question may carry.
 *
 * Twelve photos of a past paper is a normal thing to ask about; twelve
 * ten-megabyte photos is a request the API rejects outright, and a 413 from
 * someone else's server is not an error this app can explain. So the budget
 * is checked here, where we can say which photo pushed it over.
 */
const MAX_IMAGE_BYTES = 18 * 1024 * 1024;

/**
 * And the budget for any single one of them.
 *
 * The API refuses an image over its own per-image limit with a 400, and
 * that is measured on the base64, which is four bytes for every three. A
 * photo that slipped under the total above could still be refused on its
 * own — which is exactly what happened, and what the student saw was "the
 * AI service returned an error (400)".
 *
 * Photos from this app's own chat are shrunk in the browser before they
 * are ever uploaded, so they arrive far under this. This is for the ones
 * that got in before that existed, and for any path that forgets to.
 */
const MAX_ONE_IMAGE_BYTES = 3_500_000;

/**
 * Reads the attachments off the disk, as the two kinds the API takes.
 *
 * The budget is shared between them on purpose: twelve photos and a forty
 * page PDF is one request either way, and the limit that matters is the one
 * on the whole request rather than one per kind.
 */
async function loadAttachments(
  paths: string[],
  budget = MAX_IMAGE_BYTES
): Promise<{ images: ProviderImage[]; documents: ProviderDocument[]; skipped: number; bytes: number }> {
  const images: ProviderImage[] = [];
  const documents: ProviderDocument[] = [];
  let skipped = 0;
  let bytes = 0;

  for (const path of paths) {
    const document = isDocumentPath(path);
    const ext = path.split(".").pop()?.toLowerCase() ?? "";
    const mediaType = document ? null : visionMediaType(`image/${ext === "jpg" ? "jpeg" : ext}`);
    if (!document && !mediaType) {
      skipped += 1;
      continue;
    }
    const buffer = await readUploadedImage(path);
    // Too big on its own, or too big alongside the others. Skipped rather
    // than sent: one oversized photo would have the API refuse the whole
    // question, and then none of the twelve gets looked at.
    if (!buffer || buffer.byteLength > MAX_ONE_IMAGE_BYTES || bytes + buffer.byteLength > budget) {
      skipped += 1;
      continue;
    }
    bytes += buffer.byteLength;
    if (document) documents.push({ base64: buffer.toString("base64"), title: path.split("/").pop() });
    else images.push({ base64: buffer.toString("base64"), mediaType: mediaType! });
  }

  return { images, documents, skipped, bytes };
}

/**
 * The pictures the conversation already holds, read back off the disk.
 *
 * Whatever is left of the request's picture budget after this question's own
 * attachments have taken their share — they come first, because they are
 * what is being asked about. A photo that no longer exists, or that will not
 * fit, is simply left off its turn; `buildSchoolAITurns` has already written
 * the sentence that says so.
 */
async function attachHistoryImages(
  turns: BuiltTurn[],
  budget: number
): Promise<{ role: "user" | "assistant"; content: string; images?: ProviderImage[] }[]> {
  const wanted = new Set(turns.flatMap((turn) => turn.imagePaths));
  const loaded = new Map<string, ProviderImage>();

  if (wanted.size > 0 && budget > 0) {
    let bytes = 0;
    /*
     * Newest first, so that when the budget runs out it is the oldest
     * pictures that drop rather than whichever happened to be read last.
     * The turns themselves stay in order; only the reading is reversed.
     */
    const order = [...turns].reverse().flatMap((turn) => turn.imagePaths);
    for (const path of order) {
      if (loaded.has(path)) continue;
      const ext = path.split(".").pop()?.toLowerCase() ?? "";
      const mediaType = visionMediaType(`image/${ext === "jpg" ? "jpeg" : ext}`);
      if (!mediaType) continue;
      const buffer = await readUploadedImage(path);
      if (!buffer || buffer.byteLength > MAX_ONE_IMAGE_BYTES || bytes + buffer.byteLength > budget) continue;
      bytes += buffer.byteLength;
      loaded.set(path, { base64: buffer.toString("base64"), mediaType });
    }
  }

  return turns.map((turn) => {
    const images = turn.imagePaths
      .map((path) => loaded.get(path))
      .filter((image): image is ProviderImage => Boolean(image));
    return {
      role: turn.role,
      content: turn.content,
      ...(images.length > 0 ? { images } : {}),
    };
  });
}

/**
 * Which of the attached files go into the question itself.
 *
 * Photos always do. A PDF does if it is short enough to be looked at — see
 * chat-documents.ts for why a long one cannot be, and what happens to it
 * instead. Counting pages reads the page tree rather than the pages, so this
 * costs a file read and nothing else.
 */
export async function splitChatAttachments(
  paths: string[]
): Promise<{ attach: string[]; study: { path: string; pages: number }[] }> {
  const documents: ChatDocument[] = [];
  const photos = new Set<string>();

  for (const path of paths) {
    if (!isDocumentPath(path)) {
      photos.add(path);
      continue;
    }
    // Counted once and kept: the caller needs the number too, and a 10MB
    // file read twice for the same answer is a read too many.
    documents.push({ path, pages: await uploadPageCount(path) });
  }

  const split = splitChatDocuments(documents);
  const keep = new Set(split.attach);
  const pages = new Map(documents.map((document) => [document.path, document.pages ?? 0]));

  return {
    // Back into the order they arrived in, so the first thing they attached
    // is the first thing the tutor sees.
    attach: paths.filter((path) => photos.has(path) || keep.has(path)),
    study: split.study.map((path) => ({ path, pages: pages.get(path) ?? 0 })),
  };
}

/** Everything one turn needs, settled before the tutor is asked anything. */
export type OpenedTurn = {
  question: string;
  /** Everything attached to the message, which is what the thread shows. */
  photos: string[];
  /** The subset that goes to the API with this question. */
  attach: string[];
  /** The long documents being read into notes and cards instead. */
  study: StudyDocument[];
  /** And the ones too long even for that, which must not pass in silence. */
  refused: { title: string; pageCount: number }[];
  /**
   * The brief, when this conversation is a lesson rather than a chat.
   *
   * Empty for an ordinary question. A lesson is the same machinery — the
   * streaming, the history, the photos, the tools — with one more thing in
   * the system prompt saying what today's topic is and how to teach it.
   */
  lesson: string;
  history: { role: string; content: string; imagePaths: string | null; failed: boolean }[];
};

/**
 * Asks, and writes the answer down.
 *
 * Pulled out of sending so that editing a question can reuse it: both have
 * to read the conversation up to that point, ask, and store one reply, and
 * two copies of that would drift the moment one of them changed.
 */
export async function answerInChat(
  userId: string,
  chatId: string,
  turn: OpenedTurn,
  spoken: boolean,
  /**
   * Called with each piece of the answer as it arrives.
   *
   * Passed by the streaming route and left out by the server action, which
   * has nowhere to put a half-written sentence. The stored reply is the same
   * either way: this is about when the words appear, not what they are.
   */
  onText?: (chunk: string) => void
): Promise<void> {
  const { history, question, attach, study, refused, lesson } = turn;
  let reply: string;
  /*
   * Whether what we are about to store is an answer or an apology.
   *
   * It decides one thing: whether the next question is asked in the light of
   * it. "The account has run out of credit" is true, belongs on screen, and
   * is not something the tutor said — sent back as context it becomes a
   * tutor who announced it cannot help, which is then the last thing it is
   * on record as saying when the credit is back.
   */
  let failed = false;
  if (!isRealAIConfigured) {
    reply = NO_REAL_AI_MESSAGE;
    failed = true;
  } else {
    // Kept on screen, left out of the conversation — see `failed` above.
    const turns: SchoolAITurn[] = chatContextTurns(history);

    const { images, documents, skipped, bytes } = await loadAttachments(attach);
    // Appended rather than replacing: which syllabus they are on and what is
    // coming up still apply out loud. Only the shape of the answer changes.
    const base = await buildSchoolAISystemPrompt(userId);
    // How much life to put into it, as the student set it in Settings. Last
    // in the prompt, so it is the final word on tone.
    const expression = (
      await prisma.user.findUnique({ where: { id: userId }, select: { aiExpression: true } })
    )?.aiExpression;
    const reading = studyDirection(study);
    const system = [
      base,
      spoken ? SPOKEN_BOARD_STYLE : "",
      spoken ? speechDirection(expression) : writingDirection(expression),
      // The lesson's brief before the note about this one message: it is what
      // the whole conversation is for, and the reading note is about one turn.
      lesson,
      // Last, because it is about this one message rather than about the
      // student, and because a tutor that claims to have read seventy-seven
      // pages it has not seen is worse than one that says nothing.
      reading,
    ]
      .filter(Boolean)
      .join("\n");
    /*
     * Real turns rather than a transcript flattened into one message: this
     * is a conversation, and the API takes one — with the photos still in
     * it, so "the second diagram" four turns later means something.
     */
    const conversation = await attachHistoryImages(
      buildSchoolAITurns(turns),
      Math.max(0, MAX_IMAGE_BYTES - bytes)
    );
    const prompt = buildSchoolAIMessage(
      question || "Have a look at these and tell me what you see.",
      images.length,
      documents.length
    );

    /*
     * The hands.
     *
     * Built here, once per question, closed over the user id that came out
     * of the session at the top of the action — so the tools write to this
     * account and there is no argument through which they could write to
     * another. `done` fills as they run, and goes under the reply, because a
     * tutor that says it added something must be able to show that it did.
     */
    const { tools, done } = schoolAITools(userId);

    try {
      // A spoken reply now carries the board with it — two to four drawings
      // as well as the words. Cut off mid-SVG there is no picture at all,
      // only an unclosed block, so voice gets the same headroom the coach's
      // diagram replies already get.
      reply = await getAIProvider().generate(prompt, {
        system,
        turns: conversation,
        /*
         * Room for the answer, the thinking, AND every tool call on the way.
         *
         * All three come out of this one number. 3,000 was chosen when the
         * tutor had six tools and a short prompt; with eight tools, the
         * timetable and the live plans in front of it, a question like
         * "rebuild all my plans" spent the lot before writing a word and
         * the student was told the AI service could not be reached.
         *
         * Only what is produced is charged, so the headroom is free on an
         * ordinary question. The provider clamps this to what can be sent
         * without streaming and stretches it once if even this runs out.
         */
        maxTokens: spoken ? 16_000 : 12_000,
        /*
         * The fast end of the thinking dial, because this is a
         * conversation. Asked for in one line: it must not sit there
         * thinking for half a minute before it says anything. The jobs
         * worth waiting for — marking a past paper, writing a plan,
         * writing a podcast — are other call sites and keep the default.
         */
        effort: CHAT_EFFORT,
        images,
        documents,
        tools,
        onText,
      });
    } catch (err) {
      reply = aiFailureMessage(err);
      failed = true;
    }

    /*
     * What actually happened, under the answer.
     *
     * Written from this app's own record of the tools that ran, not from
     * what the reply claims — those are different things, and the only one
     * worth showing someone is the first.
     */
    if (done.length > 0) {
      reply = `${reply}\n\n**Done in your app:**\n${done.map((line) => `- ${line}`).join("\n")}`;
    }

    // Never let a photo go unanswered-for in silence: if one couldn't be read
    // or didn't fit, the reply says so rather than quietly covering the rest.
    if (skipped > 0) {
      reply = `_(${skipped} of your ${attach.length} files couldn't be included — too large, or the file is missing. Send ${skipped === 1 ? "it" : "them"} again on their own if ${skipped === 1 ? "it matters" : "they matter"}.)_\n\n${reply}`;
    }
  }

  /*
   * What the app is doing with the long documents, in its own words.
   *
   * Outside the branch above, so it is said whether or not there was a tutor
   * to answer: the reading starts either way, and a document too long even to
   * be read has to be named either way. The tutor was told about these, which
   * is not the same as this having happened.
   */
  const note = studyNote(study);
  if (note) reply = `${reply}\n\n${note}`;
  const refusal = refusedNote(refused, MAX_DOCUMENT_PAGES);
  if (refusal) reply = `${reply}\n\n${refusal}`;

  await prisma.schoolAIMessage.create({ data: { userId, chatId, role: "ASSISTANT", content: reply, failed } });
  // Moves it to the top of the list, which is what "recent" means there.
  await prisma.schoolAIChat.updateMany({ where: { id: chatId, userId }, data: { updatedAt: new Date() } });
}

/**
 * Everything that happens before the tutor is asked anything.
 *
 * The conversation this belongs to, the photos that provably belong to this
 * account, the history as it stood a moment ago, and the student's own
 * message written down — in that order, because the question has to be on
 * the record before the answer can be, and the history has to be read before
 * the question joins it or the tutor is handed its own prompt twice.
 *
 * Shared by the server action and the streaming route so the two cannot
 * drift: they differ only in what they do with the words as they arrive.
 */
export async function openSchoolAITurn(
  userId: string,
  chatId: string,
  content: string,
  imagePaths: string[]
): Promise<OpenedTurn | null> {
  const question = content.trim();
  const photos = ownedUploadPaths(imagePaths, userId).slice(0, MAX_PHOTOS_PER_MESSAGE);
  // A photo on its own is a real question ("what's wrong with this?"), so an
  // empty box is only empty when nothing is attached either.
  if (!question && photos.length === 0) return null;

  /*
   * What is short enough to look at, and what has to be read instead.
   *
   * Decided here rather than when the file was uploaded, because this is the
   * moment it becomes part of a question — and decided before the staged rows
   * go, because those rows carry the name the student gave the file and the
   * notes are filed under it.
   */
  const { attach, study: tooLong } = await splitChatAttachments(photos);
  const names = new Map(
    (
      await prisma.schoolAIUpload.findMany({
        where: { userId, path: { in: photos } },
        select: { path: true, filename: true },
      })
    ).map((row) => [row.path, row.filename])
  );

  /*
   * Started even with no AI connected, on purpose.
   *
   * The first batch then fails with "no AI service is connected", which is
   * written into the chat as a sentence the student can act on. The
   * alternative is a file that arrives, is silently not read, and is never
   * mentioned again — which from their side is indistinguishable from the app
   * ignoring it. The Documents page makes the same choice.
   */
  const study: StudyDocument[] = [];
  const refused: { title: string; pageCount: number }[] = [];
  for (const { path, pages } of tooLong) {
    if (!pages) continue;
    const title = documentTitle(names.get(path) || "Document");
    // Past the reader's own ceiling there is nothing to start, and saying so
    // is the whole job: a file that is neither looked at nor read and never
    // mentioned is a file the app appeared to ignore.
    if (pages > MAX_DOCUMENT_PAGES) {
      refused.push({ title, pageCount: pages });
      continue;
    }
    const started = await beginImportFromUpload(userId, path, names.get(path) ?? null, pages, null);
    if (started) study.push(started);
    else refused.push({ title, pageCount: pages });
  }

  // Newest first then reversed: taken ascending with a `take`, the tutor's
  // context would freeze at the first 200 messages ever sent and never move.
  // Read before the question is written down, because the brief is about the
  // conversation rather than about this turn — and because it is what makes a
  // lesson a lesson rather than an ordinary chat that happens to be about
  // elasticity.
  const lesson = await lessonBriefFor(userId, chatId);

  const history = (
    await prisma.schoolAIMessage.findMany({
      // This conversation only. Without the scope, asking about chemistry
      // here would be answered in the light of last week's maths.
      where: { userId, chatId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: SCHOOL_AI_HISTORY_LIMIT,
    })
  ).reverse();

  await prisma.schoolAIMessage.create({
    data: {
      userId,
      chatId,
      role: "USER",
      content: question || "(sent photos without a question)",
      imagePaths: photos.length > 0 ? JSON.stringify(photos) : null,
    },
  });
  // They belong to the question now, so they are no longer staged — and the
  // sweep must never come back for them.
  if (photos.length > 0) {
    await prisma.schoolAIUpload.deleteMany({ where: { userId, path: { in: photos } } });
  }

  return { question, photos, attach, study, refused, lesson, history };
}

/** How much of the conversation is kept on screen and available to the tutor. */
export const SCHOOL_AI_HISTORY_LIMIT = 200;

/**
 * The pages a tool can change under the student's feet.
 *
 * Homework and exams show on /school, cards on the flashcards page, and the
 * unified tracker on /analytics reads all three. None of them would notice
 * a row written during a chat.
 */
export const SCHOOL_PAGES = ["/school/ai", "/school", "/school/flashcards", "/analytics"];

/**
 * Puts messages that predate conversations into one.
 *
 * This app is deployed by pushing the schema, not by running migrations, so
 * the rows that were already there arrive with no chat attached. Dropping
 * them is unthinkable and a migration step is one more thing to forget, so
 * the first read adopts them — once, into a conversation that says what it
 * is.
 */
export async function adoptLooseMessages(userId: string): Promise<void> {
  const loose = await prisma.schoolAIMessage.count({ where: { userId, chatId: null } });
  if (loose === 0) return;

  const oldest = await prisma.schoolAIMessage.findFirst({
    where: { userId, chatId: null },
    orderBy: { createdAt: "asc" },
    select: { createdAt: true },
  });
  const chat = await prisma.schoolAIChat.create({
    data: { userId, title: ADOPTED_CHAT_TITLE, createdAt: oldest?.createdAt ?? new Date() },
  });
  await prisma.schoolAIMessage.updateMany({ where: { userId, chatId: null }, data: { chatId: chat.id } });
}

/** Every conversation this account has, newest activity first. */

/**
 * The conversation to open, making one if there is none.
 *
 * An empty conversation is reused rather than added to: pressing "new chat"
 * twice should not leave two blank rows in the list.
 */
export async function currentChatId(userId: string): Promise<string> {
  await adoptLooseMessages(userId);
  const newest = await prisma.schoolAIChat.findFirst({ where: { userId }, orderBy: { updatedAt: "desc" } });
  if (newest) return newest.id;
  const created = await prisma.schoolAIChat.create({ data: { userId } });
  return created.id;
}
