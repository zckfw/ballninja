import type { CompositionResult } from '../core/types';
import { BoundedLruCache } from './cache';
import type { QrWorkerRequest, QrWorkerResponse } from './worker-protocol';

const WORKER_TIMEOUT_MS = 12_000;

export type QrArtState =
  | { readonly status: 'idle'; readonly url: string }
  | { readonly status: 'pending'; readonly url: string }
  | { readonly status: 'ready'; readonly url: string; readonly composition: CompositionResult }
  | { readonly status: 'error'; readonly url: string; readonly message: string };

type QrArtListener = (state: QrArtState) => void;

async function runGenerationOnce(
  request: QrWorkerRequest,
  signal?: AbortSignal,
  warmedWorker?: Worker | null,
): Promise<CompositionResult | null> {
  if (typeof Worker === 'undefined') {
    const { generateDoodleQrComposition } = await import('../core/optimizer/pipeline');
    return signal?.aborted ? null : generateDoodleQrComposition(request.url);
  }

  // Each invitation owns its worker so aborting a search cannot cancel another caller.
  const worker =
    warmedWorker ?? new Worker(new URL('./qr.worker.ts', import.meta.url), { type: 'module' });
  let abort: (() => void) | undefined;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;

  try {
    return await new Promise<CompositionResult | null>((resolve, reject) => {
      abort = () => resolve(null);
      signal?.addEventListener('abort', abort, { once: true });
      timeoutId = setTimeout(() => reject(new Error('QR worker timed out.')), WORKER_TIMEOUT_MS);
      worker.onmessage = ({ data }: MessageEvent<QrWorkerResponse>) => {
        if (data.requestId !== request.requestId) return;
        if (data.type === 'result') resolve(data.composition);
        else reject(new Error(data.message));
      };
      worker.onerror = worker.onmessageerror = () => reject(new Error('QR worker failed.'));
      worker.postMessage(request);
    });
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
    if (abort) signal?.removeEventListener('abort', abort);
    worker.terminate();
  }
}

async function runGeneration(
  request: QrWorkerRequest,
  signal?: AbortSignal,
  warmedWorker?: Worker | null,
): Promise<CompositionResult | null> {
  try {
    return await runGenerationOnce(request, signal, warmedWorker);
  } catch (firstError) {
    if (signal?.aborted || typeof Worker === 'undefined') {
      throw firstError;
    }
    // Recover once from a transient Worker startup or warmed-worker failure.
    return runGenerationOnce(request, signal, null);
  }
}

export class CompositionCoordinator {
  private readonly cache: BoundedLruCache<string, CompositionResult>;
  private readonly pending = new Map<
    string,
    { promise: Promise<CompositionResult | null>; controller: AbortController }
  >();
  private readonly failed = new Map<string, string>();
  private readonly listeners = new Map<string, Set<QrArtListener>>();
  private warmedWorker: Worker | null = null;
  private warmAttempted = false;
  private requestId = 0;

  constructor(cacheCapacity = 4) {
    this.cache = new BoundedLruCache(cacheCapacity);
  }

  getCached(url: string): CompositionResult | undefined {
    return this.cache.get(url);
  }

  getState(url: string): QrArtState {
    const cached = this.cache.get(url);
    if (cached) return { status: 'ready', url, composition: cached };
    if (this.pending.has(url)) return { status: 'pending', url };
    const failedMessage = this.failed.get(url);
    if (failedMessage !== undefined) return { status: 'error', url, message: failedMessage };
    return { status: 'idle', url };
  }

  subscribe(url: string, listener: QrArtListener): () => void {
    let set = this.listeners.get(url);
    if (!set) {
      set = new Set();
      this.listeners.set(url, set);
    }
    set.add(listener);
    listener(this.getState(url));
    return () => {
      const current = this.listeners.get(url);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) this.listeners.delete(url);
    };
  }

  private notify(url: string): void {
    const set = this.listeners.get(url);
    if (!set || set.size === 0) return;
    const snapshot = this.getState(url);
    for (const listener of [...set]) {
      listener(snapshot);
    }
  }

  clearCache(): void {
    this.cache.clear();
    this.failed.clear();
  }

  evict(url: string): void {
    this.pending.get(url)?.controller.abort();
    this.pending.delete(url);
    this.cache.delete(url);
    this.failed.delete(url);
    this.notify(url);
  }

  warm(): void {
    if (this.warmAttempted || this.warmedWorker || typeof Worker === 'undefined') return;
    this.warmAttempted = true;
    try {
      const worker = new Worker(new URL('./qr.worker.ts', import.meta.url), {
        type: 'module',
      });
      worker.onerror = () => {
        if (this.warmedWorker === worker) {
          this.warmedWorker = null;
          this.warmAttempted = false;
        }
        worker.terminate();
      };
      this.warmedWorker = worker;
    } catch {
      this.warmedWorker = null;
      this.warmAttempted = false;
    }
  }

  prefetch(url: string): void {
    if (!url || this.cache.get(url) || this.pending.has(url)) return;
    void this.generate(url).catch(() => {
      // Failure state is published to subscribers so UI renders explicit recovery.
    });
  }

  retry(url: string): void {
    if (!url) return;
    this.failed.delete(url);
    this.cache.delete(url);
    this.pending.get(url)?.controller.abort();
    this.pending.delete(url);
    this.prefetch(url);
  }

  cancel(url: string): void {
    const entry = this.pending.get(url);
    if (!entry) return;
    entry.controller.abort();
    this.pending.delete(url);
    this.notify(url);
  }

  async generate(url: string, signal?: AbortSignal): Promise<CompositionResult | null> {
    if (signal?.aborted) return null;
    const cached = this.cache.get(url);
    if (cached) return cached;

    let entry = this.pending.get(url);
    if (!entry) {
      this.failed.delete(url);
      const controller = new AbortController();
      const promise = (async () => {
        // Let a same-turn cancellation skip worker creation in StrictMode.
        await Promise.resolve();
        if (controller.signal.aborted) return null;
        const worker = this.warmedWorker;
        this.warmedWorker = null;
        this.warmAttempted = false;
        const result = await runGeneration(
          { type: 'generate', requestId: ++this.requestId, url },
          controller.signal,
          worker,
        );
        if (controller.signal.aborted || !result) return null;
        if (result.url !== url || !result.metrics.validation.passed) {
          throw new Error('Unable to generate a validated QR code.');
        }
        this.cache.set(url, result);
        return result;
      })();

      entry = { promise, controller };
      this.pending.set(url, entry);
      this.notify(url);

      const activeEntry = entry;
      void promise.then(
        () => {
          if (this.pending.get(url) === activeEntry) {
            this.pending.delete(url);
            this.notify(url);
          }
        },
        (error: unknown) => {
          if (this.pending.get(url) === activeEntry) {
            this.pending.delete(url);
            const message =
              error instanceof Error ? error.message : 'Unable to generate a validated QR code.';
            this.failed.set(url, message);
            this.notify(url);
          }
        },
      );
    }

    if (!signal) return entry.promise;
    return new Promise<CompositionResult | null>((resolve, reject) => {
      const abort = () => resolve(null);
      signal.addEventListener('abort', abort, { once: true });
      void entry.promise.then(
        (result) => {
          signal.removeEventListener('abort', abort);
          resolve(result);
        },
        (error) => {
          signal.removeEventListener('abort', abort);
          reject(error);
        },
      );
    });
  }
}

export const defaultCoordinator = new CompositionCoordinator();
