/**
 * What happens when a long PDF is dropped into the chat.
 *
 * A past paper is four pages and belongs in the conversation: the tutor looks
 * at it and answers about it. A unit of lesson slides is seventy-seven pages
 * and does not. The API takes at most 100 pages in one request, and every page
 * costs both its text and an image of itself — on every round of a tool loop,
 * and again on the next question, because the conversation carries it. Sent
 * that way a set of slides is refused outright or billed over and over for an
 * answer nobody asked for.
 *
 * So the chat sorts them. Short documents are attached and read as part of the
 * question, the way they always were. A long one is not attached at all: it is
 * handed to the reader that already exists for this — the one on the Documents
 * page, which goes through a document twenty pages at a time and turns each run
 * of pages into notes and flashcards. The chat says that is what it is doing,
 * and the reading carries on in front of the student.
 *
 * Everything here is a rule rather than a request, so it is tested without
 * spending anything.
 */

/** Longer than this and a PDF is read into notes instead of into the answer. */
export const CHAT_DOCUMENT_PAGES = 30;

/**
 * The most pages one question may carry, across all of its PDFs.
 *
 * The API's own ceiling is 100. This sits under it because the conversation
 * also carries whatever came before, and a request refused for being one page
 * over is a question the student has to ask again.
 */
export const MAX_CHAT_ATTACHED_PAGES = 80;

export type ChatDocument = {
  path: string;
  /** How many pages it has, or null when the file would not open as a PDF. */
  pages: number | null;
};

export type DocumentSplit = {
  /** Sent with the question, as pages to look at. */
  attach: string[];
  /** Too long for that: read into notes and cards instead. */
  study: string[];
};

/**
 * Which of the attached PDFs go into the question and which go to the reader.
 *
 * In order, so the first thing attached is the thing most likely to be what
 * the question is about. A file that will not open as a PDF stays attached:
 * it is not this function's job to decide it is broken, and the loader that
 * reads it already says so in a sentence the student can act on.
 */
export function splitChatDocuments(documents: ChatDocument[]): DocumentSplit {
  const attach: string[] = [];
  const study: string[] = [];
  let pages = 0;

  for (const document of documents) {
    const count = typeof document.pages === "number" && document.pages > 0 ? document.pages : null;
    if (count === null) {
      attach.push(document.path);
      continue;
    }
    if (count > CHAT_DOCUMENT_PAGES || pages + count > MAX_CHAT_ATTACHED_PAGES) {
      study.push(document.path);
      continue;
    }
    attach.push(document.path);
    pages += count;
  }

  return { attach, study };
}

export type StudyDocument = { importId: string; title: string; pageCount: number };

/** `"x, y and z"`, because a list of three documents reads as a sentence. */
function list(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/**
 * What the tutor is told about a document it is not being shown.
 *
 * Without this it answers the question as though no file arrived, which from
 * the student's side looks exactly like the file having been ignored. With it
 * the tutor knows the reading is under way and can say something useful about
 * the subject while it runs — but it is told plainly not to claim it has read
 * the pages, because it has not.
 */
export function studyDirection(documents: StudyDocument[]): string {
  if (documents.length === 0) return "";
  const named = list(documents.map((d) => `"${d.title}" (${d.pageCount} pages)`));
  const it = documents.length === 1 ? "it" : "them";
  return [
    `The student attached ${named}, which is too long to read inside a message.`,
    `The app is already reading ${it} in the background, twenty pages at a time, into notes and flashcards —`,
    "that is happening whatever you say, and they can watch it on their Documents page.",
    "",
    `You have NOT seen ${it}. Do not summarise ${it}, quote ${it}, or say what is on any page.`,
    "Say in one line that it is being read, then answer whatever they actually asked.",
    "If they asked nothing beyond sending the file, say one or two useful sentences about the topic",
    "the title names and leave it there.",
  ].join("\n");
}

/**
 * The line for a document too long even for the reader.
 *
 * The one thing that must not happen here is silence. A PDF that is over the
 * import's own ceiling is neither attached nor read, and without a sentence
 * saying so it arrives, is never mentioned, and from the student's side the
 * app simply ignored it.
 */
export function refusedNote(documents: { title: string; pageCount: number }[], limit: number): string {
  if (documents.length === 0) return "";
  const lines = documents.map((d) => `- **${d.title}** — ${d.pageCount} pages`);
  return [
    `**Too long to read${documents.length === 1 ? "" : ", both of these"}:**`,
    ...lines,
    "",
    `${limit} pages is the most one document can be read in. Split it into chapters and send them one at a time.`,
  ].join("\n");
}

/** The line put under the reply, which is this app's own record rather than the tutor's. */
export function studyNote(documents: StudyDocument[]): string {
  if (documents.length === 0) return "";
  const lines = documents.map((d) => `- **${d.title}** — ${d.pageCount} pages`);
  return [
    `**Reading ${documents.length === 1 ? "this" : "these"} into your notes and cards:**`,
    ...lines,
    "",
    "The notes land on your Documents page and in your notebook, the cards go straight into your deck.",
  ].join("\n");
}
