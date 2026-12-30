import { type FlattenedSegment, flattenCubicSegments, pointToCapsuleSdf } from '../geometry/bezier';
import {
  ConstraintClass,
  type ConstraintClassValue,
  ModuleFlag,
  type QrMatrixData,
  type VectorStroke,
} from '../types';

export interface SpatialConstraintField {
  readonly size: number;
  readonly classes: Uint8Array;
  readonly targetBits: Uint8Array;
  readonly weights: Float32Array;
  /** 1 if rendered strictly by crisp functional geometry (finders, separators, alignments) */
  readonly strictMask: Uint8Array;
}

export interface CoverageEvaluation {
  readonly size: number;
  /** Gaussian-weighted ink coverage [0..1] inside each module's central sampling core */
  readonly coreCoverage: Float32Array;
  /** Exact signed distance to nearest ink stroke at each module center (negative = inside ink) */
  readonly centerSdf: Float32Array;
}

// Precomputed 5x5 normalized Gaussian sampling kernel inside [-rCore, +rCore]^2
const SAMPLE_OFFSETS: readonly { dx: number; dy: number; weight: number }[] = (() => {
  const pts: { dx: number; dy: number; weight: number }[] = [];
  const sigma = 0.65;
  let sum = 0;
  for (let iy = -2; iy <= 2; iy++) {
    for (let ix = -2; ix <= 2; ix++) {
      const u = ix / 2; // [-1, 1]
      const v = iy / 2;
      const w = Math.exp(-(u * u + v * v) / (2 * sigma * sigma));
      pts.push({ dx: u, dy: v, weight: w });
      sum += w;
    }
  }
  return pts.map((p) => ({ dx: p.dx, dy: p.dy, weight: p.weight / sum }));
})();

export function buildSpatialConstraintField(qr: QrMatrixData): SpatialConstraintField {
  const size = qr.size;
  const total = size * size;
  const classes = new Uint8Array(total);
  const targetBits = new Uint8Array(total);
  const weights = new Float32Array(total);
  const strictMask = new Uint8Array(total);

  for (let i = 0; i < total; i++) {
    const flags = qr.modules[i] ?? 0;
    targetBits[i] = flags & ModuleFlag.ON ? 1 : 0;

    let cls: ConstraintClassValue;
    let weight: number;
    let strict = 0;

    if ((flags & ModuleFlag.FINDER) !== 0) {
      cls = ConstraintClass.PROTECTED_FINDER;
      weight = 10.0;
      strict = 1;
    } else if ((flags & ModuleFlag.SEPARATOR) !== 0) {
      cls = ConstraintClass.PROTECTED_SEPARATOR;
      weight = 10.0;
      strict = 1;
    } else if ((flags & ModuleFlag.ALIGNMENT) !== 0) {
      cls = ConstraintClass.PROTECTED_ALIGNMENT;
      weight = 8.0;
      strict = 1;
    } else if ((flags & ModuleFlag.FORMAT) !== 0) {
      cls = ConstraintClass.PROTECTED_FORMAT;
      weight = 6.0;
    } else if ((flags & ModuleFlag.VERSION) !== 0) {
      cls = ConstraintClass.PROTECTED_VERSION;
      weight = 5.0;
    } else if ((flags & ModuleFlag.TIMING) !== 0) {
      cls = ConstraintClass.PROTECTED_TIMING;
      weight = 4.0;
    } else if (qr.isPaddingModule[i] === 1) {
      cls = ConstraintClass.DATA_PADDING;
      weight = 1.0;
    } else if (qr.isEcModule[i] === 1) {
      cls = ConstraintClass.DATA_EC;
      weight = 1.05;
    } else {
      cls = ConstraintClass.DATA_CONTENT;
      weight = 1.1;
    }

    classes[i] = cls;
    weights[i] = weight;
    strictMask[i] = strict;
  }

  return { size, classes, targetBits, weights, strictMask };
}

export interface SpatialStrokeIndex {
  readonly size: number;
  readonly capsules: readonly FlattenedSegment[];
  readonly buckets: readonly (readonly number[])[];
}

/**
 * Spatial hash grid over integer QR modules for O(1) capsule SDF lookups.
 */
