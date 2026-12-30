import type { QrDetails, QrMatrixData } from '../types';
import { encodeMessage, interleaveMessage, type QrEncoder } from './encoder';
import { buildQrMatrixFromSequence } from './matrix';
import { generatorPolynomial, getMaskFn, polynomialRemainder } from './tables';

export interface QArtTargetModule {
  /** Module linear index y * size + x */
  readonly moduleIndex: number;
  /** Desired final displayed bit (0 = light, 1 = dark) */
  readonly desiredBit: 0 | 1;
  /** Priority weight (higher = locked first during GF(2) elimination) */
  readonly priority: number;
}

export interface QArtSolveResult {
  readonly matrix: QrMatrixData;
  readonly solvedBits: number;
  readonly totalFreeBits: number;
}

function getRowBit(row: Uint32Array, bit: number): number {
  return ((row[bit >>> 5] ?? 0) >>> (bit & 31)) & 1;
}

function setRowBit(row: Uint32Array, bit: number): void {
  const idx = bit >>> 5;
  row[idx] = (row[idx] ?? 0) | (1 << (bit & 31));
}

function xorRowInPlace(dst: Uint32Array, src: Uint32Array): void {
  for (let i = 0; i < dst.length; i++) {
    dst[i] = (dst[i] ?? 0) ^ (src[i] ?? 0);
  }
}

/**
 * Exact GF(2) bit-level QArt solver (inspired by Russ Cox's QArt algorithm).
 *
 * Uses the free padding bytes after the URL's 4-bit terminator as GF(2) degrees
 * of freedom. Because Reed-Solomon parity over GF(256) is linear over GF(2),
 * Gauss-Jordan elimination locks the highest-priority target modules across both
 * padding AND error-correction bytes while keeping:
 *   - every URL content bit 100% unmodified
 *   - Reed-Solomon syndrome identically 0 (zero error-correction budget spent!)
 */
