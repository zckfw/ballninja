import type { CubicSegment, Vec2 } from '../types';

export function evalCubic(seg: CubicSegment, t: number): Vec2 {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  const a = mt2 * mt;
  const b = 3 * mt2 * t;
  const c = 3 * mt * t2;
  const d = t2 * t;
  return {
    x: a * seg.p0.x + b * seg.p1.x + c * seg.p2.x + d * seg.p3.x,
    y: a * seg.p0.y + b * seg.p1.y + c * seg.p2.y + d * seg.p3.y,
  };
}

export function evalCubicDerivative(seg: CubicSegment, t: number): Vec2 {
  const mt = 1 - t;
  const a = 3 * mt * mt;
  const b = 6 * mt * t;
  const c = 3 * t * t;
  return {
    x: a * (seg.p1.x - seg.p0.x) + b * (seg.p2.x - seg.p1.x) + c * (seg.p3.x - seg.p2.x),
    y: a * (seg.p1.y - seg.p0.y) + b * (seg.p2.y - seg.p1.y) + c * (seg.p3.y - seg.p2.y),
  };
}

export function evalCubicSecondDerivative(seg: CubicSegment, t: number): Vec2 {
  const mt = 1 - t;
  const a = 6 * mt;
  const b = 6 * t;
  return {
    x: a * (seg.p2.x - 2 * seg.p1.x + seg.p0.x) + b * (seg.p3.x - 2 * seg.p2.x + seg.p1.x),
    y: a * (seg.p2.y - 2 * seg.p1.y + seg.p0.y) + b * (seg.p3.y - 2 * seg.p2.y + seg.p1.y),
  };
}

// 5-point Gauss-Legendre quadrature nodes and weights on [0, 1]
const GL_NODES = [
  0.046910077030668, 0.2307653449471585, 0.5, 0.7692346550528415, 0.953089922969332,
] as const;

const GL_WEIGHTS = [
  0.1184634425280945, 0.2393143352496832, 0.2844444444444444, 0.2393143352496832,
  0.1184634425280945,
] as const;

/**
 * Accurate arc length of a cubic Bézier segment using 5-point Gauss-Legendre quadrature.
 */
export function cubicArcLength(seg: CubicSegment): number {
  let len = 0;
  for (let i = 0; i < 5; i++) {
    const node = GL_NODES[i] ?? 0.5;
    const weight = GL_WEIGHTS[i] ?? 0;
    const d = evalCubicDerivative(seg, node);
    len += weight * Math.hypot(d.x, d.y);
  }
  return len;
}

export function strokeArcLength(segments: readonly CubicSegment[]): number {
  let total = 0;
  for (const seg of segments) {
    total += cubicArcLength(seg);
  }
  return total;
}

/**
 * Integrated squared curvature proxy (bending energy) of a cubic Bézier segment.
 * Penalizes sharp kinks and excessive waviness while permitting smooth organic curves.
 */
export function cubicBendingEnergy(seg: CubicSegment): number {
  let energy = 0;
  for (let i = 0; i < 5; i++) {
    const t = GL_NODES[i] ?? 0.5;
    const weight = GL_WEIGHTS[i] ?? 0;
    const d1 = evalCubicDerivative(seg, t);
    const d2 = evalCubicSecondDerivative(seg, t);
    const speedSq = d1.x * d1.x + d1.y * d1.y;
    if (speedSq < 1e-6) continue;
    const cross = d1.x * d2.y - d1.y * d2.x;
    const kappaSq = (cross * cross) / (speedSq * speedSq * speedSq);
    // Clamp extreme cusp singularities so optimization remains smooth
    energy += weight * Math.min(kappaSq, 64) * Math.sqrt(speedSq);
  }
  return energy;
}

