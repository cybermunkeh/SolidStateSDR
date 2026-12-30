import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { AudioSourceKind, FrequencyScale, ViewMode } from '../types';
import { frequencyToXNorm, xNormToFrequency } from '../utils/frequencyScale';
import { wheelDeltaPixels } from '../utils/frequencyZoom';
import { Canvas2DFallbackRenderer } from '../rendering/webgl/Canvas2DFallbackRenderer';
import { SpectrogramRenderer } from '../rendering/webgl/types';
import { WebGLSpectrogramRenderer } from '../rendering/webgl/WebGLSpectrogramRenderer';

interface SpectrogramCanvasProps {
  fftSize: number;
  binCount: number;
  source: AudioSourceKind;
  viewMode: ViewMode;
  frequencyScale: FrequencyScale;
  minDb: number;
  maxDb: number;
  sampleRate: number;
  centerFrequencyHz: number | null;
  paletteData: Uint8Array;
  zoomStart: number;
  zoomEnd: number;
  spectrumSplitRatio: number;
  waterfallLinesPerSecond: number;
  waterfallHistoryRows: number;
  waterfall3d: boolean;
  onZoomChange: (start: number, end: number) => void;
  onWheelZoom: (anchor: number, deltaPixels: number) => void;
  onSpectrumSplitRatioChange: (ratio: number) => void;
  onTuneFrequency: (frequencyHz: number) => void;
  onWaterfallHoverChange: (hovered: boolean) => void;
  onWaterfallSweepChange: (sweeping: boolean) => void;
  onWaterfall3dOrbit: (deltaX: number, deltaY: number, pan: boolean) => void;
  onWaterfall3dZoom: (delta: number) => void;
  onWaterfall3dReset: () => void;
  onCursorXNormChange: (xNorm: number | null) => void;
  onRendererReady: (renderer: SpectrogramRenderer | null) => void;
  children?: ReactNode;
}

function formatFrequencyLabel(freqHz: number): string {
  if (freqHz >= 1_000_000) {
    return `${(freqHz / 1_000_000).toFixed(2)}M`;
  }
  if (freqHz >= 1000) {
    return `${(freqHz / 1000).toFixed(freqHz >= 10000 ? 0 : 1)}k`;
  }
  return `${Math.round(freqHz)}`;
}

function formatTunedFrequencyLabel(freqHz: number): string {
  return `${(freqHz / 1_000_000).toFixed(3)} MHz`;
}

function formatWaterfallAge(seconds: number): string {
  if (seconds < 1) return `${Math.round(seconds * 1000)} ms`;
  if (seconds < 10) return `${seconds.toFixed(1)} s`;
  return `${Math.round(seconds)} s`;
}

