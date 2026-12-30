import { getAlignmentCenters } from '../qr/tables';
import type { CubicSegment, Rect, Vec2, VectorStroke, Version } from '../types';
import { catmullRomToCubics, transformCubic, transformPoint } from './bezier';
import { getGlyph } from './glyphs';

export interface PlacedGlyph {
  readonly glyphIndex: number;
  readonly char: string;
  readonly lineIndex: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rotationRad: number;
  readonly counters: readonly Vec2[];
  readonly strokeIndices: readonly number[];
}

export interface HandwritingLayout {
  readonly version: Version;
  readonly gridSize: number;
  readonly strokes: readonly VectorStroke[];
  readonly glyphs: readonly PlacedGlyph[];
  readonly protectedBoxes: readonly Rect[];
}

interface LineSpec {
  readonly text: string;
  readonly box: Rect;
  readonly weightScale: number;
  readonly tiltBias: number;
}

/** Deterministic small hash in [-1, 1] for subtle natural handwritten imperfection */
function detNoise(seed: number): number {
  const s = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return (s - Math.floor(s)) * 2 - 1;
}

function buildProtectedBoxes(version: Version, size: number): Rect[] {
  const boxes: Rect[] = [
    // Three 7x7 finder patterns + 1-module white separators
    { x: 0, y: 0, width: 8, height: 8 },
    { x: size - 8, y: 0, width: 8, height: 8 },
    { x: 0, y: size - 8, width: 8, height: 8 },
  ];

  const coords = getAlignmentCenters(version);
  const last = coords.length - 1;
  for (let i = 0; i <= last; i++) {
    for (let j = 0; j <= last; j++) {
      if ((i === 0 && (j === 0 || j === last)) || (i === last && j === 0)) continue;
      const cx = coords[i];
      const cy = coords[j];
      if (cx === undefined || cy === undefined) continue;
      boxes.push({
        x: cx - 2,
        y: cy - 2,
        width: 5,
        height: 5,
      });
    }
  }
  return boxes;
}

function computeLineSpecs(version: Version, size: number): LineSpec[] {
  if (version === 1) {
    // 21x21: No alignment pattern. Classic 3-zone handwritten composition.
    return [
      {
        text: 'Scan',
        box: { x: 8.15, y: 0.55, width: 4.7, height: 3.1 },
        weightScale: 0.84,
        tiltBias: -0.025,
      },
      {
        text: 'this',
        box: { x: 8.15, y: 4.1, width: 4.7, height: 3.1 },
        weightScale: 0.84,
        tiltBias: 0.02,
      },
      {
        text: 'QR code',
        box: { x: 0.85, y: 8.2, width: 19.3, height: 3.7 },
        weightScale: 1.05,
        tiltBias: -0.015,
      },
      {
        text: 'to play',
        box: { x: 8.3, y: 13.35, width: 12.2, height: 2.8 },
        weightScale: 0.94,
        tiltBias: 0.01,
      },
      {
        text: 'now',
        box: { x: 8.8, y: 16.85, width: 10.6, height: 3.0 },
        weightScale: 1.0,
        tiltBias: -0.02,
      },
    ];
  }

  // Version >= 2: Bottom-right alignment sits at [size - 9, size - 4) x [size - 9, size - 4).
  const topWidth = size - 16.8;
  const topX = 8.4;

  // Middle full-width band strictly above both BL finder (size - 8) and BR alignment (size - 9).
  const midTop = 8.2;
  const midBottom = size - 9.2;
  const midHeight = midBottom - midTop;

  // Clean vertical rhythm: "QR code", dedicated wavy-underline gutter, then "to play"
  const qrLineH = Math.min(midHeight * 0.45, size * 0.19);
  const gutterH = Math.max(0.85, midHeight * 0.14);
  const playLineH = Math.min(midHeight * 0.39, size * 0.16);
  const topOffset = Math.max(0.1, (midHeight - qrLineH - gutterH - playLineH) * 0.35);

  // Bottom zone sits cleanly between BL finder (x = 8) and BR alignment (x = size - 9),
  // with extra right margin so "now" never crowds the alignment pattern.
  const botX = 9.0;
  const botW = Math.max(6.4, size - 10.8 - botX);
  const botY = size - 8.1;
  const botH = Math.min(4.2, Math.max(3.4, size * 0.14));

  return [
    {
      text: 'Scan',
      box: { x: topX, y: 0.7, width: topWidth, height: 3.1 },
      weightScale: 0.98,
      tiltBias: -0.025,
    },
    {
      text: 'this',
      box: { x: topX, y: 4.15, width: topWidth, height: 3.1 },
      weightScale: 0.98,
      tiltBias: 0.02,
    },
    {
      text: 'QR code',
      box: {
        x: 0.9,
        y: midTop + topOffset,
        width: size - 1.8,
        height: qrLineH,
      },
      weightScale: 1.08,
      tiltBias: -0.012,
    },
    {
      text: 'to play',
      box: {
        x: 1.6,
        y: midTop + topOffset + qrLineH + gutterH,
        width: size - 3.2,
        height: playLineH,
      },
      weightScale: 1.0,
      tiltBias: 0.012,
    },
    {
      text: 'now',
      box: {
        x: botX,
        y: botY + (6.6 - botH) * 0.2,
        width: botW,
        height: botH,
      },
      weightScale: 1.04,
      tiltBias: -0.02,
    },
  ];
}

