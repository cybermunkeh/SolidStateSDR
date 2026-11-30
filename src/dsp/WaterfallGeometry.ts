export const WATERFALL_HISTORY_SECONDS = 20;
export const MAX_WATERFALL_BYTES = 32 * 1024 * 1024;

export interface WaterfallGeometry {
  bins: number;
  rows: number;
  historySeconds: number;
  textureBytes: number;
}

/**
 * Derives waterfall texture dimensions from the number of displayed bins,
 * not from the FFT transform size. This matters for real-input FFTs, where
 * only fftSize / 2 + 1 bins are unique.
 */
export function deriveWaterfallGeometry(binCount: number, linesPerSecond: number): WaterfallGeometry {
  const bins = Math.max(16, Math.round(binCount));
  const safeLineRate = Math.max(1, linesPerSecond);
  const requestedRows = Math.max(1, Math.round(safeLineRate * WATERFALL_HISTORY_SECONDS));
  const rows = Math.max(1, Math.min(requestedRows, Math.floor(MAX_WATERFALL_BYTES / bins)));
  return {
    bins,
    rows,
    historySeconds: rows / safeLineRate,
    textureBytes: bins * rows
  };
}
