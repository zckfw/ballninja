import { generateDoodleQrComposition } from '../core/optimizer/pipeline';
import type { QrWorkerRequest, QrWorkerResponse } from './worker-protocol';

interface WorkerScope {
  addEventListener(type: 'message', listener: (event: MessageEvent<QrWorkerRequest>) => void): void;
  postMessage(message: QrWorkerResponse): void;
}

const scope = globalThis as unknown as WorkerScope;
scope.addEventListener('message', ({ data: { requestId, url } }) => {
  try {
    const composition = generateDoodleQrComposition(url);
    scope.postMessage({ type: 'result', requestId, composition });
  } catch {
    scope.postMessage({
      type: 'failed',
      requestId,
      message: 'Unable to generate a validated QR code.',
    });
  }
});
