import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth/auth";
import { prisma } from "@/lib/db/prisma";
import {
  answerInChat,
  currentChatId,
  openSchoolAITurn,
  SCHOOL_PAGES,
} from "@/lib/school/school-ai-run";

/**
 * The school tutor, answering as it writes.
 *
 * A route rather than a server action, for one reason: an action hands back
 * one value when it is finished, and what was wanted here is the words
 * arriving as they are produced. That is the whole of the difference between
 * this chat and talking to Claude — the same model, the same prompt, the
 * same time spent thinking, but thirty seconds of a blank screen instead of
 * a reply being written in front of you.
 *
 * Everything that decides what is stored still lives in school-ai-run, which
 * the server action calls too. This file is the pipe, not the thinking.
 */

/** Never cached, never prerendered: every call is one person's conversation. */
export const dynamic = "force-dynamic";

/** Long enough for a hard question with tool calls in it. */
export const maxDuration = 300;

type Body = {
  content?: unknown;
  imagePaths?: unknown;
  spoken?: unknown;
  chatId?: unknown;
};

export async function POST(request: Request) {
  /*
   * Who is asking, settled here rather than in the shared module.
   *
   * `requireUserId` redirects, which is right for a page and wrong for a
   * fetch: the browser would follow it and the panel would be handed the
   * login page as if it were an answer. A 401 is something the panel can
   * actually say out loud.
   */
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return new Response("Not signed in", { status: 401 });

  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return new Response("Unreadable request", { status: 400 });
  }

  const content = typeof body.content === "string" ? body.content : "";
  const imagePaths = Array.isArray(body.imagePaths) ? body.imagePaths : [];
  const spoken = body.spoken === true;

  // The conversation, checked against the account. An id alone is never
  // enough to write into one.
  const named =
    typeof body.chatId === "string" && body.chatId
      ? await prisma.schoolAIChat.findFirst({ where: { id: body.chatId, userId }, select: { id: true } })
      : null;
  const chatId = named?.id ?? (await currentChatId(userId));

  const opened = await openSchoolAITurn(userId, chatId, content, imagePaths);
  if (!opened) return Response.json({ empty: true, chatId });

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      /*
       * One JSON object per line.
       *
       * Chosen over Server-Sent Events because nothing here needs reconnects
       * or event ids, and a line of JSON is something the panel can read with
       * six lines of code and no library.
       *
       * Once the reader has gone — the tab was closed, the phone locked — the
       * enqueue throws. That is not a failure worth reporting: the answer is
       * still being generated and will still be written down, which is why
       * closing the tab mid-answer loses nothing.
       */
      let gone = false;
      const write = (event: Record<string, unknown>) => {
        if (gone) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          gone = true;
        }
      };

      write({ type: "start", chatId });
      // The browser drives the reading of a long document, a batch of pages
      // at a time — a server action that long is a request the host gives up
      // on. So the ids go out with the first event, before the answer: the
      // panel can show "reading page 20 of 77" while the tutor is still
      // writing its line about it.
      if (opened.study.length > 0) write({ type: "study", documents: opened.study });
      try {
        await answerInChat(userId, chatId, opened, spoken, (text) => write({ type: "delta", text }));
      } catch (err) {
        // answerInChat turns an AI failure into a stored reply by itself, so
        // reaching here means something underneath it broke — the database,
        // most likely. Say so rather than ending the stream in silence.
        write({
          type: "error",
          message: err instanceof Error ? err.message : "That question didn't get through.",
        });
      }

      /*
       * The tutor can add homework, exams and cards, so the pages that show
       * them are stale the moment it does.
       *
       * Done here, after the answer and before the stream ends, so the panel
       * can reload the moment it sees "done" and find fresh pages behind it.
       */
      for (const page of SCHOOL_PAGES) {
        try {
          revalidatePath(page);
        } catch {
          // Revalidation is a nicety; a stale homework list is not worth
          // failing an answered question over.
        }
      }

      write({ type: "done" });
      if (!gone) controller.close();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      // Proxies that buffer a response would hold the whole answer back and
      // undo the entire point of this route.
      "X-Accel-Buffering": "no",
    },
  });
}
