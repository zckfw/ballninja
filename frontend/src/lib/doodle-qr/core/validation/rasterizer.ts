import { buildSpatialStrokeIndex } from '../constraints/field';
import { pointToCapsuleSdf } from '../geometry/bezier';
import { ModuleFlag, type QrMatrixData, type VectorStroke } from '../types';

export interface RasterImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

/**
 * Deterministic sub-pixel antialiased rasterizer for artistic QR compositions.
 * Renders the exact quiet zone, crisp finder & alignment squares, and all cubic
 * Bézier strokes (with exact round caps and stroke widths) into an RGBA buffer
 * suitable for direct independent decoding by jsQR in both Web Workers and Node.
 */
export function rasterizeArtisticComposition(
  qr: QrMatrixData,
  strokes: readonly VectorStroke[],
  quietZone: number,
  pixelsPerModule = 8,
): RasterImage {
  const gridSize = qr.size;
  const totalModules = gridSize + quietZone * 2;
  const width = Math.round(totalModules * pixelsPerModule);
  const height = width;
  const data = new Uint8ClampedArray(width * height * 4);
  data.fill(255);

  const index = buildSpatialStrokeIndex(gridSize, strokes);
  const invScale = 1 / pixelsPerModule;
  const aaRadius = invScale * 0.7;

  // 1. Render crisp functional finder and alignment modules
  for (let my = 0; my < gridSize; my++) {
    for (let mx = 0; mx < gridSize; mx++) {
      const flags = qr.modules[my * gridSize + mx] ?? 0;
      const isStrictFunctional =
        (flags & (ModuleFlag.FINDER | ModuleFlag.ALIGNMENT)) !== 0 && (flags & ModuleFlag.ON) !== 0;
      if (!isStrictFunctional) continue;

      const x0 = Math.floor((mx + quietZone) * pixelsPerModule);
      const y0 = Math.floor((my + quietZone) * pixelsPerModule);
      const x1 = Math.ceil((mx + quietZone + 1) * pixelsPerModule);
      const y1 = Math.ceil((my + quietZone + 1) * pixelsPerModule);

      for (let py = y0; py < y1; py++) {
        for (let px = x0; px < x1; px++) {
          const off = (py * width + px) * 4;
          data[off] = 0;
          data[off + 1] = 0;
          data[off + 2] = 0;
        }
      }
    }
  }

  // 2. Render vector strokes with exact capsule SDF anti-aliasing
  const startPx = Math.max(0, Math.floor((quietZone - 0.5) * pixelsPerModule));
  const endPx = Math.min(width, Math.ceil((quietZone + gridSize + 0.5) * pixelsPerModule));

  for (let py = startPx; py < endPx; py++) {
    const gy = (py + 0.5) * invScale - quietZone;
    const my = Math.max(0, Math.min(gridSize - 1, Math.floor(gy)));
    const rowBucketOff = my * gridSize;

    for (let px = startPx; px < endPx; px++) {
      const gx = (px + 0.5) * invScale - quietZone;
      const mx = Math.max(0, Math.min(gridSize - 1, Math.floor(gx)));
      const bucket = index.buckets[rowBucketOff + mx];
      if (!bucket || bucket.length === 0) continue;

      let minSdf = 1e6;
      for (const capIdx of bucket) {
        const cap = index.capsules[capIdx];
        if (!cap) continue;
        const d = pointToCapsuleSdf(gx, gy, cap);
        if (d < minSdf) minSdf = d;
      }

      if (minSdf < aaRadius) {
        const alpha = Math.max(0, Math.min(1, 0.5 - minSdf / (2 * aaRadius)));
        const off = (py * width + px) * 4;
        const curr = data[off] ?? 255;
        const next = Math.round(curr * (1 - alpha));
        data[off] = next;
        data[off + 1] = next;
        data[off + 2] = next;
      }
    }
  }

  return { width, height, data };
}

/**
 * Rasterizes a conventional crisp QR code (used for fallback validation).
 */
