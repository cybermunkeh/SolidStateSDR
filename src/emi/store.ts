import type {Project,Run} from './model';
const db=new Promise<IDBDatabase>((resolve,reject)=>{
 const open=indexedDB.open('SolidStateSDR-EMI',1);
 open.onupgradeneeded=()=>{for(const n of ['projects','runs','raw','views'])open.result.createObjectStore(n);};
 open.onerror=()=>reject(open.error);open.onsuccess=()=>resolve(open.result);
});
export async function read<T>(store:string,key?:string):Promise<T>{
 const d=await db;
 return new Promise((resolve,reject)=>{
   const table=d.transaction(store).objectStore(store);
   const request=key===undefined?table.getAll():table.get(key);
   request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
 });
}
export type Index=Omit<Project,'runs'>&{ids:string[]};
export async function save(p:Project,run?:Run,raw?:{power:Blob;iq?:Blob}){
 const {runs,...header}=p;
 return commit({...header,ids:runs.map(r=>r.id)},run,raw);
}
export async function commit(index:Index,run?:Run,raw?:{power:Blob;iq?:Blob}){
 const d=await db;
 return new Promise<void>((resolve,reject)=>{
   const tx=d.transaction(['projects','runs','raw'],'readwrite');
   tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error??Error('Storage failed'));
   if(run){
      tx.objectStore('runs').add(run,run.id);
      if(raw)tx.objectStore('raw').add(raw,run.id);
   }
   tx.objectStore('projects').put(index,index.id);
 });
}
export async function view(id:string,settings:unknown){
 const d=await db;d.transaction('views','readwrite').objectStore('views').put(settings,id);
}
export async function reopen(id:string):Promise<Project>{
 const {ids,...p}=await read<Index>('projects',id);
 return {...p,runs:await Promise.all(ids.map(k=>read<Run>('runs',k)))};
}
