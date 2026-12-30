import { AnimatePresence, MotionConfig, motion, useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Quaternion } from '../core/protocol';
import { sharedGameAudio } from '../game/audio';
import { defaultCoordinator, type QrArtState } from '../lib/doodle-qr/runtime/coordinator';
import {
  acquireHostSession,
  disposeHostImmediately,
  recreateHostSession,
  releaseHostSession,
} from '../services/hostRuntime';
import type { HostTransport, HostUiState } from '../services/hostSession';
import { AmbientSkyCanvas } from './AmbientSkyCanvas';
import { dismissBootScreen, isBootScreenDismissed, updateBootCaption } from './dismissBootScreen';
import { GameStage, type GameStageHandle } from './GameStage';
import { type LobbyCardState, PairingCard } from './PairingCard';

const SESSION_END_NOTICE_MS = 800;
const SLOW_BOOT_CAPTION_MS = 2_000;
const CARD_TRANSITION_EASE = [0.22, 1, 0.36, 1] as const;

export function ComputerView() {
  const reducedMotion = useReducedMotion() ?? false;
  const [uiState, setUiState] = useState<HostUiState>({ kind: 'loading' });
  const [retryCountdown, setRetryCountdown] = useState<number>(0);
  const [qrArt, setQrArt] = useState<QrArtState | null>(null);
  const [skyPainted, setSkyPainted] = useState<boolean>(false);
  const [bootDone, setBootDone] = useState<boolean>(() => isBootScreenDismissed());
  const [gameFirstFrameReady, setGameFirstFrameReady] = useState<boolean>(false);
  const [sessionEndNoticeElapsed, setSessionEndNoticeElapsed] = useState<boolean>(false);

  // Guarda o último estado do cartão de lobby enquanto a arena está desenhando o primeiro quadro.
  const [retainedLobbyState, setRetainedLobbyState] = useState<LobbyCardState | null>(null);

  const initialPoseRef = useRef<Quaternion | null>(null);
  const latestPoseRef = useRef<Quaternion | null>(null);
  const hostRef = useRef<HostTransport | null>(null);
  const gameStageRef = useRef<GameStageHandle | null>(null);

  const trackedArtUrl =
    uiState.kind === 'awaiting_pair'
      ? uiState.inviteUrl
      : uiState.kind === 'session_ended' && uiState.renewal.kind === 'ready'
        ? uiState.renewal.inviteUrl
        : null;

  useEffect(() => {
    sharedGameAudio.attachAutoUnlock();

    const callbacks = {
      onState: (next: HostUiState) => {
        setUiState(next);
        if (next.kind === 'unavailable' && next.retryAfterSec) {
          setRetryCountdown(next.retryAfterSec);
        } else if (
          next.kind === 'session_ended' &&
          next.renewal.kind === 'unavailable' &&
          next.renewal.retryAfterSec
        ) {
          setRetryCountdown(next.renewal.retryAfterSec);
        } else {
          setRetryCountdown(0);
        }
        if (next.kind !== 'loading' && next.kind !== 'active') {
          setRetainedLobbyState(next);
        }
        if (next.kind !== 'active') {
          setGameFirstFrameReady(false);
        }
      },
      onFirstPose: (pose: Quaternion) => {
        initialPoseRef.current = pose;
        latestPoseRef.current = pose;
        gameStageRef.current?.pushPose(pose);
      },
      onPose: (pose: Quaternion) => {
        latestPoseRef.current = pose;
        gameStageRef.current?.pushPose(pose);
      },
      onTrigger: (pressed: boolean) => {
        gameStageRef.current?.pushTrigger(pressed);
      },
      onFreeze: () => {
        gameStageRef.current?.handleFreeze();
      },
    };

    const acquired = acquireHostSession(callbacks);
    hostRef.current = acquired.host;
    if (acquired.initialPose) initialPoseRef.current = acquired.initialPose;
    if (acquired.latestPose) latestPoseRef.current = acquired.latestPose;

    const handlePageHide = (): void => {
      if (hostRef.current) {
        disposeHostImmediately(hostRef.current);
      }
    };

    const handlePageShow = (event: PageTransitionEvent): void => {
      if (event.persisted) {
        initialPoseRef.current = null;
        latestPoseRef.current = null;
        hostRef.current = recreateHostSession(callbacks);
      }
    };

    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pageshow', handlePageShow);

    return () => {
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pageshow', handlePageShow);
      if (hostRef.current) {
        releaseHostSession(hostRef.current);
      }
    };
  }, []);

  // Assina o estado compartilhado da arte para o convite atual (inicial ou renovação em segundo plano).
  useEffect(() => {
    if (!trackedArtUrl) {
      setQrArt(null);
      return undefined;
    }
    const unsubscribe = defaultCoordinator.subscribe(trackedArtUrl, (next) => {
      setQrArt(next);
    });
    const current = defaultCoordinator.getState(trackedArtUrl);
    if (current.status === 'idle') {
      defaultCoordinator.prefetch(trackedArtUrl);
    }
    return unsubscribe;
  }, [trackedArtUrl]);

  // Contador de rate-limit (429).
  useEffect(() => {
    if (retryCountdown <= 0) {
      return undefined;
    }
    const timer = window.setInterval(() => {
      setRetryCountdown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [retryCountdown]);

  // Abertura única do documento: atualiza legenda real após 2 s de rede lenta e dispensa #boot-screen
  // somente quando o céu pintou e o primeiro conteúdo útil (QR pronto ou erro) já pode entrar.
  const firstQrSettled =
    uiState.kind === 'awaiting_pair' &&
    qrArt !== null &&
    qrArt.url === uiState.inviteUrl &&
    (qrArt.status === 'ready' || qrArt.status === 'error');

  const readyToRevealFirstScreen =
    skyPainted &&
    (firstQrSettled || (uiState.kind !== 'loading' && uiState.kind !== 'awaiting_pair'));

  useEffect(() => {
    if (bootDone) return undefined;
    if (readyToRevealFirstScreen) {
      dismissBootScreen();
      setBootDone(true);
      return undefined;
    }
    const slowTimer = window.setTimeout(() => {
      if (!isBootScreenDismissed()) {
        updateBootCaption(uiState.kind === 'loading' ? 'Connecting…' : 'Preparing your QR code…');
      }
    }, SLOW_BOOT_CAPTION_MS);
    return () => {
      window.clearTimeout(slowTimer);
    };
  }, [bootDone, readyToRevealFirstScreen, uiState.kind]);

  // Temporizador do aviso "Session Ended" (~800 ms em paralelo com a renovação e o QR Worker).
  const endedGen = uiState.kind === 'session_ended' ? uiState.endedSessionGen : null;
  const endedImmediate = uiState.kind === 'session_ended' ? uiState.immediate : false;

  useEffect(() => {
    if (endedGen === null) {
      setSessionEndNoticeElapsed(false);
      return undefined;
    }
    if (endedImmediate || reducedMotion) {
      setSessionEndNoticeElapsed(true);
      return undefined;
    }
    setSessionEndNoticeElapsed(false);
    const id = window.setTimeout(() => {
      setSessionEndNoticeElapsed(true);
    }, SESSION_END_NOTICE_MS);
    return () => {
      window.clearTimeout(id);
    };
  }, [endedGen, endedImmediate, reducedMotion]);

  // Quando aviso terminou + sala renovada pronta + arte validada (ou falha explícita), abre o QR novo.
  useEffect(() => {
    if (
      uiState.kind !== 'session_ended' ||
      !sessionEndNoticeElapsed ||
      uiState.renewal.kind !== 'ready'
    ) {
      return;
    }
    const renewalUrl = uiState.renewal.inviteUrl;
    const artSettled =
      qrArt !== null &&
      qrArt.url === renewalUrl &&
      (qrArt.status === 'ready' || qrArt.status === 'error');
    if (artSettled) {
      hostRef.current?.commitEndedRenewal(uiState.renewal.opGen);
    }
  }, [uiState, sessionEndNoticeElapsed, qrArt]);

  const handleSkyFirstPaint = useCallback(() => {
    setSkyPainted(true);
  }, []);

  const handleGameFirstFrame = useCallback(() => {
    setGameFirstFrameReady(true);
  }, []);

  const handleCodeComplete = useCallback((code: string) => {
    hostRef.current?.verifyPairCode(code);
  }, []);

  const handleResendCode = useCallback(() => {
    hostRef.current?.resendPairCode();
  }, []);

  const handleCancelPair = useCallback(() => {
    hostRef.current?.cancelPair();
  }, []);

  const handleRenewQr = useCallback(() => {
    void hostRef.current?.renewInvite();
  }, []);

  const handleRetryQrArt = useCallback((url: string) => {
    defaultCoordinator.retry(url);
  }, []);

  const handleRetryConnect = useCallback(() => {
    if (retryCountdown > 0) {
      return;
    }
    void hostRef.current?.start();
  }, [retryCountdown]);

  const handleLeaveQueue = useCallback(() => {
    hostRef.current?.leaveQueue();
  }, []);

  const handleRejoinQueue = useCallback(() => {
    hostRef.current?.rejoinQueue();
  }, []);

  const isGameActive = uiState.kind === 'active';
  const showLobbyOverlay = !isGameActive || !gameFirstFrameReady;
  const activeCardState: LobbyCardState | null =
    uiState.kind === 'active' ? retainedLobbyState : uiState.kind === 'loading' ? null : uiState;

  const shouldRenderCard = bootDone && activeCardState !== null && showLobbyOverlay;

  return (
    <MotionConfig reducedMotion="user">
      <main className={isGameActive ? 'viewport viewport-game' : 'viewport viewport-lobby'}>
        {/* Mesmo céu persistente sob o lobby; pausa quando a arena entra em primeiro plano. */}
        <AmbientSkyCanvas
          paused={isGameActive && gameFirstFrameReady}
          onFirstPaint={handleSkyFirstPaint}
        />

        {/* Arena montada sob o cartão ao receber a primeira orientação válida. */}
        {isGameActive ? (
          <div
            className={
              gameFirstFrameReady ? 'game-stage-layer game-stage-layer-ready' : 'game-stage-layer'
            }
          >
            <GameStage
              ref={gameStageRef}
              initialPose={initialPoseRef.current}
              latestPose={latestPoseRef.current}
              turnWarningSec={uiState.turnWarningSec}
              onFirstFrame={handleGameFirstFrame}
            />
          </div>
        ) : null}

        {/* Cartão único persistente de pareamento, espera, fila e retorno. */}
        <div
          className={
            showLobbyOverlay ? 'lobby-foreground' : 'lobby-foreground lobby-foreground-hidden'
          }
          aria-hidden={!showLobbyOverlay}
        >
          <AnimatePresence initial={false}>
            {shouldRenderCard ? (
              <motion.div
                key="persistent-lobby-card"
                className="lobby-card-shell"
                initial={reducedMotion ? { opacity: 1 } : { opacity: 0, scale: 0.96 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={
                  reducedMotion
                    ? { opacity: 0 }
                    : {
                        opacity: 0,
                        scale: 0.96,
                        transition: { duration: 0.2, ease: CARD_TRANSITION_EASE },
                      }
                }
                transition={{ duration: reducedMotion ? 0.08 : 0.24, ease: CARD_TRANSITION_EASE }}
              >
                <PairingCard
                  state={activeCardState}
                  qrArt={qrArt}
                  retryCountdown={retryCountdown}
                  sessionEndNoticeElapsed={sessionEndNoticeElapsed}
                  onReloadQr={handleRenewQr}
                  onRetryQrArt={handleRetryQrArt}
                  onVerifyCode={handleCodeComplete}
                  onResendCode={handleResendCode}
                  onCancelPair={handleCancelPair}
                  onLeaveQueue={handleLeaveQueue}
                  onRejoinQueue={handleRejoinQueue}
                  onRetryConnect={handleRetryConnect}
                />
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>
      </main>
    </MotionConfig>
  );
}
