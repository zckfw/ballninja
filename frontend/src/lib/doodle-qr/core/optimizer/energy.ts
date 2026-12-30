import { evaluateErrorBudget } from '../constraints/error-budget';
import type { CoverageEvaluation, SpatialConstraintField } from '../constraints/field';
import { buildSpatialStrokeIndex, queryPointSdf } from '../constraints/field';
import { cubicBendingEnergy } from '../geometry/bezier';
import type { PlacedGlyph } from '../geometry/layout';
import type { EnergyBreakdown, QrMatrixData, VectorStroke } from '../types';

export interface EnergyWeights {
  readonly w1Mismatch: number;
  readonly w2VisualDistortion: number;
  readonly w3Curvature: number;
  readonly w4Legibility: number;
  readonly w5DecodingRisk: number;
}

export const DEFAULT_ENERGY_WEIGHTS: EnergyWeights = {
  w1Mismatch: 12.0,
  w2VisualDistortion: 3.5,
  w3Curvature: 1.8,
  w4Legibility: 6.0,
  w5DecodingRisk: 15.0,
};

/**
 * Evaluates the weighted multi-objective composition energy:
 *   E = w1 * QRMismatch
 *     + w2 * VisualDistortion
 *     + w3 * CurvaturePenalty
 *     + w4 * LegibilityPenalty
 *     + w5 * DecodingRisk
 */
export function evaluateCompositionEnergy(
  qr: QrMatrixData,
  field: SpatialConstraintField,
  coverage: CoverageEvaluation,
  baseStrokes: readonly VectorStroke[],
  currentStrokes: readonly VectorStroke[],
  glyphs: readonly PlacedGlyph[],
  weights: EnergyWeights = DEFAULT_ENERGY_WEIGHTS,
): EnergyBreakdown {
  const total = qr.size * qr.size;

  // 1. QRMismatch: contrast shortfall across non-strict modules
  let mismatchSum = 0;
  let activeCount = 0;
  for (let i = 0; i < total; i++) {
    if (field.strictMask[i] === 1) continue;
    activeCount++;
    const target = field.targetBits[i] ?? 0;
    const cov = coverage.coreCoverage[i] ?? 0;
    const w = field.weights[i] ?? 0;
    if (target === 1) {
      const shortfall = Math.max(0, 0.8 - cov);
      mismatchSum += w * shortfall * shortfall;
    } else {
      const bleed = Math.max(0, cov - 0.12);
      mismatchSum += w * 1.4 * bleed * bleed;
    }
  }
  const qrMismatch = activeCount > 0 ? mismatchSum / activeCount : 0;

  // 2. VisualDistortion & 3. CurvaturePenalty over letter strokes
  let distortionSum = 0;
  let distortionPoints = 0;
  let curvatureSum = 0;
  let curvatureSegs = 0;

  const baseById = new Map<string, VectorStroke>();
  for (const s of baseStrokes) {
    if (s.category === 'letter') baseById.set(s.id, s);
  }

  for (const s of currentStrokes) {
    if (s.category !== 'letter') continue;
    const orig = baseById.get(s.id);
    if (!orig) continue;

    // Compare endpoints & curvature
    const origStart = orig.segments[0]?.p0;
    const origEnd = orig.segments[orig.segments.length - 1]?.p3;
    const currStart = s.segments[0]?.p0;
    const currEnd = s.segments[s.segments.length - 1]?.p3;
    if (origStart && currStart) {
      const dx = currStart.x - origStart.x;
      const dy = currStart.y - origStart.y;
      distortionSum += dx * dx + dy * dy;
      distortionPoints++;
    }
    if (origEnd && currEnd) {
      const dx = currEnd.x - origEnd.x;
      const dy = currEnd.y - origEnd.y;
      distortionSum += dx * dx + dy * dy;
      distortionPoints++;
    }

    let origBend = 0;
    for (const seg of orig.segments) origBend += cubicBendingEnergy(seg);
    let currBend = 0;
    for (const seg of s.segments) currBend += cubicBendingEnergy(seg);
    const excessBend = Math.max(0, currBend - origBend * 1.35);
    curvatureSum += excessBend;
    curvatureSegs++;
  }

  const visualDistortion = distortionPoints > 0 ? distortionSum / distortionPoints : 0;
  const curvaturePenalty = curvatureSegs > 0 ? curvatureSum / curvatureSegs : 0;

  // 4. LegibilityPenalty: preserve open letter counters (o, a, e, p, d, Q, c, R, ...)
  const letterIndex = buildSpatialStrokeIndex(
    qr.size,
    currentStrokes.filter((s) => s.category === 'letter' || s.category === 'accent'),
  );
  let counterPenalty = 0;
  let counterCount = 0;
  for (const g of glyphs) {
    for (const pt of g.counters) {
      counterCount++;
      const sdf = queryPointSdf(letterIndex, pt.x, pt.y);
      // Counter center should remain open ink-free space (sdf >= 0.14)
      const intrusion = Math.max(0, 0.16 - sdf);
      counterPenalty += intrusion * intrusion * 4;
    }
  }
  const legibilityPenalty = counterCount > 0 ? counterPenalty / counterCount : 0;

  // 5. DecodingRisk: per-block RS error budget and protected module violations
  const budget = evaluateErrorBudget(qr, field, coverage);
  let riskSum = budget.protectedMismatchCount * 0.5;
  for (const blk of budget.blocks) {
    const ratio =
      blk.maxCorrectableErrors > 0
        ? blk.expectedErrorCodewords /
          Math.max(1, blk.maxCorrectableErrors - blk.reservedMargin + 1)
        : blk.expectedErrorCodewords;
    riskSum += ratio * ratio;
    if (!blk.withinBudget) {
      riskSum += 2.0;
    }
  }
  const decodingRisk = riskSum / Math.max(1, budget.blocks.length);

  const totalEnergy =
    weights.w1Mismatch * qrMismatch +
    weights.w2VisualDistortion * visualDistortion +
    weights.w3Curvature * curvaturePenalty +
    weights.w4Legibility * legibilityPenalty +
    weights.w5DecodingRisk * decodingRisk;

  return {
    qrMismatch,
    visualDistortion,
    curvaturePenalty,
    legibilityPenalty,
    decodingRisk,
    total: totalEnergy,
  };
}
