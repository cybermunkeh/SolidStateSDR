import {parseRsp1NativeFrame} from '../sdr/Rsp1NativeProtocol';
import {geometry,quality,validateDuration,type Config,type Step,type Info,type Run} from './model';
import {summarize,reduceRow} from './analysis';
import {commit,type Index} from './store';

let ws:WebSocket|undefined, config:Config, grid:ReturnType<typeof geometry>, info:Info={};
let overload=false, online=false, last=0,live=false;
type Request={state:Step;slot:number;project:Index};
let pending:Request|undefined;
let rows:Float32Array[]=[],samples:number[]=[],iq:Int16Array[]=[],issues=new Set<string>();
let deadline=0,start=0,utc='',base:Info={};
function fail(message:string){
 pending=undefined;online=false;ws?.close();ws=undefined;postMessage({kind:'error',message});
}
async function finish(){
 if(!pending)return;
 const {state,slot,project}=pending;pending=undefined;
 postMessage({kind:'saving'});
 const elapsed=(samples.at(-1)!-samples[0]+grid.hop)/grid.rate;
 const warnings=['Zero IF: inspect LO ±2 bins','Check passband edges'];
 if(config.span>+base.bw*1000)warnings.push('Span exceeds analogue bandwidth');
 const stats=summarize(rows,grid.fps);
 let dc=false,edge=false;
 for(let i=0;i<grid.count;i++){
   const offset=Math.abs(grid.start+i*grid.width-grid.lo);
   if(stats.snr[i]>=10){
     if(offset<=2*grid.width)dc=true;
     if(offset>=Math.min(grid.rate*.45,+base.bw*450))edge=true;
   }
 }
 if(dc)warnings.push('Peak near DC / LO');
 if(edge)warnings.push('Peak near analogue passband edge');
 const run:Run={id:crypto.randomUUID(),slot,state,utc,config,info:base,samples,
  issues:[...issues,...validateDuration(state.seconds,grid,samples)],warnings,
  stats,water:rows.map(r=>reduceRow(r)),elapsed};
 const raw={power:new Blob(rows as BlobPart[]),iq:iq.length?new Blob(iq as BlobPart[]):undefined};
 rows=[];iq=[];samples=[];
 await commit({...project,ids:[...project.ids,run.id]},run,raw);
 const transfer=[...Object.values(stats),...run.water].map(a=>a.buffer);
 (self as unknown as Worker).postMessage({kind:'run',run},transfer);
}
function packet(data:string|ArrayBuffer){
 if(typeof data==='string'){
   const m=JSON.parse(data),line=String(m.message??'');
   if(m.type==='error')return fail(line);
   if(m.type==='ready'||m.type==='status'){
     if(line.startsWith('overload=')){
       overload=line.startsWith('overload=detected');
       if(overload&&pending)issues.add('Hardware overload');
     }
     if(m.type==='ready'||/^(gain|emi) /.test(line)){
       for(const [,key,value] of line.matchAll(/(\w+)=([^\s]+)/g)){
         if(pending&&key in info&&info[key]!==value)issues.add('Changed: '+key);
         info[key]=value;
       }
     }
   }
   return;
 }
 const f=parseRsp1NativeFrame(data);
 if(!f||f.type!=='spectrum'||!f.power||f.fftSize!==config.n||f.sampleRate!==grid.rate||!!f.snapshot!==config.iq)
   return fail('Incompatible measurement frame. Rebuild and restart the desktop helper.');
 last=performance.now();
 const faults=quality(config,info);
 const power=f.power.slice(grid.first,grid.end);
 online=!faults.length&&!overload;
 if(!pending||live||overload||faults.length)postMessage({kind:'frame',power,info,faults:overload?[...faults,'Hardware overload']:faults});
 if(!pending)return;
 if(last<deadline)return;
 if(!samples.length){
   // Discard the first FFT window crossing the stabilization boundary.
   if(!start){start=f.endSample;return;}
   if(f.endSample-start<config.n)return;
   utc=new Date().toISOString();
 }
 for(const reason of faults)issues.add(reason);
 if(overload)issues.add('Hardware overload');
 if(f.rail)issues.add('ADC rail / possible clipping');
 if(f.droppedCaptureSamples)issues.add('Capture overrun: '+f.droppedCaptureSamples+' samples');
 if(f.gapRowsBefore)issues.add('Output queue gap: '+f.gapRowsBefore);
 if(power.some(x=>x<0||!Number.isFinite(x)))issues.add('Invalid FFT power');
 samples.push(f.endSample);rows.push(power);
 if(f.snapshot)iq.push(f.snapshot.slice());
 postMessage({kind:'progress',count:samples.length});
 if(samples.length>=pending.state.seconds*grid.fps)void finish().catch(e=>fail(String(e)));
}
self.onmessage=({data})=>{
 if(data.kind==='live'){live=data.live;return;}
 if(data.kind==='cancel'){pending=undefined;rows=[];samples=[];iq=[];return;}
 if(data.kind==='record'){
   if(!online||pending||performance.now()-last>1500)return fail('No current verified receiver data');
   pending=data.request as Request;deadline=performance.now()+pending.state.wait*1000;
   base={...info};issues=new Set();start=0;rows=[];samples=[];iq=[];return;
 }
 if(data.kind!=='connect')return;
 config=data.config;grid=geometry(config);info={};last=performance.now();
 ws=new WebSocket(data.url);ws.binaryType='arraybuffer';
 ws.onopen=()=>ws!.send(JSON.stringify({type:'connect',emi:true,snapshotIq:config.iq,centerFrequencyHz:grid.lo,
  sampleRate:grid.rate,gainReductionDb:config.gr,lnaState:config.lna,agcMode:'disabled',ifType:'zero',loMode:'auto',
  hardwareDcOffset:true,hardwareIqCorrection:true,dsp:{measure:true,fftSize:config.n,windowFunction:config.window,
  minDb:config.low,maxDb:config.high,frequencyShiftHz:0,demodulation:{dcRemove:false}}}));
 ws.onmessage=e=>{try{packet(e.data);}catch(err){fail(String(err));}};
 ws.onclose=()=>{if(ws)fail('Receiver disconnected');};
 ws.onerror=()=>fail('RSP1 connection failed');
};
setInterval(()=>{if(ws&&performance.now()-last>5000)fail('No current measurement frames');},500);
