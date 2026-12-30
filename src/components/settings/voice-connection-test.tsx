"use client";

import { useState } from "react";
import { useSafeTransition } from "@/lib/hooks/use-safe-transition";
import { Button } from "@/components/ui/button";
import { runVoiceDiagnostics, type VoiceDiagnosis } from "@/lib/ai/voice/voice-diagnostics";

/**
 * Hearing the voice, rather than being told a key is present.
 *
 * The check above this only ever asked whether a key string exists. It went
 * green on a key ElevenLabs refuses, on an account out of characters, and on
 * a voice id that does not exist — and in all three the app quietly reads
 * everything in the browser's own voice instead. This plays what came back.
 */
export function VoiceConnectionTest() {
  const [result, setResult] = useState<VoiceDiagnosis | null>(null);
  const [pending, startTransition] = useSafeTransition();

  return (
    <div className="mt-3 border-t border-border pt-3">
      <Button
        size="sm"
        variant="outline"
        disabled={pending}
        onClick={() => startTransition(async () => setResult(await runVoiceDiagnostics()))}
        data-testid="test-voice"
      >
        {pending ? "Asking ElevenLabs…" : "Test the voice"}
      </Button>

      {result && (
        <div
          data-testid="voice-test-result"
          className={`mt-3 rounded-lg border p-3 text-sm ${
            result.ok ? "border-success/40 bg-success/10" : "border-danger/40 bg-danger/10"
          }`}
        >
          <p className="font-semibold">
            {result.ok ? "✅" : "❌"} {result.headline}
          </p>
          <p className="mt-1 whitespace-pre-wrap text-xs">{result.detail}</p>
          {result.audio && (
            <audio
              data-testid="voice-test-audio"
              className="mt-2 w-full"
              controls
              autoPlay
              src={result.audio}
            />
          )}
          <p className="mt-2 text-xs text-muted">
            Key: {result.keyHint} · Voice: {result.voiceId} · Model: {result.model}
          </p>
        </div>
      )}
    </div>
  );
}
