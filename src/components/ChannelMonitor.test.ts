import { describe, expect, it } from 'vitest';
import { updateMonitor } from './ChannelMonitor';

const row = (channel: number, timeMs: number, mean: number, peak: number) =>
  ({ channel, timeMs, mean, peak, sweep: 0, samples: 8192 });

describe('channel monitor statistics', () => {
  it('counts measured snapshots only and holds the highest measured peak', () => {
    const r = updateMonitor({ stats: [], heat: new Map(), timeMs: 0 }, [
      row(0, 25, -78, -70), row(78, 35, -83, -72),
      row(0, 125, -51, -49), row(0, 210, -85, -80)
    ], -60);
    expect(r.stats[0]).toEqual({ mean: -85, peak: -80, max: -49, observations: 3, active: 1 });
    expect(r.stats[1]).toBeUndefined();
    expect(r.stats[78]?.observations).toBe(1);
    expect(r.heat.get(0)?.[0]).toBe(-49);
    expect(r.heat.get(0)?.[1]).toBeNaN();
  });
  it('rolls the time-based history without discarding session totals', () => {
    const r = updateMonitor({ stats: [], heat: new Map(), timeMs: 0 }, [
      row(4, 20, -40, -30), row(4, 60100, -90, -80)
    ], -60);
    expect(r.heat.has(0)).toBe(false);
    expect(r.heat.get(240)?.[4]).toBe(-80);
    expect(r.stats[4]?.max).toBe(-30);
  });
});
