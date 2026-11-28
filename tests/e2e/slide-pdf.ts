import { PDFDocument, StandardFonts } from "pdf-lib";

/**
 * A stand-in for the kind of deck a school hands out: one term per page,
 * its definition underneath. Built rather than checked in, so a test can say
 * how many pages it is testing with and the repository carries no binaries.
 */
export async function makeSlideDeck(pages: number, title = "Key Definitions"): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let page = 1; page <= pages; page += 1) {
    const sheet = pdf.addPage([720, 405]);
    sheet.drawText(`${title} ${page}`, { x: 48, y: 280, size: 30, font });
    sheet.drawText(`The definition of term ${page}.`, { x: 48, y: 180, size: 16, font });
  }
  return Buffer.from(await pdf.save());
}
