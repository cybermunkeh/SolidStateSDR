import type { EspSdrControl } from '../types';
import { espCenterHz } from './EspSdrCapabilities';
import type { Rsp1IqDataPlane } from './Rsp1IqDataPlane';

type Setup = {requestType:'vendor'; recipient:'device'; request:number; value:number; index:number};
type Read = {status:string; data?:DataView};
interface Usb {
  configuration?: {interfaces:{interfaceNumber:number; alternate:{interfaceClass:number;endpoints:{type:string; direction:string; endpointNumber:number}[]}}[]};
  configurations:{configurationValue:number}[];
  open():Promise<void>;
  selectConfiguration(n:number):Promise<void>;
  claimInterface(n:number):Promise<void>;
  controlTransferIn(s:Setup,n:number):Promise<Read>;
  controlTransferOut(s:Setup,data?:Uint8Array):Promise<{status:string;bytesWritten:number}>;
  transferIn(endpoint:number,n:number):Promise<Read>;
  close():Promise<void>;
}
const setup=(request:number,value=0):Setup=>({requestType:'vendor',recipient:'device',index:0,request,value});
function payload(v:number,n:number){
  const b=new DataView(new ArrayBuffer(n));
  if(n===8)b.setBigUint64(0,BigInt(v),true);
  else b.setUint32(0,v,true);
  return new Uint8Array(b.buffer);
}

export function ingestBlock(b:DataView, plane:Rsp1IqDataPlane){
  if(b.byteLength!==4096 || b.getUint32(0,true)!==0x4b4c4245 || (b.getUint16(4,true)&~3))
    throw Error('Invalid Zephyr EBLK');
  const count=b.getUint16(6,true), first=Number(b.getBigUint64(8,true));
  if(!count || count>2040 || !Number.isSafeInteger(first+count)) throw Error('Invalid Zephyr IQ length or timestamp');
  plane.ingestUnsigned8(new Uint8Array(b.buffer,b.byteOffset+16,count*2),first,true);
}

export async function openZephyr(c:EspSdrControl, plane:Rsp1IqDataPlane, lost:(reason:string)=>void){
  const usb=(navigator as Navigator & {usb?:{requestDevice(o:{filters:{classCode:number}[]}):Promise<Usb>}}).usb;
  if(!usb || c.port!=='WINUSB') throw Error('Zephyr RX requires WebUSB on HTTPS or localhost.');
  const d=await usb.requestDevice({filters:[{classCode:255}]});
  let receiving=false, closed=false;
  async function out(code:number,value=0,data?:Uint8Array){
    const r=await d.controlTransferOut(setup(code,value),data);
    if(r.status!=='ok'||r.bytesWritten!==(data?.length??0))throw Error('Zephyr control failed: '+code);
  }
  async function read(code:number,n:number){
    const r=await d.controlTransferIn(setup(code),n);
    if(r.status!=='ok'||r.data?.byteLength!==n)throw Error('Unexpected Zephyr response');
    return r.data;
  }
  async function close(){
    if(closed)return;
    closed=true;
    window.removeEventListener('pagehide',hide);
    try{if(receiving)await out(2);}finally{await d.close();}
  }
  function hide(){void close().catch(()=>{});}
  await d.open();
  try{
    if(!d.configuration)await d.selectConfiguration(d.configurations[0].configurationValue);
    const iface=d.configuration?.interfaces.find(i=>i.alternate.interfaceClass===255 && i.alternate.endpoints.some(e=>e.direction==='in'&&e.type==='bulk'));
    const ep=iface?.alternate.endpoints.find(e=>e.direction==='in'&&e.type==='bulk');
    if(!iface||!ep)throw Error('No Zephyr bulk input');
    await d.claimInterface(iface.interfaceNumber);
    const info=await read(1,72);
    if(info.getUint32(0,true)!==0x52445345||info.getUint16(6,true)<72||info.getUint16(66,true)!==4096)
      throw Error('Not a compatible Zephyr SDR');
    const state=await read(10,50);
    if(state.getUint16(0,true)||(state.getUint16(48,true)&4))throw Error('Zephyr is busy');
    const hz=espCenterHz(c),rate=c.sampleRate;
    const rates=Array.from({length:Math.min(32,info.getUint16(60,true))},(_,i)=>info.getUint32(56,true)>>>i);
    if(!rates.includes(rate)||hz<Number(info.getBigUint64(40,true))||hz>Number(info.getBigUint64(48,true))||
       c.gainIndex < -1 || c.gainIndex>info.getUint16(62,true))throw Error('Unsupported frequency, gain or IQ rate');
    await out(2);
    await out(3,0,payload(hz,8));
    await out(4,0,payload(rate,4));
    await out(5,c.gainIndex&65535);
    await out(7,0,payload((c.bandwidthMhz??0)*1e6,4));
    await out(8,8);
    receiving=true;
    await out(2,1);
    window.addEventListener('pagehide',hide);
    const block=new Uint8Array(4096);
    async function pump(){
      while(!closed){
        let at=0;
        while(at<4096){
          const r=await d.transferIn(ep!.endpointNumber,4096-at);
          if(closed)return;
          if(r.status!=='ok'||!r.data?.byteLength)throw Error('Zephyr bulk read failed');
          block.set(new Uint8Array(r.data.buffer,r.data.byteOffset,r.data.byteLength),at);
          at+=r.data.byteLength;
        }
        ingestBlock(new DataView(block.buffer),plane);
      }
    }
    void pump().catch(async e=>{
      if(closed)return;
      await close().catch(()=>{});
      lost(String(e));
    });
    return close;
  }catch(e){await close().catch(()=>{});throw e;}
}
