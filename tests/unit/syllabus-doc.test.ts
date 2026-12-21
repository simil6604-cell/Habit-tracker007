import { describe, expect, it } from "vitest";
import {
  findInSyllabus,
  isSyllabusCode,
  parseNumberedSyllabus,
  parseSkillsSyllabus,
  parseSyllabus,
  parseTimetable,
  type ParsedSyllabus,
} from "@/lib/school/syllabus-doc";

/**
 * Reading Cambridge's own documents.
 *
 * Every fixture below is cut verbatim out of a real published PDF, run
 * through `pdftotext -layout`, because the thing that breaks this code is
 * the layout and no invented sample has the layout. Three of them, because
 * three is how many different ones turned up in the first five subjects
 * looked at — and the fourth subject will have a fourth.
 *
 * The whole-document runs that these were cut from: AS & A Level Biology
 * 9700 gave 19 units and 44 sub-topics, IGCSE Biology 0610 gave 21 and 61,
 * AS & A Level Physics 9702 gave 25 and 76, AS & A Level Economics 9708
 * gave 11 and 50, and IGCSE Mathematics 0580 gave 9 and 143.
 */

/** AS & A Level: name in the left column, outcomes in the right. */
const A_LEVEL = `
3 Subject content ..........................................................................................................14
4 Details of the assessment ........................................................................................ 49

         3 Subject content

         AS Level subject content
          1   Cell structure

          All organisms are composed of cells.

          1.1 The microscope in cell                   Learning outcomes
              studies                                  Candidates should be able to:
                                                       1   make temporary preparations of cellular material suitable for
                                                           viewing with a light microscope
                                                       2   draw cells from microscope slides and photomicrographs

          1.2 Cells as the basic units of              Learning outcomes
              living organisms                         Candidates should be able to:
                                                       1   recognise organelles and other cell structures found in
                                                           eukaryotic cells
                                                                                                              continued

Back to contents page                                                                 www.cambridgeinternational.org/alevel      15
                               Cambridge International AS & A Level Biology 9700 syllabus for 2025, 2026 and 2027. Subject content

          1.2 Cells as the basic units of         Learning outcomes
              living organisms (continued)        Candidates should be able to:
                                                  2    describe and interpret photomicrographs

          4   Cell membranes and transport

          4.2 Movement into and out of             Learning outcomes
              cells                                Candidates should be able to:
                                                   1   describe and explain the processes of diffusion and osmosis

          4.3 Government policies to achieve efficient resource allocation and correct market failure
                                                   Learning outcomes
                                                   1   this heading is 86 characters long and is real

         4 Details of the assessment
`;

/** IGCSE: Core and Supplement columns, outcomes numbered like unit headings. */
const IGCSE = `
3 Subject content ..........................................................................................................12
4 Details of the assessment ........................................................................................ 49

         3 Subject content

             1      Characteristics and classification of living organisms
             1.1 Characteristics of living organisms

             Core                                                         Supplement
             1    Describe the characteristics of living organisms
                  by describing:
                  (a) movement as an action by an organism

          1.2 Concept and uses of classification systems

          Core                                                     Supplement
          1   State that organisms can be classified into          5   Explain that classification systems aim to reflect
              groups by the features that they share                   evolutionary relationships
          2   Describe a species as a group of organisms
              that can reproduce to produce fertile offspring
          3   Describe the binomial system of naming species

          3      Movement into and out of cells
          3.2 Osmosis

          Core                                                     Supplement
          1   State that osmosis is the net movement of water

         4 Details of the assessment
`;

/** IGCSE Mathematics: the same unit numbered twice, C for Core and E for Extended. */
const MATHS = `
3 Subject content ..........................................................................................................12
4 Details of the assessment ........................................................................................ 57

         3 Subject content

          Core subject content
          1        Number
          C1.2     Sets                                            Notes and examples
                   Understand and use set language.

          6        Trigonometry
          C6.3     Pythagoras theorem                              Notes and examples
                   Know and use Pythagoras theorem.                e.g. find the hypotenuse of a
                   Solve problems in two dimensions.                   right-angled triangle.

          Extended subject content
          6        Trigonometry
          E6.3     Exact trigonometric values                      Notes and examples
                   Know the exact values of sin x and cos x.

         4 Details of the assessment
`;

