import type { Ecl, Mask } from '../types';

/**
 * ISO/IEC 18004 QR Code tables and GF(256) arithmetic (primitive polynomial 0x11D).
 * Table layout follows ISO/IEC 18004 standard definitions (versions 1..40).
 */

export const EXP_TABLE = new Uint8Array(255);
export const LOG_TABLE = new Uint8Array(256);

{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP_TABLE[i] = x;
    LOG_TABLE[x] = i;
    x <<= 1;
    if (x & 0x100) {
      x ^= 0x11d;
    }
  }
}

export function gf256Mul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return EXP_TABLE[((LOG_TABLE[a] ?? 0) + (LOG_TABLE[b] ?? 0)) % 255] ?? 0;
}

export function generatorPolynomial(eccPerBlock: number): Uint8Array {
  let prev = new Uint8Array(eccPerBlock);
  let curr = new Uint8Array(eccPerBlock);
  for (let i = 2; i <= eccPerBlock; i++) {
    const tmp = prev;
    prev = curr;
    curr = tmp;
    curr[i - 1] = ((prev[i - 2] ?? 0) + i - 1) % 255;
    for (let j = i - 2; j > 0; j--) {
      const exp = ((prev[j - 1] ?? 0) + i - 1) % 255;
      curr[j] = LOG_TABLE[(EXP_TABLE[prev[j] ?? 0] ?? 0) ^ (EXP_TABLE[exp] ?? 0)] ?? 0;
    }
    curr[0] = LOG_TABLE[(EXP_TABLE[prev[0] ?? 0] ?? 0) ^ (EXP_TABLE[i - 1] ?? 0)] ?? 0;
  }
  return curr;
}

export function polynomialRemainder(data: Uint8Array, generator: Uint8Array): Uint8Array {
  const base = new Uint8Array(data.length + generator.length);
  base.set(data);
  for (let i = 0; i < data.length; i++) {
    const lead = base[i] ?? 0;
    if (lead === 0) continue;
    const alphaDiff = LOG_TABLE[lead] ?? 0;
    for (let j = 0; j < generator.length; j++) {
      base[i + j + 1] =
        (base[i + j + 1] ?? 0) ^ (EXP_TABLE[((generator[j] ?? 0) + alphaDiff) % 255] ?? 0);
    }
  }
  return base.subarray(data.length, data.length + generator.length);
}

export const NUM_DATA_BITS: readonly number[] = [
  0, 208, 359, 567, 807, 1079, 1383, 1568, 1936, 2336, 2768, 3232, 3728, 4256, 4651, 5243, 5867,
  6523, 7211, 7931, 8683, 9252, 10068, 10916, 11796, 12708, 13652, 14628, 15371, 16411, 17483,
  18587, 19723, 20891, 22091, 23008, 24272, 25568, 26896, 28256, 29648,
];

export const NUM_EC_BYTES: readonly (readonly [number, number, number, number])[] = [
  [0, 0, 0, 0],
  [7, 10, 13, 17],
  [10, 16, 22, 28],
  [15, 26, 36, 44],
  [20, 36, 52, 64],
  [26, 48, 72, 88],
  [36, 64, 96, 112],
  [40, 72, 108, 130],
  [48, 88, 132, 156],
  [60, 110, 160, 192],
  [72, 130, 192, 224],
  [80, 150, 224, 264],
  [96, 176, 260, 308],
  [104, 198, 288, 352],
  [120, 216, 320, 384],
  [132, 240, 360, 432],
  [144, 280, 408, 480],
  [168, 308, 448, 532],
  [180, 338, 504, 588],
  [196, 364, 546, 650],
  [224, 416, 600, 700],
  [224, 442, 644, 750],
  [252, 476, 690, 816],
  [270, 504, 750, 900],
  [300, 560, 810, 960],
  [312, 588, 870, 1050],
  [336, 644, 952, 1110],
  [360, 700, 1020, 1200],
  [390, 728, 1050, 1260],
  [420, 784, 1140, 1350],
  [450, 812, 1200, 1440],
  [480, 868, 1290, 1530],
  [510, 924, 1350, 1620],
  [540, 980, 1440, 1710],
  [570, 1036, 1530, 1800],
  [570, 1064, 1590, 1890],
  [600, 1120, 1680, 1980],
  [630, 1204, 1770, 2100],
  [660, 1260, 1860, 2220],
  [720, 1316, 1950, 2310],
  [750, 1372, 2040, 2430],
];

