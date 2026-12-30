import type { CompositionResult } from '../core/types';

export interface QrWorkerRequest {
  readonly type: 'generate';
  readonly requestId: number;
  readonly url: string;
}

export type QrWorkerResponse =
  | { readonly type: 'result'; readonly requestId: number; readonly composition: CompositionResult }
  | { readonly type: 'failed'; readonly requestId: number; readonly message: string };
