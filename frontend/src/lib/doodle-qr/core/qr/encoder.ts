import type { Ecl, QrDetails, RsBlockInfo, Version } from '../types';
import {
  generatorPolynomial,
  NUM_BLOCKS,
  NUM_DATA_BITS,
  NUM_EC_BYTES,
  polynomialRemainder,
} from './tables';

export interface QrEncoder {
  bitLen(version: Version): number;
  encode(version: Version, push: (bits: number, len: number) => void): void;
}

interface EncodingMode {
  readonly indicator: number;
  cciLen(version: Version): number;
  segLen(version: Version, len: number): number;
  encodeBytes(version: Version, bytes: Uint8Array, push: (bits: number, len: number) => void): void;
}

const ALPHANUMERIC_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
const ALNUM_LUT = new Uint8Array(256).fill(255);
for (let i = 0; i < ALPHANUMERIC_CHARS.length; i++) {
  ALNUM_LUT[ALPHANUMERIC_CHARS.charCodeAt(i)] = i;
}

const NumericMode: EncodingMode = {
  indicator: 0b0001,
  cciLen: (version) => (version < 10 ? 10 : version < 27 ? 12 : 14),
  segLen: (version, len) => 4 + NumericMode.cciLen(version) + Math.ceil((len * 10) / 3),
  encodeBytes: (version, bytes, push) => {
    push(NumericMode.indicator, 4);
    push(bytes.length, NumericMode.cciLen(version));
    const groups = Math.floor(bytes.length / 3);
    for (let i = 0; i < groups; i++) {
      const v =
        ((bytes[i * 3] ?? 0x30) - 0x30) * 100 +
        ((bytes[i * 3 + 1] ?? 0x30) - 0x30) * 10 +
        ((bytes[i * 3 + 2] ?? 0x30) - 0x30);
      push(v, 10);
    }
    const rem = bytes.length % 3;
    if (rem === 1) {
      push((bytes[bytes.length - 1] ?? 0x30) - 0x30, 4);
    } else if (rem === 2) {
      push(
        ((bytes[bytes.length - 2] ?? 0x30) - 0x30) * 10 +
          ((bytes[bytes.length - 1] ?? 0x30) - 0x30),
        7,
      );
    }
  },
};

const AlphanumericMode: EncodingMode = {
  indicator: 0b0010,
  cciLen: (version) => (version < 10 ? 9 : version < 27 ? 11 : 13),
  segLen: (version, len) => 4 + AlphanumericMode.cciLen(version) + Math.ceil((len * 11) / 2),
  encodeBytes: (version, bytes, push) => {
    push(AlphanumericMode.indicator, 4);
    push(bytes.length, AlphanumericMode.cciLen(version));
    const pairs = Math.floor(bytes.length / 2);
    for (let i = 0; i < pairs; i++) {
      push((ALNUM_LUT[bytes[i * 2] ?? 0] ?? 0) * 45 + (ALNUM_LUT[bytes[i * 2 + 1] ?? 0] ?? 0), 11);
    }
    if (bytes.length & 1) {
      push(ALNUM_LUT[bytes[bytes.length - 1] ?? 0] ?? 0, 6);
    }
  },
};

const ByteMode: EncodingMode = {
  indicator: 0b0100,
  cciLen: (version) => (version < 10 ? 8 : 16),
  segLen: (version, len) => 4 + ByteMode.cciLen(version) + len * 8,
  encodeBytes: (version, bytes, push) => {
    push(ByteMode.indicator, 4);
    push(bytes.length, ByteMode.cciLen(version));
    for (let i = 0; i < bytes.length; i++) {
      push(bytes[i] ?? 0, 8);
    }
  },
};

const MODES: readonly EncodingMode[] = [NumericMode, AlphanumericMode, ByteMode];
const CHEAPEST_MODE = new Uint8Array(256).fill(2);
for (let i = 0; i < 256; i++) {
  const lut = ALNUM_LUT[i] ?? 255;
  if (lut < 10) CHEAPEST_MODE[i] = 0;
  else if (lut !== 255) CHEAPEST_MODE[i] = 1;
}

const STATE_MODE = [0, 0, 0, 1, 1, 2] as const;
const PREV_STATE = [2, 0, 1, 4, 3, 5] as const;
const CHAR_BITS = [4, 3, 3, 6, 5, 8] as const;
const FIRST_STATE = [0, 3, 5] as const;
const INF = 1 << 30;

interface Segment {
  readonly mode: number;
  readonly start: number;
  readonly end: number;
}

export class ByteEncoder implements QrEncoder {
  readonly bytes: Uint8Array;

  constructor(content: string) {
    this.bytes = new TextEncoder().encode(content);
  }

  bitLen(version: Version): number {
    return ByteMode.segLen(version, this.bytes.length);
  }

  encode(version: Version, push: (bits: number, len: number) => void): void {
    ByteMode.encodeBytes(version, this.bytes, push);
  }
}

/**
 * Optimal Viterbi mixed-mode QR encoder across Numeric, Alphanumeric, and Byte modes.
 * Preserves the exact UTF-8 byte sequence without modifying case or content.
 */
