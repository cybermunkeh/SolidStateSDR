import fullscreenVertexSource from '../../shaders/fullscreen.vert.glsl?raw';
import spectrumFragmentSource from '../../shaders/spectrum.frag.glsl?raw';
import waterfallFragmentSource from '../../shaders/waterfall.frag.glsl?raw';
import waterfallTerrainVertexSource from '../../shaders/waterfallTerrain.vert.glsl?raw';
import waterfallTerrainFragmentSource from '../../shaders/waterfallTerrain.frag.glsl?raw';
import {
  createFullscreenVao,
  createPaletteTexture,
  createProgram,
  createR8Texture
} from './GLUtils';
import {
  RenderFrameOptions,
  SpectrogramRenderer,
  WaterfallRowMetadata,
  WaterfallTimelineStatus
} from './types';
import { deriveWaterfallGeometry } from '../../dsp/WaterfallGeometry';

const DEFAULT_WATERFALL_LINES_PER_SECOND = 40;

interface SpectrumUniforms {
  spectrum: WebGLUniformLocation;
  peak: WebGLUniformLocation;
  palette: WebGLUniformLocation;
  logScale: WebGLUniformLocation;
  showPeaks: WebGLUniformLocation;
  logMinNorm: WebGLUniformLocation;
  zoomRange: WebGLUniformLocation;
}

interface WaterfallUniforms {
  waterfall: WebGLUniformLocation;
  gapMask: WebGLUniformLocation;
  palette: WebGLUniformLocation;
  writeRow: WebGLUniformLocation;
  rows: WebGLUniformLocation;
  visibleRows: WebGLUniformLocation;
  validRows: WebGLUniformLocation;
  persistence: WebGLUniformLocation;
  blackPoint: WebGLUniformLocation;
  whitePoint: WebGLUniformLocation;
  gamma: WebGLUniformLocation;
  logScale: WebGLUniformLocation;
  logMinNorm: WebGLUniformLocation;
  zoomRange: WebGLUniformLocation;
}

interface TerrainUniforms {
  waterfall: WebGLUniformLocation;
  gapMask: WebGLUniformLocation;
  palette: WebGLUniformLocation;
  writeRow: WebGLUniformLocation;
  rows: WebGLUniformLocation;
  visibleRows: WebGLUniformLocation;
  validRows: WebGLUniformLocation;
  persistence: WebGLUniformLocation;
  blackPoint: WebGLUniformLocation;
  whitePoint: WebGLUniformLocation;
  gamma: WebGLUniformLocation;
  logScale: WebGLUniformLocation;
  logMinNorm: WebGLUniformLocation;
  zoomRange: WebGLUniformLocation;
  cameraYaw: WebGLUniformLocation;
  cameraPitch: WebGLUniformLocation;
  cameraZoom: WebGLUniformLocation;
  cameraPanX: WebGLUniformLocation;
  heightScale: WebGLUniformLocation;
  timeScale: WebGLUniformLocation;
}

const TERRAIN_COLUMNS = 512;
const TERRAIN_ROWS = 192;