describe("an AS & A Level syllabus", () => {
  const parsed = parseSyllabus(A_LEVEL);

  it("finds the units and their names", () => {
    expect(parsed.units).toEqual([
      { number: 1, name: "Cell structure" },
      { number: 4, name: "Cell membranes and transport" },
    ]);
  });

  it("keeps the whole sub-topic name, not the part that fitted on one line", () => {
    // "1.1 The microscope in cell" and "studies" underneath it are one name.
    expect(parsed.entries.map((e) => `${e.number} ${e.name}`)).toEqual([
      "1.1 The microscope in cell studies",
      "1.2 Cells as the basic units of living organisms",
      "4.2 Movement into and out of cells",
      "4.3 Government policies to achieve efficient resource allocation and correct market failure",
    ]);
  });

  it("keeps a sub-topic whose heading is simply long", () => {
    /**
     * That last one is Economics 9708's 8.1, copied as it is printed: 86
     * characters. A single 70-character limit on headings dropped it and
     * 7.4 with it, silently — the topic list just came back three short,
     * and nothing said which three.
     */
    const long = parsed.entries.find((e) => e.number === "4.3")!;
    expect(long.name).toHaveLength(87);
    expect(long.body).toContain("this heading is 86 characters long");
  });

  it("joins a sub-topic that ran over a page break", () => {
    const cells = parsed.entries.find((e) => e.number === "1.2")!;
    expect(cells.body).toContain("recognise organelles");
    expect(cells.body).toContain("describe and interpret photomicrographs");
    // The heading is not repeated into the content it headed.
    expect(cells.name).toBe("Cells as the basic units of living organisms");
  });

  it("leaves the page furniture out of the learning outcomes", () => {
    const body = parsed.entries.map((e) => e.body).join("\n");
    expect(body).not.toMatch(/Back to contents page/);
    expect(body).not.toMatch(/www\.cambridgeinternational\.org/);
    expect(body).not.toMatch(/syllabus for 2025/);
  });
});

describe("an IGCSE syllabus", () => {
  const parsed = parseSyllabus(IGCSE);

  it("tells a unit heading from a learning outcome that is numbered like one", () => {
    // "2 Describe a species as a group of organisms" is outcome 2 of 1.2,
    // and reads exactly like "2 Organisation of the organism" would.
    //
    // Outcome 3 of the same sub-topic is worse: unit 3 really is next, so
    // it passes every test the real heading passes and only loses because
    // the real heading comes after it.
    expect(parsed.units).toEqual([
      { number: 1, name: "Characteristics and classification of living organisms" },
      { number: 3, name: "Movement into and out of cells" },
    ]);
  });

  it("reads its sub-topics", () => {
    expect(parsed.entries.map((e) => e.number)).toEqual(["1.1", "1.2", "3.2"]);
    expect(parsed.entries.find((e) => e.number === "3.2")!.name).toBe("Osmosis");
  });

  it("keeps both columns of content, because a student sits one of them", () => {
    const classification = parsed.entries.find((e) => e.number === "1.2")!;
    expect(classification.body).toContain("State that organisms can be classified");
    expect(classification.body).toContain("evolutionary relationships");
  });
});

