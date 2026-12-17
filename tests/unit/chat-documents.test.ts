import { describe, expect, it } from "vitest";
import {
  CHAT_DOCUMENT_PAGES,
  MAX_CHAT_ATTACHED_PAGES,
  refusedNote,
  splitChatDocuments,
  studyDirection,
  studyNote,
} from "@/lib/school/chat-documents";
import { parseStreamEvent } from "@/lib/school/school-ai-stream";

/**
 * What happens to a PDF dropped into the chat.
 *
 * The rule that matters: a past paper is read in the conversation, a unit of
 * lesson slides is not — it goes to the reader that turns a document into
 * notes and cards. Everything here is about where the line is and what the
 * tutor is told about the side it does not see.
 */

const pdf = (name: string, pages: number | null) => ({ path: `/uploads/u1/${name}.pdf`, pages });

describe("deciding which documents go into the question", () => {
  it("keeps a short document in the conversation", () => {
    const split = splitChatDocuments([pdf("paper", 6)]);
    expect(split.attach).toEqual(["/uploads/u1/paper.pdf"]);
    expect(split.study).toEqual([]);
  });

  it("sends a whole unit of slides to be read instead", () => {
    const split = splitChatDocuments([pdf("unit1", 77)]);
    expect(split.attach).toEqual([]);
    expect(split.study).toEqual(["/uploads/u1/unit1.pdf"]);
  });

  it("draws the line exactly where the constant says", () => {
    expect(splitChatDocuments([pdf("a", CHAT_DOCUMENT_PAGES)]).attach).toHaveLength(1);
    expect(splitChatDocuments([pdf("a", CHAT_DOCUMENT_PAGES + 1)]).study).toHaveLength(1);
  });

  it("takes the first documents and reads the rest, once the request is full", () => {
    // Three short papers that together come to more than one request may hold.
    const split = splitChatDocuments([pdf("a", 30), pdf("b", 30), pdf("c", 30)]);
    expect(split.attach).toEqual(["/uploads/u1/a.pdf", "/uploads/u1/b.pdf"]);
    expect(split.study).toEqual(["/uploads/u1/c.pdf"]);
  });

  it("never attaches more pages than one request may carry", () => {
    const many = Array.from({ length: 10 }, (_, i) => pdf(`p${i}`, 20));
    const split = splitChatDocuments(many);
    // 20 pages each, so the attached ones have to stop at the budget.
    expect(split.attach.length * 20).toBeLessThanOrEqual(MAX_CHAT_ATTACHED_PAGES);
    expect(split.attach.length + split.study.length).toBe(10);
  });

  it("leaves a file it could not count attached, rather than deciding it is broken", () => {
    // The loader that reads it says so in a sentence the student can act on;
    // guessing here would turn an unreadable file into a silent import.
    const split = splitChatDocuments([pdf("scan", null)]);
    expect(split.attach).toEqual(["/uploads/u1/scan.pdf"]);
    expect(split.study).toEqual([]);
  });

  it("keeps the order they were attached in", () => {
    const split = splitChatDocuments([pdf("a", 5), pdf("huge", 300), pdf("b", 5)]);
    expect(split.attach).toEqual(["/uploads/u1/a.pdf", "/uploads/u1/b.pdf"]);
    expect(split.study).toEqual(["/uploads/u1/huge.pdf"]);
  });
});

describe("what the tutor is told about a document it cannot see", () => {
  const one = [{ importId: "i1", title: "Unit 1 Basic economic ideas", pageCount: 77 }];

  it("says nothing at all when there is nothing to say", () => {
    expect(studyDirection([])).toBe("");
    expect(studyNote([])).toBe("");
  });

  it("names it, with its length", () => {
    const direction = studyDirection(one);
    expect(direction).toContain("Unit 1 Basic economic ideas");
    expect(direction).toContain("77 pages");
  });

  it("tells it plainly that it has not read the pages", () => {
    // Without this it writes a confident summary of a document nobody showed
    // it, which is the worst possible answer: wrong and reassuring.
    const direction = studyDirection(one);
    expect(direction).toMatch(/have NOT seen/);
    expect(direction).toMatch(/Do not summarise/);
  });

  it("reads as a sentence with three documents", () => {
    const direction = studyDirection([
      { importId: "a", title: "One", pageCount: 40 },
      { importId: "b", title: "Two", pageCount: 50 },
      { importId: "c", title: "Three", pageCount: 60 },
    ]);
    expect(direction).toContain('"One" (40 pages), "Two" (50 pages) and "Three" (60 pages)');
  });

  it("writes the app's own note about where the notes and cards land", () => {
    const note = studyNote(one);
    expect(note).toContain("Unit 1 Basic economic ideas");
    expect(note).toContain("77 pages");
    expect(note).toMatch(/notebook/);
    expect(note).toMatch(/deck/);
  });
});

describe("a document too long even to be read", () => {
  it("says nothing when there is nothing to say", () => {
    expect(refusedNote([], 400)).toBe("");
  });

  it("names it, its length, the limit, and what to do about it", () => {
    // The thing being prevented is silence: a file that is neither looked at
    // nor read and never mentioned is a file the app appeared to ignore.
    const note = refusedNote([{ title: "Whole textbook", pageCount: 912 }], 400);
    expect(note).toContain("Whole textbook");
    expect(note).toContain("912 pages");
    expect(note).toContain("400 pages is the most");
    expect(note).toMatch(/split it/i);
  });
});

describe("the stream event that hands the reading to the browser", () => {
  it("carries the documents through", () => {
    const event = parseStreamEvent(
      JSON.stringify({ type: "study", documents: [{ importId: "i1", title: "Unit 1", pageCount: 77 }] })
    );
    expect(event).toEqual({ type: "study", documents: [{ importId: "i1", title: "Unit 1", pageCount: 77 }] });
  });

  it("is ignored when it names no document, rather than starting an empty loop", () => {
    expect(parseStreamEvent(JSON.stringify({ type: "study", documents: [] }))).toBeNull();
    expect(parseStreamEvent(JSON.stringify({ type: "study" }))).toBeNull();
  });

  it("drops an entry with no import id and keeps the rest", () => {
    const event = parseStreamEvent(
      JSON.stringify({ type: "study", documents: [{ title: "nameless" }, { importId: "i2" }] })
    );
    expect(event).toEqual({ type: "study", documents: [{ importId: "i2", title: "Document", pageCount: 0 }] });
  });
});
