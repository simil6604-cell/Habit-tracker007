/**
 * Reading the tutor's answer as it is written.
 *
 * The chat used to wait for the whole reply and then show it at once, which
 * is the single reason it felt slower than Claude while doing identical work.
 * The route at /api/school/ai/chat sends one JSON object per line as the
 * words arrive; this reads them.
 *
 * No library and no EventSource: EventSource cannot POST, and a line of JSON
 * needs nothing that a text decoder does not already do.
 */

/** A long document the browser is now expected to drive the reading of. */
export type StreamedStudyDocument = { importId: string; title: string; pageCount: number };

export type SchoolAIStreamEvent =
  | { type: "start"; chatId: string }
  | { type: "study"; documents: StreamedStudyDocument[] }
  | { type: "delta"; text: string }
  | { type: "error"; message: string }
  | { type: "done" };

export type SchoolAIStreamRequest = {
  content: string;
  imagePaths: string[];
  spoken: boolean;
  chatId?: string;
};

/** Where the panel posts. One place, so the route and the caller cannot drift. */
export const SCHOOL_AI_STREAM_PATH = "/api/school/ai/chat";

/**
 * A refusal this app can explain, as opposed to the connection dropping.
 *
 * The difference matters on screen. "You have been signed out" is worth
 * saying in those words; `TypeError: Failed to fetch`, which is what a
 * phone in a lift produces, is not — that one wants the app's own sentence
 * about the question going back in the box. So only the refusals written
 * here carry their wording through to the student.
 */
export class SchoolAIStreamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SchoolAIStreamError";
  }
}

/**
 * Splits a stream of bytes into the whole lines inside it.
 *
 * A chunk off the network is not a line: one delta can arrive in three
 * pieces and three deltas can arrive in one. Anything after the last newline
 * is held back until the rest of it turns up.
 */
export function readNdjsonLines(buffer: string, chunk: string): { lines: string[]; rest: string } {
  const combined = buffer + chunk;
  const parts = combined.split("\n");
  // The tail is whatever came after the final newline — a partial line, or
  // the empty string when the chunk ended cleanly.
  const rest = parts.pop() ?? "";
  return { lines: parts.filter((line) => line.trim() !== ""), rest };
}

function studyDocument(value: unknown): StreamedStudyDocument | null {
  if (!value || typeof value !== "object") return null;
  const { importId, title, pageCount } = value as Record<string, unknown>;
  if (typeof importId !== "string" || !importId) return null;
  return {
    importId,
    title: typeof title === "string" ? title : "Document",
    pageCount: typeof pageCount === "number" ? pageCount : 0,
  };
}

/** One line of the stream, or null if it is not something this app wrote. */
export function parseStreamEvent(line: string): SchoolAIStreamEvent | null {
  try {
    const parsed: unknown = JSON.parse(line);
    if (!parsed || typeof parsed !== "object") return null;
    const { type, text, message, chatId, documents } = parsed as Record<string, unknown>;
    if (type === "delta" && typeof text === "string") return { type: "delta", text };
    if (type === "study") {
      const kept = Array.isArray(documents) ? documents.map(studyDocument).filter(Boolean) : [];
      return kept.length > 0 ? { type: "study", documents: kept as StreamedStudyDocument[] } : null;
    }
    if (type === "done") return { type: "done" };
    if (type === "error") {
      return { type: "error", message: typeof message === "string" ? message : "That question didn't get through." };
    }
    if (type === "start" && typeof chatId === "string") return { type: "start", chatId };
    return null;
  } catch {
    return null;
  }
}

/**
 * Sends a question and calls back with each piece of the answer.
 *
 * Resolves when the answer is complete and written down; the caller then
 * reloads the conversation, because the stored reply is the authoritative
 * one — it carries what the tools actually did, which no amount of streamed
 * text could tell you.
 */
export async function streamSchoolAIMessage(
  request: SchoolAIStreamRequest,
  onDelta: (text: string) => void,
  signal?: AbortSignal
): Promise<{ chatId: string | null; problem: string | null; study: StreamedStudyDocument[] }> {
  const response = await fetch(SCHOOL_AI_STREAM_PATH, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    signal,
  });

  if (!response.ok || !response.body) {
    // A 401 is the one worth naming: a session that quietly expired
    // overnight reads as the app being broken otherwise.
    throw new SchoolAIStreamError(
      response.status === 401
        ? "You've been signed out — sign in again, and your question is still in the box."
        : `The tutor couldn't be reached (${response.status}).`
    );
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let chatId: string | null = null;
  let problem: string | null = null;
  let study: StreamedStudyDocument[] = [];

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    const { lines, rest } = readNdjsonLines(buffer, decoder.decode(value, { stream: true }));
    buffer = rest;
    for (const line of lines) {
      const event = parseStreamEvent(line);
      if (!event) continue;
      if (event.type === "delta") onDelta(event.text);
      else if (event.type === "start") chatId = event.chatId;
      else if (event.type === "study") study = event.documents;
      else if (event.type === "error") problem = event.message;
    }
  }

  return { chatId, problem, study };
}
