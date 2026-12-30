import type { CubicSegment, Vec2 } from '../types';

export interface GlyphStrokeDef {
  readonly segments: readonly CubicSegment[];
  /** Relative thickness multiplier around base stroke width (subtle hand pressure variation) */
  readonly widthScale: number;
  /** Natural writing speed multiplier for animation */
  readonly speedFactor: number;
  /** Whether this stroke is a tiny dot (e.g. dot on 'i') */
  readonly isDot?: boolean;
}

export interface GlyphDef {
  readonly char: string;
  /** Normalized advance width (typical lowercase ~0.78-0.88, uppercase ~0.92-1.0) */
  readonly advance: number;
  /** Normalized counter center(s) that should stay open/white for legibility */
  readonly counters: readonly Vec2[];
  readonly strokes: readonly GlyphStrokeDef[];
}

function c(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number,
): CubicSegment {
  return {
    p0: { x: x0, y: y0 },
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
    p3: { x: x3, y: y3 },
  };
}

/**
 * Custom original handwritten Bézier vector glyphs crafted specifically for the fixed message:
 *   "Scan this QR code to play now"
 *
 * Coordinate convention:
 *   x in [0, advance]
 *   y = 0.00 : cap height / ascender top
 *   y = 0.30 : lowercase x-height
 *   y = 0.88 : baseline
 *   y = 1.12 : descender bottom (p, y)
 *
 * Precomputed once and frozen for zero-allocation reuse across URL changes.
 */
