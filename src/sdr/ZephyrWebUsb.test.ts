import { expect, test, vi } from 'vitest';
import { ingestBlock, openZephyr } from './ZephyrWebUsb';
import { Rsp1IqDataPlane } from './Rsp1IqDataPlane';
import { ESP_ZEPHYR_DEFAULT } from './EspSdrCapabilities';

test('Zephyr EBLK preserves signed IQ and sample indices and rejects corrupt data',()=>{
  const plane=new Rsp1IqDataPlane(8);
  const b=new DataView(new ArrayBuffer(4096));
  expect(()=>ingestBlock(b,plane)).toThrow();
  b.setUint32(0,0x4b4c4245,true);
  b.setUint16(6,2,true);
  b.setBigUint64(8,50n,true);
  new Uint8Array(b.buffer,16,4).set([128,127,0,192]);
  ingestBlock(b,plane);
  expect(plane.getSampleWindow()).toEqual({oldestSample:50,newestSample:52});
  expect(Array.from(plane.latestFrame(2)!)).toEqual([-1,127/128,0,-0.5]);
  b.setUint16(6,2041,true);
  expect(()=>ingestBlock(b,plane)).toThrow();
});

test('WebUSB checks identity and supported rates before writes, RX only, stops once',async()=>{
  const info=new DataView(new ArrayBuffer(72));
  const controls:number[][]=[];
  const device={
    open:async()=>{},close:vi.fn(),claimInterface:async()=>{},
    configuration:{interfaces:[{interfaceNumber:1,alternate:{interfaceClass:255,endpoints:[{type:'bulk',direction:'in',endpointNumber:1}]}}]},
    controlTransferIn:async({request}:{request:number})=>({status:'ok',data:request===1?info:new DataView(new ArrayBuffer(50))}),
    controlTransferOut:async({request,value}:{request:number,value:number},data?:Uint8Array)=>{
      controls.push([request,value]);return {status:'ok',bytesWritten:data?.length??0};
    },
    transferIn:()=>new Promise(()=>{})
  };
  vi.stubGlobal('navigator',{usb:{requestDevice:async()=>device}});
  vi.stubGlobal('window',new EventTarget());
  try{
    const open=()=>openZephyr(ESP_ZEPHYR_DEFAULT,new Rsp1IqDataPlane(8),vi.fn());
    await expect(open()).rejects.toThrow('compatible');
    info.setUint32(0,0x52445345,true);info.setUint16(6,72,true);info.setUint16(66,4096,true);
    info.setBigUint64(48,3000000000n,true);
    await expect(open()).rejects.toThrow('Unsupported');
    expect(controls).toEqual([]);
    info.setUint32(56,500000,true);info.setUint16(60,4,true);
    const stop=await open();
    await stop();await stop();
    expect(controls.filter(([code])=>code===2)).toEqual([[2,0],[2,1],[2,0]]);
  }finally{vi.unstubAllGlobals();}
});
