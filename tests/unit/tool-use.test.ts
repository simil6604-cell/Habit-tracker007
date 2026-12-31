import { describe, expect, it } from "vitest";
import {
  collectTools,
  MAX_TOOL_ROUNDS,
  objectSchema,
  optionalString,
  parseToolInput,
  readDay,
  readObjects,
  readBoolean,
  readString,
  toolDefinitions,
  type ProviderTool,
} from "@/lib/ai/tool-use";
import { schoolAITools } from "@/lib/school/ai-tools";
import { SCHOOL_AI_STYLE_PROMPT } from "@/lib/school/school-ai";

function tool(overrides: Partial<ProviderTool> = {}): ProviderTool {
  return {
    name: "add_exam",
    description: "Adds an exam.",
    schema: objectSchema({ title: { type: "string" } }),
    run: async () => ({ ok: true, message: "done" }),
    ...overrides,
  } as ProviderTool;
}

describe("a tool definition on the wire", () => {
  it("carries strict mode, with the schema strict mode requires", () => {
    const [definition] = toolDefinitions([tool()]);
    expect(definition.strict).toBe(true);
    expect(definition.input_schema.additionalProperties).toBe(false);
    // Strict mode wants every property listed as required — optional ones
    // say so by accepting null, not by being left out.
    expect(definition.input_schema.required).toEqual(Object.keys(definition.input_schema.properties));
  });

  it("spells an optional argument without a union at all", () => {
    // It used to be `anyOf: [string, null]`, which strict mode accepts and
    // which worked — until the API began counting union-typed parameters
    // across every schema in a request and refusing above sixteen. The
    // school panel sends eleven tools with seventeen optional strings
    // between them, so every tool-carrying request from it came back 400
    // and the tutor fell silently to its built-in answers.
    //
    // So optionality is a plain string now, and the empty string means
    // "left out" — which readString already reads as absent.
    const schema = optionalString("a subject");
    expect(schema).not.toHaveProperty("anyOf");
    expect(schema.type).toBe("string");
    expect(schema.description).toMatch(/^a subject/);
    expect(schema.description).toMatch(/empty string/i);
  });

  it("reads that empty string back as nothing given", () => {
    // The two halves have to agree, or an optional argument the model left
    // out arrives as "" and is stored as a title, a subject or a note.
    expect(readString({ subject: "" }, "subject")).toBeNull();
    expect(readString({ subject: "   " }, "subject")).toBeNull();
    expect(readString({ subject: "Biology" }, "subject")).toBe("Biology");
  });
});

describe("the tools a call site hands in", () => {
  it("drops a half-built tool rather than sending it", () => {
    const tools = collectTools({
      tools: [
        tool(),
        tool({ name: "Add Exam" }), // not snake case — the API refuses it
        tool({ run: undefined }),
        tool({ description: "   " }),
        tool({ schema: undefined }),
        null,
        "add_exam",
      ],
    });
    expect(tools.map((t) => t.name)).toEqual(["add_exam"]);
  });

  it("keeps one tool per name", () => {
    expect(collectTools({ tools: [tool(), tool()] })).toHaveLength(1);
  });

  it("is empty when nothing was handed in, so the request carries no tools at all", () => {
    expect(collectTools({})).toEqual([]);
    expect(collectTools({ tools: "add_exam" })).toEqual([]);
  });
});