export function buildSpatialStrokeIndex(
  size: number,
  strokes: readonly VectorStroke[],
): SpatialStrokeIndex {
  const capsules: FlattenedSegment[] = [];
  for (const stroke of strokes) {
    const flat = flattenCubicSegments(stroke.segments, stroke.baseWidth, stroke.segmentWidths);
    for (const seg of flat) {
      capsules.push(seg);
    }
  }

  const buckets: number[][] = Array.from({ length: size * size }, () => []);
  const pad = 0.45;
  for (let c = 0; c < capsules.length; c++) {
    const cap = capsules[c];
    if (!cap) continue;
    const x0 = Math.max(0, Math.floor(cap.minX - pad));
    const y0 = Math.max(0, Math.floor(cap.minY - pad));
    const x1 = Math.min(size - 1, Math.floor(cap.maxX + pad));
    const y1 = Math.min(size - 1, Math.floor(cap.maxY + pad));
    for (let y = y0; y <= y1; y++) {
      const rowOff = y * size;
      for (let x = x0; x <= x1; x++) {
        buckets[rowOff + x]?.push(c);
      }
    }
  }

  return { size, capsules, buckets };
}

export function queryPointSdf(index: SpatialStrokeIndex, px: number, py: number): number {
  const mx = Math.max(0, Math.min(index.size - 1, Math.floor(px)));
  const my = Math.max(0, Math.min(index.size - 1, Math.floor(py)));
  const bucket = index.buckets[my * index.size + mx];
  if (!bucket) return 1e6;
  let minSdf = 1e6;
  for (const capIdx of bucket) {
    const cap = index.capsules[capIdx];
    if (!cap) continue;
    const d = pointToCapsuleSdf(px, py, cap);
    if (d < minSdf) minSdf = d;
  }
  return minSdf;
}

/**
 * Evaluates Gaussian-supersampled core ink coverage (5x5 sub-grid over [cx +- rCore])
 * and center SDF for every QR module.
 */
export function evaluateStrokeCoverage(
  size: number,
  strokes: readonly VectorStroke[],
  strictMask?: Uint8Array,
  targetBits?: Uint8Array,
  coreRadius = 0.21,
): CoverageEvaluation {
  const total = size * size;
  const coreCoverage = new Float32Array(total);
  const centerSdf = new Float32Array(total).fill(10);
  const index = buildSpatialStrokeIndex(size, strokes);

  const aaWidth = 0.055;

  for (let my = 0; my < size; my++) {
    for (let mx = 0; mx < size; mx++) {
      const idx = my * size + mx;
      if (strictMask && strictMask[idx] === 1) {
        const bit = targetBits ? (targetBits[idx] ?? 0) : 0;
        coreCoverage[idx] = bit;
        centerSdf[idx] = bit ? -0.5 : 0.5;
        continue;
      }

      const bucket = index.buckets[idx];
      if (!bucket || bucket.length === 0) {
        coreCoverage[idx] = 0;
        centerSdf[idx] = 10;
        continue;
      }

      const cx = mx + 0.5;
      const cy = my + 0.5;

      // Center SDF
      let cMin = 1e6;
      for (const capIdx of bucket) {
        const cap = index.capsules[capIdx];
        if (!cap) continue;
        const d = pointToCapsuleSdf(cx, cy, cap);
        if (d < cMin) cMin = d;
      }
      centerSdf[idx] = cMin;

      // Fast accept/reject if far from all capsules or deeply inside one
      if (cMin > coreRadius * 1.45 + aaWidth) {
        coreCoverage[idx] = 0;
        continue;
      }
      if (cMin < -(coreRadius * 1.45 + aaWidth)) {
        coreCoverage[idx] = 1;
        continue;
      }

      // 5x5 Gaussian-weighted supersampled coverage over the central sampling core
      let cov = 0;
      for (const sample of SAMPLE_OFFSETS) {
        const sx = cx + sample.dx * coreRadius;
        const sy = cy + sample.dy * coreRadius;
        let minSdf = 1e6;
        for (const capIdx of bucket) {
          const cap = index.capsules[capIdx];
          if (!cap) continue;
          const d = pointToCapsuleSdf(sx, sy, cap);
          if (d < minSdf) minSdf = d;
        }
        const ink = Math.max(0, Math.min(1, 0.5 - minSdf / (2 * aaWidth)));
        cov += sample.weight * ink;
      }
      coreCoverage[idx] = cov;
    }
  }

  return { size, coreCoverage, centerSdf };
}
