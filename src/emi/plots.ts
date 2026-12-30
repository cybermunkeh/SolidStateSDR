import {clocks,db,fmt,mhz,type Project,type Run} from './model';
import {type Result} from './analysis';
export const orange='#ffac55',blue='#62b8ff',grey='#a1aeb9';
export const esc=(s:unknown)=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export const text=(x:number,y:number,value:unknown,color='#deebf3',size=15,anchor='start')=>
 '<text x="'+x+'" y="'+y+'" text-anchor="'+anchor+'" font-size="'+size+'" fill="'+color+'">'+esc(value)+'</text>';
export function svg(w:number,h:number,body:string){
 return '<svg xmlns="http://www.w3.org/2000/svg" width="'+w+'" height="'+h+'" viewBox="0 0 '+w+' '+h+'" style="font-family:Segoe UI,Arial,sans-serif;font-variant-numeric:tabular-nums"><rect width="100%" height="100%" fill="#0b141e"/>'+body+'</svg>';
}
export const notice='These measurements characterize RF emissions and their changes under the tested conditions. They do not directly measure clock jitter, audio distortion or audible sound quality.';
export const name=(p:Project,id:string)=>p.steps.find(s=>s.id===id)?.name??id;
export function finding(p:Project,r:Result,de=false){
 if(r.invalid.length)return de?'Technisch ungültig oder geänderte Einstellungen. Betroffene Läufe wiederholen.':'Invalid or incompatible measurements. Repeat the flagged runs.';
 if(!r.repeated)return de?'Für Reproduzierbarkeit: Messplan abschließen und beide Zustände unabhängig wiederholen.':'Complete the plan and repeat both states independently to assess reproducibility.';
 const top=r.groups[0];
 if(!top)return de?'Keine Gruppe erfüllt Schwelle und Streukriterium.':'No group exceeds both the threshold and observed variation.';
 const more=name(p,top.d>0?r.a:r.b),less=name(p,top.d>0?r.b:r.a);
 return mhz(r.g.start+top.bin*r.g.width)+' · '+more+' / '+less+' · '+fmt(Math.abs(top.d))+' dB · '+fmt(10**(Math.abs(top.d)/10))+
 (de?'× so viel empfangene HF-Leistung. Getrennte Wertebereiche in ':'× received RF power. Non-overlapping run ranges in ')+r.left.length+' + '+r.right.length+(de?' Durchläufen.':' runs.');
}
export type View={from:number;to:number;spread:boolean;de:boolean;marker:number};
export const initialView:View={from:0,to:1,spread:false,de:false,marker:-1};
export const left=88,right=22;
export function color(dbValue:number,low:number,high:number){
 const t=Math.max(0,Math.min(1,(dbValue-low)/(high-low)));
 return Number.isFinite(t)?[Math.round(9+245*t*t),Math.round(17+211*t),Math.round(34+160*Math.sin(t*2.7))]:[0,0,0];
}
const heatCache=new WeakMap<Run,{key:string;url:string}>();
function heat(run:Run,v:View,w:number,low:number,high:number){
 const key=[v.from,v.to,w,low,high].join(':');
 const cached=heatCache.get(run);if(cached?.key===key)return cached.url;
 const c=document.createElement('canvas');c.width=w;c.height=run.water.length;
 const ctx=c.getContext('2d')!,im=ctx.createImageData(w,c.height);
 run.water.forEach((row,y)=>{
  for(let x=0;x<w;x++){
   const k=Math.floor((v.from+x/w*(v.to-v.from))*row.length);
   const j=4*(y*w+x);im.data.set(color(db(row[k]),low,high),j);im.data[j+3]=255;
  }
 });
 ctx.putImageData(im,0,0);const url=c.toDataURL();heatCache.set(run,{key,url});return url;
}
export type Kind='overlay'|'delta'|'water'|'A'|'B'|'bg'|'repeat'|'live';
export function chart(p:Project,r:Result,kind:Kind,v:View,W=1320,H=215,live?:Float32Array){
 const {g}=r, {low,high}=p.config, w=W-left-right, h=H-62, top=30;
 const from=Math.floor(v.from*g.count),to=Math.min(g.count,Math.ceil(v.to*g.count)),n=to-from;
 const x=(i:number)=>left+(i-from)/n*w;
 const diff=kind==='delta',water=kind==='water',de=v.de;
 const lim=diff?Math.max(10,Math.ceil(r.dif.reduce((m,d)=>Number.isFinite(d)?Math.max(m,Math.abs(d)):m,0)/5)*5):0;
 const y=(d:number)=>top+h*(diff?(lim-d)/(2*lim):(high-d)/(high-low));
 const line=(a:number,b:number,c:number,d:number,col='#293b4b',extra='')=>'<path d="M'+a+' '+b+'L'+c+' '+d+'" stroke="'+col+'" '+extra+'/>';
 const label=water?(de?'Wasserfall':'Waterfall'):diff?(de?'Differenz':'Difference')+' '+r.a+' − '+r.b:kind==='live'?'Live':kind==='repeat'?(de?'Einzelmessungen':'Individual runs'):(de?'Spektrum':'Spectrum');
 let out=text(12,19,label+' · '+(diff?'dB':'dBFS'),grey,15);
 const chartBody:string[]=[];
 if(!water)for(let k=0;k<=4;k++){
   const yy=top+h*k/4,d=diff?lim*(1-k/2):high-(high-low)*k/4;
   out+=text(left-10,yy+5,fmt(d,1),grey,13,'end')+line(left,yy,W-right,yy,diff&&k===2?'#9aaab8':'#263645');
 }
 const ticks=Math.max(2,Math.floor(w/150));
 for(let k=0;k<=ticks;k++){
   const idx=from+n*k/ticks,xx=x(idx);
   out+=line(xx,top,xx,top+h)+text(xx,H-9,fmt((g.start+idx*g.width)/1e6,n*g.width<1e5?6:4)+' MHz',grey,13,k===ticks?'end':k?'middle':'start');
 }
 if(water){
   const runs=r.runs, total=runs.reduce((a,b)=>a+b.elapsed+b.state.wait,0);
   let t=0;
   for(const run of runs){
     const y0=top+t*h/total;
     t+=run.state.wait;
     const y1=top+t*h/total,dy=run.elapsed*h/total;
     chartBody.push('<rect x="'+left+'" y="'+y0+'" width="'+w+'" height="'+(y1-y0)+'" fill="#243441"/>');
     if(y1-y0>13)chartBody.push(text(left+5,y0+12,'↔ '+run.state.wait+' s '+(de?'Stabilisierung':'settle'),grey,12));
     chartBody.push('<image x="'+left+'" y="'+y1+'" width="'+w+'" height="'+dy+'" preserveAspectRatio="none" href="'+heat(run,v,Math.min(1600,Math.floor(w)),low,high)+'"/>');
     out+=text(left-8,y1+Math.min(14,dy*.75),run.state.id+' · '+fmt(t,0)+' s','#e2edf4',12,'end');
     t+=run.elapsed;
   }
   for(let j=0;j<100;j++)out+='<rect x="'+(W-288+j*2)+'" y="9" width="2.1" height="9" fill="rgb('+color(low+(high-low)*j/99,low,high).join(',')+')"/>';
   out+=text(W-296,19,low,grey,13,'end')+text(W-80,19,high+' dBFS',grey,13);
 }else if(diff&&r.valid){
   const strokes=['','',''];
   for(let k=0;k<Math.min(n,w);k++){
     const a=from+Math.floor(k*n/Math.min(n,w)),b=from+Math.floor((k+1)*n/Math.min(n,w));
     let i=a;
     for(let j=a+1;j<b;j++)if(Math.abs(r.flags[j])>Math.abs(r.flags[i])||(r.flags[j]===r.flags[i]&&Math.abs(r.dif[j])>Math.abs(r.dif[i])))i=j;
     if(Number.isFinite(r.dif[i]))strokes[r.flags[i]+1]+='M'+x(i).toFixed(1)+' '+y(0)+'V'+y(r.dif[i]).toFixed(1);
   }
   strokes.forEach((d,i)=>chartBody.push('<path d="'+d+'" stroke="'+[blue,'#75818e',orange][i]+'" stroke-width="'+Math.max(1,w/n*.8)+'"/>'));
   const main=r.groups.find(q=>q.bin>=from&&q.bin<to);
   if(main&&W>520)out+=text(W-right,19,mhz(g.start+main.bin*g.width)+'  |  '+(W>850?r.a+' '+fmt(db(r.A!.mean[main.bin]))+' / '+r.b+' '+fmt(db(r.B!.mean[main.bin]))+' dBFS · '+r.left.length+' + '+r.right.length+' runs  |  ':'')+fmt(main.d)+' dB  |  '+fmt(10**(Math.abs(main.d)/10))+'×  '+(main.d>0?r.a:r.b),main.d>0?orange:blue,14,'end');
 }else if(!diff){
   const trace=(arr:Float32Array|undefined,col:string,dash:string,opacity=1)=>{
     if(!arr)return;
     let path='';
     const m=Math.min(n,Math.floor(w));
     for(let k=0;k<m;k++){
       let peak=0;
       for(let j=from+Math.floor(k*n/m);j<from+Math.floor((k+1)*n/m);j++)peak=Math.max(peak,arr[j]);
       if(peak>0)path+=(path?'L':'M')+(left+w*k/m).toFixed(1)+' '+y(db(peak)).toFixed(1);
     }
     chartBody.push('<path d="'+path+'" stroke="'+col+'" stroke-width="1.25" fill="none" stroke-dasharray="'+dash+'" opacity="'+opacity+'"/>');
   };
   if(kind==='repeat')r.runs.forEach((run,i)=>trace(run.stats.mean,run.state.id===r.a?orange:run.state.id===r.b?blue:grey,i%2?'4 3':'none',.8));
   if(kind==='live')trace(live,'#89e3bd','none');
   for(const [key,series,col,dash] of [['bg',r.bg,grey,'2 4'],['A',r.A,orange,'none'],['B',r.B,blue,'7 3']] as const){
     if(!series||!(kind==='overlay'||kind===key))continue;
     if(v.spread){trace(series.lo,col,'2 2',.45);trace(series.hi,col,'2 2',.45);}
     trace(series.mean,col,dash);
   }
   for(const f of clocks){
    const i=(f*1e6-g.start)/g.width;
    if(i>from&&i<to)chartBody.push(line(x(i),top,x(i),top+h,'#8a98ab','stroke-dasharray="3 5"')+text(x(i)+3,top+14,f+' ref',grey,12));
   }
 }
 if(v.marker>=from&&v.marker<to)chartBody.push(line(x(v.marker),top,x(v.marker),top+h,'#fff','stroke-dasharray="3 5" opacity=".65"'));
 if(!(water?r.runs.length:diff?r.valid:kind==='live'?live:kind==='bg'?r.bg:kind==='A'?r.A:kind==='B'?r.B:r.runs.length))
   out+=text(left+w/2,top+h/2,de?'Keine gültigen Messdaten':'No valid measurements',grey,16,'middle');
 return svg(W,H,out+'<svg x="'+left+'" y="'+top+'" width="'+w+'" height="'+h+'" viewBox="'+left+' '+top+' '+w+' '+h+'">'+chartBody.join('')+'</svg>');
}