describe("reading what the model sent", () => {
  it("parses the arguments, whether they arrive as an object or as JSON text", () => {
    expect(parseToolInput({ title: "Paper 2" })).toEqual({ title: "Paper 2" });
    expect(parseToolInput('{"title":"Paper 2"}')).toEqual({ title: "Paper 2" });
  });

  it("refuses anything that is not an object of arguments", () => {
    expect(parseToolInput("not json")).toBeNull();
    expect(parseToolInput("[1,2]")).toBeNull();
    expect(parseToolInput(null)).toBeNull();
    expect(parseToolInput(42)).toBeNull();
  });

  it("reads a string, and reads a left-out one as nothing", () => {
    const input = { a: " Biology ", b: "", c: "null", d: 7 };
    expect(readString(input, "a")).toBe("Biology");
    expect(readString(input, "b")).toBeNull();
    // Models write the word when the schema says the field may be null.
    expect(readString(input, "c")).toBeNull();
    expect(readString(input, "d")).toBeNull();
    expect(readString(input, "missing")).toBeNull();
  });

  it("caps a string rather than storing whatever arrived", () => {
    expect(readString({ a: "x".repeat(900) }, "a", 10)).toHaveLength(10);
  });

  it("reads a date as the calendar day it says, not as midnight UTC", () => {
    // `new Date("2026-03-12")` is the evening of the 11th anywhere west of
    // Greenwich, so an exam added for the 12th would show on the day before.
    const day = readDay({ date: "2026-03-12" }, "date")!;
    expect(day.getFullYear()).toBe(2026);
    expect(day.getMonth()).toBe(2);
    expect(day.getDate()).toBe(12);
  });

  it("refuses a date that is not one", () => {
    expect(readDay({ date: "next Tuesday" }, "date")).toBeNull();
    expect(readDay({ date: "12/03/2026" }, "date")).toBeNull();
    expect(readDay({ date: "0007-03-12" }, "date")).toBeNull();
    expect(readDay({}, "date")).toBeNull();
  });

  it("reads a flag, and treats anything unclear as off", () => {
    // Every flag that uses this guards the more destructive of two
    // behaviours — replacing a plan rather than keeping it — so a value it
    // cannot read has to mean no.
    expect(readBoolean({ replace: true }, "replace")).toBe(true);
    // A model asked for a boolean does sometimes send the word.
    expect(readBoolean({ replace: "true" }, "replace")).toBe(true);
    expect(readBoolean({ replace: "TRUE" }, "replace")).toBe(true);
    expect(readBoolean({ replace: false }, "replace")).toBe(false);
    expect(readBoolean({ replace: "false" }, "replace")).toBe(false);
    expect(readBoolean({ replace: "yes" }, "replace")).toBe(false);
    expect(readBoolean({ replace: 1 }, "replace")).toBe(false);
    expect(readBoolean({}, "replace")).toBe(false);
  });

  it("reads a list of objects, capped, with the junk dropped", () => {
    const cards = readObjects({ cards: [{ front: "a" }, null, "b", [1], { front: "c" }] }, "cards", 2);
    expect(cards).toEqual([{ front: "a" }, { front: "c" }]);
  });
});

describe("the school tutor's tools", () => {
  const { tools } = schoolAITools("user-1");
  const definitions = toolDefinitions(tools);

  it("are the ones the prompt tells it about, and nothing else", () => {
    // The prompt names them one by one, so a tool added here and not there
    // is a tool that exists and is never reached for.
    const names = definitions.map((d) => d.name).sort();
    expect(names).toEqual([
      "add_exam",
      "add_homework",
      "archive_study_plan",
      "file_in_library",
      "log_confusion",
      "look_at_library",
      "look_up_my_notes",
      "look_up_syllabus",
      "make_flashcards",
      "make_podcast",
      "make_study_plan",
      "make_topics",
      "rate_topic",
      "tidy_library",
    ]);
    for (const name of names) expect(SCHOOL_AI_STYLE_PROMPT, name).toContain(name);
  });

  it("every one of them describes itself and every argument", () => {
    for (const definition of definitions) {
      expect(definition.description.length, definition.name).toBeGreaterThan(40);
      for (const [key, property] of Object.entries(definition.input_schema.properties)) {
        expect((property as { description?: string }).description, `${definition.name}.${key}`).toBeTruthy();
      }
    }
  });

  it("uses no schema keyword strict mode would refuse", () => {
    // minimum/maximum/minLength are documented as unsupported, and one of
    // them anywhere in the set takes every AI answer in the app down with a
    // 400 about a schema.
    const forbidden = ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minLength", "maxLength", "multipleOf", "pattern"];
    const json = JSON.stringify(definitions);
    for (const keyword of forbidden) expect(json, keyword).not.toContain(`"${keyword}"`);
  });

  it("marks every nested object closed too", () => {
    // A nested schema without additionalProperties: false is refused the
    // same way the top-level one would be. make_flashcards has one.
    const cards = definitions.find((d) => d.name === "make_flashcards")!;
    const items = (cards.input_schema.properties.cards as { items: Record<string, unknown> }).items;
    expect(items.additionalProperties).toBe(false);
    expect(items.required).toEqual(["front", "back"]);
  });

  it("bounds the loop they run in", () => {
    expect(MAX_TOOL_ROUNDS).toBeGreaterThan(1);
    expect(MAX_TOOL_ROUNDS).toBeLessThan(12);
  });
});
