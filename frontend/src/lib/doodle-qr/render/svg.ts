import { ModuleFlag, type QrMatrixData } from '../core/types';

/**
 * Traces contiguous orthogonal contours of selected QR modules into a single
 * crisp SVG path string (zero hairline seams between adjacent dark squares).
 */
export function buildOrthogonalSvgPath(
  qr: QrMatrixData,
  includeModule: (flags: number) => boolean,
): string {
  const stride = qr.size;
  const dark = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= stride || y >= stride) return false;
    return includeModule(qr.modules[y * stride + x] ?? 0);
  };

  const edges = stride + 1;
  const corners = new Uint8Array(edges * edges);
  for (let y = 0; y < edges; y++) {
    for (let x = 0; x < edges; x++) {
      const tl = dark(x - 1, y - 1);
      const tr = dark(x, y - 1);
      const bl = dark(x - 1, y);
      const br = dark(x, y);
      corners[y * edges + x] =
        (br && !tr ? 1 : 0) | (bl && !br ? 2 : 0) | (tl && !bl ? 4 : 0) | (tr && !tl ? 8 : 0);
    }
  }

  const dirOffsets = [1, edges, -1, -edges] as const;
  const line = (dir: number, run: number): string =>
    `${(dir & 1) !== 0 ? 'v' : 'h'}${dir < 2 ? run : -run}`;

  let d = '';
  for (let start = 0; start < corners.length; start++) {
    if (corners[start] === 0) continue;
    const x = start % edges;
    const y = Math.floor(start / edges);
    d += `M${x} ${y}`;

    let curr = start;
    let prev = -1;
    let run = 0;
    do {
      let dir = 0;
      while ((((corners[curr] ?? 0) >> dir) & 1) === 0) dir++;
      corners[curr] = (corners[curr] ?? 0) & ~(1 << dir);
      if (dir === prev) {
        run++;
      } else {
        if (prev !== -1) d += line(prev, run);
        prev = dir;
        run = 1;
      }
      curr += dirOffsets[dir] ?? 0;
    } while (curr !== start);

    d += `${line(prev, run)}z`;
  }

  return d;
}

export function buildFinderPath(qr: QrMatrixData): string {
  return buildOrthogonalSvgPath(
    qr,
    (flags) => (flags & ModuleFlag.FINDER) !== 0 && (flags & ModuleFlag.ON) !== 0,
  );
}

export function buildAlignmentPath(qr: QrMatrixData): string {
  return buildOrthogonalSvgPath(
    qr,
    (flags) => (flags & ModuleFlag.ALIGNMENT) !== 0 && (flags & ModuleFlag.ON) !== 0,
  );
}

export function buildFullFallbackPath(qr: QrMatrixData): string {
  return buildOrthogonalSvgPath(qr, (flags) => (flags & ModuleFlag.ON) !== 0);
}