const GLYPH_MAP: Readonly<Record<string, GlyphDef>> = Object.freeze({
  S: {
    char: 'S',
    advance: 0.9,
    counters: [
      { x: 0.48, y: 0.25 },
      { x: 0.42, y: 0.68 },
    ],
    strokes: [
      {
        widthScale: 1.04,
        speedFactor: 0.95,
        segments: [
          c(0.76, 0.16, 0.64, 0.0, 0.2, 0.01, 0.15, 0.22),
          c(0.15, 0.22, 0.1, 0.43, 0.8, 0.42, 0.8, 0.66),
          c(0.8, 0.66, 0.8, 0.9, 0.34, 0.94, 0.1, 0.78),
        ],
      },
    ],
  },

  c: {
    char: 'c',
    advance: 0.78,
    counters: [{ x: 0.46, y: 0.58 }],
    strokes: [
      {
        widthScale: 0.98,
        speedFactor: 1.06,
        segments: [
          c(0.68, 0.38, 0.56, 0.24, 0.16, 0.26, 0.12, 0.56),
          c(0.12, 0.56, 0.08, 0.86, 0.48, 0.92, 0.7, 0.78),
        ],
      },
    ],
  },

  a: {
    char: 'a',
    advance: 0.86,
    counters: [{ x: 0.41, y: 0.58 }],
    strokes: [
      {
        widthScale: 0.98,
        speedFactor: 1.0,
        segments: [
          c(0.66, 0.4, 0.52, 0.24, 0.14, 0.28, 0.12, 0.58),
          c(0.12, 0.58, 0.1, 0.88, 0.5, 0.9, 0.68, 0.66),
        ],
      },
      {
        widthScale: 1.02,
        speedFactor: 1.12,
        segments: [c(0.7, 0.32, 0.68, 0.54, 0.67, 0.74, 0.78, 0.87)],
      },
    ],
  },

  n: {
    char: 'n',
    advance: 0.86,
    counters: [{ x: 0.44, y: 0.62 }],
    strokes: [
      {
        widthScale: 1.02,
        speedFactor: 1.15,
        segments: [c(0.17, 0.32, 0.16, 0.52, 0.15, 0.72, 0.14, 0.88)],
      },
      {
        widthScale: 0.98,
        speedFactor: 1.02,
        segments: [
          c(0.17, 0.48, 0.3, 0.24, 0.64, 0.26, 0.7, 0.5),
          c(0.7, 0.5, 0.73, 0.66, 0.72, 0.78, 0.76, 0.88),
        ],
      },
    ],
  },

  t: {
    char: 't',
    advance: 0.74,
    counters: [],
    strokes: [
      {
        widthScale: 1.02,
        speedFactor: 1.08,
        segments: [
          c(0.39, 0.08, 0.38, 0.34, 0.36, 0.64, 0.4, 0.82),
          c(0.4, 0.82, 0.44, 0.91, 0.6, 0.9, 0.68, 0.82),
        ],
      },
      {
        widthScale: 0.94,
        speedFactor: 1.18,
        segments: [c(0.12, 0.35, 0.3, 0.33, 0.48, 0.31, 0.66, 0.3)],
      },
    ],
  },

  h: {
    char: 'h',
    advance: 0.86,
    counters: [{ x: 0.44, y: 0.64 }],
    strokes: [
      {
        widthScale: 1.03,
        speedFactor: 1.1,
        segments: [c(0.18, 0.03, 0.17, 0.32, 0.15, 0.62, 0.14, 0.88)],
      },
      {
        widthScale: 0.98,
        speedFactor: 1.02,
        segments: [
          c(0.16, 0.5, 0.3, 0.26, 0.65, 0.27, 0.7, 0.52),
          c(0.7, 0.52, 0.73, 0.67, 0.72, 0.78, 0.76, 0.88),
        ],
      },
    ],
  },

  i: {
    char: 'i',
    advance: 0.52,
    counters: [],
    strokes: [
      {
        widthScale: 1.0,
        speedFactor: 1.16,
        segments: [c(0.27, 0.35, 0.26, 0.56, 0.25, 0.74, 0.32, 0.87)],
      },
      {
        widthScale: 1.12,
        speedFactor: 1.35,
        isDot: true,
        segments: [c(0.26, 0.11, 0.27, 0.12, 0.29, 0.14, 0.3, 0.15)],
      },
    ],
  },

  s: {
    char: 's',
    advance: 0.78,
    counters: [
      { x: 0.42, y: 0.41 },
      { x: 0.4, y: 0.72 },
    ],
    strokes: [
      {
        widthScale: 0.98,
        speedFactor: 1.0,
        segments: [
          c(0.66, 0.36, 0.52, 0.24, 0.18, 0.26, 0.16, 0.43),
          c(0.16, 0.43, 0.15, 0.58, 0.7, 0.54, 0.68, 0.73),
          c(0.68, 0.73, 0.66, 0.9, 0.3, 0.92, 0.11, 0.81),
        ],
      },
    ],
  },

  Q: {
    char: 'Q',
    advance: 1.02,
    counters: [{ x: 0.47, y: 0.46 }],
    strokes: [
      {
        widthScale: 1.06,
        speedFactor: 0.92,
        segments: [
          c(0.5, 0.05, 0.16, 0.04, 0.06, 0.32, 0.08, 0.5),
          c(0.08, 0.5, 0.1, 0.84, 0.48, 0.9, 0.74, 0.74),
          c(0.74, 0.74, 0.92, 0.56, 0.86, 0.06, 0.5, 0.05),
        ],
      },
      {
        widthScale: 1.02,
        speedFactor: 1.18,
        segments: [c(0.55, 0.62, 0.68, 0.74, 0.8, 0.85, 0.95, 0.96)],
      },
    ],
  },

  R: {
    char: 'R',
    advance: 0.94,
    counters: [{ x: 0.44, y: 0.28 }],
    strokes: [
      {
        widthScale: 1.06,
        speedFactor: 1.1,
        segments: [c(0.17, 0.05, 0.16, 0.34, 0.15, 0.62, 0.14, 0.88)],
      },
      {
        widthScale: 1.02,
        speedFactor: 0.96,
        segments: [
          c(0.18, 0.08, 0.56, 0.01, 0.82, 0.14, 0.78, 0.34),
          c(0.78, 0.34, 0.74, 0.5, 0.44, 0.52, 0.2, 0.49),
        ],
      },
      {
        widthScale: 1.02,
        speedFactor: 1.14,
        segments: [c(0.42, 0.5, 0.56, 0.64, 0.7, 0.78, 0.84, 0.88)],
      },
    ],
  },

  o: {
    char: 'o',
    advance: 0.84,
    counters: [{ x: 0.43, y: 0.58 }],
    strokes: [
      {
        widthScale: 1.0,
        speedFactor: 0.98,
        segments: [
          c(0.44, 0.28, 0.14, 0.28, 0.08, 0.54, 0.13, 0.74),
          c(0.13, 0.74, 0.2, 0.92, 0.62, 0.92, 0.73, 0.7),
          c(0.73, 0.7, 0.82, 0.48, 0.7, 0.28, 0.44, 0.28),
        ],
      },
    ],
  },

  d: {
    char: 'd',
    advance: 0.88,
    counters: [{ x: 0.41, y: 0.58 }],
    strokes: [
      {
        widthScale: 0.98,
        speedFactor: 1.0,
        segments: [
          c(0.68, 0.42, 0.54, 0.24, 0.14, 0.28, 0.12, 0.58),
          c(0.12, 0.58, 0.1, 0.88, 0.5, 0.9, 0.68, 0.68),
        ],
      },
      {
        widthScale: 1.04,
        speedFactor: 1.1,
        segments: [c(0.72, 0.03, 0.7, 0.34, 0.69, 0.64, 0.76, 0.88)],
      },
    ],
  },

  e: {
    char: 'e',
    advance: 0.82,
    counters: [
      { x: 0.44, y: 0.43 },
      { x: 0.46, y: 0.72 },
    ],
    strokes: [
      {
        widthScale: 0.98,
        speedFactor: 0.96,
        segments: [
          c(0.16, 0.57, 0.38, 0.55, 0.58, 0.53, 0.72, 0.47),
          c(0.72, 0.47, 0.75, 0.25, 0.32, 0.22, 0.15, 0.46),
          c(0.15, 0.46, 0.07, 0.7, 0.28, 0.92, 0.7, 0.82),
        ],
      },
    ],
  },

  w: {
    char: 'w',
    advance: 1.06,
    counters: [
      { x: 0.31, y: 0.55 },
      { x: 0.72, y: 0.55 },
    ],
    strokes: [
      {
        widthScale: 0.98,
        speedFactor: 0.94,
        segments: [
          c(0.08, 0.32, 0.13, 0.64, 0.2, 0.88, 0.32, 0.85),
          c(0.32, 0.85, 0.42, 0.8, 0.46, 0.52, 0.52, 0.42),
          c(0.52, 0.42, 0.58, 0.64, 0.64, 0.88, 0.77, 0.85),
          c(0.77, 0.85, 0.88, 0.8, 0.93, 0.54, 0.96, 0.3),
        ],
      },
    ],
  },

  y: {
    char: 'y',
    advance: 0.86,
    counters: [{ x: 0.42, y: 0.5 }],
    strokes: [
      {
        widthScale: 0.98,
        speedFactor: 1.06,
        segments: [c(0.14, 0.32, 0.18, 0.62, 0.34, 0.84, 0.62, 0.66)],
      },
      {
        widthScale: 1.02,
        speedFactor: 1.02,
        segments: [
          c(0.74, 0.32, 0.68, 0.6, 0.54, 0.94, 0.32, 1.08),
          c(0.32, 1.08, 0.22, 1.14, 0.14, 1.12, 0.1, 1.04),
        ],
      },
    ],
  },

  u: {
    char: 'u',
    advance: 0.86,
    counters: [{ x: 0.44, y: 0.56 }],
    strokes: [
      {
        widthScale: 0.98,
        speedFactor: 1.04,
        segments: [c(0.16, 0.32, 0.14, 0.66, 0.24, 0.9, 0.5, 0.86)],
      },
      {
        widthScale: 1.02,
        speedFactor: 1.1,
        segments: [
          c(0.5, 0.86, 0.62, 0.84, 0.68, 0.64, 0.71, 0.32),
          c(0.71, 0.32, 0.7, 0.58, 0.7, 0.78, 0.78, 0.88),
        ],
      },
    ],
  },

  r: {
    char: 'r',
    advance: 0.68,
    counters: [],
    strokes: [
      {
        widthScale: 1.02,
        speedFactor: 1.15,
        segments: [c(0.2, 0.32, 0.19, 0.54, 0.18, 0.72, 0.18, 0.88)],
      },
      {
        widthScale: 0.96,
        speedFactor: 1.12,
        segments: [c(0.2, 0.52, 0.3, 0.3, 0.48, 0.26, 0.64, 0.35)],
      },
    ],
  },

  p: {
    char: 'p',
    advance: 0.88,
    counters: [{ x: 0.47, y: 0.56 }],
    strokes: [
      {
        widthScale: 1.04,
        speedFactor: 1.08,
        segments: [c(0.18, 0.3, 0.17, 0.56, 0.16, 0.82, 0.15, 1.02)],
      },
      {
        widthScale: 0.98,
        speedFactor: 0.98,
        segments: [
          c(0.2, 0.44, 0.34, 0.24, 0.76, 0.28, 0.76, 0.56),
          c(0.76, 0.56, 0.76, 0.84, 0.38, 0.88, 0.19, 0.74),
        ],
      },
    ],
  },

  l: {
    char: 'l',
    advance: 0.48,
    counters: [],
    strokes: [
      {
        widthScale: 1.03,
        speedFactor: 1.14,
        segments: [
          c(0.24, 0.04, 0.23, 0.32, 0.21, 0.62, 0.23, 0.82),
          c(0.23, 0.82, 0.25, 0.9, 0.35, 0.9, 0.42, 0.84),
        ],
      },
    ],
  },
});

export const HANDWRITTEN_MESSAGE = 'Scan this QR code to play now';

export function getGlyph(char: string): GlyphDef | undefined {
  return GLYPH_MAP[char];
}