export function rasterizeStandardQr(
  qr: QrMatrixData,
  quietZone: number,
  pixelsPerModule = 6,
): RasterImage {
  const gridSize = qr.size;
  const totalModules = gridSize + quietZone * 2;
  const width = Math.round(totalModules * pixelsPerModule);
  const data = new Uint8ClampedArray(width * width * 4).fill(255);

  for (let my = 0; my < gridSize; my++) {
    for (let mx = 0; mx < gridSize; mx++) {
      if (((qr.modules[my * gridSize + mx] ?? 0) & ModuleFlag.ON) === 0) continue;
      const x0 = Math.floor((mx + quietZone) * pixelsPerModule);
      const y0 = Math.floor((my + quietZone) * pixelsPerModule);
      const x1 = Math.ceil((mx + quietZone + 1) * pixelsPerModule);
      const y1 = Math.ceil((my + quietZone + 1) * pixelsPerModule);
      for (let py = y0; py < y1; py++) {
        for (let px = x0; px < x1; px++) {
          const off = (py * width + px) * 4;
          data[off] = 0;
          data[off + 1] = 0;
          data[off + 2] = 0;
        }
      }
    }
  }

  return { width, height: width, data };
}

/** Downscales an RGBA image via box-area averaging. */
export function downscaleRaster(src: RasterImage, targetSize: number): RasterImage {
  const dst = new Uint8ClampedArray(targetSize * targetSize * 4);
  const scaleX = src.width / targetSize;
  const scaleY = src.height / targetSize;

  for (let y = 0; y < targetSize; y++) {
    const sy0 = Math.floor(y * scaleY);
    const sy1 = Math.min(src.height, Math.max(sy0 + 1, Math.ceil((y + 1) * scaleY)));
    for (let x = 0; x < targetSize; x++) {
      const sx0 = Math.floor(x * scaleX);
      const sx1 = Math.min(src.width, Math.max(sx0 + 1, Math.ceil((x + 1) * scaleX)));
      let sum = 0;
      let count = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        const rowOff = sy * src.width;
        for (let sx = sx0; sx < sx1; sx++) {
          sum += src.data[(rowOff + sx) * 4] ?? 255;
          count++;
        }
      }
      const v = Math.round(sum / Math.max(1, count));
      const off = (y * targetSize + x) * 4;
      dst[off] = v;
      dst[off + 1] = v;
      dst[off + 2] = v;
      dst[off + 3] = 255;
    }
  }
  return { width: targetSize, height: targetSize, data: dst };
}

/** Separable 1D Gaussian blur for validating real-world camera defocus resilience. */
export function gaussianBlurRaster(src: RasterImage, sigma: number): RasterImage {
  const radius = Math.max(1, Math.ceil(sigma * 2.5));
  const kernel = new Float32Array(radius * 2 + 1);
  let kSum = 0;
  for (let i = -radius; i <= radius; i++) {
    const w = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel[i + radius] = w;
    kSum += w;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] = (kernel[i] ?? 0) / kSum;

  const { width, height } = src;
  const tmp = new Float32Array(width * height);
  const out = new Uint8ClampedArray(width * height * 4);

  // Horizontal pass (grayscale luminance)
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++) {
        const sx = Math.max(0, Math.min(width - 1, x + k));
        acc += (src.data[(row + sx) * 4] ?? 255) * (kernel[k + radius] ?? 0);
      }
      tmp[row + x] = acc;
    }
  }

  // Vertical pass
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++) {
        const sy = Math.max(0, Math.min(height - 1, y + k));
        acc += (tmp[sy * width + x] ?? 255) * (kernel[k + radius] ?? 0);
      }
      const v = Math.max(0, Math.min(255, Math.round(acc)));
      const off = (y * width + x) * 4;
      out[off] = v;
      out[off + 1] = v;
      out[off + 2] = v;
      out[off + 3] = 255;
    }
  }

  return { width, height, data: out };
}
