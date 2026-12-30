import jsQR from 'jsqr';
import type { QrMatrixData, ValidationCheckResult, ValidationReport, VectorStroke } from '../types';
import {
  downscaleRaster,
  gaussianBlurRaster,
  type RasterImage,
  rasterizeArtisticComposition,
  rasterizeStandardQr,
} from './rasterizer';

function decodeWithJsQr(img: RasterImage): string | null {
  const result = jsQR(img.data, img.width, img.height, {
    inversionAttempts: 'dontInvert',
  });
  return result ? result.data : null;
}

/**
 * Validates the rasterized artistic QR composition using the independent jsQR decoder
 * across nominal resolution, downscaled resolution, and mild Gaussian blur.
 * Every check must decode to the exact unmodified URL string.
 */
export function validateArtisticComposition(
  qr: QrMatrixData,
  strokes: readonly VectorStroke[],
  quietZone: number,
  expectedUrl: string,
): ValidationReport {
  const checks: ValidationCheckResult[] = [];

  // 1. Nominal high-resolution raster (8 px/module)
  const nominal = rasterizeArtisticComposition(qr, strokes, quietZone, 8);

  // Fail fast on the strictest/cheapest small-capture checks before expensive full-res blur.
  // Every approved composition still passes all 5 identical checks.
  const displayed = downscaleRaster(nominal, 264);
  const capture = downscaleRaster(displayed, 180);
  const captured = decodeWithJsQr(gaussianBlurRaster(capture, 0.8));
  checks.push({
    condition: 'capture-180px',
    passed: captured === expectedUrl,
    decoded: captured,
  });
  if (captured !== expectedUrl) {
    return { passed: false, checks };
  }

  const small = downscaleRaster(nominal, 180);
  const smallDecoded = decodeWithJsQr(small);
  checks.push({
    condition: 'downscaled-180px',
    passed: smallDecoded === expectedUrl,
    decoded: smallDecoded,
  });
  if (smallDecoded !== expectedUrl) {
    return { passed: false, checks };
  }

  const nominalDecoded = decodeWithJsQr(nominal);
  checks.push({
    condition: 'nominal-8px',
    passed: nominalDecoded === expectedUrl,
    decoded: nominalDecoded,
  });
  if (nominalDecoded !== expectedUrl) {
    return { passed: false, checks };
  }

  // Compact / fractional downscaled raster (~5.2 px/module)
  const compactSize = Math.max(150, Math.round((qr.size + quietZone * 2) * 5.2));
  const downscaled = downscaleRaster(nominal, compactSize);
  const downDecoded = decodeWithJsQr(downscaled);
  checks.push({
    condition: 'downscaled-5.2px',
    passed: downDecoded === expectedUrl,
    decoded: downDecoded,
  });
  if (downDecoded !== expectedUrl) {
    return { passed: false, checks };
  }

  // Mild Gaussian blur (sigma = 1.15 px at 8 px/module ~= 0.144 modules)
  const blurred = gaussianBlurRaster(nominal, 1.15);
  const blurDecoded = decodeWithJsQr(blurred);
  checks.push({
    condition: 'gaussian-blur',
    passed: blurDecoded === expectedUrl,
    decoded: blurDecoded,
  });

  const passed = checks.every((c) => c.passed);
  return { passed, checks };
}

export function validateFallbackQr(
  qr: QrMatrixData,
  quietZone: number,
  expectedUrl: string,
): ValidationReport {
  const raster = rasterizeStandardQr(qr, quietZone, 6);
  const decoded = decodeWithJsQr(raster);
  const small = decodeWithJsQr(downscaleRaster(raster, 180));
  const checks = [
    { condition: 'fallback-nominal', passed: decoded === expectedUrl, decoded },
    { condition: 'downscaled-180px', passed: small === expectedUrl, decoded: small },
  ];
  return { passed: checks.every((check) => check.passed), checks };
}
