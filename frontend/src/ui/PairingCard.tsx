import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CompositionResult } from '../lib/doodle-qr/core/types';
import { DoodleQR } from '../lib/doodle-qr/DoodleQR';
import type { QrArtState } from '../lib/doodle-qr/runtime/coordinator';
import { detectGlassTier, GlassButton, GlassCard } from '../lib/liquid-glass';
import type { HostUiState } from '../services/hostSession';
import { CodeInput6, type CodeInput6Handle, type SlotRect } from './CodeInput6';

export type LobbyCardState = Exclude<HostUiState, { kind: 'loading' } | { kind: 'active' }>;

interface PairingCardProps {
  state: LobbyCardState;
  qrArt: QrArtState | null;
  retryCountdown: number;
  sessionEndNoticeElapsed: boolean;
  onReloadQr: () => void;
  onRetryQrArt: (url: string) => void;
  onVerifyCode: (code: string) => void;
  onResendCode: () => void;
  onCancelPair: () => void;
  onLeaveQueue: () => void;
  onRejoinQueue: () => void;
  onRetryConnect: () => void;
}

type QrMorphPhase = 'idle' | 'shimmer' | 'shrinking' | 'gone';

type CodePhase =
  | 'typing'
  | 'verifying'
  | 'error_shake'
  | 'error_filled'
  | 'error_resetting'
  | 'success_closing'
  | 'success_filled';

type PairedVisualPhase = 'none' | 'closing' | 'paired' | 'waiting_motion';

const QR_STAGE_SIZE = 276;
const EMBLEM_SIZE = 64;
const RETICLE_PAD = 3;
const MIN_VERIFY_BEAT_MS = 180;
const ERROR_FILL_HOLD_MS = 980;
const PAIRED_HOLD_BEFORE_MOTION_MS = 600;
const PROLONGED_MOTION_WAIT_MS = 3_500;

const CARD_SPRING = { type: 'spring', stiffness: 380, damping: 32, mass: 1 } as const;
const SLOT_HOP_SPRING = { type: 'spring', stiffness: 550, damping: 36, mass: 0.8 } as const;
const EXPAND_SPRING = { type: 'spring', stiffness: 440, damping: 34, mass: 0.9 } as const;
const TEXT_EASE = [0.22, 1, 0.36, 1] as const;
const FLOOD_EASE = [0.4, 0, 0.2, 1] as const;

const EMPTY_DIGITS: string[] = ['', '', '', '', '', ''];

