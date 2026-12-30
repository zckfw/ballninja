import { evaluateStrokeCoverage } from '../constraints/field';
import { getBaseHandwritingLayout, type HandwritingLayout } from '../geometry/layout';
import {
  ByteEncoder,
  findMinimumVersion,
  fitsInVersion,
  MixedEncoder,
  type QrEncoder,
} from '../qr/encoder';
import { solveQArtMatrix } from '../qr/qart';
import { type Ecl, type Mask, ModuleFlag, type QrMatrixData, type Version } from '../types';

export interface CandidateMatrixResult {
  readonly qr: QrMatrixData;
  readonly layout: HandwritingLayout;
  readonly solvedBits: number;
  readonly totalFreeBits: number;
  readonly score: number;
}

interface LayoutStencil {
  readonly desiredBits: Uint8Array;
  readonly priorities: Float32Array;
  readonly letterCoverage: Float32Array;
  readonly counterMask: Uint8Array;
}

const stencilCache = new Map<Version, LayoutStencil>();

function getHandwritingStencil(layout: HandwritingLayout): LayoutStencil {
  const cached = stencilCache.get(layout.version);
  if (cached) return cached;

  const size = layout.gridSize;
  const total = size * size;
  const letterStrokes = layout.strokes.filter((s) => s.category === 'letter');
  const allBaseStrokes = layout.strokes;

  const letterEval = evaluateStrokeCoverage(size, letterStrokes, undefined, undefined, 0.22);
  const allEval = evaluateStrokeCoverage(size, allBaseStrokes, undefined, undefined, 0.22);

  const desiredBits = new Uint8Array(total);
  const priorities = new Float32Array(total);
  const counterMask = new Uint8Array(total);

  // Mark interior glyph counters as highest-priority LIGHT (0) regions for crisp legibility
  for (const glyph of layout.glyphs) {
    for (const pt of glyph.counters) {
      const mx = Math.floor(pt.x);
      const my = Math.floor(pt.y);
      if (mx >= 0 && my >= 0 && mx < size && my < size) {
        const idx = my * size + mx;
        counterMask[idx] = 1;
      }
    }
  }

  // Mark tight letter bounding halos so QArt keeps letter neighborhoods crystal clean
  const nearGlyphBox = new Uint8Array(total);
  for (const g of layout.glyphs) {
    const x0 = Math.max(0, Math.floor(g.x - 0.3));
    const y0 = Math.max(0, Math.floor(g.y - 0.3));
    const x1 = Math.min(size - 1, Math.floor(g.x + g.width + 0.3));
    const y1 = Math.min(size - 1, Math.floor(g.y + g.height + 0.3));
    for (let my = y0; my <= y1; my++) {
      for (let mx = x0; mx <= x1; mx++) {
        nearGlyphBox[my * size + mx] = 1;
      }
    }
  }

  for (let i = 0; i < total; i++) {
    const lCov = letterEval.coreCoverage[i] ?? 0;
    const aCov = allEval.coreCoverage[i] ?? 0;
    const lSdf = letterEval.centerSdf[i] ?? 10;

    if (counterMask[i] === 1 && lCov < 0.35) {
      // Priority 1: Interior letter counter holes -> pure white
      desiredBits[i] = 0;
      priorities[i] = 110;
    } else if (lCov >= 0.36) {
      // Priority 2: Primary letter stroke centers -> dark so letters directly encode the QR!
      desiredBits[i] = 1;
      priorities[i] = 96 + lCov * 8;
    } else if (nearGlyphBox[i] === 1 && lCov < 0.14) {
      // Priority 3: Immediate white halo around letters -> pure white for razor-sharp legibility
      desiredBits[i] = 0;
      priorities[i] = 84;
    } else if (aCov < 0.04 && lSdf > 0.65) {
      // Priority 4: Open clean paper whitespace -> white to minimize visual noise
      desiredBits[i] = 0;
      priorities[i] = 72;
    } else if (aCov >= 0.35) {
      // Priority 5: Wavy underlines and curved arrows -> dark
      desiredBits[i] = 1;
      priorities[i] = 58;
    } else {
      // Graze boundary: easily adapted smoothly by geometric curve relaxation
      desiredBits[i] = lCov >= 0.22 ? 1 : 0;
      priorities[i] = 18;
    }
  }

  const stencil: LayoutStencil = {
    desiredBits,
    priorities,
    letterCoverage: letterEval.coreCoverage,
    counterMask,
  };
  stencilCache.set(layout.version, stencil);
  return stencil;
}

/**
 * Selects the best QR encoder strategy (optimal MixedEncoder vs ByteEncoder)
 * preserving the exact URL bytes without any modification.
 */
