const { app, BrowserWindow, dialog, ipcMain, Menu, shell } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { registerEspNative } = require('./esp-native.cjs');

let mainWindow = null;
let bridgeModule = null;
let shutdownStarted = false;
let bridgeStarting = null;
let stopEsp = () => {};

const singleInstance = app.requestSingleInstanceLock();
if (!singleInstance) app.quit();

function projectPath(...segments) {
  return path.join(__dirname, '..', ...segments);
}

async function startBridge() {
  process.env.RSP1_BRIDGE_HOST = '127.0.0.1';
  process.env.RSP1_BRIDGE_PORT = '8765';
  process.env.RSP1_HELPER_PATH = app.isPackaged
    ? path.join(process.resourcesPath, 'rsp1-direct', 'rsp1_direct.exe')
    : projectPath('tools', 'rsp1-direct', 'rsp1_direct.exe');
  process.env.ESP_SDR_HELPER_PATH = app.isPackaged
    ? path.join(process.resourcesPath, 'esp-sdr', 'esp_sdr.exe')
    : projectPath('tools', 'esp-sdr', 'esp_sdr.exe');

  if (app.isPackaged) {
    bridgeModule = require(path.join(process.resourcesPath, 'rsp1-bridge.cjs'));
  } else {
    const bridgeUrl = pathToFileURL(projectPath('tools', 'rsp1-bridge.mjs')).href;
    bridgeModule = await import(bridgeUrl);
  }
  await bridgeModule.bridgeReady;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    title: 'SolidStateSDR',
    width: 1600,
    height: 1000,
    minWidth: 1100,
    minHeight: 720,
    backgroundColor: '#030a0e',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile(projectPath('dist', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file:')) {
      event.preventDefault();
      void shell.openExternal(url);
    }
  });
}

app.on('second-instance', () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  try {
    const espHelper = app.isPackaged ? path.join(process.resourcesPath, 'esp-sdr', 'esp_sdr.exe') : projectPath('tools', 'esp-sdr', 'esp_sdr.exe');
    stopEsp = registerEspNative(espHelper, () => mainWindow);
    ipcMain.handle('rsp1:ensure', event => {
      if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid RSP1 caller.');
      bridgeStarting ??= startBridge();
      return bridgeStarting;
    });
    createWindow();
  } catch (error) {
    dialog.showErrorBox('SolidStateSDR konnte nicht gestartet werden', String(error?.stack ?? error));
    app.quit();
  }
});

app.on('window-all-closed', () => app.quit());

app.on('before-quit', (event) => {
  stopEsp();
  if (shutdownStarted || !bridgeModule?.shutdownBridge) return;
  event.preventDefault();
  shutdownStarted = true;
  bridgeModule.shutdownBridge().finally(() => app.quit());
});
