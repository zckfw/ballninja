import {
  type Ecl,
  type Mask,
  ModuleFlag,
  type QrDetails,
  type QrMatrixData,
  type RsBlockInfo,
  type Version,
} from '../types';
import {
  encodeMessage,
  type InterleavedSequence,
  interleaveMessage,
  type QrEncoder,
} from './encoder';
import { FORMAT_INFO, getAlignmentCenters, getMaskFn, NUM_DATA_BITS, VERSION_INFO } from './tables';

export function iterateDataModules(size: number, callback: (x: number, y: number) => void): void {
  let y = size - 1;
  let dy = -1;
  let rowEnd = 9;
  let rowSteps = size - 10;

  for (let x = size - 1; x > 0; x -= 2) {
    while (true) {
      callback(x, y);
      callback(x - 1, y);
      if (y === rowEnd) break;
      y += dy;
    }
    dy *= -1;
    switch (x) {
      case size - 7:
        rowSteps = size - 1;
        rowEnd = 0;
        break;
      case 10:
        rowSteps = size - 18;
        rowEnd = 9;
        y = size - 9;
        break;
      case 8:
        x--;
        rowEnd += dy * rowSteps;
        break;
      default:
        rowEnd += dy * rowSteps;
        break;
    }
  }
}

export function visitFinderAndSeparators(
  size: number,
  set: (x: number, y: number, flags: number) => void,
): void {
  const drawFinder = (cx: number, cy: number): void => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= size || y >= size) continue;
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        if (dist === 4) {
          set(x, y, ModuleFlag.SEPARATOR);
        } else if (dist === 3) {
          set(x, y, ModuleFlag.FINDER | ModuleFlag.ON);
        } else if (dist === 2) {
          set(x, y, ModuleFlag.FINDER);
        } else {
          set(x, y, ModuleFlag.FINDER | ModuleFlag.MODIFIER | ModuleFlag.ON);
        }
      }
    }
  };

  drawFinder(3, 3);
  drawFinder(size - 4, 3);
  drawFinder(3, size - 4);
}

export function visitAlignmentPatterns(
  version: Version,
  size: number,
  set: (x: number, y: number, flags: number) => void,
): void {
  const coords = getAlignmentCenters(version);
  if (coords.length === 0) return;

  const lastIdx = coords.length - 1;
  for (let i = 0; i <= lastIdx; i++) {
    for (let j = 0; j <= lastIdx; j++) {
      if ((i === 0 && (j === 0 || j === lastIdx)) || (i === lastIdx && j === 0)) continue;
      const cx = coords[i];
      const cy = coords[j];
      if (cx === undefined || cy === undefined) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const x = cx + dx;
          const y = cy + dy;
          if (x < 0 || y < 0 || x >= size || y >= size) continue;
          const dist = Math.max(Math.abs(dx), Math.abs(dy));
          if (dist === 2) {
            set(x, y, ModuleFlag.ALIGNMENT | ModuleFlag.ON);
          } else if (dist === 1) {
            set(x, y, ModuleFlag.ALIGNMENT);
          } else {
            set(x, y, ModuleFlag.ALIGNMENT | ModuleFlag.MODIFIER | ModuleFlag.ON);
          }
        }
      }
    }
  }
}

export function visitTimingPatterns(
  size: number,
  set: (x: number, y: number, flags: number) => void,
): void {
  for (let i = 8; i < size - 8; i++) {
    const flag = ModuleFlag.TIMING | ((i & 1) === 0 ? ModuleFlag.ON : 0);
    set(6, i, flag);
    set(i, 6, flag);
  }
}

export function visitFormatInfo(
  ecl: Ecl,
  mask: Mask,
  size: number,
  set: (x: number, y: number, flags: number) => void,
): void {
  const bits = FORMAT_INFO[ecl]?.[mask] ?? 0;
  for (let i = 0; i < 6; i++) {
    set(8, i, ModuleFlag.FORMAT | ((bits >> i) & 1));
  }
  set(8, 7, ModuleFlag.FORMAT | ((bits >> 6) & 1));
  set(8, 8, ModuleFlag.FORMAT | ((bits >> 7) & 1));
  set(7, 8, ModuleFlag.FORMAT | ((bits >> 8) & 1));
  for (let i = 9; i < 15; i++) {
    set(14 - i, 8, ModuleFlag.FORMAT | ((bits >> i) & 1));
  }

  const copyFlag = ModuleFlag.FORMAT | ModuleFlag.MODIFIER;
  for (let i = 0; i < 8; i++) {
    set(size - 1 - i, 8, copyFlag | ((bits >> i) & 1));
  }
  for (let i = 8; i < 15; i++) {
    set(8, size - 15 + i, copyFlag | ((bits >> i) & 1));
  }
  // Always-dark module per ISO/IEC 18004
  set(8, size - 8, copyFlag | ModuleFlag.ON);
}

