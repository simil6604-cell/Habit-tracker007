import "server-only";
import { fetchPublicUrl } from "@/lib/net/public-url";
import { pdfLayoutText } from "./pdf-text";
import { parseSyllabus, type ParsedSyllabus } from "./syllabus-doc";
import {
  findSubjectPage,
  findSyllabusDocument,
  indexFor,
  syllabusLabel,
  type SyllabusDocument,
} from "./syllabus-source";

/**
 * Fetching a student's actual syllabus from Cambridge.
 *
 * Three steps, none of which guesses an address: the index page for their
 * qualification, their subject's page out of it by code, and the syllabus
 * document for the year they are sitting. Then the PDF is read as text and
 * parsed into units and sub-topics.
 *
 * It goes through fetchPublicUrl rather than fetch: that re-checks every
 * redirect against the private-address rule, and this is the first thing
 * here that fetches a URL the app composed itself.
 *
 * No user id and no database. This knows how to get a document; what is
 * done with it belongs to the caller.
 */

export type SyllabusResult =
  | { ok: true; syllabus: ParsedSyllabus; document: SyllabusDocument; label: string }
  | { ok: false; error: string };

/** A syllabus PDF is about a megabyte. Ten is already an unrelated file. */
const MAX_BYTES = 10 * 1024 * 1024;
const TIMEOUT_MS = 20_000;

async function readPage(url: string, what: string): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const fetched = await fetchPublicUrl(url, { timeoutMs: TIMEOUT_MS });
  if (!fetched.ok) return { ok: false, error: `Couldn't reach ${what}: ${fetched.error}` };
  if (!fetched.response.ok) return { ok: false, error: `${what} came back as ${fetched.response.status}.` };
  return { ok: true, text: await fetched.response.text() };
}

export async function fetchSyllabus(code: string, level: string | null, examYear: number): Promise<SyllabusResult> {
  if (!/^\d{4}$/.test(code)) {
    return { ok: false, error: "A Cambridge syllabus code is four digits, like 9700 or 0610." };
  }

  const index = indexFor(level);
  if (!index) {
    return {
      ok: false,
      error: "This only knows where to look for Cambridge IGCSE and AS & A Level. Set the subject's level first.",
    };
  }

  const listing = await readPage(index, "the Cambridge subject list");
  if (!listing.ok) return listing;

  const subjectPage = findSubjectPage(listing.text, code);
  if (!subjectPage) {
    return { ok: false, error: `Cambridge doesn't list syllabus ${code} under that qualification.` };
  }

  const subject = await readPage(subjectPage, `the page for syllabus ${code}`);
  if (!subject.ok) return subject;

  const document = findSyllabusDocument(subject.text, examYear);
  if (!document) {
    return { ok: false, error: `No syllabus document is published for ${code} right now.` };
  }

  const pdf = await fetchPublicUrl(document.url, { timeoutMs: TIMEOUT_MS });
  if (!pdf.ok) return { ok: false, error: `Couldn't download the syllabus: ${pdf.error}` };
  if (!pdf.response.ok) return { ok: false, error: `The syllabus download came back as ${pdf.response.status}.` };

  const bytes = Buffer.from(await pdf.response.arrayBuffer());
  if (bytes.byteLength > MAX_BYTES) {
    return { ok: false, error: "That syllabus document is far larger than one should be, so it wasn't read." };
  }

  const text = await pdfLayoutText(bytes);
  if (!text) return { ok: false, error: "The syllabus downloaded but could not be read as a PDF." };

  const syllabus = parseSyllabus(text);
  if (syllabus.entries.length === 0) {
    // Better than handing back an empty topic list that looks official:
    // the document is there, it just is not laid out the way these are.
    return {
      ok: false,
      error: `The ${code} syllabus downloaded, but its subject content couldn't be read. ${document.url}`,
    };
  }

  return { ok: true, syllabus, document, label: syllabusLabel(code, document) };
}
