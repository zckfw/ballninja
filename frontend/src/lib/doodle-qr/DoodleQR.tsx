import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CompositionResult, DoodleQRProps } from './core/types';
import { defaultCoordinator } from './runtime/coordinator';

const PACE_SCALE: Record<'initial' | 'renewal', number> = {
  // ~1.8s calligraphic write + radial bloom on first visit; ~0.78s on renewals.
  initial: 0.45,
  renewal: 0.2,
};

function readPrefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(readPrefersReducedMotion);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(mq.matches);
    const onChange = (event: MediaQueryListEvent): void => {
      setReduced(event.matches);
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return reduced;
}

/**
 * CSP-safe React component (`import { DoodleQR } from 'doodle-qr/react'`).
 * Uses Web Animations API (no inline <style> or style attributes) so it works
 * cleanly under strict `style-src 'self'` Content Security Policies.
 */
export const DoodleQR = memo(function DoodleQR({
  url,
  composition: externalComposition,
  size,
  animated = false,
  pace = 'initial',
  freezeOnCancel = false,
  fallback,
  className,
  startDelayMs = 0,
}: DoodleQRProps) {
  const prefersReducedMotion = usePrefersReducedMotion();
  const handwritingRef = useRef<SVGGElement | null>(null);
  const didAnimateRef = useRef<boolean>(false);
  const completedUrlRef = useRef<string | null>(null);
  const freezeOnCancelRef = useRef<boolean>(freezeOnCancel);
  freezeOnCancelRef.current = freezeOnCancel;

  const hasExternalComposition =
    externalComposition !== undefined &&
    externalComposition !== null &&
    externalComposition.url === url;

  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [internalComposition, setInternalComposition] = useState<CompositionResult | null>(() =>
    url ? (defaultCoordinator.getCached(url) ?? null) : null,
  );

  useEffect(() => {
    if (hasExternalComposition) {
      setFailedUrl(null);
      return undefined;
    }
    setFailedUrl(null);
    if (!url) {
      setInternalComposition(null);
      return undefined;
    }

    const unsubscribe = defaultCoordinator.subscribe(url, (artState) => {
      if (artState.status === 'ready') {
        setInternalComposition(artState.composition);
        setFailedUrl(null);
      } else if (artState.status === 'error') {
        setFailedUrl(url);
      }
    });

    const current = defaultCoordinator.getState(url);
    if (current.status === 'idle') {
      defaultCoordinator.prefetch(url);
    }

    return unsubscribe;
  }, [url, hasExternalComposition]);

  const resolvedComposition = hasExternalComposition ? externalComposition : internalComposition;
  const activeComposition =
    resolvedComposition && resolvedComposition.url === url ? resolvedComposition : null;

  const alreadyFinishedThisUrl = completedUrlRef.current === url;
  const shouldAnimate =
    animated &&
    !alreadyFinishedThisUrl &&
    !prefersReducedMotion &&
    typeof Element !== 'undefined' &&
    typeof Element.prototype.animate === 'function' &&
    activeComposition !== null &&
    activeComposition.mode === 'artistic' &&
    activeComposition.strokes.length > 0;

  useLayoutEffect(() => {
    const group = handwritingRef.current;
    if (!group || !activeComposition) {
      return undefined;
    }

    const clearStrokeAnim = (): void => {
      if (!didAnimateRef.current) {
        return;
      }
      const paths = group.querySelectorAll<SVGPathElement>('path');
      for (let i = 0; i < paths.length; i++) {
        const el = paths[i];
        if (!el) continue;
        el.removeAttribute('stroke-dasharray');
        el.removeAttribute('stroke-dashoffset');
        el.removeAttribute('opacity');
      }
      for (const marker of group.parentElement?.querySelectorAll<SVGPathElement>(
        '[data-doodle-qr-layer="finders"], [data-doodle-qr-layer="alignments"]',
      ) ?? []) {
        marker.setAttribute('opacity', '1');
      }
      didAnimateRef.current = false;
    };

    if (!shouldAnimate) {
      if (!freezeOnCancelRef.current) {
        clearStrokeAnim();
      }
      return undefined;
    }

    const timeScale = PACE_SCALE[pace];
    const paths = group.querySelectorAll<SVGPathElement>('path');
    didAnimateRef.current = true;
    let cancelled = false;
    const animations: Animation[] = [];

    for (const marker of group.parentElement?.querySelectorAll<SVGPathElement>(
      '[data-doodle-qr-layer="finders"], [data-doodle-qr-layer="alignments"]',
    ) ?? []) {
      marker.setAttribute('opacity', '0');
      animations.push(
        marker.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: pace === 'renewal' ? 120 : 160,
          delay: startDelayMs,
          easing: 'ease-out',
          fill: 'both',
        }),
      );
    }

    for (let i = 0; i < paths.length; i++) {
      const el = paths[i];
      const stroke = activeComposition.strokes[i];
      if (!el || !stroke || typeof el.animate !== 'function') continue;

      const dash = Number((stroke.pathLength + 0.05).toFixed(3));
      const isRadialFill = stroke.category === 'doodle' || stroke.category === 'accent';
      el.setAttribute('stroke-dasharray', String(dash));
      el.setAttribute('stroke-dashoffset', String(dash));
      if (isRadialFill) {
        el.setAttribute('opacity', '0');
      }

      const keyframes: Keyframe[] = isRadialFill
        ? [
            { strokeDashoffset: dash, opacity: 0 },
            { strokeDashoffset: 0, opacity: 1 },
          ]
        : [{ strokeDashoffset: dash }, { strokeDashoffset: 0 }];

      const scaledDelay = Math.round(stroke.delayMs * timeScale) + startDelayMs;
      const scaledDuration = Math.max(16, Math.round(stroke.durationMs * timeScale));

      const anim = el.animate(keyframes, {
        duration: scaledDuration,
        delay: scaledDelay,
        easing: isRadialFill ? 'cubic-bezier(0.16, 1, 0.3, 1)' : 'cubic-bezier(0.25, 0.1, 0.25, 1)',
        fill: 'both',
      });
      animations.push(anim);
    }

    void Promise.allSettled(animations.map((a) => a.finished)).then(() => {
      if (cancelled) return;
      completedUrlRef.current = activeComposition.url;
      clearStrokeAnim();
      for (const anim of animations) {
        anim.cancel();
      }
    });

    return () => {
      cancelled = true;
      if (freezeOnCancelRef.current) {
        // Freeze mid-stroke without flashing the full QR when pair_request shrinks the card.
        for (const anim of animations) {
          anim.pause();
        }
        return;
      }
      for (const anim of animations) {
        anim.cancel();
      }
      if (completedUrlRef.current === activeComposition.url) {
        clearStrokeAnim();
      }
    };
  }, [shouldAnimate, activeComposition, startDelayMs, pace]);

  if (!hasExternalComposition && url && failedUrl === url) return fallback ?? null;
  if (!url || !activeComposition) {
    return null;
  }

  const totalUnits = activeComposition.gridSize + activeComposition.quietZone * 2;
  const viewBox = `${-activeComposition.quietZone} ${-activeComposition.quietZone} ${totalUnits} ${totalUnits}`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={viewBox}
      width={size ?? '100%'}
      height={size}
      className={className}
      role="img"
      aria-label="Scan with your phone camera"
      focusable="false"
      data-doodle-qr-mode={activeComposition.mode}
      data-doodle-qr-version={activeComposition.version}
    >
      <rect
        x={-activeComposition.quietZone}
        y={-activeComposition.quietZone}
        width={totalUnits}
        height={totalUnits}
        fill="#ffffff"
      />

      {activeComposition.mode === 'fallback' && activeComposition.fallbackPathD ? (
        <path d={activeComposition.fallbackPathD} fill="#000000" shapeRendering="crispEdges" />
      ) : (
        <>
          <path
            d={activeComposition.finderPathD}
            fill="#000000"
            shapeRendering="crispEdges"
            data-doodle-qr-layer="finders"
            opacity={shouldAnimate ? 0 : 1}
          />

          {activeComposition.alignmentPathD && (
            <path
              d={activeComposition.alignmentPathD}
              fill="#000000"
              shapeRendering="crispEdges"
              data-doodle-qr-layer="alignments"
              opacity={shouldAnimate ? 0 : 1}
            />
          )}

          <g
            ref={handwritingRef}
            fill="none"
            stroke="#000000"
            strokeLinecap="round"
            strokeLinejoin="round"
            shapeRendering="geometricPrecision"
            data-doodle-qr-layer="handwriting"
          >
            {activeComposition.strokes.map((stroke) => {
              const dash = Number((stroke.pathLength + 0.05).toFixed(3));
              const radial = stroke.category === 'doodle' || stroke.category === 'accent';
              return (
                <path
                  key={stroke.id}
                  d={stroke.d}
                  strokeWidth={stroke.strokeWidth}
                  strokeDasharray={shouldAnimate ? dash : undefined}
                  strokeDashoffset={shouldAnimate ? dash : undefined}
                  opacity={shouldAnimate && radial ? 0 : 1}
                />
              );
            })}
          </g>
        </>
      )}
    </svg>
  );
});

DoodleQR.displayName = 'DoodleQR';
