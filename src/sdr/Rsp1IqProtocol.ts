export const RSP1_IQ_FRAME_MAGIC = 0x31505352;
export const RSP1_IQ_FRAME_HEADER_BYTES = 12;

export interface Rsp1IqFrame {
  firstSample: number;
  iq: Uint8Array;
}

export function parseRsp1IqFrame(buffer: ArrayBuffer): Rsp1IqFrame | null {
  if (buffer.byteLength < RSP1_IQ_FRAME_HEADER_BYTES) return null;
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== RSP1_IQ_FRAME_MAGIC) return null;
  const firstSample = Number(view.getBigUint64(4, true));
  if (!Number.isSafeInteger(firstSample)) return null;
  return { firstSample, iq: new Uint8Array(buffer, RSP1_IQ_FRAME_HEADER_BYTES) };
}
