import { evaluateStrokeCoverage, type SpatialConstraintField } from '../constraints/field';
import {
  catmullRomToCubics,
  cubicArcLength,
  evalCubic,
  evalCubicDerivative,
  pointToLineSegmentDistSq,
  transformCubic,
} from '../geometry/bezier';
import type { HandwritingLayout, PlacedGlyph } from '../geometry/layout';
import {
  ConstraintClass,
  type CubicSegment,
  type QrMatrixData,
  type Vec2,
  type VectorStroke,
} from '../types';

export interface RefinementConfig {
  readonly level: number;
  readonly letterWidthScale: number;
  readonly maxControlShift: number;
  /**
   * Required white clearance radius around LIGHT module centers.
   * At level 0, halfWidth (~0.23) + lightClearanceRadius (0.21) = 0.44 < 0.50,
   * so smooth strokes glide unbroken along grid-line corridors between adjacent
   * light modules while preserving a >= 0.50-diameter pure white core!
   */
  readonly lightClearanceRadius: number;
  readonly darkTargetCoverage: number;
  readonly doodleWidth: number;
  readonly accentDotWidth: number;
  readonly reinforceDotWidth: number;
}

export const REFINEMENT_LEVELS: readonly RefinementConfig[] = [
  {
    level: 0,
    letterWidthScale: 1.0,
    maxControlShift: 0.48,
    lightClearanceRadius: 0.2,
    darkTargetCoverage: 0.8,
    doodleWidth: 0.56,
    accentDotWidth: 0.66,
    reinforceDotWidth: 0.62,
  },
  {
    level: 1,
    letterWidthScale: 1.02,
    maxControlShift: 0.4,
    lightClearanceRadius: 0.23,
    darkTargetCoverage: 0.86,
    doodleWidth: 0.62,
    accentDotWidth: 0.72,
    reinforceDotWidth: 0.68,
  },
  {
    level: 2,
    letterWidthScale: 1.04,
    maxControlShift: 0.3,
    lightClearanceRadius: 0.26,
    darkTargetCoverage: 0.91,
    doodleWidth: 0.68,
    accentDotWidth: 0.78,
    reinforceDotWidth: 0.74,
  },
  {
    // Reserve the heaviest ink for symbols that still lose fine strokes in a small capture.
    level: 3,
    letterWidthScale: 1.06,
    maxControlShift: 0.22,
    lightClearanceRadius: 0.29,
    darkTargetCoverage: 0.96,
    doodleWidth: 0.74,
    accentDotWidth: 0.84,
    reinforceDotWidth: 0.8,
  },
];

const CORE_SAMPLE_RADIUS = 0.21;

