import { AnimatePresence, motion } from 'motion/react';
import type { ClipboardEvent, KeyboardEvent } from 'react';
import { forwardRef, useCallback, useImperativeHandle, useLayoutEffect, useRef } from 'react';

export interface SlotRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CodeInput6Handle {
  focusSlot: (index: number) => void;
  blurAll: () => void;
}

interface CodeInput6Props {
  digits: readonly string[];
  disabled: boolean;
  /** Visual state of the 6 slots: neutral, red-tinted during shake, or hidden beneath a filled status pill. */
  tone: 'neutral' | 'error' | 'hidden';
  /** Whether the slots should stagger in from right to left (used when morphing from QR). */
  staggerReveal: boolean;
  /** Disables motion blur / spatial travel for prefers-reduced-motion or software-rendered GPUs. */
  lightweightMotion: boolean;
  onDigitsChange: (next: string[], nextFocusIndex: number) => void;
  onComplete: (code: string) => void;
  onActiveSlotChange: (index: number) => void;
  onMeasureSlots: (rects: SlotRect[]) => void;
}

const DIGIT_SLOTS = [0, 1, 2, 3, 4, 5] as const;

const DIGIT_EASE = [0.22, 1, 0.36, 1] as const;

// Entrada de 6 dígitos com animações de blur-pop, revelação escalonada da direita para a esquerda
// e suporte nativo a teclado, colagem e leitores de tela.
export const CodeInput6 = forwardRef<CodeInput6Handle, CodeInput6Props>(function CodeInput6(
  {
    digits,
    disabled,
    tone,
    staggerReveal,
    lightweightMotion,
    onDigitsChange,
    onComplete,
    onActiveSlotChange,
    onMeasureSlots,
  },
  ref,
) {
  const gridRef = useRef<HTMLFieldSetElement | null>(null);
  const slotRefs = useRef<Array<HTMLDivElement | null>>([null, null, null, null, null, null]);
  const inputsRef = useRef<Array<HTMLInputElement | null>>([null, null, null, null, null, null]);

  const focusSlot = useCallback(
    (index: number) => {
      const clamped = Math.max(0, Math.min(5, index));
      onActiveSlotChange(clamped);
      inputsRef.current[clamped]?.focus({ preventScroll: true });
    },
    [onActiveSlotChange],
  );

  const blurAll = useCallback(() => {
    for (const el of inputsRef.current) {
      el?.blur();
    }
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      focusSlot,
      blurAll,
    }),
    [focusSlot, blurAll],
  );

  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid) {
      return undefined;
    }

    const measure = (): void => {
      const rects: SlotRect[] = [];
      for (let i = 0; i < 6; i += 1) {
        const slotEl = slotRefs.current[i];
        if (!slotEl) {
          return;
        }
        const isChildOfGrid = slotEl.offsetParent === grid;
        rects.push({
          x: isChildOfGrid ? grid.offsetLeft + slotEl.offsetLeft : slotEl.offsetLeft,
          y: isChildOfGrid ? grid.offsetTop + slotEl.offsetTop : slotEl.offsetTop,
          width: slotEl.offsetWidth,
          height: slotEl.offsetHeight,
        });
      }
      onMeasureSlots(rects);
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(grid);
    if (grid.parentElement) {
      ro.observe(grid.parentElement);
    }
    return () => {
      ro.disconnect();
    };
  }, [onMeasureSlots]);

  const commitDigits = useCallback(
    (next: string[], nextFocusIndex: number) => {
      onDigitsChange(next, nextFocusIndex);
      if (next.every((d) => d.length === 1)) {
        blurAll();
        onComplete(next.join(''));
      } else {
        focusSlot(nextFocusIndex);
      }
    },
    [blurAll, focusSlot, onComplete, onDigitsChange],
  );

  const handleChange = useCallback(
    (index: number, rawValue: string) => {
      if (disabled) {
        return;
      }
      const cleaned = rawValue.replace(/\D/g, '');
      if (cleaned.length === 0) {
        const next = [...digits];
        next[index] = '';
        onDigitsChange(next, index);
        return;
      }

      const next = [...digits];
      let cursor = index;
      for (const ch of cleaned) {
        if (cursor > 5) {
          break;
        }
        next[cursor] = ch;
        cursor += 1;
      }
      commitDigits(next, Math.min(5, cursor));
    },
    [disabled, digits, commitDigits, onDigitsChange],
  );

  const handleKeyDown = useCallback(
    (index: number, event: KeyboardEvent<HTMLInputElement>) => {
      if (disabled) {
        return;
      }
      if (event.key === 'Backspace') {
        event.preventDefault();
        const next = [...digits];
        if (next[index]) {
          next[index] = '';
          onDigitsChange(next, index);
        } else if (index > 0) {
          next[index - 1] = '';
          onDigitsChange(next, index - 1);
          focusSlot(index - 1);
        }
      } else if (event.key === 'ArrowLeft' && index > 0) {
        event.preventDefault();
        focusSlot(index - 1);
      } else if (event.key === 'ArrowRight' && index < 5) {
        event.preventDefault();
        focusSlot(index + 1);
      }
    },
    [disabled, digits, focusSlot, onDigitsChange],
  );

  const handlePaste = useCallback(
    (index: number, event: ClipboardEvent<HTMLInputElement>) => {
      if (disabled) {
        return;
      }
      event.preventDefault();
      const cleaned = event.clipboardData.getData('text').replace(/\D/g, '');
      const start = cleaned.length === 6 ? 0 : index;
      if (cleaned.length === 0 || start + cleaned.length > 6) {
        return;
      }
      const next = [...digits];
      for (const [offset, digit] of [...cleaned].entries()) {
        next[start + offset] = digit;
      }
      const empty = next.findIndex((value, i) => i >= start + cleaned.length && value === '');
      const nextIndex = empty >= 0 ? empty : next.indexOf('');
      commitDigits(next, nextIndex >= 0 ? nextIndex : 5);
    },
    [disabled, digits, commitDigits],
  );

  const isRed = tone === 'error';
  const isHidden = tone === 'hidden';

  return (
    <fieldset
      ref={gridRef}
      className="code-grid"
      aria-label="Six-digit pairing code"
      disabled={disabled}
    >
      {DIGIT_SLOTS.map((slot) => {
        const value = digits[slot] ?? '';
        const revealDelay = staggerReveal && !lightweightMotion ? 0.04 + (5 - slot) * 0.036 : 0;

        return (
          <motion.div
            key={slot}
            ref={(el) => {
              slotRefs.current[slot] = el;
            }}
            className={isRed ? 'code-slot code-slot-error' : 'code-slot'}
            initial={
              staggerReveal && !lightweightMotion
                ? { opacity: 0, scale: 0.92 }
                : { opacity: 1, scale: 1 }
            }
            animate={{
              opacity: isHidden ? 0 : 1,
              scale: 1,
            }}
            transition={{
              duration: isHidden ? 0.14 : lightweightMotion ? 0.1 : 0.2,
              delay: isHidden ? 0 : revealDelay,
              ease: DIGIT_EASE,
            }}
          >
            <input
              ref={(el) => {
                inputsRef.current[slot] = el;
              }}
              type="text"
              name={`pair_tile_${slot}`}
              inputMode="numeric"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              enterKeyHint="done"
              data-1p-ignore="true"
              data-lpignore="true"
              data-bwignore="true"
              data-form-type="other"
              maxLength={6}
              className="code-slot-input"
              value={value}
              onFocus={(event) => {
                event.currentTarget.select();
                onActiveSlotChange(slot);
              }}
              onChange={(event) => handleChange(slot, event.target.value)}
              onKeyDown={(event) => handleKeyDown(slot, event)}
              onPaste={(event) => handlePaste(slot, event)}
              aria-label={`Digit ${slot + 1} of 6`}
            />

            <span className="code-slot-glyph" aria-hidden="true">
              <AnimatePresence mode="sync" initial={false}>
                {value && !isHidden ? (
                  <motion.span
                    key={`${slot}-${value}`}
                    className={isRed ? 'code-digit code-digit-error' : 'code-digit'}
                    initial={
                      lightweightMotion
                        ? { opacity: 0, scale: 0.9 }
                        : { opacity: 0, scale: 0.84, filter: 'blur(4px)' }
                    }
                    animate={
                      lightweightMotion
                        ? { opacity: 1, scale: 1 }
                        : { opacity: 1, scale: 1, filter: 'blur(0px)' }
                    }
                    exit={
                      lightweightMotion
                        ? { opacity: 0, scale: 0.9 }
                        : { opacity: 0, scale: 0.84, filter: 'blur(4px)' }
                    }
                    transition={{
                      duration: lightweightMotion ? 0.08 : 0.11,
                      ease: DIGIT_EASE,
                    }}
                  >
                    {value}
                  </motion.span>
                ) : null}
              </AnimatePresence>
            </span>
          </motion.div>
        );
      })}
    </fieldset>
  );
});
