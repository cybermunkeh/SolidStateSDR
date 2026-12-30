import { decodeBleAdvertising } from './BleAdvertising';
import { detectClassicInquiry } from './ClassicInquiry';

self.onmessage = ({ data }: MessageEvent<Parameters<typeof decodeBleAdvertising> | ['classic', ArrayBuffer, number]>) => {
  try {
    self.postMessage({ packets: data[0] === 'classic'
      ? detectClassicInquiry(data[1], data[2])
      : decodeBleAdvertising(...data) });
  }
  catch (error) { self.postMessage({ error: error instanceof Error ? error.message : String(error) }); }
};
