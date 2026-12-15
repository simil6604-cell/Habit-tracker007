/**
 * What is drawn on a page by hand.
 *
 * Kept apart from the words rather than mixed into them: handwriting and
 * typing are two layers on the same sheet, which is how it works on paper
 * and how it works in OneNote. A stroke is a list of points, so it is
 * drawn back as an SVG polyline — React elements, never markup — and it
 * stays sharp at any width the phone happens to be.
 */

export const PEN_TOOLS = ["pencil", "marker"] as const;
export type PenTool = (typeof PEN_TOOLS)[number];

export type Stroke = {
  tool: PenTool;
  color: string;
  width: number;
  /** x, y, x, y … in page coordinates. Flat, because this is stored as JSON on every save. */
  points: number[];
};

/** Enough for a page of handwriting; past this the page would take a second to open. */
export const MAX_STROKES = 1_500;
export const MAX_POINTS_PER_STROKE = 4_000;

/** Only colours this app offers, so nothing out of a stored file reaches a style attribute. */
export const PEN_COLORS = ["#1f2937", "#2563eb", "#dc2626", "#16a34a", "#f59e0b", "#7c3aed"] as const;

/** Marker is fat and see-through; pencil is thin and solid. */
export const PEN_WIDTHS: Record<PenTool, number> = { pencil: 2.5, marker: 14 };
export const PEN_OPACITY: Record<PenTool, number> = { pencil: 1, marker: 0.35 };

function cleanColor(value: unknown): string {
  return typeof value === "string" && (PEN_COLORS as readonly string[]).includes(value)
    ? value
    : PEN_COLORS[0];
}

function cleanPoints(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const points: number[] = [];
  for (const entry of value) {
    if (points.length >= MAX_POINTS_PER_STROKE) break;
    // Infinity and NaN both serialise to null through JSON, and either one
    // in a polyline silently blanks the whole stroke.
    if (typeof entry !== "number" || !Number.isFinite(entry)) return [];
    points.push(Math.round(entry * 10) / 10);
  }
  // A dangling coordinate is half a point, which is not a point.
  if (points.length % 2 === 1) points.pop();
  return points;
}

export function parseStrokes(stored: string | null | undefined): Stroke[] {
  if (!stored) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const strokes: Stroke[] = [];
  for (const entry of parsed) {
    if (strokes.length >= MAX_STROKES) break;
    if (!entry || typeof entry !== "object") continue;
    const { tool, color, width, points } = entry as Record<string, unknown>;
    const pen: PenTool = (PEN_TOOLS as readonly string[]).includes(tool as string) ? (tool as PenTool) : "pencil";
    const cleaned = cleanPoints(points);
    // One point is a dot, which is a legitimate thing to draw; none is not.
    if (cleaned.length < 2) continue;
    strokes.push({
      tool: pen,
      color: cleanColor(color),
      width:
        typeof width === "number" && Number.isFinite(width) && width > 0
          ? Math.min(40, Math.round(width * 10) / 10)
          : PEN_WIDTHS[pen],
      points: cleaned,
    });
  }
  return strokes;
}

export function serializeStrokes(strokes: Stroke[]): string {
  return JSON.stringify(parseStrokes(JSON.stringify(strokes)));
}

/** The flat list as SVG's points attribute wants it. */
export function pointsAttribute(points: number[]): string {
  const pairs: string[] = [];
  for (let i = 0; i + 1 < points.length; i += 2) pairs.push(`${points[i]},${points[i + 1]}`);
  return pairs.join(" ");
}

/** How far a point is from a line segment, squared — no square root needed to compare. */
function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const vx = bx - ax;
  const vy = by - ay;
  const length = vx * vx + vy * vy;
  // A segment of no length is a point, which is a legitimate thing to draw.
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / length));
  const dx = px - (ax + t * vx);
  const dy = py - (ay + t * vy);
  return dx * dx + dy * dy;
}

/**
 * Whether the eraser, dragged to this point, has caught this stroke.
 *
 * Measured against the segments between the points, not against the points
 * themselves. The first version did the cheap thing and compared points, on
 * the reasoning that a stroke is sampled densely while it is drawn — which
 * is true of handwriting and false of one fast straight drag, where the
 * whole line is two points a hundred apart. The eraser then went straight
 * through the middle of it and took nothing off. Caught by a test that drew
 * exactly that line.
 *
 * It costs four multiplications per segment and no square root, because
 * everything here is compared squared.
 */
export function strokeHit(stroke: Stroke, x: number, y: number, radius: number): boolean {
  const reach = radius + stroke.width / 2;
  const squared = reach * reach;
  const points = stroke.points;
  if (points.length === 2) {
    const dx = points[0] - x;
    const dy = points[1] - y;
    return dx * dx + dy * dy <= squared;
  }
  for (let i = 0; i + 3 < points.length; i += 2) {
    if (distanceToSegment(x, y, points[i], points[i + 1], points[i + 2], points[i + 3]) <= squared) return true;
  }
  return false;
}

/** How far from a stroke the eraser still catches it. */
export const ERASER_RADIUS = 12;
