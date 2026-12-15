import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PDFDocument, StandardFonts } from "pdf-lib";

/**
 * The whole chain, end to end, with only Claude replaced.
 *
 * The pure rules are tested next door; what is left is the part that can
 * only go wrong when the pieces are joined: that a 132-page document really
 * is cut into seven requests, that each request carries twenty real pages
 * and not the whole file, that the cursor survives between calls, that cards
 * reach the deck once each, and that a batch which fails leaves the batches
 * before it standing.
 *
 * The document is built here rather than checked in, so the test owns its
 * own input and says what is in it. Prisma is a store in memory: what is
 * being proved is this pipeline's own behaviour, not that a database can
 * insert a row.
 */

type Row = Record<string, unknown>;

/** The store is untyped on purpose; these keep the reads honest anyway. */
const num = (value: unknown): number => (typeof value === "number" ? value : 0);
const str = (value: unknown): string => (typeof value === "string" ? value : "");

const db = {
  documentImport: [] as Row[],
  documentImportSection: [] as Row[],
  flashcard: [] as Row[],
  notebookPage: [] as Row[],
};

let nextId = 0;
const id = (prefix: string) => `${prefix}-${(nextId += 1)}`;

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, value]) => row[key] === value);
}

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/require-user", () => ({ requireUserId: vi.fn(async () => "student-1") }));
vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    subject: { findFirst: vi.fn(async () => null) },
    documentImport: {
      create: vi.fn(async ({ data }: { data: Row }) => {
        const row = { id: id("imp"), nextPage: 0, status: "READING", problem: null, cardCount: 0, createdAt: new Date(), subjectId: null, ...data };
        db.documentImport.push(row);
        return row;
      }),
      findFirst: vi.fn(async ({ where }: { where: Row }) => {
        const row = db.documentImport.find((r) => matches(r, where));
        if (!row) return null;
        return {
          ...row,
          subject: null,
          sections: db.documentImportSection
            .filter((s) => s.importId === row.id)
            .sort((a, b) => num(a.fromPage) - num(b.fromPage)),
        };
      }),
      findMany: vi.fn(async () => []),
      updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
        for (const row of db.documentImport.filter((r) => matches(r, where))) Object.assign(row, data);
        return { count: 1 };
      }),
      update: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
        const row = db.documentImport.find((r) => r.id === where.id)!;
        for (const [key, value] of Object.entries(data)) {
          if (value && typeof value === "object" && "increment" in value) {
            row[key] = num(row[key]) + num((value as Row).increment);
          } else {
            row[key] = value;
          }
        }
        return row;
      }),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    documentImportSection: {
      create: vi.fn(async ({ data }: { data: Row }) => {
        const row = { id: id("sec"), createdAt: new Date(), ...data };
        db.documentImportSection.push(row);
        return row;
      }),
    },
    flashcard: {
      findMany: vi.fn(async ({ where }: { where: Row }) =>
        db.flashcard.filter((r) => matches(r, where)).map((r) => ({ front: str(r.front) }))
      ),
      create: vi.fn(async ({ data }: { data: Row }) => {
        const row = { id: id("card"), ...data };
        db.flashcard.push(row);
        return row;
      }),
    },
    // A finished document writes its notes into the student's own notebook,
    // so that is part of this chain now.
    notebookPage: {
      create: vi.fn(async ({ data }: { data: Row }) => {
        const row = { id: id("page"), ...data };
        db.notebookPage.push(row);
        return row;
      }),
      updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
        const rows = db.notebookPage.filter((r) => matches(r, where));
        for (const row of rows) Object.assign(row, data);
        return { count: rows.length };
      }),
    },
  },
}));

/** The file the student handed over: one term and one definition per page. */
async function makeDeck(pages: number): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let page = 1; page <= pages; page += 1) {
    const sheet = pdf.addPage([600, 400]);
    sheet.drawText(`Term ${page}`, { x: 40, y: 300, size: 28, font });
    sheet.drawText(`The definition of term ${page}.`, { x: 40, y: 200, size: 14, font });
  }
  return Buffer.from(await pdf.save());
}