export interface FlattenedSegment {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly halfWidth: number;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

/**
 * Flattens cubic Bézier segments into small line capsules for fast exact SDF queries
 * and rasterization.
 */
export function flattenCubicSegments(
  segments: readonly CubicSegment[],
  baseWidth: number,
  segmentWidths?: readonly number[],
  subdivisionsPerSegment = 10,
): FlattenedSegment[] {
  const out: FlattenedSegment[] = [];
  for (let s = 0; s < segments.length; s++) {
    const seg = segments[s];
    if (!seg) continue;
    const width = segmentWidths?.[s] ?? baseWidth;
    const halfW = width * 0.5;
    const segLen = cubicArcLength(seg);
    const steps = Math.max(2, Math.min(20, Math.ceil(segLen * 5) || subdivisionsPerSegment));

    let prev = seg.p0;
    for (let i = 1; i <= steps; i++) {
      const next = i === steps ? seg.p3 : evalCubic(seg, i / steps);
      out.push({
        x0: prev.x,
        y0: prev.y,
        x1: next.x,
        y1: next.y,
        halfWidth: halfW,
        minX: Math.min(prev.x, next.x) - halfW,
        minY: Math.min(prev.y, next.y) - halfW,
        maxX: Math.max(prev.x, next.x) + halfW,
        maxY: Math.max(prev.y, next.y) + halfW,
      });
      prev = next;
    }
  }
  return out;
}

/**
 * Squared distance from point (px, py) to line segment (x0, y0)-(x1, y1),
 * plus parameter t in [0, 1].
 */
export function pointToLineSegmentDistSq(
  px: number,
  py: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): { distSq: number; t: number; cx: number; cy: number } {
  const vx = x1 - x0;
  const vy = y1 - y0;
  const lenSq = vx * vx + vy * vy;
  let t = 0;
  if (lenSq > 1e-10) {
    t = ((px - x0) * vx + (py - y0) * vy) / lenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }
  const cx = x0 + t * vx;
  const cy = y0 + t * vy;
  const dx = px - cx;
  const dy = py - cy;
  return { distSq: dx * dx + dy * dy, t, cx, cy };
}

/**
 * Exact signed distance from point (px, py) to a capsule (line segment with round caps).
 * Negative values are inside the inked stroke; positive values are outside.
 */
export function pointToCapsuleSdf(px: number, py: number, cap: FlattenedSegment): number {
  const { distSq } = pointToLineSegmentDistSq(px, py, cap.x0, cap.y0, cap.x1, cap.y1);
  return Math.sqrt(distSq) - cap.halfWidth;
}

/**
 * Builds a smooth Catmull-Rom cubic spline passing cleanly through all waypoints.
 */
export function catmullRomToCubics(points: readonly Vec2[], tension = 0.5): CubicSegment[] {
  if (points.length < 2) return [];
  if (points.length === 2) {
    const a = points[0];
    const b = points[1];
    if (!a || !b) return [];
    return [
      {
        p0: a,
        p1: { x: a.x + (b.x - a.x) / 3, y: a.y + (b.y - a.y) / 3 },
        p2: { x: a.x + (2 * (b.x - a.x)) / 3, y: a.y + (2 * (b.y - a.y)) / 3 },
        p3: b,
      },
    ];
  }

  const segs: CubicSegment[] = [];
  const scale = tension / 3;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    if (!p0 || !p1 || !p2 || !p3) continue;

    segs.push({
      p0: p1,
      p1: {
        x: p1.x + (p2.x - p0.x) * scale,
        y: p1.y + (p2.y - p0.y) * scale,
      },
      p2: {
        x: p2.x - (p3.x - p1.x) * scale,
        y: p2.y - (p3.y - p1.y) * scale,
      },
      p3: p2,
    });
  }
  return segs;
}

export function transformPoint(
  p: Vec2,
  tx: number,
  ty: number,
  scaleX: number,
  scaleY: number,
  rotationRad: number,
  pivotX = 0.5,
  pivotY = 0.5,
): Vec2 {
  const lx = (p.x - pivotX) * scaleX;
  const ly = (p.y - pivotY) * scaleY;
  const cos = Math.cos(rotationRad);
  const sin = Math.sin(rotationRad);
  return {
    x: tx + pivotX * scaleX + lx * cos - ly * sin,
    y: ty + pivotY * scaleY + lx * sin + ly * cos,
  };
}

export function transformCubic(
  seg: CubicSegment,
  tx: number,
  ty: number,
  scaleX: number,
  scaleY: number,
  rotationRad: number,
  pivotX = 0.5,
  pivotY = 0.5,
): CubicSegment {
  return {
    p0: transformPoint(seg.p0, tx, ty, scaleX, scaleY, rotationRad, pivotX, pivotY),
    p1: transformPoint(seg.p1, tx, ty, scaleX, scaleY, rotationRad, pivotX, pivotY),
    p2: transformPoint(seg.p2, tx, ty, scaleX, scaleY, rotationRad, pivotX, pivotY),
    p3: transformPoint(seg.p3, tx, ty, scaleX, scaleY, rotationRad, pivotX, pivotY),
  };
}

export function cubicSegmentsToSvgPath(segments: readonly CubicSegment[]): string {
  const first = segments[0];
  if (!first) return '';
  const fmt = (n: number): string => Number(n.toFixed(2)).toString();
  let d = `M${fmt(first.p0.x)} ${fmt(first.p0.y)}`;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (!seg) continue;
    if (i > 0) {
      const prev = segments[i - 1];
      if (prev && Math.hypot(seg.p0.x - prev.p3.x, seg.p0.y - prev.p3.y) > 1e-3) {
        d += `M${fmt(seg.p0.x)} ${fmt(seg.p0.y)}`;
      }
    }
    d += `C${fmt(seg.p1.x)} ${fmt(seg.p1.y)} ${fmt(seg.p2.x)} ${fmt(seg.p2.y)} ${fmt(seg.p3.x)} ${fmt(seg.p3.y)}`;
  }
  return d;
}