describe("an IGCSE Mathematics syllabus", () => {
  const parsed = parseSyllabus(MATHS);

  it("keeps Core and Extended apart", () => {
    expect(parsed.entries.map((e) => e.number)).toEqual(["C1.2", "C6.3", "E6.3"]);
    expect(parsed.entries.find((e) => e.number === "E6.3")!.name).toBe("Exact trigonometric values");
  });

  it("files a lettered sub-topic under its own unit", () => {
    expect(parsed.entries.find((e) => e.number === "E6.3")!.unit).toBe(6);
    expect(parsed.units).toEqual([
      { number: 1, name: "Number" },
      { number: 6, name: "Trigonometry" },
    ]);
  });

  it("does not take this layout's column header for part of the name", () => {
    expect(parsed.entries.map((e) => e.name).join(" ")).not.toContain("Notes and examples");
  });

  it("does not swallow the content, which on this layout is in the left column", () => {
    // The A Level layout wraps a name into the left column below the
    // heading. This one puts the whole name on the heading line and the
    // content underneath, in both columns — so the A Level rule would make
    // the name "Pythagoras theorem Know and use Pythagoras theorem Solve
    // problems in two dimensions".
    const pythagoras = parsed.entries.find((e) => e.number === "C6.3")!;
    expect(pythagoras.name).toBe("Pythagoras theorem");
    expect(pythagoras.body).toContain("Know and use Pythagoras theorem.");
    expect(pythagoras.body).toContain("right-angled triangle");
  });
});

describe("a document that is not a syllabus", () => {
  it("returns nothing rather than a confident guess", () => {
    // It would be shown as the official syllabus, so there is no version of
    // being wrong here that is better than being empty.
    const letter = [
      "Dear parents,",
      "",
      "  1   Trips this term",
      "  1.1 Museum              Notes",
      "      Tuesday, bring lunch.",
      "  1.2 Theatre             Notes",
      "      Thursday, 5 pounds.",
    ].join("\n");
    expect(parseSyllabus(letter)).toEqual({ units: [], entries: [] });
    expect(parseSyllabus("")).toEqual({ units: [], entries: [] });
  });
});

describe("looking a question up in the syllabus", () => {
  const bio = parseSyllabus(IGCSE);
  const maths = parseSyllabus(MATHS);

  it("finds the sub-topic the question is about", () => {
    const hits = findInSyllabus(bio, "I don't understand osmosis properly");
    expect(hits[0].number).toBe("3.2");
  });

  it("says nothing rather than something, when the subject is wrong", () => {
    // The alternative is quoting Pythagoras at an osmosis question with the
    // authority of the official document behind it.
    expect(findInSyllabus(maths, "I don't understand osmosis properly")).toEqual([]);
  });

  it("is not satisfied by one ordinary word appearing somewhere", () => {
    expect(findInSyllabus(bio, "What does this question mean?")).toEqual([]);
    // "fertile" is in 1.2's outcomes and "museum" is nowhere: one word in
    // common out of a whole question is a coincidence, not a match.
    expect(findInSyllabus(bio, "fertile museum")).toEqual([]);
  });

  it("still answers a one-word question", () => {
    // The floor must not make the obvious case impossible: there is only
    // one word to go on, so one hit is all there can be.
    expect(findInSyllabus(bio, "fertile").map((e) => e.number)).toEqual(["1.2"]);
  });

  it("ranks the sub-topic that is about it above the one that mentions it", () => {
    /**
     * Found on the real 9700 document: "osmosis" appears once in Energy
     * and once in Factors that affect enzyme action, and three times in
     * Movement into and out of cells. Scored on presence alone all three
     * tie, and the tie broke on the number as a string — so a question
     * about osmosis was answered with the learning outcomes for ATP.
     */
    const syllabus: ParsedSyllabus = {
      units: [],
      entries: [
        // Deliberately the one that sorts first, so only the counting can
        // put it second.
        { number: "2.1", unit: 2, name: "Energy", body: "active transport, and osmosis as an example" },
        {
          number: "12.3",
          unit: 12,
          name: "Movement into and out of cells",
          body: "describe osmosis\ninvestigate osmosis in plant tissue\nexplain osmosis in terms of water potential",
        },
      ],
    };
    expect(findInSyllabus(syllabus, "osmosis").map((e) => e.number)).toEqual(["12.3", "2.1"]);
  });

  it("puts 4.2 before 12.1, which only a number comparison gets right", () => {
    const syllabus: ParsedSyllabus = {
      units: [],
      entries: [
        { number: "12.1", unit: 12, name: "Osmosis later", body: "" },
        { number: "4.2", unit: 4, name: "Osmosis earlier", body: "" },
      ],
    };
    expect(findInSyllabus(syllabus, "osmosis").map((e) => e.number)).toEqual(["4.2", "12.1"]);
  });

  it("hands back at most what it was asked for", () => {
    const many: ParsedSyllabus = {
      units: [],
      entries: Array.from({ length: 20 }, (_, i) => ({
        number: `1.${i}`,
        unit: 1,
        name: "Osmosis and water potential",
        body: "",
      })),
    };
    expect(findInSyllabus(many, "osmosis", 3)).toHaveLength(3);
  });
});

