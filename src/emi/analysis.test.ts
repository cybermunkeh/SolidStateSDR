import {describe,it,expect} from 'vitest';
import {FFT} from '../dsp/fft';
import {createWindow} from '../dsp/windows';
import {comb,compare,csv,summarize} from './analysis';
import {defaults,delta,geometry,plan,quality,states,validateDuration,type Project,type Run} from './model';
import {chart,initialView,color} from './plots';
import {parseRsp1NativeFrame,RSP1_NATIVE_FRAME_MAGIC} from '../sdr/Rsp1NativeProtocol';

function tone(amplitude:number,window:'hann'|'rectangular'='hann'){
 const n=1024,iq=new Float32Array(2*n),w=createWindow(n,window),a=new Float32Array(n),b=a.slice();
 let sum=0;
 for(let i=0;i<n;i++){
   const angle=2*Math.PI*37*i/n;sum+=w[i];iq[2*i]=amplitude*Math.cos(angle)*w[i];iq[2*i+1]=amplitude*Math.sin(angle)*w[i];
 }
 new FFT(n).forwardComplex(iq,a,b);
 return (a[37]**2+b[37]**2)/sum**2;
}
const c={...defaults,n:16384,span:100000},g=geometry(c);
const info={hw:'1',serial:'SYNTHETIC',agc:'0',gr:'45',gRdB:'45',lna:'0',lo:String(g.lo),adc:String(g.rate),outputRate:String(g.rate),decimation:'1',fft:String(c.n),if:'0',bw:'1536',currGain:'60',dc:'1',iq:'1',ppm:'0'};
function fixture():Project{
 const steps=states(1),order=plan(steps,3,1);
 const runs:Run[]=order.map((id,i)=>{
   const power=new Float32Array(g.count).fill(1e-10);power[40]=tone(id==='A'?.1:.01);
   return {id:String(i),slot:i,utc:'test',state:{...steps[i%2],seconds:1},samples:Array.from({length:8},(_,j)=>(j+1)*g.hop),stats:summarize([power],8),config:c,info,elapsed:1,issues:[],warnings:[],water:[]};
 });
 return {id:'test',title:'SYNTHETIC',config:c,profile:1,steps,plan:order,mode:3,repeat:1,runs};
}
describe('synthetic only · EMI comparison',()=>{
 it('normalizes IQ FFT window gain and measures amplitude and power ratios',()=>{
  const base=tone(.1);
  expect(delta(base,base)).toBe(0);
  expect(delta(tone(.2),base)).toBeCloseTo(6.0206,4);
  expect(delta(tone(.1*Math.SQRT2),base)).toBeCloseTo(3.0103,4);
  expect(delta(tone(.1,'rectangular'),base)).toBeCloseTo(0,4);
  expect(g.rbw/g.width).toBeCloseTo(1.5,3);
 });
 it('averages in linear power, interpolates quantiles and measures spread',()=>{
  const s=summarize([Float32Array.of(1),Float32Array.of(9)],8);
  expect(s.mean[0]).toBe(5);expect(s.sd[0]).toBe(4);expect(s.median[0]).toBe(5);expect(s.p95[0]).toBeCloseTo(8.6);
 });
 it('identifies a 20 dB change only after independent runs',()=>{
  const p=fixture(),r=compare(p,'A','B',3);
  expect(r.groups[0].bin).toBe(40);expect(r.groups[0].d).toBeCloseTo(20);
  expect(compare(p,'B','A',3).groups[0].d).toBeCloseTo(-20);
  p.runs.pop();expect(compare(p,'A','B',3).groups).toHaveLength(0);
 });
 it('rejects drift, unverified gain, truncated captures, dropped frames and duplicate slots',()=>{
  const p=fixture();p.runs[1].info={...info,currGain:'59'};
  expect(compare(p,'A','B',3).valid).toBe(false);
  expect(quality(c,{...info,agc:'1'})).not.toHaveLength(0);
  expect(validateDuration(1,g,[0,3*g.hop])).toHaveLength(2);
  p.runs[1].info=info;p.runs[2].slot=0;
  expect(compare(p,'A','B',3).repeated).toBe(false);
 });
 it('does not count run scatter as reproducibility',()=>{
  const p=fixture();p.runs[2].stats.mean[40]=1e-6;
  expect(compare(p,'A','B',3).groups).toHaveLength(0);
 });
 it('finds regular spacing without asserting a source',()=>{
  expect(comb([100,200,300,400,500],2)).toMatchObject({count:5,spacing:100,rms:0,harmonic:true});
  expect(comb([13,87,174,208],1)).toBeUndefined();
 });
 it('exports the original power and fixes the color and spectrum domains',()=>{
  const p=fixture(),r=compare(p,'A','B',3);
  expect(+csv(p.runs[0]).split('\n')[41].split(',')[1]).toBe(p.runs[0].stats.mean[40]);
  const plot=chart(p,r,'overlay',initialView);
  expect(plot).toContain('-130.0');expect(plot).toContain('-30.0');
  expect(color(-150,c.low,c.high)).toEqual(color(-130,c.low,c.high));
  expect(color(-10,c.low,c.high)).toEqual(color(-30,c.low,c.high));
 });
 it('decodes flagged IQ snapshots without normalizing signed samples',()=>{
  const buf=new ArrayBuffer(84),dv=new DataView(buf);
  dv.setUint32(0,RSP1_NATIVE_FRAME_MAGIC,true);dv.setUint16(4,1,true);dv.setUint16(6,1,true);dv.setUint32(8,56,true);dv.setUint32(24,3,true);dv.setUint32(28,4,true);
  dv.setInt16(68,-32768,true);const f=parseRsp1NativeFrame(buf);
  expect(f?.type==='spectrum'&&f.rail&&f.snapshot?.[0]).toBe(-32768);
 });
});
