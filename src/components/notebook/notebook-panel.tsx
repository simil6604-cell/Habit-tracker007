"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { format } from "date-fns";
import {
  Bold,
  Eraser,
  Heading1,
  Heading2,
  Highlighter,
  Italic,
  List,
  ListOrdered,
  ListTodo,
  Loader2,
  Minus,
  Pen,
  Pencil,
  Plus,
  RemoveFormatting,
  Strikethrough,
  Trash2,
  Type,
  Underline,
  Undo2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSafeTransition } from "@/lib/hooks/use-safe-transition";
import { clientFailureMessage } from "@/lib/utils/action-error";
import {
  blockId,
  emptyNote,
  noteBlockText,
  noteIsEmpty,
  UNTITLED_PAGE,
  type Block,
  type BlockType,
  type NoteDoc,
} from "@/lib/notebook/note-doc";
import { readSpans } from "@/lib/notebook/read-block";
import { writeSpans } from "@/lib/notebook/write-block";
import { PEN_COLORS, type Stroke } from "@/lib/notebook/strokes";
import { DrawingLayer, type DrawingTool } from "./drawing-layer";
import {
  createNotebookPage,
  deleteNotebookPage,
  getNotebookPage,
  listNotebookPages,
  saveNotebookPage,
  setNotebookPageSubject,
  type NotebookPageDetail,
  type NotebookPageSummary,
} from "@/lib/notebook/actions";

/**
 * The notebook.
 *
 * Asked for in one line — somewhere to write everything down by hand, the
 * way OneNote does — and built as two layers on one sheet: typed blocks you
 * can format, and a film over the top you can draw on. Pages down the side,
 * one open at a time.
 *
 * The part worth knowing before changing anything here: the editable
 * elements are NOT rendered by React. React renders an empty <div> per
 * block and this file fills it once, imperatively. That is what keeps the
 * caret where it was — a controlled contentEditable is rewritten on every
 * keystroke, and the caret jumps to the end of the line every time you fix
 * a letter in the middle of a word. So the blocks live in a ref, the state
 * carries only what changes their shape, and `pendingWrites` names the ones
 * whose contents this file is allowed to overwrite.
 */

/** How long after the last keystroke the page is written down. */
const SAVE_AFTER_MS = 900;

type Tool = DrawingTool;

const TYPE_LABELS: { type: BlockType; label: string; icon: typeof Bold }[] = [
  { type: "h1", label: "Heading", icon: Heading1 },
  { type: "h2", label: "Subheading", icon: Heading2 },
  { type: "p", label: "Body text", icon: Type },
  { type: "bullet", label: "Bullet list", icon: List },
  { type: "numbered", label: "Numbered list", icon: ListOrdered },
  { type: "todo", label: "Checklist", icon: ListTodo },
];

const BLOCK_CLASS: Record<BlockType, string> = {
  h1: "text-2xl font-semibold leading-snug",
  h2: "text-lg font-semibold leading-snug",
  p: "text-[15px] leading-relaxed",
  bullet: "text-[15px] leading-relaxed",
  numbered: "text-[15px] leading-relaxed",
  todo: "text-[15px] leading-relaxed",
  divider: "",
};

/**
 * When this page was last written down, or null if nothing has been.
 *
 * A reload used to say "Nothing written yet" over a full page of notes,
 * because the only time anything set the stamp was a save in this tab. The
 * row already knows when it was last touched, so that is what is shown —
 * except on a page that really is blank, where the honest answer is the old
 * one.
 */
function savedStamp(
  page: { doc: NoteDoc; strokes: Stroke[]; title: string | null; updatedAt: Date } | null | undefined
): Date | null {
  if (!page) return null;
  const blank = noteIsEmpty(page.doc) && page.strokes.length === 0 && !page.title;
  return blank ? null : page.updatedAt;
}