function createTerrainMesh(gl: WebGL2RenderingContext): { vao: WebGLVertexArrayObject; vertexBuffer: WebGLBuffer; indexBuffer: WebGLBuffer; indexCount: number } {
  const vertexCount = TERRAIN_COLUMNS * TERRAIN_ROWS;
  const vertices = new Float32Array(vertexCount * 2);
  let vertex = 0;
  for (let row = 0; row < TERRAIN_ROWS; row += 1) {
    const age = row / (TERRAIN_ROWS - 1);
    for (let column = 0; column < TERRAIN_COLUMNS; column += 1) {
      vertices[vertex++] = column / (TERRAIN_COLUMNS - 1);
      vertices[vertex++] = age;
    }
  }

  const indices = new Uint32Array((TERRAIN_COLUMNS - 1) * (TERRAIN_ROWS - 1) * 6);
  let index = 0;
  for (let row = 0; row < TERRAIN_ROWS - 1; row += 1) {
    for (let column = 0; column < TERRAIN_COLUMNS - 1; column += 1) {
      const topLeft = row * TERRAIN_COLUMNS + column;
      const topRight = topLeft + 1;
      const bottomLeft = topLeft + TERRAIN_COLUMNS;
      const bottomRight = bottomLeft + 1;
      indices[index++] = topLeft;
      indices[index++] = bottomLeft;
      indices[index++] = topRight;
      indices[index++] = topRight;
      indices[index++] = bottomLeft;
      indices[index++] = bottomRight;
    }
  }

  const vao = gl.createVertexArray();
  const vertexBuffer = gl.createBuffer();
  const indexBuffer = gl.createBuffer();
  if (!vao || !vertexBuffer || !indexBuffer) throw new Error('Failed to allocate 3D waterfall terrain geometry.');
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  gl.bindBuffer(gl.ARRAY_BUFFER, null);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
  return { vao, vertexBuffer, indexBuffer, indexCount: indices.length };
}

