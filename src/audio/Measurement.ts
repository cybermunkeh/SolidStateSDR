import type { WindowFunctionType } from '../dsp/windows';

export const profiles = {
  general: {label:'Audio · full range', fft:8192, window:'hann', floor:-100, limit:0, rms:125, hold:true},
  speech: {label:'Speech · 8 kHz', fft:2048, window:'hann', floor:-90, limit:8000, rms:125, hold:false},
  hum: {label:'Hum · 500 Hz', fft:32768, window:'hann', floor:-125, limit:500, rms:500, hold:true},
  tone: {label:'Tone · amplitude', fft:16384, window:'flatTop', floor:-120, limit:0, rms:250, hold:true},
  impulse: {label:'Transients', fft:1024, window:'hann', floor:-90, limit:0, rms:20, hold:true}
} satisfies Record<string,{label:string;fft:number;window:WindowFunctionType;floor:number;limit:number;rms:number;hold:boolean}>;
export type Profile = keyof typeof profiles;
export type Channel = 'mix' | 'left' | 'right';

export function audioLevels(frame:Float32Array, count:number, removeDc:boolean) {
  const start=Math.max(0,frame.length-Math.max(1,Math.round(count)));
  let sum=0, peak=0, power=0, fullScale=false;
  for (const x of frame) sum+=x;
  const dc=sum/frame.length;
  for(let i=0;i<frame.length;i++){
    if(Math.abs(frame[i])>=1) fullScale=true;
    if(removeDc)frame[i]-=dc;
    if(i>=start){
      peak=Math.max(peak,Math.abs(frame[i]));
      power+=frame[i]*frame[i];
    }
  }
  return {peak,rms:Math.sqrt(power/(frame.length-start)),fullScale,dc};
}

export function dominantBin(levels:Float32Array, range:[number,number], floor:number) {
  const last=levels.length-1, end=Math.floor(range[1]*last);
  let best=0;
  for(let i=Math.max(1,Math.ceil(range[0]*last));i<=end;i++){
    if(levels[i]>floor+0.001 && (!best || levels[i]>levels[best]))best=i;
  }
  return best;
}
