"use client";

import { useState } from "react";
import { useSafeTransition } from "@/lib/hooks/use-safe-transition";
import { updateSubjectSyllabusCode } from "@/lib/school/actions";
import { clientFailureMessage } from "@/lib/utils/action-error";

/**
 * The four digits that let the app read this subject's actual syllabus.
 *
 * Small, and the thing the whole syllabus lookup turns on. Without it the
 * app has only a subject's name, and Cambridge publishes several different
 * syllabuses under most names — IGCSE Biology 0610 and 0970, Mathematics
 * 0580 and 0980 — which are different papers with different content.
 *
 * Shown as what it is rather than as a setting: the number is printed on
 * their statement of entry, and someone who has never looked at that
 * document has no idea what a syllabus code is.
 */
export function SyllabusCodeField({ subjectId, code }: { subjectId: string; code: string | null }) {
  const [value, setValue] = useState(code ?? "");
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useSafeTransition();

  const save = () => {
    const next = value.trim();
    if (next === (code ?? "") && saved === null) return;
    startTransition(async () => {
      setError(null);
      try {
        const result = await updateSubjectSyllabusCode(subjectId, next);
        if (result?.error) setError(result.error);
        else setSaved(next ? `Reading syllabus ${next}` : "Cleared");
      } catch {
        setError(clientFailureMessage("That change"));
      }
    });
  };

  return (
    <span className="inline-flex items-center gap-1.5">
      <label htmlFor={`syllabus-${subjectId}`} className="text-xs text-muted">
        Syllabus
      </label>
      <input
        id={`syllabus-${subjectId}`}
        value={value}
        onChange={(e) => setValue(e.target.value.replace(/\D/g, "").slice(0, 4))}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
        disabled={pending}
        inputMode="numeric"
        placeholder="9700"
        data-testid={`syllabus-code-${subjectId}`}
        title="The four-digit Cambridge syllabus code, from your statement of entry. With it the tutor can read the official syllabus for this subject."
        className="w-16 rounded-full border border-border bg-surface-muted px-2.5 py-1 text-xs"
      />
      {error ? (
        <span className="text-xs text-danger" role="alert">
          {error}
        </span>
      ) : (
        saved && <span className="text-xs text-muted">{saved}</span>
      )}
    </span>
  );
}
