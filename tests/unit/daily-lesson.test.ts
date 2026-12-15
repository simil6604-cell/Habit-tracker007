import { describe, expect, it } from "vitest";
import {
  LESSON_OPENER,
  lessonDirection,
  lessonTitle,
  pickLesson,
  sourceLine,
  type LessonCandidate,
} from "@/lib/school/daily-lesson";

/**
 * One lesson a day, on whatever today's plan says.
 *
 * Asked for in one line: teach me and test me every day, a different topic and
 * a different subject, according to my study plan, until I have understood it.
 *
 * The two things that decide whether this gets used at all are both here. A
 * lesson that is the same topic three days running is one you stop opening.
 * And a tutor told nothing about how to run it writes a worksheet of eight
 * questions, answers them itself, and teaches the topic from its own training
 * rather than from the slides their teacher handed out.
 */

const candidate = (over: Partial<LessonCandidate> & { key: string }): LessonCandidate => ({
  focus: over.key,
  detail: null,
  subjectId: null,
  subjectName: null,
  topicId: null,
  source: "weakest",
  ...over,
});

describe("which topic today is", () => {
  it("takes the first one when nothing has been taught yet", () => {
    const chosen = pickLesson([candidate({ key: "a" }), candidate({ key: "b" })], []);
    expect(chosen?.key).toBe("a");
  });

  it("is nothing at all when there is nothing to teach", () => {
    // No subjects, no topics, no plan. The page turns this into a line about
    // adding a subject rather than an empty conversation.
    expect(pickLesson([], [])).toBeNull();
  });

  it("does not teach yesterday's topic again", () => {
    const chosen = pickLesson([candidate({ key: "a" }), candidate({ key: "b" })], ["a"]);
    expect(chosen?.key).toBe("b");
  });

  it("passes over the study plan's own day rather than repeat it", () => {
    // The plan comes first in priority, and priority still loses to variety:
    // a plan day already taught today is not today's lesson.
    const chosen = pickLesson(
      [candidate({ key: "plan:elasticity", source: "plan" }), candidate({ key: "t2", source: "review" })],
      ["plan:elasticity"]
    );
    expect(chosen?.key).toBe("t2");
  });

  it("alternates rather than sticking, when everything has been taught recently", () => {
    // Two topics in the whole app and three days to fill: the one taught
    // longest ago wins, so it goes a, b, a, b rather than a, a, a.
    const both = [candidate({ key: "a" }), candidate({ key: "b" })];
    // recent is newest first: b yesterday, a the day before.
    expect(pickLesson(both, ["b", "a"])?.key).toBe("a");
    expect(pickLesson(both, ["a", "b"])?.key).toBe("b");
  });

  it("keeps the caller's priority between two equally fresh topics", () => {
    const chosen = pickLesson(
      [candidate({ key: "plan", source: "plan" }), candidate({ key: "weak", source: "weakest" })],
      ["something else"]
    );
    expect(chosen?.source).toBe("plan");
  });
});

describe("what it says it is doing", () => {
  it("names where the topic came from", () => {
    expect(sourceLine("plan", null)).toMatch(/revision plan/);
    expect(sourceLine("review", null)).toMatch(/due for review/);
    expect(sourceLine("weakest", null)).toMatch(/furthest from/);
  });

  it("carries the plan's own words when it has them", () => {
    expect(sourceLine("plan", "Past paper Q1-Q4, elasticity")).toContain("Past paper Q1-Q4");
  });

  it("names the lesson by its day, subject and topic", () => {
    const title = lessonTitle("Price elasticity of demand", "Economics", new Date(2026, 11, 15));
    expect(title).toContain("15 Dec");
    expect(title).toContain("Economics");
    expect(title).toContain("Price elasticity of demand");
  });
});

describe("the brief the tutor is given", () => {
  const brief = (material: string) =>
    lessonDirection({
      focus: "Price elasticity of demand",
      detail: null,
      subjectName: "Economics",
      source: "plan",
      material,
      date: new Date(2026, 11, 15),
    });

  it("names the one topic and the subject", () => {
    const text = brief("");
    expect(text).toContain("Price elasticity of demand");
    expect(text).toContain("Economics");
  });

  it("insists on one question at a time", () => {
    // Without this it writes a worksheet of eight questions and the student
    // answers none of them.
    expect(brief("")).toMatch(/ONE question/);
    expect(brief("")).toMatch(/One question per message/);
  });

  it("forbids answering its own question", () => {
    expect(brief("")).toMatch(/Never answer your own question/);
  });

  it("teaches from their material when there is some, and says which wins", () => {
    const text = brief("--- Notes: Scarcity ---\nThe next best alternative forgone.");
    expect(text).toContain("The next best alternative forgone.");
    expect(text).toMatch(/their material is what they will be marked against/);
  });

  it("says plainly when they have nothing on it, rather than pretending", () => {
    const text = brief("");
    expect(text).toMatch(/nothing imported or written on this yet/);
    expect(text).not.toMatch(/Their own material on this/);
  });

  it("ends by recording where they actually got to", () => {
    expect(brief("")).toContain("rate_topic");
    expect(brief("")).toContain("log_confusion");
  });

  it("opens with something, so the lesson is under way before they type", () => {
    expect(LESSON_OPENER.trim().length).toBeGreaterThan(0);
  });
});
