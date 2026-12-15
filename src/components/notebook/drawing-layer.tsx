"use client";

import { useRef, useState } from "react";
import {
  ERASER_RADIUS,
  PEN_OPACITY,
  PEN_WIDTHS,
  pointsAttribute,
  strokeHit,
  type PenTool,
  type Stroke,
} from "@/lib/notebook/strokes";

/**
 * The handwriting layer.
 *
 * A sheet of transparent film over the typed page: switch to a pen and you
 * draw on it, switch back to Type and it lets every tap through to the words
 * underneath. That is most of what makes this a notebook rather than a text
 * box — a circled term, an arrow from one line to another, a sketch of the
 * graph, none of which can be typed.
 *
 * Drawn as SVG polylines built by React, never as markup: a stored stroke is
 * a list of numbers and a colour out of a fixed set, so nothing that was
 * saved can come back as anything but a line.
 */

/**
 * The width a drawing is described in.
 *
 * Stored in these units rather than in screen pixels, so a page drawn on a
 * phone is the same drawing on a laptop instead of a scribble in the corner
 * of it. The sheet's real width scales to this on the way in and back on the
 * way out.
 */
export const LOGICAL_WIDTH = 800;

/** How far the pointer must travel before another point is recorded. */
const MIN_STEP = 1.2;

export type DrawingTool = "type" | PenTool | "eraser";

export function DrawingLayer({
  strokes,
  tool,
  color,
  onChange,
  width,
  height,
}: {
  strokes: Stroke[];
  tool: DrawingTool;
  color: string;
  onChange: (strokes: Stroke[]) => void;
  /** The sheet in CSS pixels, so the film covers exactly the page and nothing else. */
  width: number;
  height: number;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  /** The stroke being drawn right now, kept out of the saved list until it is finished. */
  const [live, setLive] = useState<Stroke | null>(null);
  const drawing = useRef(false);

  const drawable = tool !== "type";
  const scale = LOGICAL_WIDTH / Math.max(1, width);
  const logicalHeight = Math.max(1, height) * scale;

  /** The pointer, in the units a stroke is stored in. */
  function at(event: React.PointerEvent): { x: number; y: number } | null {
    const box = svgRef.current?.getBoundingClientRect();
    if (!box || box.width === 0) return null;
    const live = LOGICAL_WIDTH / box.width;
    return { x: (event.clientX - box.left) * live, y: (event.clientY - box.top) * live };
  }

  function erase(x: number, y: number) {
    const left = strokes.filter((stroke) => !strokeHit(stroke, x, y, ERASER_RADIUS));
    if (left.length !== strokes.length) onChange(left);
  }

  function down(event: React.PointerEvent) {
    if (!drawable) return;
    const point = at(event);
    if (!point) return;
    // Captured, so a stroke that leaves the sheet mid-letter still finishes
    // here instead of staying open until the pointer comes back.
    event.currentTarget.setPointerCapture(event.pointerId);
    drawing.current = true;
    if (tool === "eraser") {
      erase(point.x, point.y);
      return;
    }
    setLive({ tool, color, width: PEN_WIDTHS[tool], points: [point.x, point.y] });
  }

  function move(event: React.PointerEvent) {
    if (!drawing.current || !drawable) return;
    const point = at(event);
    if (!point) return;
    if (tool === "eraser") {
      erase(point.x, point.y);
      return;
    }
    setLive((current) => {
      if (!current) return current;
      const end = current.points.length;
      const dx = point.x - current.points[end - 2];
      const dy = point.y - current.points[end - 1];
      // Otherwise every pointer event is a point, which on a trackpad is
      // hundreds for one letter and a page that takes a moment to open.
      if (dx * dx + dy * dy < MIN_STEP * MIN_STEP) return current;
      return { ...current, points: [...current.points, point.x, point.y] };
    });
  }

  function up() {
    if (!drawing.current) return;
    drawing.current = false;
    setLive((current) => {
      if (current && current.points.length >= 2) onChange([...strokes, current]);
      return null;
    });
  }

  return (
    <svg
      ref={svgRef}
      data-testid="notebook-drawing"
      viewBox={`0 0 ${LOGICAL_WIDTH} ${logicalHeight}`}
      className="absolute inset-0 h-full w-full"
      style={{
        // Transparent to taps while typing: this film covers the words, and a
        // notebook you cannot put the caret in is not a notebook.
        pointerEvents: drawable ? "auto" : "none",
        touchAction: drawable ? "none" : "auto",
        cursor: tool === "eraser" ? "cell" : drawable ? "crosshair" : "auto",
      }}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    >
      {[...strokes, ...(live ? [live] : [])].map((stroke, index) => (
        <polyline
          key={index}
          points={pointsAttribute(stroke.points)}
          fill="none"
          stroke={stroke.color}
          strokeWidth={stroke.width}
          strokeOpacity={PEN_OPACITY[stroke.tool]}
          // A single tap is one point, which a line cannot draw. Round caps
          // turn that zero-length line into the dot that was meant.
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
    </svg>
  );
}
