import {it,expect} from 'vitest';
import {detect,rbw,inputReading,estimateInput} from './NearField';
it('estimates using reported gain only and suppresses missing telemetry',()=>{
 expect(estimateInput(-40,40)?.label).toBe('22.4 µV');
 expect(estimateInput(-40,60)?.dbm).toBe(-100);
 expect(estimateInput(-40)).toBeUndefined();
 expect(estimateInput(NaN,60)).toBeUndefined();
});
it('converts an input-referenced tone into matched 50 ohm RMS values',()=>{
 const cal={known:-60,measured:-40,bin:9};
 const r=inputReading(-60,9,cal)!;
 expect(r.dbm).toBe(-80);
 expect(r.volts).toBeCloseTo(0.00002236068,10);
 expect(r.dbuv).toBeCloseTo(26.9897,4);
 expect(r.label).toBe('22.4 µV');
 expect(inputReading(-20,9,cal)?.label).toBe('2.24 mV');
 expect(inputReading(-40,9,{...cal,known:20})?.label).toBe('2.24 V');
});
it('withholds absolute units without matching calibration or valid power',()=>{
 expect(inputReading(-50,9)).toBeUndefined();
 const cal={known:-60,measured:-40,bin:9};
 expect(inputReading(-50,8,cal)).toBeUndefined();
 expect(inputReading(NaN,9,cal)).toBeUndefined();
});
it('detects unclipped linear IQ power and excludes the LO',()=>{
 const frames=[Float32Array.of(1e-14,0,1,1),Float32Array.of(1e-13,0,1,1)];
 const a=detect(frames,'average',3);
 expect(a[0]).toBeCloseTo(-132.5964,3);
 expect(detect(frames,'peak')[0]).toBeCloseTo(-130);
 expect(a[1]).toBeNaN();
 expect(a[2]).toBe(0);
 expect(a[3]).toBeNaN();
});
it('uses equivalent noise bandwidth',()=>{
 expect(rbw(1024,1024000,'rectangular')).toBeCloseTo(1000);
 expect(rbw(1024,1024000,'hann')).toBeCloseTo(1501.466,2);
});
