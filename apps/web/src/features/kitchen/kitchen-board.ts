export interface KitchenBoardGeometry {
  columns: number;
  rows: number;
  capacity: number;
  cardWidth: number;
  cardHeight: number;
  gap: number;
}

const arrangements = [
  [0, 0], [1, 1], [2, 1], [3, 1], [2, 2], [3, 2], [3, 2],
  [4, 2], [4, 2], [3, 3], [4, 3], [4, 3], [4, 3],
] as const;

/** Presentation geometry only. The server's FIFO order and operational states remain authoritative. */
export function kitchenBoardGeometry(count: number, width: number, height: number, scale = 1): KitchenBoardGeometry {
  if (!Number.isInteger(count) || count < 0 || count > 10000 ||
    ![width, height, scale].every(value => Number.isFinite(value) && value > 0) || scale > 2) {
    throw new Error('Geometria de pantalla o cantidad de comandas fuera del limite seguro.');
  }
  const gap = 12 * scale;
  if (!count) return { columns: 0, rows: 0, capacity: 0, cardWidth: 0, cardHeight: 0, gap };
  const maxColumns = Math.min(12, Math.floor((width + gap) / (320 * scale + gap)));
  const maxRows = Math.min(12, Math.floor((height + gap) / (260 * scale + gap)));
  if (maxColumns < 1 || maxRows < 1) throw new Error('Pantalla demasiado pequena para una comanda legible.');
  const capacity = Math.min(count, 12, maxColumns * maxRows);
  const preferred = arrangements[capacity]!;
  let columns: number = preferred[0];
  let rows: number = preferred[1];
  if (columns > maxColumns || rows > maxRows) {
    const candidates: Array<{ columns: number; rows: number; score: number }> = [];
    for (let cols = 1; cols <= maxColumns; cols++) {
      const neededRows = Math.ceil(capacity / cols);
      if (neededRows <= maxRows) candidates.push({ columns: cols, rows: neededRows,
        score: (cols * neededRows - capacity) * 100 + Math.abs(cols - preferred[0]) });
    }
    candidates.sort((a, b) => a.score - b.score || b.columns - a.columns);
    ({ columns, rows } = candidates[0]!);
  }
  return { columns, rows, capacity, gap,
    cardWidth: (width - (columns - 1) * gap) / columns,
    cardHeight: (height - (rows - 1) * gap) / rows };
}
