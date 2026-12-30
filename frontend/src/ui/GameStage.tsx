import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { Quaternion } from '../core/protocol';
import { sharedGameAudio } from '../game/audio';
import { GameInputTracker, type SensitivityPreset } from '../game/input';
import { GameCanvasRenderer } from '../game/render2d';
import { GameSimulation, getStageRect, type HudSnapshot } from '../game/simulation';
import { detectGlassTier, GlassButton, GlassCard, recommendedDprCap } from '../lib/liquid-glass';

export interface GameStageHandle {
  pushPose: (pose: Quaternion) => void;
  pushTrigger: (pressed: boolean) => void;
  handleFreeze: () => void;
}

interface GameStageProps {
  initialPose: Quaternion | null;
  latestPose?: Quaternion | null;
  turnWarningSec: number | null;
  onFirstFrame?: () => void;
}

const SENSITIVITY_OPTIONS: readonly { id: SensitivityPreset; label: string }[] = [
  { id: 'low', label: 'Low' },
  { id: 'normal', label: 'Normal' },
  { id: 'fast', label: 'Fast' },
];

export const GameStage = forwardRef<GameStageHandle, GameStageProps>(function GameStage(
  { initialPose, latestPose, turnWarningSec, onFirstFrame },
  ref,
) {
  const stageRef = useRef<HTMLElement | null>(null);
  const wakeLoopRef = useRef<(() => void) | null>(null);
  const onFirstFrameRef = useRef<(() => void) | undefined>(onFirstFrame);
  onFirstFrameRef.current = onFirstFrame;
  const firstFrameFiredRef = useRef<boolean>(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const remoteCursorRef = useRef<HTMLDivElement | null>(null);
  const hoveredButtonRef = useRef<HTMLButtonElement | null>(null);

  const trackerRef = useRef<GameInputTracker | null>(null);
  const simRef = useRef<GameSimulation | null>(null);
  const rendererRef = useRef<GameCanvasRenderer | null>(null);

  if (!trackerRef.current) {
    trackerRef.current = new GameInputTracker();
  }
  if (!simRef.current) {
    simRef.current = new GameSimulation(sharedGameAudio);
  }
  if (!rendererRef.current) {
    rendererRef.current = new GameCanvasRenderer();
  }

  const [hud, setHud] = useState<HudSnapshot>(() => {
    const sim = simRef.current;
    if (!sim) {
      throw new Error('simulation unavailable');
    }
    return sim.getHudSnapshot();
  });
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => !sharedGameAudio.isMuted());
  const [sensitivity, setSensitivity] = useState<SensitivityPreset>('normal');

  const settingsOpenRef = useRef<boolean>(false);

  useEffect(() => {
    settingsOpenRef.current = settingsOpen || hud.phase === 'paused';
    wakeLoopRef.current?.();
  }, [settingsOpen, hud.phase]);

  useEffect(() => {
    if (initialPose && trackerRef.current && simRef.current) {
      const sample = trackerRef.current.pushPose(initialPose, performance.now());
      simRef.current.applyPointerSample(sample);
      if (latestPose && latestPose !== initialPose) {
        const latestSample = trackerRef.current.pushPose(latestPose, performance.now());
        simRef.current.applyPointerSample(latestSample);
      }
      wakeLoopRef.current?.();
    }
  }, [initialPose, latestPose]);

  const clearRemoteHover = useCallback(() => {
    if (hoveredButtonRef.current) {
      hoveredButtonRef.current.classList.remove('remote-hover');
      hoveredButtonRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearRemoteHover();
    };
  }, [clearRemoteHover]);

  useImperativeHandle(
    ref,
    () => ({
      pushPose: (pose: Quaternion) => {
        const tracker = trackerRef.current;
        const sim = simRef.current;
        if (!tracker || !sim) {
          return;
        }
        const sample = tracker.pushPose(pose, performance.now());
        sim.applyPointerSample(sample);
        wakeLoopRef.current?.();
      },
      pushTrigger: (pressed: boolean) => {
        const tracker = trackerRef.current;
        const sim = simRef.current;
        if (!tracker || !sim) {
          return;
        }
        // Seleciona botões da interface ao apertar o gatilho apontando para eles.
        if (pressed) {
          const hovered = hoveredButtonRef.current;
          if (hovered && !hovered.disabled) {
            sharedGameAudio.playUiClick();
            hovered.click();
            return;
          }
        }
        const sample = tracker.setRemoteTrigger(pressed, performance.now());
        sim.applyPointerSample(sample);
        wakeLoopRef.current?.();
      },
      handleFreeze: () => {
        trackerRef.current?.breakStroke();
        const sim = simRef.current;
        if (!sim) {
          return;
        }
        sim.clearTrail();
        wakeLoopRef.current?.();
        if (sim.phase === 'playing' || sim.phase === 'countdown') {
          sim.pause();
          setSettingsOpen(true);
          setHud(sim.getHudSnapshot());
        }
      },
    }),
    [],
  );

  const handleOpenSettings = useCallback(() => {
    sharedGameAudio.unlock();
    const sim = simRef.current;
    if (!sim) {
      return;
    }
    if (sim.phase === 'playing' || sim.phase === 'countdown') {
      sim.pause();
    }
    trackerRef.current?.breakStroke();
    setSettingsOpen(true);
    wakeLoopRef.current?.();
    setHud(sim.getHudSnapshot());
  }, []);

  const handleDismissSettingsOnly = useCallback(() => {
    sharedGameAudio.unlock();
    const sim = simRef.current;
    if (sim && sim.phase === 'paused') {
      trackerRef.current?.breakStroke();
      sim.resume();
      setHud(sim.getHudSnapshot());
    }
    setSettingsOpen(false);
    wakeLoopRef.current?.();
  }, []);

  const handleResumeOrStart = useCallback(() => {
    sharedGameAudio.unlock();
    const sim = simRef.current;
    setSettingsOpen(false);
    wakeLoopRef.current?.();
    if (!sim) {
      return;
    }
    trackerRef.current?.breakStroke();
    if (sim.phase === 'paused') {
      sim.resume();
    } else if (sim.phase === 'ready' || sim.phase === 'result') {
      sim.startCountdown(false);
    }
    setHud(sim.getHudSnapshot());
  }, []);

  const handleStartCountdown = useCallback(() => {
    sharedGameAudio.unlock();
    setSettingsOpen(false);
    wakeLoopRef.current?.();
    trackerRef.current?.breakStroke();
    simRef.current?.startCountdown(false);
    if (simRef.current) {
      setHud(simRef.current.getHudSnapshot());
    }
  }, []);

  const handleSelectSensitivity = useCallback((next: SensitivityPreset) => {
    sharedGameAudio.unlock();
    setSensitivity(next);
    trackerRef.current?.setSensitivity(next);
  }, []);

  const handleSetSound = useCallback((enabled: boolean) => {
    sharedGameAudio.setMuted(!enabled);
    setSoundEnabled(enabled);
    if (enabled) {
      sharedGameAudio.playUiClick();
    }
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.repeat) {
        return;
      }
      if (event.code === 'Escape' || event.key === 'p' || event.key === 'P') {
        event.preventDefault();
        if (settingsOpenRef.current) {
          handleDismissSettingsOnly();
        } else {
          handleOpenSettings();
        }
      } else if (event.key === 'm' || event.key === 'M') {
        event.preventDefault();
        handleSetSound(sharedGameAudio.isMuted());
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [handleDismissSettingsOnly, handleOpenSettings, handleSetSound]);

  // Loop de 60/120 fps no Canvas + sincronização do cursor remoto sobre botões e menus.
  useEffect(() => {
    const stageEl = stageRef.current;
    const canvas = canvasRef.current;
    const sim = simRef.current;
    const renderer = rendererRef.current;
    if (!stageEl || !canvas || !sim || !renderer) {
      return;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return;
    }

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const dprCap = Math.min(2, recommendedDprCap(detectGlassTier()));
    let cssWidth = Math.max(1, window.innerWidth);
    let cssHeight = Math.max(1, window.innerHeight);

    let stage = getStageRect(cssWidth, cssHeight);
    let lastX = Number.NaN;
    let lastY = Number.NaN;
    let lastPhase = sim.phase;
    let lastModal = false;

    const syncCanvasSize = (): void => {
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
      stage = getStageRect(cssWidth, cssHeight);
      stageEl.style.setProperty('--stage-left', `${Math.round(stage.left)}px`);
      stageEl.style.setProperty('--stage-top', `${Math.round(stage.top)}px`);
      stageEl.style.setProperty('--stage-right', `${Math.round(stage.rightInset)}px`);
      lastX = Number.NaN;
      wakeLoopRef.current?.();
    };

    let rafId: number | null = null;
    let lastFrameMs = performance.now();
    let lastHudSyncMs = 0;

    const tick = (nowMs: number): void => {
      rafId = null;
      const dtSec = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
      lastFrameMs = nowMs;

      sim.step(dtSec, nowMs, reducedMotion);
      renderer.render(ctx, cssWidth, cssHeight, sim, nowMs);
      if (!firstFrameFiredRef.current) {
        firstFrameFiredRef.current = true;
        onFirstFrameRef.current?.();
      }

      const cursorEl = remoteCursorRef.current;
      const rect = canvas.getBoundingClientRect();
      const clientX = rect.left + stage.left + sim.visualPointerPos.x * stage.scale;
      const clientY = rect.top + stage.top + sim.visualPointerPos.y * stage.scale;
      const modal = settingsOpenRef.current;
      if (
        cursorEl &&
        (!Number.isFinite(lastX) ||
          Math.abs(clientX - lastX) > 0.5 ||
          Math.abs(clientY - lastY) > 0.5 ||
          lastModal !== modal ||
          lastPhase !== sim.phase)
      ) {
        lastX = clientX;
        lastY = clientY;
        lastModal = modal;
        lastPhase = sim.phase;
        let nextHovered: HTMLButtonElement | null = null;
        if (typeof document.elementsFromPoint === 'function') {
          const stack = document.elementsFromPoint(clientX, clientY);
          for (const el of stack) {
            const btn = el.closest('button');
            if (btn instanceof HTMLButtonElement && !btn.disabled) {
              nextHovered = btn;
              break;
            }
          }
        }

        if (hoveredButtonRef.current !== nextHovered) {
          hoveredButtonRef.current?.classList.remove('remote-hover');
          nextHovered?.classList.add('remote-hover');
          hoveredButtonRef.current = nextHovered;
        }

        const showDomCursor =
          settingsOpenRef.current ||
          sim.phase === 'paused' ||
          sim.phase === 'result' ||
          nextHovered !== null;
        cursorEl.style.opacity = showDomCursor ? '1' : '0';
        cursorEl.style.transform = `translate3d(${clientX.toFixed(1)}px, ${clientY.toFixed(1)}px, 0)`;
        cursorEl.dataset.hover = nextHovered ? 'true' : 'false';
      }

      const settled = sim.isPausedVisualsSettled();
      if (settled || document.hidden || nowMs - lastHudSyncMs >= 70) {
        lastHudSyncMs = nowMs;
        setHud(sim.getHudSnapshot());
      }

      if (!settled) wakeLoop();
    };

    function wakeLoop(): void {
      if (rafId === null && !document.hidden) {
        rafId = window.requestAnimationFrame(tick);
      }
    }

    const handleVisibility = () => {
      if (document.hidden) {
        if (rafId !== null) window.cancelAnimationFrame(rafId);
        rafId = null;
      } else {
        lastFrameMs = performance.now();
        wakeLoop();
      }
    };

    wakeLoopRef.current = wakeLoop;
    syncCanvasSize();
    const ro = new ResizeObserver(syncCanvasSize);
    ro.observe(canvas);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      wakeLoopRef.current = null;
      document.removeEventListener('visibilitychange', handleVisibility);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      ro.disconnect();
      clearRemoteHover();
    };
  }, [clearRemoteHover]);

  const isInRound = hud.phase === 'playing' || hud.phase === 'paused' || hud.phase === 'result';
  const showModalSettings = settingsOpen || hud.phase === 'paused';

  return (
    <section ref={stageRef} className="game-stage" aria-label="BallNinja motion stage">
      <canvas ref={canvasRef} className="game-canvas" />

      <header className="game-hud">
        <div className="game-hud-left">
          {isInRound ? (
            <div className="game-score-group">
              <span className="game-score-value">{hud.score}</span>
              {hud.combo >= 2 ? <span className="game-combo-badge">{hud.combo}x</span> : null}
            </div>
          ) : null}
        </div>

        <div className="game-hud-center">
          {hud.phase === 'playing' || hud.phase === 'paused' ? (
            <span className="game-clock">{Math.ceil(hud.timeRemainingSec)}</span>
          ) : null}
        </div>

        <div className="game-hud-right">
          {hud.phase === 'playing' || hud.phase === 'paused' ? (
            <div className="game-lives" role="img" aria-label={`${hud.lives} lives remaining`}>
              {[0, 1, 2].map((idx) => (
                <span
                  key={idx}
                  className={`life-diamond${idx < hud.lives ? ' life-diamond-full' : ''}`}
                />
              ))}
            </div>
          ) : null}

          <div className="game-toolbar">
            <GlassButton
              variant="secondary"
              radius={999}
              className="game-icon-btn"
              onClick={showModalSettings ? handleDismissSettingsOnly : handleOpenSettings}
              aria-label={hud.phase === 'playing' ? 'Pause and settings' : 'Settings'}
            >
              {hud.phase === 'playing' ? (
                <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
                  <rect x="4" y="3" width="3.5" height="12" rx="1.2" fill="currentColor" />
                  <rect x="10.5" y="3" width="3.5" height="12" rx="1.2" fill="currentColor" />
                </svg>
              ) : (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path
                    d="M4 7h16M4 12h16M4 17h16"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
              )}
            </GlassButton>
          </div>
        </div>
      </header>

      {hud.phase === 'ready' && !showModalSettings ? (
        <div className="game-tutorial-banner" aria-live="polite">
          <GlassCard variant="hybrid" radius={22} interactive={false} className="game-banner-card">
            <h1 className="game-banner-title">Ready to slice</h1>
            <p className="game-banner-body">Hold on your phone and swipe through the target.</p>
          </GlassCard>
        </div>
      ) : null}

      {hud.phase === 'countdown' && !showModalSettings ? (
        <div className="game-countdown-overlay" aria-live="assertive">
          <div className="game-countdown-ring">
            <svg
              width="128"
              height="128"
              viewBox="0 0 128 128"
              className="countdown-svg"
              aria-hidden="true"
            >
              <circle cx="64" cy="64" r="56" className="game-countdown-track" />
              <circle
                cx="64"
                cy="64"
                r="56"
                className="game-countdown-arc"
                strokeDasharray={2 * Math.PI * 56}
                strokeDashoffset={2 * Math.PI * 56 * (1 - hud.countdownProgress)}
              />
            </svg>
            <span className="game-countdown-digit">{Math.max(1, hud.countdownDigit)}</span>
          </div>
        </div>
      ) : null}

      {showModalSettings ? (
        <div className="game-modal-backdrop">
          <GlassCard className="apple-card apple-card-desktop settings-card" aria-live="polite">
            <div className="card-header">
              <h1 className="card-title">{hud.phase === 'paused' ? 'Paused' : 'Settings'}</h1>
            </div>

            <div className="settings-list">
              <div className="settings-row">
                <span className="settings-label">Sensitivity</span>
                <fieldset className="segment-group" aria-label="Pointer sensitivity">
                  {SENSITIVITY_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`segment-btn${sensitivity === opt.id ? ' segment-btn-active' : ''}`}
                      aria-pressed={sensitivity === opt.id}
                      onClick={() => handleSelectSensitivity(opt.id)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </fieldset>
              </div>

              <div className="settings-row">
                <span className="settings-label">Sound</span>
                <fieldset className="segment-group" aria-label="Sound effects">
                  <button
                    type="button"
                    className={`segment-btn${soundEnabled ? ' segment-btn-active' : ''}`}
                    aria-pressed={soundEnabled}
                    onClick={() => handleSetSound(true)}
                  >
                    On
                  </button>
                  <button
                    type="button"
                    className={`segment-btn${!soundEnabled ? ' segment-btn-active' : ''}`}
                    aria-pressed={!soundEnabled}
                    onClick={() => handleSetSound(false)}
                  >
                    Off
                  </button>
                </fieldset>
              </div>
            </div>

            <div className={`card-actions${hud.phase === 'paused' ? '' : ' card-actions-single'}`}>
              {hud.phase === 'paused' ? (
                <>
                  <GlassButton variant="secondary" className="btn" onClick={handleStartCountdown}>
                    Restart
                  </GlassButton>
                  <GlassButton variant="primary" className="btn" onClick={handleResumeOrStart}>
                    Resume
                  </GlassButton>
                </>
              ) : (
                <GlassButton variant="primary" className="btn" onClick={handleDismissSettingsOnly}>
                  Done
                </GlassButton>
              )}
            </div>
          </GlassCard>
        </div>
      ) : null}

      {hud.phase === 'result' && !showModalSettings ? (
        <div className="game-modal-backdrop">
          <GlassCard className="apple-card apple-card-desktop" aria-live="polite">
            <div className="card-header">
              <h1 className="card-title">Round Complete</h1>
              <p className="card-body">
                {hud.lives > 0 ? '60 seconds cleared.' : 'Three danger hits ended the round.'}
              </p>
            </div>

            <dl className="game-stats">
              <div className="game-stat-row">
                <dt>Score</dt>
                <dd>{hud.score}</dd>
              </div>
              <div className="game-stat-row">
                <dt>Best Combo</dt>
                <dd>{hud.bestCombo}x</dd>
              </div>
              <div className="game-stat-row">
                <dt>Sliced</dt>
                <dd>{hud.slicedCount}</dd>
              </div>
              <div className="game-stat-row">
                <dt>Avoided</dt>
                <dd>{hud.dangersAvoided}</dd>
              </div>
            </dl>

            <div className="card-actions">
              <GlassButton variant="secondary" className="btn" onClick={handleOpenSettings}>
                Settings
              </GlassButton>
              <GlassButton variant="primary" className="btn" onClick={handleStartCountdown}>
                Play Again
              </GlassButton>
            </div>
          </GlassCard>
        </div>
      ) : null}

      {turnWarningSec !== null ? (
        <GlassCard
          as="output"
          variant="frosted"
          radius={999}
          interactive={false}
          className="ephemeral-notice"
          aria-live="polite"
        >
          Relay turn ends in {turnWarningSec}s
        </GlassCard>
      ) : null}

      <div ref={remoteCursorRef} className="remote-cursor" aria-hidden="true" />
    </section>
  );
});
