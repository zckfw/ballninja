import { useCallback, useEffect, useRef, useState } from 'react';
import motionEmblem from '../assets/motion-emblem.png';
import type { ParsedInvite } from '../core/protocol';
import { parseInviteFragment } from '../core/protocol';
import { GlassButton, GlassCard } from '../lib/liquid-glass';
import type { ControllerUiState } from '../services/controllerSession';
import { ControllerTransport } from '../services/controllerSession';
import { dismissBootScreen } from './dismissBootScreen';
import { QrCameraScanner } from './QrCameraScanner';

let sharedController: ControllerTransport | null = null;
let sharedCtrlDisposeTimer: number | null = null;

// Evita duplicar sessão ou listeners quando o React StrictMode remonta sincronamente.
function acquireController(onState: (state: ControllerUiState) => void): {
  controller: ControllerTransport;
  isNew: boolean;
} {
  if (sharedCtrlDisposeTimer !== null) {
    window.clearTimeout(sharedCtrlDisposeTimer);
    sharedCtrlDisposeTimer = null;
  }
  if (sharedController) {
    sharedController.setOnState(onState);
    return { controller: sharedController, isNew: false };
  }
  const created = new ControllerTransport(onState);
  sharedController = created;
  return { controller: created, isNew: true };
}

function releaseController(instance: ControllerTransport): void {
  if (sharedController !== instance) {
    return;
  }
  if (sharedCtrlDisposeTimer !== null) {
    window.clearTimeout(sharedCtrlDisposeTimer);
  }
  sharedCtrlDisposeTimer = window.setTimeout(() => {
    sharedCtrlDisposeTimer = null;
    if (sharedController === instance) {
      sharedController = null;
      instance.dispose();
    }
  }, 50);
}

function recreateController(onState: (state: ControllerUiState) => void): ControllerTransport {
  if (sharedCtrlDisposeTimer !== null) {
    window.clearTimeout(sharedCtrlDisposeTimer);
    sharedCtrlDisposeTimer = null;
  }
  if (sharedController) {
    sharedController.dispose();
    sharedController = null;
  }
  const created = new ControllerTransport(onState);
  sharedController = created;
  return created;
}

const FIRST_CODE_SLOTS = [0, 1, 2] as const;
const SECOND_CODE_SLOTS = [3, 4, 5] as const;

// Extrai os 6 dígitos preservando zeros à esquerda.
function extractPairingDigits(code: string): string {
  return code.replace(/\D/g, '').slice(0, 6);
}

function triggerHapticTap(): void {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(10);
    } catch {
      // Ignora em navegadores sem suporte à API de vibração.
    }
  }
}