function formatTimer(remainingMs: number): string {
  const totalSec = Math.max(0, Math.ceil(remainingMs / 1_000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatErrorPillLabel(remainingAttempts: number | null, fallbackError: string): string {
  if (remainingAttempts !== null) {
    return remainingAttempts === 1
      ? 'Incorrect · 1 try left'
      : `Incorrect · ${remainingAttempts} left`;
  }
  return fallbackError.length <= 28 ? fallbackError : 'Connection error';
}

function buildDefaultSlots(stageWidth: number): SlotRect[] {
  const compact = stageWidth < 322;
  const tileW = compact ? 40 : 46;
  const tileH = compact ? 48 : 54;
  const gap = compact ? 6 : 8;
  const totalW = tileW * 6 + gap * 5;
  const startX = Math.max(RETICLE_PAD, (stageWidth - totalW) * 0.5);
  const slots: SlotRect[] = [];
  for (let i = 0; i < 6; i += 1) {
    slots.push({
      x: startX + i * (tileW + gap),
      y: RETICLE_PAD,
      width: tileW,
      height: tileH,
    });
  }
  return slots;
}

// Cartão persistente único do lobby: conduz abertura -> QR manuscrito -> 6 dígitos ->
// Paired -> Waiting for Movement -> Session Ended -> novo QR mantendo eixo e moldura contínuos.
export function PairingCard({
  state,
  qrArt,
  retryCountdown,
  sessionEndNoticeElapsed,
  onReloadQr,
  onRetryQrArt,
  onVerifyCode,
  onResendCode,
  onCancelPair,
  onLeaveQueue,
  onRejoinQueue,
  onRetryConnect,
}: PairingCardProps) {
  const reducedMotion = useReducedMotion() ?? false;
  const glassTier = useMemo(() => detectGlassTier(), []);
  const lightweightMotion = reducedMotion || glassTier === 'css';

  const isQrMode = state.kind === 'awaiting_pair' || state.kind === 'invite_expired';
  const isExpired = state.kind === 'invite_expired';
  const isExpiredRenewing = state.kind === 'invite_expired' && state.renewing;
  const isConfirming = state.kind === 'confirming_pair';
  const isPairedWaiting = state.kind === 'paired_waiting_pose';
  const isSessionEnded = state.kind === 'session_ended';
  const isCompactEmblemState =
    isSessionEnded ||
    state.kind === 'queued' ||
    state.kind === 'relay_full' ||
    state.kind === 'turn_ended' ||
    state.kind === 'unavailable';

  const stageRef = useRef<HTMLDivElement | null>(null);
  const barFillRef = useRef<HTMLDivElement | null>(null);
  const codeInputRef = useRef<CodeInput6Handle | null>(null);

  const [stageWidth, setStageWidth] = useState<number>(336);
  const [measuredSlots, setMeasuredSlots] = useState<SlotRect[] | null>(null);
  const [timerLabel, setTimerLabel] = useState<string>(() =>
    state.kind === 'awaiting_pair' ? formatTimer(state.inviteExpiresAtMs - Date.now()) : '00:00',
  );

  // Mantém a última URL e composição válidas durante shimmer/encolhimento para evitar piscadas.
  const [shownQrUrl, setShownQrUrl] = useState<string | null>(() =>
    state.kind === 'awaiting_pair' ? state.inviteUrl : null,
  );
  const [shownQrIsRenewal, setShownQrIsRenewal] = useState<boolean>(() =>
    state.kind === 'awaiting_pair' ? state.isRenewal : false,
  );
  const [shownComposition, setShownComposition] = useState<CompositionResult | null>(() =>
    state.kind === 'awaiting_pair' && qrArt?.status === 'ready' && qrArt.url === state.inviteUrl
      ? qrArt.composition
      : null,
  );

  useEffect(() => {
    if (state.kind === 'awaiting_pair') {
      setShownQrUrl(state.inviteUrl);
      setShownQrIsRenewal(state.isRenewal);
      if (qrArt?.status === 'ready' && qrArt.url === state.inviteUrl) {
        setShownComposition(qrArt.composition);
      }
    }
  }, [state, qrArt]);

  const prevKindRef = useRef<LobbyCardState['kind']>(state.kind);
  const [qrPhase, setQrPhase] = useState<QrMorphPhase>(() => (isQrMode ? 'idle' : 'gone'));
  const [staggerReveal, setStaggerReveal] = useState<boolean>(false);

  const [digits, setDigits] = useState<string[]>(() => [...EMPTY_DIGITS]);
  const [activeSlot, setActiveSlot] = useState<number>(0);
  const [codePhase, setCodePhase] = useState<CodePhase>('typing');
  const [pairedVisualPhase, setPairedVisualPhase] = useState<PairedVisualPhase>(() =>
    state.kind === 'paired_waiting_pose'
      ? state.justConfirmed && !reducedMotion
        ? 'closing'
        : 'waiting_motion'
      : 'none',
  );
  const [prolongedMotionWait, setProlongedMotionWait] = useState<boolean>(false);

  const [errorPillLabel, setErrorPillLabel] = useState<string>('');
  const [errorLabelVisible, setErrorLabelVisible] = useState<boolean>(false);
  const [successLabelVisible, setSuccessLabelVisible] = useState<boolean>(false);
  const [focusRequestSeq, setFocusRequestSeq] = useState<number>(0);

  const verifyStartMsRef = useRef<number>(0);
  const currentResetSeq = state.kind === 'confirming_pair' ? state.resetSeq : 0;
  const latestResetSeqRef = useRef<number>(currentResetSeq);
  latestResetSeqRef.current = currentResetSeq;
  const prevResetSeqRef = useRef<number>(currentResetSeq);
  const timersRef = useRef<number[]>([]);

  const clearTimers = useCallback(() => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current = [];
  }, []);

  const schedule = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timersRef.current = timersRef.current.filter((t) => t !== id);
      fn();
    }, ms);
    timersRef.current.push(id);
  }, []);

  useEffect(() => {
    return () => {
      clearTimers();
    };
  }, [clearTimers]);

  // Mede a largura útil do palco interno para manter o retículo exato em qualquer viewport.
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) {
      return undefined;
    }
    const syncWidth = (): void => {
      const nextW = stage.clientWidth;
      if (nextW > 0) {
        setStageWidth(nextW);
      }
    };
    syncWidth();
    const ro = new ResizeObserver(syncWidth);
    ro.observe(stage);
    return () => {
      ro.disconnect();
    };
  }, []);

  // Cronômetro da validade do QR via WAAPI linear + timeout na virada de segundo (0 RAF).
  useEffect(() => {
    if (state.kind !== 'awaiting_pair') {
      if (state.kind === 'invite_expired') {
        setTimerLabel('00:00');
        if (barFillRef.current) {
          barFillRef.current.style.transform = 'scaleX(0)';
        }
      }
      return undefined;
    }

    const safeDuration = Math.max(1_000, state.inviteDurationMs);
    const bar = barFillRef.current;
    let timerId: number | undefined;
    let animation: Animation | undefined;

    const stop = () => {
      window.clearTimeout(timerId);
      animation?.cancel();
      animation = undefined;
    };

    const tick = () => {
      const remaining = Math.max(0, state.inviteExpiresAtMs - Date.now());
      setTimerLabel(formatTimer(remaining));
      if (bar && !animation) {
        const ratio = Math.min(1, remaining / safeDuration);
        if (!lightweightMotion && typeof bar.animate === 'function' && remaining > 0) {
          animation = bar.animate([{ transform: `scaleX(${ratio})` }, { transform: 'scaleX(0)' }], {
            duration: remaining,
            easing: 'linear',
            fill: 'forwards',
          });
        } else {
          bar.style.transform = `scaleX(${ratio})`;
        }
      }
      if (remaining > 0) {
        timerId = window.setTimeout(tick, remaining % 1000 || 1000);
      }
    };

    const handleVisibility = () => {
      stop();
      if (!document.hidden) tick();
    };

    document.addEventListener('visibilitychange', handleVisibility);
    handleVisibility();
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      stop();
    };
  }, [state, lightweightMotion]);

  // Coreografia central entre estados do lobby (QR <-> Código -> Paired -> Waiting -> Ended).
  useEffect(() => {
    const prevKind = prevKindRef.current;
    prevKindRef.current = state.kind;

    if (state.kind === 'awaiting_pair' || state.kind === 'invite_expired') {
      clearTimers();
      setQrPhase('idle');
      setStaggerReveal(false);
      setDigits([...EMPTY_DIGITS]);
      setActiveSlot(0);
      setCodePhase('typing');
      setPairedVisualPhase('none');
      setProlongedMotionWait(false);
      setErrorPillLabel('');
      setErrorLabelVisible(false);
      setSuccessLabelVisible(false);
      prevResetSeqRef.current = 0;
      return;
    }

    if (state.kind === 'confirming_pair') {
      if (prevKind === 'confirming_pair') {
        return;
      }
      const cameFromQr = prevKind === 'awaiting_pair' || prevKind === 'invite_expired';
      clearTimers();
      setDigits([...EMPTY_DIGITS]);
      setActiveSlot(0);
      setCodePhase('typing');
      setPairedVisualPhase('none');
      setProlongedMotionWait(false);
      setErrorPillLabel('');
      setErrorLabelVisible(false);
      setSuccessLabelVisible(false);
      prevResetSeqRef.current = latestResetSeqRef.current;

      if (cameFromQr && !reducedMotion && shownQrUrl) {
        setQrPhase('shimmer');
        setStaggerReveal(false);
        schedule(() => {
          setQrPhase('shrinking');
          setStaggerReveal(true);
        }, 135);
        schedule(() => {
          setQrPhase('gone');
          setFocusRequestSeq((s) => s + 1);
        }, 430);
      } else {
        setQrPhase('gone');
        setStaggerReveal(false);
        setFocusRequestSeq((s) => s + 1);
      }
      return;
    }

    if (state.kind === 'paired_waiting_pose') {
      if (prevKind === 'paired_waiting_pose') {
        return;
      }
      clearTimers();
      setQrPhase('gone');
      setStaggerReveal(false);
      setErrorLabelVisible(false);
      setProlongedMotionWait(false);

      if (state.justConfirmed) {
        const elapsed = performance.now() - verifyStartMsRef.current;
        const beatWait = reducedMotion ? 0 : Math.max(0, MIN_VERIFY_BEAT_MS - elapsed);

        if (reducedMotion) {
          setPairedVisualPhase('paired');
          setSuccessLabelVisible(true);
          schedule(() => {
            setSuccessLabelVisible(false);
            setPairedVisualPhase('waiting_motion');
          }, 550);
          schedule(() => {
            setProlongedMotionWait(true);
          }, 550 + PROLONGED_MOTION_WAIT_MS);
          return;
        }

        // 0-180ms: fecha na cápsula verde; 180-600ms: check + "Paired"; 600-900ms: contrai em círculo de movimento.
        setPairedVisualPhase('closing');
        setSuccessLabelVisible(false);
        schedule(() => {
          setPairedVisualPhase('paired');
          schedule(() => {
            setSuccessLabelVisible(true);
          }, 160);
          schedule(() => {
            setSuccessLabelVisible(false);
            setPairedVisualPhase('waiting_motion');
          }, PAIRED_HOLD_BEFORE_MOTION_MS);
          schedule(() => {
            setProlongedMotionWait(true);
          }, PAIRED_HOLD_BEFORE_MOTION_MS + PROLONGED_MOTION_WAIT_MS);
        }, beatWait);
      } else {
        setSuccessLabelVisible(false);
        setPairedVisualPhase('waiting_motion');
        schedule(() => {
          setProlongedMotionWait(true);
        }, PROLONGED_MOTION_WAIT_MS);
      }
      return;
    }

    // Demais estados compactos (session_ended, queued, relay_full, turn_ended, unavailable).
    clearTimers();
    setQrPhase('gone');
    setStaggerReveal(false);
    setCodePhase('typing');
    setPairedVisualPhase('none');
    setProlongedMotionWait(false);
    setErrorLabelVisible(false);
    setSuccessLabelVisible(false);
  }, [state.kind, state, clearTimers, schedule, reducedMotion, shownQrUrl]);

  // Reage a erro / reenvio durante confirming_pair (preservando a pílula vermelha e refocus automático).
  useEffect(() => {
    if (state.kind !== 'confirming_pair') {
      return;
    }

    if (state.resetSeq !== prevResetSeqRef.current) {
      prevResetSeqRef.current = state.resetSeq;
      clearTimers();

      if (state.error !== null) {
        const pillText = formatErrorPillLabel(state.remainingAttempts, state.error);
        const elapsed = performance.now() - verifyStartMsRef.current;
        const waitMs = reducedMotion ? 0 : Math.max(0, MIN_VERIFY_BEAT_MS - elapsed);

        schedule(() => {
          setErrorPillLabel(pillText);
          setErrorLabelVisible(false);

          if (reducedMotion) {
            setCodePhase('error_filled');
            setErrorLabelVisible(true);
            schedule(() => {
              setDigits([...EMPTY_DIGITS]);
              setActiveSlot(0);
              setErrorLabelVisible(false);
              setCodePhase('typing');
              setFocusRequestSeq((s) => s + 1);
            }, 1_100);
            return;
          }

          setCodePhase('error_shake');

          schedule(() => {
            setCodePhase('error_filled');
          }, 185);

          schedule(() => {
            setErrorLabelVisible(true);
          }, 355);

          schedule(() => {
            setErrorLabelVisible(false);
            setDigits([...EMPTY_DIGITS]);
            setActiveSlot(0);
            setCodePhase('error_resetting');
          }, 355 + ERROR_FILL_HOLD_MS);

          schedule(
            () => {
              setCodePhase('typing');
              setFocusRequestSeq((s) => s + 1);
            },
            355 + ERROR_FILL_HOLD_MS + 200,
          );
        }, waitMs);
      } else {
        setDigits([...EMPTY_DIGITS]);
        setActiveSlot(0);
        setErrorLabelVisible(false);
        setCodePhase('typing');
        setFocusRequestSeq((s) => s + 1);
      }
    }
  }, [state, clearTimers, schedule, reducedMotion]);

  const inputLocked =
    state.kind !== 'confirming_pair' ||
    state.submitting ||
    state.verified ||
    codePhase !== 'typing';

  // Garante foco real no Slot 0 somente APÓS o React remover `disabled` do `<fieldset>`.
  useEffect(() => {
    if (
      focusRequestSeq === 0 ||
      state.kind !== 'confirming_pair' ||
      qrPhase !== 'gone' ||
      inputLocked ||
      codePhase !== 'typing'
    ) {
      return undefined;
    }
    const rafId = window.requestAnimationFrame(() => {
      codeInputRef.current?.focusSlot(0);
    });
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [focusRequestSeq, state.kind, qrPhase, inputLocked, codePhase]);

  const defaultSlots = useMemo(() => buildDefaultSlots(stageWidth), [stageWidth]);
  const slotRects = measuredSlots ?? defaultSlots;

  const handleMeasureSlots = useCallback((rects: SlotRect[]) => {
    setMeasuredSlots((prev) => {
      if (
        prev &&
        prev.length === rects.length &&
        prev.every(
          (p, i) =>
            p.x === rects[i]?.x &&
            p.y === rects[i]?.y &&
            p.width === rects[i]?.width &&
            p.height === rects[i]?.height,
        )
      ) {
        return prev;
      }
      return rects;
    });
  }, []);

  const handleDigitsChange = useCallback((next: string[], nextFocusIndex: number) => {
    setDigits(next);
    setActiveSlot(nextFocusIndex);
  }, []);

  const handleCodeComplete = useCallback(
    (code: string) => {
      verifyStartMsRef.current = performance.now();
      setCodePhase('verifying');
      onVerifyCode(code);
    },
    [onVerifyCode],
  );

  const handleActiveSlotChange = useCallback((index: number) => {
    setActiveSlot(index);
  }, []);

  const firstSlot = slotRects[0] ?? defaultSlots[0];
  const lastSlot = slotRects[5] ?? defaultSlots[5];
  const codeStageHeight = (firstSlot?.height ?? 54) + RETICLE_PAD * 2;

  const enteringCode = isConfirming && qrPhase === 'idle' && shownQrUrl !== null && !reducedMotion;
  const stageExpanded = isQrMode || enteringCode || qrPhase === 'shimmer';

  const isSuccessPillPhase =
    isPairedWaiting && (pairedVisualPhase === 'closing' || pairedVisualPhase === 'paired');
  const isWaitingMotionPhase = isPairedWaiting && pairedVisualPhase === 'waiting_motion';
  const isCircularEmblem = isWaitingMotionPhase || isCompactEmblemState;

  const stageHeight = stageExpanded
    ? QR_STAGE_SIZE
    : isCircularEmblem
      ? EMBLEM_SIZE
      : codeStageHeight;

  const reticleRect = useMemo(() => {
    if (stageExpanded) {
      return {
        x: Math.max(0, (stageWidth - QR_STAGE_SIZE) * 0.5),
        y: 0,
        width: QR_STAGE_SIZE,
        height: QR_STAGE_SIZE,
        borderRadius: 15,
      };
    }

    if (isCircularEmblem) {
      return {
        x: Math.max(0, (stageWidth - EMBLEM_SIZE) * 0.5),
        y: 0,
        width: EMBLEM_SIZE,
        height: EMBLEM_SIZE,
        borderRadius: EMBLEM_SIZE / 2,
      };
    }

    if (
      !firstSlot ||
      !lastSlot ||
      isSuccessPillPhase ||
      codePhase === 'verifying' ||
      codePhase === 'error_shake' ||
      codePhase === 'error_filled'
    ) {
      if (!firstSlot || !lastSlot) {
        return {
          x: Math.max(0, (stageWidth - EMBLEM_SIZE) * 0.5),
          y: 0,
          width: EMBLEM_SIZE,
          height: EMBLEM_SIZE,
          borderRadius: 15,
        };
      }
      return {
        x: firstSlot.x - RETICLE_PAD,
        y: firstSlot.y - RETICLE_PAD,
        width: lastSlot.x + lastSlot.width - firstSlot.x + RETICLE_PAD * 2,
        height: firstSlot.height + RETICLE_PAD * 2,
        borderRadius: 15,
      };
    }

    const target =
      qrPhase === 'shrinking' || codePhase === 'error_resetting'
        ? firstSlot
        : (slotRects[activeSlot] ?? firstSlot);
    return {
      x: target.x - RETICLE_PAD,
      y: target.y - RETICLE_PAD,
      width: target.width + RETICLE_PAD * 2,
      height: target.height + RETICLE_PAD * 2,
      borderRadius: 15,
    };
  }, [
    stageExpanded,
    stageWidth,
    isCircularEmblem,
    firstSlot,
    lastSlot,
    isSuccessPillPhase,
    codePhase,
    slotRects,
    qrPhase,
    activeSlot,
  ]);

  const reticleTransition = useMemo(() => {
    if (reducedMotion) {
      return { duration: 0.1 };
    }
    if (qrPhase === 'shrinking' || stageExpanded || isCircularEmblem) {
      return CARD_SPRING;
    }
    if (
      isSuccessPillPhase ||
      codePhase === 'verifying' ||
      codePhase === 'error_shake' ||
      codePhase === 'error_filled' ||
      codePhase === 'error_resetting'
    ) {
      return EXPAND_SPRING;
    }
    return SLOT_HOP_SPRING;
  }, [reducedMotion, qrPhase, stageExpanded, isCircularEmblem, isSuccessPillPhase, codePhase]);

  const isErrorActive =
    isConfirming && (codePhase === 'error_shake' || codePhase === 'error_filled');
  const isSealedOutline = isSuccessPillPhase || isErrorActive;
  const showReticleCorners = stageExpanded || isConfirming || isSuccessPillPhase;

  const reticleToneClass = isSuccessPillPhase
    ? 'reticle-frame reticle-frame-success'
    : isErrorActive
      ? 'reticle-frame reticle-frame-error'
      : isCircularEmblem
        ? 'reticle-frame reticle-frame-emblem'
        : 'reticle-frame';

  const cornerPathLength = stageExpanded ? 1 : showReticleCorners ? 0.56 : 0;
  const cornerPathOffset = stageExpanded ? 0 : showReticleCorners ? 0.22 : 0.5;
  const cornerPathTransition = {
    duration: reducedMotion ? 0.08 : 0.22,
    ease: TEXT_EASE,
  };

  const { headerTitle, subtitleText, subtitleTone } = useMemo(() => {
    if (isQrMode) {
      return {
        headerTitle: 'Slice with your phone',
        subtitleText: isExpiredRenewing ? 'Preparing new code…' : '',
        subtitleTone: 'default' as const,
      };
    }
    if (isConfirming) {
      return {
        headerTitle: 'Enter the code',
        subtitleText: state.statusNotice ?? 'Shown on your phone.',
        subtitleTone: 'default' as const,
      };
    }
    if (isSuccessPillPhase) {
      return {
        headerTitle: 'Connected',
        subtitleText: 'Get ready to slice.',
        subtitleTone: 'success' as const,
      };
    }
    if (isWaitingMotionPhase) {
      return {
        headerTitle: 'Waiting for Movement',
        subtitleText: prolongedMotionWait
          ? 'Allow motion access on your phone.'
          : 'Tilt your phone to begin.',
        subtitleTone: 'default' as const,
      };
    }
    if (state.kind === 'session_ended') {
      if (state.renewal.kind === 'unavailable') {
        return {
          headerTitle: state.title,
          subtitleText:
            retryCountdown > 0
              ? `Too many requests. Wait ${retryCountdown}s before trying again.`
              : 'Could not start a new session.',
          subtitleTone: 'default' as const,
        };
      }
      return {
        headerTitle: state.title,
        subtitleText: sessionEndNoticeElapsed ? 'Preparing new code…' : 'Returning…',
        subtitleTone: 'default' as const,
      };
    }
    if (state.kind === 'queued') {
      return {
        headerTitle: 'In Queue',
        subtitleText: 'Waiting for an open slot.',
        subtitleTone: 'default' as const,
      };
    }
    if (state.kind === 'relay_full') {
      return {
        headerTitle: 'Relay Full',
        subtitleText: 'All active slots are in use.',
        subtitleTone: 'default' as const,
      };
    }
    if (state.kind === 'turn_ended') {
      return {
        headerTitle: 'Turn Ended',
        subtitleText:
          state.reason === 'session_limit' ? 'Time limit reached.' : 'Another player is up next.',
        subtitleTone: 'default' as const,
      };
    }
    return {
      headerTitle: "Couldn't Connect",
      subtitleText:
        retryCountdown > 0
          ? `Too many requests. Wait ${retryCountdown}s before trying again.`
          : 'Service temporarily unavailable.',
      subtitleTone: 'default' as const,
    };
  }, [
    isQrMode,
    isExpiredRenewing,
    isConfirming,
    isSuccessPillPhase,
    isWaitingMotionPhase,
    prolongedMotionWait,
    state,
    retryCountdown,
    sessionEndNoticeElapsed,
  ]);

  // Status acessível único para leitores de tela (não anuncia o relógio a cada segundo).
  const liveStatusAnnouncement = useMemo(() => {
    if (isConfirming && codePhase === 'error_filled' && errorPillLabel) {
      return errorPillLabel;
    }
    return subtitleText ? `${headerTitle}. ${subtitleText}` : headerTitle;
  }, [isConfirming, codePhase, errorPillLabel, headerTitle, subtitleText]);

  const showQrLayer = stageExpanded || (isConfirming && qrPhase === 'shrinking');
  const showCodeSlots = (isConfirming && !stageExpanded) || isSuccessPillPhase;

  const codeSlotTone: 'neutral' | 'error' | 'hidden' =
    isSuccessPillPhase || codePhase === 'error_filled'
      ? 'hidden'
      : codePhase === 'error_shake'
        ? 'error'
        : 'neutral';

  const qrArtFailed =
    state.kind === 'awaiting_pair' && qrArt?.status === 'error' && qrArt.url === state.inviteUrl;

  const textTransition = { duration: lightweightMotion ? 0.1 : 0.16, ease: TEXT_EASE };
  const textHidden = lightweightMotion
    ? { opacity: 0 }
    : { opacity: 0, filter: 'blur(4px)', scale: 0.985 };
  const textShown = lightweightMotion
    ? { opacity: 1 }
    : { opacity: 1, filter: 'blur(0px)', scale: 1 };

  const footerKey = isQrMode
    ? 'qr-timer'
    : isConfirming || isSuccessPillPhase
      ? 'code-actions'
      : isWaitingMotionPhase
        ? 'waiting-cancel'
        : state.kind === 'session_ended'
          ? state.renewal.kind === 'unavailable'
            ? 'ended-retry'
            : 'ended-preparing'
          : state.kind === 'queued'
            ? 'queued-leave'
            : state.kind === 'relay_full'
              ? 'relay-full-actions'
              : state.kind === 'turn_ended'
                ? 'turn-ended-actions'
                : 'unavailable-retry';

  return (
    <GlassCard className="apple-card apple-card-desktop pairing-card">
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {liveStatusAnnouncement}
      </div>

      <div className="card-header pairing-header">
        <div className="pairing-title-slot">
          <AnimatePresence mode="sync" initial={false}>
            <motion.h1
              key={headerTitle}
              className="card-title"
              initial={textHidden}
              animate={textShown}
              exit={textHidden}
              transition={textTransition}
            >
              {headerTitle}
            </motion.h1>
          </AnimatePresence>
        </div>

        <motion.div
          className="pairing-subtitle-slot"
          initial={false}
          animate={{
            height: subtitleText ? 'auto' : 0,
            marginTop: subtitleText ? 6 : 0,
            opacity: subtitleText ? 1 : 0,
          }}
          transition={reducedMotion ? { duration: 0.08 } : CARD_SPRING}
          aria-hidden={!subtitleText}
        >
          <AnimatePresence mode="sync" initial={false}>
            {subtitleText ? (
              <motion.p
                key={`${subtitleTone}:${subtitleText}`}
                className={
                  subtitleTone === 'success' ? 'card-body pairing-subtitle-success' : 'card-body'
                }
                initial={textHidden}
                animate={textShown}
                exit={textHidden}
                transition={textTransition}
              >
                {subtitleText}
              </motion.p>
            ) : null}
          </AnimatePresence>
        </motion.div>
      </div>

      <motion.div
        ref={stageRef}
        className="pairing-stage"
        initial={false}
        animate={{ height: stageHeight }}
        transition={reducedMotion ? { duration: 0.1 } : CARD_SPRING}
      >
        <motion.div
          className="pairing-stage-inner"
          initial={false}
          animate={
            codePhase === 'error_shake' && !reducedMotion ? { x: [0, 7, -6, 3, -1, 0] } : { x: 0 }
          }
          transition={{ duration: 0.18, ease: 'easeOut' }}
        >
          {showCodeSlots ? (
            <CodeInput6
              ref={codeInputRef}
              digits={digits}
              disabled={inputLocked}
              tone={codeSlotTone}
              staggerReveal={staggerReveal}
              lightweightMotion={lightweightMotion}
              onDigitsChange={handleDigitsChange}
              onComplete={handleCodeComplete}
              onActiveSlotChange={handleActiveSlotChange}
              onMeasureSlots={handleMeasureSlots}
            />
          ) : null}

          <motion.div
            className={reticleToneClass}
            initial={false}
            animate={{
              x: reticleRect.x,
              y: reticleRect.y,
              width: reticleRect.width,
              height: reticleRect.height,
              borderRadius: reticleRect.borderRadius,
            }}
            transition={reticleTransition}
          >
            {showQrLayer ? (
              <motion.div
                className={
                  isExpired || qrArtFailed
                    ? 'qr-box qr-box-expired qr-in-reticle'
                    : 'qr-box qr-in-reticle'
                }
                initial={{ opacity: reducedMotion ? 1 : 0, scale: reducedMotion ? 1 : 0.96 }}
                animate={{
                  opacity: qrPhase === 'shrinking' ? 0 : 1,
                  scale: 1,
                }}
                transition={{
                  duration: reducedMotion ? 0.08 : 0.2,
                  delay: qrPhase === 'shrinking' && !reducedMotion ? 0.03 : 0,
                  ease: TEXT_EASE,
                }}
              >
                {!isExpired && !qrArtFailed && shownQrUrl ? (
                  <DoodleQR
                    url={shownQrUrl}
                    composition={shownComposition}
                    animated={isQrMode && !lightweightMotion}
                    pace={shownQrIsRenewal ? 'renewal' : 'initial'}
                    freezeOnCancel={!isQrMode}
                    className="qr-svg"
                    startDelayMs={lightweightMotion ? 0 : shownQrIsRenewal ? 60 : 80}
                    fallback={
                      isQrMode && (
                        <div className="qr-expired-scrim">
                          <button
                            type="button"
                            className="qr-reload-btn"
                            onClick={() => onRetryQrArt(shownQrUrl)}
                          >
                            <span role="alert">Couldn't prepare the code.</span>
                            <span className="qr-reload-label">Try again</span>
                          </button>
                        </div>
                      )
                    }
                  />
                ) : (
                  <div className="qr-expired-neutral" aria-hidden="true" />
                )}

                {qrPhase === 'shimmer' && !reducedMotion ? (
                  <motion.div
                    className="qr-scan-shimmer"
                    aria-hidden="true"
                    initial={{ y: '-100%', opacity: 0.9 }}
                    animate={{ y: '100%', opacity: 0.25 }}
                    transition={{ duration: 0.16, ease: 'easeInOut' }}
                  />
                ) : null}

                {qrArtFailed && state.kind === 'awaiting_pair' ? (
                  <div className="qr-expired-scrim">
                    <button
                      type="button"
                      className="qr-reload-btn"
                      onClick={() => onRetryQrArt(state.inviteUrl)}
                    >
                      <span className="qr-reload-circle" aria-hidden="true">
                        <svg
                          width="24"
                          height="24"
                          viewBox="0 0 24 24"
                          fill="none"
                          aria-hidden="true"
                          focusable="false"
                        >
                          <path
                            d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3L19.5 9"
                            stroke="currentColor"
                            strokeWidth="2.1"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                          <path
                            d="M19.5 4.5V9H15"
                            stroke="currentColor"
                            strokeWidth="2.1"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </span>
                      <span role="alert">Couldn't prepare the code.</span>
                      <span className="qr-reload-label">Try again</span>
                    </button>
                  </div>
                ) : null}

                {isExpired ? (
                  <div className="qr-expired-scrim">
                    <button
                      type="button"
                      className="qr-reload-btn"
                      onClick={onReloadQr}
                      disabled={isExpiredRenewing}
                    >
                      <span
                        className={
                          isExpiredRenewing
                            ? 'qr-reload-circle qr-reload-circle-busy'
                            : 'qr-reload-circle'
                        }
                        aria-hidden="true"
                      >
                        <svg
                          width="24"
                          height="24"
                          viewBox="0 0 24 24"
                          fill="none"
                          aria-hidden="true"
                          focusable="false"
                        >
                          <path
                            d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3L19.5 9"
                            stroke="currentColor"
                            strokeWidth="2.1"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                          <path
                            d="M19.5 4.5V9H15"
                            stroke="currentColor"
                            strokeWidth="2.1"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </span>
                      <span className="qr-reload-label">
                        {isExpiredRenewing ? 'Refreshing…' : 'Refresh'}
                      </span>
                    </button>
                  </div>
                ) : null}
              </motion.div>
            ) : null}

            {/* 4 cantos contínuos de 2px inteiros (retraem suavemente ao virar emblema circular) */}
            <svg
              className="reticle-corner reticle-corner-tl"
              width="32"
              height="32"
              viewBox="0 0 32 32"
              fill="none"
              shapeRendering="geometricPrecision"
              aria-hidden="true"
            >
              <motion.path
                d="M1 30V15A14 14 0 0 1 15 1h15"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                initial={false}
                animate={{
                  pathLength: cornerPathLength,
                  pathOffset: cornerPathOffset,
                  opacity: showReticleCorners ? 1 : 0,
                }}
                transition={cornerPathTransition}
              />
            </svg>
            <svg
              className="reticle-corner reticle-corner-tr"
              width="32"
              height="32"
              viewBox="0 0 32 32"
              fill="none"
              shapeRendering="geometricPrecision"
              aria-hidden="true"
            >
              <motion.path
                d="M31 30V15A14 14 0 0 0 17 1H2"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                initial={false}
                animate={{
                  pathLength: cornerPathLength,
                  pathOffset: cornerPathOffset,
                  opacity: showReticleCorners ? 1 : 0,
                }}
                transition={cornerPathTransition}
              />
            </svg>
            <svg
              className="reticle-corner reticle-corner-bl"
              width="32"
              height="32"
              viewBox="0 0 32 32"
              fill="none"
              shapeRendering="geometricPrecision"
              aria-hidden="true"
            >
              <motion.path
                d="M1 2v15a14 14 0 0 0 14 14h15"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                initial={false}
                animate={{
                  pathLength: cornerPathLength,
                  pathOffset: cornerPathOffset,
                  opacity: showReticleCorners ? 1 : 0,
                }}
                transition={cornerPathTransition}
              />
            </svg>
            <svg
              className="reticle-corner reticle-corner-br"
              width="32"
              height="32"
              viewBox="0 0 32 32"
              fill="none"
              shapeRendering="geometricPrecision"
              aria-hidden="true"
            >
              <motion.path
                d="M31 2v15a14 14 0 0 1-14 14H2"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                initial={false}
                animate={{
                  pathLength: cornerPathLength,
                  pathOffset: cornerPathOffset,
                  opacity: showReticleCorners ? 1 : 0,
                }}
                transition={cornerPathTransition}
              />
            </svg>

            {/* Contorno contínuo de 2px para sucesso/erro */}
            <motion.span
              className="reticle-sealed-ring"
              aria-hidden="true"
              initial={false}
              animate={{ opacity: isSealedOutline ? 1 : 0 }}
              transition={{ duration: reducedMotion ? 0.08 : 0.16, ease: TEXT_EASE }}
            />

            {/* Emblema circular contínuo (Waiting for Movement / Session Ended / Queue / Alerts) */}
            <AnimatePresence mode="sync" initial={false}>
              {isCircularEmblem ? (
                <motion.div
                  key={
                    isWaitingMotionPhase
                      ? 'emblem-motion'
                      : state.kind === 'queued'
                        ? 'emblem-queue'
                        : state.kind === 'session_ended'
                          ? 'emblem-ended'
                          : 'emblem-notice'
                  }
                  className={
                    isWaitingMotionPhase
                      ? 'reticle-emblem reticle-emblem-motion'
                      : state.kind === 'session_ended' && state.renewal.kind === 'preparing'
                        ? 'reticle-emblem reticle-emblem-preparing'
                        : 'reticle-emblem'
                  }
                  initial={{ opacity: 0, scale: reducedMotion ? 1 : 0.88 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: reducedMotion ? 1 : 0.9 }}
                  transition={{ duration: reducedMotion ? 0.08 : 0.2, ease: TEXT_EASE }}
                  aria-hidden="true"
                >
                  {isWaitingMotionPhase ? (
                    <motion.svg
                      width="28"
                      height="28"
                      viewBox="0 0 24 24"
                      fill="none"
                      initial={{ rotate: 0 }}
                      animate={reducedMotion ? { rotate: 0 } : { rotate: [0, -14, 14, -6, 0] }}
                      transition={{ duration: 1.1, delay: 0.18, ease: 'easeInOut' }}
                    >
                      <rect
                        x="7"
                        y="2.75"
                        width="10"
                        height="18.5"
                        rx="2.6"
                        stroke="currentColor"
                        strokeWidth="1.9"
                      />
                      <path
                        d="M10.5 18h3"
                        stroke="currentColor"
                        strokeWidth="1.9"
                        strokeLinecap="round"
                      />
                    </motion.svg>
                  ) : state.kind === 'queued' ? (
                    <span className="reticle-emblem-number">{state.position}</span>
                  ) : state.kind === 'session_ended' ? (
                    <span className="reticle-emblem-spinner" />
                  ) : (
                    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.9" />
                      <path
                        d="M12 8v4.5M12 15.8h.01"
                        stroke="currentColor"
                        strokeWidth="2.1"
                        strokeLinecap="round"
                      />
                    </svg>
                  )}
                </motion.div>
              ) : null}
            </AnimatePresence>

            {/* Pílula vermelha de erro */}
            <AnimatePresence>
              {isConfirming && codePhase === 'error_filled' ? (
                <motion.div
                  className="reticle-status-pill reticle-error-pill"
                  role="alert"
                  aria-live="assertive"
                  initial={{ opacity: reducedMotion ? 0 : 1 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0, scale: 0.98 }}
                  transition={{ duration: 0.15, ease: TEXT_EASE }}
                >
                  {!reducedMotion ? (
                    <motion.div
                      className="reticle-status-cutout"
                      aria-hidden="true"
                      initial={{ scaleX: 1, scaleY: 1, opacity: 1 }}
                      animate={{ scaleX: 0, scaleY: 0, opacity: 0 }}
                      transition={{ duration: 0.2, ease: FLOOD_EASE }}
                    />
                  ) : null}

                  {errorLabelVisible ? (
                    <div className="reticle-status-content">
                      <svg
                        width="20"
                        height="20"
                        viewBox="0 0 24 24"
                        fill="none"
                        className="reticle-status-icon"
                        aria-hidden="true"
                      >
                        <motion.circle
                          cx="12"
                          cy="12"
                          r="9.25"
                          stroke="currentColor"
                          strokeWidth="2.1"
                          initial={reducedMotion ? { pathLength: 1 } : { pathLength: 0 }}
                          animate={{ pathLength: 1 }}
                          transition={{ duration: 0.15, ease: 'easeOut' }}
                        />
                        <motion.path
                          d="M9.2 9.2l5.6 5.6"
                          stroke="currentColor"
                          strokeWidth="2.2"
                          strokeLinecap="round"
                          initial={reducedMotion ? { pathLength: 1 } : { pathLength: 0 }}
                          animate={{ pathLength: 1 }}
                          transition={{
                            duration: 0.12,
                            delay: reducedMotion ? 0 : 0.07,
                            ease: 'easeOut',
                          }}
                        />
                        <motion.path
                          d="M14.8 9.2l-5.6 5.6"
                          stroke="currentColor"
                          strokeWidth="2.2"
                          strokeLinecap="round"
                          initial={reducedMotion ? { pathLength: 1 } : { pathLength: 0 }}
                          animate={{ pathLength: 1 }}
                          transition={{
                            duration: 0.12,
                            delay: reducedMotion ? 0 : 0.12,
                            ease: 'easeOut',
                          }}
                        />
                      </svg>
                      <motion.span
                        className="reticle-status-label"
                        initial={textHidden}
                        animate={textShown}
                        transition={textTransition}
                      >
                        {errorPillLabel}
                      </motion.span>
                    </div>
                  ) : null}
                </motion.div>
              ) : null}
            </AnimatePresence>

            {/* Pílula verde esmeralda "Paired" que depois contrai para o indicador de movimento */}
            <AnimatePresence>
              {isPairedWaiting && pairedVisualPhase === 'paired' ? (
                <motion.div
                  className="reticle-status-pill reticle-success-pill"
                  role="status"
                  aria-label="Phone paired"
                  initial={{ opacity: reducedMotion ? 0 : 1 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.14 }}
                >
                  {!reducedMotion ? (
                    <motion.div
                      className="reticle-status-cutout"
                      aria-hidden="true"
                      initial={{ scaleX: 1, scaleY: 1, opacity: 1 }}
                      animate={{ scaleX: 0, scaleY: 0, opacity: 0 }}
                      transition={{ duration: 0.18, ease: FLOOD_EASE }}
                    />
                  ) : null}

                  {successLabelVisible ? (
                    <div className="reticle-status-content">
                      <svg
                        width="20"
                        height="20"
                        viewBox="0 0 24 24"
                        fill="none"
                        className="reticle-status-icon"
                        aria-hidden="true"
                      >
                        <motion.circle
                          cx="12"
                          cy="12"
                          r="9.25"
                          stroke="currentColor"
                          strokeWidth="2.1"
                          initial={reducedMotion ? { pathLength: 1 } : { pathLength: 0 }}
                          animate={{ pathLength: 1 }}
                          transition={{ duration: 0.15, ease: 'easeOut' }}
                        />
                        <motion.path
                          d="M8.2 12.4l2.5 2.5 5.3-5.6"
                          stroke="currentColor"
                          strokeWidth="2.2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          initial={reducedMotion ? { pathLength: 1 } : { pathLength: 0 }}
                          animate={{ pathLength: 1 }}
                          transition={{
                            duration: 0.13,
                            delay: reducedMotion ? 0 : 0.07,
                            ease: 'easeOut',
                          }}
                        />
                      </svg>
                      <motion.span
                        className="reticle-status-label"
                        initial={textHidden}
                        animate={textShown}
                        transition={textTransition}
                      >
                        Paired
                      </motion.span>
                    </div>
                  ) : null}
                </motion.div>
              ) : null}
            </AnimatePresence>
          </motion.div>
        </motion.div>
      </motion.div>

      <div className="pairing-footer">
        <AnimatePresence mode="sync" initial={false}>
          {footerKey === 'qr-timer' ? (
            <motion.div
              key="qr-timer"
              className="qr-timer-block pairing-footer-layer"
              initial={textHidden}
              animate={textShown}
              exit={{ opacity: 0, pointerEvents: 'none' }}
              transition={textTransition}
            >
              <div className="qr-progress-track" aria-hidden="true">
                <div ref={barFillRef} className="qr-progress-fill" />
              </div>
              <div className="qr-timer-row">
                <span className="qr-timer-label">{isExpired ? 'Expired' : 'Expires in'}</span>
                <span className="qr-timer-value" aria-live="off">
                  {timerLabel}
                </span>
              </div>
            </motion.div>
          ) : footerKey === 'code-actions' ? (
            <motion.div
              key="code-actions"
              className="card-actions pairing-footer-layer"
              initial={textHidden}
              animate={{
                opacity: isSuccessPillPhase ? 0.35 : 1,
                filter: lightweightMotion ? undefined : 'blur(0px)',
                scale: 1,
              }}
              exit={{ opacity: 0, pointerEvents: 'none' }}
              transition={textTransition}
            >
              <GlassButton
                variant="secondary"
                className="btn"
                onClick={onCancelPair}
                disabled={isSuccessPillPhase}
              >
                Cancel
              </GlassButton>
              <GlassButton
                variant="secondary"
                className="btn"
                onClick={onResendCode}
                disabled={
                  isSuccessPillPhase ||
                  (state.kind === 'confirming_pair' &&
                    (state.resendDisabled || state.submitting)) ||
                  codePhase !== 'typing'
                }
              >
                Resend
              </GlassButton>
            </motion.div>
          ) : footerKey === 'waiting-cancel' ? (
            <motion.div
              key="waiting-cancel"
              className="card-actions card-actions-single pairing-footer-layer"
              initial={textHidden}
              animate={textShown}
              exit={{ opacity: 0, pointerEvents: 'none' }}
              transition={textTransition}
            >
              <GlassButton variant="secondary" className="btn" onClick={onReloadQr}>
                Cancel
              </GlassButton>
            </motion.div>
          ) : footerKey === 'ended-preparing' ? (
            <motion.div
              key="ended-preparing"
              className="pairing-footer-spacer pairing-footer-layer"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={textTransition}
              aria-hidden="true"
            />
          ) : footerKey === 'ended-retry' ? (
            <motion.div
              key="ended-retry"
              className="card-actions card-actions-single pairing-footer-layer"
              initial={textHidden}
              animate={textShown}
              exit={{ opacity: 0, pointerEvents: 'none' }}
              transition={textTransition}
            >
              <GlassButton
                variant="primary"
                className="btn"
                onClick={onReloadQr}
                disabled={retryCountdown > 0}
              >
                Try Again
              </GlassButton>
            </motion.div>
          ) : footerKey === 'queued-leave' ? (
            <motion.div
              key="queued-leave"
              className="card-actions card-actions-single pairing-footer-layer"
              initial={textHidden}
              animate={textShown}
              exit={{ opacity: 0, pointerEvents: 'none' }}
              transition={textTransition}
            >
              <GlassButton variant="secondary" className="btn" onClick={onLeaveQueue}>
                Leave
              </GlassButton>
            </motion.div>
          ) : footerKey === 'relay-full-actions' ? (
            <motion.div
              key="relay-full-actions"
              className="card-actions pairing-footer-layer"
              initial={textHidden}
              animate={textShown}
              exit={{ opacity: 0, pointerEvents: 'none' }}
              transition={textTransition}
            >
              <GlassButton variant="secondary" className="btn" onClick={onReloadQr}>
                New Code
              </GlassButton>
              <GlassButton variant="primary" className="btn" onClick={onRejoinQueue}>
                Try Again
              </GlassButton>
            </motion.div>
          ) : footerKey === 'turn-ended-actions' ? (
            <motion.div
              key="turn-ended-actions"
              className="card-actions pairing-footer-layer"
              initial={textHidden}
              animate={textShown}
              exit={{ opacity: 0, pointerEvents: 'none' }}
              transition={textTransition}
            >
              <GlassButton variant="secondary" className="btn" onClick={onReloadQr}>
                New Code
              </GlassButton>
              <GlassButton variant="primary" className="btn" onClick={onRejoinQueue}>
                Rejoin Queue
              </GlassButton>
            </motion.div>
          ) : (
            <motion.div
              key="unavailable-retry"
              className="card-actions card-actions-single pairing-footer-layer"
              initial={textHidden}
              animate={textShown}
              exit={{ opacity: 0, pointerEvents: 'none' }}
              transition={textTransition}
            >
              <GlassButton
                variant="primary"
                className="btn"
                onClick={onRetryConnect}
                disabled={retryCountdown > 0}
              >
                Try Again
              </GlassButton>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </GlassCard>
  );
}
