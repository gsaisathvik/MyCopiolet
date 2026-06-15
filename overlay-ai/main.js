/**
 * AI Interview Assistant - Invisible overlay.
 * Frameless, transparent, always on top. Excluded from screen capture.
 * Ctrl+Shift+O toggles visibility.
 */

const { app, BrowserWindow, desktopCapturer, session, dialog, globalShortcut, screen, ipcMain } = require('electron');
// app.disableHardwareAcceleration();

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0);
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

const path = require('path');
const fs = require('fs');

// Resolve cache lock & "Access is denied" conflicts by using a unique temp profile folder
const userDataPath = path.join(app.getPath('temp'), 'my-interview-copilot-userdata');
app.setPath('userData', userDataPath);

// Load .env - bundled first (inside installer), then exe dir, userData, cwd
const envPaths = [
  path.join(__dirname, '.env'),
  path.join(path.dirname(app.getPath('exe')), '.env'),
  path.join(app.getPath('userData'), '.env'),
  path.join(process.cwd(), '.env'),
];
for (const envPath of envPaths) {
  if (fs.existsSync(envPath)) {
    require('dotenv').config({ path: envPath });
    break;
  }
}
if (!process.env.DEEPGRAM_API_KEY) require('dotenv').config();

// Same origin as the web app (VITE_API_URL / API_URL). Persist runs in the main process, so browser CORS does not apply.
const API_BASE_URL = String(
  process.env.API_URL || process.env.VITE_API_URL || 'http://localhost:4000'
).replace(/\/$/, '');

const { setupIpcHandlers, setCaptureWindow, setInterviewAuth, setTeleprompterWindow, setTopBarWindow } = require('./src/ipcHandlers');
const { excludeWindowFromCapture, setWindowCaptureExclusion } = require('./win32-capture-exclude');

let mainWindow = null;
let pendingAuthSession = null;
let backendProcess = null;
let teleprompterWindow = null;
let topBarWindow = null;
let isExcludedFromCapture = true; // By default, overlay is invisible on screen share

const isDev = !app.isPackaged;
const DEV_URL = 'http://localhost:5173';
const DIST_PATH = path.join(__dirname, '../frontend/dist/index.html');

function loadWindowContent(win, windowName) {
  if (isDev) {
    win.loadURL(`${DEV_URL}?window=${windowName}`).catch((err) => {
      console.warn(`[main] Failed to load dev URL for ${windowName}, falling back to built file:`, err.message);
      win.loadFile(DIST_PATH, { search: `window=${windowName}` }).catch((err2) => {
        console.error('[main] Failed to load fallback built file:', err2);
      });
    });
  } else {
    win.loadFile(DIST_PATH, { search: `window=${windowName}` }).catch((err) => {
      console.error(`[main] Failed to load built file for ${windowName}:`, err);
    });
  }
}