export function ControllerView() {
  // Sem convite no hash, abre diretamente em "Scan QR code" sem passar por "Connecting".
  const [uiState, setUiState] = useState<ControllerUiState>(() =>
    parseInviteFragment(window.location.hash) ? { kind: 'connecting' } : { kind: 'missing_invite' },
  );
  const [scannerOpen, setScannerOpen] = useState<boolean>(false);
  const [cameraActive, setCameraActive] = useState<boolean>(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState<boolean>(false);
  const [triggerHeld, setTriggerHeld] = useState<boolean>(false);
  const ctrlRef = useRef<ControllerTransport | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const disconnectConfirmTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const { controller, isNew } = acquireController(setUiState);
    ctrlRef.current = controller;

    const handlePageHide = (): void => {
      if (sharedCtrlDisposeTimer !== null) {
        window.clearTimeout(sharedCtrlDisposeTimer);
        sharedCtrlDisposeTimer = null;
      }
      const current = ctrlRef.current;
      if (current) {
        if (sharedController === current) {
          sharedController = null;
        }
        current.dispose();
      }
    };

    const handleHashChange = (): void => {
      if (!window.location.hash) {
        return;
      }
      const parsed = parseInviteFragment(window.location.hash);
      window.history.replaceState(null, '', '/c');
      if (parsed) {
        setScannerOpen(false);
        setCameraActive(false);
        ctrlRef.current?.startWithInvite(parsed);
      }
    };

    const handlePageShow = (event: PageTransitionEvent): void => {
      if (event.persisted) {
        setScannerOpen(false);
        setCameraActive(false);
        const fresh = recreateController(setUiState);
        ctrlRef.current = fresh;
        fresh.returnToStart();
      }
    };

    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pageshow', handlePageShow);
    window.addEventListener('hashchange', handleHashChange);
    if (isNew) {
      controller.start();
    }

    return () => {
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('hashchange', handleHashChange);
      if (ctrlRef.current) {
        releaseController(ctrlRef.current);
      }
    };
  }, []);

  // No convite via QR, mantém a silhueta escura até o estado real montar (ou libera após 180 ms).
  useEffect(() => {
    if (uiState.kind !== 'connecting') {
      dismissBootScreen();
      return undefined;
    }
    const timer = window.setTimeout(() => {
      dismissBootScreen();
    }, 180);
    return () => {
      window.clearTimeout(timer);
    };
  }, [uiState.kind]);

  const handleOpenScanner = useCallback(() => {
    setScannerOpen(true);
    setCameraActive(true);
  }, []);

  const handleStartCamera = useCallback(() => {
    setCameraActive(true);
  }, []);

  const handleCloseScanner = useCallback(() => {
    setCameraActive(false);
    setScannerOpen(false);
  }, []);

  const handleQrScanned = useCallback((invite: ParsedInvite) => {
    setCameraActive(false);
    setScannerOpen(false);
    ctrlRef.current?.startWithInvite(invite);
  }, []);

  const handleDeclinePairing = useCallback(() => {
    ctrlRef.current?.declinePairing();
  }, []);

  const handleDismissCode = useCallback(() => {
    ctrlRef.current?.dismissCodeCard();
  }, []);

  const handleShowCode = useCallback(() => {
    ctrlRef.current?.showCodeCard();
  }, []);

  const handleActivateMotion = useCallback(() => {
    void ctrlRef.current?.activateMotionFromGesture();
  }, []);

  const releaseTriggerSafely = useCallback(() => {
    activePointerIdRef.current = null;
    setTriggerHeld(false);
    ctrlRef.current?.setTrigger(false);
  }, []);

  const handleTriggerDown = useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    if (!event.isPrimary || activePointerIdRef.current !== null) {
      return;
    }
    activePointerIdRef.current = event.pointerId;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Ignora em navegadores sem captura para este pointerId.
    }
    triggerHapticTap();
    setTriggerHeld(true);
    ctrlRef.current?.setTrigger(true);
  }, []);

  const handleTriggerUp = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>) => {
      if (activePointerIdRef.current !== null && event.pointerId !== activePointerIdRef.current) {
        return;
      }
      releaseTriggerSafely();
    },
    [releaseTriggerSafely],
  );

  const handleTriggerKeyDown = useCallback((event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.repeat) {
      return;
    }
    if (event.code === 'Space' || event.key === 'Enter') {
      event.preventDefault();
      setTriggerHeld(true);
      ctrlRef.current?.setTrigger(true);
    }
  }, []);

  const handleTriggerKeyUp = useCallback((event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.code === 'Space' || event.key === 'Enter') {
      event.preventDefault();
      setTriggerHeld(false);
      ctrlRef.current?.setTrigger(false);
    }
  }, []);

  const handleDisconnect = useCallback(() => {
    ctrlRef.current?.disconnect();
  }, []);

  const cancelDisconnectConfirm = useCallback(() => {
    if (disconnectConfirmTimerRef.current !== null) {
      window.clearTimeout(disconnectConfirmTimerRef.current);
      disconnectConfirmTimerRef.current = null;
    }
    setConfirmDisconnect(false);
  }, []);

  // Confirmação em dois passos no canto superior (longe do polegar) com retorno automático em 3,5 s.
  const handleAskDisconnect = useCallback(() => {
    if (disconnectConfirmTimerRef.current !== null) {
      window.clearTimeout(disconnectConfirmTimerRef.current);
    }
    setConfirmDisconnect(true);
    disconnectConfirmTimerRef.current = window.setTimeout(() => {
      disconnectConfirmTimerRef.current = null;
      setConfirmDisconnect(false);
    }, 3500);
  }, []);

  const handleConfirmDisconnect = useCallback(() => {
    cancelDisconnectConfirm();
    ctrlRef.current?.disconnect();
  }, [cancelDisconnectConfirm]);

  useEffect(() => {
    if (uiState.kind !== 'active') {
      cancelDisconnectConfirm();
      releaseTriggerSafely();
    }
  }, [uiState.kind, cancelDisconnectConfirm, releaseTriggerSafely]);

  useEffect(() => {
    const handleVisibility = () => {
      if (document.hidden) releaseTriggerSafely();
    };
    window.addEventListener('blur', releaseTriggerSafely);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('blur', releaseTriggerSafely);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [releaseTriggerSafely]);

  useEffect(() => {
    if (uiState.kind !== 'ended') {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      ctrlRef.current?.returnToStart();
    }, 1_100);
    return () => {
      window.clearTimeout(timer);
    };
  }, [uiState.kind]);

  useEffect(() => {
    return () => {
      if (disconnectConfirmTimerRef.current !== null) {
        window.clearTimeout(disconnectConfirmTimerRef.current);
      }
    };
  }, []);

  const handleLeaveQueue = useCallback(() => {
    ctrlRef.current?.leaveQueue();
  }, []);

  const handleRejoinQueue = useCallback(() => {
    ctrlRef.current?.rejoinQueue();
  }, []);

  const handleReturnToStart = useCallback(() => {
    setCameraActive(false);
    setScannerOpen(false);
    ctrlRef.current?.returnToStart();
  }, []);

  const isScannerMode = uiState.kind === 'missing_invite' || scannerOpen;
  const isCardFlow = uiState.kind !== 'active';
  const cardViewKey = isScannerMode
    ? 'scanner'
    : uiState.kind === 'verification_code'
      ? uiState.dismissed
        ? 'code-hidden'
        : 'code-visible'
      : uiState.kind;

  return (
    <main
      className={`viewport viewport-mobile${uiState.kind === 'active' ? ' viewport-remote' : ''}`}
    >
      {/* Cartão escuro persistente para leitor QR, pareamento, permissão, fila e retorno. */}
      {isCardFlow ? (
        <GlassCard
          className={`apple-card apple-card-mobile mobile-pairing-card${
            isScannerMode ? ' mobile-pairing-card-scanner' : ''
          }`}
          aria-live="polite"
        >
          <div key={cardViewKey} className="mobile-card-stage">
            {isScannerMode ? (
              <QrCameraScanner
                active={cameraActive}
                onStart={handleStartCamera}
                onScan={handleQrScanned}
                onCancel={handleCloseScanner}
              />
            ) : null}

            {!isScannerMode && uiState.kind === 'connecting' ? (
              <div className="mobile-loading-state">
                <span className="mobile-spinner" aria-hidden="true" />
                <h1 className="mobile-loading-label">Connecting</h1>
              </div>
            ) : null}

            {!isScannerMode && uiState.kind === 'verification_code' && !uiState.dismissed ? (
              <>
                <div className="card-header">
                  <h1 className="card-title">Pair your phone</h1>
                  <p className="card-body">Enter this on your computer.</p>
                </div>

                {(() => {
                  const cleanDigits = extractPairingDigits(uiState.code);
                  return (
                    <output
                      className="mobile-code-tray"
                      aria-label={`Pairing code ${cleanDigits.split('').join(' ')}`}
                    >
                      <span className="mobile-code-group" aria-hidden="true">
                        {FIRST_CODE_SLOTS.map((slot) => (
                          <span key={slot} className="mobile-code-digit">
                            {cleanDigits[slot] ?? ''}
                          </span>
                        ))}
                      </span>
                      <span className="mobile-code-group" aria-hidden="true">
                        {SECOND_CODE_SLOTS.map((slot) => (
                          <span key={slot} className="mobile-code-digit">
                            {cleanDigits[slot] ?? ''}
                          </span>
                        ))}
                      </span>
                    </output>
                  );
                })()}

                <div className="card-actions card-actions-single">
                  <GlassButton variant="secondary" className="btn" onClick={handleDismissCode}>
                    Hide code
                  </GlassButton>
                </div>
              </>
            ) : null}

            {!isScannerMode && uiState.kind === 'verification_code' && uiState.dismissed ? (
              <>
                <div className="card-header">
                  <h1 className="card-title">Waiting for computer</h1>
                  <p className="card-body">Finish pairing on screen.</p>
                </div>

                <div className="card-actions">
                  <GlassButton variant="secondary" className="btn" onClick={handleDeclinePairing}>
                    Cancel
                  </GlassButton>
                  <GlassButton variant="primary" className="btn" onClick={handleShowCode}>
                    Show code
                  </GlassButton>
                </div>
              </>
            ) : null}

            {!isScannerMode && uiState.kind === 'needs_motion' ? (
              <>
                <div className="card-header">
                  <h1 className="card-title">Enable motion</h1>
                  <p className="card-body">Tilt your phone to aim.</p>
                </div>

                <div className="emblem-frame">
                  <img
                    src={motionEmblem}
                    alt=""
                    width="132"
                    height="132"
                    className="emblem-img"
                    decoding="async"
                  />
                </div>

                {uiState.notice ? (
                  <output className="card-feedback card-feedback-error">{uiState.notice}</output>
                ) : null}

                <div className="card-actions">
                  <GlassButton variant="secondary" className="btn" onClick={handleDisconnect}>
                    Cancel
                  </GlassButton>
                  <GlassButton variant="primary" className="btn" onClick={handleActivateMotion}>
                    Allow
                  </GlassButton>
                </div>
              </>
            ) : null}

            {!isScannerMode && uiState.kind === 'linking' ? (
              <>
                <div className="mobile-loading-state">
                  <span className="mobile-spinner" aria-hidden="true" />
                  <div className="card-header">
                    <h1 className="card-title">Connecting</h1>
                    <p className="card-body">Linking with your computer…</p>
                  </div>
                </div>

                <div className="card-actions card-actions-single">
                  <GlassButton variant="secondary" className="btn" onClick={handleDisconnect}>
                    Cancel
                  </GlassButton>
                </div>
              </>
            ) : null}

            {!isScannerMode && uiState.kind === 'queued' ? (
              <>
                <div className="mobile-queue-badge" aria-hidden="true">
                  {uiState.position}
                </div>
                <div className="card-header">
                  <h1 className="card-title">In queue</h1>
                  <p className="card-body">Waiting for an open slot.</p>
                </div>

                <div className="card-actions card-actions-single">
                  <GlassButton variant="secondary" className="btn" onClick={handleLeaveQueue}>
                    Leave
                  </GlassButton>
                </div>
              </>
            ) : null}

            {!isScannerMode && uiState.kind === 'relay_full' ? (
              <>
                <div className="card-header">
                  <h1 className="card-title">Relay full</h1>
                  <p className="card-body">All active slots are in use.</p>
                </div>

                <div className="card-actions">
                  <GlassButton variant="secondary" className="btn" onClick={handleDisconnect}>
                    Disconnect
                  </GlassButton>
                  <GlassButton variant="primary" className="btn" onClick={handleRejoinQueue}>
                    Try again
                  </GlassButton>
                </div>
              </>
            ) : null}

            {!isScannerMode && uiState.kind === 'turn_ended' ? (
              <>
                <div className="card-header">
                  <h1 className="card-title">Turn ended</h1>
                  <p className="card-body">
                    {uiState.reason === 'session_limit'
                      ? 'Time limit reached.'
                      : 'Another player is up next.'}
                  </p>
                </div>

                <div className="card-actions">
                  <GlassButton variant="secondary" className="btn" onClick={handleDisconnect}>
                    Disconnect
                  </GlassButton>
                  <GlassButton variant="primary" className="btn" onClick={handleRejoinQueue}>
                    Rejoin queue
                  </GlassButton>
                </div>
              </>
            ) : null}

            {!isScannerMode && uiState.kind === 'invite_expired' ? (
              <>
                <div className="card-header">
                  <h1 className="card-title">Code expired</h1>
                  <p className="card-body">Refresh on your computer.</p>
                </div>

                <div className="card-actions card-actions-single">
                  <GlassButton variant="primary" className="btn" onClick={handleOpenScanner}>
                    Open camera
                  </GlassButton>
                </div>
              </>
            ) : null}

            {!isScannerMode && uiState.kind === 'ended' ? (
              <>
                <div className="card-header">
                  <h1 className="card-title">{uiState.title}</h1>
                  <p className="card-body">Returning shortly…</p>
                </div>

                <div className="card-actions card-actions-single">
                  <GlassButton variant="secondary" className="btn" onClick={handleReturnToStart}>
                    Back
                  </GlassButton>
                </div>
              </>
            ) : null}

            {!isScannerMode && uiState.kind === 'unavailable' ? (
              <>
                <div className="card-header">
                  <h1 className="card-title">Couldn't connect</h1>
                  <p className="card-body">Check your network and try again.</p>
                </div>

                <div className="card-actions card-actions-single">
                  <GlassButton variant="primary" className="btn" onClick={handleOpenScanner}>
                    Open camera
                  </GlassButton>
                </div>
              </>
            ) : null}
          </div>
        </GlassCard>
      ) : null}

      {uiState.kind === 'active' ? (
        <section className="remote-shell" aria-live="polite">
          {/* Barra superior distante do polegar: confirmação em dois toques com alvo confortável. */}
          <header className="remote-topbar">
            <span className={`remote-status${confirmDisconnect ? ' remote-status-prompt' : ''}`}>
              {!confirmDisconnect && uiState.turnWarningSec === null ? (
                <span className="remote-live-dot" aria-hidden="true" />
              ) : null}
              {confirmDisconnect
                ? 'Disconnect?'
                : uiState.turnWarningSec !== null
                  ? `Turn ends in ${uiState.turnWarningSec}s`
                  : 'Connected'}
            </span>

            {confirmDisconnect ? (
              <div className="remote-confirm-group">
                <GlassButton
                  variant="secondary"
                  radius={999}
                  className="remote-top-btn"
                  onClick={cancelDisconnectConfirm}
                >
                  No
                </GlassButton>
                <GlassButton
                  variant="secondary"
                  radius={999}
                  className="remote-top-btn remote-top-btn-danger"
                  onClick={handleConfirmDisconnect}
                >
                  Yes
                </GlassButton>
              </div>
            ) : (
              <GlassButton
                variant="secondary"
                radius={999}
                className="remote-top-btn"
                onClick={handleAskDisconnect}
              >
                Disconnect
              </GlassButton>
            )}
          </header>

          {uiState.notice ? <output className="card-feedback">{uiState.notice}</output> : null}

          {/* Área principal dedicada ao polegar (sem olhar para a tela, sem botões extras). */}
          <GlassButton
            variant={triggerHeld ? 'primary' : 'secondary'}
            radius={28}
            className={`trigger-pad-full${triggerHeld ? ' trigger-pad-active' : ''}`}
            aria-pressed={triggerHeld}
            onPointerDown={handleTriggerDown}
            onPointerUp={handleTriggerUp}
            onPointerCancel={handleTriggerUp}
            onLostPointerCapture={handleTriggerUp}
            onKeyDown={handleTriggerKeyDown}
            onKeyUp={handleTriggerKeyUp}
          >
            <svg width="36" height="36" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M12 3L19 12L12 21L5 12L12 3Z"
                stroke="currentColor"
                strokeWidth="1.9"
                fill={triggerHeld ? 'currentColor' : 'none'}
              />
            </svg>
            <span className="trigger-pad-title">{triggerHeld ? 'Slicing' : 'Hold to slice'}</span>
            <span className="trigger-pad-hint">
              {triggerHeld ? 'Release to stop' : 'Tap to select menus'}
            </span>
          </GlassButton>
        </section>
      ) : null}
    </main>
  );
}
