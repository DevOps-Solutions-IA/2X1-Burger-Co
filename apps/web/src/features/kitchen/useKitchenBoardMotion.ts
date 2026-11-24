'use client';

import { useLayoutEffect, useRef, type RefObject } from 'react';

type Position = { left: number; top: number };

export function kitchenBoardMoves(before: ReadonlyMap<string, Position>, after: ReadonlyMap<string, Position>) {
  return [...after].flatMap(([id, position]) => {
    const prior = before.get(id);
    if (!prior) return [{ id, x: 0, y: 20, entering: true }];
    const x = prior.left - position.left;
    const y = prior.top - position.top;
    return x || y ? [{ id, x, y, entering: false }] : [];
  });
}

/** FLIP only on queue identity changes. Snapshots, clocks and content parts never pulse the board. */
export function useKitchenBoardMotion(ref: RefObject<HTMLOListElement | null>, ids: readonly string[]) {
  const previous = useRef(new Map<string, Position>());
  const previousIds = useRef('');
  const active = useRef<Animation[]>([]);
  const signature = ids.join('\u0000');

  useLayoutEffect(() => {
    const board = ref.current;
    if (!board) return;
    const changed = signature !== previousIds.current;
    if (changed) { for (const animation of active.current) animation.cancel(); active.current = []; }
    const elements = new Map(Array.from(board.querySelectorAll<HTMLElement>('[data-order-id]'))
      .map(element => [element.dataset.orderId!, element]));
    const positions = new Map([...elements].map(([id, element]) =>
      [id, { left: element.offsetLeft, top: element.offsetTop }] as const));
    if (changed && previous.current.size && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      for (const move of kitchenBoardMoves(previous.current, positions)) {
        const element = elements.get(move.id)!;
        if (typeof element.animate !== 'function') continue;
        active.current.push(element.animate([
          { transform: `translate(${move.x}px, ${move.y}px)`, opacity: move.entering ? 0 : 1 },
          { transform: 'translate(0, 0)', opacity: 1 },
        ], { duration: 260, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }));
      }
    }
    previous.current = positions;
    previousIds.current = signature;
  });

  useLayoutEffect(() => () => {
    for (const animation of active.current) animation.cancel();
    active.current = [];
  }, []);
}
