import "server-only";
import { PDFDocument } from "pdf-lib";

/**
 * Taking a run of pages out of a PDF, so one batch can be sent on its own.
 *
 * Server-only and separate from the rest: pdf-lib is a sizeable dependency
 * and nothing in the browser needs it. It is also the one piece here that
 * touches a file format rather than a rule, so keeping it alone means the
 * rules can be tested without a PDF.
 */

/** How many pages this document has, or null if it cannot be read as a PDF. */
export async function pdfPageCount(bytes: Buffer): Promise<number | null> {
  try {
    const document = await PDFDocument.load(bytes, { ignoreEncryption: true });
    return document.getPageCount();
  } catch {
    return null;
  }
}

/**
 * Pages `from`–`to`, 1-based and inclusive, as a PDF of their own.
 *
 * Null rather than a throw when the range is wrong or the file will not
 * open: the caller turns that into a sentence about which pages failed, and
 * the batches that already worked stay where they are.
 */
export async function slicePdfPages(bytes: Buffer, from: number, to: number): Promise<Buffer | null> {
  try {
    const source = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const total = source.getPageCount();
    const start = Math.max(1, Math.floor(from));
    const end = Math.min(total, Math.floor(to));
    if (start > end || start > total) return null;

    const slice = await PDFDocument.create();
    const indices = Array.from({ length: end - start + 1 }, (_, i) => start - 1 + i);
    const pages = await slice.copyPages(source, indices);
    for (const page of pages) slice.addPage(page);
    return Buffer.from(await slice.save());
  } catch {
    return null;
  }
}
