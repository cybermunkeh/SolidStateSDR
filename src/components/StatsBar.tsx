import { formatDb, formatFrequency } from '../utils/frequencyScale';

interface StatsBarProps {
  sampleRate: number;
  fftSize: number;
  fps: number;
  dynamicRange: number;
  cursorFrequency: number | null;
  cursorLevel: number | null;
  rendererLabel: string;
}

function formatSampleRate(sampleRate: number): string {
  if (sampleRate >= 1_000_000) {
    return `${(sampleRate / 1_000_000).toFixed(2)} MS/s`;
  }
  return `${(sampleRate / 1_000).toFixed(sampleRate % 1_000 === 0 ? 0 : 2)} kS/s`;
}

export function StatsBar(props: StatsBarProps): JSX.Element {
  return (
    <section className="stats-bar">
      <div className="stat">
        <span className="label">Engine</span>
        <span className="value">{props.rendererLabel}</span>
      </div>
      <div className="stat">
        <span className="label">Rate</span>
        <span className="value">{props.sampleRate > 0 ? formatSampleRate(props.sampleRate) : '-'}</span>
      </div>
      <div className="stat">
        <span className="label">FFT</span>
        <span className="value">{props.fftSize}</span>
      </div>
      <div className="stat">
        <span className="label">FPS</span>
        <span className="value">{props.fps.toFixed(1)}</span>
      </div>
      <div className="stat">
        <span className="label">Range</span>
        <span className="value">{props.dynamicRange.toFixed(1)} dB</span>
      </div>
      <div className="stat">
        <span className="label">Cursor</span>
        <span className="value">{formatFrequency(props.cursorFrequency)}</span>
      </div>
      <div className="stat">
        <span className="label">Level</span>
        <span className="value">{formatDb(props.cursorLevel)}</span>
      </div>
    </section>
  );
}