function lerpVec(a: Vec2, b: Vec2, t: number): Vec2 {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function splitCubicAt(seg: CubicSegment, t: number): [CubicSegment, CubicSegment] {
  const p01 = lerpVec(seg.p0, seg.p1, t);
  const p12 = lerpVec(seg.p1, seg.p2, t);
  const p23 = lerpVec(seg.p2, seg.p3, t);
  const p012 = lerpVec(p01, p12, t);
  const p123 = lerpVec(p12, p23, t);
  const p0123 = lerpVec(p012, p123, t);
  return [
    { p0: seg.p0, p1: p01, p2: p012, p3: p0123 },
    { p0: p0123, p1: p123, p2: p23, p3: seg.p3 },
  ];
}

function sliceCubic(seg: CubicSegment, t0: number, t1: number): CubicSegment {
  const [, right] = splitCubicAt(seg, t0);
  const relT = t0 < 1 ? (t1 - t0) / (1 - t0) : 1;
  const [sub] = splitCubicAt(right, Math.max(0, Math.min(1, relT)));
  return sub;
}

function subdivideStrokeSegments(
  segments: readonly CubicSegment[],
  maxSegLen = 1.35,
): CubicSegment[] {
  const out: CubicSegment[] = [];
  const stack: CubicSegment[] = [...segments].reverse();
  while (stack.length > 0) {
    const seg = stack.pop();
    if (!seg) continue;
    if (cubicArcLength(seg) > maxSegLen && out.length + stack.length < 24) {
      const [left, right] = splitCubicAt(seg, 0.5);
      stack.push(right, left);
    } else {
      out.push(seg);
    }
  }
  return out;
}

function isProtectedNonStrict(cls: number): boolean {
  return (
    cls === ConstraintClass.PROTECTED_FORMAT ||
    cls === ConstraintClass.PROTECTED_TIMING ||
    cls === ConstraintClass.PROTECTED_VERSION
  );
}

function isPointTooCloseToProtectedOrLight(
  px: number,
  py: number,
  halfWidth: number,
  field: SpatialConstraintField,
  lightClearanceRadius: number,
): boolean {
  const size = field.size;
  const margin = halfWidth + 0.05;
  if (px < margin || py < margin || px > size - margin || py > size - margin) {
    return true;
  }

  const mx0 = Math.max(0, Math.floor(px) - 1);
  const my0 = Math.max(0, Math.floor(py) - 1);
  const mx1 = Math.min(size - 1, Math.floor(px) + 1);
  const my1 = Math.min(size - 1, Math.floor(py) + 1);

  const strictPad = halfWidth + 0.06;

  for (let my = my0; my <= my1; my++) {
    const row = my * size;
    for (let mx = mx0; mx <= mx1; mx++) {
      const idx = row + mx;
      if (field.strictMask[idx] === 1) {
        const qx = Math.max(mx, Math.min(mx + 1, px));
        const qy = Math.max(my, Math.min(my + 1, py));
        const dSq = (px - qx) * (px - qx) + (py - qy) * (py - qy);
        if (dSq < strictPad * strictPad) return true;
      } else if (field.targetBits[idx] === 0) {
        const extra = isProtectedNonStrict(field.classes[idx] ?? 0) ? 0.04 : 0;
        const safeR = halfWidth + lightClearanceRadius + extra;
        const dx = px - (mx + 0.5);
        const dy = py - (my + 0.5);
        if (dx * dx + dy * dy < safeR * safeR) return true;
      }
    }
  }
  return false;
}

/**
 * Routes a continuous wavy underline through DARK modules in its horizontal band
 * while gliding cleanly along the horizontal grid line across LIGHT columns.
 */
function routeWavyUnderline(
  stroke: VectorStroke,
  field: SpatialConstraintField,
  config: RefinementConfig,
): VectorStroke {
  const first = stroke.segments[0];
  const last = stroke.segments[stroke.segments.length - 1];
  if (!first || !last) return stroke;

  const size = field.size;
  const xStart = Math.max(0.6, Math.min(first.p0.x, last.p3.x));
  const xEnd = Math.min(size - 0.6, Math.max(first.p0.x, last.p3.x));
  const yMid = (first.p0.y + last.p3.y) * 0.5;
  const gridY = Math.max(1, Math.min(size - 1, Math.round(yMid)));
  const rowAbove = gridY - 1;
  const rowBelow = gridY;
  const halfW = stroke.baseWidth * 0.5;

  const waypoints: Vec2[] = [];
  const mxStart = Math.max(0, Math.floor(xStart));
  const mxEnd = Math.min(size - 1, Math.floor(xEnd));

  for (let mx = mxStart; mx <= mxEnd; mx++) {
    const cx = mx + 0.5;
    const aboveIdx = rowAbove >= 0 && rowAbove < size ? rowAbove * size + mx : -1;
    const belowIdx = rowBelow >= 0 && rowBelow < size ? rowBelow * size + mx : -1;

    const aboveStrict = aboveIdx >= 0 && field.strictMask[aboveIdx] === 1;
    const belowStrict = belowIdx >= 0 && field.strictMask[belowIdx] === 1;
    if (aboveStrict && belowStrict) continue;

    const aboveDark = aboveIdx >= 0 && !aboveStrict && field.targetBits[aboveIdx] === 1;
    const belowDark = belowIdx >= 0 && !belowStrict && field.targetBits[belowIdx] === 1;

    let wy = gridY;
    if (aboveDark && !belowDark) {
      wy = rowAbove + 0.5;
    } else if (belowDark && !aboveDark) {
      wy = rowBelow + 0.5;
    } else if (aboveDark && belowDark) {
      // Alternate softly for an organic hand-drawn wave
      wy = (mx & 1) === 0 ? rowAbove + 0.5 : rowBelow + 0.5;
    } else if (aboveStrict) {
      wy = gridY + 0.25;
    } else if (belowStrict) {
      wy = gridY - 0.25;
    } else {
      // Both rows are LIGHT -> glide cleanly along the grid-line corridor!
      wy = gridY;
    }

    if (
      !isPointTooCloseToProtectedOrLight(cx, wy, halfW, field, config.lightClearanceRadius - 0.02)
    ) {
      waypoints.push({ x: cx, y: wy });
    }
  }

  if (waypoints.length < 2) return stroke;

  const segs = catmullRomToCubics(waypoints, 0.36);
  return {
    ...stroke,
    segments: segs,
  };
}

/**
 * Pass 1: Optimizes each glyph's local rigid pose (dx, dy, rotation)
 * to align its strokes onto DARK modules and counters onto LIGHT modules.
 */
function optimizeGlyphPoses(
  layout: HandwritingLayout,
  field: SpatialConstraintField,
  config: RefinementConfig,
): { strokes: VectorStroke[]; glyphs: PlacedGlyph[] } {
  const strokes = layout.strokes.map((s) => {
    if (s.category === 'underline') {
      return routeWavyUnderline(s, field, config);
    }
    return {
      ...s,
      baseWidth: s.category === 'letter' ? s.baseWidth * config.letterWidthScale : s.baseWidth,
      segments: s.segments.map((seg) => ({
        p0: { ...seg.p0 },
        p1: { ...seg.p1 },
        p2: { ...seg.p2 },
        p3: { ...seg.p3 },
      })),
    };
  });

  const glyphs: PlacedGlyph[] = layout.glyphs.map((g) => ({
    ...g,
    counters: g.counters.map((c) => ({ ...c })),
  }));

  const dxOpts = [-0.3, -0.15, 0, 0.15, 0.3];
  const dyOpts = [-0.3, -0.15, 0, 0.15, 0.3];
  const rotOpts = [-0.06, 0, 0.06];
  const size = field.size;

  for (let gi = 0; gi < glyphs.length; gi++) {
    const g = glyphs[gi];
    if (!g) continue;
    const cx = g.x + g.width * 0.5;
    const cy = g.y + g.height * 0.5;

    let bestScore = Infinity;
    let bestDx = 0;
    let bestDy = 0;
    let bestRot = 0;

    for (const dx of dxOpts) {
      for (const dy of dyOpts) {
        for (const rot of rotOpts) {
          let score = 1.6 * (dx * dx + dy * dy) + 5.0 * (rot * rot);

          for (const si of g.strokeIndices) {
            const st = strokes[si];
            if (!st) continue;
            const halfW = st.baseWidth * 0.5;
            for (const seg of st.segments) {
              const tSeg = transformCubic(seg, dx, dy, 1, 1, rot, cx, cy);
              for (let k = 0; k <= 6; k++) {
                const pt = evalCubic(tSeg, k / 6);
                const mx = Math.floor(pt.x);
                const my = Math.floor(pt.y);
                if (mx < 0 || my < 0 || mx >= size || my >= size) {
                  score += 60;
                  continue;
                }
                const idx = my * size + mx;
                if (field.strictMask[idx] === 1) {
                  score += 90;
                  continue;
                }
                const dCenter = Math.hypot(pt.x - (mx + 0.5), pt.y - (my + 0.5));
                const target = field.targetBits[idx] ?? 0;
                if (target === 0) {
                  const pen = Math.max(0, halfW + config.lightClearanceRadius - dCenter);
                  score += pen * pen * 20 * (field.weights[idx] ?? 1);
                } else if (dCenter < halfW + 0.28) {
                  score -= (halfW + 0.28 - dCenter) * 3.0;
                }
              }
            }
          }

          if (score < bestScore) {
            bestScore = score;
            bestDx = dx;
            bestDy = dy;
            bestRot = rot;
          }
        }
      }
    }

    if (bestDx !== 0 || bestDy !== 0 || bestRot !== 0) {
      for (const si of g.strokeIndices) {
        const st = strokes[si];
        if (!st) continue;
        strokes[si] = {
          ...st,
          segments: st.segments.map((seg) =>
            transformCubic(seg, bestDx, bestDy, 1, 1, bestRot, cx, cy),
          ),
        };
      }
      glyphs[gi] = {
        ...g,
        x: g.x + bestDx,
        y: g.y + bestDy,
        rotationRad: g.rotationRad + bestRot,
        counters: g.counters.map((pt) => {
          const lx = pt.x - cx;
          const ly = pt.y - cy;
          const c = Math.cos(bestRot);
          const s = Math.sin(bestRot);
          return {
            x: cx + bestDx + lx * c - ly * s,
            y: cy + bestDy + lx * s + ly * c,
          };
        }),
      };
    }
  }

  return { strokes, glyphs };
}

function computePointForce(
  pt: Vec2,
  orig: Vec2,
  tangent: Vec2,
  halfWidth: number,
  field: SpatialConstraintField,
  config: RefinementConfig,
): Vec2 {
  const size = field.size;
  // Gentle restoring spring keeps letter silhouette faithful while allowing clean corridor shifts
  let fx = (orig.x - pt.x) * 0.16;
  let fy = (orig.y - pt.y) * 0.16;

  const pad = halfWidth + 0.07;
  if (pt.x < pad) fx += (pad - pt.x) * 2.8;
  if (pt.y < pad) fy += (pad - pt.y) * 2.8;
  if (pt.x > size - pad) fx -= (pt.x - (size - pad)) * 2.8;
  if (pt.y > size - pad) fy -= (pt.y - (size - pad)) * 2.8;

  const mx0 = Math.max(0, Math.floor(pt.x) - 1);
  const my0 = Math.max(0, Math.floor(pt.y) - 1);
  const mx1 = Math.min(size - 1, Math.floor(pt.x) + 1);
  const my1 = Math.min(size - 1, Math.floor(pt.y) + 1);

  const lightSafeR = Math.min(0.49, halfWidth + config.lightClearanceRadius + 0.03);
  const strictPad = halfWidth + 0.1;

  for (let my = my0; my <= my1; my++) {
    const row = my * size;
    for (let mx = mx0; mx <= mx1; mx++) {
      const idx = row + mx;
      if (field.strictMask[idx] === 1) {
        const qx = Math.max(mx, Math.min(mx + 1, pt.x));
        const qy = Math.max(my, Math.min(my + 1, pt.y));
        const dx = pt.x - qx;
        const dy = pt.y - qy;
        const d = Math.hypot(dx, dy);
        if (d < strictPad) {
          const push = (strictPad - d) * 3.0;
          if (d > 1e-4) {
            fx += (dx / d) * push;
            fy += (dy / d) * push;
          } else {
            const ox = pt.x - (mx + 0.5);
            const oy = pt.y - (my + 0.5);
            const ol = Math.hypot(ox, oy) || 1;
            fx += (ox / ol) * 0.5;
            fy += (oy / ol) * 0.5;
          }
        }
        continue;
      }

      const cx = mx + 0.5;
      const cy = my + 0.5;
      const dx = pt.x - cx;
      const dy = pt.y - cy;
      const d = Math.hypot(dx, dy);

      if (field.targetBits[idx] === 0) {
        if (d < lightSafeR) {
          const push = (lightSafeR - d) * 1.9 * Math.min(1.8, field.weights[idx] ?? 1);
          if (d > 0.03) {
            fx += (dx / d) * push;
            fy += (dy / d) * push;
          } else {
            const tLen = Math.hypot(tangent.x, tangent.y) || 1;
            const nx = -tangent.y / tLen;
            const ny = tangent.x / tLen;
            const s1x = Math.max(0, Math.min(size - 1, Math.floor(cx + nx)));
            const s1y = Math.max(0, Math.min(size - 1, Math.floor(cy + ny)));
            const sideSign = field.targetBits[s1y * size + s1x] === 1 ? 1 : -1;
            fx += nx * sideSign * push;
            fy += ny * sideSign * push;
          }
        }
      } else {
        // Pull strokes cleanly onto nearby DARK module centers so letters carry QR bits naturally!
        if (d > 0.03 && d < 0.58) {
          const pull = (0.58 - d) * 0.42;
          fx -= (dx / d) * pull;
          fy -= (dy / d) * pull;
        }
      }
    }
  }

  return { x: fx, y: fy };
}

function clampDisplacement(pt: Vec2, orig: Vec2, maxShift: number): Vec2 {
  const dx = pt.x - orig.x;
  const dy = pt.y - orig.y;
  const dist = Math.hypot(dx, dy);
  if (dist <= maxShift) return pt;
  const s = maxShift / dist;
  return { x: orig.x + dx * s, y: orig.y + dy * s };
}

/**
 * Pass 2: Constrained Bézier control-point relaxation.
 * Smoothly aligns curves along grid corridors around LIGHT centers and onto DARK centers.
 */
function relaxStrokeControlPoints(
  strokes: readonly VectorStroke[],
  field: SpatialConstraintField,
  config: RefinementConfig,
): VectorStroke[] {
  return strokes.map((stroke) => {
    const firstSeg = stroke.segments[0];
    const isDot =
      stroke.segments.length === 1 && firstSeg !== undefined && cubicArcLength(firstSeg) < 0.25;
    if (isDot || stroke.category === 'underline') return stroke;

    const origSegs = subdivideStrokeSegments(stroke.segments, 1.3);
    const currSegs: { p0: Vec2; p1: Vec2; p2: Vec2; p3: Vec2 }[] = origSegs.map((s) => ({
      p0: { ...s.p0 },
      p1: { ...s.p1 },
      p2: { ...s.p2 },
      p3: { ...s.p3 },
    }));

    const halfW = stroke.baseWidth * 0.5;
    const maxShift =
      stroke.category === 'letter' ? config.maxControlShift : config.maxControlShift + 0.2;
    const stepSize = 0.26;

    for (let iter = 0; iter < 8; iter++) {
      for (let i = 0; i < currSegs.length; i++) {
        const seg = currSegs[i];
        const orig = origSegs[i];
        if (!seg || !orig) continue;

        const t0 = evalCubicDerivative(seg, 0);
        const t1 = evalCubicDerivative(seg, 0.33);
        const t2 = evalCubicDerivative(seg, 0.67);
        const t3 = evalCubicDerivative(seg, 1);

        if (i === 0) {
          const f0 = computePointForce(seg.p0, orig.p0, t0, halfW, field, config);
          seg.p0 = clampDisplacement(
            { x: seg.p0.x + f0.x * stepSize, y: seg.p0.y + f0.y * stepSize },
            orig.p0,
            maxShift * 0.9,
          );
        }

        const f1 = computePointForce(seg.p1, orig.p1, t1, halfW, field, config);
        seg.p1 = clampDisplacement(
          { x: seg.p1.x + f1.x * stepSize, y: seg.p1.y + f1.y * stepSize },
          orig.p1,
          maxShift,
        );

        const f2 = computePointForce(seg.p2, orig.p2, t2, halfW, field, config);
        seg.p2 = clampDisplacement(
          { x: seg.p2.x + f2.x * stepSize, y: seg.p2.y + f2.y * stepSize },
          orig.p2,
          maxShift,
        );

        const f3 = computePointForce(seg.p3, orig.p3, t3, halfW, field, config);
        const endLimit = i === currSegs.length - 1 ? maxShift * 0.9 : maxShift;
        seg.p3 = clampDisplacement(
          { x: seg.p3.x + f3.x * stepSize, y: seg.p3.y + f3.y * stepSize },
          orig.p3,
          endLimit,
        );
        if (i + 1 < currSegs.length) {
          const nextOrig = origSegs[i + 1];
          const nextCurr = currSegs[i + 1];
          if (
            nextOrig &&
            nextCurr &&
            Math.hypot(nextOrig.p0.x - orig.p3.x, nextOrig.p0.y - orig.p3.y) < 1e-3
          ) {
            nextCurr.p0 = { ...seg.p3 };
          }
        }
      }

      // Preserve smooth C1 pen flow across interior knots
      for (let i = 0; i < currSegs.length - 1; i++) {
        const a = currSegs[i];
        const b = currSegs[i + 1];
        if (!a || !b) continue;
        if (Math.hypot(a.p3.x - b.p0.x, a.p3.y - b.p0.y) > 1e-3) continue;
        const k = a.p3;
        const vInX = k.x - a.p2.x;
        const vInY = k.y - a.p2.y;
        const vOutX = b.p1.x - k.x;
        const vOutY = b.p1.y - k.y;
        const lIn = Math.hypot(vInX, vInY);
        const lOut = Math.hypot(vOutX, vOutY);
        if (lIn < 1e-4 || lOut < 1e-4) continue;
        const avgX = vInX / lIn + vOutX / lOut;
        const avgY = vInY / lIn + vOutY / lOut;
        const avgL = Math.hypot(avgX, avgY);
        if (avgL < 0.25) continue;
        const ux = avgX / avgL;
        const uy = avgY / avgL;
        const blend = 0.35;
        a.p2 = {
          x: a.p2.x * (1 - blend) + (k.x - ux * lIn) * blend,
          y: a.p2.y * (1 - blend) + (k.y - uy * lIn) * blend,
        };
        b.p1 = {
          x: b.p1.x * (1 - blend) + (k.x + ux * lOut) * blend,
          y: b.p1.y * (1 - blend) + (k.y + uy * lOut) * blend,
        };
      }
    }

    return { ...stroke, segments: currSegs };
  });
}

function countSegmentCollisions(
  seg: CubicSegment,
  halfWidth: number,
  field: SpatialConstraintField,
  lightClearanceRadius: number,
  samples = 18,
): number {
  let hits = 0;
  for (let i = 0; i <= samples; i++) {
    const pt = evalCubic(seg, i / samples);
    if (isPointTooCloseToProtectedOrLight(pt.x, pt.y, halfWidth, field, lightClearanceRadius)) {
      hits++;
    }
  }
  return hits;
}

/**
 * Pass 3: Continuous light-core clearance.
 * First attempts smooth perpendicular bows AND mild pen-pressure tapering so strokes
 * remain unbroken. Only splits a sub-interval as a last resort if boxed in on both sides.
 */
function ensureCleanLightClearance(
  strokes: readonly VectorStroke[],
  field: SpatialConstraintField,
  config: RefinementConfig,
): VectorStroke[] {
  const result: VectorStroke[] = [];
  const clearR = config.lightClearanceRadius - 0.02;

  for (const stroke of strokes) {
    const halfW = stroke.baseWidth * 0.5;
    const s0 = stroke.segments[0];
    const isTinyDot = stroke.segments.length === 1 && s0 !== undefined && cubicArcLength(s0) < 0.25;

    if (isTinyDot && s0) {
      const mid = evalCubic(s0, 0.5);
      if (!isPointTooCloseToProtectedOrLight(mid.x, mid.y, halfW, field, clearR)) {
        result.push(stroke);
      } else {
        let placed = false;
        const angles = [0, 0.78, 1.57, 2.35, 3.14, 3.92, 4.71, 5.5];
        for (const r of [0.22, 0.36, 0.48]) {
          for (const ang of angles) {
            const dx = Math.cos(ang) * r;
            const dy = Math.sin(ang) * r;
            if (!isPointTooCloseToProtectedOrLight(mid.x + dx, mid.y + dy, halfW, field, clearR)) {
              result.push({
                ...stroke,
                segments: [
                  {
                    p0: { x: s0.p0.x + dx, y: s0.p0.y + dy },
                    p1: { x: s0.p1.x + dx, y: s0.p1.y + dy },
                    p2: { x: s0.p2.x + dx, y: s0.p2.y + dy },
                    p3: { x: s0.p3.x + dx, y: s0.p3.y + dy },
                  },
                ],
              });
              placed = true;
              break;
            }
          }
          if (placed) break;
        }
      }
      continue;
    }

    const cleanSubChains: { segs: CubicSegment[]; width: number }[] = [];
    let currentChain: CubicSegment[] = [];
    let currentWidth = stroke.baseWidth;

    const flushChain = (): void => {
      if (currentChain.length > 0) {
        cleanSubChains.push({ segs: currentChain, width: currentWidth });
        currentChain = [];
        currentWidth = stroke.baseWidth;
      }
    };

    for (const seg of stroke.segments) {
      const baseHits = countSegmentCollisions(seg, halfW, field, clearR, 18);
      if (baseHits === 0) {
        currentChain.push(seg);
        continue;
      }

      // 1. Try smooth perpendicular bow detour (including slight endpoint shift along normal)
      const chordX = seg.p3.x - seg.p0.x;
      const chordY = seg.p3.y - seg.p0.y;
      const chordLen = Math.hypot(chordX, chordY) || 1;
      const nx = -chordY / chordLen;
      const ny = chordX / chordLen;

      let bestBowed: CubicSegment | null = null;
      let bestBowHits = baseHits;
      const bowOffsets = [0.22, -0.22, 0.38, -0.38, 0.52, -0.52];

      for (const off of bowOffsets) {
        const candidate: CubicSegment = {
          p0: seg.p0,
          p1: { x: seg.p1.x + nx * off, y: seg.p1.y + ny * off },
          p2: { x: seg.p2.x + nx * off, y: seg.p2.y + ny * off },
          p3: seg.p3,
        };
        const hits = countSegmentCollisions(candidate, halfW, field, clearR, 18);
        if (hits < bestBowHits) {
          bestBowHits = hits;
          bestBowed = candidate;
          if (hits === 0) break;
        }
      }

      const activeSeg = bestBowed ?? seg;
      if (bestBowHits === 0) {
        currentChain.push(activeSeg);
        continue;
      }

      // 2. Try gentle natural pen-pressure taper (thinner stroke gliding through narrow corridor)
      const taperedWidth = Math.max(0.32, stroke.baseWidth * 0.74);
      const taperedHits = countSegmentCollisions(activeSeg, taperedWidth * 0.5, field, clearR, 18);
      if (taperedHits === 0) {
        flushChain();
        cleanSubChains.push({ segs: [activeSeg], width: taperedWidth });
        continue;
      }

      // 3. Last resort: extract exact safe sub-intervals via De Casteljau slicing
      const steps = 28;
      let runStart = -1;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const pt = evalCubic(activeSeg, t);
        const blocked = isPointTooCloseToProtectedOrLight(pt.x, pt.y, halfW, field, clearR);

        if (!blocked && runStart < 0) {
          runStart = i;
        }
        if ((blocked || i === steps) && runStart >= 0) {
          const runEnd = blocked ? i - 1 : i;
          if (runEnd > runStart) {
            const sub = sliceCubic(activeSeg, runStart / steps, runEnd / steps);
            if (cubicArcLength(sub) >= 0.14) {
              const prevSeg = currentChain[currentChain.length - 1];
              if (prevSeg && Math.hypot(sub.p0.x - prevSeg.p3.x, sub.p0.y - prevSeg.p3.y) > 0.05) {
                flushChain();
              }
              currentChain.push(sub);
            }
          }
          if (blocked) {
            flushChain();
          }
          runStart = -1;
        }
      }
    }

    flushChain();

    for (let c = 0; c < cleanSubChains.length; c++) {
      const item = cleanSubChains[c];
      if (!item) continue;
      result.push({
        ...stroke,
        id: cleanSubChains.length === 1 ? stroke.id : `${stroke.id}-p${c}`,
        baseWidth: item.width,
        segments: item.segs,
        writingOrder: stroke.writingOrder + c * 0.01,
        pauseAfterMs: c === cleanSubChains.length - 1 ? stroke.pauseAfterMs : 12,
      });
    }
  }

  return result;
}

