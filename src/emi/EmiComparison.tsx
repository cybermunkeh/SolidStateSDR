import {useEffect,useMemo,useRef,useState} from 'react';
import {defaults,states,profiles,targets,ranges,modes,geometry,plan,latest,fields,fmt,db,mhz,type Project,type Step,type Run,type Info} from './model';
import {compare,values} from './analysis';
import {chart,initialView,name,notice,finding,left,right,type Kind} from './plots';
import {publish,rawExport} from './export';
import {read,reopen,view,type Index} from './store';
import './emi.css';

function fresh(profile=0,de=false):Project{
 const steps=states(profile,de);
 return {id:crypto.randomUUID(),title:profiles[profile][0]+' · '+new Date().toLocaleString(),profile,steps,config:{...defaults},plan:plan(steps,1,3),runs:[],mode:1,repeat:3};
}
const prefs={...initialView,threshold:3,a:'A',b:'B',expert:false};
type Preferences=typeof prefs;
type Props={url:string;busy:boolean;close:()=>void};
const german=['Live-Spektrum','A/B-Vergleich','A/B/A-Prüfung','A/B/A/B-Messung','Mehrere Zustände','Differenzspektrum','Wasserfallvergleich','EMI-Bericht'];
export default function EmiComparison({url,busy,close}:Props){
 const [p,set]=useState(()=>fresh()),[v,setView]=useState(prefs);
 const [projects,list]=useState<Index[]>([]),[slot,choose]=useState(0),[tab,show]=useState(1);
 const [connected,online]=useState(false),[link,setLink]=useState(false),[error,fail]=useState('');
 const [frame,setFrame]=useState<Float32Array>(),[device,setDevice]=useState<Info>({});
 const [faults,warn]=useState<string[]>([]),[started,begin]=useState(0),[time,tick]=useState(0),[count,progress]=useState(0);
 const [format,selectFormat]=useState('4K summary'),[exporting,status]=useState(''),[saving,setSaving]=useState(false);
 const [width,measure]=useState(1200),[inspect,focus]=useState(-1);
 const receiver=useRef<Worker>(),panel=useRef<HTMLDivElement>(null),current=useRef(p);
 const de=v.de,t=(en:string,ger:string)=>de?ger:en;
 const c=p.config,g=useMemo(()=>geometry(c),[c]),locked=link||!!p.runs.length;
 const step=p.steps.find(s=>s.id===p.plan[slot])??p.steps[0];
 const runs=useMemo(()=>latest(p),[p]),done=runs.length===p.plan.length;
 const r=useMemo(()=>compare(p,v.a,v.b,v.threshold),[p,v.a,v.b,v.threshold]);
 const top=r.groups[0],bin=v.marker>=0?Math.min(g.count-1,v.marker):top?.bin??Math.round((c.center-g.start)/g.width);
 const update=(patch:Partial<Preferences>)=>setView(old=>({...old,...patch}));
 function change(patch:Partial<Project>){
   const next={...current.current,...patch};
   if(!next.runs.length)next.plan=plan(next.steps,next.mode,next.repeat);
   current.current=next;set(next);choose(old=>Math.min(old,next.plan.length-1));
 }
 function edit(patch:Partial<Step>){change({steps:p.steps.map(s=>s.id===step.id?{...s,...patch}:s)});}
 function rf(patch:Partial<typeof c>){change({config:{...c,...patch}});update({marker:-1,from:0,to:1});}
 function disconnect(){
   receiver.current?.terminate();receiver.current=undefined;online(false);setLink(false);setFrame(undefined);begin(0);setSaving(false);setDevice({});warn([]);
 }
 async function refresh(){list((await read<Index[]>('projects')).reverse());}
 useEffect(()=>{
   void refresh().catch(e=>fail(String(e)));
   const observer=new ResizeObserver(([e])=>measure(Math.max(320,Math.round(e.contentRect.width))));
   observer.observe(panel.current!);
   return ()=>{observer.disconnect();receiver.current?.terminate();};
 },[]);
 useEffect(()=>{
   if(!started)return;
   const id=setInterval(()=>tick(Date.now()),200);return ()=>clearInterval(id);
 },[started]);
 useEffect(()=>{
   if(p.runs.length)void view(p.id,v).catch(e=>fail(String(e)));
 },[p.id,v,p.runs.length]);
 async function switchProject(next:Project){
   disconnect();current.current=next;set(next);choose(Math.min(latest(next).length,next.plan.length-1));show(next.mode);focus(-1);
   setView((await read<Preferences>('views',next.id))??{...prefs,de});fail('');
 }
 async function connect(){
   fail('');setLink(true);
   try{
     if(busy)throw Error('Stop normal RX first.');
     await window.fosphorNative?.ensureRsp1();
     const worker=new Worker(new URL('./capture.worker.ts',import.meta.url),{type:'module'});
     receiver.current=worker;
     worker.onerror=e=>{fail(e.message);disconnect();};
     worker.onmessage=async({data})=>{
       if(receiver.current!==worker)return;
       if(data.kind==='error'){fail(data.message);disconnect();return;}
       if(data.kind==='frame'){
         setFrame(data.power);setDevice(data.info);warn(data.faults);online(!data.faults.length);return;
       }
       if(data.kind==='progress'){progress(data.count);return;}
       if(data.kind==='saving'){setSaving(true);begin(0);return;}
       if(data.kind==='run'){
         const run:Run=data.run,old=current.current,next={...old,runs:[...old.runs,run]};
         begin(0);setSaving(true);
         try{
           current.current=next;set(next);await refresh();
           const missing=next.plan.findIndex((_,i)=>!next.runs.some(s=>s.slot===i));
           if(!run.issues.length&&missing>=0)choose(missing);
           show(next.mode);
         }catch(e){fail('Not saved: '+String(e));}finally{setSaving(false);}
       }
     };
     worker.postMessage({kind:'connect',config:c,url});
   }catch(e){disconnect();fail(String(e));}
 }
 async function record(){
   if(!connected||started||saving)return;
   setSaving(true);
   try{
     const storage=await navigator.storage.estimate();
     if(storage.quota && storage.quota-(storage.usage??0)<bytes*1.1)throw Error('Insufficient local storage');
     if(!receiver.current)return;
     const now=Date.now();tick(now);begin(now);progress(0);fail('');
     const {runs,...header}=p;
     receiver.current.postMessage({kind:'record',request:{state:step,slot,project:{...header,ids:runs.map(x=>x.id)}}});
   }catch(e){fail(String(e));}finally{setSaving(false);}
 }
 const bytes=step.seconds*g.fps*4*(g.count+(c.iq?c.n:0));
 const remaining=Math.max(0,step.wait-(time-started)/1000);
 const live=tab===0;
 useEffect(()=>{receiver.current?.postMessage({kind:'live',live});},[live,connected]);
 const display=useMemo(()=>({...v,marker:bin}),[v,bin]);
 const charts=useMemo(()=>{
   const kinds:Kind[]=live?['live']:tab===5?['delta']:tab===6?['water']:['overlay','delta','water'];
   return kinds.map(k=>({k,markup:chart(p,r,k,display,width,live||tab===5?390:tab===6?Math.max(460,r.runs.length*42):k==='overlay'?228:k==='water'?Math.max(172,r.runs.length*24):164,live?frame:undefined)}));
 },[p,r,display,width,tab,live,live?frame:null]);
 function zoom(factor:number,at=bin/g.count){
   const size=Math.max(Math.min(16/g.count,1),Math.min(1,(v.to-v.from)*factor));
   const from=Math.max(0,Math.min(1-size,at-size/2));
   update({from,to:from+size});
 }
 const errorConfig=!(c.low<c.high&&c.center-c.span/2>=1000&&c.center+c.span/2<=2e9&&c.gr>=20&&c.gr<=59&&Number.isInteger(c.gr)&&Number.isInteger(p.repeat)&&p.repeat>=1&&p.repeat<=12);
 const badTime=!(Number.isInteger(step.wait)&&step.wait>=0&&step.wait<=3600&&Number.isInteger(step.seconds)&&step.seconds>=1&&step.seconds<=300&&bytes<=384*1024**2);
 const label=(i:number)=>p.plan[i]+(p.plan.slice(0,i+1).filter(id=>id===p.plan[i]).length);
 const fmtBin=(arr?:Float32Array)=>fmt(db(arr?.[bin]??NaN));
 const run=p.runs[inspect]??p.runs.at(-1);
 const explanation=finding(p,r,de);
 function setMode(i:number){
   if(i>=1&&i<=4&&!locked){change({mode:i});choose(0);}
   show(i);
 }
 async function publishNow(){
   try{status('…');await publish(p,r,format,status);}catch(e){fail(String(e));}finally{status('');}
 }
 return <div className="emi" lang={de?'de':'en'}>
 <header>
  <b>EMI Comparison</b>
  <select aria-label="Project" disabled={!!started||saving} value={projects.some(x=>x.id===p.id)?p.id:''}
    onChange={e=>void reopen(e.target.value).then(switchProject).catch(err=>fail(String(err)))}>
    <option value="" disabled>{t('Open local project','Lokales Projekt öffnen')}</option>
    {projects.map(x=><option key={x.id} value={x.id}>{x.title}</option>)}
  </select>
  <button disabled={!!started||saving} onClick={()=>void switchProject(fresh(0,de))}>{t('New project','Neues Projekt')}</button>
  <span className="spacer"/>
  <button onClick={()=>update({expert:!v.expert})}>{v.expert?t('Simple View','Einfache Ansicht'):t('Expert View','Expertenansicht')}</button>
  <button onClick={()=>update({de:!de})}>{de?'EN':'DE'}</button>
  <button disabled={!!started||saving} onClick={()=>{disconnect();close();}}>{t('Return to RX','Zurück zum RX')}</button>
 </header>
 <nav>{modes.map((m,i)=><button key={m} aria-pressed={tab===i} disabled={locked&&i>=1&&i<=4&&i!==p.mode} onClick={()=>setMode(i)}>{de?german[i]:m}</button>)}</nav>
 <div className="emi-layout">
 <aside>
 <h3>{t('Measurement plan','Messplan')} · {(de?german:modes)[p.mode]}</h3>
 {locked&&<p>{mhz(c.center)} · {c.span/1e6} MHz · FFT {c.n} {c.window} · GR {c.gr} dB · LNA {c.lna} · {c.position} {c.distance} mm</p>}
 <fieldset disabled={locked||saving}>
 <input aria-label="Project title" value={p.title} onChange={e=>change({title:e.target.value})}/>
 <div className="pair">
 <label>{t('Profile','Profil')}<select value={p.profile} onChange={e=>{const profile=+e.target.value;change({profile,steps:states(profile,de),title:profiles[profile][0]+' · '+new Date().toLocaleString()});choose(0);update({a:'A',b:'B'});}}>
 {profiles.map(([s],i)=><option key={s} value={i}>{s}</option>)}</select></label>
 <label>{t('Cycles','Durchläufe')}<input type="number" min="1" max="12" value={p.repeat} onChange={e=>change({repeat:Math.min(12,Math.max(1,Math.floor(+e.target.value)))})}/></label>
 </div>
 <label>{t('Frequency profile','Frequenzprofil')}<select value="" onChange={e=>{const [center,span]=e.target.value.split(':').map(Number);rf({center,span:span||c.span});}}>
 <option value="" disabled>{mhz(c.center)} · {c.span/1e6} MHz</option>
 <optgroup label="HF Overview">{ranges.map(([a,b])=><option key={a} value={[(a+b)*5e5,(b-a)*1e6].join(':')}>{a}–{b} MHz</option>)}</optgroup>
 {['Audio Clock Investigation','Previous Interference Investigation'].map((s,i)=><optgroup label={s} key={s}>{targets.slice(i?6:0,i?9:6).map(f=><option value={Math.round(f*1e6)} key={f}>{f} MHz</option>)}</optgroup>)}</select></label>
 <div className="pair">
 <label>{t('Center · Hz','Mitte · Hz')}<input type="number" value={c.center} onChange={e=>rf({center:Math.round(+e.target.value)})}/></label>
 <label>Span<select value={c.span} onChange={e=>rf({span:+e.target.value})}>{[1e7,8e6,5e6,2e6,1e6,5e5,1e5,1e4].map(f=><option key={f} value={f}>{f>=1e6?f/1e6+' MHz':f/1000+' kHz'}</option>)}</select></label>
 <label>FFT<select value={c.n} onChange={e=>rf({n:+e.target.value})}>{[16384,32768,65536,131072,262144].map(n=><option key={n}>{n}</option>)}</select></label>
 <label>{t('Window','Fenster')}<select value={c.window} onChange={e=>rf({window:e.target.value as typeof c.window})}>{['hann','hamming','blackman','rectangular'].map(w=><option key={w}>{w}</option>)}</select></label>
 <label>GR · dB<input type="number" value={c.gr} min={20} max={59} onChange={e=>rf({gr:+e.target.value})}/></label>
 <label>LNA<select value={c.lna} onChange={e=>rf({lna:+e.target.value})}>{[0,1,2,3].map(n=><option key={n}>{n}</option>)}</select></label>
 <label>{t('Position','Messposition')}<input placeholder="LP10 · USB" value={c.position} onChange={e=>rf({position:e.target.value})}/></label>
 <label>{t('Distance · mm','Abstand · mm')}<input type="number" min="0" value={c.distance} onChange={e=>rf({distance:e.target.value})}/></label>
 </div>
 <details><summary>{t('Scale & storage','Skala & Speicher')}</summary><div className="pair">
 {(['low','high'] as const).map(k=><label key={k}>{k} · dBFS<input type="number" value={c[k]} onChange={e=>rf({[k]:+e.target.value})}/></label>)}</div>
 <label><input type="checkbox" checked={c.iq} onChange={e=>rf({iq:e.target.checked})}/> SigMF · {t('IQ snapshots, not continuous','IQ-Fenster, nicht kontinuierlich')} · {fmt(step.seconds*g.fps*c.n*4/1048576)} MiB</label></details>
 </fieldset>
 <p>{g.rate/1e6} MS/s · LO {mhz(g.lo)} · ENBW {fmt(g.rbw,2)} Hz · AGC off</p>
 {c.span>8e6&&<p className="warn">8 MHz {t('analogue passband · edges excluded','Analogbandbreite · Ränder ausgeschlossen')}</p>}
 {busy&&<p className="warn">{t('Stop RX before connecting.','Zuerst normalen Empfang stoppen.')}</p>}
 <button className="primary" disabled={!!started||saving||busy||errorConfig} onClick={()=>link?disconnect():void connect()}>{link?t('Disconnect','Trennen'):t('Connect RSP1 & lock','RSP1 verbinden & sperren')}</button>
 {errorConfig&&<p className="warn">Check range, GR 20–59 dB and scale.</p>}
 <h3>{t('Guided capture','Geführte Aufnahme')} · {runs.length}/{p.plan.length}</h3>
 <fieldset disabled={!!started||saving}>
 <select aria-label="Step" value={slot} onChange={e=>choose(+e.target.value)}>{p.plan.map((id,i)=><option key={i} value={i}>{runs.find(x=>x.slot===i)?'✓ ':''}{label(i)} · {name(p,id)}</option>)}</select>
 <input aria-label="State" disabled={runs.some(x=>x.state.id===step.id)} value={step.name} onChange={e=>edit({name:e.target.value})}/>
 <textarea aria-label="Instruction" rows={2} value={step.instruction} onChange={e=>edit({instruction:e.target.value})}/>
 <div className="pair">
 <label>{t('Settle · s','Warten · s')}<input type="number" min={0} value={step.wait} onChange={e=>edit({wait:+e.target.value})}/></label>
 <label>{t('Record · s','Dauer · s')}<input type="number" min={1} value={step.seconds} onChange={e=>edit({seconds:+e.target.value})}/></label>
 </div>
 <details><summary>{t('Notes & setup photo','Notizen & Foto')}</summary>
 <textarea placeholder={t('Notes','Notizen')} value={step.note} onChange={e=>edit({note:e.target.value})}/>
 <input type="file" key={slot} accept="image/jpeg,image/png,image/webp" onChange={e=>{
 const file=e.target.files?.[0];if(!file)return;if(file.size>5e6||!/^image\/(jpeg|png|webp)$/.test(file.type))return fail('JPEG, PNG, WebP · max 5 MB');
 const reader=new FileReader();reader.onload=()=>edit({photo:String(reader.result)});reader.readAsDataURL(file);
 }}/>{step.photo&&<img src={step.photo} alt="Probe setup" width="220"/>}</details>
 {!locked&&<button onClick={()=>{const s={...step,id:'S'+p.steps.length,name:'Custom '+p.steps.length,instruction:'',note:'',photo:undefined};change({steps:[...p.steps,s],mode:4});choose(p.steps.length);show(4);}}>+ {t('Add state','Zustand ergänzen')}</button>}
 </fieldset>
 <p>{fmt(bytes/1048576)} MiB · {t('Confirm only after boot completes.','Erst nach abgeschlossenem Neustart bestätigen.')}</p>
 {badTime&&<p className="warn">1–300 s · max 384 MiB / run</p>}
 {started?<><progress value={remaining?step.wait-remaining:count/g.fps} max={remaining?step.wait:step.seconds}/><p role="status">{remaining?t('Settling','Stabilisierung'):t('Recording','Aufnahme')} · {Math.ceil(remaining||Math.max(0,step.seconds-count/g.fps))} s</p>
 <button onClick={()=>{receiver.current?.postMessage({kind:'cancel'});begin(0);}}>{t('Cancel','Abbrechen')}</button></>:
 <button className="primary" disabled={!connected||saving||badTime||!step.name.trim()||!step.instruction.trim()} onClick={()=>void record()}>{saving?'…':runs.some(x=>x.slot===slot)?t('Confirm & repeat','Bestätigen & wiederholen'):t('Confirm state & capture','Zustand bestätigen & messen')}</button>}
 </aside>
 <main ref={panel}>
 <div className="emi-title"><div><h1>RF Interference Comparison</h1>
 <div className="legend"><span>{v.a} ━ {name(p,v.a)}</span> vs. <span>{v.b} ┄ {name(p,v.b)}</span>{r.bg&&' · 0 ··· Background'}</div></div>
 <strong>{link?(connected?t('Receiving','Empfang'):t('Checking RSP1','Prüfe RSP1')):t('Offline','Offline')} · {done?t('Plan complete','Plan abgeschlossen'):label(slot)}</strong></div>
 {(error||faults.length>0||r.invalid.length>0)&&<p role="alert" className="warn">{error} {faults.join(' · ')} {r.invalid.map(x=>label(x.slot)+': '+(x.issues.join(', ')||'Incompatible settings')).join('; ')}</p>}
 <div className="metrics">{[
 [top?(top.d>0?'+':'')+fmt(top.d)+' dB':'—',t('Largest repeatable change','Größte wiederholbare Änderung')],
 [top?mhz(g.start+top.bin*g.width):'—',t('Frequency of this change','Frequenz der Änderung')],
 [r.valid?fmt(r.band)+' dB':'—',t('Mean band power','Mittlere Bandleistung')+' · '+v.a+' − '+v.b],
 [r.repeated?r.groups.length:'—',t('Repeatable groups','Wiederholbare Gruppen')]
 ].map(([value,label])=><div key={label}><b>{value}</b><small>{label}</small></div>)}</div>
 <div className="tools">
 {(['a','b'] as const).map(k=><label key={k}>{k==='a'?'+':'−'} <select aria-label={'State '+k} value={v[k]} onChange={e=>update({[k]:e.target.value})}>{p.steps.map(s=><option disabled={s.id===v[k==='a'?'b':'a']} key={s.id} value={s.id}>{s.id}</option>)}</select></label>)}
 <label>{t('Threshold','Schwelle')} <input type="number" step={.5} min={0} value={v.threshold} onChange={e=>update({threshold:Math.max(0,+e.target.value)})}/> dB</label>
 <label><input type="checkbox" checked={v.spread} onChange={e=>update({spread:e.target.checked})}/> {t('Run min/max','Min/Max je Lauf')}</label>
 <button onClick={()=>zoom(.5)}>＋</button><button onClick={()=>zoom(2)}>−</button><button onClick={()=>update({from:0,to:1})}>1:1</button>
 <input aria-label="Frequency marker" type="range" min={0} max={g.count-1} value={bin} onChange={e=>update({marker:+e.target.value})}/>
 <span>{mhz(g.start+bin*g.width)} · {live?fmtBin(frame):fmtBin(r.A?.mean)+' / '+fmtBin(r.B?.mean)} dBFS {!live&&' · Δ '+fmt(r.dif[bin])+' dB'}</span>
 </div>
 {tab===7&&<section className="tools">
 <select aria-label="Export format" value={format} onChange={e=>selectFormat(e.target.value)}>{['4K summary','PNG 1080p','PNG 4K','SVG','PDF','CSV','JSON'].map(f=><option key={f}>{f}</option>)}</select>
 <button className="primary" disabled={!p.runs.length||!!exporting||!!started} onClick={()=>void publishNow()}>{exporting||'Export Publication Graphics'}</button>
 <span>{t('Full span · English · local files','Voller Bereich · Englisch · lokale Dateien')}</span></section>}
 <div className="evidence">
 {charts.map(({k,markup})=><div className="graph" key={k} role="img" aria-label={k+' · '+mhz(g.start+bin*g.width)}
 onPointerDown={e=>{const rect=e.currentTarget.getBoundingClientRect();const at=Math.max(0,Math.min(1,(e.clientX-rect.left-left)/(rect.width-left-right)));update({marker:Math.min(g.count-1,Math.floor((v.from+at*(v.to-v.from))*g.count))});}}
 dangerouslySetInnerHTML={{__html:markup}}/>)}
 </div>
 <p className="conclusion">{live?t('Live FFT · no automatic level scaling.','Live-FFT · feste Pegelskala.'):explanation}</p>
 <p>{t('Frequency is cycles per second. +3 dB ≈ twice the received power. Grey bars do not pass the repeatability screen. This is not a significance test.','Frequenz bedeutet Schwingungen pro Sekunde. +3 dB ≈ doppelte Empfangsleistung. Grau: Kriterium nicht erfüllt. Kein Signifikanztest.')}</p>
 <p>{de?'Diese Messungen beschreiben HF-Emissionen unter den geprüften Bedingungen. Sie messen weder Taktjitter noch Audioverzerrungen oder hörbare Klangqualität.':notice}</p>
 {p.runs.length>0&&<p className="warn">{t('Check LO and passband edges. Clock labels are references, not source identification.','LO und Bandränder prüfen. Taktmarken sind Referenzen, keine Quellenbestimmung.')} {[...new Set(runs.flatMap(x=>x.warnings.slice(2)))].join(' · ')}</p>}
 {v.expert&&<>
 <h3>{t('Runs & quality','Durchläufe & Qualität')}</h3>
 <div className="tools"><select aria-label="Individual run" value={inspect<0?p.runs.length-1:inspect} onChange={e=>focus(+e.target.value)}>{p.runs.map((x,i)=><option key={x.id} value={i}>{label(x.slot)} · {x.utc} {runs.includes(x)?'':'(archive)'}</option>)}</select>
 {run&&['CSV','FFT',...(run.config.iq?['SigMF']:[])].map(f=><button key={f} onClick={()=>void rawExport(run,f).catch(e=>fail(String(e)))}>{f}</button>)}</div>
 <pre>{JSON.stringify({applied:run?.info??device,requested:c,binHz:g.width,ENBW:g.rbw,hop:g.hop,overlap:Math.max(0,1-g.hop/c.n),average:'linear power',input:'RSP1 fixed',frames:run?.samples.length,issues:run?.issues,warnings:run?.warnings,note:run?.state.note},null,1)}</pre>
 {run?.state.photo&&<img src={run.state.photo} width="230" alt="Probe setup"/>}
 {run&&<p>{fields.map((key,i)=>key+': '+fmt(values(run,bin)[i],i<9?12:2)).join(' · ')} · linear power / dB / seconds</p>}
 {runs.map(x=><p key={x.id}>{label(x.slot)} · {fmtBin(x.stats.mean)} dBFS · {x.samples.length} FFT · {fmt(x.elapsed)} s</p>)}
 <h3>{t('Candidates · hypotheses only','Kandidaten · nur Hypothesen')}</h3>
 {r.groups.slice(0,12).map(q=><button key={q.bin} onClick={()=>update({marker:q.bin})}>{mhz(g.start+q.bin*g.width)} · {fmt(q.d)} dB · {q.end-q.start>=8?'broad':'narrow'} · {r.left.length}/{r.right.length} runs</button>)}
 {r.combs.map((q,i)=>q&&<p key={i}>{i?v.b:v.a}: {q.count} lines · {mhz(q.start)} – {mhz(q.end)} · spacing {fmt(q.spacing)} Hz · RMS error {fmt(q.rms)} Hz · match {fmt(q.quality*100)}% · {q.harmonic?'possible harmonic fundamental':'possible repetition'} {fmt(q.spacing)} Hz</p>)}
 {r.shifts.slice(0,6).map(([a,b])=><p key={a}>Possible shift: {mhz(g.start+a*g.width)} → {mhz(g.start+b*g.width)}</p>)}
 {r.peaks.map((ps,i)=><p key={i}>{i?v.b:v.a} · {ps.length} peaks ≥10 dB above local floor · {ps.slice(0,6).map(j=>mhz(g.start+j*g.width)).join(', ')}</p>)}
 {runs.map(x=>{const bins=Array.from(x.stats.period.keys()).filter(i=>x.stats.snr[i]>=8&&(x.stats.spread[i]>15||x.stats.period[i]>0)).slice(0,5);
 return bins.length?<p key={x.id}>{label(x.slot)} · {bins.map(i=>mhz(g.start+i*g.width)+(x.stats.period[i]?' possible period '+fmt(x.stats.period[i],3)+' s':' intermittent candidate')).join('; ')}</p>:null;})}
 </>}
 </main></div></div>;
}
