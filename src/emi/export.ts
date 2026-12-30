import {csv,type Result} from './analysis';
import {type Project,type Run,fmt,mhz,db} from './model';
import {initialView,chart,name,notice,svg,text,finding,orange,blue,grey,type Kind} from './plots';
import {read} from './store';

export function download(blob:Blob,filename:string){
 const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=filename;a.click();
 setTimeout(()=>URL.revokeObjectURL(a.href),60000);
}
export function metadata(p:Project,r:Result){
 return JSON.stringify({...p,runs:p.runs.map(({stats,water,...m})=>({...m,columns:stats.mean.length,waterRows:water.length})),
 grid:r.g,threshold:r.threshold,selected:[r.a,r.b],invalid:r.invalid.map(x=>x.id),groups:r.groups,combs:r.combs,shifts:r.shifts,
 units:'uncalibrated dBFS, linear normalized FFT power',caveat:notice},null,2);
}
export function summaryCsv(r:Result){
 const lines=['frequency_Hz,A_linear,B_linear,background_linear,A_minus_B_dB,reproducible_direction'];
 for(let i=0;i<r.g.count;i++)lines.push([r.g.start+i*r.g.width,r.A?.mean[i],r.B?.mean[i],r.bg?.mean[i],Number.isFinite(r.dif[i])?r.dif[i]:'',r.repeated?r.flags[i]:''].join(','));
 return lines.join('\r\n');
}
const titles=['Measurement Setup','Background RF Spectrum','State A','State B','Direct Spectrum Comparison','Differential Spectrum','Time-Domain Waterfall Comparison','Reproducibility Analysis','Detected Interference Components','RF Interference Comparison'];
export function figure(p:Project,r:Result,num:number){
 const c=p.config,g=r.g,a=name(p,r.a),b=name(p,r.b);
 const label=num===3?a:num===4?b:titles[num-1];
 const duration=r.runs.map(run=>run.state.id+':'+fmt(run.elapsed,1)+'s').join('  ');
 let out=text(54,48,'SOLIDSTATESDR     /     FIGURE '+num+'     /     '+(p.runs[0]?.utc??'No acquisition')+'     /     '+p.title,grey,20)
  +text(54,107,label,'#fff',41)+text(54,151,r.a+' ━ '+a,orange,23)+text(710,151,r.b+' ┄ '+b,blue,23)+text(1430,151,'0 ··· Background',grey,23);
 const plot=(type:Kind,y:number,h:number)=>'<g transform="translate(46 '+y+')">'+chart(p,r,type,{...initialView,spread:num===8},1820,h)+'</g>';
 const note=(s:string,y:number)=>text(58,y,s,'#d7e4f0',21);
 if(num===1){
   out+=text(58,220,p.title,'#fff',32);
   p.steps.slice(0,8).forEach((s,i)=>{out+=note(s.id+'   '+s.name+'  ·  '+s.instruction,280+i*58);});
   const photo=p.runs.find(run=>run.state.photo)?.state.photo;
   if(photo&&/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(photo))out+='<image x="1300" y="220" width="545" height="490" href="'+photo+'"/>';
 }else if(num===9){
   out+=note('Frequency                    '+r.a+' / '+r.b+' (dBFS)                 Δ dB                 Power ratio                  Width (bins)',224);
   r.groups.slice(0,11).forEach((q,i)=>{
    const y=275+38*i;out+=text(58,y,mhz(g.start+q.bin*g.width),'#fff',22)+text(354,y,fmt(db(r.A!.mean[q.bin]))+' / '+fmt(db(r.B!.mean[q.bin])),grey,22)+text(660,y,fmt(q.d),q.d>0?orange:blue,22)+text(910,y,fmt(10**(Math.abs(q.d)/10))+'×',grey,22)+text(1240,y,q.end-q.start+1,grey,22);
   });
   r.combs.forEach((v,i)=>{if(v)out+=note('Hypothesis '+(i?r.b:r.a)+': '+v.count+' lines · '+fmt(v.spacing)+' Hz spacing · RMS residual '+fmt(v.rms)+' Hz',720+32*i);});
 }else if(num===10)out+=plot('overlay',175,245)+plot('delta',425,176)+plot('water',608,192);
 else out+=plot((['','bg','A','B','overlay','delta','water','repeat'] as const)[num-1] as Kind,190,595);
 out+=note(finding(p,r),831)+note('RSP1  /  '+mhz(g.start)+' – '+mhz(g.start+g.count*g.width)+'  /  '+c.n+' FFT · '+c.window+'  /  ENBW '+fmt(g.rbw,2)+' Hz  /  GR '+c.gr+' dB · LNA '+c.lna+'  /  uncalibrated',877);
 out+=note('Probe: '+(c.position||'not specified')+' · '+(c.distance||'unknown')+' mm  /  '+duration.slice(0,110),914);
 out+=note('Selection: '+r.threshold+' dB + empirical spread · not a significance test. LO '+mhz(g.lo)+' and filter edges require caution.',953);
 out+=text(58,1018,notice,grey,19);
 return svg(1920,1080,out);
}
async function raster(source:string,width:number){
 const img=new Image(),url=URL.createObjectURL(new Blob([source],{type:'image/svg+xml'}));
 try{
  img.src=url;await img.decode();
  const c=document.createElement('canvas');c.width=width;c.height=width*9/16;
  c.getContext('2d')!.drawImage(img,0,0,c.width,c.height);return c;
 }finally{URL.revokeObjectURL(url);}
}
const encode=(c:HTMLCanvasElement,type:string)=>new Promise<Blob>((resolve,reject)=>c.toBlob(b=>b?resolve(b):reject(Error('Image encoding failed')),type,.96));
// One image XObject per landscape page. Offsets refer to binary bytes, not JS characters.
export function pdf(images:Blob[]){
 const parts:BlobPart[]=[],offsets=[0];let length=0;
 function add(value:string|Blob){parts.push(value);length+=typeof value==='string'?value.length:value.size;}
 function obj(n:number,body:string){offsets[n]=length;add(n+' 0 obj\n'+body+'\n');}
 add('%PDF-1.4\n');obj(1,'<< /Type /Catalog /Pages 2 0 R >>\nendobj');
 obj(2,'<< /Type /Pages /Count '+images.length+' /Kids ['+images.map((_,i)=>(3+i*3)+' 0 R').join(' ')+'] >>\nendobj');
 images.forEach((image,i)=>{
   const n=3+i*3,stream='q 960 0 0 540 0 0 cm /Im Do Q\n';
   obj(n,'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 960 540] /Resources << /XObject << /Im '+(n+1)+' 0 R >> >> /Contents '+(n+2)+' 0 R >>\nendobj');
   obj(n+1,'<< /Type /XObject /Subtype /Image /Width 1920 /Height 1080 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length '+image.size+' >>\nstream');
   add(image);add('\nendstream\nendobj\n');
   obj(n+2,'<< /Length '+stream.length+' >>\nstream\n'+stream+'endstream\nendobj');
 });
 const xref=length;add('xref\n0 '+offsets.length+'\n0000000000 65535 f \n');
 for(const off of offsets.slice(1))add(String(off).padStart(10,'0')+' 00000 n \n');
 add('trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n');
 return new Blob(parts,{type:'application/pdf'});
}
export async function publish(p:Project,r:Result,format:string,progress:(s:string)=>void){
 if(format==='JSON')return download(new Blob([metadata(p,r)]),'EMI.json');
 if(format==='CSV')return download(new Blob([summaryCsv(r)]),'EMI.csv');
 const images:Blob[]=[];
 for(let i=format==='4K summary'?10:1;i<=(format==='4K summary'?10:9);i++){
   progress('Figure '+i);const source=figure(p,r,i),file='EMI-'+i;
   if(format==='SVG')download(new Blob([source],{type:'image/svg+xml'}),file+'.svg');
   else{
     const canvas=await raster(source,format.includes('4K')?3840:1920);
     if(format==='PDF')images.push(await encode(canvas,'image/jpeg'));
     else download(await encode(canvas,'image/png'),file+'.png');
   }
   await new Promise(resolve=>setTimeout(resolve,150));
 }
 if(images.length)download(pdf(images),'EMI-report.pdf');
}
export async function rawExport(run:Run,format:string){
 if(format==='CSV')return download(new Blob([csv(run)]),run.id+'.csv');
 const raw=await read<{power:Blob;iq?:Blob}>('raw',run.id);
 if(format==='FFT')return download(raw.power,run.id+'.f32');
 if(!raw.iq)throw Error('No IQ snapshots');
 const n=run.config.n;
 const meta={global:{'core:datatype':'ci16_le','core:version':'1.0.0','core:sample_rate':+run.info.outputRate,
  'core:description':'Non-contiguous FFT windows; global_index is original stream position.'},
  captures:run.samples.map((end,i)=>({'core:sample_start':i*n,'core:global_index':end-n,'core:frequency':+run.info.lo})),annotations:[]};
 download(raw.iq,run.id+'.sigmf-data');download(new Blob([JSON.stringify(meta,null,2)]),run.id+'.sigmf-meta');
}