function measureTextAdvance(text: string, letterGap: number): number {
  let total = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (!ch) continue;
    if (ch === ' ') {
      total += 0.48;
    } else {
      const g = getGlyph(ch);
      total += (g?.advance ?? 0.7) + (i < text.length - 1 && text[i + 1] !== ' ' ? letterGap : 0);
    }
  }
  return total;
}

function buildWavyUnderline(
  id: string,
  xStart: number,
  xEnd: number,
  yCenter: number,
  amplitude: number,
  cycles: number,
  baseWidth: number,
  lineIndex: number,
  writingOrder: number,
): VectorStroke {
  const numPts = Math.max(5, Math.round(cycles * 2 + 1));
  const pts: Vec2[] = [];
  for (let i = 0; i < numPts; i++) {
    const u = i / (numPts - 1);
    const x = xStart + u * (xEnd - xStart);
    const wave = Math.sin(u * cycles * Math.PI * 2 + 0.4) * amplitude;
    const slightSlope = (u - 0.5) * 0.14;
    pts.push({ x, y: yCenter + wave + slightSlope });
  }
  const segments = catmullRomToCubics(pts, 0.55);
  return {
    id,
    category: 'underline',
    glyphIndex: -1,
    lineIndex,
    segments,
    baseWidth,
    writingOrder,
    speedFactor: 1.25,
    pauseAfterMs: 70,
  };
}

function buildCurvedArrow(
  id: string,
  start: Vec2,
  ctrl: Vec2,
  tip: Vec2,
  headSize: number,
  baseWidth: number,
  lineIndex: number,
  writingOrderBase: number,
): VectorStroke[] {
  const shaft: CubicSegment = {
    p0: start,
    p1: { x: start.x + (ctrl.x - start.x) * 0.68, y: start.y + (ctrl.y - start.y) * 0.68 },
    p2: { x: tip.x + (ctrl.x - tip.x) * 0.68, y: tip.y + (ctrl.y - tip.y) * 0.68 },
    p3: tip,
  };

  const dx = tip.x - ctrl.x;
  const dy = tip.y - ctrl.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;

  const angle = 0.58;
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);

  const leftWing: Vec2 = {
    x: tip.x - (ux * cosA - uy * sinA) * headSize,
    y: tip.y - (ux * sinA + uy * cosA) * headSize,
  };
  const rightWing: Vec2 = {
    x: tip.x - (ux * cosA + uy * sinA) * headSize,
    y: tip.y - (-ux * sinA + uy * cosA) * headSize,
  };

  const headSegs: CubicSegment[] = [
    {
      p0: leftWing,
      p1: { x: (leftWing.x + tip.x) * 0.5, y: (leftWing.y + tip.y) * 0.5 },
      p2: { x: (leftWing.x + tip.x) * 0.5, y: (leftWing.y + tip.y) * 0.5 },
      p3: tip,
    },
    {
      p0: tip,
      p1: { x: (tip.x + rightWing.x) * 0.5, y: (tip.y + rightWing.y) * 0.5 },
      p2: { x: (tip.x + rightWing.x) * 0.5, y: (tip.y + rightWing.y) * 0.5 },
      p3: rightWing,
    },
  ];

  return [
    {
      id: `${id}-shaft`,
      category: 'arrow',
      glyphIndex: -1,
      lineIndex,
      segments: [shaft],
      baseWidth,
      writingOrder: writingOrderBase,
      speedFactor: 1.2,
      pauseAfterMs: 35,
    },
    {
      id: `${id}-head`,
      category: 'arrow',
      glyphIndex: -1,
      lineIndex,
      segments: headSegs,
      baseWidth: baseWidth * 0.94,
      writingOrder: writingOrderBase + 1,
      speedFactor: 1.3,
      pauseAfterMs: 65,
    },
  ];
}

