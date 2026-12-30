import {expect,test} from 'vitest';
import {audioLevels,dominantBin} from './Measurement';

test('digital levels use the latest samples and retain overload warning before DC removal',()=>{
 const frame=Float32Array.of(1,0,0.5,0.5);
 expect(audioLevels(frame,2,false)).toEqual({peak:0.5,rms:0.5,fullScale:true,dc:0.5});
 expect(audioLevels(frame,2,true)).toEqual({peak:0,rms:0,fullScale:true,dc:0.5});
 expect([...frame]).toEqual([0.5,-0.5,0,0]);
});
test('tone RMS and peak are relative to digital full scale',()=>{
 const x=Float32Array.from({length:4800},(_,i)=>Math.sin(Math.PI*i/24)*0.5);
 const m=audioLevels(x,4800,true);
 expect(m.peak).toBeCloseTo(0.5,5);
 expect(m.rms).toBeCloseTo(Math.SQRT1_2*0.5,5);
});
test('peak search excludes DC, silence and out-of-view bins',()=>{
 const v=Float32Array.of(0,-100,-50,-15,-2);
 expect(dominantBin(v,[0,0.25],-100)).toBe(0);
 expect(dominantBin(v,[0,0.75],-100)).toBe(3);
});
