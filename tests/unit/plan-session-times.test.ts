import { describe, it, expect } from "vitest";
import {
  freeRuns,
  minutesOfDay,
  placeStudyBlock,
  weekdayIndex,
  type PlacementSlot,
} from "@/lib/school/plan-session-times";

/** 2027-03-08 is a Monday, 2027-03-13 a Saturday. */
const MONDAY = new Date(2027, 2, 8);
const SATURDAY = new Date(2027, 2, 13);

function slot(dayOfWeek: number, startTime: string, endTime: string, periodType = "FREE"): PlacementSlot {
  return { dayOfWeek, startTime, endTime, periodType };
}

function hhmm(d: Date): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

describe("reading the timetable's clock", () => {
  it("counts Monday as 0 and Sunday as 6, whatever JS thinks", () => {
    expect(weekdayIndex(MONDAY)).toBe(0);
    expect(weekdayIndex(SATURDAY)).toBe(5);
    expect(weekdayIndex(new Date(2027, 2, 14))).toBe(6);
  });

  it("reads a time, and refuses what is not one", () => {
    expect(minutesOfDay("08:30")).toBe(510);
    expect(minutesOfDay("8:05")).toBe(485);
    expect(minutesOfDay("")).toBeNull();
    expect(minutesOfDay("25:00")).toBeNull();
    expect(minutesOfDay("09:70")).toBeNull();
  });
});

describe("the free stretches of a day", () => {
  it("joins free periods that touch, because two halves are one block", () => {
    const slots = [slot(0, "09:00", "09:45"), slot(0, "09:45", "10:30")];
    expect(freeRuns(0, slots)).toEqual([{ from: 540, to: 630 }]);
  });

  it("keeps stretches apart when a lesson sits between them", () => {
    const slots = [slot(0, "09:00", "09:45"), slot(0, "09:45", "10:30", "LESSON"), slot(0, "10:30", "11:15")];
    expect(freeRuns(0, slots)).toEqual([
      { from: 540, to: 585 },
      { from: 630, to: 675 },
    ]);
  });

  it("counts a study period as workable and a break as not", () => {
    const slots = [slot(0, "11:00", "11:15", "BREAK"), slot(0, "13:00", "14:00", "STUDY")];
    expect(freeRuns(0, slots)).toEqual([{ from: 780, to: 840 }]);
  });

  it("ignores other weekdays and unreadable times", () => {
    const slots = [slot(1, "09:00", "10:00"), slot(0, "oops", "10:00"), slot(0, "10:00", "10:00")];
    expect(freeRuns(0, slots)).toEqual([]);
  });
});

describe("placing one plan day", () => {
  it("uses the first free stretch long enough for the block", () => {
    const slots = [slot(0, "09:00", "09:20"), slot(0, "11:00", "12:00")];
    const { start, end } = placeStudyBlock(MONDAY, 45, slots);
    expect(hhmm(start)).toBe("11:00");
    expect(hhmm(end)).toBe("11:45");
  });

  it("falls back to after school when the timetable has no room", () => {
    const { start, end } = placeStudyBlock(MONDAY, 45, [slot(0, "09:00", "09:10")]);
    expect(hhmm(start)).toBe("17:00");
    expect(hhmm(end)).toBe("17:45");
  });

  it("starts later on a weekend, where there is no school day to wait out", () => {
    expect(hhmm(placeStudyBlock(SATURDAY, 45, []).start)).toBe("10:00");
  });

  it("queues a second subject behind the first instead of on top of it", () => {
    const slots = [slot(0, "09:00", "11:00")];
    const first = placeStudyBlock(MONDAY, 45, slots);
    const second = placeStudyBlock(MONDAY, 45, slots, [first]);
    expect(hhmm(first.start)).toBe("09:00");
    expect(hhmm(second.start)).toBe("09:45");
    expect(second.start.getTime()).toBeGreaterThanOrEqual(first.end.getTime());
  });

  it("moves on to the next free stretch once one is full", () => {
    const slots = [slot(0, "09:00", "10:00"), slot(0, "14:00", "15:00")];
    const a = placeStudyBlock(MONDAY, 45, slots);
    const b = placeStudyBlock(MONDAY, 45, slots, [a]);
    expect(hhmm(a.start)).toBe("09:00");
    expect(hhmm(b.start)).toBe("14:00");
  });

  it("stacks four subjects on one date without a single overlap", () => {
    const slots = [slot(0, "09:00", "10:30"), slot(0, "14:00", "15:00")];
    const taken: Array<{ start: Date; end: Date }> = [];
    for (let i = 0; i < 4; i++) taken.push(placeStudyBlock(MONDAY, 45, slots, [...taken]));
    const sorted = [...taken].sort((x, y) => x.start.getTime() - y.start.getTime());
    for (let i = 1; i < sorted.length; i++) {
      expect(sorted[i].start.getTime()).toBeGreaterThanOrEqual(sorted[i - 1].end.getTime());
    }
    expect(sorted.map((t) => hhmm(t.start))).toEqual(["09:00", "09:45", "14:00", "17:00"]);
  });

  it("never returns a block that ends before it starts", () => {
    const { start, end } = placeStudyBlock(MONDAY, 0, []);
    expect(end.getTime()).toBeGreaterThan(start.getTime());
  });
});
