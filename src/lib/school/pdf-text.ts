import "server-only";
import { getDocumentProxy } from "unpdf";

/**
 * The text of a PDF, with its columns still standing.
 *
 * The ordinary way to read a PDF is to take its text in reading order,
 * which for a Cambridge syllabus gives a column of sub-topic names
 * interleaved with a column of learning outcomes and no way to tell which
 * belongs to which. The layout is not decoration there — it IS the
 * structure. So every text item is placed back on a character grid by its
 * own x position, the way `pdftotext -layout` does it, and what comes out
 * is something a parser can read columns off.
 *
 * Separate from pdf-pages.ts, and server-only for the same reason: this
 * pulls in a PDF engine, and nothing in the browser needs one.
 */

/** Fallback width of one character, for a page that reports no usable widths. */
const FALLBACK_CHAR_WIDTH = 5;

export async function pdfLayoutText(bytes: Buffer | Uint8Array): Promise<string | null> {
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>>;
  try {
    pdf = await getDocumentProxy(new Uint8Array(bytes));
  } catch {
    return null;
  }

  const lines: string[] = [];
  for (let number = 1; number <= pdf.numPages; number++) {
    const page = await pdf.getPage(number);
    const content = await page.getTextContent();

    // Items are grouped by their baseline, which is what makes them a line,
    // and the page's own average character width sets the grid. Measuring
    // it per page rather than assuming one keeps the columns lined up on a
    // page set in a different size.
    const rows = new Map<number, { x: number; text: string }[]>();
    let widthTotal = 0;
    let widthCount = 0;

    for (const item of content.items) {
      if (!("str" in item) || !item.str.trim()) continue;
      const x = item.transform[4];
      const y = Math.round(item.transform[5]);
      if (item.width > 0 && item.str.length > 1) {
        widthTotal += item.width / item.str.length;
        widthCount += 1;
      }
      const row = rows.get(y);
      if (row) row.push({ x, text: item.str });
      else rows.set(y, [{ x, text: item.str }]);
    }

    const charWidth = widthCount > 0 ? widthTotal / widthCount : FALLBACK_CHAR_WIDTH;

    for (const y of [...rows.keys()].sort((a, b) => b - a)) {
      let line = "";
      for (const item of rows.get(y)!.sort((a, b) => a.x - b.x)) {
        const column = Math.round(item.x / charWidth);
        if (column > line.length) line += " ".repeat(column - line.length);
        // Two items that round to the same column are still two words.
        else if (line && !/\s$/.test(line) && !/^\s/.test(item.text)) line += " ";
        line += item.text;
      }
      lines.push(line.trimEnd());
    }
    lines.push("");
  }

  return lines.join("\n");
}
