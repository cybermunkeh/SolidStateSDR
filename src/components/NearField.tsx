import { createPortal } from 'react-dom';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createWindow, type WindowFunctionType } from '../dsp/windows';

export function rbw(n:number, rate:number, windowType:WindowFunctionType) {
  let sum=0, energy=0;
  for (const w of createWindow(n,windowType)) { sum+=w; energy+=w*w; }
  return rate*energy/(sum*sum);
}

export function detect(frames:Float32Array[], mode:string, mask=-1, radius=0) {
  const result=new Float32Array(frames[0].length);
  for(let i=0;i<result.length;i++) {
    let v=0;
    for(const frame of frames) v=mode==='peak'?Math.max(v,frame[i]):v+frame[i];
    if(mode!=='peak')v/=frames.length;
    result[i]=Math.abs(i-mask)<=radius || !(v>0) || !Number.isFinite(v) ? NaN : 10*Math.log10(v);
  }
  return result;
}

type Props={feed:{current:((bins:Float32Array,sample:number,gainDb?:number)=>void)|null};zoom:[number,number];split:number;ready:boolean;center:number;rate:number;
  low:number;high:number;size:number;windowType:WindowFunctionType;sizes:readonly number[];
  resize:(n:number)=>void;gain:number;lna:number;excluded:number|null;close:()=>void};
type Calibration={bin:number;known:number;measured:number};
export function inputReading(level:number, bin:number, cal?:Calibration) {
  if(!cal || cal.bin!==bin || ![level,cal.measured,cal.known].every(Number.isFinite))return;
  const dbm=cal.known+(level-cal.measured);
  const volts=Math.sqrt(50*10**((dbm-30)/10));
  if(!Number.isFinite(volts)||volts<=0)return;
  const [scale,unit]=volts>=1?[1,'V'] as const:volts>=0.001?[1000,'mV'] as const:[1e6,'µV'] as const;
  return {dbm,volts,dbuv:20*Math.log10(volts*1e6),label:(volts*scale).toPrecision(3)+' '+unit};
}
export function estimateInput(level:number,gainDb?:number) {
  // Model only: 0 dBm equivalent full scale before subtracting reported receiver gain.
  if(gainDb===undefined || !Number.isFinite(gainDb))return;
  return inputReading(level,0,{bin:0,known:-gainDb,measured:0});
}
type Point={level:number;delta:number;time:string;input?:ReturnType<typeof inputReading>};

