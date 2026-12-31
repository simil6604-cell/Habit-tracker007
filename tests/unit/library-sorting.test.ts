import { describe, expect, it } from "vitest";
import { folderForSubject, isEmptyMatch, matchesItem, mayMove, type SortableItem } from "@/lib/library/sorting";

const folders = ["Biology", "Economics", "English", "German", "Mathematics"].map((name) => ({ id: name, name }));

describe("which folder a subject belongs in", () => {
  it("finds it whatever the capitals or the short form", () => {
    expect(folderForSubject("biology ", folders)?.name).toBe("Biology");
    expect(folderForSubject("Maths", folders)?.name).toBe("Mathematics");
    expect(folderForSubject("Mathe", folders)?.name).toBe("Mathematics");
  });

  it("puts a longer name in the folder it starts with, not in a second one beside it", () => {
    expect(folderForSubject("English Language", folders)?.name).toBe("English");
    expect(folderForSubject("Mathematics (Core)", folders)?.name).toBe("Mathematics");
  });

  it("leaves a folder to the subject that has its exact name", () => {
    expect(folderForSubject("English Literature", folders, ["English", "English Literature"])).toBeNull();
  });

  it("does not guess between two that fit, or stretch to one that merely looks alike", () => {
    const two = [{ name: "English A" }, { name: "English B" }];
    expect(folderForSubject("English", two)).toBeNull();
    expect(folderForSubject("Physics", [{ name: "Physical Education" }])).toBeNull();
    expect(folderForSubject("Chemistry", folders)).toBeNull();
  });
});

const card: SortableItem = {
  table: "flashcard",
  id: "c1",
  subjectId: "bio",
  topic: "Enzymes and digestion",
  text: "Where is amylase made? The salivary glands",
  folderId: null,
  sectionId: null,
};

describe("what a request picks out", () => {
  it("needs everything given to fit", () => {
    expect(matchesItem(card, { subjectId: "bio", topic: "enzymes" })).toBe(true);
    expect(matchesItem(card, { subjectId: "eco", topic: "enzymes" })).toBe(false);
    expect(matchesItem(card, { about: "glands amylase" })).toBe(true);
    expect(matchesItem(card, { about: "amylase osmosis" })).toBe(false);
  });

  it("picks nothing when it says nothing, rather than the whole library", () => {
    expect(isEmptyMatch({ subjectId: null, topic: " ", about: "" })).toBe(true);
    expect(matchesItem(card, {})).toBe(false);
  });
});

describe("what may be moved without asking twice", () => {
  const enzymes = { folderId: "bio", sectionId: "enz" };

  it("moves loose things, and things lying loose in the same folder", () => {
    expect(mayMove(card, enzymes, false)).toBe(true);
    expect(mayMove({ ...card, folderId: "bio" }, enzymes, false)).toBe(true);
  });

  it("leaves what was filed by hand, unless moving it was the request", () => {
    const filed = { ...card, folderId: "bio", sectionId: "corrections" };
    expect(mayMove(filed, enzymes, false)).toBe(false);
    expect(mayMove(filed, enzymes, true)).toBe(true);
    expect(mayMove({ ...card, folderId: "eco" }, enzymes, false)).toBe(false);
  });

  it("does not count something as moved when it is already there", () => {
    expect(mayMove({ ...card, ...enzymes }, enzymes, true)).toBe(false);
  });
});
