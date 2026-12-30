import type { BlockErrorStats, ErrorBudgetReport, QrMatrixData } from '../types';
import type { CoverageEvaluation, SpatialConstraintField } from './field';

function sigmoid(x: number): number {
  if (x > 20) return 1;
  if (x < -20) return 0;
  return 1 / (1 + Math.exp(-x));
}

/**
 * Probabilistic module error model (inspired by Micrography QR decoding risk).
 * Estimates the probability that a real-world scanner misclassifies a module
 * given its Gaussian-weighted central core ink coverage.
 */
export function moduleErrorProbability(targetBit: number, coverage: number): number {
  if (targetBit === 1) {
    // Dark module should have solid coverage (>= 0.65); risk climbs steeply below 0.52.
    return sigmoid((0.52 - coverage) / 0.085);
  }
  // Light module should stay clean white (<= 0.18); risk climbs steeply above 0.36.
  return sigmoid((coverage - 0.36) / 0.085);
}

export function isModuleHardMismatch(targetBit: number, coverage: number): boolean {
  return targetBit === 1 ? coverage < 0.54 : coverage > 0.34;
}

/**
 * Computes exact per-Reed-Solomon-block and per-codeword error counts & probabilities.
 * Never treats ECC percentage as an arbitrary percentage of editable image area:
 * every single module maps to its exact interleaved (block, codeword) pair.
 */
export function evaluateErrorBudget(
  qr: QrMatrixData,
  field: SpatialConstraintField,
  evalResult: CoverageEvaluation,
): ErrorBudgetReport {
  const size = qr.size;
  const total = size * size;
  const numCodewords = qr.totalCodewords;

  // Per-codeword probability that all 8 bits decode cleanly: prod(1 - p_i)
  const cwAllCorrectProb = new Float64Array(numCodewords).fill(1.0);
  const cwHasHardError = new Uint8Array(numCodewords);
  const cwBlock = new Int8Array(numCodewords).fill(-1);

  let totalHardErrorModules = 0;
  let protectedMismatchCount = 0;

  for (let i = 0; i < total; i++) {
    if (field.strictMask[i] === 1) continue;

    const target = field.targetBits[i] ?? 0;
    const cov = evalResult.coreCoverage[i] ?? 0;
    const hardErr = isModuleHardMismatch(target, cov);
    const pErr = moduleErrorProbability(target, cov);

    const cwIdx = qr.codewordOfModule[i] ?? -1;
    if (cwIdx < 0) {
      // Protected format, timing, or version module
      if (hardErr) {
        protectedMismatchCount++;
        totalHardErrorModules++;
      }
      continue;
    }

    cwBlock[cwIdx] = qr.blockOfModule[i] ?? -1;
    cwAllCorrectProb[cwIdx] = (cwAllCorrectProb[cwIdx] ?? 1) * (1 - pErr);
    if (hardErr) {
      cwHasHardError[cwIdx] = 1;
      totalHardErrorModules++;
    }
  }

  const blockStats: BlockErrorStats[] = [];
  let totalHardErrorCodewords = 0;
  let worstBlockRatio = 0;
  let allWithinBudget = protectedMismatchCount === 0;

  for (let b = 0; b < qr.blocks.length; b++) {
    const blk = qr.blocks[b];
    if (!blk) continue;
    let hardCw = 0;
    let riskyCw = 0;
    let expectedCw = 0;

    for (let cw = 0; cw < numCodewords; cw++) {
      if (cwBlock[cw] !== b) continue;
      const pCwErr = 1 - (cwAllCorrectProb[cw] ?? 1);
      expectedCw += pCwErr;
      if (pCwErr >= 0.25) riskyCw++;
      if (cwHasHardError[cw] === 1) hardCw++;
    }

    // Reserve at least 50% of RS error-correction capacity (min 2 codewords) for real-world scanning
    const reservedMargin = Math.min(
      blk.maxCorrectableErrors,
      Math.max(2, Math.ceil(blk.maxCorrectableErrors * 0.5)),
    );
    const usableBudget = Math.max(0, blk.maxCorrectableErrors - reservedMargin);
    const withinBudget = hardCw <= usableBudget;
    const ratio = blk.maxCorrectableErrors > 0 ? hardCw / blk.maxCorrectableErrors : 0;

    if (ratio > worstBlockRatio) worstBlockRatio = ratio;
    if (!withinBudget) allWithinBudget = false;
    totalHardErrorCodewords += hardCw;

    blockStats.push({
      blockIndex: b,
      hardErrorCodewords: hardCw,
      riskyCodewords: riskyCw,
      expectedErrorCodewords: expectedCw,
      maxCorrectableErrors: blk.maxCorrectableErrors,
      reservedMargin,
      withinBudget,
    });
  }

  return {
    blocks: blockStats,
    totalHardErrorCodewords,
    totalHardErrorModules,
    protectedMismatchCount,
    worstBlockRatio,
    withinBudget: allWithinBudget,
  };
}