function requireUniform(
  gl: WebGL2RenderingContext,
  program: WebGLProgram,
  name: string
): WebGLUniformLocation {
  const location = gl.getUniformLocation(program, name);
  if (location === null) {
    throw new Error(`Missing uniform: ${name}`);
  }
  return location;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export class WebGLSpectrogramRenderer implements SpectrogramRenderer {
  readonly isWebGL = true;

  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;

  private readonly spectrumProgram: WebGLProgram;
  private readonly waterfallProgram: WebGLProgram;
  private readonly spectrumUniforms: SpectrumUniforms;
  private readonly waterfallUniforms: WaterfallUniforms;
  private terrainProgram: WebGLProgram | null = null;
  private terrainUniforms: TerrainUniforms | null = null;
  private terrainVao: WebGLVertexArrayObject | null = null;
  private terrainVertexBuffer: WebGLBuffer | null = null;
  private terrainIndexBuffer: WebGLBuffer | null = null;
  private terrainIndexCount = 0;

  private readonly vao: WebGLVertexArrayObject;

  private fftSize = 1024;
  private textureLimit = 0;

  // Preserve narrow peaks across the entire span on GPUs with small textures.
  private fit<T extends Uint8Array | Float32Array>(data:T, scratch:Uint8Array): T | Uint8Array {
    if(data.length <= this.bins) return data;
    let start=0;
    for(let i=0;i<this.bins;i++){
      const end=Math.floor((i+1)*data.length/this.bins);
      let max=0;
      while(start<end) max=Math.max(max,data[start++]);
      scratch[i]=data instanceof Float32Array ? Math.round(clamp01(max)*255) : max;
    }
    return scratch;
  }
  private linesPerSecond = DEFAULT_WATERFALL_LINES_PER_SECOND;
  private bins = deriveWaterfallGeometry(this.fftSize, this.linesPerSecond).bins;
  private waterfallRows = deriveWaterfallGeometry(this.fftSize, this.linesPerSecond).rows;
  private writeRow = 0;
  private validWaterfallRows = 0;
  private gapWaterfallRows = 0;
  private newestEndSample: number | null = null;
  private newestSampleRate: number | null = null;

  private spectrumTexture: WebGLTexture;
  private peakTexture: WebGLTexture;
  private waterfallTexture: WebGLTexture;
  private waterfallGapTexture: WebGLTexture;
  private paletteTexture: WebGLTexture;

  private spectrumUpload = new Uint8Array(this.bins);
  private peakUpload = new Uint8Array(this.bins);
  private rowUpload = new Uint8Array(this.bins);
  private readonly gapRowUpload = new Uint8Array(1);
  private gapFlags = new Uint8Array(this.waterfallRows);

  constructor(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext, initialPalette: Uint8Array) {
    this.canvas = canvas;
    this.gl = gl;

    this.spectrumProgram = createProgram(gl, fullscreenVertexSource, spectrumFragmentSource);
    this.waterfallProgram = createProgram(gl, fullscreenVertexSource, waterfallFragmentSource);

    this.spectrumUniforms = {
      spectrum: requireUniform(gl, this.spectrumProgram, 'uSpectrum'),
      peak: requireUniform(gl, this.spectrumProgram, 'uPeak'),
      palette: requireUniform(gl, this.spectrumProgram, 'uPalette'),
      logScale: requireUniform(gl, this.spectrumProgram, 'uLogScale'),
      showPeaks: requireUniform(gl, this.spectrumProgram, 'uShowPeaks'),
      logMinNorm: requireUniform(gl, this.spectrumProgram, 'uLogMinNorm'),
      zoomRange: requireUniform(gl, this.spectrumProgram, 'uZoomRange')
    };

    this.waterfallUniforms = {
      waterfall: requireUniform(gl, this.waterfallProgram, 'uWaterfall'),
      gapMask: requireUniform(gl, this.waterfallProgram, 'uGapMask'),
      palette: requireUniform(gl, this.waterfallProgram, 'uPalette'),
      writeRow: requireUniform(gl, this.waterfallProgram, 'uWriteRow'),
      rows: requireUniform(gl, this.waterfallProgram, 'uRows'),
      visibleRows: requireUniform(gl, this.waterfallProgram, 'uVisibleRows'),
      validRows: requireUniform(gl, this.waterfallProgram, 'uValidRows'),
      persistence: requireUniform(gl, this.waterfallProgram, 'uPersistence'),
      blackPoint: requireUniform(gl, this.waterfallProgram, 'uBlackPoint'),
      whitePoint: requireUniform(gl, this.waterfallProgram, 'uWhitePoint'),
      gamma: requireUniform(gl, this.waterfallProgram, 'uGamma'),
      logScale: requireUniform(gl, this.waterfallProgram, 'uLogScale'),
      logMinNorm: requireUniform(gl, this.waterfallProgram, 'uLogMinNorm'),
      zoomRange: requireUniform(gl, this.waterfallProgram, 'uZoomRange')
    };
    this.vao = createFullscreenVao(gl);

    this.spectrumTexture = createR8Texture(gl, this.bins, 1, gl.NEAREST);
    this.peakTexture = createR8Texture(gl, this.bins, 1, gl.NEAREST);
    // Nearest filtering prevents interpolation between different time rows.
    // Horizontal interpolation is performed explicitly in the fragment shader.
    this.waterfallTexture = createR8Texture(gl, this.bins, this.waterfallRows, gl.NEAREST);
    this.waterfallGapTexture = createR8Texture(gl, 1, this.waterfallRows, gl.NEAREST);
    this.paletteTexture = createPaletteTexture(gl, initialPalette);

    this.clearWaterfall();
  }

  setGeometry(fftSize: number, binCount: number): void {
    const nextFftSize = Math.max(2, Math.floor(fftSize));
    this.textureLimit ||= this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE);
    const nextBinCount = Math.min(this.textureLimit, Math.max(16, Math.floor(binCount)));
    const geometry = deriveWaterfallGeometry(nextBinCount, this.linesPerSecond);

    if (
      nextFftSize === this.fftSize
      && geometry.bins === this.bins
      && geometry.rows === this.waterfallRows
    ) {
      return;
    }

    const dimensionsChanged = geometry.bins !== this.bins || geometry.rows !== this.waterfallRows;
    this.fftSize = nextFftSize;

    // A changed FFT transform invalidates the history even when the displayed
    // bin count happens to stay the same.
    if (!dimensionsChanged) {
      this.clearWaterfall();
      return;
    }

    this.bins = geometry.bins;
    this.waterfallRows = geometry.rows;
    this.spectrumUpload = new Uint8Array(this.bins);
    this.peakUpload = new Uint8Array(this.bins);
    this.rowUpload = new Uint8Array(this.bins);
    this.gapFlags = new Uint8Array(this.waterfallRows);

    const gl = this.gl;
    gl.deleteTexture(this.spectrumTexture);
    gl.deleteTexture(this.peakTexture);
    gl.deleteTexture(this.waterfallTexture);
    gl.deleteTexture(this.waterfallGapTexture);

    // The fragment shaders perform horizontal interpolation and max/mean
    // reduction explicitly. NEAREST prevents hidden sampler interpolation.
    this.spectrumTexture = createR8Texture(gl, this.bins, 1, gl.NEAREST);
    this.peakTexture = createR8Texture(gl, this.bins, 1, gl.NEAREST);
    this.waterfallTexture = createR8Texture(gl, this.bins, this.waterfallRows, gl.NEAREST);
    this.waterfallGapTexture = createR8Texture(gl, 1, this.waterfallRows, gl.NEAREST);

    this.clearWaterfall();
  }

  setWaterfallLineRate(linesPerSecond: number): void {
    const nextLineRate = Number.isFinite(linesPerSecond)
      ? Math.max(1, linesPerSecond)
      : DEFAULT_WATERFALL_LINES_PER_SECOND;

    if (nextLineRate === this.linesPerSecond) return;

    const geometry = deriveWaterfallGeometry(this.bins, nextLineRate);
    this.linesPerSecond = nextLineRate;

    if (geometry.rows === this.waterfallRows) {
      this.clearWaterfall();
      return;
    }

    this.waterfallRows = geometry.rows;
    this.gapFlags = new Uint8Array(this.waterfallRows);
    this.gl.deleteTexture(this.waterfallTexture);
    this.gl.deleteTexture(this.waterfallGapTexture);
    this.waterfallTexture = createR8Texture(this.gl, this.bins, this.waterfallRows, this.gl.NEAREST);
    this.waterfallGapTexture = createR8Texture(this.gl, 1, this.waterfallRows, this.gl.NEAREST);
    this.clearWaterfall();
  }

  setPalette(palette: Uint8Array): void {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.paletteTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, palette.length / 3, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, palette);
  }

  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    const width = Math.max(1, Math.round(cssWidth * dpr));
    const height = Math.max(1, Math.round(cssHeight * dpr));

    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
  }

  updateSpectrum(normalized: Float32Array, peak: Float32Array | null): void {
    if(normalized.length>this.bins && (!peak || peak.length===normalized.length)){
      return this.updateSpectrumBytes(this.fit(normalized,this.spectrumUpload) as Uint8Array,
        peak ? this.fit(peak,this.peakUpload) as Uint8Array : null);
    }
    const gl = this.gl;
    const bins = this.bins;

    for (let i = 0; i < bins; i += 1) {
      const level = normalized[i] ?? 0;
      this.spectrumUpload[i] = Math.round(clamp01(level) * 255);
    }

    gl.bindTexture(gl.TEXTURE_2D, this.spectrumTexture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, bins, 1, gl.RED, gl.UNSIGNED_BYTE, this.spectrumUpload);

    if (peak) {
      for (let i = 0; i < bins; i += 1) {
        const level = peak[i] ?? 0;
        this.peakUpload[i] = Math.round(clamp01(level) * 255);
      }
    } else {
      this.peakUpload.fill(0);
    }

    gl.bindTexture(gl.TEXTURE_2D, this.peakTexture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, bins, 1, gl.RED, gl.UNSIGNED_BYTE, this.peakUpload);
  }

  updateSpectrumBytes(normalized: Uint8Array, peak: Uint8Array | null): void {
    const gl = this.gl;
    const bins = this.bins;
    if (normalized.length < bins) return;
    normalized=this.fit(normalized,this.spectrumUpload);
    if(peak)peak=this.fit(peak,this.peakUpload);
    gl.bindTexture(gl.TEXTURE_2D, this.spectrumTexture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, bins, 1, gl.RED, gl.UNSIGNED_BYTE, normalized.subarray(0, bins));
    gl.bindTexture(gl.TEXTURE_2D, this.peakTexture);
    if (peak && peak.length >= bins) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, bins, 1, gl.RED, gl.UNSIGNED_BYTE, peak.subarray(0, bins));
    } else {
      this.peakUpload.fill(0);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, bins, 1, gl.RED, gl.UNSIGNED_BYTE, this.peakUpload);
    }
  }

  appendWaterfallRow(normalized: Float32Array, metadata?: WaterfallRowMetadata): void {
    if(normalized.length>this.bins) return this.appendWaterfallRowBytes(this.fit(normalized,this.rowUpload) as Uint8Array,metadata);
    const gl = this.gl;
    const bins = this.bins;

    for (let i = 0; i < bins; i += 1) {
      const level = normalized[i] ?? 0;
      this.rowUpload[i] = Math.round(clamp01(level) * 255);
    }

    gl.bindTexture(gl.TEXTURE_2D, this.waterfallTexture);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      this.writeRow,
      bins,
      1,
      gl.RED,
      gl.UNSIGNED_BYTE,
      this.rowUpload
    );

    this.setGapFlag(this.writeRow, false);
    this.newestEndSample = metadata?.endSample ?? this.newestEndSample;
    this.newestSampleRate = metadata?.sampleRate ?? this.newestSampleRate;
    this.advanceWriteRow();
  }

  appendWaterfallRowBytes(normalized: Uint8Array, metadata?: WaterfallRowMetadata): void {
    if (normalized.length < this.bins) return;
    this.rowUpload.set(this.fit(normalized,this.rowUpload));
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.waterfallTexture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, this.writeRow, this.bins, 1, gl.RED, gl.UNSIGNED_BYTE, this.rowUpload);
    this.setGapFlag(this.writeRow, false);
    this.newestEndSample = metadata?.endSample ?? this.newestEndSample;
    this.newestSampleRate = metadata?.sampleRate ?? this.newestSampleRate;
    this.advanceWriteRow();
  }

  advanceWaterfallRows(rows: number): void {
    const count = Math.max(0, Math.floor(rows));
    if (count === 0) return;

    // A large discontinuity replaces the complete visible history with an
    // explicit gap region. This preserves the time axis without pretending
    // that missing samples were RF data.
    if (count >= this.waterfallRows) {
      const gl = this.gl;
      gl.bindTexture(gl.TEXTURE_2D, this.waterfallTexture);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.R8,
        this.bins,
        this.waterfallRows,
        0,
        gl.RED,
        gl.UNSIGNED_BYTE,
        null
      );

      this.gapFlags.fill(255);
      gl.bindTexture(gl.TEXTURE_2D, this.waterfallGapTexture);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.R8,
        1,
        this.waterfallRows,
        0,
        gl.RED,
        gl.UNSIGNED_BYTE,
        this.gapFlags
      );

      this.writeRow = count % this.waterfallRows;
      this.validWaterfallRows = this.waterfallRows;
      this.gapWaterfallRows = this.waterfallRows;
      return;
    }

    const gl = this.gl;
    for (let row = 0; row < count; row += 1) {
      // Preserve visual continuity across missing sample intervals. The sample
      // clock still advances and the gap remains available in diagnostics,
      // but repeating the last valid row avoids false broadband lines.
      gl.bindTexture(gl.TEXTURE_2D, this.waterfallTexture);
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        this.writeRow,
        this.bins,
        1,
        gl.RED,
        gl.UNSIGNED_BYTE,
        this.rowUpload
      );
      this.setGapFlag(this.writeRow, true);
      this.advanceWriteRow();
    }
  }

  getWaterfallTimelineStatus(): WaterfallTimelineStatus {
    return {
      linesPerSecond: this.linesPerSecond,
      historyRows: this.waterfallRows,
      validRows: this.validWaterfallRows,
      gapRows: this.gapWaterfallRows,
      newestEndSample: this.newestEndSample,
      newestTimeSeconds: this.newestEndSample !== null && this.newestSampleRate !== null
        ? this.newestEndSample / this.newestSampleRate
        : null
    };
  }

  private setGapFlag(row: number, isGap: boolean): void {
    const previous = this.gapFlags[row] !== 0;
    if (previous !== isGap) {
      this.gapWaterfallRows += isGap ? 1 : -1;
    }
    this.gapFlags[row] = isGap ? 255 : 0;
    this.gapRowUpload[0] = this.gapFlags[row];

    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.waterfallGapTexture);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      row,
      1,
      1,
      gl.RED,
      gl.UNSIGNED_BYTE,
      this.gapRowUpload
    );
  }

  private advanceWriteRow(): void {
    this.writeRow = (this.writeRow + 1) % this.waterfallRows;
    this.validWaterfallRows = Math.min(this.waterfallRows, this.validWaterfallRows + 1);
  }

  clearWaterfall(): void {
    const gl = this.gl;

    gl.bindTexture(gl.TEXTURE_2D, this.waterfallTexture);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.R8,
      this.bins,
      this.waterfallRows,
      0,
      gl.RED,
      gl.UNSIGNED_BYTE,
      null
    );

    gl.bindTexture(gl.TEXTURE_2D, this.waterfallGapTexture);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.R8,
      1,
      this.waterfallRows,
      0,
      gl.RED,
      gl.UNSIGNED_BYTE,
      null
    );

    this.gapFlags.fill(0);
    this.writeRow = 0;
    this.validWaterfallRows = 0;
    this.gapWaterfallRows = 0;
    this.newestEndSample = null;
    this.newestSampleRate = null;
  }

  render(options: RenderFrameOptions): void {
    const gl = this.gl;
    const width = this.canvas.width;
    const height = this.canvas.height;

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.vao);

    gl.viewport(0, 0, width, height);
    gl.clearColor(0.0, 0.0, 0.0, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (options.viewMode === 'spectrum') {
      this.drawSpectrum(0, 0, width, height, options);
    } else if (options.viewMode === 'waterfall') {
      this.drawWaterfallOrTerrain(0, 0, width, height, options);
    } else {
      const spectrumHeight = Math.max(1, Math.floor(height * options.spectrumSplitRatio));
      const waterfallHeight = Math.max(1, height - spectrumHeight);

      this.drawSpectrum(0, waterfallHeight, width, spectrumHeight, options);
      this.drawWaterfallOrTerrain(0, 0, width, waterfallHeight, options);
    }

    gl.bindVertexArray(null);
  }

  private drawSpectrum(
    x: number,
    y: number,
    width: number,
    height: number,
    options: RenderFrameOptions
  ): void {
    const gl = this.gl;

    gl.viewport(x, y, width, height);
    gl.useProgram(this.spectrumProgram);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.spectrumTexture);
    gl.uniform1i(this.spectrumUniforms.spectrum, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.peakTexture);
    gl.uniform1i(this.spectrumUniforms.peak, 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.paletteTexture);
    gl.uniform1i(this.spectrumUniforms.palette, 2);

    const nyquist = Math.max(1, options.sampleRate * 0.5);
    const logMinNorm = Math.min(0.95, 20 / nyquist);

    gl.uniform1i(this.spectrumUniforms.logScale, options.frequencyScale === 'log' ? 1 : 0);
    gl.uniform1i(this.spectrumUniforms.showPeaks, options.showPeaks ? 1 : 0);
    gl.uniform1f(this.spectrumUniforms.logMinNorm, logMinNorm);
    gl.uniform2f(this.spectrumUniforms.zoomRange, options.zoomStart, options.zoomEnd);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private drawWaterfall(
    x: number,
    y: number,
    width: number,
    height: number,
    options: RenderFrameOptions
  ): void {
    const gl = this.gl;

    gl.viewport(x, y, width, height);
    gl.useProgram(this.waterfallProgram);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.waterfallTexture);
    gl.uniform1i(this.waterfallUniforms.waterfall, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.waterfallGapTexture);
    gl.uniform1i(this.waterfallUniforms.gapMask, 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.paletteTexture);
    gl.uniform1i(this.waterfallUniforms.palette, 2);

    const nyquist = Math.max(1, options.sampleRate * 0.5);
    const logMinNorm = Math.min(0.95, 20 / nyquist);
    const visibleRows = this.waterfallRows;

    gl.uniform1f(this.waterfallUniforms.writeRow, this.writeRow);
    gl.uniform1f(this.waterfallUniforms.rows, this.waterfallRows);
    gl.uniform1f(this.waterfallUniforms.visibleRows, visibleRows);
    gl.uniform1f(this.waterfallUniforms.validRows, this.validWaterfallRows);
    gl.uniform1f(this.waterfallUniforms.persistence, clamp01(options.persistence));
    gl.uniform1f(this.waterfallUniforms.blackPoint, clamp01(options.waterfallBlackPoint));
    gl.uniform1f(this.waterfallUniforms.whitePoint, clamp01(options.waterfallWhitePoint));
    gl.uniform1f(this.waterfallUniforms.gamma, Math.max(0.05, options.waterfallGamma));
    gl.uniform1i(this.waterfallUniforms.logScale, options.frequencyScale === 'log' ? 1 : 0);
    gl.uniform1f(this.waterfallUniforms.logMinNorm, logMinNorm);
    gl.uniform2f(this.waterfallUniforms.zoomRange, options.zoomStart, options.zoomEnd);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private drawWaterfallOrTerrain(x: number, y: number, width: number, height: number, options: RenderFrameOptions): void {
    if (options.waterfall3d) {
      this.drawWaterfallTerrain(x, y, width, height, options);
      return;
    }
    this.drawWaterfall(x, y, width, height, options);
  }

  private ensureTerrain(): TerrainUniforms {
    if (this.terrainProgram && this.terrainUniforms && this.terrainVao) return this.terrainUniforms;
    const gl = this.gl;
    this.terrainProgram = createProgram(gl, waterfallTerrainVertexSource, waterfallTerrainFragmentSource);
    this.terrainUniforms = {
      waterfall: requireUniform(gl, this.terrainProgram, 'uWaterfall'),
      gapMask: requireUniform(gl, this.terrainProgram, 'uGapMask'),
      palette: requireUniform(gl, this.terrainProgram, 'uPalette'),
      writeRow: requireUniform(gl, this.terrainProgram, 'uWriteRow'),
      rows: requireUniform(gl, this.terrainProgram, 'uRows'),
      visibleRows: requireUniform(gl, this.terrainProgram, 'uVisibleRows'),
      validRows: requireUniform(gl, this.terrainProgram, 'uValidRows'),
      persistence: requireUniform(gl, this.terrainProgram, 'uPersistence'),
      blackPoint: requireUniform(gl, this.terrainProgram, 'uBlackPoint'),
      whitePoint: requireUniform(gl, this.terrainProgram, 'uWhitePoint'),
      gamma: requireUniform(gl, this.terrainProgram, 'uGamma'),
      logScale: requireUniform(gl, this.terrainProgram, 'uLogScale'),
      logMinNorm: requireUniform(gl, this.terrainProgram, 'uLogMinNorm'),
      zoomRange: requireUniform(gl, this.terrainProgram, 'uZoomRange'),
      cameraYaw: requireUniform(gl, this.terrainProgram, 'uCameraYaw'),
      cameraPitch: requireUniform(gl, this.terrainProgram, 'uCameraPitch'),
      cameraZoom: requireUniform(gl, this.terrainProgram, 'uCameraZoom'),
      cameraPanX: requireUniform(gl, this.terrainProgram, 'uCameraPanX'),
      heightScale: requireUniform(gl, this.terrainProgram, 'uHeightScale'),
      timeScale: requireUniform(gl, this.terrainProgram, 'uTimeScale')
    };
    const mesh = createTerrainMesh(gl);
    this.terrainVao = mesh.vao;
    this.terrainVertexBuffer = mesh.vertexBuffer;
    this.terrainIndexBuffer = mesh.indexBuffer;
    this.terrainIndexCount = mesh.indexCount;
    return this.terrainUniforms;
  }

  private drawWaterfallTerrain(x: number, y: number, width: number, height: number, options: RenderFrameOptions): void {
    const gl = this.gl;
    const uniforms = this.ensureTerrain();
    if (!this.terrainProgram || !this.terrainVao) return;
    gl.viewport(x, y, width, height);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.useProgram(this.terrainProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.waterfallTexture);
    gl.uniform1i(uniforms.waterfall, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.waterfallGapTexture);
    gl.uniform1i(uniforms.gapMask, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.paletteTexture);
    gl.uniform1i(uniforms.palette, 2);
    const nyquist = Math.max(1, options.sampleRate * 0.5);
    gl.uniform1f(uniforms.writeRow, this.writeRow);
    gl.uniform1f(uniforms.rows, this.waterfallRows);
    gl.uniform1f(uniforms.visibleRows, this.waterfallRows);
    gl.uniform1f(uniforms.validRows, this.validWaterfallRows);
    gl.uniform1f(uniforms.persistence, clamp01(options.persistence));
    gl.uniform1f(uniforms.blackPoint, clamp01(options.waterfallBlackPoint));
    gl.uniform1f(uniforms.whitePoint, clamp01(options.waterfallWhitePoint));
    gl.uniform1f(uniforms.gamma, Math.max(0.05, options.waterfallGamma));
    gl.uniform1i(uniforms.logScale, options.frequencyScale === 'log' ? 1 : 0);
    gl.uniform1f(uniforms.logMinNorm, Math.min(0.95, 20 / nyquist));
    gl.uniform2f(uniforms.zoomRange, options.zoomStart, options.zoomEnd);
    gl.uniform1f(uniforms.cameraYaw, options.waterfall3dCamera.yaw);
    gl.uniform1f(uniforms.cameraPitch, options.waterfall3dCamera.pitch);
    gl.uniform1f(uniforms.cameraZoom, options.waterfall3dCamera.zoom);
    gl.uniform1f(uniforms.cameraPanX, options.waterfall3dCamera.panX);
    gl.uniform1f(uniforms.heightScale, options.waterfall3dCamera.heightScale);
    gl.uniform1f(uniforms.timeScale, options.waterfall3dCamera.timeScale);
    gl.bindVertexArray(this.terrainVao);
    gl.drawElements(gl.TRIANGLES, this.terrainIndexCount, gl.UNSIGNED_INT, 0);
    gl.disable(gl.DEPTH_TEST);
    gl.bindVertexArray(this.vao);
  }

  capturePng(): string {
    return this.canvas.toDataURL('image/png');
  }

  dispose(): void {
    const gl = this.gl;

    gl.deleteTexture(this.spectrumTexture);
    gl.deleteTexture(this.peakTexture);
    gl.deleteTexture(this.waterfallTexture);
    gl.deleteTexture(this.waterfallGapTexture);
    gl.deleteTexture(this.paletteTexture);

    gl.deleteProgram(this.spectrumProgram);
    gl.deleteProgram(this.waterfallProgram);
    if (this.terrainProgram) gl.deleteProgram(this.terrainProgram);
    if (this.terrainVao) gl.deleteVertexArray(this.terrainVao);
    if (this.terrainVertexBuffer) gl.deleteBuffer(this.terrainVertexBuffer);
    if (this.terrainIndexBuffer) gl.deleteBuffer(this.terrainIndexBuffer);
    gl.deleteVertexArray(this.vao);
  }
}
