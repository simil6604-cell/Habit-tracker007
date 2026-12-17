"use client";

import { useSafeTransition } from "@/lib/hooks/use-safe-transition";
import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { format } from "date-fns";
import {
  AudioLines,
  FileText,
  GraduationCap,
  ImagePlus,
  Loader2,
  Mic,
  MicOff,
  Send,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { MessageActions } from "@/components/shared/message-actions";
import { Button } from "@/components/ui/button";
import { AIMessageContent } from "@/components/shared/ai-message";
import { SafeRender } from "@/components/shared/safe-render";
import { ChatHistory } from "@/components/school/chat-history";
import { ExplainerBoard } from "@/components/school/explainer-board";
import { LessonRecorder } from "@/components/school/lesson-recorder";
import {
  hasBoard,
  parseExplainerSteps,
  stepSpeech,
  type ExplainerStep,
} from "@/lib/ai/explainer-board";
import { useSpeechRecognition } from "@/lib/hooks/use-speech-recognition";
import { useVoiceConversation } from "@/lib/hooks/use-voice-conversation";
import { speakAloud } from "@/lib/ai/voice/speak";
import { editSchoolAIMessage } from "@/lib/school/school-ai-actions";
import { MAX_EDIT_CHARS } from "@/lib/school/school-ai";
import { clientFailureMessage } from "@/lib/utils/action-error";
import { ThinkingTimer } from "@/components/shared/thinking-timer";
import { shrinkPhoto } from "@/lib/school/shrink-photo";
import {
  SchoolAIStreamError,
  streamSchoolAIMessage,
  type StreamedStudyDocument,
} from "@/lib/school/school-ai-stream";
import { continueDocumentImport } from "@/lib/school/document-import-actions";
import { LESSON_OPENER, sourceLine } from "@/lib/school/daily-lesson";
import type { LessonState } from "@/lib/school/lesson-run";
import { useDictationLang } from "@/lib/ai/voice/use-dictation-lang";
import { DICTATION_LANGS, mismatchedLang } from "@/lib/ai/voice/dictation-lang";
import { isDocumentPath, MAX_PHOTOS_PER_MESSAGE, PHOTO_ACCEPT } from "@/lib/school/school-ai-photos";
import { getLessons, renameLesson, type LessonEntry } from "@/lib/school/class-recording-actions";
import {
  clearSchoolAIChat,
  createSchoolAIChat,
  currentSchoolAIChatId,
  deleteSchoolAIChat,
  deleteSchoolAIMessage,
  getSchoolAIMessages,
  recordChatDocumentRead,
  todaysLesson,
  listSchoolAIChats,
  renameSchoolAIChat,
  type SchoolAIChatSummary,
  discardSchoolAIPhoto,
  uploadSchoolAIPhotos,
  type SchoolAIMessageEntry,
} from "@/lib/school/school-ai-actions";

/** Strips the diagram blocks before speaking — nobody wants SVG read aloud. */
function speakableText(content: string): string {
  return content.replace(/```svg[\s\S]*?```/g, " ").replace(/\s+/g, " ").trim();
}

function speechSupported(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

export function SchoolAIPanel({
  initialMessages,
  subjects,
  name,
  expression,
}: {
  initialMessages: SchoolAIMessageEntry[];
  subjects: { id: string; name: string }[];
  /** Who is signed in, so voice mode can greet them by name. */
  name?: string | null;
  /** How much life to read answers with — set in Settings. */
  expression?: string;
}) {
  const [messages, setMessages] = useState<SchoolAIMessageEntry[]>(initialMessages);
  /*
   * The answer being written right now, or null when none is.
   *
   * It is deliberately not a message in the list: it has no id, it is not
   * on the record yet, and it must not be editable or deletable while it is
   * still arriving. The moment it is finished the conversation is reloaded
   * and the real stored reply takes its place — which is also what brings
   * the "Done in your app" lines with it.
   */
  const [streamed, setStreamed] = useState<string | null>(null);
  /*
   * A long document being read, a batch of pages at a time.
   *
   * Driven from here rather than from the server for the same reason the
   * Documents page drives it: seventy-seven pages is four requests and
   * several minutes, and a server action that long is a request the host
   * gives up on halfway through with nothing to show. Out here each request
   * is short, every batch that lands is saved, and closing the tab stops the
   * reading instead of wasting it — it carries on from the page it reached.
   */
  const [reading, setReading] = useState<{
    title: string;
    pageCount: number;
    nextPage: number;
    progress: number;
    cardCount: number;
  } | null>(null);
  /**
   * The one topic today is about, or null when there is nothing to teach yet.
   *
   * Named for the day rather than just "lesson": `lessons` next to it is the
   * recorded class audio, which is a different thing entirely.
   */
  const [todayLesson, setTodayLesson] = useState<LessonState | null>(null);
  /** Set when the stream names documents to read, and picked up by the effect below. */
  const [toRead, setToRead] = useState<{ chatId: string; documents: StreamedStudyDocument[] } | null>(null);
  // Read between batches: the batch in flight is paid for, so it finishes.
  const stopReading = useRef(false);
  const [input, setInput] = useState("");
  // Photos already on the server but not yet attached to a message.
  const [staged, setStaged] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [speakReplies, setSpeakReplies] = useState(false);
  /*
   * The pictures from the reply being spoken, and which piece of it the voice
   * is on. Only ever set for a spoken reply: a typed answer already shows its
   * drawing inside the bubble, and lifting it out of there would show the same
   * picture twice.
   */
  /*
   * A lesson recording holds the microphone. Dictation and voice chat want
   * the same one, and the browser gives it to whichever asked first — which
   * is how a lesson runs for half a minute and records nothing. They are
   * shut out of the way while a lesson is being recorded, rather than being
   * left available and silently useless.
   */
  const [lessonRecording, setLessonRecording] = useState(false);
  const [boardSteps, setBoardSteps] = useState<ExplainerStep[]>([]);
  const [boardIndex, setBoardIndex] = useState(0);
  const [canSpeak, setCanSpeak] = useState(false);
  /*
   * The history: every conversation and every recording, with the one that
   * is open. Held here rather than in the two panels that show them, because
   * both show the same rows and two copies drift the moment one of them
   * saves something.
   */
  const [chats, setChats] = useState<SchoolAIChatSummary[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [lessons, setLessons] = useState<LessonEntry[] | null>(null);
  const [focusLessonId, setFocusLessonId] = useState<string | null>(null);
  const [pending, startTransition] = useSafeTransition();
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const spokenRef = useRef<string | null>(null);

  // Dictation is told which language to listen in — it cannot work it out.
  // Asked for English and given a German sentence it does not produce a bad
  // transcript, it produces English words that sound a bit like it.
  // Editing one of your own questions: which one, and what it now says.
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [editPending, startEdit] = useSafeTransition();

  const [dictationLang, setDictationLang] = useDictationLang();
  const mic = useSpeechRecognition({ lang: dictationLang });

  /*
   * Voice mode, separate from the dictation button. Dictation is for saying a
   * long question and checking it before it goes — and for sending it with
   * photos attached, which this cannot do. This one is for talking.
   */
  const voice = useVoiceConversation({
    who: "tutor",
    name,
    lang: dictationLang,
    expression,
    onSend: (heard) => send(heard, true),
  });

  useEffect(() => setCanSpeak(speechSupported()), []);

  // The list, and which conversation the messages on screen belong to.
  useEffect(() => {
    startTransition(async () => {
      const [list, current, recorded, today] = await Promise.all([
        listSchoolAIChats(),
        currentSchoolAIChatId(),
        getLessons(),
        todaysLesson(),
      ]);
      setChats(list);
      setActiveChatId(current);
      setLessons(recorded);
      setTodayLesson(today);
    });
    // startTransition here is useSafeTransition's, which is stable across
    // renders; the linter cannot know that the way it knows React's own.
  }, [startTransition]);

  /**
   * Opens today's lesson, and begins it if it has not begun.
   *
   * The opener is sent as the student's turn so the teaching is already under
   * way when they look — a lesson that opens on an empty box and a cursor is
   * a lesson nobody starts. The transcript is emptied first because `send`
   * appends its optimistic bubble to what is on screen, which until this
   * moment is a different conversation.
   */
  function startLesson() {
    const today = todayLesson;
    if (!today || pending || uploading) return;
    setBoardSteps([]);
    setActiveChatId(today.chatId);

    if (today.started) {
      startTransition(async () => setMessages(await getSchoolAIMessages(today.chatId)));
      return;
    }

    setMessages([]);
    setTodayLesson({ ...today, started: true });
    send(LESSON_OPENER, false, today.chatId);
  }

  function openChat(id: string) {
    startTransition(async () => {
      setActiveChatId(id);
      setMessages(await getSchoolAIMessages(id));
      setBoardSteps([]);
    });
  }

  useEffect(() => {
    // "auto" while words are arriving: a smooth scroll restarted thirty times
    // a second never reaches the bottom, so the line being written sits just
    // off the screen.
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: streamed === null ? "smooth" : "auto",
    });
  }, [messages, pending, streamed]);

  // Dictation fills the box you'd type in, so a misheard word is fixable before
  // it is sent. Only while listening: a final result can land just after Stop.
  useEffect(() => {
    if (mic.listening && mic.transcript) setInput(mic.transcript);
  }, [mic.transcript, mic.listening]);

  /*
   * Heard in the wrong language.
   *
   * Speech recognition is TOLD a language; it never works one out. Asked for
   * English and given a German sentence it does not fail visibly — it
   * returns confident English words that sound a little like what was said,
   * and the tutor answers a question nobody asked. That is what "it doesn't
   * listen properly" turns out to be, so the transcript is read back and the
   * switch is offered right where the mistake is.
   */
  const heardSoFar = `${mic.transcript} ${mic.interim}`.trim();
  const wrongLang = mismatchedLang(heardSoFar, dictationLang);

  function switchDictation(code: string) {
    setDictationLang(code);
    // Already listening: the language is fixed when the recognizer starts,
    // so it has to be started again for the change to mean anything.
    if (mic.listening) {
      mic.stop();
      mic.reset();
      setInput("");
      setTimeout(() => mic.start(), 50);
    }
  }

  function clearBoard() {
    setBoardSteps([]);
    setBoardIndex(0);
  }

  function send(text: string, spoken = false, to?: string) {
    const trimmed = text.trim();
    if ((!trimmed && staged.length === 0) || pending || uploading) return;
    const photos = staged;
    // A typed question is answered in writing, with any drawing inside the
    // bubble — so the board from the last spoken answer has to go, or it sits
    // above an unrelated reply looking like part of it.
    if (!spoken) clearBoard();
    setInput("");
    setStaged([]);
    setNotice(null);
    mic.reset();
    setMessages((prev) => [
      ...prev,
      {
        id: `pending-${Date.now()}`,
        role: "USER",
        content: trimmed || "(sent photos without a question)",
        imagePaths: photos,
        createdAt: new Date(),
      },
    ]);
    /*
     * Which conversation this question belongs to, captured now.
     *
     * The list is disabled while an answer is coming — every row, the new-chat
     * button, all of it — so there is no way to be looking at a different
     * conversation by the time it lands. Capturing the id anyway means the
     * answer is written where it was asked even if that ever changes.
     */
    // `to` is for starting today's lesson, which switches conversation and
    // asks in one go: the state has not caught up by the time this runs, and
    // the first message of a lesson must land in the lesson.
    const sentTo = to ?? activeChatId;
    startTransition(async () => {
      /*
       * Nothing thrown in here may escape.
       *
       * The answer itself is safe — an AI that is down comes back as a
       * reply saying so. What is not safe is everything around it: an
       * expired session, the server restarting under the send, a phone
       * that lost signal mid-question. Thrown inside a transition, any of
       * those reaches the error boundary and the School page becomes
       * "This page didn't load", taking the conversation with it.
       *
       * Here the question goes back in the box instead, so it can be sent
       * again without being typed again.
       */
      try {
        /*
         * Streamed, so the answer appears as it is written rather than all
         * at once when it is finished. Empty string rather than null from
         * here on: that is what tells the transcript to show a reply bubble
         * with nothing in it yet instead of the thinking timer.
         */
        setStreamed("");
        const { chatId, problem, study } = await streamSchoolAIMessage(
          { content: trimmed, imagePaths: photos, spoken, chatId: sentTo ?? undefined },
          (text) => setStreamed((prev) => `${prev ?? ""}${text}`)
        );
        setStreamed(null);
        // Where it actually landed. Normally the conversation it was asked
        // in; the first question of a brand new session has none until the
        // server picks one.
        const landed = chatId ?? sentTo ?? undefined;
        if (chatId && chatId !== sentTo) setActiveChatId(chatId);
        setMessages(await getSchoolAIMessages(landed));
        // The list orders by recent activity, and this conversation just had
        // some — and may have just earned its name from this very question.
        setChats(await listSchoolAIChats());
        if (problem) setNotice(problem);
        /*
         * Handed to the effect rather than started here.
         *
         * Started here it would be inside the transition, and the transition
         * is what disables the composer — so the whole chat would sit locked
         * for the several minutes a document takes. Out there it runs beside
         * the conversation and they can carry on asking things.
         */
        if (study.length > 0 && landed) setToRead({ chatId: landed, documents: study });
      } catch (err) {
        setStreamed(null);
        setMessages((prev) => prev.filter((m) => !m.id.startsWith("pending-")));
        setInput(trimmed);
        setStaged(photos);
        /*
         * Only a refusal this app wrote gets to speak for itself.
         *
         * Everything else that lands here is the connection — a tab put to
         * sleep, a phone in a lift — and the browser's own words for that
         * are "Failed to fetch", which names nothing a student could act on.
         */
        setNotice(err instanceof SchoolAIStreamError ? err.message : clientFailureMessage("That question"));
      }
    });
  }

  /*
   * Reading the long documents this question brought with it.
   *
   * One batch of pages per request, until the document is done, it fails, or
   * the student presses Stop. When it ends, the conversation gets a line
   * saying what came out of it — because the thread is the record of what
   * happened, and a question whose answer turned up on three other pages is
   * not one.
   */
  useEffect(() => {
    if (!toRead) return;
    let cancelled = false;
    stopReading.current = false;

    void (async () => {
      for (const document of toRead.documents) {
        if (cancelled || stopReading.current) break;
        setReading({
          title: document.title,
          pageCount: document.pageCount,
          nextPage: 0,
          progress: 0,
          cardCount: 0,
        });
        try {
          for (;;) {
            const next = await continueDocumentImport(document.importId);
            if (cancelled || !next) break;
            setReading({
              title: next.title,
              pageCount: next.pageCount,
              nextPage: next.nextPage,
              progress: next.progress,
              cardCount: next.cardCount,
            });
            if (next.status !== "READING" || stopReading.current) break;
          }
        } catch {
          // Whatever it had already read is saved. The line written below
          // says where it got to, and the Documents page carries it on.
        }
        if (cancelled) break;
        try {
          setMessages(await recordChatDocumentRead(toRead.chatId, document.importId));
        } catch {
          setNotice("That document was read, but the chat couldn't be updated — it's on your Documents page.");
        }
      }
      if (!cancelled) {
        setReading(null);
        setToRead(null);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [toRead]);

  /**
   * One photo per call, not one call per batch.
   *
   * Twelve phone photos in a single request is tens of megabytes, and a
   * Server Action body has a hard limit — one that a batch would have to be
   * absurdly large to clear. One at a time keeps every request the size of a
   * single photo, and a long batch shows progress instead of one silent wait.
   */
  async function addPhotos(files: FileList | null) {
    if (!files || files.length === 0) return;
    const room = MAX_PHOTOS_PER_MESSAGE - staged.length;
    if (room <= 0) {
      setNotice(`${MAX_PHOTOS_PER_MESSAGE} files is the most one question can carry — send these, then add the rest.`);
      return;
    }

    const chosen = Array.from(files).slice(0, room);
    setUploading(true);
    setNotice(chosen.length > 1 ? `Uploading 1 of ${chosen.length}…` : null);
    const problems: string[] = [];

    for (const [index, file] of chosen.entries()) {
      if (chosen.length > 1) setNotice(`Uploading ${index + 1} of ${chosen.length}…`);
      const formData = new FormData();
      /*
       * Shrunk here, in the browser, before it goes anywhere.
       *
       * A photo off a phone is three to five megabytes and the API refuses
       * an image that size outright — a 400, reported as the AI being
       * unreachable. It also makes the upload itself slow on a phone
       * connection. Nothing is lost: the model reads at 2576 pixels on the
       * long edge and scales anything larger down itself.
       */
      formData.append("photos", await shrinkPhoto(file));
      try {
        const result = await uploadSchoolAIPhotos(formData);
        if (result.paths.length > 0) setStaged((prev) => [...prev, ...result.paths]);
        if (result.error) problems.push(result.error);
      } catch {
        // The upload reached the server and was refused, or never got there.
        // Either way, naming the photo is the useful part — blaming the
        // connection is a guess, and usually a wrong one.
        problems.push(`${file.name || "One file"} couldn't be uploaded. If it's very large, try a smaller one.`);
      }
    }

    setUploading(false);
    setNotice(problems.length > 0 ? problems.join(" ") : null);
    if (fileRef.current) fileRef.current.value = "";
  }

  function removeStaged(path: string) {
    setStaged((prev) => prev.filter((p) => p !== path));
    void discardSchoolAIPhoto(path);
  }

  function toggleMic() {
    if (mic.listening) {
      mic.stop();
      // Stopping is how you finish a spoken turn, so send what was heard.
      const heard = (mic.transcript || input).trim();
      if (heard || staged.length > 0) send(heard);
    } else {
      // Never listen to our own voice.
      if (canSpeak) window.speechSynthesis.cancel();
      mic.reset();
      setInput("");
      mic.start();
    }
  }

  const lastReply = [...messages].reverse().find((m) => m.role === "ASSISTANT");

  useEffect(() => {
    if (!lastReply || pending) return;
    if (lastReply.id === spokenRef.current || lastReply.id.startsWith("pending-")) return;

    // In voice mode the conversation owns the speaking: it also has to reopen
    // the microphone when the sentence ends, and reading it out here as well
    // would talk over itself and leave the mic shut.
    if (voice.active) {
      spokenRef.current = lastReply.id;
      const steps = parseExplainerSteps(lastReply.content);
      if (hasBoard(steps)) {
        setBoardSteps(steps);
        setBoardIndex(0);
        // One utterance per piece, so each picture goes up as its own sentence
        // starts rather than all of them appearing at once.
        voice.speakSteps(steps.map(stepSpeech), setBoardIndex);
      } else {
        // Nothing drawn this time: clear the last board rather than leaving a
        // picture from two answers ago up while it talks about something else.
        setBoardSteps([]);
        voice.speak(lastReply.content);
      }
      return;
    }

    if (!speakReplies || !canSpeak) return;
    spokenRef.current = lastReply.id;

    const text = speakableText(lastReply.content);
    if (!text) return;
    window.speechSynthesis.cancel();
    // In the language the reply is written in, not the language of the
    // phone — see speakAloud.
    speakAloud(text, null, expression);
  }, [lastReply, speakReplies, canSpeak, pending, voice, expression]);

  // Leaving the page mid-sentence shouldn't leave the browser talking.
  useEffect(() => () => { if (speechSupported()) window.speechSynthesis.cancel(); }, []);

  function toggleSpeaking() {
    const next = !speakReplies;
    setSpeakReplies(next);
    if (!next && canSpeak) window.speechSynthesis.cancel();
    // Turning it on shouldn't replay the whole backlog.
    if (next && lastReply) spokenRef.current = lastReply.id;
  }

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {/*
            First, because it is the one most people want: press it and talk.
            It greets you, takes your turn when you stop, answers out loud and
            listens again.
          */}
          <Button
            type="button"
            size="sm"
            variant={voice.active ? "secondary" : "outline"}
            onClick={() => (voice.active ? voice.stop() : voice.start())}
            disabled={!voice.supported || pending || lessonRecording}
            data-testid="voice-mode"
            title={
              lessonRecording
                ? "A lesson is being recorded — stop that first, or it will record nothing"
                : voice.supported
                  ? "Talk it through out loud"
                  : "This browser can't do both speech recognition and speech"
            }
          >
            <AudioLines size={14} />
            {voice.active ? "End voice chat" : "Voice chat"}
          </Button>
          {/* Beside the button rather than buried in settings: which
              language it is listening in is the single thing that decides
              whether dictation works, and it changes between a German
              thought and an English past paper. */}
          <select
            value={dictationLang}
            onChange={(event) => setDictationLang(event.target.value)}
            disabled={mic.listening || voice.active}
            aria-label="Language to listen in"
            title="Which language the microphone listens in"
            data-testid="dictation-lang"
            className="rounded-lg border border-border bg-surface px-2 py-1.5 text-xs text-muted disabled:opacity-50"
          >
            {DICTATION_LANGS.map((lang) => (
              <option key={lang.code} value={lang.code}>{lang.short}</option>
            ))}
          </select>
          <Button
            type="button"
            size="sm"
            variant={speakReplies ? "secondary" : "outline"}
            onClick={toggleSpeaking}
            disabled={!canSpeak}
            title={canSpeak ? "Read answers out loud" : "This browser can't speak"}
          >
            {speakReplies ? <Volume2 size={14} /> : <VolumeX size={14} />}
            {speakReplies ? "Speaking" : "Speak answers"}
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept={PHOTO_ACCEPT}
            multiple
            className="hidden"
            data-testid="school-ai-photo-input"
            onChange={(e) => void addPhotos(e.target.files)}
          />
        </div>
      {/*
        Outside the message list on purpose. It lived inside it at first, which
        meant the one moment it matters most — pressing Voice chat on a page
        with no messages yet — rendered nothing at all, because the empty state
        replaces that list. Pressing a button and getting silence is how a
        voice feature gets written off as broken.
      */}
      {voice.active && (
        <p className="mb-2 text-xs text-muted" role="status" data-testid="voice-state">
          {voice.speaking
            ? "Talking…"
            : pending
              ? "Thinking…"
              : voice.interim
                ? voice.interim
                : "Listening — just talk, it sends when you stop."}
        </p>
      )}
      {voice.error && <p className="mb-2 text-xs text-danger" role="alert">{voice.error}</p>}
        {messages.length > 0 && (
          <button
            onClick={() =>
              startTransition(async () => {
                clearBoard();
                setMessages(await clearSchoolAIChat(activeChatId ?? undefined));
                setChats(await listSchoolAIChats());
              })
            }
            disabled={pending}
            className="text-muted hover:text-danger"
            title="Clear conversation"
          >
            <Trash2 size={14} />
          </button>
        )}
      </div>

      {mic.listening && (
        <p className="mb-2 rounded-lg bg-accent/10 px-3 py-1.5 text-xs text-accent">
          🎙 Listening… {mic.interim || "ask your question, then press Stop & send."}
        </p>
      )}
      {wrongLang && (
        <div
          className="mb-2 flex flex-wrap items-center gap-2 rounded-lg bg-warning/10 px-3 py-1.5 text-xs"
          data-testid="dictation-mismatch"
        >
          <span>
            That sounded like {wrongLang.label}, but the microphone is listening in{" "}
            {DICTATION_LANGS.find((lang) => lang.code === dictationLang)?.label ?? dictationLang} — so the words
            come out wrong.
          </span>
          <button
            type="button"
            onClick={() => switchDictation(wrongLang.code)}
            className="rounded-full bg-accent px-2.5 py-1 font-medium text-accent-foreground"
          >
            Listen in {wrongLang.short}
          </button>
        </div>
      )}
      {mic.error && <p className="mb-2 text-xs text-danger">{mic.error}</p>}
      {notice && <p className={`mb-2 text-xs ${uploading ? "text-muted" : "text-danger"}`}>{notice}</p>}
      {!mic.supported && (
        <p className="mb-2 text-xs text-muted">
          Voice input needs Chrome, Edge or Safari — this browser doesn&apos;t offer it, so type instead.
        </p>
      )}

      {lessonRecording && (
        <p className="mb-2 text-xs text-muted" data-testid="mic-busy">
          Recording a lesson — dictation and voice chat are off until it stops, because only one of them can use the
          microphone at a time. You can still <strong>type</strong> a question here, and the recording keeps running
          while you do; anything you say out loud goes into the lesson too, and <strong>Mark this</strong> flags the
          moment so the notes pick it out afterwards.
        </p>
      )}

      <ChatHistory
        chats={chats}
        lessons={lessons ?? []}
        activeChatId={activeChatId}
        busy={pending}
        onOpenChat={openChat}
        onNewChat={() =>
          startTransition(async () => {
            const { chats: list, chatId } = await createSchoolAIChat();
            setChats(list);
            setActiveChatId(chatId);
            setMessages([]);
            setBoardSteps([]);
          })
        }
        onRenameChat={(id, title) => startTransition(async () => setChats(await renameSchoolAIChat(id, title)))}
        onDeleteChat={(id) =>
          startTransition(async () => {
            const list = await deleteSchoolAIChat(id);
            setChats(list);
            if (id === activeChatId) {
              const next = await currentSchoolAIChatId();
              setActiveChatId(next);
              setMessages(await getSchoolAIMessages(next));
              setBoardSteps([]);
            }
          })
        }
        onRenameLesson={(id, title) => startTransition(async () => setLessons(await renameLesson(id, title)))}
        onOpenLesson={(id) => setFocusLessonId(id)}
      />

      <div className="mb-2">
        <LessonRecorder
          subjects={subjects}
          lessons={lessons}
          onLessons={setLessons}
          focusLessonId={focusLessonId}
          chatId={activeChatId}
          onNotes={setMessages}
          onRecordingChange={setLessonRecording}
          onBeforeStart={() => {
            // Whatever else is holding the microphone, let go of it first.
            if (voice.active) voice.stop();
            if (mic.listening) mic.stop();
            if (canSpeak) window.speechSynthesis.cancel();
          }}
        />
      </div>

      {hasBoard(boardSteps) && (
        <ExplainerBoard
          steps={boardSteps}
          spokenIndex={boardIndex}
          onPick={setBoardIndex}
          speaking={voice.speaking}
        />
      )}

      {todayLesson && (
        <div
          className="mb-2 rounded-xl border border-accent/40 bg-accent/5 px-3 py-2.5"
          data-testid="todays-lesson"
        >
          <div className="flex items-center gap-2">
            <GraduationCap className="h-4 w-4 shrink-0 text-accent" />
            <span className="text-xs font-semibold uppercase tracking-wide text-accent">Today&apos;s lesson</span>
          </div>
          <div className="mt-1 flex items-start gap-3">
            {/* The topic wraps rather than truncating: on a phone the one thing
                this card has to say is what today is about. */}
            <span className="min-w-0 flex-1 text-sm font-medium">
              {todayLesson.subjectName ? `${todayLesson.subjectName} · ` : ""}
              {todayLesson.focus}
            </span>
            <Button
              size="sm"
              className="shrink-0"
              onClick={startLesson}
              disabled={pending || uploading}
              data-testid="start-lesson"
            >
              {todayLesson.started ? "Carry on" : "Teach me"}
            </Button>
          </div>
          <p className="mt-1 text-xs text-muted">
            Picked {sourceLine(todayLesson.source, todayLesson.detail)}. It teaches it from your own notes and cards,
            then asks you about it until you can answer without being led.
          </p>
        </div>
      )}

      {messages.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 py-12 text-center text-muted">
          <span className="text-3xl">🎓</span>
          <p className="max-w-md text-sm">
            This one only does school — Cambridge IGCSE and A Level. Press <strong>Voice chat</strong> and talk it through, photograph
            a question, your notes or your own attempt (up to {MAX_PHOTOS_PER_MESSAGE} at once), or attach a PDF past paper. It can also
            put things straight into your app: tell it about a test, work that has been set, or something you don&apos;t get, and it adds it.
          </p>
        </div>
      ) : (
        // A floor on the transcript: with the board up, flex-1 alone squeezed
        // this to a 16px strip showing the top edge of a diagram, which reads
        // as a rendering fault rather than as a conversation underneath.
        <div ref={scrollRef} data-testid="school-ai-messages" className="flex min-h-24 flex-1 flex-col gap-3 overflow-y-auto py-2">
          {messages.map((m) => (
            <div key={m.id} className={`group flex flex-col gap-1 ${m.role === "USER" ? "items-end" : "items-start"}`}>
              {m.imagePaths.length > 0 && (
                <div className="flex max-w-[85%] flex-wrap justify-end gap-1.5">
                  {m.imagePaths.map((path) =>
                    // A PDF has no thumbnail, and an <Image> pointed at one
                    // renders a broken picture — which reads as a file that
                    // failed to send rather than one the tutor read.
                    isDocumentPath(path) ? (
                      <a
                        key={path}
                        href={path}
                        target="_blank"
                        rel="noreferrer"
                        className="flex h-20 w-20 flex-col items-center justify-center gap-1 rounded-lg border border-border bg-surface p-1 text-[10px] text-muted hover:text-accent"
                      >
                        <FileText size={20} />
                        PDF
                      </a>
                    ) : (
                      <a key={path} href={path} target="_blank" rel="noreferrer">
                        <Image
                          src={path}
                          alt="Photo sent to your school AI"
                          width={96}
                          height={96}
                          unoptimized
                          className="h-20 w-20 rounded-lg border border-border object-cover"
                        />
                      </a>
                    )
                  )}
                </div>
              )}
              {editing === m.id ? (
                <form
                  className="flex w-full max-w-[85%] flex-col gap-2 rounded-2xl border border-accent bg-surface p-2"
                  data-testid={`edit-form-${m.id}`}
                  onSubmit={(event) => {
                    event.preventDefault();
                    const next = draft.trim();
                    if (!next && m.imagePaths.length === 0) return;
                    setEditing(null);
                    startEdit(async () => {
                      const updated = await editSchoolAIMessage(m.id, next);
                      setMessages(updated);
                    });
                  }}
                >
                  <textarea
                    value={draft}
                    autoFocus
                    rows={3}
                    maxLength={MAX_EDIT_CHARS}
                    aria-label="Edit your question"
                    onChange={(event) => setDraft(event.target.value)}
                    className="w-full resize-y rounded-lg border border-border bg-surface px-3 py-2 text-sm"
                  />
                  <p className="text-[11px] text-muted">
                    The answer below, and anything after it, is replaced — it was an answer to the old wording.
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="submit" size="sm" variant="secondary">Ask again</Button>
                    <Button type="button" size="sm" variant="outline" onClick={() => setEditing(null)}>
                      Cancel
                    </Button>
                  </div>
                </form>
              ) : (
                <div
                  className={`max-w-[85%] rounded-2xl px-4 py-2.5 ${
                    m.role === "USER" ? "bg-accent text-accent-foreground" : "bg-surface-muted text-foreground"
                  }`}
                >
                  <SafeRender>
                    <AIMessageContent content={m.content} />
                  </SafeRender>
                </div>
              )}
              <span className="flex items-center gap-2 text-[10px] text-muted">
                {format(m.createdAt, "HH:mm")}
                {editing !== m.id && !m.id.startsWith("pending-") && (
                  <MessageActions
                    idSuffix={m.id}
                    disabled={pending || editPending}
                    // Your own questions only. An edited answer would be
                    // this app putting words in Claude's mouth and then
                    // reading them back to it as its own.
                    onEdit={
                      m.role === "USER"
                        ? () => {
                            setDraft(m.content);
                            setEditing(m.id);
                          }
                        : undefined
                    }
                    onDelete={() =>
                      startEdit(async () => {
                        setMessages(await deleteSchoolAIMessage(m.id));
                      })
                    }
                  />
                )}
              </span>
            </div>
          ))}
          {streamed !== null && (
            <div className="group flex flex-col items-start gap-1" data-testid="school-ai-streaming">
              <div className="max-w-[85%] rounded-2xl bg-surface-muted px-4 py-2.5 text-foreground">
                {streamed === "" ? (
                  // Thinking, with nothing written yet. The timer lives in
                  // the bubble rather than below it so the reply does not
                  // jump down the screen the instant the first word lands.
                  <ThinkingTimer label="Reading and thinking…" />
                ) : (
                  <SafeRender>
                    <AIMessageContent content={streamed} />
                  </SafeRender>
                )}
              </div>
            </div>
          )}
          {streamed === null && (pending || editPending) && (
            <ThinkingTimer label={editPending ? "Asking again…" : "Reading and thinking…"} />
          )}
        </div>
      )}

      {reading && (
        <div
          className="mt-2 rounded-xl border border-border bg-surface-muted px-3 py-2"
          data-testid="school-ai-reading"
          data-progress={reading.progress}
        >
          <div className="flex items-center gap-2 text-sm">
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-accent" />
            <span className="min-w-0 flex-1 truncate font-medium">{reading.title}</span>
            <button
              type="button"
              onClick={() => {
                stopReading.current = true;
              }}
              className="shrink-0 rounded-md border border-border px-2 py-0.5 text-xs text-muted hover:text-foreground"
            >
              Stop
            </button>
          </div>
          <p className="mt-1 text-xs text-muted">
            {reading.nextPage > 0
              ? `Read ${reading.nextPage} of ${reading.pageCount} pages`
              : `Reading ${reading.pageCount} pages into notes and cards`}
            {reading.cardCount > 0 ? ` — ${reading.cardCount} cards so far` : ""}
          </p>
          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-border">
            <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${reading.progress}%` }} />
          </div>
        </div>
      )}

      {staged.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5 border-t border-border pt-2" data-testid="school-ai-staged">
          {staged.map((path) => (
            <div key={path} className="relative">
              {isDocumentPath(path) ? (
                <span className="flex h-16 w-16 flex-col items-center justify-center gap-1 rounded-lg border border-border bg-surface text-[10px] text-muted">
                  <FileText size={18} />
                  PDF
                </span>
              ) : (
                <Image
                  src={path}
                  alt="Photo ready to send"
                  width={64}
                  height={64}
                  unoptimized
                  className="h-16 w-16 rounded-lg border border-border object-cover"
                />
              )}
              <button
                type="button"
                onClick={() => removeStaged(path)}
                className="absolute -right-1.5 -top-1.5 rounded-full bg-surface p-0.5 text-muted shadow ring-1 ring-border hover:text-danger"
                title="Remove this file"
              >
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          send(input);
        }}
        className="mt-3 flex gap-2 border-t border-border pt-3"
      >
        {/*
          Beside the box you type in, not in the row of modes above it.
          Attaching a photo and speaking a question are things you do TO a
          message, the way every messenger has them — a camera and a
          microphone either side of where the words go. They sat in the
          toolbar with the settings, which is where you look for how the
          chat behaves, not for how to send this one thing.
        */}
        <Button
          type="button"
          size="md"
          variant="outline"
          onClick={() => fileRef.current?.click()}
          disabled={uploading || pending}
          aria-label={uploading ? "Uploading…" : "Photos / PDF"}
          data-testid="attach"
          title="Photograph a question, your notes or your own working — or attach a PDF past paper or mark scheme"
          className="w-10 shrink-0 px-0"
        >
          {uploading ? <Loader2 size={16} className="animate-spin" /> : <ImagePlus size={16} />}
        </Button>
        <Button
          type="button"
          size="md"
          variant={mic.listening ? "secondary" : "outline"}
          onClick={toggleMic}
          disabled={!mic.supported || pending || lessonRecording}
          data-testid="dictate"
          aria-label={mic.listening ? "Stop & send" : "Dictate"}
          title={
            lessonRecording
              ? "A lesson is being recorded — stop that first, or it will record nothing"
              : mic.supported
                ? "Speak your question instead of typing it"
                : "This browser has no speech recognition"
          }
          className="w-10 shrink-0 px-0"
        >
          {mic.listening ? <MicOff size={16} /> : <Mic size={16} />}
        </Button>
        <input
          name="message"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={mic.listening ? "Listening — just talk…" : "Ask anything, or attach a photo…"}
          disabled={pending}
          className="min-w-0 flex-1 rounded-xl border border-border bg-surface px-3.5 py-2.5 text-sm outline-none focus:ring-2 focus:ring-accent"
        />
        <Button
          type="submit"
          size="md"
          aria-label="Send"
          disabled={pending || uploading || (!input.trim() && staged.length === 0)}
          className="w-10 shrink-0 px-0"
        >
          <Send size={16} />
        </Button>
      </form>
    </div>
  );
}