export function SpectrogramCanvas(props: SpectrogramCanvasProps): JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const renderCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<SpectrogramRenderer | null>(null);
  const panAnchorRef = useRef<{
    clientX: number;
    start: number;
    end: number;
    sweep: boolean;
    centerFrequencyHz: number | null;
    sampleRate: number;
  } | null>(null);
  const terrainAnchorRef = useRef<{ clientX: number; clientY: number; pan: boolean } | null>(null);
  const pendingTuneRef = useRef<number | null>(null);
  const tuneFrameRef = useRef<number | null>(null);

  const [mouseX, setMouseX] = useState<number | null>(null);
  const [panning, setPanning] = useState(false);

  const flushPendingTune = useCallback((): void => {
    if (tuneFrameRef.current !== null) {
      window.cancelAnimationFrame(tuneFrameRef.current);
      tuneFrameRef.current = null;
    }
    const frequencyHz = pendingTuneRef.current;
    pendingTuneRef.current = null;
    if (frequencyHz !== null) props.onTuneFrequency(frequencyHz);
  }, [props]);

  const scheduleTune = useCallback((frequencyHz: number): void => {
    pendingTuneRef.current = frequencyHz;
    if (tuneFrameRef.current !== null) return;
    tuneFrameRef.current = window.requestAnimationFrame(() => {
      tuneFrameRef.current = null;
      const nextFrequency = pendingTuneRef.current;
      pendingTuneRef.current = null;
      if (nextFrequency !== null) props.onTuneFrequency(nextFrequency);
    });
  }, [props]);

  useEffect(() => () => {
    if (tuneFrameRef.current !== null) window.cancelAnimationFrame(tuneFrameRef.current);
  }, []);

  const drawOverlay = useCallback(() => {
    const overlay = overlayCanvasRef.current;
    if (!overlay) {
      return;
    }

    const ctx = overlay.getContext('2d');
    if (!ctx) {
      return;
    }

    const dpr = window.devicePixelRatio || 1;
    const width = overlay.width / dpr;
    const height = overlay.height / dpr;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    // A terrain has its own perspective and time axis. Reusing the flat
    // waterfall rulers here would put false coordinates over the 3D signal.
    if (props.waterfall3d) {
      ctx.fillStyle = 'rgba(203, 231, 242, 0.76)';
      ctx.font = '11px Segoe UI, sans-serif';
      ctx.fillText('3D terrain  ·  Drag rotate / tilt  ·  Shift + drag pan  ·  Wheel zoom  ·  Double-click reset', 12, 20);
      return;
    }

    const hasSpectrum = props.viewMode !== 'waterfall';
    const hasWaterfall = props.viewMode !== 'spectrum';

    const spectrumHeight = props.viewMode === 'split'
      ? Math.floor(height * props.spectrumSplitRatio)
      : hasSpectrum ? height : 0;
    const waterfallTop = props.viewMode === 'split' ? spectrumHeight : 0;
    const waterfallAxisTop = waterfallTop + 14;
    const waterfallAxisBottom = height - 6;

    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(110, 140, 184, 0.24)';
    ctx.fillStyle = 'rgba(194, 211, 236, 0.88)';
    ctx.font = '11px Segoe UI, sans-serif';

    const nyquist = Math.max(1, props.sampleRate * 0.5);

    const tickFrequencies: number[] = [];
    if (props.centerFrequencyHz !== null) {
      const segments = 8;
      const fullStart = props.centerFrequencyHz - nyquist;
      const start = fullStart + props.zoomStart * props.sampleRate;
      const visibleBandwidth = (props.zoomEnd - props.zoomStart) * props.sampleRate;
      for (let i = 0; i <= segments; i += 1) {
        tickFrequencies.push(start + (visibleBandwidth / segments) * i);
      }
    } else if (props.frequencyScale === 'linear') {
      const segments = 8;
      for (let i = 0; i <= segments; i += 1) {
        tickFrequencies.push(nyquist * (props.zoomStart + (props.zoomEnd-props.zoomStart)*i/segments));
      }
    } else {
      const candidates = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000];
      candidates.forEach((freq) => {
        if (freq <= nyquist && freq >= nyquist * props.zoomStart && freq <= nyquist * props.zoomEnd) {
          tickFrequencies.push(freq);
        }
      });
      if (tickFrequencies.length === 0 || tickFrequencies[tickFrequencies.length - 1] < nyquist * 0.9) {
        tickFrequencies.push(nyquist * props.zoomEnd);
      }
    }

    tickFrequencies.forEach((freq) => {
      const xNorm = props.centerFrequencyHz !== null
        ? ((freq - (props.centerFrequencyHz - nyquist)) / props.sampleRate - props.zoomStart) / (props.zoomEnd - props.zoomStart)
        : frequencyToXNorm((freq - nyquist * props.zoomStart)/(props.zoomEnd-props.zoomStart), nyquist, props.frequencyScale);
      const x = xNorm * width;
      const isTunedCenter = props.centerFrequencyHz !== null && Math.abs(freq - props.centerFrequencyHz) < 1;

      // Frequency ticks deliberately live only in the ruler gutters. Lines
      // through RF pixels are visually indistinguishable from persistent
      // signals, especially in a dense waterfall.
      // The tuned frequency remains visible at both ruler edges.
      const label = isTunedCenter ? `VFO ${formatTunedFrequencyLabel(freq)}` : formatFrequencyLabel(freq);
      const labelWidth = ctx.measureText(label).width;
      const labelX = Math.max(4, Math.min(width - labelWidth - 4, x + 4));

      // In waterfall views the scale is deliberately duplicated at the
      // beginning and end of the history so the receive range stays readable
      // even when the waterfall has been scrolled far away from the spectrum.
      if (hasWaterfall) {
        if (isTunedCenter) {
          const tunedLabelX = Math.max(4, Math.min(width - labelWidth - 4, x - labelWidth / 2));
          // Deliberately use the ruler gutter: this makes the tuned value
          // unmistakable without painting over any waterfall samples.
          ctx.fillStyle = 'rgba(5, 35, 42, 0.97)';
          ctx.fillRect(tunedLabelX - 6, waterfallAxisTop - 15, labelWidth + 12, 19);
          ctx.strokeStyle = 'rgba(94, 231, 195, 0.88)';
          ctx.strokeRect(tunedLabelX - 5.5, waterfallAxisTop - 14.5, labelWidth + 11, 18);
          ctx.fillStyle = 'rgba(187, 255, 249, 1)';
          ctx.font = '700 11px "JetBrains Mono", "Cascadia Code", Consolas, monospace';
          ctx.fillText(label, tunedLabelX, waterfallAxisTop - 1);

          ctx.fillStyle = 'rgba(5, 35, 42, 0.97)';
          ctx.fillRect(tunedLabelX - 6, waterfallAxisBottom - 17, labelWidth + 12, 19);
          ctx.strokeStyle = 'rgba(94, 231, 195, 0.62)';
          ctx.strokeRect(tunedLabelX - 5.5, waterfallAxisBottom - 16.5, labelWidth + 11, 18);
          ctx.fillStyle = 'rgba(187, 255, 249, 1)';
          ctx.fillText(label, tunedLabelX, waterfallAxisBottom - 3);
          ctx.font = '11px Segoe UI, sans-serif';
        } else {
          ctx.fillStyle = 'rgba(3, 12, 17, 0.74)';
          ctx.fillRect(labelX - 3, waterfallAxisTop - 11, labelWidth + 6, 14);
          ctx.fillRect(labelX - 3, waterfallAxisBottom - 11, labelWidth + 6, 14);
          ctx.fillStyle = 'rgba(194, 211, 236, 0.92)';
          ctx.fillText(label, labelX, waterfallAxisTop);
          ctx.fillText(label, labelX, waterfallAxisBottom);
        }
      } else {
        ctx.fillText(label, labelX, height - 6);
      }
    });

    if (hasWaterfall && props.centerFrequencyHz !== null) {
      const visibleWidth = Math.max(1e-9, props.zoomEnd - props.zoomStart);
      const tunedXNorm = (0.5 - props.zoomStart) / visibleWidth;
      if (tunedXNorm >= 0 && tunedXNorm <= 1) {
        const tunedX = Math.min(width - 6, Math.max(6, tunedXNorm * width));
        const markerHalfWidth = 5;
        const markerDepth = 7;

        ctx.save();
        ctx.lineWidth = 1.25;
        ctx.fillStyle = 'rgba(94, 231, 195, 0.96)';
        ctx.strokeStyle = 'rgba(3, 20, 25, 0.95)';

        // Two compact edge markers identify the tuned frequency without a
        // vertical line obscuring signal pixels throughout the waterfall.
        ctx.beginPath();
        ctx.moveTo(tunedX - markerHalfWidth, waterfallTop + 1);
        ctx.lineTo(tunedX + markerHalfWidth, waterfallTop + 1);
        ctx.lineTo(tunedX, waterfallTop + markerDepth);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(tunedX - markerHalfWidth, height - 1);
        ctx.lineTo(tunedX + markerHalfWidth, height - 1);
        ctx.lineTo(tunedX, height - markerDepth);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }

    // The highlighted VFO ruler temporarily changes the canvas stroke color.
    // Restore the neutral grid color before drawing the spectrum grid.
    ctx.strokeStyle = 'rgba(110, 140, 184, 0.24)';

    if (hasSpectrum && spectrumHeight > 0) {
      const dbRange = Math.max(1, props.maxDb - props.minDb);
      const dbStep = dbRange > 80 ? 20 : dbRange > 50 ? 10 : 6;

      for (let db = props.maxDb; db >= props.minDb; db -= dbStep) {
        const ratio = (db - props.minDb) / dbRange;
        const y = spectrumHeight - ratio * spectrumHeight;

        ctx.beginPath();
        ctx.moveTo(0, y + 0.5);
        ctx.lineTo(width, y + 0.5);
        ctx.stroke();

        ctx.fillText(`${Math.round(db)}`, 6, y - 3);
      }
    }

    if (hasWaterfall) {
      const waterfallHeight = Math.max(1, height - waterfallTop);
      const historySeconds = props.waterfallHistoryRows / Math.max(1, props.waterfallLinesPerSecond);
      const timeTicks = [0, 0.25, 0.5, 0.75, 1];

      ctx.save();
      ctx.font = '10px "JetBrains Mono", "Cascadia Code", Consolas, monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      timeTicks.forEach((ratio) => {
        const y = waterfallTop + ratio * Math.max(0, waterfallHeight - 1);
        const label = formatWaterfallAge(historySeconds * ratio);
        const labelWidth = ctx.measureText(label).width;

        // Only short edge ticks are drawn. Full-width horizontal grid lines
        // would be visually indistinguishable from broadband RF events.
        ctx.strokeStyle = 'rgba(155, 179, 209, 0.42)';
        ctx.beginPath();
        ctx.moveTo(width - 7, y + 0.5);
        ctx.lineTo(width, y + 0.5);
        ctx.stroke();

        ctx.fillStyle = 'rgba(3, 12, 17, 0.76)';
        ctx.fillRect(width - labelWidth - 14, y - 7, labelWidth + 10, 14);
        ctx.fillStyle = 'rgba(198, 216, 238, 0.9)';
        ctx.fillText(label, width - 9, y);
      });
      ctx.restore();
    }

    if (props.viewMode === 'split') {
      ctx.strokeStyle = 'rgba(140, 166, 205, 0.38)';
      ctx.beginPath();
      ctx.moveTo(0, waterfallTop + 0.5);
      ctx.lineTo(width, waterfallTop + 0.5);
      ctx.stroke();
    }

    if (mouseX !== null) {
      const x = mouseX * width;
      if (hasWaterfall && props.viewMode === 'split') {
        ctx.fillStyle = 'rgba(195, 213, 236, 0.82)';
        ctx.fillText('WF', x + 6, waterfallTop + 14);
      }
    }
  }, [mouseX, props.centerFrequencyHz, props.frequencyScale, props.maxDb, props.minDb, props.sampleRate, props.source, props.spectrumSplitRatio, props.viewMode, props.waterfallHistoryRows, props.waterfallLinesPerSecond, props.zoomEnd, props.zoomStart]);

  useEffect(() => {
    const canvas = renderCanvasRef.current;
    if (!canvas) {
      return;
    }

    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance'
    });

    const renderer = gl
      ? new WebGLSpectrogramRenderer(canvas, gl, props.paletteData)
      : new Canvas2DFallbackRenderer(canvas, props.paletteData);

    rendererRef.current = renderer;
    props.onRendererReady(renderer);

    return () => {
      renderer.dispose();
      rendererRef.current = null;
      props.onRendererReady(null);
    };
  }, []);

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer) {
      return;
    }

    renderer.setGeometry(props.fftSize, props.binCount);
    renderer.clearWaterfall();
  }, [props.binCount, props.fftSize]);

  useEffect(() => {
    rendererRef.current?.setPalette(props.paletteData);
  }, [props.paletteData]);

  useEffect(() => {
    const container = containerRef.current;
    const renderCanvas = renderCanvasRef.current;
    const overlayCanvas = overlayCanvasRef.current;
    const renderer = rendererRef.current;

    if (!container || !renderCanvas || !overlayCanvas || !renderer) {
      return;
    }

    const resize = (): void => {
      const rect = container.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;

      renderer.resize(rect.width, rect.height, dpr);

      overlayCanvas.width = Math.max(1, Math.round(rect.width * dpr));
      overlayCanvas.height = Math.max(1, Math.round(rect.height * dpr));
      overlayCanvas.style.width = `${rect.width}px`;
      overlayCanvas.style.height = `${rect.height}px`;

      drawOverlay();
    };

    const observer = new ResizeObserver(resize);
    observer.observe(container);
    resize();

    return () => {
      observer.disconnect();
    };
  }, [drawOverlay]);

  useEffect(() => {
    drawOverlay();
  }, [drawOverlay]);

  const handleMouseMove = (event: React.MouseEvent<HTMLCanvasElement>): void => {
    if (props.waterfall3d) {
      props.onWaterfallHoverChange(true);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - rect.left) / Math.max(1, rect.width);
    const xNorm = Math.min(1, Math.max(0, x));
    setMouseX(xNorm);

    const nyquist = Math.max(1, props.sampleRate * 0.5);
    const mappedFrequencyNorm = props.frequencyScale === 'linear'
      ? xNorm
      : xNormToFrequency(xNorm, nyquist, props.frequencyScale) / nyquist;
    props.onCursorXNormChange(
      props.zoomStart + mappedFrequencyNorm * (props.zoomEnd - props.zoomStart)
    );

    const waterfallTop = props.viewMode === 'split' ? rect.height * props.spectrumSplitRatio : 0;
    props.onWaterfallHoverChange(
      props.viewMode === 'waterfall'
        || (props.viewMode === 'split' && event.clientY - rect.top >= waterfallTop)
    );
  };

  const handleWheel = (event: React.WheelEvent<HTMLCanvasElement>): void => {
    if (event.ctrlKey || event.deltaY === 0 || Math.abs(event.deltaX) > Math.abs(event.deltaY)
        || panAnchorRef.current || terrainAnchorRef.current) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const delta = wheelDeltaPixels(event.deltaY, event.deltaMode, rect.height);
    if (props.waterfall3d) {
      props.onWaterfall3dZoom(delta);
      return;
    }
    const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width)));
    const nyquist = Math.max(1, props.sampleRate * 0.5);
    props.onWheelZoom(props.frequencyScale === 'linear' ? x : xNormToFrequency(x, nyquist, props.frequencyScale) / nyquist, delta);
  };

  const handleMouseLeave = (): void => {
    if (panning) return;
    setMouseX(null);
    props.onCursorXNormChange(null);
    props.onWaterfallHoverChange(false);
  };

  const handlePanPointerDown = (event: PointerEvent<HTMLCanvasElement>): void => {
    if (event.button !== 0) return;

    if (props.waterfall3d) {
      terrainAnchorRef.current = { clientX: event.clientX, clientY: event.clientY, pan: event.shiftKey };
      setPanning(true);
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }

    const rect = event.currentTarget.getBoundingClientRect();
    const waterfallTop = props.viewMode === 'split' ? rect.height * props.spectrumSplitRatio : 0;
    const isWaterfall = props.viewMode === 'waterfall'
      || (props.viewMode === 'split' && event.clientY - rect.top >= waterfallTop);
    const canPanZoom = isWaterfall && props.zoomEnd - props.zoomStart < 0.999;
    const canSweep = !canPanZoom
      && isWaterfall
      && props.source === 'rsp1'
      && props.centerFrequencyHz !== null
      && props.sampleRate > 0;

    props.onWaterfallHoverChange(isWaterfall);

    if (!canSweep && !canPanZoom) return;

    panAnchorRef.current = {
      clientX: event.clientX,
      start: props.zoomStart,
      end: props.zoomEnd,
      sweep: canSweep,
      centerFrequencyHz: props.centerFrequencyHz,
      sampleRate: props.sampleRate
    };
    setPanning(true);
    // A zoomed waterfall pans within its original full-band range. At full
    // width, the same gesture continues to sweep the RSP1 receiver.
    if (canSweep) props.onWaterfallSweepChange(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePanPointerMove = (event: PointerEvent<HTMLCanvasElement>): void => {
    const terrainAnchor = terrainAnchorRef.current;
    if (terrainAnchor) {
      props.onWaterfall3dOrbit(event.clientX - terrainAnchor.clientX, event.clientY - terrainAnchor.clientY, terrainAnchor.pan);
      terrainAnchor.clientX = event.clientX;
      terrainAnchor.clientY = event.clientY;
      return;
    }
    const anchor = panAnchorRef.current;
    if (!anchor) return;
    const width = anchor.end - anchor.start;
    const rect = event.currentTarget.getBoundingClientRect();
    if (anchor.sweep && anchor.centerFrequencyHz !== null) {
      // Dragging the view right pulls the tuned band down, so the spectrum
      // follows the pointer like a conventional SDR/WebSDR pan control.
      const visibleBandwidthHz = (anchor.end - anchor.start) * anchor.sampleRate;
      const deltaHz = ((anchor.clientX - event.clientX) / Math.max(1, rect.width)) * visibleBandwidthHz;
      scheduleTune(Math.round(anchor.centerFrequencyHz + deltaHz));
      return;
    }

    const delta = ((anchor.clientX - event.clientX) / Math.max(1, rect.width)) * width;
    const start = Math.min(1 - width, Math.max(0, anchor.start + delta));
    props.onZoomChange(start, start + width);
  };

  const stopPanning = (event: PointerEvent<HTMLCanvasElement>): void => {
    if (terrainAnchorRef.current) {
      terrainAnchorRef.current = null;
      setPanning(false);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      return;
    }
    flushPendingTune();
    if (panAnchorRef.current?.sweep) props.onWaterfallSweepChange(false);
    panAnchorRef.current = null;
    setPanning(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const updateSplitRatio = (event: PointerEvent<HTMLDivElement>): void => {
    const container = containerRef.current;
    if (!container) return;

    const rect = container.getBoundingClientRect();
    // Keep both panes useful even when the receiver is operated in a compact
    // window. The central control strip remains attached to the split.
    const ratio = (event.clientY - rect.top) / Math.max(1, rect.height);
    props.onSpectrumSplitRatioChange(Math.min(0.72, Math.max(0.14, ratio)));
  };

  const startSplitResize = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    updateSplitRatio(event);
  };

  const stopSplitResize = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const handleSplitResizeKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const delta = event.key === 'ArrowUp' ? -0.02 : event.key === 'ArrowDown' ? 0.02 : 0;
    if (delta === 0) return;
    event.preventDefault();
    props.onSpectrumSplitRatioChange(Math.min(0.72, Math.max(0.14, props.spectrumSplitRatio + delta)));
  };

  return (
    <div ref={containerRef} className="canvas-container">
      <canvas ref={renderCanvasRef} className="render-canvas" />
      <canvas
        ref={overlayCanvasRef}
        className={`overlay-canvas ${panning ? 'is-panning' : ''}`}
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
        onWheel={handleWheel}
        onPointerDown={handlePanPointerDown}
        onPointerMove={handlePanPointerMove}
        onPointerUp={stopPanning}
        onPointerCancel={stopPanning}
        onDoubleClick={() => props.waterfall3d ? props.onWaterfall3dReset() : props.onZoomChange(0, 1)}
        title={props.waterfall3d ? 'Drag: rotate / tilt · Shift + drag: pan · Wheel: zoom · Double-click: reset 3D view' : 'Drag waterfall: pan when zoomed · Scroll vertically: zoom at pointer · Double-click: reset zoom'}
      />
      {props.viewMode === 'split' && (
        <div
          className="split-resizer"
          role="separator"
          aria-label="Resize spectrum and waterfall"
          aria-orientation="horizontal"
          aria-valuemin={14}
          aria-valuemax={72}
          aria-valuenow={Math.round(props.spectrumSplitRatio * 100)}
          tabIndex={0}
          style={{ top: `${props.spectrumSplitRatio * 100}%` }}
          onPointerDown={startSplitResize}
          onPointerMove={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) updateSplitRatio(event);
          }}
          onPointerUp={stopSplitResize}
          onPointerCancel={stopSplitResize}
          onKeyDown={handleSplitResizeKeyDown}
          title="Hold and drag to resize spectrum and waterfall"
        />
      )}
      {props.children}
    </div>
  );
}
