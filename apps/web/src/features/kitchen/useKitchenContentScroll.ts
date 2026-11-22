'use client';

import { useEffect, type RefObject } from 'react';

/** Essential reading fallback only after a single full-screen ticket cannot fit. */
export function useKitchenContentScroll(ref: RefObject<HTMLDivElement | null>, enabled: boolean, readingKey: string) {
  useEffect(() => {
    const element = ref.current;
    if (!element || !enabled) return;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0;
    let previous = 0;
    let holdUntil = 0;
    let position = 0;
    let lastStep = 0;
    element.scrollTop = 0;
    const tick = (now: number) => {
      const elapsed = previous ? Math.min(now - previous, 100) : 0;
      if (!previous) holdUntil = now + 6000;
      previous = now;
      if (document.hidden) { holdUntil = now + 1000; }
      else if (now >= holdUntil) {
        const scale = parseFloat(getComputedStyle(element).fontSize) / 20;
        const max = Math.max(0, element.scrollHeight - element.clientHeight);
        if (position >= max && max > 0) {
          position = 0;
          element.scrollTop = 0;
          holdUntil = now + 6000;
        } else {
          // Reduced motion uses small instant reading steps, not smooth animation.
          if (reducedMotion.matches) {
            if (now - lastStep >= 2000) { position += 28 * scale; lastStep = now; }
          } else position += elapsed * 0.018 * scale;
          position = Math.min(position, max);
          element.scrollTop = position;
          if (max > 0 && position >= max) holdUntil = now + 6000;
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [ref, enabled, readingKey]);
}