function isConnectorSafe(
  a: Vec2,
  b: Vec2,
  halfWidth: number,
  field: SpatialConstraintField,
  lightClearanceRadius: number,
): boolean {
  const size = field.size;
  const minX = Math.max(0, Math.floor(Math.min(a.x, b.x)) - 1);
  const maxX = Math.min(size - 1, Math.floor(Math.max(a.x, b.x)) + 1);
  const minY = Math.max(0, Math.floor(Math.min(a.y, b.y)) - 1);
  const maxY = Math.min(size - 1, Math.floor(Math.max(a.y, b.y)) + 1);

  const safeLight = halfWidth + lightClearanceRadius;
  const safeLightSq = safeLight * safeLight;
  const safeStrict = halfWidth + 0.56;
  const safeStrictSq = safeStrict * safeStrict;

  for (let my = minY; my <= maxY; my++) {
    const row = my * size;
    for (let mx = minX; mx <= maxX; mx++) {
      const idx = row + mx;
      const cx = mx + 0.5;
      const cy = my + 0.5;
      if (field.strictMask[idx] === 1) {
        const { distSq } = pointToLineSegmentDistSq(cx, cy, a.x, a.y, b.x, b.y);
        if (distSq < safeStrictSq) return false;
      } else if (field.targetBits[idx] === 0) {
        const { distSq } = pointToLineSegmentDistSq(cx, cy, a.x, a.y, b.x, b.y);
        if (distSq < safeLightSq) return false;
      }
    }
  }
  return true;
}

