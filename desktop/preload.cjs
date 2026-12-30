const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('fosphorNative', {
  send: (id, value) => ipcRenderer.send('esp-native:message', id, value),
  onEvent(callback) {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('esp-native:event', listener);
    return () => ipcRenderer.removeListener('esp-native:event', listener);
  },
  discover: () => ipcRenderer.invoke('esp-native:discover'),
  ensureRsp1: () => ipcRenderer.invoke('rsp1:ensure'),
  readCaptureInfo: port => ipcRenderer.invoke('esp-native:hs-info', port),
  capture: options => ipcRenderer.invoke('esp-native:hs-capture', options),
  stage: options => ipcRenderer.invoke('esp-native:stage', options),
  transmit: (options, samples) => ipcRenderer.invoke('esp-native:tx', options, samples),
  stopTransmit: () => ipcRenderer.invoke('esp-native:tx-stop'),
  startMonitor: (channels, interval) => ipcRenderer.invoke('esp-native:monitor-start', channels, interval),
  stopMonitor: () => ipcRenderer.invoke('esp-native:monitor-stop'),
  onMonitor(callback) {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('esp-native:monitor-event', listener);
    return () => ipcRenderer.removeListener('esp-native:monitor-event', listener);
  },
  onCaptureProgress(callback) {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('esp-native:hs-progress', listener);
    return () => ipcRenderer.removeListener('esp-native:hs-progress', listener);
  }
});