export function NotebookPanel({
  initialPages,
  initialPage,
  subjects,
}: {
  initialPages: NotebookPageSummary[];
  initialPage: NotebookPageDetail | null;
  subjects: { id: string; name: string }[];
}) {
  const [pages, setPages] = useState<NotebookPageSummary[]>(initialPages);
  const [pageId, setPageId] = useState<string | null>(initialPage?.id ?? null);
  const [title, setTitle] = useState(initialPage?.title ?? "");
  const [strokes, setStrokes] = useState<Stroke[]>(initialPage?.strokes ?? []);
  const [subjectId, setSubjectId] = useState<string>(initialPage?.subjectId ?? "");
  const [tool, setTool] = useState<Tool>("type");
  const [color, setColor] = useState<string>(PEN_COLORS[0]);
  const [saving, setSaving] = useState(false);
  /*
   * Whether there is anything on screen that is not in the database yet.
   *
   * Shown, rather than kept to ourselves. "Saved 09:30" stays on screen
   * while you carry on typing, which reads as "all of this is safe" and is
   * the exact moment it is not — and a notebook that quietly loses the last
   * paragraph of a lesson is worse than no notebook.
   */
  const [unsaved, setUnsaved] = useState(false);
  const [savedAt, setSavedAt] = useState<Date | null>(() => savedStamp(initialPage));
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, startTransition] = useSafeTransition();

  /** The live document. Not state: see the note at the top of this file. */
  const blocksRef = useRef<Block[]>(initialPage?.doc.blocks ?? emptyNote().blocks);
  /** Bumped when the shape of the page changes, which is when React must redraw it. */
  const [shape, setShape] = useState(0);
  const redraw = useCallback(() => setShape((n) => n + 1), []);

  /** The editable element of each block, by id. */
  const elements = useRef(new Map<string, HTMLDivElement>());
  /** Blocks whose contents this file may overwrite on the next paint. */
  const pendingWrites = useRef(new Set<string>());
  /**
   * Blocks whose contents have been put on screen at least once.
   *
   * The reason this exists, and it cost an afternoon: an inline ref callback
   * is re-run by React on every render, with null first and the element
   * second. The first version wrote the block's stored spans in there, so
   * any render at all — including the one that puts "Unsaved changes" on
   * screen after the first keystroke — rewrote the line from the version
   * held in state and threw the keystroke away. What that looked like was a
   * page that had lost its first letter: "irst page". The ref now only
   * registers the element, and writing happens once, here.
   */
  const written = useRef(new Set<string>());
  /** Where to put the caret once the page has been redrawn. */
  const focusWanted = useRef<{ id: string; at: "start" | "end" } | null>(null);

  const dirty = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const sheetRef = useRef<HTMLDivElement>(null);
  const [sheet, setSheet] = useState({ width: 800, height: 600 });

  // ---------------------------------------------------------------- sizing

  useEffect(() => {
    const el = sheetRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      setSheet({ width: el.clientWidth, height: el.clientHeight });
    });
    observer.observe(el);
    setSheet({ width: el.clientWidth, height: el.clientHeight });
    return () => observer.disconnect();
  }, []);

  // ------------------------------------------------------- writing it down

  const currentDoc = useCallback((): NoteDoc => {
    // Read straight out of the elements: the ref holds what was last read,
    // and the element holds what has been typed since.
    const blocks = blocksRef.current.map((block) => {
      const el = elements.current.get(block.id);
      if (!el || block.type === "divider") return block;
      return { ...block, spans: readSpans(el) };
    });
    blocksRef.current = blocks;
    return { blocks };
  }, []);

  const save = useCallback(async () => {
    if (!pageId) return;
    dirty.current = false;
    setSaving(true);
    try {
      const result = await saveNotebookPage(pageId, currentDoc(), strokes, title.trim() || null);
      if (result) {
        setSavedAt(result.savedAt);
        // Only once it is actually down: anything typed while the save was
        // in flight has already set this again, and must not be cleared.
        if (!dirty.current) setUnsaved(false);
      }
      // The list shows each page's first line, so it is stale the moment
      // anything is typed.
      setPages(await listNotebookPages());
      setNotice(null);
    } catch {
      // Nothing is lost: what is on screen is still what will be sent next
      // time round, and the page says so rather than pretending it saved.
      setNotice(clientFailureMessage("This page"));
    } finally {
      setSaving(false);
    }
  }, [pageId, currentDoc, strokes, title]);

  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  }, [save]);

  const touched = useCallback(() => {
    dirty.current = true;
    setUnsaved(true);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void saveRef.current(), SAVE_AFTER_MS);
  }, []);

  // Strokes are not typed, so they get their own trigger.
  const firstStrokes = useRef(true);
  useEffect(() => {
    if (firstStrokes.current) {
      firstStrokes.current = false;
      return;
    }
    touched();
  }, [strokes, touched]);

  /*
   * Leaving the page with something unsaved.
   *
   * The timer is under a second, but closing a laptop lid is faster than
   * that, and losing the last sentence of a lesson's notes is exactly the
   * thing that makes someone stop trusting a notebook.
   */
  useEffect(() => {
    const flush = () => {
      if (dirty.current) void saveRef.current();
    };
    const onHide = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", flush);
      if (saveTimer.current) clearTimeout(saveTimer.current);
      flush();
    };
  }, []);

  // ------------------------------------------------------------- the pages

  function openPage(id: string) {
    if (id === pageId) return;
    startTransition(async () => {
      if (dirty.current) await saveRef.current();
      const detail = await getNotebookPage(id);
      if (!detail) {
        setPages(await listNotebookPages());
        return;
      }
      blocksRef.current = detail.doc.blocks;
      elements.current.clear();
      written.current.clear();
      setPageId(detail.id);
      setTitle(detail.title ?? "");
      setSubjectId(detail.subjectId ?? "");
      firstStrokes.current = true;
      setStrokes(detail.strokes);
      setSavedAt(savedStamp(detail));
      redraw();
    });
  }

  function newPage() {
    startTransition(async () => {
      if (dirty.current) await saveRef.current();
      const { pages: list, pageId: created } = await createNotebookPage();
      const detail = await getNotebookPage(created);
      setPages(list);
      blocksRef.current = detail?.doc.blocks ?? emptyNote().blocks;
      elements.current.clear();
      written.current.clear();
      setPageId(created);
      setTitle("");
      setSubjectId("");
      firstStrokes.current = true;
      setStrokes([]);
      setSavedAt(savedStamp(detail));
      redraw();
      focusWanted.current = { id: blocksRef.current[0].id, at: "start" };
    });
  }

  function removePage(id: string) {
    startTransition(async () => {
      const list = await deleteNotebookPage(id);
      setPages(list);
      if (id !== pageId) return;
      const next = list[0];
      if (!next) {
        blocksRef.current = emptyNote().blocks;
        elements.current.clear();
        written.current.clear();
        setPageId(null);
        setTitle("");
        setSubjectId("");
        setStrokes([]);
        setSavedAt(null);
        redraw();
        return;
      }
      const detail = await getNotebookPage(next.id);
      blocksRef.current = detail?.doc.blocks ?? emptyNote().blocks;
      elements.current.clear();
      written.current.clear();
      setPageId(next.id);
      setTitle(detail?.title ?? "");
      setSubjectId(detail?.subjectId ?? "");
      firstStrokes.current = true;
      setStrokes(detail?.strokes ?? []);
      setSavedAt(savedStamp(detail));
      redraw();
    });
  }

  // ------------------------------------------------------------ the blocks

  /** The block the caret is in, or the last one. */
  function focusedBlockId(): string | null {
    const active = document.activeElement;
    for (const [id, el] of elements.current) {
      if (el === active || el.contains(active)) return id;
    }
    return blocksRef.current[blocksRef.current.length - 1]?.id ?? null;
  }

  function updateBlocks(next: Block[]) {
    blocksRef.current = next;
    redraw();
    touched();
  }

  function setBlockType(type: BlockType) {
    const id = focusedBlockId();
    if (!id) return;
    const doc = currentDoc();
    updateBlocks(
      doc.blocks.map((block) =>
        block.id === id ? { ...block, type, done: type === "todo" ? block.done : false } : block
      )
    );
    focusWanted.current = { id, at: "end" };
  }

  function insertDivider() {
    const id = focusedBlockId();
    const doc = currentDoc();
    const at = doc.blocks.findIndex((block) => block.id === id);
    const line: Block = { id: blockId(), type: "divider", spans: [], done: false };
    const after: Block = { id: blockId(), type: "p", spans: [], done: false };
    const index = at < 0 ? doc.blocks.length - 1 : at;
    updateBlocks([...doc.blocks.slice(0, index + 1), line, after, ...doc.blocks.slice(index + 1)]);
    focusWanted.current = { id: after.id, at: "start" };
  }

  /**
   * Enter, in the middle of a line as well as at the end of one.
   *
   * The text after the caret is lifted out of the element and becomes the
   * new block, which is what every editor does and what anyone pressing
   * Enter in the middle of a sentence expects.
   */
  function splitBlock(id: string) {
    const el = elements.current.get(id);
    const selection = window.getSelection();
    if (!el || !selection || selection.rangeCount === 0) return;

    const tail = document.createRange();
    tail.setStart(selection.getRangeAt(0).endContainer, selection.getRangeAt(0).endOffset);
    tail.setEndAfter(el.lastChild ?? el);
    const moved = readSpans(tail.extractContents());

    const source = blocksRef.current.find((block) => block.id === id);
    const kind: BlockType =
      source && (source.type === "bullet" || source.type === "numbered" || source.type === "todo")
        ? source.type
        : "p";
    const fresh: Block = { id: blockId(), type: kind, spans: moved, done: false };

    const blocks = blocksRef.current.map((block) =>
      block.id === id ? { ...block, spans: readSpans(el) } : block
    );
    const at = blocks.findIndex((block) => block.id === id);
    updateBlocks([...blocks.slice(0, at + 1), fresh, ...blocks.slice(at + 1)]);
    pendingWrites.current.add(fresh.id);
    focusWanted.current = { id: fresh.id, at: "start" };
  }

  /** Backspace at the very start of a line joins it to the one above. */
  function mergeBack(id: string) {
    const doc = currentDoc();
    const at = doc.blocks.findIndex((block) => block.id === id);
    if (at <= 0) return;
    const above = doc.blocks[at - 1];
    // A divider above is removed instead of merged into — there is nothing
    // to merge into, and pressing Backspace against one should delete it.
    if (above.type === "divider") {
      updateBlocks(doc.blocks.filter((block) => block.id !== above.id));
      focusWanted.current = { id, at: "start" };
      return;
    }
    const joined: Block = { ...above, spans: [...above.spans, ...doc.blocks[at].spans] };
    updateBlocks([...doc.blocks.slice(0, at - 1), joined, ...doc.blocks.slice(at + 1)]);
    pendingWrites.current.add(joined.id);
    elements.current.delete(id);
    written.current.delete(id);
    focusWanted.current = { id: joined.id, at: "end" };
  }

  function toggleTodo(id: string) {
    const doc = currentDoc();
    updateBlocks(doc.blocks.map((block) => (block.id === id ? { ...block, done: !block.done } : block)));
  }

  /**
   * Bold, italic and the rest.
   *
   * `execCommand` is deprecated and is still the only thing in any browser
   * that applies formatting to a selection inside a contentEditable without
   * a thousand lines of selection arithmetic. What it produces is read back
   * through readSpans, which keeps five marks and discards the markup — so
   * what it writes into the DOM never reaches the database.
   */
  function applyFormat(command: string, value?: string) {
    const id = focusedBlockId();
    const el = id ? elements.current.get(id) : null;
    if (!el) return;
    el.focus();
    document.execCommand(command, false, value);
    const doc = currentDoc();
    blocksRef.current = doc.blocks;
    touched();
  }

  function clearFormatting() {
    applyFormat("removeFormat");
    // removeFormat leaves a background colour behind in Chromium, so the
    // highlight is taken off explicitly.
    applyFormat("hiliteColor", "transparent");
  }

  // Writing contents into the elements, and placing the caret, after React
  // has drawn whatever changed shape.
  useLayoutEffect(() => {
    for (const block of blocksRef.current) {
      // Either it was asked for — a merge, a split, a page just opened — or
      // this block has never been on screen before, which is a new line or
      // the first paint.
      if (!pendingWrites.current.has(block.id) && written.current.has(block.id)) continue;
      const el = elements.current.get(block.id);
      if (!el) continue;
      writeSpans(el, block.spans);
      pendingWrites.current.delete(block.id);
      written.current.add(block.id);
    }

    const wanted = focusWanted.current;
    if (!wanted) return;
    focusWanted.current = null;
    const el = elements.current.get(wanted.id);
    if (!el) return;
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(wanted.at === "start");
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }, [shape]);

  const blocks = blocksRef.current;
  const numbering = useMemo(() => {
    // 1., 2., 3. — counted per run, so a numbered list after a paragraph
    // starts again at one rather than carrying on from the list above it.
    const out = new Map<string, number>();
    let count = 0;
    for (const block of blocks) {
      if (block.type !== "numbered") {
        count = 0;
        continue;
      }
      count += 1;
      out.set(block.id, count);
    }
    return out;
  }, [blocks]);

  const drawing = tool !== "type";

  return (
    <div className="flex flex-1 flex-col gap-3 overflow-hidden lg:flex-row">
      {/* ------------------------------------------------------- the pages */}
      <aside className="flex shrink-0 flex-col gap-2 lg:w-60">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Pages</h2>
          <Button type="button" size="sm" variant="secondary" onClick={newPage} disabled={pending} data-testid="notebook-new-page">
            <Plus size={14} />
            New
          </Button>
        </div>
        <ul className="flex gap-2 overflow-x-auto pb-1 lg:max-h-[28rem] lg:flex-col lg:overflow-y-auto" data-testid="notebook-pages">
          {pages.map((page) => (
            <li key={page.id} className="shrink-0 lg:shrink">
              <button
                type="button"
                onClick={() => openPage(page.id)}
                className={`group w-44 rounded-xl border px-3 py-2 text-left lg:w-full ${
                  page.id === pageId
                    ? "border-accent bg-accent text-accent-foreground"
                    : "border-border bg-surface hover:border-accent"
                }`}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="truncate text-sm font-medium">{page.label || UNTITLED_PAGE}</span>
                  <span className="shrink-0 text-[10px] opacity-70">{format(page.updatedAt, "d MMM")}</span>
                </span>
                {page.preview && (
                  <span className="mt-0.5 block truncate text-[11px] opacity-70">{page.preview}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
        {pageId && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => removePage(pageId)}
            disabled={pending}
            data-testid="notebook-delete-page"
          >
            <Trash2 size={14} />
            Delete this page
          </Button>
        )}
      </aside>

      {/* ----------------------------------------------------- the toolbar */}
      <div className="flex min-w-0 flex-1 flex-col gap-2 overflow-hidden">
        <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-border bg-surface p-1.5">
          {([
            { id: "type", label: "Type", icon: Type },
            { id: "pencil", label: "Pencil", icon: Pencil },
            { id: "marker", label: "Marker", icon: Pen },
            { id: "eraser", label: "Eraser", icon: Eraser },
          ] as const).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTool(id)}
              aria-pressed={tool === id}
              data-testid={`notebook-tool-${id}`}
              className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium ${
                tool === id ? "bg-accent text-accent-foreground" : "text-muted hover:bg-surface-muted"
              }`}
            >
              <Icon size={14} />
              {label}
            </button>
          ))}

          {drawing && tool !== "eraser" && (
            <span className="ml-1 flex items-center gap-1">
              {PEN_COLORS.map((swatch) => (
                <button
                  key={swatch}
                  type="button"
                  aria-label={`Ink colour ${swatch}`}
                  aria-pressed={color === swatch}
                  onClick={() => setColor(swatch)}
                  style={{ background: swatch }}
                  className={`h-5 w-5 rounded-full border-2 ${color === swatch ? "border-foreground" : "border-transparent"}`}
                />
              ))}
            </span>
          )}

          {drawing && strokes.length > 0 && (
            <button
              type="button"
              onClick={() => setStrokes((all) => all.slice(0, -1))}
              title="Undo the last stroke"
              className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-muted hover:bg-surface-muted"
            >
              <Undo2 size={14} />
              Undo stroke
            </button>
          )}

          <span
            className="ml-auto flex items-center gap-1.5 pr-1 text-[11px] text-muted"
            data-testid="notebook-save-state"
            data-dirty={unsaved || saving ? "true" : "false"}
          >
            {saving ? (
              <>
                <Loader2 size={12} className="animate-spin" />
                Saving…
              </>
            ) : unsaved ? (
              "Unsaved changes"
            ) : savedAt ? (
              `Saved ${format(savedAt, "HH:mm")}`
            ) : (
              "Nothing written yet"
            )}
          </span>
        </div>

        {!drawing && (
          <div className="flex flex-wrap items-center gap-1 rounded-xl border border-border bg-surface p-1.5" data-testid="notebook-format-bar">
            {TYPE_LABELS.map(({ type, label, icon: Icon }) => (
              <ToolButton key={type} label={label} onClick={() => setBlockType(type)} testId={`notebook-block-${type}`}>
                <Icon size={15} />
              </ToolButton>
            ))}
            <span className="mx-1 h-5 w-px bg-border" />
            <ToolButton label="Bold" onClick={() => applyFormat("bold")} testId="notebook-bold">
              <Bold size={15} />
            </ToolButton>
            <ToolButton label="Italic" onClick={() => applyFormat("italic")} testId="notebook-italic">
              <Italic size={15} />
            </ToolButton>
            <ToolButton label="Underline" onClick={() => applyFormat("underline")} testId="notebook-underline">
              <Underline size={15} />
            </ToolButton>
            <ToolButton label="Strikethrough" onClick={() => applyFormat("strikeThrough")} testId="notebook-strike">
              <Strikethrough size={15} />
            </ToolButton>
            <ToolButton label="Highlight" onClick={() => applyFormat("hiliteColor", "#fde68a")} testId="notebook-highlight">
              <Highlighter size={15} />
            </ToolButton>
            <span className="mx-1 h-5 w-px bg-border" />
            <ToolButton label="Divider" onClick={insertDivider} testId="notebook-divider">
              <Minus size={15} />
            </ToolButton>
            <ToolButton label="Clear formatting" onClick={clearFormatting} testId="notebook-clear-format">
              <RemoveFormatting size={15} />
            </ToolButton>
          </div>
        )}

        {notice && (
          <p className="rounded-lg border border-border bg-surface-muted px-3 py-2 text-xs text-muted" role="status">
            {notice}
          </p>
        )}

        {/* ------------------------------------------------------- the page */}
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div
            ref={sheetRef}
            data-testid="notebook-sheet"
            className="note-sheet relative min-h-[28rem] rounded-2xl border border-border bg-surface px-5 py-6 sm:px-8"
          >
            <input
              value={title}
              onChange={(event) => {
                setTitle(event.target.value);
                touched();
              }}
              placeholder={UNTITLED_PAGE}
              aria-label="Page title"
              data-testid="notebook-title"
              disabled={!pageId}
              className="w-full border-0 bg-transparent text-2xl font-semibold outline-none placeholder:text-muted/60"
            />

            {subjects.length > 0 && (
              <label className="mt-1 flex items-center gap-2 text-[11px] text-muted">
                Subject
                <select
                  value={subjectId}
                  disabled={!pageId || pending}
                  aria-label="Which subject this page belongs to"
                  data-testid="notebook-subject"
                  onChange={(event) => {
                    const next = event.target.value;
                    setSubjectId(next);
                    if (!pageId) return;
                    startTransition(async () => {
                      setPages(await setNotebookPageSubject(pageId, next || null));
                    });
                  }}
                  className="rounded-md border border-border bg-surface px-1.5 py-0.5 text-[11px]"
                >
                  <option value="">None</option>
                  {subjects.map((subject) => (
                    <option key={subject.id} value={subject.id}>
                      {subject.name}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <div className="mt-3 flex flex-col gap-1">
              {blocks.map((block) => {
                if (block.type === "divider") {
                  return <hr key={block.id} className="my-3 border-border" data-testid="notebook-block-divider" />;
                }
                return (
                  <div key={block.id} className="flex items-start gap-2">
                    {block.type === "bullet" && <span className="mt-[0.45rem] text-muted">•</span>}
                    {block.type === "numbered" && (
                      <span className="mt-[0.15rem] w-5 shrink-0 text-right text-sm text-muted">
                        {numbering.get(block.id)}.
                      </span>
                    )}
                    {block.type === "todo" && (
                      <input
                        type="checkbox"
                        checked={block.done}
                        onChange={() => toggleTodo(block.id)}
                        aria-label="Done"
                        className="mt-[0.35rem] h-4 w-4 accent-[var(--accent)]"
                      />
                    )}
                    <div
                      // Filled by hand, never by React — see the note at the
                      // top of this file.
                      ref={(el) => {
                        // Registration only. Never writing — see `written`.
                        if (el) elements.current.set(block.id, el);
                        else elements.current.delete(block.id);
                      }}
                      contentEditable={Boolean(pageId)}
                      suppressContentEditableWarning
                      role="textbox"
                      aria-label="Note text"
                      data-block-id={block.id}
                      data-testid="notebook-block"
                      onInput={touched}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && !event.shiftKey) {
                          event.preventDefault();
                          splitBlock(block.id);
                          return;
                        }
                        if (event.key === "Backspace") {
                          const selection = window.getSelection();
                          const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
                          // Only at the very start of an unselected line:
                          // anywhere else Backspace is just Backspace.
                          if (range?.collapsed && range.startOffset === 0) {
                            const el = elements.current.get(block.id);
                            const first = el?.firstChild;
                            const atStart = !first || range.startContainer === el || range.startContainer === first;
                            if (atStart) {
                              event.preventDefault();
                              mergeBack(block.id);
                            }
                          }
                        }
                      }}
                      className={`min-w-0 flex-1 outline-none ${BLOCK_CLASS[block.type]} ${
                        block.type === "todo" && block.done ? "text-muted line-through" : ""
                      } empty:before:text-muted/50 empty:before:content-[attr(data-placeholder)]`}
                      data-placeholder={
                        blocks.length === 1 && noteBlockText(block) === "" ? "Start writing…" : ""
                      }
                    />
                  </div>
                );
              })}
            </div>

            <DrawingLayer
              strokes={strokes}
              tool={tool}
              color={color}
              onChange={setStrokes}
              width={sheet.width}
              height={sheet.height}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

function ToolButton({
  label,
  onClick,
  testId,
  children,
}: {
  label: string;
  onClick: () => void;
  testId: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      data-testid={testId}
      // The caret has to stay where it is: a button that takes focus first
      // applies its formatting to nothing at all.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className="rounded-lg p-1.5 text-muted hover:bg-surface-muted hover:text-foreground"
    >
      {children}
    </button>
  );
}