function makeOrganicDot(
  id: string,
  mx: number,
  my: number,
  width: number,
  writingOrder: number,
  category: 'accent' | 'doodle',
): VectorStroke {
  const cx = mx + 0.5;
  const cy = my + 0.5;
  const angle = ((mx * 37 + my * 17) % 12) * (Math.PI / 6);
  const halfLen = 0.04;
  const dx = Math.cos(angle) * halfLen;
  const dy = Math.sin(angle) * halfLen;
  return {
    id,
    category,
    glyphIndex: -1,
    lineIndex: Math.floor(my / 5),
    segments: [
      {
        p0: { x: cx - dx, y: cy - dy },
        p1: { x: cx - dx * 0.3, y: cy - dy * 0.3 },
        p2: { x: cx + dx * 0.3, y: cy + dy * 0.3 },
        p3: { x: cx + dx, y: cy + dy },
      },
    ],
    baseWidth: width,
    writingOrder,
    speedFactor: 1.4,
    pauseAfterMs: 12,
  };
}

/**
 * Pass 4: Satisfies remaining uncovered DARK modules cohesively with unified felt-tip weight:
 *   - Grazed dark modules along strokes get flush ink-weight touches (no oversized blobs)
 *   - Margin / open-band uncovered clusters connect into clean gentle hand-drawn dashes & flourishes
 *   - Isolated modules inside letter neighborhoods stay minimal petite rounded dots
 */