let deck: Buffer;
vi.mock("@/lib/uploads/save-image", () => ({
  readUploadedImage: vi.fn(async () => deck),
  saveUploadedDocument: vi.fn(async () => "/uploads/student-1/deck.pdf"),
  copyUploadedDocument: vi.fn(async () => "/uploads/student-1/copy.pdf"),
  deleteUploadedImage: vi.fn(async () => {}),
}));

/** Every request the app made, with the document it carried decoded. */
type Captured = { pages: number; prompt: string };
let captured: Captured[] = [];
let replies: (string | { status: number; message: string })[] = [];
let server: Server;
let baseUrl = "";

/** The answer a batch of pages is supposed to come back with. */
function batchAnswer(firstTerm: number, count: number): string {
  return JSON.stringify({
    heading: `Terms ${firstTerm}–${firstTerm + count - 1}`,
    notes: `## Terms ${firstTerm}–${firstTerm + count - 1}\nWhat these pages define.`,
    cards: Array.from({ length: count }, (_, i) => ({
      front: `Term ${firstTerm + i}`,
      back: `The definition of term ${firstTerm + i}.`,
    })),
  });
}

beforeAll(async () => {
  deck = await makeDeck(132);
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", async () => {
      const body = raw ? JSON.parse(raw) : {};
      const blocks: Row[] = body.messages?.[0]?.content ?? [];
      const document = blocks.find((block) => block.type === "document");
      const text = blocks.find((block) => block.type === "text");
      const data = str((document?.source as Row | undefined)?.data);
      let pages = 0;
      if (data) {
        const loaded = await PDFDocument.load(Buffer.from(data, "base64"));
        pages = loaded.getPageCount();
      }
      captured.push({ pages, prompt: str(text?.text) });

      const next = replies.shift();
      if (next && typeof next !== "string") {
        res.writeHead(next.status, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: next.message } }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: "claude-opus-5-5",
          content: [{ type: "text", text: next ?? "{}" }],
          stop_reason: "end_turn",
          usage: { input_tokens: 10, output_tokens: 10 },
        })
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.ANTHROPIC_BASE_URL = baseUrl;
  process.env.ANTHROPIC_API_KEY = `sk-ant-api03-${"k".repeat(90)}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => {
  db.documentImport.length = 0;
  db.documentImportSection.length = 0;
  db.flashcard.length = 0;
  db.notebookPage.length = 0;
  captured = [];
  replies = [];
});

async function actions() {
  return import("@/lib/school/document-import-actions");
}

/** Starts an import of the 132-page deck, as the upload action would. */
async function startImport(pageCount = 132) {
  const { prisma } = await import("@/lib/db/prisma");
  return prisma.documentImport.create({
    data: { userId: "student-1", title: "Year 12 Key Definitions", filePath: "/uploads/student-1/deck.pdf", pageCount },
  }) as unknown as Promise<{ id: string }>;
}

describe("reading a 132-page deck", () => {
  it("does it in seven requests of twenty real pages, and stops", async () => {
    const { continueDocumentImport } = await actions();
    const row = await startImport();
    for (let i = 0; i < 7; i += 1) replies.push(batchAnswer(i * 20 + 1, i === 6 ? 12 : 20));

    let state = null;
    for (let guard = 0; guard < 10; guard += 1) {
      state = await continueDocumentImport(row.id);
      if (state?.status !== "READING") break;
    }

    expect(captured).toHaveLength(7);
    expect(captured.map((c) => c.pages)).toEqual([20, 20, 20, 20, 20, 20, 12]);
    expect(state?.status).toBe("DONE");
    expect(state?.progress).toBe(100);
  });

  it("sends each page once — the whole file is never re-sent", async () => {
    const { continueDocumentImport } = await actions();
    const row = await startImport();
    replies.push(batchAnswer(1, 20));
    await continueDocumentImport(row.id);

    expect(captured[0].pages).toBe(20);
    expect(captured[0].prompt).toContain("pages 1–20");
  });

  it("puts every card in the deck and writes the notes per batch", async () => {
    const { continueDocumentImport } = await actions();
    const row = await startImport();
    for (let i = 0; i < 7; i += 1) replies.push(batchAnswer(i * 20 + 1, i === 6 ? 12 : 20));

    for (let guard = 0; guard < 10; guard += 1) {
      const state = await continueDocumentImport(row.id);
      if (state?.status !== "READING") break;
    }

    expect(db.flashcard).toHaveLength(132);
    expect(db.flashcard[0]).toMatchObject({ front: "Term 1", back: "The definition of term 1." });
    expect(db.documentImportSection).toHaveLength(7);
    expect(db.documentImportSection[0]).toMatchObject({ fromPage: 1, toPage: 20, cardCount: 20 });
    expect(db.documentImportSection.at(-1)).toMatchObject({ fromPage: 121, toPage: 132 });
  });

  it("does not write a card the deck already holds", async () => {
    const { continueDocumentImport } = await actions();
    const row = await startImport(40);
    // The second batch repeats five of the first batch's terms.
    replies.push(batchAnswer(1, 20), batchAnswer(16, 20));

    await continueDocumentImport(row.id);
    await continueDocumentImport(row.id);

    expect(db.flashcard).toHaveLength(35);
    expect(new Set(db.flashcard.map((c) => c.front)).size).toBe(35);
  });
});

describe("when a batch goes wrong", () => {
  it("keeps what it already read and says why it stopped", async () => {
    const { continueDocumentImport } = await actions();
    const row = await startImport(60);
    replies.push(batchAnswer(1, 20), { status: 400, message: "Your credit balance is too low to access the Anthropic API." });

    await continueDocumentImport(row.id);
    const state = await continueDocumentImport(row.id);

    expect(state?.status).toBe("FAILED");
    expect(state?.problem).toMatch(/run out of credit/i);
    expect(state?.sections).toHaveLength(1);
    expect(db.flashcard).toHaveLength(20);
    // And the cursor still points at the pages that worked, so carrying on
    // re-reads the failed batch rather than skipping it.
    expect(state?.nextPage).toBe(20);
  });

  it("carries on from where it failed once the problem is fixed", async () => {
    const { continueDocumentImport } = await actions();
    const row = await startImport(40);
    replies.push(batchAnswer(1, 20), { status: 500, message: "upstream wobble" }, batchAnswer(21, 20));

    await continueDocumentImport(row.id);
    await continueDocumentImport(row.id);
    const state = await continueDocumentImport(row.id);

    expect(state?.status).toBe("DONE");
    expect(state?.sections.map((s) => s.fromPage)).toEqual([1, 21]);
    expect(db.flashcard).toHaveLength(40);
  });

  it("skips past pages that came back unreadable rather than failing the lot", async () => {
    const { continueDocumentImport } = await actions();
    const row = await startImport(40);
    replies.push("I'm afraid I can't read those.", batchAnswer(21, 20));

    const first = await continueDocumentImport(row.id);
    expect(first?.problem).toMatch(/pages 1–20/);
    expect(first?.status).toBe("READING");

    const second = await continueDocumentImport(row.id);
    expect(second?.status).toBe("DONE");
    expect(db.flashcard).toHaveLength(20);
  });
});

/**
 * The notes, once the reading is finished.
 *
 * The Documents page has always shown them section by section, read-only.
 * What was asked for is notes you can write on in the lesson, so a finished
 * document also lands as a page in the notebook — and the one thing that
 * must not happen is a second page every time something touches the import.
 */
describe("the notes it leaves behind", () => {
  async function readAll(importId: string) {
    const { continueDocumentImport } = await actions();
    for (let guard = 0; guard < 10; guard += 1) {
      const state = await continueDocumentImport(importId);
      if (state?.status !== "READING") return state;
    }
    return null;
  }

  it("writes one notebook page, titled after the document", async () => {
    const row = await startImport(40);
    replies.push(batchAnswer(1, 20), batchAnswer(21, 20));
    await readAll(row.id);

    expect(db.notebookPage).toHaveLength(1);
    expect(db.notebookPage[0].title).toBe("Year 12 Key Definitions");
    // Every batch's notes are on it, in the order the pages were read.
    const body = str(db.notebookPage[0].body);
    expect(body).toContain("Terms 1–20");
    expect(body).toContain("Terms 21–40");
    // And as blocks, not as markup — which is the whole reason the notebook
    // stores typed data rather than HTML.
    expect(body).not.toContain("<");
  });

  it("does not write one until the document is actually finished", async () => {
    const { continueDocumentImport } = await actions();
    const row = await startImport(40);
    replies.push(batchAnswer(1, 20));
    await continueDocumentImport(row.id);

    expect(db.notebookPage).toHaveLength(0);
  });

  it("updates its page rather than making another when it is finished twice", async () => {
    const { continueDocumentImport } = await actions();
    const row = await startImport(20);
    replies.push(batchAnswer(1, 20));
    await readAll(row.id);
    expect(db.notebookPage).toHaveLength(1);

    // Pressing "carry on" on a document that is already done.
    await continueDocumentImport(row.id);
    expect(db.notebookPage).toHaveLength(1);
  });

  it("does not put back a page the student deleted", async () => {
    const { continueDocumentImport } = await actions();
    const row = await startImport(20);
    replies.push(batchAnswer(1, 20));
    await readAll(row.id);

    db.notebookPage.length = 0;
    await continueDocumentImport(row.id);
    expect(db.notebookPage).toHaveLength(0);
  });

  it("writes no page at all when the pages held nothing worth keeping", async () => {
    const row = await startImport(20);
    replies.push(JSON.stringify({ heading: "Title page", notes: "", cards: [{ front: "a", back: "b" }] }));
    await readAll(row.id);

    expect(db.documentImport[0].status).toBe("DONE");
    expect(db.notebookPage).toHaveLength(0);
  });
});

/**
 * A long PDF arriving through the chat rather than through the upload form.
 *
 * Asked for in one line: send the tutor a two-hundred-page PDF and have it
 * make notes and cards out of it. The tutor cannot read one — a request takes
 * a hundred pages at most — so the chat hands it to this, which is the same
 * reader the Documents page drives.
 */
describe("starting a document from the chat", () => {
  async function run() {
    return import("@/lib/school/document-import-run");
  }

  it("takes the file and names it after what the student called it", async () => {
    const { beginImportFromUpload } = await run();
    const started = await beginImportFromUpload(
      "student-1",
      "/uploads/student-1/9f2c.pdf",
      "Unit_1_-_Basic_economic_ideas.pdf",
      77,
      null
    );

    expect(started).toEqual({ importId: expect.any(String), title: "Unit 1 - Basic economic ideas", pageCount: 77 });
    expect(db.documentImport).toHaveLength(1);
    // Its own copy of the file: deleting the import deletes its file, and the
    // chat message it arrived on keeps its attachment.
    expect(db.documentImport[0].filePath).toBe("/uploads/student-1/copy.pdf");
    // And nothing has been read yet — that is the browser's job, a batch at a time.
    expect(db.documentImport[0].nextPage).toBe(0);
    expect(captured).toHaveLength(0);
  });

  it("refuses a document longer than one import takes, rather than half-reading it", async () => {
    const { beginImportFromUpload } = await run();
    const { MAX_DOCUMENT_PAGES } = await import("@/lib/school/document-import");
    const started = await beginImportFromUpload("student-1", "/uploads/student-1/a.pdf", "Huge.pdf", MAX_DOCUMENT_PAGES + 1, null);

    expect(started).toBeNull();
    expect(db.documentImport).toHaveLength(0);
  });

  it("refuses a file it could not count", async () => {
    const { beginImportFromUpload } = await run();
    expect(await beginImportFromUpload("student-1", "/uploads/student-1/a.pdf", "Broken.pdf", 0, null)).toBeNull();
    expect(db.documentImport).toHaveLength(0);
  });

  it("keeps the subject it was filed under", async () => {
    const { beginImportFromUpload } = await run();
    await beginImportFromUpload("student-1", "/uploads/student-1/a.pdf", "Econ.pdf", 40, "subject-9");
    expect(db.documentImport[0].subjectId).toBe("subject-9");
  });
});
