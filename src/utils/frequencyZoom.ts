export function wheelDeltaPixels(delta: number, mode: number, viewportHeight: number): number {
  const scale = mode === 1 ? 16 : mode === 2 ? Math.max(1, viewportHeight) : 1;
  return Math.max(-240, Math.min(240, delta * scale));
}

export function zoomFrequencyRange(range: [number, number], anchor: number, deltaPixels: number): [number, number] {
  if (!Number.isFinite(anchor) || !Number.isFinite(deltaPixels) || deltaPixels === 0) return range;
  const width = range[1] - range[0];
  const ratio = Math.max(0, Math.min(1, anchor));
  const next = Math.max(1 / 64, Math.min(1, width * Math.exp(deltaPixels * 0.003)));
  if (next === width) return range;
  const start = Math.max(0, Math.min(1 - next, range[0] + (width - next) * ratio));
  return [start, start + next];
}
