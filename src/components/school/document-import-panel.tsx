"use client";

import { useRef, useState } from "react";
import { FileText, Loader2, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { AIProse } from "@/components/shared/ai-message";
import { useSafeTransition } from "@/lib/hooks/use-safe-transition";
import {
  continueDocumentImport,
  deleteDocumentImport,
  startDocumentImport,
  type ImportState,
} from "@/lib/school/document-import-actions";

/**
 * Turning a document into notes and cards, a batch of pages at a time.
 *
 * The loop lives here rather than in the action because a 132-page document
 * is seven requests and several minutes, and a server action that long is a
 * request the host gives up on. Driven from the page, each request is short,
 * every batch that lands is on screen the moment it lands, and closing the
 * tab stops the reading instead of wasting it — the next visit carries on
 * from the page it had got to.
 */
export function DocumentImportPanel({
  initial,
  subjects,
}: {
  initial: ImportState[];
  subjects: { id: string; name: string }[];
}) {
  const [imports, setImports] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [, startSafely] = useSafeTransition("Removing that import");
  const fileInput = useRef<HTMLInputElement>(null);
  // Set when the student presses Stop, and read by the loop between batches:
  // the batch in flight is paid for, so it is finished rather than abandoned.
  const stopped = useRef(false);

  function replace(next: ImportState) {
    setImports((rows) => rows.map((row) => (row.id === next.id ? next : row)));
  }

  /** Reads batch after batch until the document is done, it fails, or Stop. */
  async function runToEnd(importId: string) {
    setBusyId(importId);
    stopped.current = false;
    try {
      for (;;) {
        const next = await continueDocumentImport(importId);
        if (!next) break;
        replace(next);
        if (next.status !== "READING" || stopped.current) break;
      }
    } catch {
      setError("That stopped partway. What it had already read is saved — press Carry on to pick it up.");
    } finally {
      setBusyId(null);
    }
  }

  async function onUpload(form: FormData) {
    setError(null);
    setUploading(true);
    try {
      const result = await startDocumentImport(form);
      if (result.error || !result.importId) {
        setError(result.error ?? "That didn't start.");
        return;
      }
      fileInput.current?.form?.reset();
      const fresh = await continueDocumentImport(result.importId);
      if (fresh) {
        setImports((rows) => [fresh, ...rows]);
        if (fresh.status === "READING") await runToEnd(fresh.id);
      }
    } catch {
      setError("The upload didn't get through. Try it again.");
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <FileText className="h-4 w-4" /> Read a document into your notes
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted">
            A PDF of slides, a revision pack, a set of definitions. It is read {20} pages at a time: each run of pages
            becomes notes you can revise from, and the cards in it go straight into your deck.
          </p>
          <form action={onUpload} className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
            <label className="flex-1 text-sm">
              <span className="mb-1 block font-medium">PDF</span>
              <input
                ref={fileInput}
                type="file"
                name="document"
                accept="application/pdf"
                required
                className="w-full rounded-lg border border-default bg-surface px-3 py-2 text-sm"
              />
            </label>
            <label className="text-sm">
              <span className="mb-1 block font-medium">Subject</span>
              <select name="subjectId" className="rounded-lg border border-default bg-surface px-3 py-2 text-sm">
                <option value="">No subject</option>
                {subjects.map((subject) => (
                  <option key={subject.id} value={subject.id}>
                    {subject.name}
                  </option>
                ))}
              </select>
            </label>
            <Button type="submit" disabled={uploading || busyId !== null}>
              {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
              {uploading ? "Starting…" : "Read it"}
            </Button>
          </form>
          {error && <p className="mt-3 text-sm text-danger">{error}</p>}
        </CardContent>
      </Card>

      {imports.map((row) => (
        <Card key={row.id}>
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2">
              <span className="flex-1">{row.title}</span>
              {row.subjectName && <Badge variant="accent">{row.subjectName}</Badge>}
              <Badge variant={row.status === "DONE" ? "success" : row.status === "FAILED" ? "danger" : "warning"}>
                {row.status === "DONE" ? "Read" : row.status === "FAILED" ? "Stopped" : `${row.progress}%`}
              </Badge>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap items-center gap-3 text-sm text-muted">
              <span>
                {row.nextPage} of {row.pageCount} pages
              </span>
              <span>·</span>
              <span>
                {row.cardCount} card{row.cardCount === 1 ? "" : "s"} made
              </span>
            </div>
            <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-subtle">
              <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${row.progress}%` }} />
            </div>

            {row.problem && <p className="mt-3 text-sm text-danger">{row.problem}</p>}

            <div className="mt-3 flex flex-wrap gap-2">
              {row.status !== "DONE" && busyId !== row.id && (
                <Button variant="secondary" onClick={() => void runToEnd(row.id)} disabled={busyId !== null}>
                  Carry on reading
                </Button>
              )}
              {busyId === row.id && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    stopped.current = true;
                  }}
                >
                  <Loader2 className="h-4 w-4 animate-spin" /> Stop after this batch
                </Button>
              )}
              <Button
                variant="ghost"
                onClick={() =>
                  startSafely(async () => {
                    setImports(await deleteDocumentImport(row.id));
                  })
                }
                disabled={busyId !== null}
              >
                <Trash2 className="h-4 w-4" /> Remove
              </Button>
            </div>

            {row.sections.length > 0 && (
              <div className="mt-4 space-y-4 border-t border-default pt-4">
                {row.sections.map((section, index) => (
                  /* The first one open: seven collapsed headings is a list of
                     what it read, not the notes it was asked for. */
                  <details key={section.id} open={index === 0}>
                    <summary className="cursor-pointer text-sm font-medium">
                      {section.heading}{" "}
                      <span className="font-normal text-muted">
                        · pages {section.fromPage}–{section.toPage} · {section.cardCount} card
                        {section.cardCount === 1 ? "" : "s"}
                      </span>
                    </summary>
                    <div className="mt-2 text-sm">
                      {/* Model output as React nodes, never as injected HTML. */}
                      <AIProse text={section.notes} />
                    </div>
                  </details>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
