import { describe, expect, it } from "vitest";

import { examDateLabel } from "@/lib/school/exam-date";

describe("how an exam's date reads in the list", () => {
  it("leaves the year out when it is this one", () => {
    expect(examDateLabel(new Date("2027-04-26T00:00:00"), new Date("2027-01-04T09:00:00"))).toBe("Apr 26");
  });

  it("shows the year when the exam is in another one", () => {
    expect(examDateLabel(new Date("2027-04-26T00:00:00"), new Date("2026-12-21T09:00:00"))).toBe("Apr 26, 2027");
  });

  it("tells two Junes apart, which is the whole point", () => {
    const now = new Date("2026-12-21T09:00:00");
    const as = examDateLabel(new Date("2027-06-07T00:00:00"), now);
    const aLevel = examDateLabel(new Date("2028-06-07T00:00:00"), now);
    expect(as).toBe("Jun 7, 2027");
    expect(aLevel).toBe("Jun 7, 2028");
    expect(as).not.toBe(aLevel);
  });

  it("shows the year again the moment the year turns, without the date moving", () => {
    const exam = new Date("2027-04-26T00:00:00");
    expect(examDateLabel(exam, new Date("2026-12-31T23:59:00"))).toBe("Apr 26, 2027");
    expect(examDateLabel(exam, new Date("2027-01-01T00:01:00"))).toBe("Apr 26");
  });

  it("does not drop the year on a past exam from another year", () => {
    expect(examDateLabel(new Date("2025-05-02T00:00:00"), new Date("2026-12-21T09:00:00"))).toBe("May 2, 2025");
  });
});
