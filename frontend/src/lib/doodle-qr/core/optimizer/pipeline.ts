import { buildAnimatedStrokes } from '../../render/animation';
import { buildAlignmentPath, buildFinderPath, buildFullFallbackPath } from '../../render/svg';
import { evaluateErrorBudget } from '../constraints/error-budget';
import { buildSpatialConstraintField, evaluateStrokeCoverage } from '../constraints/field';
import { findMinimumVersion, fitsInVersion } from '../qr/encoder';
import { generateStandardQrMatrix } from '../qr/matrix';
import type { CompositionMetrics, CompositionResult, Ecl, Mask, QrMatrixData } from '../types';
import { validateArtisticComposition, validateFallbackQr } from '../validation/validator';
import { findBestCompatibleQrMatrix, selectOptimalEncoder } from './candidate-search';
import { optimizeHandwritingGeometry, REFINEMENT_LEVELS } from './deform';
import { evaluateCompositionEnergy } from './energy';

/** ISO/IEC 18004 mandates a 4-module quiet zone around every QR symbol. */
export const QUIET_ZONE_MODULES = 4;

/** Above version 10 (57x57), dense grids exceed comfortable handwritten readability. */
const MAX_ARTISTIC_VERSION = 10;

function selectRefinementOrder(version: number): readonly (typeof REFINEMENT_LEVELS)[number][] {
  const [l0, l1, l2, l3] = REFINEMENT_LEVELS;
  if (!l0 || !l1 || !l2 || !l3) {
    return REFINEMENT_LEVELS;
  }
  if (version >= 6) {
    return [l3, l2, l1, l0];
  }
  if (version >= 4) {
    return [l2, l3, l1, l0];
  }
  return REFINEMENT_LEVELS;
}

function scoreStandardMaskPenalty(qr: QrMatrixData): number {
  const n = qr.size;
  const dark = (x: number, y: number): number => (qr.modules[y * n + x] ?? 0) & 1;
  let penalty = 0;

  // Rule 1: runs of 5+ same color
  for (let y = 0; y < n; y++) {
    let run = 1;
    for (let x = 1; x < n; x++) {
      if (dark(x, y) === dark(x - 1, y)) {
        run++;
        if (run === 5) penalty += 3;
        else if (run > 5) penalty += 1;
      } else {
        run = 1;
      }
    }
  }
  for (let x = 0; x < n; x++) {
    let run = 1;
    for (let y = 1; y < n; y++) {
      if (dark(x, y) === dark(x, y - 1)) {
        run++;
        if (run === 5) penalty += 3;
        else if (run > 5) penalty += 1;
      } else {
        run = 1;
      }
    }
  }

  // Rule 2: 2x2 uniform blocks
  for (let y = 0; y < n - 1; y++) {
    for (let x = 0; x < n - 1; x++) {
      const c = dark(x, y);
      if (c === dark(x + 1, y) && c === dark(x, y + 1) && c === dark(x + 1, y + 1)) {
        penalty += 3;
      }
    }
  }

  return penalty;
}

function buildStandardFallbackQr(url: string) {
  const probe = selectOptimalEncoder(url, 1);
  const version = findMinimumVersion(probe, 0);
  const encoder = selectOptimalEncoder(url, version);
  const levels: readonly Ecl[] = fitsInVersion(encoder, version, 1) ? [1, 0] : [0];
  const masks: readonly Mask[] = [0, 1, 2, 3, 4, 5, 6, 7];
  for (const ecl of levels) {
    const candidates = masks.map((mask) => {
      const qr = generateStandardQrMatrix(encoder, { version, ecl, mask });
      return { qr, penalty: scoreStandardMaskPenalty(qr) };
    });
    candidates.sort((a, b) => a.penalty - b.penalty);
    for (const { qr } of candidates) {
      const validation = validateFallbackQr(qr, QUIET_ZONE_MODULES, url);
      if (validation.passed) return { qr, validation };
    }
  }
  throw new Error('Unable to generate a validated QR code.');
}

/**
 * Deterministic end-to-end artistic handwritten QR generator.
 *
 * 1. Searches versions, ECLs, encoding strategies, and all 8 masks with GF(2) QArt solving.
 * 2. Optimizes custom Bézier handwriting geometry against the spatial constraint field.
 * 3. Validates the actual rasterized output using the independent jsQR decoder.
 * 4. Progressively increases coverage & reduces distortion if needed (levels 0 through 3).
 * 5. Falls back cleanly to a verified conventional QR code if artistic decoding ever fails.
 */
