import { useEffect, useRef } from 'react';
import { GameAudio } from '../game/audio';
import { GameCanvasRenderer } from '../game/render2d';
import { type BottonEntity, GameSimulation, STAGE_HEIGHT, STAGE_WIDTH } from '../game/simulation';
import { demoteGlassTierToCss, detectGlassTier, prefersReducedMotion } from '../lib/liquid-glass';

const STATIC_AMBIENT_DISCS: readonly Pick<
  BottonEntity,
  'kind' | 'x' | 'y' | 'radius' | 'rotation'
>[] = [
  { kind: 'common', x: 250, y: 310, radius: 54, rotation: 0.3 },
  { kind: 'common', x: 1340, y: 280, radius: 54, rotation: -0.4 },
  { kind: 'angry', x: 1260, y: 610, radius: 46, rotation: 0.1 },
];

interface AmbientSkyCanvasProps {
  paused?: boolean;
  onFirstPaint?: () => void;
}

// Fundo vivo do jogo (céu azul desfocado e discos em câmera lenta) com adaptação automática
// para GPUs em software, hardware modesto (30 fps / estático) e pausa quando a aba fica oculta.
export function AmbientSkyCanvas({ paused = false, onFirstPaint }: AmbientSkyCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pausedRef = useRef<boolean>(paused);
  const onFirstPaintRef = useRef<(() => void) | undefined>(onFirstPaint);
  const resumeRef = useRef<(() => void) | null>(null);
  const stopRef = useRef<(() => void) | null>(null);

  onFirstPaintRef.current = onFirstPaint;

  useEffect(() => {
    pausedRef.current = paused;
    if (paused) {
      stopRef.current?.();
    } else {
      resumeRef.current?.();
    }
  }, [paused]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) {
      return;
    }

    const tier = detectGlassTier();
    const reduced = prefersReducedMotion();
    let staticMode = reduced || tier === 'css';
    const dprCap = tier === 'full' ? 1.5 : 1;
    const minFrameMs = tier === 'lite' ? 33 : 0;

    // Evita abrir um segundo AudioContext para o fundo decorativo.
    const silentAudio = new GameAudio(false);
    silentAudio.setMuted(true);
    const sim = new GameSimulation(silentAudio);
    sim.pointerVisible = false;
    sim.phase = 'playing';
    sim.bottons = [];
    const renderer = new GameCanvasRenderer();

    let spawnTimer = 0.25;
    let seed = 0;
    let didNotifyPaint = false;

    const notifyPainted = (): void => {
      if (didNotifyPaint) return;
      didNotifyPaint = true;
      canvas.classList.add('ambient-sky-canvas-ready');
      onFirstPaintRef.current?.();
    };

    const setStaticDiscs = (): void => {
      sim.bottons.length = 0;
      for (let i = 0; i < STATIC_AMBIENT_DISCS.length; i += 1) {
        const d = STATIC_AMBIENT_DISCS[i];
        if (!d) {
          continue;
        }
        sim.bottons.push({
          id: i + 1,
          kind: d.kind,
          pairId: null,
          x: d.x,
          y: d.y,
          vx: 0,
          vy: 0,
          radius: d.radius,
          rotation: d.rotation,
          angularVel: 0,
          sliced: false,
          hitstopMs: 0,
          warningAlpha: 0,
          countedDrop: false,
        });
      }
    };

    const spawnAmbientDisc = (): void => {
      const idx = seed++;
      // Mantém os arcos nas laterais para emoldurar o cartão de QR central sem competir com ele.
      const leftSide = idx % 2 === 0;
      const startX = leftSide
        ? STAGE_WIDTH * (0.12 + (idx % 3) * 0.05)
        : STAGE_WIDTH * (0.78 + (idx % 3) * 0.04);
      const vx = leftSide ? 55 + (idx % 3) * 28 : -(55 + (idx % 3) * 28);
      const isAngry = idx % 5 === 3;
      sim.bottons.push({
        id: idx + 1,
        kind: isAngry ? 'angry' : 'common',
        pairId: null,
        x: startX,
        y: STAGE_HEIGHT + 72,
        vx,
        vy: -(790 + (idx % 4) * 65),
        radius: isAngry ? 48 : 54,
        rotation: idx * 0.8,
        angularVel: (leftSide ? 1 : -1) * (0.7 + (idx % 3) * 0.25),
        sliced: false,
        hitstopMs: 0,
        warningAlpha: 0,
        countedDrop: false,
      });
    };

    let cssWidth = Math.max(1, window.innerWidth);
    let cssHeight = Math.max(1, window.innerHeight);

    const paintOnce = (nowMs: number): void => {
      renderer.render(ctx, cssWidth, cssHeight, sim, nowMs);
      notifyPainted();
    };

    const syncSize = (): void => {
      cssWidth = Math.max(1, canvas.clientWidth || window.innerWidth);
      cssHeight = Math.max(1, canvas.clientHeight || window.innerHeight);
      const dpr = Math.min(dprCap, window.devicePixelRatio || 1);
      const targetW = Math.max(1, Math.round(cssWidth * dpr));
      const targetH = Math.max(1, Math.round(cssHeight * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      paintOnce(performance.now());
    };

    if (staticMode) {
      setStaticDiscs();
    }

    syncSize();
    const ro = new ResizeObserver(syncSize);
    ro.observe(canvas);

    if (staticMode) {
      return () => {
        ro.disconnect();
        silentAudio.dispose();
      };
    }

    let rafId = 0;
    let lastMs = performance.now();
    let lastPaintMs = lastMs;
    let slowFrames = 0;

    const tick = (nowMs: number): void => {
      rafId = 0;
      if (document.hidden || staticMode || pausedRef.current) {
        return;
      }

      const rawDeltaMs = nowMs - lastMs;
      if (minFrameMs > 0 && nowMs - lastPaintMs < minFrameMs) {
        rafId = window.requestAnimationFrame(tick);
        return;
      }

      // Watchdog de FPS: se a máquina renderizar abaixo de ~20 fps por 10 quadros seguidos,
      // rebaixa suavemente para céu estático + superfície sem backdrop-filter pesado.
      if (rawDeltaMs > 50 && rawDeltaMs < 400) {
        slowFrames += 1;
        if (slowFrames >= 10) {
          staticMode = true;
          demoteGlassTierToCss();
          setStaticDiscs();
          syncSize();
          return;
        }
      } else {
        slowFrames = 0;
      }

      const dt = Math.min(0.05, Math.max(0.001, rawDeltaMs / 1000));
      lastMs = nowMs;
      lastPaintMs = nowMs;

      spawnTimer -= dt;
      if (spawnTimer <= 0 && sim.bottons.length < 5) {
        spawnAmbientDisc();
        spawnTimer = 1.35;
      }

      for (let i = sim.bottons.length - 1; i >= 0; i -= 1) {
        const d = sim.bottons[i];
        if (!d) {
          continue;
        }
        d.x += d.vx * dt;
        d.y += d.vy * dt;
        d.vy += 580 * dt;
        d.rotation += d.angularVel * dt;
        if (d.y > STAGE_HEIGHT + 130 && d.vy > 0) {
          sim.bottons.splice(i, 1);
        }
      }

      paintOnce(nowMs);
      rafId = window.requestAnimationFrame(tick);
    };

    const stopLoop = (): void => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const resumeLoop = (): void => {
      if (document.hidden || staticMode || pausedRef.current || rafId) {
        return;
      }
      lastMs = performance.now();
      lastPaintMs = lastMs;
      slowFrames = 0;
      paintOnce(lastMs);
      rafId = window.requestAnimationFrame(tick);
    };

    stopRef.current = stopLoop;
    resumeRef.current = resumeLoop;

    const handleVisibility = (): void => {
      if (document.hidden) {
        stopLoop();
      } else {
        resumeLoop();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    if (!pausedRef.current) {
      rafId = window.requestAnimationFrame(tick);
    }

    return () => {
      stopRef.current = null;
      resumeRef.current = null;
      document.removeEventListener('visibilitychange', handleVisibility);
      stopLoop();
      ro.disconnect();
      silentAudio.dispose();
    };
  }, []);

  return <canvas ref={canvasRef} className="ambient-sky-canvas" />;
}