/**
 * The timetable, which is what turns "my exam is in June" into a date.
 *
 * Cut from the June 2027 zone 4 PDF. It is printed two columns to a page,
 * so one line of text holds two unrelated papers — and that is the case
 * worth pinning, because reading it line by line gets the second one wrong.
 */
const TIMETABLE = `
 Biology (Multiple Choice)                            9700/12   1h 15m     Wednesday 09 June 2027      AM           Language & Literature in English                    8695/12     2h           Tuesday 04 May 2027         AM
 Biology                                              9700/22   1h 15m     Thursday 13 May 2027        AM           Language & Literature in English                    8695/22     2h           Wednesday 28 April 2027     AM
 Biology (Multiple Choice - Core)                     0610/12   45m        Tuesday 08 June 2027        AM           First Language French                               0501/01     2h           Monday 26 April 2027        PM
 Biology (Practical - Advanced)                       9700/33   2h         Thursday 06 May 2027        AM
`;

describe("the exam timetable", () => {
  it("reads one syllabus's papers off a two-column page", () => {
    expect(parseTimetable(TIMETABLE, "9700")).toEqual([
      { paper: "9700/33", duration: "2h", date: "2027-05-06", session: "AM" },
      { paper: "9700/22", duration: "1h 15m", date: "2027-05-13", session: "AM" },
      { paper: "9700/12", duration: "1h 15m", date: "2027-06-09", session: "AM" },
    ]);
  });

  it("leaves every other syllabus in the series alone", () => {
    expect(parseTimetable(TIMETABLE, "0610")).toEqual([
      { paper: "0610/12", duration: "45m", date: "2027-06-08", session: "AM" },
    ]);
    expect(parseTimetable(TIMETABLE, "9709")).toEqual([]);
  });

  it("counts a paper once, however many views of the timetable list it", () => {
    expect(parseTimetable(TIMETABLE + TIMETABLE, "9700")).toHaveLength(3);
  });

  it("refuses anything that is not a syllabus code", () => {
    expect(isSyllabusCode("9700")).toBe(true);
    expect(isSyllabusCode("9700/12")).toBe(false);
    expect(isSyllabusCode("Biology")).toBe(false);
    expect(parseTimetable(TIMETABLE, "")).toEqual([]);
  });
});

/**
 * English Language 9093: a syllabus that numbers nothing.
 *
 * Cut verbatim, and with the parts that broke the first version kept in:
 * the paper introductions that belong to no heading, the "continued" that a
 * page break puts on a repeated heading, and the "A Level content" divider
 * that is not a paper but ends one.
 *
 * The whole document gives 4 papers and 16 entries.
 */
const SKILLS = `
3 Subject content ..........................................................................................................14
4 Details of the assessment ........................................................................................ 49

         3 Subject content

         AS Level content (Paper 1 and Paper 2)
         In Paper 1, candidates are primarily assessed on skills and techniques related to reading.

         Paper 1 – Reading
         Learners are encouraged to read widely throughout their programme of study, continually deepening their
         appreciation of an increasingly rich array of reading material.

          Knowledge and understanding

          Candidates should be prepared to demonstrate                Examples:
          knowledge and understanding of:
          •   the linguistic elements and literary features of        •   parts of speech / word classes, vocabulary,
              texts                                                       figurative language, phonology, morphology

          Skills and techniques

          •   reading a range of unseen texts
          •   analysing the ways in which linguistic elements come together in a text to create meaning

         Paper 2 – Writing
         Using their reading as inspiration, learners should explore and experiment with a similarly extensive variety
         of genres, styles and contexts in their writing.

          Knowledge and understanding

          •   the conventions of a wide range of written
              textual forms
                  Cambridge International AS & A Level English Language 9093 syllabus for 2027 and 2028. Subject content

          Knowledge and understanding continued

          •   the significance of audience in both the design
              and reception of texts

          Skills and techniques

          •   writing for a specified audience and purpose, to
              fulfil the brief provided

         A Level content (Paper 3 and Paper 4)
         At A Level, candidates are required to build upon the knowledge and understanding established at AS Level,
         and to concentrate their study on four specialised subject areas:

         Paper 3 – Language Analysis
         Learners should familiarise themselves with a comprehensive set of tools, strategies and conventions.

         Section A: Language change
         Learners should study how English has changed over time.

          Skills and techniques

          •   analysing data from a corpus

4 Details of the assessment
`;