function createMainWindow() {
  const { width: screenWidth } = screen.getPrimaryDisplay().workAreaSize;
  const windowWidth = 1440;
  const windowHeight = 900;

  mainWindow = new BrowserWindow({
    width: windowWidth,
    height: windowHeight,
    frame: false,
    transparent: false,
    backgroundColor: '#13131f',
    resizable: true,
    title: 'My Interview Copilot',
    webPreferences: {
      contextIsolation: false,
      nodeIntegration: true,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
  mainWindow.customType = 'copilot-main';

  mainWindow.webContents.on('render-process-gone', (event, details) => {
    console.error(`[main] Renderer process gone (reason: ${details.reason}, code: ${details.exitCode})`);
    try {
      const logPath = path.join(__dirname, 'renderer_error.log');
      const msg = `[${new Date().toISOString()}] Renderer Process Gone: ${details.reason} (Code: ${details.exitCode})\n\n`;
      fs.appendFileSync(logPath, msg, 'utf8');
    } catch (_) {}
    if (details.reason !== 'killed' && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.reload();
    }
  });

  mainWindow.maximize();
  mainWindow.setBackgroundColor('#13131f');

  loadWindowContent(mainWindow, 'auth');

  mainWindow.webContents.on('did-finish-load', () => {
    if (pendingAuthSession) {
      mainWindow.webContents.send('auth-session', pendingAuthSession);
    }
  });

  mainWindow.webContents.on('console-message', (event, level, message, line, sourceId) => {
    console.log(`[renderer console] [Level:${level}] ${message} (Line:${line}, Source:${sourceId})`);
  });

  mainWindow.webContents.closeDevTools();

  mainWindow.on('closed', () => {
    mainWindow = null;
    setCaptureWindow(null);
  });
}

function createTeleprompterWindow() {
  if (teleprompterWindow && !teleprompterWindow.isDestroyed()) {
    teleprompterWindow.focus();
    return;
  }

  const { width: screenWidth } = screen.getPrimaryDisplay().workAreaSize;
  const windowWidth = 380;
  const windowHeight = 480;

  teleprompterWindow = new BrowserWindow({
    width: windowWidth,
    height: windowHeight,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: true,
    title: 'Teleprompter & Notepad',
    webPreferences: {
      contextIsolation: false,
      nodeIntegration: true,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
  teleprompterWindow.customType = 'teleprompter';

  loadWindowContent(teleprompterWindow, 'teleprompter');

  teleprompterWindow.webContents.on('render-process-gone', (event, details) => {
    console.error(`[main] Teleprompter renderer gone (reason: ${details.reason}, code: ${details.exitCode})`);
    try {
      const logPath = path.join(__dirname, 'renderer_error.log');
      const msg = `[${new Date().toISOString()}] Teleprompter Renderer Process Gone: ${details.reason} (Code: ${details.exitCode})\n\n`;
      fs.appendFileSync(logPath, msg, 'utf8');
    } catch (_) {}
    if (details.reason !== 'killed' && teleprompterWindow && !teleprompterWindow.isDestroyed()) {
      teleprompterWindow.reload();
    }
  });

  teleprompterWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  teleprompterWindow.setAlwaysOnTop(true, 'screen-saver');
  setWindowCaptureExclusion(teleprompterWindow, isExcludedFromCapture);
  setTeleprompterWindow(teleprompterWindow);

  teleprompterWindow.on('closed', () => {
    teleprompterWindow = null;
    setTeleprompterWindow(null);
  });
}

function createTopBarWindow() {
  if (topBarWindow && !topBarWindow.isDestroyed()) {
    topBarWindow.focus();
    return;
  }

  const { width: screenWidth } = screen.getPrimaryDisplay().workAreaSize;
  const windowWidth = 1000;
  const windowHeight = 45;

  topBarWindow = new BrowserWindow({
    width: windowWidth,
    height: windowHeight,
    x: Math.round((screenWidth - windowWidth) / 2),
    y: 10,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: true,
    title: 'Top Bar Overlay',
    webPreferences: {
      contextIsolation: false,
      nodeIntegration: true,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
  topBarWindow.customType = 'topbar';

  loadWindowContent(topBarWindow, 'topbar');

  topBarWindow.webContents.on('render-process-gone', (event, details) => {
    console.error(`[main] TopBar renderer gone (reason: ${details.reason}, code: ${details.exitCode})`);
    try {
      const logPath = path.join(__dirname, 'renderer_error.log');
      const msg = `[${new Date().toISOString()}] TopBar Renderer Process Gone: ${details.reason} (Code: ${details.exitCode})\n\n`;
      fs.appendFileSync(logPath, msg, 'utf8');
    } catch (_) {}
    if (details.reason !== 'killed' && topBarWindow && !topBarWindow.isDestroyed()) {
      topBarWindow.reload();
    }
  });

  topBarWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  topBarWindow.setAlwaysOnTop(true, 'screen-saver');
  setWindowCaptureExclusion(topBarWindow, isExcludedFromCapture);
  setTopBarWindow(topBarWindow);

  topBarWindow.on('closed', () => {
    topBarWindow = null;
    setTopBarWindow(null);
  });
}

function setDisplayMediaHandler() {
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({
        types: ['screen', 'window'],
        thumbnailSize: { width: 0, height: 0 },
      });
      const primaryScreen =
        sources.find(
          (s) =>
            s.display_id === '0' ||
            s.name?.toLowerCase().includes('screen') ||
            s.name?.toLowerCase().includes('display')
        ) || sources[0];
      if (primaryScreen) {
        callback({ video: primaryScreen, audio: 'loopback' });
      } else {
        callback({});
      }
    } catch (err) {
      console.error('[main] setDisplayMediaRequestHandler error:', err);
      callback({});
    }
  });
}

function toggleOverlay() {
  if (!mainWindow) return;
  if (mainWindow.isVisible()) {
    mainWindow.hide();
  } else {
    mainWindow.show();
  }
}

app.whenReady().then(() => {
  const handlePermissionRequest = (webContents, permission, callback) => {
    const allowed = ['media', 'microphone', 'audio', 'video', 'display-capture'];
    if (allowed.includes(permission)) {
      callback(true);
    } else {
      callback(false);
    }
  };

  const handlePermissionCheck = (webContents, permission, origin, details) => {
    const allowed = ['media', 'microphone', 'audio', 'video', 'display-capture'];
    return allowed.includes(permission);
  };

  session.defaultSession.setPermissionRequestHandler(handlePermissionRequest);
  session.defaultSession.setPermissionCheckHandler(handlePermissionCheck);

  app.on('web-contents-created', (event, webContents) => {
    const ses = webContents.session;
    if (ses) {
      ses.setPermissionRequestHandler(handlePermissionRequest);
      ses.setPermissionCheckHandler(handlePermissionCheck);
    }
  });

  setDisplayMediaHandler();
  setupIpcHandlers();

  ipcMain.on('log-renderer-error', (event, errorInfo) => {
    try {
      const logPath = path.join(__dirname, 'renderer_error.log');
      const msg = `[${new Date().toISOString()}] Renderer Error: ${errorInfo.message}\nStack: ${errorInfo.stack || 'no stack'}\nDetails: ${JSON.stringify(errorInfo.details || {})}\n\n`;
      fs.appendFileSync(logPath, msg, 'utf8');
      console.error('[renderer-error-ipc]', errorInfo.message, errorInfo.stack);
    } catch (err) {
      console.error('[main] Failed to write renderer error log:', err);
    }
  });
  
  // Start backend server if in development mode and file exists
  const backendServerPath = path.join(__dirname, '../backend/server.js');
  if (fs.existsSync(backendServerPath)) {
    console.log('[main] Starting backend server...');
    backendProcess = require('child_process').spawn('node', [backendServerPath], {
      cwd: path.dirname(backendServerPath),
      stdio: 'inherit',
      env: { ...process.env, PORT: '4000' }
    });
    backendProcess.on('error', (err) => {
      console.error('[main] Failed to start backend server:', err);
    });
  }

  createMainWindow();

  ipcMain.on('auth-login-success', (event, payload) => {
    pendingAuthSession = payload || null;
    setInterviewAuth(pendingAuthSession?.token || null, API_BASE_URL);
    
    if (mainWindow && !mainWindow.isDestroyed()) {
      const targetView = payload?.targetView || 'overlay';
      
      if (targetView === 'overlay') {
        mainWindow.setBackgroundColor('#13131f');
        mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
        mainWindow.setAlwaysOnTop(true, 'screen-saver');
        setWindowCaptureExclusion(mainWindow, isExcludedFromCapture);
        setCaptureWindow(mainWindow);
      } else if (targetView === 'notetaker') {
        mainWindow.setBackgroundColor('#13131f');
        mainWindow.setAlwaysOnTop(false);
        mainWindow.setVisibleOnAllWorkspaces(false);
        setCaptureWindow(mainWindow);
      } else {
        mainWindow.setBackgroundColor('#13131f');
        mainWindow.setAlwaysOnTop(false);
        mainWindow.setVisibleOnAllWorkspaces(false);
        setCaptureWindow(null);
      }
      
      mainWindow.webContents.send('auth-session', pendingAuthSession);
      mainWindow.webContents.send('change-view', targetView);
    }
  });

  ipcMain.on('current-view-changed', (event, viewType) => {
    if (mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents) {
      if (viewType === 'overlay') {
        mainWindow.setBackgroundColor('#13131f');
        mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
        mainWindow.setAlwaysOnTop(true, 'screen-saver');
        setWindowCaptureExclusion(mainWindow, isExcludedFromCapture);
        setCaptureWindow(mainWindow);
      } else if (viewType === 'notetaker') {
        mainWindow.setBackgroundColor('#13131f');
        mainWindow.setAlwaysOnTop(false);
        mainWindow.setVisibleOnAllWorkspaces(false);
        setCaptureWindow(mainWindow);
      } else {
        mainWindow.setBackgroundColor('#13131f');
        mainWindow.setAlwaysOnTop(false);
        mainWindow.setVisibleOnAllWorkspaces(false);
        setCaptureWindow(null);
      }
    }
  });

  ipcMain.on('go-back-to-auth', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setBackgroundColor('#13131f');
      mainWindow.setAlwaysOnTop(false);
      mainWindow.setVisibleOnAllWorkspaces(false);
      setCaptureWindow(null);
      
      pendingAuthSession = null;
      setInterviewAuth(null, API_BASE_URL);
      
      mainWindow.webContents.send('change-view', 'auth');
    }
    if (teleprompterWindow && !teleprompterWindow.isDestroyed()) {
      teleprompterWindow.close();
      teleprompterWindow = null;
    }
    if (topBarWindow && !topBarWindow.isDestroyed()) {
      topBarWindow.close();
      topBarWindow = null;
    }
  });

  ipcMain.on('go-back-to-auth-keep-session', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setBackgroundColor('#13131f');
      mainWindow.setAlwaysOnTop(false);
      mainWindow.setVisibleOnAllWorkspaces(false);
      setCaptureWindow(null);
      
      mainWindow.webContents.send('change-view', 'auth');
    }
    if (teleprompterWindow && !teleprompterWindow.isDestroyed()) {
      teleprompterWindow.close();
      teleprompterWindow = null;
    }
    if (topBarWindow && !topBarWindow.isDestroyed()) {
      topBarWindow.close();
      topBarWindow = null;
    }
  });

  ipcMain.on('window-minimize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) win.minimize();
  });

  ipcMain.on('window-maximize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) {
      if (win.isMaximized()) {
        win.unmaximize();
      } else {
        win.maximize();
      }
    }
  });

  ipcMain.on('window-close', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) win.close();
  });

  ipcMain.on('open-teleprompter', () => {
    createTeleprompterWindow();
  });

  ipcMain.on('open-topbar', () => {
    createTopBarWindow();
  });

  ipcMain.on('toggle-screen-share-visibility', (event) => {
    isExcludedFromCapture = !isExcludedFromCapture;

    if (mainWindow && !mainWindow.isDestroyed()) {
      setWindowCaptureExclusion(mainWindow, isExcludedFromCapture);
      mainWindow.webContents.send('screen-share-visibility-status', isExcludedFromCapture);
    }
    if (teleprompterWindow && !teleprompterWindow.isDestroyed()) {
      setWindowCaptureExclusion(teleprompterWindow, isExcludedFromCapture);
      teleprompterWindow.webContents.send('screen-share-visibility-status', isExcludedFromCapture);
    }
    if (topBarWindow && !topBarWindow.isDestroyed()) {
      setWindowCaptureExclusion(topBarWindow, isExcludedFromCapture);
      topBarWindow.webContents.send('screen-share-visibility-status', isExcludedFromCapture);
    }
  });

  ipcMain.on('get-screen-share-visibility-status', (event) => {
    event.reply('screen-share-visibility-status', isExcludedFromCapture);
  });

  globalShortcut.register('CommandOrControl+Shift+O', toggleOverlay);

  console.log('\nAI Interview Assistant running.');
  console.log('Press Ctrl+Shift+O to toggle overlay.\n');
});

app.on('window-all-closed', () => {
  globalShortcut.unregisterAll();
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (mainWindow === null) createMainWindow();
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (backendProcess) {
    console.log('[main] Killing backend server...');
    backendProcess.kill();
  }
  if (teleprompterWindow && !teleprompterWindow.isDestroyed()) {
    console.log('[main] Destroying teleprompter window...');
    teleprompterWindow.destroy();
  }
  if (topBarWindow && !topBarWindow.isDestroyed()) {
    console.log('[main] Destroying top bar window...');
    topBarWindow.destroy();
  }
});
