import {db,delta,fields,geometry,latest,sameSetup,validateDuration,quality,type Project,type Stats,type Run} from './model';

function quantile(a:Float32Array,q:number){
 const pos=(a.length-1)*q,i=Math.floor(pos);
 return a[i]+(a[Math.ceil(pos)]-a[i])*(pos-i);
}
export function summarize(rows:Float32Array[],fps:number):Stats{
 const n=rows[0].length, m=rows.length;
 const s=Object.fromEntries(fields.map(f=>[f,new Float32Array(n)])) as Stats;
 const sorted=new Float32Array(m);
 for(let i=0;i<n;i++){
   let mean=0,m2=0;
   for(let j=0;j<m;j++){
     const v=rows[j][i],d=v-mean;
     mean+=d/(j+1);m2+=d*(v-mean);sorted[j]=v;
   }
   sorted.sort();
   s.mean[i]=mean;s.sd[i]=Math.sqrt(m2/m);s.min[i]=sorted[0];s.max[i]=sorted[m-1];
   s.median[i]=quantile(sorted,.5);s.p05[i]=quantile(sorted,.05);
   s.p95[i]=quantile(sorted,.95);s.p99[i]=quantile(sorted,.99);
   s.spread[i]=delta(s.p95[i],s.p05[i]);
 }
 for(let i=0;i<n;i++){
   const near=[];
   for(let j=Math.max(0,i-16);j<=Math.min(n-1,i+16);j++)if(Math.abs(j-i)>2)near.push(s.mean[j]);
   near.sort((a,b)=>a-b);
   s.floor[i]=near[Math.floor(near.length/2)]??NaN;
   s.snr[i]=delta(s.mean[i],s.floor[i]);
   if(s.snr[i]<8||m<16||s.mean[i]<s.mean[i-1]||s.mean[i]<s.mean[i+1])continue;
   let best=.75;
   for(let lag=2;lag<=Math.min(64,m/4);lag++){
     let xy=0,xx=0,yy=0;
     for(let j=lag;j<m;j++){
       const x=rows[j][i]-s.mean[i],y=rows[j-lag][i]-s.mean[i];
       xy+=x*y;xx+=x*x;yy+=y*y;
     }
     const r=xy/Math.sqrt(xx*yy);
     if(r>best){best=r;s.period[i]=lag/fps;}
   }
 }
 return s;
}
export function reduceRow(a:Float32Array,columns=1600){
 const out=new Float32Array(Math.min(columns,a.length));
 for(let i=0;i<a.length;i++){const j=Math.floor(i*out.length/a.length);out[j]=Math.max(out[j],a[i]);}
 return out;
}
export function comb(lines:number[],tol:number){
 const peaks=lines.slice(0,80).sort((a,b)=>a-b);
 let best:{spacing:number;count:number;start:number;end:number;rms:number;quality:number;harmonic:boolean}|undefined;
 for(let i=0;i<peaks.length;i++)for(let j=i+1;j<peaks.length;j++){
   const spacing=peaks[j]-peaks[i]; if(spacing<=4*tol)continue;
   let count=2,sum=0,end=peaks[j];
   for(let k=j+1;k<peaks.length;k++){
     const e=peaks[k]-peaks[i]-spacing*count;
     if(e>tol)break;
     if(Math.abs(e)<=tol){count++;sum+=e*e;end=peaks[k];}
   }
   const rms=Math.sqrt(sum/count);
   if(count>=4&&(!best||count>best.count||(count===best.count&&rms<best.rms)))
     best={spacing,count,start:peaks[i],end,rms,quality:1-rms/tol,harmonic:Math.abs(peaks[i]-Math.round(peaks[i]/spacing)*spacing)<=tol};
 }
 return best;
}
export function pooled(rs:Run[]){
 if(!rs.length)return;
 const mean=new Float32Array(rs[0].stats.mean.length),lo=mean.slice(),hi=mean.slice();
 lo.fill(Infinity);
 for(const r of rs)for(let i=0;i<mean.length;i++){
   const v=r.stats.mean[i];mean[i]+=v/rs.length;lo[i]=Math.min(lo[i],v);hi[i]=Math.max(hi[i],v);
 }
 return {mean,lo,hi};
}
export function compare(p:Project,a:string,b:string,threshold:number){
 const g=geometry(p.config),all=latest(p),invalid=all.filter(r=>r.issues.length||quality(r.config,r.info).length||
 validateDuration(r.state.seconds,g,r.samples).length||r.stats.mean.length!==g.count||JSON.stringify(r.config)!==JSON.stringify(p.config)||!sameSetup(all[0],r));
 const runs=all.filter(r=>!invalid.includes(r));
 const left=runs.filter(r=>r.state.id===a),right=runs.filter(r=>r.state.id===b);
 const A=pooled(left),B=pooled(right),bg=pooled(runs.filter(r=>r.state.id==='0'));
 const valid=!!A&&!!B&&a!==b&&!invalid.length;
 const complete=valid&&p.plan.every((id,i)=>runs.some(r=>r.slot===i&&r.state.id===id));
 const repeated=complete&&left.length>1&&right.length>1;
 const dif=new Float32Array(g.count).fill(NaN),flags=new Int8Array(g.count);
 const groups:{start:number;end:number;bin:number;d:number}[]=[];
 const peaks:number[][]=[[],[]];
 let sumA=0,sumB=0;
 if(valid&&A&&B)for(let i=0;i<g.count;i++){
   const d=dif[i]=delta(A.mean[i],B.mean[i]);
   const off=Math.abs(g.start+g.width*i-g.lo);
   if(off<g.width*2||off>=Math.min(+left[0].info.bw*500,g.rate*.49))continue;
   sumA+=A.mean[i];sumB+=B.mean[i];
   for(let k=0;k<2;k++){
     const s=k?B:A,run=k?right[0]:left[0];
     if(s.mean[i]>s.mean[i-1]&&s.mean[i]>=s.mean[i+1]&&delta(s.mean[i],run.stats.floor[i])>=10)peaks[k].push(i);
   }
   if(!repeated||!Number.isFinite(d)||Math.abs(d)<threshold||
      Math.abs(d)<=Math.max(delta(A.hi[i],A.lo[i]),delta(B.hi[i],B.lo[i]))||
      !(A.lo[i]>B.hi[i]||B.lo[i]>A.hi[i]))continue;
   flags[i]=Math.sign(d);
   const last=groups.at(-1);
   if(last&&i-last.end<=2&&Math.sign(last.d)===flags[i]){
     last.end=i;if(Math.abs(d)>Math.abs(last.d)){last.bin=i;last.d=d;}
   }else groups.push({start:i,end:i,bin:i,d});
 }
 groups.sort((x,y)=>Math.abs(y.d)-Math.abs(x.d));
 const shifts:number[][]=[];
 for(const i of peaks[0].slice(0,200)){
   const j=peaks[1].find(j=>Math.abs(j-i)<=10);
   if(j!==undefined&&Math.abs(j-i)>1&&flags[i]>0&&flags[j]<0)shifts.push([i,j]);
 }
 const combs=peaks.map((ps,k)=>comb(ps.sort((i,j)=>(k?B!:A!).mean[j]-(k?B!:A!).mean[i]).map(i=>g.start+i*g.width),g.width*1.5));
 return {g,runs,left,right,invalid,A,B,bg,dif,flags,groups,band:delta(sumA,sumB),valid,complete,repeated,combs,peaks,shifts,threshold,a,b};
}
export type Result=ReturnType<typeof compare>;
export function values(r:Run,i:number){
 return fields.map(f=>r.stats[f][i]);
}
export function csv(r:Run){
 const g=geometry(r.config);
 const rows=['frequency_Hz,mean_linear,min_linear,max_linear,sd_linear,p05_linear,median_linear,p95_linear,p99_linear,floor_linear,snr_dB,p95_p05_dB,period_s,mean_dBFS'];
 for(let i=0;i<g.count;i++)rows.push([g.start+g.width*i,...values(r,i),db(r.stats.mean[i])].join(','));
 return rows.join('\r\n');
}
