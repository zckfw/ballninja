import { useCallback, useEffect, useRef, useState } from 'react';
import type { ParsedInvite } from '../core/protocol';
import { parseInviteUrl } from '../core/protocol';
import { GlassButton } from '../lib/liquid-glass';

interface QrCameraScannerProps {
  active: boolean;
  onStart: () => void;
  onScan: (invite: ParsedInvite) => void;
  onCancel: () => void;
}

type ScannerStatus =
  | { kind: 'idle' }
  | { kind: 'starting' }
  | { kind: 'scanning'; hint: string | null }
  | { kind: 'paused'; message: string }
  | { kind: 'denied'; message: string };

const SCAN_INTERVAL_MS = 140;
const MAX_FRAME_DIM = 480;

function stopStreamTracks(stream: MediaStream | null): void {
  if (!stream) {
    return;
  }
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignora erro ao encerrar faixa já interrompida.
    }
  }
}

// Leitor embutido no mesmo cartão persistente do celular: mantém moldura e tamanho fixos entre espera e câmera.
export function QrCameraScanner({ active, onStart, onScan, onCancel }: QrCameraScannerProps) {
  const [status, setStatus] = useState<ScannerStatus>(() =>
    active ? { kind: 'starting' } : { kind: 'idle' },
  );

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const sessionSeqRef = useRef<number>(0);
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  const stopCamera = useCallback(() => {
    sessionSeqRef.current += 1;
    if (scanTimerRef.current !== null) {
      window.clearInterval(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    const activeStream = streamRef.current;
    streamRef.current = null;
    stopStreamTracks(activeStream);
    if (videoRef.current && videoRef.current.srcObject === activeStream) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const startCamera = useCallback(async () => {
    stopCamera();
    const seq = sessionSeqRef.current;
    setStatus({ kind: 'starting' });

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      setStatus({
        kind: 'denied',
        message: "Camera unavailable here. Use your phone's Camera app.",
      });
      return;
    }

    let jsQR: typeof import('jsqr').default;
    try {
      const mod = await import('jsqr');
      jsQR = mod.default;
    } catch {
      if (sessionSeqRef.current === seq) {
        setStatus({
          kind: 'denied',
          message: "Reader failed to load. Use your phone's Camera app.",
        });
      }
      return;
    }

    if (sessionSeqRef.current !== seq) {
      return;
    }

    let localStream: MediaStream | null = null;
    const cleanupLocal = (): void => {
      stopStreamTracks(localStream);
      if (streamRef.current === localStream) {
        streamRef.current = null;
      }
      if (videoRef.current && videoRef.current.srcObject === localStream) {
        videoRef.current.srcObject = null;
      }
      localStream = null;
    };

    try {
      localStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });

      if (sessionSeqRef.current !== seq) {
        cleanupLocal();
        return;
      }

      const video = videoRef.current;
      if (!video) {
        cleanupLocal();
        return;
      }

      streamRef.current = localStream;
      video.srcObject = localStream;
      await video.play();

      if (sessionSeqRef.current !== seq) {
        cleanupLocal();
        return;
      }

      const canvas = canvasRef.current ?? document.createElement('canvas');
      canvasRef.current = canvas;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        cleanupLocal();
        setStatus({
          kind: 'denied',
          message: "Camera preview unavailable. Use your phone's Camera app.",
        });
        return;
      }

      setStatus({ kind: 'scanning', hint: null });
      const expectedOrigin = window.location.origin;
      let lastVideoTime = -1;

      scanTimerRef.current = window.setInterval(() => {
        if (
          sessionSeqRef.current !== seq ||
          video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA
        ) {
          return;
        }
        const vw = video.videoWidth;
        const vh = video.videoHeight;
        if (vw <= 0 || vh <= 0 || video.currentTime === lastVideoTime) {
          return;
        }
        lastVideoTime = video.currentTime;

        try {
          const cropSize = Math.min(vw, vh);
          const sx = Math.floor((vw - cropSize) / 2);
          const sy = Math.floor((vh - cropSize) / 2);
          const targetDim = Math.min(MAX_FRAME_DIM, cropSize);

          if (canvas.width !== targetDim || canvas.height !== targetDim) {
            canvas.width = targetDim;
            canvas.height = targetDim;
          }

          ctx.drawImage(video, sx, sy, cropSize, cropSize, 0, 0, targetDim, targetDim);
          const frame = ctx.getImageData(0, 0, targetDim, targetDim);
          const decoded = jsQR(frame.data, targetDim, targetDim, {
            inversionAttempts: 'dontInvert',
          });

          if (!decoded?.data) {
            return;
          }

          const parsed = parseInviteUrl(decoded.data, expectedOrigin);
          if (parsed) {
            stopCamera();
            onScanRef.current(parsed);
          } else {
            setStatus({ kind: 'scanning', hint: 'Use the BallNinja code on screen.' });
          }
        } catch {
          stopCamera();
          setStatus({
            kind: 'denied',
            message: "Couldn't read camera frame. Try again or use your Camera app.",
          });
        }
      }, SCAN_INTERVAL_MS);
    } catch {
      cleanupLocal();
      if (sessionSeqRef.current === seq) {
        setStatus({
          kind: 'denied',
          message: "Camera access denied. Use your phone's Camera app.",
        });
      }
    }
  }, [stopCamera]);

  useEffect(() => {
    if (!active) {
      stopCamera();
      setStatus({ kind: 'idle' });
      return undefined;
    }

    const handleVisibilityChange = (): void => {
      if (document.hidden) {
        stopCamera();
        setStatus({
          kind: 'paused',
          message: 'Camera paused.',
        });
      }
    };

    window.addEventListener('pagehide', stopCamera);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    void startCamera();

    return () => {
      window.removeEventListener('pagehide', stopCamera);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      stopCamera();
    };
  }, [active, startCamera, stopCamera]);

  const handleCancel = useCallback(() => {
    stopCamera();
    onCancel();
  }, [stopCamera, onCancel]);

  useEffect(() => {
    if (!active) {
      return undefined;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        handleCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [active, handleCancel]);

  const handleRetry = useCallback(() => {
    void startCamera();
  }, [startCamera]);

  const isLive = active && status.kind === 'scanning';
  const isStarting = active && status.kind === 'starting';
  const showFallback = active && (status.kind === 'denied' || status.kind === 'paused');
  const subtitle = isLive && status.hint ? status.hint : 'Point at your computer.';

  return (
    <div className="scanner-card-layout">
      <div className="card-header scanner-card-header">
        <h1 className="card-title">Scan QR code</h1>
        <p className="card-body">{subtitle}</p>
      </div>

      <div
        className={`scanner-aperture${active ? ' scanner-aperture-active' : ''}${
          isLive ? ' scanner-aperture-live' : ''
        }`}
      >
        <div className="scanner-viewport">
          <video
            ref={videoRef}
            className={`scanner-video${isLive ? ' scanner-video-live' : ''}`}
            playsInline
            muted
            autoPlay
            tabIndex={-1}
          />

          <button
            type="button"
            className={`scanner-idle-layer${active ? ' scanner-idle-layer-hidden' : ''}`}
            onClick={onStart}
            disabled={active}
            tabIndex={active ? -1 : 0}
            aria-label="Start camera preview"
          >
            <svg
              width="44"
              height="44"
              viewBox="0 0 44 44"
              fill="none"
              className="scanner-idle-icon"
              aria-hidden="true"
              focusable="false"
            >
              <rect
                x="7"
                y="7"
                width="11"
                height="11"
                rx="2.5"
                stroke="currentColor"
                strokeWidth="2.2"
              />
              <rect
                x="26"
                y="7"
                width="11"
                height="11"
                rx="2.5"
                stroke="currentColor"
                strokeWidth="2.2"
              />
              <rect
                x="7"
                y="26"
                width="11"
                height="11"
                rx="2.5"
                stroke="currentColor"
                strokeWidth="2.2"
              />
              <rect x="26" y="26" width="4.5" height="4.5" rx="1.2" fill="currentColor" />
              <rect x="32.5" y="26" width="4.5" height="4.5" rx="1.2" fill="currentColor" />
              <rect x="26" y="32.5" width="4.5" height="4.5" rx="1.2" fill="currentColor" />
              <rect x="32.5" y="32.5" width="4.5" height="4.5" rx="1.2" fill="currentColor" />
            </svg>
          </button>

          <div
            className={`scanner-starting-layer${isStarting ? ' scanner-starting-layer-visible' : ''}`}
            aria-hidden={!isStarting}
          >
            <span className="mobile-spinner" />
          </div>

          {showFallback ? (
            <div className="scanner-fallback" role="status">
              <p className="scanner-fallback-copy">{status.message}</p>
            </div>
          ) : null}
        </div>

        <svg
          className="scanner-brackets"
          viewBox="0 0 264 264"
          width="264"
          height="264"
          fill="none"
          shapeRendering="geometricPrecision"
          aria-hidden="true"
          focusable="false"
        >
          <path d="M1 30V18A17 17 0 0 1 18 1h12" />
          <path d="M263 30V18A17 17 0 0 0 246 1h-12" />
          <path d="M1 234v12a17 17 0 0 0 17 17h12" />
          <path d="M263 234v12a17 17 0 0 1-17 17h-12" />
        </svg>
      </div>

      {!active ? (
        <div className="card-actions card-actions-single scanner-card-actions">
          <GlassButton variant="primary" className="btn" onClick={onStart}>
            Open camera
          </GlassButton>
        </div>
      ) : showFallback ? (
        <div className="card-actions scanner-card-actions">
          <GlassButton variant="secondary" className="btn" onClick={handleCancel}>
            Cancel
          </GlassButton>
          <GlassButton variant="primary" className="btn" onClick={handleRetry}>
            {status.kind === 'paused' ? 'Resume' : 'Try again'}
          </GlassButton>
        </div>
      ) : (
        <div className="card-actions card-actions-single scanner-card-actions">
          <GlassButton variant="secondary" className="btn" onClick={handleCancel}>
            Cancel
          </GlassButton>
        </div>
      )}
    </div>
  );
}