export function solveQArtMatrix(
  encoder: QrEncoder,
  details: QrDetails,
  desiredBits: Uint8Array,
  priorities: Float32Array,
): QArtSolveResult {
  const encoded = encodeMessage(encoder, details);
  const baselineSeq = interleaveMessage(encoded);
  const baselineMatrix = buildQrMatrixFromSequence(baselineSeq);

  const { blocks } = encoded;
  const size = baselineMatrix.size;
  const maskFn = getMaskFn(details.mask);

  // Check if any block has free padding bytes at all.
  let totalFreeBits = 0;
  for (const blk of blocks) {
    totalFreeBits += blk.paddingBytes * 8;
  }
  if (totalFreeBits === 0) {
    return { matrix: baselineMatrix, solvedBits: 0, totalFreeBits: 0 };
  }

  // Group prioritized candidate modules per RS block.
  interface BlockBitTarget {
    readonly symbolInBlock: number;
    readonly bitInByte: number; // 7..0
    readonly desiredUnmaskedBit: number;
    readonly priority: number;
  }

  const targetsPerBlock: BlockBitTarget[][] = blocks.map(() => []);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      const blkIdx = baselineMatrix.blockOfModule[idx] ?? -1;
      if (blkIdx < 0) continue;

      const prio = priorities[idx] ?? 0;
      if (prio <= 0) continue;

      const sym = baselineMatrix.blockSymbolOfModule[idx] ?? -1;
      const blk = blocks[blkIdx];
      if (!blk || sym < blk.contentBytes) continue;

      const bitInByte = baselineMatrix.bitInByteOfModule[idx] ?? 0;
      const maskBit = maskFn(x, y) ? 1 : 0;
      const desiredUnmaskedBit = ((desiredBits[idx] ?? 0) & 1) ^ maskBit;

      targetsPerBlock[blkIdx]?.push({
        symbolInBlock: sym,
        bitInByte,
        desiredUnmaskedBit,
        priority: prio,
      });
    }
  }

  const solvedMessageBytes = encoded.messageBytes.slice();
  const ecPerBlock = blocks[0]?.ecBytes ?? 0;
  const divisor = generatorPolynomial(ecPerBlock);

  let blockMsgOffset = 0;
  let totalSolvedBits = 0;

  for (let b = 0; b < blocks.length; b++) {
    const blk = blocks[b];
    if (!blk) continue;
    const k = blk.dataBytes;
    const c = blk.contentBytes;
    const p = blk.paddingBytes;

    if (p === 0) {
      blockMsgOffset += k;
      continue;
    }

    const freeBits = p * 8;
    const targets = targetsPerBlock[b];
    if (!targets || targets.length === 0) {
      blockMsgOffset += k;
      continue;
    }

    // Deterministic descending priority sort (tie-break by symbol & bit position).
    targets.sort(
      (a, z) =>
        z.priority - a.priority || a.symbolInBlock - z.symbolInBlock || z.bitInByte - a.bitInByte,
    );

    // Baseline codeword with content intact and padding bytes zeroed.
    const baseData = new Uint8Array(k);
    baseData.set(encoded.messageBytes.subarray(blockMsgOffset, blockMsgOffset + c), 0);
    const baseEc = polynomialRemainder(baseData, divisor);

    // Precompute RS parity basis for each of the freeBits unit vectors.
    const ecBasis: Uint8Array[] = new Array<Uint8Array>(freeBits);
    const unitData = new Uint8Array(k);
    for (let f = 0; f < freeBits; f++) {
      const byteIdx = c + (f >> 3);
      const bitShift = 7 - (f & 7);
      unitData[byteIdx] = 1 << bitShift;
      ecBasis[f] = polynomialRemainder(unitData, divisor);
      unitData[byteIdx] = 0;
    }

    // Incremental GF(2) Gaussian elimination in upper-triangular pivot table.
    const words = Math.ceil((freeBits + 1) / 32);
    const pivots: Array<Uint32Array | null> = new Array<Uint32Array | null>(freeBits).fill(null);
    let lockedCount = 0;

    for (let t = 0; t < targets.length && lockedCount < freeBits; t++) {
      const target = targets[t];
      if (!target) continue;
      const row = new Uint32Array(words);
      let baseBit = 0;

      if (target.symbolInBlock < k) {
        // Padding byte bit directly corresponds to a single free variable.
        const f = (target.symbolInBlock - c) * 8 + (7 - target.bitInByte);
        setRowBit(row, f);
        baseBit = 0;
      } else {
        // EC byte bit is an exact GF(2)-linear combination of free padding bits.
        const ecIdx = target.symbolInBlock - k;
        baseBit = ((baseEc[ecIdx] ?? 0) >> target.bitInByte) & 1;
        for (let f = 0; f < freeBits; f++) {
          if ((((ecBasis[f]?.[ecIdx] ?? 0) >> target.bitInByte) & 1) !== 0) {
            setRowBit(row, f);
          }
        }
      }

      const rhs = target.desiredUnmaskedBit ^ baseBit;
      if (rhs !== 0) {
        setRowBit(row, freeBits);
      }

      // Reduce against existing pivots.
      for (let col = 0; col < freeBits; col++) {
        if (getRowBit(row, col) === 0) continue;
        const existing = pivots[col] ?? null;
        if (existing !== null) {
          xorRowInPlace(row, existing);
        } else {
          pivots[col] = row;
          lockedCount++;
          break;
        }
      }
    }

    // Back-substitution for the free padding bits.
    // Unconstrained free bits default to standard alternating QR pad bytes (0xEC / 0x11).
    const u = new Uint8Array(freeBits);
    for (let col = freeBits - 1; col >= 0; col--) {
      const pivotRow = pivots[col] ?? null;
      if (pivotRow === null) {
        const padByteIdx = col >> 3;
        const padVal = (padByteIdx & 1) === 0 ? 0xec : 0x11;
        const bitShift = 7 - (col & 7);
        u[col] = (padVal >> bitShift) & 1;
      } else {
        let val = getRowBit(pivotRow, freeBits);
        for (let j = col + 1; j < freeBits; j++) {
          if (getRowBit(pivotRow, j) !== 0) {
            val ^= u[j] ?? 0;
          }
        }
        u[col] = val;
      }
    }

    // Write solved padding bits back into the block's message bytes.
    for (let padByte = 0; padByte < p; padByte++) {
      let val = 0;
      for (let bit = 0; bit < 8; bit++) {
        val = (val << 1) | (u[padByte * 8 + bit] ?? 0);
      }
      solvedMessageBytes[blockMsgOffset + c + padByte] = val;
    }

    totalSolvedBits += lockedCount;
    blockMsgOffset += k;
  }

  const solvedSeq = interleaveMessage({
    ...encoded,
    messageBytes: solvedMessageBytes,
  });

  return {
    matrix: buildQrMatrixFromSequence(solvedSeq),
    solvedBits: totalSolvedBits,
    totalFreeBits,
  };
}
