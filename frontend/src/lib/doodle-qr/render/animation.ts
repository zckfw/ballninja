import { cubicSegmentsToSvgPath, strokeArcLength } from '../core/geometry/bezier';
import type { AnimatedStrokeRender, VectorStroke } from '../core/types';

export interface AnimationSchedule {
  readonly strokes: readonly AnimatedStrokeRender[];
  readonly totalDurationMs: number;
}

function getStrokeCenter(s: VectorStroke): { x: number; y: number } {
  const first = s.segments[0];
  const last = s.segments[s.segments.length - 1];
  if (!first || !last) {
    return { x: 0, y: 0 };
  }
  return {
    x: (first.p0.x + last.p3.x) * 0.5,
    y: (first.p0.y + last.p3.y) * 0.5,
  };
}

/**
 * Computes a two-phase handwriting + radial QR reveal choreography:
 *   1. Handwritten letters, underlines, and arrows draw slowly and deliberately
 *      in natural reading order so every word is easy to follow.
 *   2. Remaining QR completion ink (doodles & accents) blooms quickly and smoothly
 *      outward from the center of the QR matrix toward the edges.
 */
export function buildAnimatedStrokes(
  strokes: readonly VectorStroke[],
  gridSize: number,
): AnimationSchedule {
  const primary = strokes
    .filter((s) => s.category === 'letter' || s.category === 'underline' || s.category === 'arrow')
    .sort((a, b) => a.writingOrder - b.writingOrder);

  const halfGrid = gridSize * 0.5;
  const maxRadius = Math.max(1, Math.hypot(halfGrid, halfGrid));

  const secondaryWithRadius = strokes
    .filter((s) => s.category === 'doodle' || s.category === 'accent')
    .map((stroke) => {
      const center = getStrokeCenter(stroke);
      const radiusNorm = Math.min(
        1,
        Math.hypot(center.x - halfGrid, center.y - halfGrid) / maxRadius,
      );
      return { stroke, radiusNorm };
    })
    .sort((a, b) => a.radiusNorm - b.radiusNorm || a.stroke.writingOrder - b.stroke.writingOrder);

  // Deliberate calligraphic pen speed normalized to a ~3.5s primary handwriting budget
  // (independent of refinement-level sub-stroke splitting) followed by a fast ~0.45s
  // center-to-edge radial QR fill, keeping total duration consistently around ~4.0s.
  const primarySteps = primary.map((s) => {
    const rawLen = strokeArcLength(s.segments);
    const speed = Math.max(0.5, s.speedFactor);
    const drawWeight = Math.max(0.22, rawLen) / speed;
    const pauseWeight = Math.max(0, s.pauseAfterMs * 0.38);
    return { stroke: s, rawLen, drawWeight, pauseWeight };
  });

  let drawWeightSum = 0;
  let pauseWeightSum = 0;
  for (const step of primarySteps) {
    drawWeightSum += step.drawWeight;
    pauseWeightSum += step.pauseWeight;
  }

  const targetPrimaryBudgetMs = Math.min(3550, Math.max(3150, 2750 + gridSize * 22));
  const pauseBudgetMs = Math.min(targetPrimaryBudgetMs * 0.24, pauseWeightSum);
  const drawBudgetMs = Math.max(1200, targetPrimaryBudgetMs - pauseBudgetMs);
  const safeDrawSum = Math.max(1e-6, drawWeightSum);

  const rendered: AnimatedStrokeRender[] = [];
  let cursorMs = 80;

  for (const { stroke: s, rawLen, drawWeight, pauseWeight } of primarySteps) {
    const pathLength = Math.max(0.08, Number(rawLen.toFixed(3)));
    const d = cubicSegmentsToSvgPath(s.segments);
    const durationMs = Math.round(
      Math.max(12, Math.min(360, (drawWeight / safeDrawSum) * drawBudgetMs)),
    );
    const pauseMs =
      pauseWeightSum > 0 ? Math.round((pauseWeight / pauseWeightSum) * pauseBudgetMs) : 0;

    rendered.push({
      id: s.id,
      category: s.category,
      d,
      strokeWidth: Number(s.baseWidth.toFixed(3)),
      pathLength,
      delayMs: Math.round(cursorMs),
      durationMs,
    });

    cursorMs += durationMs + pauseMs;
  }

  // Smooth center-to-edge radial wave right as the final handwritten flourish completes.
  const radialStartMs = Math.round(cursorMs * 0.92);
  const radialSpanMs = 380;
  let maxEndMs = cursorMs;

  for (const { stroke: s, radiusNorm } of secondaryWithRadius) {
    const rawLen = strokeArcLength(s.segments);
    const pathLength = Math.max(0.08, Number(rawLen.toFixed(3)));
    const d = cubicSegmentsToSvgPath(s.segments);

    const waveProgress = radiusNorm ** 0.85;
    const delayMs = Math.round(radialStartMs + waveProgress * radialSpanMs);
    const durationMs =
      s.category === 'doodle' ? Math.round(Math.max(105, Math.min(180, rawLen * 30))) : 115;

    rendered.push({
      id: s.id,
      category: s.category,
      d,
      strokeWidth: Number(s.baseWidth.toFixed(3)),
      pathLength,
      delayMs,
      durationMs,
    });

    const endMs = delayMs + durationMs;
    if (endMs > maxEndMs) maxEndMs = endMs;
  }

  return {
    strokes: rendered,
    totalDurationMs: Math.round(maxEndMs + 40),
  };
}