export class MixedEncoder implements QrEncoder {
  readonly bytes: Uint8Array;
  private readonly charModes: Uint8Array;
  private readonly cache: Array<{ bits: number; segments: Segment[] } | undefined> = [
    undefined,
    undefined,
    undefined,
  ];

  constructor(content: string) {
    this.bytes = new TextEncoder().encode(content);
    this.charModes = new Uint8Array(this.bytes.length);
    for (let i = 0; i < this.bytes.length; i++) {
      this.charModes[i] = CHEAPEST_MODE[this.bytes[i] ?? 0] ?? 2;
    }
  }

  bitLen(version: Version): number {
    const group = version < 10 ? 0 : version < 27 ? 1 : 2;
    let entry = this.cache[group];
    if (!entry) {
      entry = this.computeOptimalSegments(version);
      this.cache[group] = entry;
    }
    return entry.bits;
  }

  encode(version: Version, push: (bits: number, len: number) => void): void {
    const group = version < 10 ? 0 : version < 27 ? 1 : 2;
    let entry = this.cache[group];
    if (!entry) {
      entry = this.computeOptimalSegments(version);
      this.cache[group] = entry;
    }
    for (const seg of entry.segments) {
      MODES[seg.mode]?.encodeBytes(version, this.bytes.subarray(seg.start, seg.end), push);
    }
  }

  private computeOptimalSegments(version: Version): { bits: number; segments: Segment[] } {
    const n = this.charModes.length;
    if (n === 0) {
      return {
        bits: ByteMode.segLen(version, 0),
        segments: [{ mode: 2, start: 0, end: 0 }],
      };
    }

    const headers = MODES.map((m) => 4 + m.cciLen(version));
    let bits = new Int32Array(6).fill(INF);
    let count = new Int32Array(6).fill(INF);
    let start = new Int32Array(6).fill(INF);
    let nextBits = new Int32Array(6);
    let nextCount = new Int32Array(6);
    let nextStart = new Int32Array(6);
    const trace = new Uint8Array(n);

    let closedBits = 0;
    let closedCount = 0;

    for (let i = 0; i < n; i++) {
      const charMode = this.charModes[i] ?? 2;
      let best = 0;
      for (let k = 0; k < 6; k++) {
        const mode = STATE_MODE[k] ?? 2;
        const p = PREV_STATE[k] ?? 5;
        const cBits = CHAR_BITS[k] ?? 8;
        nextBits[k] = charMode > mode ? INF : (bits[p] ?? INF) + cBits;
        nextCount[k] = count[p] ?? INF;
        nextStart[k] = start[p] ?? INF;

        const open = closedBits + (headers[mode] ?? 12) + cBits;
        if (
          k === FIRST_STATE[mode] &&
          charMode <= mode &&
          (open < (nextBits[k] ?? INF) ||
            (open === nextBits[k] && closedCount + 1 < (nextCount[k] ?? INF)))
        ) {
          nextBits[k] = open;
          nextCount[k] = closedCount + 1;
          nextStart[k] = i;
          trace[i] = (trace[i] ?? 0) | (8 << mode);
        }

        const diff =
          (nextBits[k] ?? INF) - (nextBits[best] ?? INF) ||
          (nextCount[k] ?? INF) - (nextCount[best] ?? INF) ||
          (nextStart[k] ?? INF) - (nextStart[best] ?? INF);
        if (diff < 0) best = k;
      }
      trace[i] = (trace[i] ?? 0) | best;
      closedBits = nextBits[best] ?? 0;
      closedCount = nextCount[best] ?? 0;
      [bits, nextBits] = [nextBits, bits];
      [count, nextCount] = [nextCount, count];
      [start, nextStart] = [nextStart, start];
    }

    const segments: Segment[] = [];
    let k = (trace[n - 1] ?? 0) & 7;
    let end = n;
    for (let i = n - 1; i >= 0; i--) {
      const mode = STATE_MODE[k] ?? 2;
      if (k === FIRST_STATE[mode] && ((trace[i] ?? 0) & (8 << mode)) !== 0) {
        segments.push({ mode, start: i, end });
        end = i;
        k = i > 0 ? (trace[i - 1] ?? 0) & 7 : 0;
      } else {
        k = PREV_STATE[k] ?? 5;
      }
    }
    segments.reverse();
    return { bits: closedBits, segments };
  }
}

export interface EncodedMessage {
  readonly details: QrDetails;
  readonly messageBytes: Uint8Array;
  /** First byte index that is pure padding (safe to repurpose via QArt) */
  readonly paddingStart: number;
  readonly blocks: readonly RsBlockInfo[];
}