export function visitVersionInfo(
  version: Version,
  size: number,
  set: (x: number, y: number, flags: number) => void,
): void {
  if (version < 7) return;
  const bits = VERSION_INFO[version - 7] ?? 0;
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 3; j++) {
      const bit = (bits >> (i * 3 + j)) & 1;
      set(size - 11 + j, i, ModuleFlag.VERSION | bit);
      set(i, size - 11 + j, ModuleFlag.VERSION | ModuleFlag.MODIFIER | bit);
    }
  }
}

export function buildFunctionalMatrix(details: QrDetails): Uint16Array {
  const { version, ecl, mask } = details;
  const size = version * 4 + 17;
  const modules = new Uint16Array(size * size);
  const set = (x: number, y: number, flags: number): void => {
    modules[y * size + x] = (modules[y * size + x] ?? 0) | flags;
  };

  visitFinderAndSeparators(size, set);
  visitTimingPatterns(size, set);
  visitFormatInfo(ecl, mask, size, set);
  visitAlignmentPatterns(version, size, set);
  visitVersionInfo(version, size, set);

  return modules;
}

export interface CodewordMapping {
  readonly blockIndex: number;
  readonly symbolInBlock: number;
  readonly isPadding: boolean;
  readonly isEc: boolean;
}

export function buildInterleavedCodewordMap(
  blocks: readonly RsBlockInfo[],
): readonly CodewordMapping[] {
  const map: CodewordMapping[] = [];
  let maxData = 0;
  for (const blk of blocks) {
    if (blk.dataBytes > maxData) maxData = blk.dataBytes;
  }

  for (let col = 0; col < maxData; col++) {
    for (const blk of blocks) {
      if (col < blk.dataBytes) {
        map.push({
          blockIndex: blk.blockIndex,
          symbolInBlock: col,
          isPadding: col >= blk.contentBytes,
          isEc: false,
        });
      }
    }
  }

  const ecPerBlock = blocks[0]?.ecBytes ?? 0;
  for (let col = 0; col < ecPerBlock; col++) {
    for (const blk of blocks) {
      map.push({
        blockIndex: blk.blockIndex,
        symbolInBlock: blk.dataBytes + col,
        isPadding: false,
        isEc: true,
      });
    }
  }

  return map;
}

export function buildQrMatrixFromSequence(sequence: InterleavedSequence): QrMatrixData {
  const { details, bytes, blocks } = sequence;
  const { version, ecl, mask } = details;
  const size = version * 4 + 17;
  const totalCells = size * size;
  const modules = buildFunctionalMatrix(details);

  const codewordOfModule = new Int16Array(totalCells).fill(-1);
  const blockOfModule = new Int8Array(totalCells).fill(-1);
  const blockSymbolOfModule = new Int16Array(totalCells).fill(-1);
  const bitInByteOfModule = new Int8Array(totalCells).fill(-1);
  const isPaddingModule = new Uint8Array(totalCells);
  const isEcModule = new Uint8Array(totalCells);

  const totalCodewords = (NUM_DATA_BITS[version] ?? 0) >> 3;
  const cwMap = buildInterleavedCodewordMap(blocks);
  const maskFn = getMaskFn(mask);

  let bitIdx = 0;
  iterateDataModules(size, (x, y) => {
    const pos = y * size + x;
    if (modules[pos] !== 0) return;

    const cwIdx = bitIdx >> 3;
    const bitInByte = 7 - (bitIdx & 7);
    const rawBit = cwIdx < bytes.length ? ((bytes[cwIdx] ?? 0) >> bitInByte) & 1 : 0;
    const maskedBit = rawBit ^ (maskFn(x, y) ? 1 : 0);

    modules[pos] = ModuleFlag.DATA | maskedBit;

    if (cwIdx < totalCodewords) {
      const mapping = cwMap[cwIdx];
      if (mapping) {
        codewordOfModule[pos] = cwIdx;
        blockOfModule[pos] = mapping.blockIndex;
        blockSymbolOfModule[pos] = mapping.symbolInBlock;
        bitInByteOfModule[pos] = bitInByte;
        isPaddingModule[pos] = mapping.isPadding ? 1 : 0;
        isEcModule[pos] = mapping.isEc ? 1 : 0;
      }
    }

    bitIdx++;
  });

  return {
    version,
    ecl,
    mask,
    size,
    modules,
    codewordOfModule,
    blockOfModule,
    blockSymbolOfModule,
    bitInByteOfModule,
    isPaddingModule,
    isEcModule,
    blocks,
    totalCodewords,
  };
}

export function generateStandardQrMatrix(encoder: QrEncoder, details: QrDetails): QrMatrixData {
  const encoded = encodeMessage(encoder, details);
  const seq = interleaveMessage(encoded);
  return buildQrMatrixFromSequence(seq);
}