function satisfyRemainingDarkModules(
  qr: QrMatrixData,
  baseStrokes: readonly VectorStroke[],
  glyphs: readonly PlacedGlyph[],
  field: SpatialConstraintField,
  config: RefinementConfig,
): VectorStroke[] {
  const size = field.size;
  const strokes = [...baseStrokes];
  let nextOrder = strokes.reduce((max, s) => Math.max(max, s.writingOrder), 0) + 1;

  // Mark tight letter interiors & interior counter holes
  const insideLetter = new Uint8Array(size * size);
  const insideCounter = new Uint8Array(size * size);
  for (const g of glyphs) {
    const x0 = Math.max(0, Math.floor(g.x));
    const y0 = Math.max(0, Math.floor(g.y));
    const x1 = Math.min(size - 1, Math.floor(g.x + g.width));
    const y1 = Math.min(size - 1, Math.floor(g.y + g.height));
    for (let my = y0; my <= y1; my++) {
      for (let mx = x0; mx <= x1; mx++) {
        insideLetter[my * size + mx] = 1;
      }
    }
    for (const pt of g.counters) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const mx = Math.floor(pt.x) + dx;
          const my = Math.floor(pt.y) + dy;
          if (mx < 0 || my < 0 || mx >= size || my >= size) continue;
          if (Math.hypot(mx + 0.5 - pt.x, my + 0.5 - pt.y) < 0.62) {
            insideCounter[my * size + mx] = 1;
          }
        }
      }
    }
  }

  // Track surgical counter-hole erasures strictly when a block has high EC headroom
  // (maxCorrectableErrors >= 8, reserving >= 87.5% strictly for real-world scanning).
  // Blocks with smaller EC (e.g. ECL L) keep 100% of RS error correction untouched!
  const skippedByBudget = new Uint8Array(size * size);
  if (config.level === 0 && qr.version >= 2) {
    const usedCodewordsPerBlock: Set<number>[] = qr.blocks.map(() => new Set<number>());
    const maxCounterErasuresPerBlock = qr.blocks.map((blk) =>
      blk.maxCorrectableErrors >= 8 ? 1 : 0,
    );

    const evalPre = evaluateStrokeCoverage(
      size,
      strokes,
      field.strictMask,
      field.targetBits,
      CORE_SAMPLE_RADIUS,
    );

    for (let idx = 0; idx < size * size; idx++) {
      if (insideCounter[idx] !== 1) continue;
      if (field.strictMask[idx] === 1 || field.targetBits[idx] !== 1) continue;
      if ((evalPre.coreCoverage[idx] ?? 0) >= 0.28) continue;

      const cwIdx = qr.codewordOfModule[idx] ?? -1;
      const blkIdx = qr.blockOfModule[idx] ?? -1;
      // Never erase protected format/timing/version modules!
      if (cwIdx < 0 || blkIdx < 0) continue;

      const used = usedCodewordsPerBlock[blkIdx];
      const maxErasures = maxCounterErasuresPerBlock[blkIdx] ?? 0;
      if (used && (used.has(cwIdx) || used.size < maxErasures)) {
        used.add(cwIdx);
        skippedByBudget[idx] = 1;
      }
    }
  }

  const eval1 = evaluateStrokeCoverage(
    size,
    strokes,
    field.strictMask,
    field.targetBits,
    CORE_SAMPLE_RADIUS,
  );

  const uncovered = new Uint8Array(size * size);
  const grazed: number[] = [];

  for (let my = 0; my < size; my++) {
    for (let mx = 0; mx < size; mx++) {
      const idx = my * size + mx;
      if (field.strictMask[idx] === 1 || field.targetBits[idx] !== 1) continue;
      if (skippedByBudget[idx] === 1) continue;
      const cov = eval1.coreCoverage[idx] ?? 0;
      if (cov >= config.darkTargetCoverage) continue;
      if (cov >= 0.28) {
        grazed.push(idx);
      } else {
        uncovered[idx] = 1;
      }
    }
  }

  // Tier 1: Flush ink touch for slightly off-center grazed dark modules
  for (const idx of grazed) {
    const mx = idx % size;
    const my = Math.floor(idx / size);
    strokes.push(
      makeOrganicDot(`swell-${mx}-${my}`, mx, my, config.reinforceDotWidth, nextOrder++, 'accent'),
    );
  }

  // Tier 2: Smooth-angle short organic dashes & flourishes in margins/bands outside letter cores
  const neighborDirs: readonly (readonly [number, number])[] = [
    [1, 0],
    [-1, 0],
    [1, 1],
    [1, -1],
    [0, 1],
    [0, -1],
    [-1, 1],
    [-1, -1],
  ];

  const halfDoodle = config.doodleWidth * 0.5;
  const visited = new Uint8Array(size * size);
  let doodleIdx = 0;

  for (let my = 0; my < size; my++) {
    for (let mx = 0; mx < size; mx++) {
      const startIdx = my * size + mx;
      if (uncovered[startIdx] !== 1 || visited[startIdx] === 1) continue;

      if (insideLetter[startIdx] === 1) {
        visited[startIdx] = 1;
        strokes.push(
          makeOrganicDot(`dot-${mx}-${my}`, mx, my, config.accentDotWidth, nextOrder++, 'accent'),
        );
        continue;
      }

      const chain: { mx: number; my: number }[] = [{ mx, my }];
      visited[startIdx] = 1;

      let cx = mx;
      let cy = my;
      let prevDx = 0;
      let prevDy = 0;

      while (chain.length < 4) {
        let bestNext: { mx: number; my: number; idx: number; dx: number; dy: number } | null = null;
        for (const [dx, dy] of neighborDirs) {
          // Enforce smooth turning angle (cos(theta) >= 0.5 -> max 60 deg turn, no sharp V/L elbows!)
          if (chain.length >= 2) {
            const dot = dx * prevDx + dy * prevDy;
            const norm = Math.hypot(dx, dy) * Math.hypot(prevDx, prevDy);
            if (dot / norm < 0.48) continue;
          }
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
          const nIdx = ny * size + nx;
          if (uncovered[nIdx] !== 1 || visited[nIdx] === 1 || insideLetter[nIdx] === 1) continue;
          if (
            !isConnectorSafe(
              { x: cx + 0.5, y: cy + 0.5 },
              { x: nx + 0.5, y: ny + 0.5 },
              halfDoodle,
              field,
              config.lightClearanceRadius,
            )
          ) {
            continue;
          }
          bestNext = { mx: nx, my: ny, idx: nIdx, dx, dy };
          break;
        }
        if (!bestNext) break;
        visited[bestNext.idx] = 1;
        chain.push({ mx: bestNext.mx, my: bestNext.my });
        cx = bestNext.mx;
        cy = bestNext.my;
        prevDx = bestNext.dx;
        prevDy = bestNext.dy;
      }

      if (chain.length === 1) {
        strokes.push(
          makeOrganicDot(`dot-${mx}-${my}`, mx, my, config.accentDotWidth, nextOrder++, 'accent'),
        );
      } else if (chain.length === 2 && chain[0] && chain[1]) {
        const p0: Vec2 = { x: chain[0].mx + 0.5, y: chain[0].my + 0.5 };
        const p3: Vec2 = { x: chain[1].mx + 0.5, y: chain[1].my + 0.5 };
        const dx = p3.x - p0.x;
        const dy = p3.y - p0.y;
        const len = Math.hypot(dx, dy) || 1;
        const bowSign = ((mx + my) & 1) === 0 ? 1 : -1;
        const bow = 0.06 * bowSign;
        const nx = (-dy / len) * bow;
        const ny = (dx / len) * bow;
        const midTest = { x: (p0.x + p3.x) * 0.5 + nx, y: (p0.y + p3.y) * 0.5 + ny };
        const safeBow = !isPointTooCloseToProtectedOrLight(
          midTest.x,
          midTest.y,
          halfDoodle,
          field,
          config.lightClearanceRadius,
        );
        const bx = safeBow ? nx : 0;
        const by = safeBow ? ny : 0;

        strokes.push({
          id: `doodle-${doodleIdx++}`,
          category: 'doodle',
          glyphIndex: -1,
          lineIndex: Math.floor(my / 5),
          segments: [
            {
              p0,
              p1: { x: p0.x + dx * 0.33 + bx, y: p0.y + dy * 0.33 + by },
              p2: { x: p0.x + dx * 0.67 + bx, y: p0.y + dy * 0.67 + by },
              p3,
            },
          ],
          baseWidth: config.doodleWidth,
          writingOrder: nextOrder++,
          speedFactor: 1.32,
          pauseAfterMs: 18,
        });
      } else {
        const pts: Vec2[] = chain.map((node) => ({
          x: node.mx + 0.5,
          y: node.my + 0.5,
        }));
        const segs = catmullRomToCubics(pts, 0.32);
        const hasOvershoot = segs.some(
          (s) => countSegmentCollisions(s, halfDoodle, field, config.lightClearanceRadius, 10) > 0,
        );
        const finalSegs = hasOvershoot ? catmullRomToCubics(pts, 0.08) : segs;
        strokes.push({
          id: `doodle-${doodleIdx++}`,
          category: 'doodle',
          glyphIndex: -1,
          lineIndex: Math.floor(my / 5),
          segments: finalSegs,
          baseWidth: config.doodleWidth,
          writingOrder: nextOrder++,
          speedFactor: 1.28,
          pauseAfterMs: 24,
        });
      }
    }
  }

  // Final verification sweep: ensure every non-budget-skipped dark module solidly covers its core
  const eval2 = evaluateStrokeCoverage(
    size,
    strokes,
    field.strictMask,
    field.targetBits,
    CORE_SAMPLE_RADIUS,
  );
  for (let my = 0; my < size; my++) {
    for (let mx = 0; mx < size; mx++) {
      const idx = my * size + mx;
      if (field.strictMask[idx] === 1 || field.targetBits[idx] !== 1) continue;
      if (skippedByBudget[idx] === 1) continue;
      const isProt = isProtectedNonStrict(field.classes[idx] ?? 0);
      const reqCov = isProt ? Math.max(0.88, config.darkTargetCoverage) : config.darkTargetCoverage;
      if ((eval2.coreCoverage[idx] ?? 0) < reqCov) {
        strokes.push(
          makeOrganicDot(
            `pad-${mx}-${my}`,
            mx,
            my,
            Math.max(config.accentDotWidth, config.reinforceDotWidth) + (isProt ? 0.06 : 0),
            nextOrder++,
            'accent',
          ),
        );
      }
    }
  }

  return strokes;
}

export interface DeformationResult {
  readonly strokes: readonly VectorStroke[];
  readonly glyphs: readonly PlacedGlyph[];
}

export function optimizeHandwritingGeometry(
  qr: QrMatrixData,
  layout: HandwritingLayout,
  field: SpatialConstraintField,
  config: RefinementConfig,
): DeformationResult {
  const posed = optimizeGlyphPoses(layout, field, config);
  const relaxed = relaxStrokeControlPoints(posed.strokes, field, config);
  const cleared = ensureCleanLightClearance(relaxed, field, config);
  const completed = satisfyRemainingDarkModules(qr, cleared, posed.glyphs, field, config);

  return {
    strokes: completed,
    glyphs: posed.glyphs,
  };
}