describe("a syllabus that numbers nothing", () => {
  const parsed = parseSyllabus(SKILLS);
  const body = (number: string) => parsed.entries.find((e) => e.number === number)?.body ?? "";

  it("reads papers as units", () => {
    expect(parsed.units).toEqual([
      { number: 1, name: "Reading" },
      { number: 2, name: "Writing" },
      { number: 3, name: "Language Analysis" },
    ]);
  });

  it("reads each heading under a paper as a sub-topic of it", () => {
    expect(parsed.entries.map((e) => `${e.number} ${e.name}`)).toEqual([
      "1.1 Reading — Knowledge and understanding",
      "1.2 Reading — Skills and techniques",
      "2.1 Writing — Knowledge and understanding",
      "2.2 Writing — Skills and techniques",
      "3.1 Language Analysis — Section A: Language change",
      "3.2 Language Analysis — Section A: Language change — Skills and techniques",
    ]);
  });

  it("quotes a skill verbatim, which is the whole point", () => {
    expect(body("1.2")).toContain(
      "analysing the ways in which linguistic elements come together in a text to create meaning"
    );
  });

  /**
   * The bug this was written for: the introduction under "Paper 2 – Writing"
   * belongs to no heading, and was being written over Paper 1's last entry.
   */
  it("does not put a paper's introduction into the paper before it", () => {
    expect(body("1.2")).not.toContain("Using their reading as inspiration");
    expect(body("2.1")).not.toContain("Using their reading as inspiration");
  });

  it("treats a heading continued over a page break as the same sub-topic", () => {
    expect(parsed.entries.filter((e) => e.name === "Writing — Knowledge and understanding")).toHaveLength(1);
    expect(body("2.1")).toContain("the conventions of a wide range of written");
    expect(body("2.1")).toContain("the significance of audience");
  });

  /** An AS candidate is not examined on Papers 3 and 4, so it must not leak in. */
  it("ends a paper at the A Level divider, not at the next paper", () => {
    expect(body("2.2")).toContain("writing for a specified audience");
    expect(body("2.2")).not.toContain("four specialised subject areas");
  });

  it("carries the section down onto the headings beneath it", () => {
    expect(body("3.2")).toContain("analysing data from a corpus");
    expect(body("3.2")).not.toContain("how English has changed over time");
  });

  it("drops the running header a page break leaves mid-sub-topic", () => {
    expect(body("2.1")).not.toContain("Cambridge International AS & A Level English Language");
    expect(body("2.1")).not.toContain("syllabus for 2027 and 2028");
  });

  /** The two readings are exclusive: whichever applies, the other finds nothing. */
  it("finds nothing when the numbered reading is used on this", () => {
    expect(parseNumberedSyllabus(SKILLS).entries).toEqual([]);
    expect(parseSkillsSyllabus(A_LEVEL).entries).toEqual([]);
  });

  it("finds the right paper for a question about it", () => {
    expect(findInSyllabus(parsed, "how do I analyse an unseen text")[0].number).toBe("1.2");
  });

  it("leaves a numbered syllabus to the numbered reading", () => {
    expect(parseSyllabus(A_LEVEL).entries[0].number).toBe("1.1");
  });

  it("returns nothing for a document with no subject content section", () => {
    expect(parseSyllabus("Paper 1 – Reading\n\n Skills and techniques\n • read").entries).toEqual([]);
  });
});