export function selectOptimalEncoder(url: string, version: Version): QrEncoder {
  const mixed = new MixedEncoder(url);
  const byte = new ByteEncoder(url);
  return mixed.bitLen(version) <= byte.bitLen(version) ? mixed : byte;
}

function scoreCandidateMatrix(
  qr: QrMatrixData,
  stencil: LayoutStencil,
  minVersion: Version,
  solvedBits: number,
): number {
  const size = qr.size;
  const total = size * size;
  let score = 0;

  for (let i = 0; i < total; i++) {
    const flags = qr.modules[i] ?? 0;
    if ((flags & (ModuleFlag.FINDER | ModuleFlag.SEPARATOR | ModuleFlag.ALIGNMENT)) !== 0) {
      continue;
    }

    const bit = flags & ModuleFlag.ON ? 1 : 0;
    const desired = stencil.desiredBits[i] ?? 0;
    const lCov = stencil.letterCoverage[i] ?? 0;

    if (bit !== desired) {
      if (stencil.counterMask[i] === 1 && bit === 1) {
        // Dark dot inside a letter counter is aesthetically costly
        score += 4.5;
      } else if (lCov >= 0.45 && bit === 0) {
        // Light module directly on a letter stroke forces curvature/avoidance
        score += 2.6;
      } else if (lCov < 0.04 && bit === 1) {
        // Dark module in open white space requires a decorative stroke or dot
        score += 2.1;
      } else {
        score += 0.7;
      }
    } else if (lCov >= 0.45 && bit === 1) {
      // Reward natural alignment where handwriting already carries QR dark bits
      score -= 0.4;
    }
  }

  // Normalize by active area so versions are comparable
  const activeScale = 400 / Math.max(200, total - 192);
  score *= activeScale;

  // Strongly prefer lower-density matrices whenever compatibility is solid.
  // Version 1 (21x21) has only a 4.7-module top corridor and lacks an alignment pattern
  // for 4-point projective perspective lock, so give V1 a realistic geometric/perspective penalty
  // allowing V2 (25x25) to win cleanly for short URLs while keeping V2+ strictly lowest-density.
  const effectiveMin = Math.max(2, minVersion);
  score += Math.max(0, qr.version - effectiveMin) * 125;
  if (qr.version === 1) {
    score += 95;
  }

  // Prefer ECL M/Q within the same low-density version (still < version-step penalty 125)
  // for 60-85% greater real-world Reed-Solomon error-correction headroom.
  if (qr.ecl === 0) score += 90;
  else if (qr.ecl === 1) score += 0;
  else if (qr.ecl === 2) score += 10;
  else score += 24;

  // Small tie-break bonus for more QArt-locked degrees of freedom
  score -= solvedBits * 0.03;

  return score;
}

/**
 * Searches over suitable QR versions (preferring lower density), all fitting error-correction
 * levels, optimal encoding strategy, and all 8 mask patterns, applying exact GF(2) QArt
 * padding solving to each candidate to find the most handwriting-compatible valid QR matrix.
 */
export function findBestCompatibleQrMatrix(url: string): CandidateMatrixResult {
  const probeEncoder = new MixedEncoder(url);
  const minVersion = findMinimumVersion(probeEncoder, 0);

  // Evaluate minVersion, plus minVersion + 1 when minVersion is small/tight (<= 6)
  // so tight payloads (0 padding bytes at minVersion) can compare against a version with QArt room.
  const candidateVersions: Version[] = [minVersion];
  if (minVersion <= 6) {
    candidateVersions.push(minVersion + 1);
  }

  const ecls: readonly Ecl[] = [0, 1, 2, 3];
  const masks: readonly Mask[] = [0, 1, 2, 3, 4, 5, 6, 7];

  let best: CandidateMatrixResult | null = null;

  for (const version of candidateVersions) {
    const encoder = selectOptimalEncoder(url, version);
    const layout = getBaseHandwritingLayout(version);
    const stencil = getHandwritingStencil(layout);

    for (const ecl of ecls) {
      if (!fitsInVersion(encoder, version, ecl)) continue;

      for (const mask of masks) {
        const solved = solveQArtMatrix(
          encoder,
          { version, ecl, mask },
          stencil.desiredBits,
          stencil.priorities,
        );
        const score = scoreCandidateMatrix(solved.matrix, stencil, minVersion, solved.solvedBits);

        if (best === null || score < best.score) {
          best = {
            qr: solved.matrix,
            layout,
            solvedBits: solved.solvedBits,
            totalFreeBits: solved.totalFreeBits,
            score,
          };
        }
      }
    }
  }

  if (!best) {
    throw new Error('Unable to generate a valid QR matrix for the supplied URL.');
  }
  return best;
}