export default function NearField({feed,zoom,split,ready,center,rate,low,high,size,windowType,sizes,resize,gain,lna,excluded,close}:Props){
  const [mode,setMode]=useState('average');
  const [vbw,setVbw]=useState(0);
  const [track,setTrack]=useState(false);
  const [bin,select]=useState(size/2);
  const [live,setLive]=useState<Float32Array>();
  const [ref,setRef]=useState<Float32Array>();
  const [points,setPoints]=useState<Record<number,Point>>({});
  const [peak,setPeak]=useState(-Infinity);
  const [sound,setSound]=useState(false);
  const tone=useRef<OscillatorNode|null>(null);
  const volume=useRef<GainNode|null>(null);
  const widths=useMemo(()=>sizes.map(n=>rbw(n,rate,windowType)),[sizes,rate,windowType]);
  const hz=(i:number)=>center+(i-size/2)*rate/size;
  const level=live?.[bin] ?? NaN;
  const [cal,setCal]=useState<Calibration>();
  const [known,setKnown]=useState('');
  const validKnown=known.trim()!=='' && Number.isFinite(Number(known)) && +known>=-200 && +known<=30;
  const locked=ready && !track && mode==='average' && bin>=Math.ceil(zoom[0]*size) && bin<zoom[1]*size;
  const [gainDb,setGainDb]=useState<number>();
  const input=locked?inputReading(level,bin,cal):undefined;
  const estimate=ready && !input ? estimateInput(level,gainDb) : undefined;
  const delta=level-(ref?.[bin] ?? NaN);
  const fmt=(v:number)=>Number.isFinite(v)?v.toFixed(1):'—';
  useEffect(()=>{
    if(!ready)return;
    const frames:Float32Array[]=[];
    let timer=0, last=0;
    let smooth:Float32Array|undefined;
    feed.current=(b,sample,reportedGain)=>{
      if(b.length!==size)return;
      if(last && (sample<=last || sample-last>rate/2)){frames.length=0;smooth=undefined;}
      const alpha=vbw && last ? 1-Math.exp(-2*Math.PI*vbw*(sample-last)/rate) : 1;
      last=sample;
      if(vbw){
        if(!smooth)smooth=b.slice();
        else for(let i=0;i<size;i++)smooth[i]+=alpha*(b[i]-smooth[i]);
        frames.push(smooth.slice());
      }else frames.push(b);
      if(frames.length<8)return;
      const data=detect(frames,mode,excluded===null?-1:size/2+Math.round(excluded*size/rate),
        excluded===null?0:Math.ceil(2000*size/rate));
      frames.length=0;
      setGainDb(reportedGain);
      setLive(data);
      clearTimeout(timer);
      timer=window.setTimeout(()=>{setLive(undefined);frames.length=0;smooth=undefined;},2000);
    };
    return ()=>{feed.current=null;clearTimeout(timer);};
  },[feed,ready,size,excluded,rate,mode,vbw]);
  const first=Math.max(0,Math.ceil(zoom[0]*size)), end=Math.min(size,Math.ceil(zoom[1]*size));
  let best=-1;
  if(live)for(let i=first;i<end;i++)if(Number.isFinite(live[i])&&(best<0||live[i]>live[best]))best=i;
  useEffect(()=>{if(track && best>=0 && best!==bin){select(best);setPeak(-Infinity);}},[track,best,bin]);
  function resetDetector(){setCal(undefined);setRef(undefined);setLive(undefined);setPeak(-Infinity);}
  const plot=document.querySelector('.render-zone');
  const xFor=(i:number)=>1000*(i/size-zoom[0])/(zoom[1]-zoom[0]);
  function trace(values:Float32Array,difference=false){
    const path:string[]=[];
    let join=false;
    for(let i=first;i<end;){
      const x=Math.floor(xFor(i));
      let v=-Infinity;
      do{
        const y=difference ? values[i]-ref![i] : values[i];
        if(Number.isFinite(y))v=Math.max(v,y);
        i++;
      }while(i<end && Math.floor(xFor(i))===x);
      if(!Number.isFinite(v)){join=false;continue;}
      path.push((join?'L':'M')+x+' '+(difference?50-v*50/30:100*(high-v)/(high-low)).toFixed(2));
      join=true;
    }
    return path.join('');
  }
  useEffect(()=>{
    if(Number.isFinite(level))setPeak(p=>Math.max(p,level));
    if(volume.current && tone.current){
      volume.current.gain.value=Number.isFinite(level)?0.025:0;
      if(Number.isFinite(level))tone.current.frequency.value=220*2**(Math.max(0,Math.min(3,3*(level+130)/110)));
    }
  },[level,low,high,sound]);
  const audio=useRef<AudioContext|null>(null);
  useEffect(()=>()=>{void audio.current?.close();},[]);
  function toggle(){
    if(audio.current){void audio.current.close();audio.current=null;tone.current=null;volume.current=null;setSound(false);return;}
    const ctx=new AudioContext(),osc=ctx.createOscillator(),v=ctx.createGain();
    v.gain.value=0;osc.connect(v).connect(ctx.destination);osc.start();
    audio.current=ctx;tone.current=osc;volume.current=v;setSound(true);
  }
  function exportCsv(){
    const rows=['x,y,utc,marker_Hz,level_dBFS,reference_dBFS,delta_dB,center_Hz,rate_Hz,fft,window,ENBW_Hz,GR_dB,LNA,detector,VBW_Hz,input_V_RMS_50ohm,input_dBuV,input_dBm'];
    for(const [k,p] of Object.entries(points))rows.push([+k%8+1,Math.floor(+k/8)+1,p.time,hz(bin),p.level,ref?.[bin],p.delta,center,rate,size,windowType,widths[sizes.indexOf(size)],gain,lna,mode,vbw,p.input?.volts,p.input?.dbuv,p.input?.dbm].join(','));
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([rows.join('\r\n')],{type:'text/csv'}));
    a.download='rsp1-near-field.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  }
  const hasPoints=Object.keys(points).length>0;
  return <section className="tx-lab" style={{padding:0}}>
    {plot && split>0 && createPortal(<svg aria-hidden="true" viewBox="0 0 1000 100" preserveAspectRatio="none"
      style={{position:'absolute',inset:0,width:'100%',height:split*100+'%',pointerEvents:'none',zIndex:5,overflow:'hidden'}}>
      {live && <path d={trace(live)} fill="none" stroke="#7cf9ca" vectorEffect="non-scaling-stroke"/>}
      {ref && <path d={trace(ref)} fill="none" stroke="#ffbf60" vectorEffect="non-scaling-stroke"/>}
      {ref && live && <><path d="M0 50H1000" stroke="#9487ba" strokeDasharray="3 5" vectorEffect="non-scaling-stroke"/>
        <path d={trace(live,true)} fill="none" stroke="#ec98ff" vectorEffect="non-scaling-stroke"/></>}
      <path d={'M'+xFor(bin)+' 0v100'} stroke="white" vectorEffect="non-scaling-stroke"/>
    </svg>,plot)}
    <div className="tx-card">
      <div className="tx-actions"><h2>Near field · RSP1</h2><button onClick={close}>Close</button></div>
      <p>Native power · 8 FFT frames · GR {gain} dB · LNA {lna}</p>
      <p>Green: measured · amber: reference · purple: Δ ±30 dB, zero at midline. White: marker.</p>
      <p role="status">{!ready?'Start RSP1 RX, disable AGC and resume playback.':!live?'Waiting for native FFT data…':!Number.isFinite(level)?'No valid power here. Move the marker away from DC.':'Live · keep probe height and orientation constant.'}</p>
      <div className="tx-fields">
        <label>Detector<select value={mode} disabled={hasPoints} onChange={e=>{resetDetector();setMode(e.target.value);}}><option value="average">Power average</option><option value="peak">Peak</option></select></label>
        <label>Video filter · Hz<select value={vbw} disabled={hasPoints} onChange={e=>{resetDetector();setVbw(+e.target.value);}}>
          {[0,0.2,0.5,1,2].map(v=><option key={v} value={v}>{v||'Off'}</option>)}</select></label>
        <label>RBW · ENBW, {windowType}<select disabled={hasPoints} value={size} onChange={e=>resize(+e.target.value)}>
          {sizes.map((n,i)=><option key={n} value={n}>{widths[i].toFixed(1)} Hz · FFT {n}</option>)}</select></label>
        <label>Marker · {hz(bin).toFixed(0)} Hz<input type="range" min={first} max={end-1} value={bin} disabled={hasPoints||track}
          onChange={e=>{select(+e.target.value);setPeak(-Infinity);}}/></label>
        <button disabled={hasPoints||best<0&&!track} onClick={()=>setTrack(!track)}>{track?'Lock marker':'Track strongest'}</button>
        <button disabled={!Number.isFinite(level)||hasPoints} onClick={()=>setRef(live)}>Set reference</button>
        <button onClick={toggle}>{sound?'Mute tone':'Enable level tone'}</button>
      </div>
      <div className="tx-actions"><strong>Level {fmt(level)} dBFS · Δ {fmt(delta)} dB · Hold {fmt(peak)} dBFS</strong>
        <button onClick={()=>setPeak(Number.isFinite(level)?level:-Infinity)}>Reset hold</button></div>
      <div>
        <h2>Input · 50 Ω · marker bin</h2>
        {input ? <><strong>{input.label} RMS</strong><p>{fmt(input.dbuv)} dBµV · {fmt(input.dbm)} dBm</p></>
          : estimate ? <><strong>≈ {estimate.label} RMS · estimated</strong>
            <p>≈ {fmt(estimate.dbuv)} dBµV · {fmt(estimate.dbm)} dBm</p>
            <p>Uncalibrated · assumed 0 dBm full scale minus {gainDb?.toFixed(1)} dB receiver gain. Absolute error unknown.</p></>
          : <p>{Number.isFinite(level)?'Waiting for receiver gain…':'Waiting for valid marker power…'}</p>}
      </div>
      <details><summary>Calibrate input</summary>
        <p>Apply a stable known tone at {hz(bin).toFixed(2)} Hz. Wait for the average to settle. Enter the power at the receiver input, including cable loss.</p>
        <label>Known input · dBm<input type="number" step="any" min="-200" max="30" value={known} onChange={e=>setKnown(e.target.value)}/></label>
        <div className="tx-actions">
          <button disabled={!locked||!validKnown||!Number.isFinite(level)||level>=0}
            onClick={()=>setCal({bin,known:Number(known),measured:level})}>Calibrate marker</button>
          <button disabled={!cal} onClick={()=>setCal(undefined)}>Clear calibration</button>
        </div>
        {cal && <p>Stored for this session: {hz(cal.bin).toFixed(2)} Hz · {fmt(cal.measured)} dBFS = {fmt(cal.known)} dBm.</p>}
        <p>Single-tone estimate, not broadband RMS or voltage on the circuit. Receiver or detector changes reset calibration.</p>
      </details>
      <details><summary>Probe map · Δ dB</summary>
      <div className="tx-actions">
        <button disabled={!hasPoints} onClick={exportCsv}>Export CSV</button>
        <button disabled={!hasPoints} onClick={()=>{if(confirm('Clear all measured points?'))setPoints({});}}>Clear map</button></div>
      <p>Lock the marker and set a background reference. Hold the probe still for a full average, then click its position. Top left = 1,1. Blue −20 dB · orange +20 dB. Export before closing or changing receiver settings.</p>
      <div style={{display:'grid',gridTemplateColumns:'repeat(8,1fr)',gap:4}}>
        {Array.from({length:64},(_,i)=>{
          const p=points[i];
          return <button key={i} disabled={track||!Number.isFinite(delta)} aria-label={'X '+(i%8+1)+' Y '+(Math.floor(i/8)+1)+' delta '+fmt(p?.delta)}
            style={{minWidth:0,padding:2,height:38,background:p?'hsl('+Math.max(25,Math.min(210,117-4.6*p.delta))+' 64% 25%)':undefined}}
            onClick={()=>setPoints(old=>({...old,[i]:{level,delta,time:new Date().toISOString(),input}}))}>{fmt(p?.delta)}</button>;
        })}
      </div></details>
    </div>
  </section>;
}
