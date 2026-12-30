"use server";

import { auth } from "@/lib/auth/auth";
import { prisma } from "@/lib/db/prisma";
import {
  HumanVoiceError,
  humanVoiceId,
  humanVoiceModel,
  isHumanVoiceConfigured,
  synthesizeSpeech,
  VOICE_FAILURE_MESSAGE,
} from "./human-voice";

export type VoiceDiagnosis = {
  ok: boolean;
  /** Short verdict shown in bold. */
  headline: string;
  /** What to actually do about it. */
  detail: string;
  /** Masked so the key itself never reaches the browser. */
  keyHint: string;
  voiceId: string;
  model: string;
  /** On success: the spoken sentence, so the voice can be heard and not just read about. */
  audio?: string;
};

/** Short, and in both languages, because this app is used in two. */
const PROBE_LINE = "Hallo, ich bin deine Lernstimme. Hello, this is your study voice.";

/**
 * Making one real, tiny call to ElevenLabs so a silent fallback says why.
 *
 * Every voice failure in this app is deliberately invisible: the route
 * answers 502 with the reason, the page shrugs and speaks in the browser's
 * own voice, and the conversation carries on. That is right while you are
 * talking to it and useless when you are trying to find out why it does not
 * sound the way you set it up — "es thönt immernoch normal". The reasons
 * were all there and written out in full; nothing ever showed one.
 *
 * So this asks for one sentence and reports what came back, including the
 * sentence itself: a voice you can hear settles the question better than a
 * green tick, which is all the old check was — it only looked for a key.
 */
export async function runVoiceDiagnostics(): Promise<VoiceDiagnosis> {
  const session = await auth();
  if (!session?.user?.id) throw new Error("Unauthorized");
  const userId = session.user.id;

  const raw = process.env.ELEVENLABS_API_KEY ?? "";
  const voiceId = humanVoiceId();
  const model = humanVoiceModel();
  const keyHint = raw
    ? `set — ${raw.length} characters, starts "${raw.slice(0, 6)}…", ends "…${raw.slice(-4)}"`
    : "not set";

  if (!isHumanVoiceConfigured()) {
    return {
      ok: false,
      headline: "No ElevenLabs key reached the app.",
      detail:
        "ELEVENLABS_API_KEY is empty here, so every reply is read by the browser's own voice. On Render: Environment → check the name is spelled exactly ELEVENLABS_API_KEY, that the value has no quotes or spaces around it, and that you saved and let it redeploy.",
      keyHint,
      voiceId,
      model,
    };
  }

  if (raw !== raw.trim()) {
    return {
      ok: false,
      headline: "The ElevenLabs key has stray spaces around it.",
      detail: "Re-paste the key without leading or trailing spaces or newlines, then save and redeploy.",
      keyHint,
      voiceId,
      model,
    };
  }

  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { aiExpression: true },
    });
    const upstream = await synthesizeSpeech(PROBE_LINE, { expression: user?.aiExpression });
    const bytes = Buffer.from(await upstream.arrayBuffer());
    if (bytes.length === 0) {
      return {
        ok: false,
        headline: "ElevenLabs accepted the request but sent no audio.",
        detail: "Nothing came back to play. Try again; if it keeps happening, check the voice id below.",
        keyHint,
        voiceId,
        model,
      };
    }
    return {
      ok: true,
      headline: "ElevenLabs answered. Press play — this is the voice you will hear.",
      detail: `Spoken by voice ${voiceId} on model ${model}. If the app still sounds like the browser's own voice after this, the reply was too long or the account ran out mid-sentence, not the key.`,
      keyHint,
      voiceId,
      model,
      audio: `data:${upstream.headers.get("Content-Type") ?? "audio/mpeg"};base64,${bytes.toString("base64")}`,
    };
  } catch (error) {
    const known = error instanceof HumanVoiceError;
    return {
      ok: false,
      headline: known ? "ElevenLabs refused the request." : "The call to ElevenLabs failed.",
      detail: known ? error.message : VOICE_FAILURE_MESSAGE.UNKNOWN,
      keyHint,
      voiceId,
      model,
    };
  }
}
