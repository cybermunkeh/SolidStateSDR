import {createWindow} from '../dsp/windows';

export const clocks=[11.2896,12.288,22.5792,24.576,25,49.152];
export const targets=[...clocks,56.6255,60.799,18.038];
export const ranges=[[1,9],[10,20],[18,28],[25,35],[50,60],[55,65]];
export const modes=['Live Spectrum','A/B Comparison','A/B/A Verification','A/B/A/B Measurement','Multi-State Comparison','Differential Spectrum','Waterfall Comparison','EMI Report'];
export const profiles=[
 ['Arylic LP10','USB Switching Power Supply','Battery Power Bank'],
 ['Laptop','AC connected','AC disconnected'],
 ['LED','LED on','LED off'],
 ['USB','Cable connected','Cable removed'],
 ['Load','Under load','No load'],
 ['Custom','A','B']
];
export type Step={id:string;name:string;instruction:string;seconds:number;wait:number;note:string;photo?:string};
export function states(profile:number,de=false):Step[]{
 const [,a,b]=profiles[profile];
 const names=profile?[a,b]:['Background Reference',a,b,a+' + Ethernet',b+' + Ethernet'];
 const instructions=de?['LP10 aus, Netzteil vollständig trennen.','USB-Schaltnetzteil anschließen, Ethernet entfernen.','Powerbank vom Ladegerät trennen, Ethernet entfernen.','USB-Schaltnetzteil und Ethernet anschließen.','Powerbank ohne Ladegerät und Ethernet anschließen.']:
 ['Power off LP10 and fully disconnect power.','Connect USB supply, remove Ethernet.','Use an unplugged power bank, remove Ethernet.','Connect USB supply and Ethernet.','Connect an unplugged power bank and Ethernet.'];
 return names.map((name,i)=>({name,id:(profile?'AB':'0ABCD')[i],instruction:profile?name:instructions[i],seconds:30,wait:15,note:''}));
}
export const defaults={center:25000000,span:2000000,n:65536,window:'hann' as 'hann'|'rectangular'|'hamming'|'blackman',gr:45,lna:0,low:-130,high:-30,position:'',distance:'',iq:false};
export type Config=typeof defaults;
const windows=new Map<string,number>();
export function geometry(c:Config){
 const rate=c.span<=1e6?2e6:c.span<=2e6?3e6:c.span<=5e6?6e6:10e6;
 const width=rate/c.n, fps=c.n>65536?4:8;
 const offset=rate===c.span?0:Math.max(4,Math.round(11000/width));
 const lo=Math.round(c.center+offset*width);
 const first=Math.max(0,Math.ceil((c.center-c.span/2-lo)/width+c.n/2));
 const end=Math.min(c.n,Math.ceil((c.center+c.span/2-lo)/width+c.n/2));
 const key=c.n+':'+c.window;
 if(!windows.has(key)){
   let sum=0,sq=0;
   for(const v of createWindow(c.n,c.window)){sum+=v;sq+=v*v;}
   windows.set(key,sq/sum**2);
 }
 return {rate,width,lo,first,end,count:end-first,start:lo+(first-c.n/2)*width,fps,hop:rate/fps,rbw:rate*windows.get(key)!};
}
export type Grid=ReturnType<typeof geometry>;
export type Info=Record<string,string>;
export type Run={id:string;slot:number;state:Step;utc:string;config:Config;info:Info;samples:number[];issues:string[];warnings:string[];stats:Stats;water:Float32Array[];elapsed:number};
export type Project={id:string;title:string;profile:number;steps:Step[];config:Config;plan:string[];runs:Run[];mode:number;repeat:number};
export const fields=['mean','min','max','sd','p05','median','p95','p99','floor','snr','spread','period'] as const;
export type Stats=Record<typeof fields[number],Float32Array>;
export const db=(x:number)=>x>0?10*Math.log10(x):NaN;
export const delta=(a:number,b:number)=>db(a/b);
export const fmt=(n:number,d=1)=>Number.isFinite(n)?n.toFixed(d):'—';
export const mhz=(hz:number)=>fmt(hz/1e6,6)+' MHz';
export function plan(steps:Step[],mode:number,repeat:number){
 const ids=steps.map(s=>s.id);
 const sequence=mode===4?ids.filter(id=>id!=='0'):mode===2?['A','B','A']:mode===3?['A','B','A','B']:['A','B'];
 return [...(ids.includes('0')?['0']:[]),...Array.from({length:repeat},()=>sequence).flat()];
}
export function latest(p:Project){
 const bySlot=new Map<number,Run>();
 for(const run of p.runs)bySlot.set(run.slot,run);
 return [...bySlot.values()].sort((a,b)=>a.slot-b.slot);
}
export function sameSetup(a:Run,b:Run){
 return JSON.stringify(a.config)===JSON.stringify(b.config)&&
 ['hw','serial','agc','gr','lna','lo','adc','bw','if','ppm','dc','iq','decimation','currGain','lnaGRdB'].every(k=>a.info[k]===b.info[k]);
}
export function quality(c:Config,m:Info){
 const g=geometry(c),issues:string[]=[];
 if(m.hw!=='1'||!m.serial)issues.push('RSP1 identity missing');
 if(m.agc!=='0'||+m.gr!==c.gr||+m.lna!==c.lna||+m.gRdB!==c.gr||!Number.isFinite(+m.currGain))issues.push('Gain / AGC not verified');
 if(m.dc!=='1'||m.iq!=='1'||!Number.isFinite(+m.ppm))issues.push('DC / IQ / ppm not verified');
 if(+m.lo!==g.lo||+m.outputRate!==g.rate||+m.adc!==g.rate||+m.fft!==c.n||+m.decimation!==1||+m.if!==0||!(+m.bw>0))issues.push('RF / FFT mismatch');
 return issues;
}
export function validateDuration(seconds:number,g:Grid,samples:number[]){
 const issues:string[]=[];
 if(samples.length<seconds*g.fps || !samples.length || (samples.at(-1)!-samples[0]+g.hop)<seconds*g.rate)issues.push('Incomplete duration');
 if(samples.some((v,i)=>i>0&&v-samples[i-1]!==g.hop))issues.push('FFT sequence gap');
 return issues;
}