export function computeBlockLayout(
  version: Version,
  ecl: Ecl,
  paddingStart: number,
): readonly RsBlockInfo[] {
  const totalBytes = (NUM_DATA_BITS[version] ?? 0) >> 3;
  const totalEcBytes = NUM_EC_BYTES[version]?.[ecl] ?? 0;
  const totalMessageBytes = totalBytes - totalEcBytes;
  const numBlocks = NUM_BLOCKS[version]?.[ecl] ?? 1;
  const g2Blocks = totalBytes % numBlocks;
  const g1Blocks = numBlocks - g2Blocks;
  const messagePerG1 = Math.floor(totalMessageBytes / numBlocks);
  const ecPerBlock = totalEcBytes / numBlocks;
  const maxCorrectableErrors = Math.floor(ecPerBlock / 2);

  const blocks: RsBlockInfo[] = [];
  let remainingContent = paddingStart;

  for (let b = 0; b < numBlocks; b++) {
    const dataBytes = b < g1Blocks ? messagePerG1 : messagePerG1 + 1;
    const contentBytes = Math.min(dataBytes, remainingContent);
    remainingContent -= contentBytes;
    blocks.push({
      blockIndex: b,
      dataBytes,
      contentBytes,
      paddingBytes: dataBytes - contentBytes,
      ecBytes: ecPerBlock,
      maxCorrectableErrors,
    });
  }
  return blocks;
}

export function fitsInVersion(encoder: QrEncoder, version: Version, ecl: Ecl): boolean {
  const totalBytes = (NUM_DATA_BITS[version] ?? 0) >> 3;
  const capacity = totalBytes - (NUM_EC_BYTES[version]?.[ecl] ?? 0);
  const reqBytes = Math.ceil(encoder.bitLen(version) / 8);
  return reqBytes <= capacity;
}

export function findMinimumVersion(encoder: QrEncoder, minEcl: Ecl = 0): Version {
  for (let version = 1; version <= 40; version++) {
    if (fitsInVersion(encoder, version, minEcl)) {
      return version;
    }
  }
  throw new Error('URL exceeds maximum QR Code Version 40 capacity.');
}

export function encodeMessage(encoder: QrEncoder, details: QrDetails): EncodedMessage {
  const { version, ecl } = details;
  const totalBytes = (NUM_DATA_BITS[version] ?? 0) >> 3;
  const totalEcBytes = NUM_EC_BYTES[version]?.[ecl] ?? 0;
  const totalMessageBytes = totalBytes - totalEcBytes;

  const messageBytes = new Uint8Array(totalMessageBytes);
  let buf = 0;
  let bufLen = 0;
  let bytePos = 0;

  const push = (value: number, n: number): void => {
    buf = (buf << n) | value;
    bufLen += n;
    while (bufLen >= 8) {
      bufLen -= 8;
      messageBytes[bytePos++] = (buf >> bufLen) & 0xff;
    }
  };

  encoder.encode(version, push);

  const remainingBits = totalMessageBytes * 8 - bytePos * 8 - bufLen;
  if (remainingBits < 0) {
    throw new Error(`Payload exceeds capacity of QR V${version}-ECL${ecl}`);
  }
  push(0, Math.min(4, remainingBits));
  if (bufLen > 0) {
    push(0, 8 - bufLen);
  }

  const paddingStart = bytePos;
  let padByte = 0xec;
  for (let i = bytePos; i < totalMessageBytes; i++) {
    messageBytes[i] = padByte;
    padByte = padByte === 0xec ? 0x11 : 0xec;
  }

  const blocks = computeBlockLayout(version, ecl, paddingStart);
  return { details, messageBytes, paddingStart, blocks };
}

export interface InterleavedSequence {
  readonly details: QrDetails;
  readonly bytes: Uint8Array;
  readonly blocks: readonly RsBlockInfo[];
  readonly blockData: readonly Uint8Array[];
  readonly blockEc: readonly Uint8Array[];
}

export function interleaveMessage(encoded: EncodedMessage): InterleavedSequence {
  const { details, messageBytes, blocks } = encoded;
  const { version } = details;
  const numModules = NUM_DATA_BITS[version] ?? 0;
  const totalBytes = numModules >> 3;
  const remainderByte = numModules % 8 > 0 ? 1 : 0;

  const ecPerBlock = blocks[0]?.ecBytes ?? 0;
  const divisor = generatorPolynomial(ecPerBlock);

  const blockData: Uint8Array[] = [];
  const blockEc: Uint8Array[] = [];

  let offset = 0;
  let maxDataBytes = 0;
  for (const blk of blocks) {
    const slice = messageBytes.slice(offset, offset + blk.dataBytes);
    offset += blk.dataBytes;
    blockData.push(slice);
    blockEc.push(polynomialRemainder(slice, divisor));
    if (blk.dataBytes > maxDataBytes) maxDataBytes = blk.dataBytes;
  }

  const interleaved = new Uint8Array(totalBytes + remainderByte);
  let out = 0;

  for (let col = 0; col < maxDataBytes; col++) {
    for (let b = 0; b < blocks.length; b++) {
      const data = blockData[b];
      if (data && col < data.length) {
        interleaved[out++] = data[col] ?? 0;
      }
    }
  }

  for (let col = 0; col < ecPerBlock; col++) {
    for (let b = 0; b < blocks.length; b++) {
      interleaved[out++] = blockEc[b]?.[col] ?? 0;
    }
  }

  return { details, bytes: interleaved, blocks, blockData, blockEc };
}
