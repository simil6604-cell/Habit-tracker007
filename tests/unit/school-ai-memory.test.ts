import { describe, expect, it } from "vitest";
import {
  buildSchoolAITurns,
  chatContextTurns,
  HISTORY_TURNS,
  REMEMBERED_IMAGES,
  rememberedImages,
  type SchoolAITurn,
  type StoredChatMessage,
} from "@/lib/school/school-ai";
import { parseStreamEvent, readNdjsonLines } from "@/lib/school/school-ai-stream";

/**
 * What the tutor can still see of the conversation it is in.
 *
 * Two things were missing and both were reported as the same complaint —
 * that it forgets. Sixteen turns of history, so an afternoon's chat lost its
 * own morning; and photos that were named rather than re-sent, so "the
 * diagram in the second one" was asked of a model that had never seen it.
 */

function stored(
  role: "USER" | "ASSISTANT",
  content: string,
  paths: string[] = []
): StoredChatMessage {
  return {
    role,
    content,
    imagePaths: paths.length > 0 ? JSON.stringify(paths) : null,
    failed: false,
  };
}

function turn(role: "USER" | "ASSISTANT", content: string, imagePaths: string[] = [], documentCount = 0): SchoolAITurn {
  return { role, content, imagePaths, documentCount };
}

describe("how much of the conversation is replayed", () => {
  it("is the whole of what the page keeps, not a window inside it", () => {
    // 16 was eight questions and eight answers. The page holds 200 messages
    // and the tutor should see every one of them it is allowed to.
    expect(HISTORY_TURNS).toBeGreaterThanOrEqual(200);
  });

  it("replays a long conversation from its first turn", () => {
    const history: StoredChatMessage[] = Array.from({ length: 60 }, (_, i) =>
      stored(i % 2 === 0 ? "USER" : "ASSISTANT", `turn ${i}`)
    );
    const sent = buildSchoolAITurns(chatContextTurns(history));
    expect(sent[0].content).toBe("turn 0");
    expect(sent.at(-1)?.content).toBe("turn 59");
  });
});

describe("which pictures go back with the conversation", () => {
  it("splits what was attached into pictures and PDFs", () => {
    const [only] = chatContextTurns([
      stored("USER", "Mark this", ["/uploads/u/a.jpg", "/uploads/u/paper.pdf", "/uploads/u/b.png"]),
    ]);
    expect(only.imagePaths).toEqual(["/uploads/u/a.jpg", "/uploads/u/b.png"]);
    // A PDF re-sent costs its pages, and one request may hold a hundred in
    // total — three past papers would refuse the next question outright.
    expect(only.documentCount).toBe(1);
  });

  it("keeps the newest pictures when there are more than the budget", () => {
    const turns = Array.from({ length: 5 }, (_, i) =>
      turn("USER", `question ${i}`, [`/uploads/u/${i}-a.jpg`, `/uploads/u/${i}-b.jpg`, `/uploads/u/${i}-c.jpg`])
    );
    const kept = rememberedImages(turns, 4);
    expect(kept.size).toBe(4);
    // From the last turn and then the one before it, not from the first.
    expect([...kept]).toEqual(["/uploads/u/4-a.jpg", "/uploads/u/4-b.jpg", "/uploads/u/4-c.jpg", "/uploads/u/3-a.jpg"]);
  });

  it("keeps every picture when the conversation has fewer than the budget", () => {
    const kept = rememberedImages([turn("USER", "one", ["/uploads/u/a.jpg"])]);
    expect(kept).toEqual(new Set(["/uploads/u/a.jpg"]));
  });

  it("has a budget big enough for one whole message of photos", () => {
    expect(REMEMBERED_IMAGES).toBeGreaterThanOrEqual(12);
  });
});

describe("what a replayed turn says about its attachments", () => {
  it("says nothing about a picture that is attached — it is right there", () => {
    const [only] = buildSchoolAITurns([turn("USER", "What's wrong here?", ["/uploads/u/a.jpg"])]);
    expect(only.content).toBe("What's wrong here?");
    expect(only.imagePaths).toEqual(["/uploads/u/a.jpg"]);
  });

  it("says so about one too far back to re-send", () => {
    const [only] = buildSchoolAITurns([turn("USER", "What's wrong here?", ["/uploads/u/a.jpg"])], new Set());
    expect(only.imagePaths).toEqual([]);
    expect(only.content).toContain("1 earlier photo");
    expect(only.content).toContain("no longer attached");
    expect(only.content).toContain("What's wrong here?");
  });

  it("names a PDF rather than carrying it", () => {
    const [only] = buildSchoolAITurns([turn("USER", "Mark me against this", [], 2)]);
    expect(only.content).toContain("2 PDFs");
    expect(only.content).toContain("not re-attached");
  });

  it("keeps a photo-only message, which has no words of its own", () => {
    // "(sent photos without a question)" is stored for these, but a turn
    // whose text was emptied must not take its picture down with it.
    const sent = buildSchoolAITurns([turn("USER", "", ["/uploads/u/a.jpg"])]);
    expect(sent).toHaveLength(1);
    expect(sent[0].imagePaths).toEqual(["/uploads/u/a.jpg"]);
  });

  it("still refuses to let two turns of the same role stand next to each other", () => {
    // The API refuses the whole request if the roles do not alternate, and
    // carrying pictures must not reintroduce that.
    const sent = buildSchoolAITurns([
      turn("USER", "First", ["/uploads/u/a.jpg"]),
      turn("USER", "Second", ["/uploads/u/b.jpg"]),
    ]);
    expect(sent).toHaveLength(1);
    expect(sent[0].imagePaths).toEqual(["/uploads/u/a.jpg", "/uploads/u/b.jpg"]);
  });
});

/**
 * Reading the answer off the wire.
 *
 * A chunk off the network is not a line: one piece of the reply can arrive
 * in three packets and three can arrive in one.
 */
describe("reading the streamed answer", () => {
  it("holds back a line that has not finished arriving", () => {
    const first = readNdjsonLines("", '{"type":"delta","te');
    expect(first.lines).toEqual([]);
    const second = readNdjsonLines(first.rest, 'xt":"Os"}\n');
    expect(second.lines).toEqual(['{"type":"delta","text":"Os"}']);
    expect(second.rest).toBe("");
  });

  it("splits several events that arrived together", () => {
    const { lines } = readNdjsonLines("", '{"type":"delta","text":"a"}\n{"type":"done"}\n');
    expect(lines).toHaveLength(2);
  });

  it("reads each kind of event, and ignores anything else", () => {
    expect(parseStreamEvent('{"type":"delta","text":"Os"}')).toEqual({ type: "delta", text: "Os" });
    expect(parseStreamEvent('{"type":"done"}')).toEqual({ type: "done" });
    expect(parseStreamEvent('{"type":"start","chatId":"c1"}')).toEqual({ type: "start", chatId: "c1" });
    expect(parseStreamEvent('{"type":"error","message":"nope"}')).toEqual({ type: "error", message: "nope" });
    expect(parseStreamEvent("not json")).toBeNull();
    expect(parseStreamEvent('{"type":"delta"}')).toBeNull();
    expect(parseStreamEvent("null")).toBeNull();
  });
});