export function generateDoodleQrComposition(url: string): CompositionResult {
  if (!url) {
    throw new Error('DoodleQR requires a non-empty URL string.');
  }

  const probe = selectOptimalEncoder(url, 1);
  const minVersion = findMinimumVersion(probe, 0);

  if (minVersion <= MAX_ARTISTIC_VERSION) {
    const bestCandidate = findBestCompatibleQrMatrix(url);
    const { qr, layout, solvedBits } = bestCandidate;
    const field = buildSpatialConstraintField(qr);

    for (const config of selectRefinementOrder(qr.version)) {
      const deformed = optimizeHandwritingGeometry(qr, layout, field, config);
      const coverage = evaluateStrokeCoverage(
        qr.size,
        deformed.strokes,
        field.strictMask,
        field.targetBits,
        0.21,
      );
      const errorBudget = evaluateErrorBudget(qr, field, coverage);
      if (!errorBudget.withinBudget) {
        continue;
      }

      const validation = validateArtisticComposition(qr, deformed.strokes, QUIET_ZONE_MODULES, url);

      if (validation.passed) {
        const energy = evaluateCompositionEnergy(
          qr,
          field,
          coverage,
          layout.strokes,
          deformed.strokes,
          deformed.glyphs,
        );
        let darkModulesTotal = 0;
        let darkModulesCovered = 0;
        let lightModulesTotal = 0;
        let lightModulesClean = 0;

        for (let i = 0; i < qr.size * qr.size; i++) {
          if (field.strictMask[i] === 1) continue;
          const cov = coverage.coreCoverage[i] ?? 0;
          if (field.targetBits[i] === 1) {
            darkModulesTotal++;
            if (cov >= 0.6) darkModulesCovered++;
          } else {
            lightModulesTotal++;
            if (cov <= 0.25) lightModulesClean++;
          }
        }

        const schedule = buildAnimatedStrokes(deformed.strokes, qr.size);
        const metrics: CompositionMetrics = {
          energy,
          errorBudget,
          validation,
          darkModulesTotal,
          darkModulesCovered,
          lightModulesTotal,
          lightModulesClean,
          qartSolvedBits: solvedBits,
        };

        return {
          url,
          version: qr.version,
          ecl: qr.ecl,
          mask: qr.mask,
          gridSize: qr.size,
          quietZone: QUIET_ZONE_MODULES,
          mode: 'artistic',
          refinementLevel: config.level,
          finderPathD: buildFinderPath(qr),
          alignmentPathD: buildAlignmentPath(qr),
          strokes: schedule.strokes,
          totalAnimationMs: schedule.totalDurationMs,
          fallbackPathD: null,
          metrics,
        };
      }
    }
  }

  // Reliable conventional QR fallback: never display an invalid composition.
  const { qr: fallbackQr, validation } = buildStandardFallbackQr(url);
  const field = buildSpatialConstraintField(fallbackQr);
  const perfectCov = new Float32Array(fallbackQr.size * fallbackQr.size);
  const perfectSdf = new Float32Array(fallbackQr.size * fallbackQr.size);
  for (let i = 0; i < perfectCov.length; i++) {
    const bit = field.targetBits[i] ?? 0;
    perfectCov[i] = bit;
    perfectSdf[i] = bit === 1 ? -0.5 : 0.5;
  }
  const errorBudget = evaluateErrorBudget(fallbackQr, field, {
    size: fallbackQr.size,
    coreCoverage: perfectCov,
    centerSdf: perfectSdf,
  });

  return {
    url,
    version: fallbackQr.version,
    ecl: fallbackQr.ecl,
    mask: fallbackQr.mask,
    gridSize: fallbackQr.size,
    quietZone: QUIET_ZONE_MODULES,
    mode: 'fallback',
    refinementLevel: REFINEMENT_LEVELS.length,
    finderPathD: buildFinderPath(fallbackQr),
    alignmentPathD: buildAlignmentPath(fallbackQr),
    strokes: [],
    totalAnimationMs: 0,
    fallbackPathD: buildFullFallbackPath(fallbackQr),
    metrics: {
      energy: {
        qrMismatch: 0,
        visualDistortion: 0,
        curvaturePenalty: 0,
        legibilityPenalty: 0,
        decodingRisk: 0,
        total: 0,
      },
      errorBudget,
      validation,
      darkModulesTotal: 0,
      darkModulesCovered: 0,
      lightModulesTotal: 0,
      lightModulesClean: 0,
      qartSolvedBits: 0,
    },
  };
}
