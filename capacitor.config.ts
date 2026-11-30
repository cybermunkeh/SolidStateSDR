import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'de.cybermunkeh.fosphor',
  appName: 'SolidStateSDR',
  webDir: 'dist',
  android: {
    backgroundColor: '#020306',
    allowMixedContent: true
  }
};

export default config;