export const NUM_BLOCKS: readonly (readonly [number, number, number, number])[] = [
  [0, 0, 0, 0],
  [1, 1, 1, 1],
  [1, 1, 1, 1],
  [1, 1, 2, 2],
  [1, 2, 2, 4],
  [1, 2, 4, 4],
  [2, 4, 4, 4],
  [2, 4, 6, 5],
  [2, 4, 6, 6],
  [2, 5, 8, 8],
  [4, 5, 8, 8],
  [4, 5, 8, 11],
  [4, 8, 10, 11],
  [4, 9, 12, 16],
  [4, 9, 16, 16],
  [6, 10, 12, 18],
  [6, 10, 17, 16],
  [6, 11, 16, 19],
  [6, 13, 18, 21],
  [7, 14, 21, 25],
  [8, 16, 20, 25],
  [8, 17, 23, 25],
  [9, 17, 23, 34],
  [9, 18, 25, 30],
  [10, 20, 27, 32],
  [12, 21, 29, 35],
  [12, 23, 34, 37],
  [12, 25, 34, 40],
  [13, 26, 35, 42],
  [14, 28, 38, 45],
  [15, 29, 40, 48],
  [16, 31, 43, 51],
  [17, 33, 45, 54],
  [18, 35, 48, 57],
  [19, 37, 51, 60],
  [19, 38, 53, 63],
  [20, 40, 56, 66],
  [21, 43, 59, 70],
  [22, 45, 62, 74],
  [24, 47, 65, 77],
  [25, 49, 68, 81],
];

/** Alignment spacing offsets starting at version 7 */
export const ALIGN_OFFSETS: readonly number[] = [
  16, 18, 20, 22, 24, 26, 28, 20, 22, 24, 24, 26, 28, 28, 22, 24, 24, 26, 26, 28, 28, 24, 24, 26,
  26, 26, 28, 28, 24, 26, 26, 26, 28, 28,
];

/** BCH(18, 6) version info bits starting at version 7 */
export const VERSION_INFO: readonly number[] = [
  0x07c94, 0x085bc, 0x09a99, 0x0a4d3, 0x0bbf6, 0x0c762, 0x0d847, 0x0e60d, 0x0f928, 0x10b78, 0x1145d,
  0x12a17, 0x13532, 0x149a6, 0x15683, 0x168c9, 0x177ec, 0x18ec4, 0x191e1, 0x1afab, 0x1b08e, 0x1cc1a,
  0x1d33f, 0x1ed75, 0x1f250, 0x209d5, 0x216f0, 0x228ba, 0x2379f, 0x24b0b, 0x2542e, 0x26a64, 0x27541,
  0x28c69,
];

/** BCH(15, 5) XOR 0x5412 format info indexed by [ecl][mask] */
export const FORMAT_INFO: readonly (readonly number[])[] = [
  [0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976],
  [0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0],
  [0x355f, 0x3068, 0x3f31, 0x3a06, 0x24b4, 0x2183, 0x2eda, 0x2bed],
  [0x1689, 0x13be, 0x1ce7, 0x19d0, 0x0762, 0x0255, 0x0d0c, 0x083b],
];

export const MASK_FUNCTIONS: readonly ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x, _y) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + (y >> 1)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

export function getAlignmentCenters(version: number): readonly number[] {
  if (version < 2) return [];
  const size = version * 4 + 17;
  const first = 6;
  const last = size - 7;
  const count = Math.floor(version / 7) + 2;
  const coords: number[] = [first];
  if (version >= 7) {
    const step = ALIGN_OFFSETS[version - 7] ?? 0;
    for (let i = count - 2; i >= 1; i--) {
      coords.push(last - i * step);
    }
  }
  coords.push(last);
  return coords;
}

export function getDataCapacityBytes(version: number, ecl: Ecl): number {
  const totalBytes = (NUM_DATA_BITS[version] ?? 0) >> 3;
  return totalBytes - (NUM_EC_BYTES[version]?.[ecl] ?? 0);
}

export function getMaskFn(mask: Mask): (x: number, y: number) => boolean {
  return MASK_FUNCTIONS[mask] ?? MASK_FUNCTIONS[0] ?? (() => false);
}