const layoutCache = new Map<Version, HandwritingLayout>();

/**
 * Builds (and caches) the base version-adapted handwritten layout for
 * "Scan this QR code to play now".
 * Precomputed once per QR version and reused across all URLs.
 */
export function getBaseHandwritingLayout(version: Version): HandwritingLayout {
  const cached = layoutCache.get(version);
  if (cached) return cached;

  const size = version * 4 + 17;
  const protectedBoxes = buildProtectedBoxes(version, size);
  const lineSpecs = computeLineSpecs(version, size);

  // Bold felt-tip stroke thickness: width ~0.50 (halfWidth=0.25) glides unbroken between
  // adjacent light centers (0.50 away -> 0.25 white core radius!) while surviving downscaling.
  const baseStrokeWidth = version === 1 ? 0.46 : version <= 3 ? 0.5 : 0.5;
  const letterGap = version === 1 ? 0.14 : 0.18;

  const strokes: VectorStroke[] = [];
  const glyphs: PlacedGlyph[] = [];
  let glyphCounter = 0;
  let writingOrder = 0;

  for (let lineIdx = 0; lineIdx < lineSpecs.length; lineIdx++) {
    const spec = lineSpecs[lineIdx];
    if (!spec) continue;
    const rawAdvance = measureTextAdvance(spec.text, letterGap);
    const maxScaleByWidth = spec.box.width / Math.max(rawAdvance, 1);
    const maxScaleByHeight = spec.box.height / 1.04;
    const scaleY = maxScaleByHeight;
    // Allow slight natural horizontal compression on tight corridors while preserving proportions
    const maxAspect = spec.text.length <= 4 ? 0.98 : 1.12;
    const scaleX = Math.min(maxScaleByWidth, scaleY * maxAspect);

    const renderedW = rawAdvance * scaleX;
    let cursorX = spec.box.x + (spec.box.width - renderedW) * 0.5;
    const baseY = spec.box.y + (spec.box.height - scaleY) * 0.5;

    for (let ci = 0; ci < spec.text.length; ci++) {
      const ch = spec.text[ci];
      if (!ch) continue;
      if (ch === ' ') {
        cursorX += 0.48 * scaleX;
        continue;
      }

      const glyph = getGlyph(ch);
      if (!glyph) continue;

      const seed = lineIdx * 31 + ci * 7 + ch.charCodeAt(0);
      // Subtle organic baseline bounce, tilt, and scale variation
      const jitterY = detNoise(seed) * Math.min(0.14, scaleY * 0.045);
      const jitterRot = spec.tiltBias + detNoise(seed + 13) * 0.055;
      const jitterScale = 1 + detNoise(seed + 29) * 0.035;

      const gx = cursorX;
      const gy = baseY + jitterY;
      const gsX = scaleX * jitterScale;
      const gsY = scaleY * jitterScale;

      const strokeIndices: number[] = [];
      for (let si = 0; si < glyph.strokes.length; si++) {
        const sDef = glyph.strokes[si];
        if (!sDef) continue;
        const transformedSegs = sDef.segments.map((seg) =>
          transformCubic(seg, gx, gy, gsX, gsY, jitterRot, glyph.advance * 0.5, 0.5),
        );

        const isLastInWord = ci === spec.text.length - 1 || spec.text[ci + 1] === ' ';
        const isLastStrokeOfGlyph = si === glyph.strokes.length - 1;
        const pauseAfterMs = !isLastStrokeOfGlyph ? 22 : isLastInWord ? 75 : 32;

        strokeIndices.push(strokes.length);
        strokes.push({
          id: `g-${glyphCounter}-${ch}-s${si}`,
          category: 'letter',
          glyphIndex: glyphCounter,
          lineIndex: lineIdx,
          segments: transformedSegs,
          baseWidth: baseStrokeWidth * spec.weightScale * sDef.widthScale,
          writingOrder: writingOrder++,
          speedFactor: sDef.speedFactor * (0.95 + (detNoise(seed + si * 5) + 1) * 0.05),
          pauseAfterMs,
        });
      }

      const counters = glyph.counters.map((pt) =>
        transformPoint(pt, gx, gy, gsX, gsY, jitterRot, glyph.advance * 0.5, 0.5),
      );

      glyphs.push({
        glyphIndex: glyphCounter,
        char: ch,
        lineIndex: lineIdx,
        x: gx,
        y: gy,
        width: glyph.advance * gsX,
        height: gsY,
        rotationRad: jitterRot,
        counters,
        strokeIndices,
      });

      glyphCounter++;
      cursorX +=
        (glyph.advance + (ci < spec.text.length - 1 && spec.text[ci + 1] !== ' ' ? letterGap : 0)) *
        scaleX;
    }

    // Add organic wavy underline beneath "QR code" (line 2), centered cleanly in the gutter
    if (lineIdx === 2) {
      const underY = spec.box.y + spec.box.height + (version === 1 ? 0.35 : 0.48);
      strokes.push(
        buildWavyUnderline(
          'underline-qr-code',
          Math.max(1.0, spec.box.x + 0.4),
          Math.min(size - 1.0, spec.box.x + spec.box.width - 0.4),
          underY,
          0.22,
          Math.max(3, Math.round(size / 6)),
          baseStrokeWidth * 0.9,
          lineIdx,
          writingOrder++,
        ),
      );
    }

    // Add organic wavy underline beneath "now" (line 4) + playful curved accent arrow
    if (lineIdx === 4) {
      const underY = Math.min(size - 1.15, spec.box.y + spec.box.height + 0.72);
      const underStart = Math.max(8.4, spec.box.x + (spec.box.width - renderedW) * 0.5 - 0.3);
      const underEnd =
        version === 1
          ? Math.min(size - 1.2, underStart + renderedW + 0.6)
          : Math.min(size - 9.5, underStart + renderedW + 0.6);

      if (underEnd - underStart > 3.2) {
        strokes.push(
          buildWavyUnderline(
            'underline-bottom',
            underStart,
            underEnd,
            underY,
            0.22,
            Math.max(2, Math.round((underEnd - underStart) / 3.4)),
            baseStrokeWidth * 0.9,
            lineIdx,
            writingOrder++,
          ),
        );
      }

      // Small curved hand-drawn arrow in bottom-right margin (V >= 2)
      if (version >= 2) {
        const arrowStrokes = buildCurvedArrow(
          'accent-arrow-bottom',
          { x: size - 8.6, y: size - 1.9 },
          { x: size - 5.8, y: size - 1.0 },
          { x: size - 2.6, y: size - 2.6 },
          0.95,
          baseStrokeWidth * 0.88,
          lineIdx,
          writingOrder,
        );
        strokes.push(...arrowStrokes);
        writingOrder += arrowStrokes.length;
      }
    }
  }

  // Small playful curved arrow in top corridor (when V >= 2 has extra width beside "this")
  if (version >= 2 && size >= 25) {
    const arrowStrokes = buildCurvedArrow(
      'accent-arrow-top',
      { x: size - 9.6, y: 4.5 },
      { x: size - 8.6, y: 6.1 },
      { x: size - 9.4, y: 7.4 },
      0.8,
      baseStrokeWidth * 0.86,
      1,
      writingOrder,
    );
    strokes.push(...arrowStrokes);
  }

  const layout: HandwritingLayout = {
    version,
    gridSize: size,
    strokes,
    glyphs,
    protectedBoxes,
  };

  layoutCache.set(version, layout);
  return layout;
}
