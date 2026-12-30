import type { ReactNode } from 'react';

export type Version = number; // 1..40 inclusive
export type Ecl = 0 | 1 | 2 | 3; // 0 = L, 1 = M, 2 = Q, 3 = H
export type Mask = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

export const ModuleFlag = {
  ON: 1 << 0,
  DATA: 1 << 1,
  FINDER: 1 << 2,
  ALIGNMENT: 1 << 3,
  TIMING: 1 << 4,
  FORMAT: 1 << 5,
  VERSION: 1 << 6,
  MODIFIER: 1 << 7,
  SEPARATOR: 1 << 8,
} as const;

export interface QrDetails {
  readonly version: Version;
  readonly ecl: Ecl;
  readonly mask: Mask;
}

export interface RsBlockInfo {
  readonly blockIndex: number;
  readonly dataBytes: number;
  readonly contentBytes: number;
  readonly paddingBytes: number;
  readonly ecBytes: number;
  readonly maxCorrectableErrors: number;
}

export interface QrMatrixData {
  readonly version: Version;
  readonly ecl: Ecl;
  readonly mask: Mask;
  readonly size: number;
  readonly modules: Uint16Array;
  /** Interleaved codeword index (0..totalCodewords-1) or -1 if functional module */
  readonly codewordOfModule: Int16Array;
  /** RS block index (0..blocks-1) or -1 if functional module */
  readonly blockOfModule: Int8Array;
  /** Byte offset within its RS block (0..dataBytes+ecBytes-1) or -1 */
  readonly blockSymbolOfModule: Int16Array;
  /** Bit position within its byte (7=MSB..0=LSB) or -1 */
  readonly bitInByteOfModule: Int8Array;
  /** 1 if module belongs to a free padding byte after terminator */
  readonly isPaddingModule: Uint8Array;
  /** 1 if module belongs to an error-correction codeword */
  readonly isEcModule: Uint8Array;
  readonly blocks: readonly RsBlockInfo[];
  readonly totalCodewords: number;
}

export interface Vec2 {
  readonly x: number;
  readonly y: number;
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface CubicSegment {
  readonly p0: Vec2;
  readonly p1: Vec2;
  readonly p2: Vec2;
  readonly p3: Vec2;
}

export type StrokeCategory = 'letter' | 'underline' | 'arrow' | 'doodle' | 'accent';

export interface VectorStroke {
  readonly id: string;
  readonly category: StrokeCategory;
  readonly glyphIndex: number;
  readonly lineIndex: number;
  readonly segments: readonly CubicSegment[];
  readonly baseWidth: number;
  readonly segmentWidths?: readonly number[];
  readonly writingOrder: number;
  readonly speedFactor: number;
  readonly pauseAfterMs: number;
}

export const ConstraintClass = {
  PROTECTED_FINDER: 0,
  PROTECTED_SEPARATOR: 1,
  PROTECTED_ALIGNMENT: 2,
  PROTECTED_TIMING: 3,
  PROTECTED_FORMAT: 4,
  PROTECTED_VERSION: 5,
  DATA_CONTENT: 6,
  DATA_PADDING: 7,
  DATA_EC: 8,
} as const;

export type ConstraintClassValue = (typeof ConstraintClass)[keyof typeof ConstraintClass];

export interface BlockErrorStats {
  readonly blockIndex: number;
  readonly hardErrorCodewords: number;
  readonly riskyCodewords: number;
  readonly expectedErrorCodewords: number;
  readonly maxCorrectableErrors: number;
  readonly reservedMargin: number;
  readonly withinBudget: boolean;
}

export interface ErrorBudgetReport {
  readonly blocks: readonly BlockErrorStats[];
  readonly totalHardErrorCodewords: number;
  readonly totalHardErrorModules: number;
  readonly protectedMismatchCount: number;
  readonly worstBlockRatio: number;
  readonly withinBudget: boolean;
}

export interface EnergyBreakdown {
  readonly qrMismatch: number;
  readonly visualDistortion: number;
  readonly curvaturePenalty: number;
  readonly legibilityPenalty: number;
  readonly decodingRisk: number;
  readonly total: number;
}

export interface ValidationCheckResult {
  readonly condition: string;
  readonly passed: boolean;
  readonly decoded: string | null;
}

export interface ValidationReport {
  readonly passed: boolean;
  readonly checks: readonly ValidationCheckResult[];
}

export interface AnimatedStrokeRender {
  readonly id: string;
  readonly category: StrokeCategory;
  readonly d: string;
  readonly strokeWidth: number;
  readonly pathLength: number;
  readonly delayMs: number;
  readonly durationMs: number;
}

export interface CompositionMetrics {
  readonly energy: EnergyBreakdown;
  readonly errorBudget: ErrorBudgetReport;
  readonly validation: ValidationReport;
  readonly darkModulesTotal: number;
  readonly darkModulesCovered: number;
  readonly lightModulesTotal: number;
  readonly lightModulesClean: number;
  readonly qartSolvedBits: number;
}

export interface CompositionResult {
  readonly url: string;
  readonly version: Version;
  readonly ecl: Ecl;
  readonly mask: Mask;
  readonly gridSize: number;
  readonly quietZone: number;
  readonly mode: 'artistic' | 'fallback';
  readonly refinementLevel: number;
  readonly finderPathD: string;
  readonly alignmentPathD: string;
  readonly strokes: readonly AnimatedStrokeRender[];
  readonly totalAnimationMs: number;
  readonly fallbackPathD: string | null;
  readonly metrics: CompositionMetrics;
}

export interface DoodleQRProps {
  fallback?: ReactNode;
  url: string;
  composition?: CompositionResult | null;
  size?: number;
  animated?: boolean;
  pace?: 'initial' | 'renewal';
  freezeOnCancel?: boolean;
  className?: string;
  startDelayMs?: number;
}
