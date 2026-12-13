const { app, BrowserWindow, Menu, Notification, Tray, ipcMain, nativeImage, session, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const ROLE_ARG = process.argv.find((arg) => arg.startsWith('--role='));
const ROLE_FILE = safelyRead(path.join(process.resourcesPath || '', 'role.txt'));
const ROLE = normalizeRole(process.env.HELPDESK_ROLE || (ROLE_ARG ? ROLE_ARG.split('=')[1] : '') || ROLE_FILE);
const IS_AGENT = ROLE === 'agent';
const PRODUCT_NAME = IS_AGENT ? 'CrossDesk 客服端' : 'CrossDesk 求助端';
const APP_ID = IS_AGENT ? 'com.crossdesk.helpdesk.agent' : 'com.crossdesk.helpdesk.customer';

function safelyRead(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
}

function normalizeRole(value) {
  return String(value || '').toLowerCase() === 'agent' ? 'agent' : 'customer';
}

const DEFAULT_CONFIG = {
  // Empty means "not configured yet": the desktop app shows the server setup
  // window on first launch, or the value is baked in at packaging time with
  // DESKTOP_SERVER_URL.
  serverUrl: '',
  closeToTray: true,
  notifications: true,
};

let config = { ...DEFAULT_CONFIG };
let serverUrl = '';
let setupWindow = null;

function userConfigFile() {
  return path.join(app.getPath('userData'), 'config.json');
}

function readUserConfig() {
  try {
    const parsed = JSON.parse(fs.readFileSync(userConfigFile(), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeUserConfig(patch) {
  const merged = { ...readUserConfig(), ...patch };
  fs.mkdirSync(path.dirname(userConfigFile()), { recursive: true });
  fs.writeFileSync(userConfigFile(), `${JSON.stringify(merged, null, 2)}\n`, { mode: 0o600 });
  return merged;
}

function loadPackagedConfig() {
  const candidates = [
    path.join(path.dirname(process.execPath), 'config.json'),
    path.join(process.resourcesPath || '', 'config.json'),
    path.join(__dirname, 'config.json'),
  ];
  for (const file of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // Try the next candidate.
    }
  }
  return {};
}

// Loads env > user config > packaged config and returns true when the app still
// needs a server address (first-run setup window).
function applyConfiguration() {
  const packaged = loadPackagedConfig();
  const user = readUserConfig();
  config = { ...DEFAULT_CONFIG, ...packaged, ...user };
  const candidate = String(process.env.HELPDESK_SERVER_URL || user.serverUrl || packaged.serverUrl || '').trim();
  if (!candidate) {
    serverUrl = '';
    return true;
  }
  try {
    serverUrl = normalizeServerUrl(candidate);
  } catch {
    serverUrl = '';
    return true;
  }
  return false;
}

function normalizeServerUrl(value) {
  const url = new URL(String(value || ''));
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('serverUrl must use http or https');
  }
  return url.origin;
}

function isTrustedUrl(value) {
  try {
    const url = new URL(value);
    return url.origin === serverUrl;
  } catch {
    return false;
  }
}

function isHttpUrl(value) {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

function buildStartUrl() {
  return `${serverUrl}/${IS_AGENT ? 'agent/' : 'help/'}?desktop=1&role=${ROLE}`;
}
const iconPath = path.join(__dirname, 'assets', 'app.ico');
const trayPath = path.join(__dirname, 'assets', 'tray.png');

let mainWindow = null;
let tray = null;
let isQuitting = false;
let trayHintShown = false;

app.setName(PRODUCT_NAME);
app.setAppUserModelId(APP_ID);
app.commandLine.appendSwitch('disable-features', 'HttpsUpgrades,HttpsFirstBalancedModeAutoEnable');

function showWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function notify(title, body) {
  if (!config.notifications) return false;
  const safeTitle = String(title || PRODUCT_NAME).slice(0, 80);
  const safeBody = String(body || '').slice(0, 240);
  if (Notification.isSupported()) {
    const notification = new Notification({
      title: safeTitle,
      body: safeBody,
      icon: iconPath,
      silent: false,
    });
    notification.on('click', showWindow);
    notification.show();
    return true;
  }
  if (tray) {
    tray.displayBalloon({ title: safeTitle, content: safeBody, iconType: 'info' });
    return true;
  }
  return false;
}

function injectDesktopHelpers() {
  if (!mainWindow) return;
  const role = JSON.stringify(ROLE);
  const script = `(() => {
    if (window.__crossdeskDesktopObserverInstalled) return;
    window.__crossdeskDesktopObserverInstalled = true;
    const role = ${role};
    let last = '';
    const send = (title, body) => {
      try { window.helpdeskDesktop && window.helpdeskDesktop.notify(title, body); } catch (_) {}
    };
    setInterval(() => {
      let key = '';
      if (role === 'customer') {
        const queue = document.getElementById('queue-view');
        if (!queue || queue.hidden) { last = ''; return; }
        const final = document.getElementById('queue-final');
        const finalVisible = !!(final && !final.hidden);
        const finalTitle = (document.getElementById('final-title')?.textContent || '').trim();
        const queueTitle = (document.getElementById('queue-title')?.textContent || '').trim();
        const queueState = (document.getElementById('queue-status-label')?.textContent || '').trim();
        key = finalVisible ? 'final:' + finalTitle : 'queue:' + queueTitle + ':' + queueState;
        if (key === last) return;
        if (finalVisible && /完成|结束|取消|中断/.test(finalTitle)) {
          send('远程协助', finalTitle);
        } else if (/客服已接入|已接入/.test(queueTitle + queueState)) {
          send('客服已接入', '请保持 CrossDesk 运行，客服正在建立远程连接。');
        }
      } else {
        const remoteState = (document.getElementById('remote-state-text')?.textContent || '').trim();
        const modal = document.getElementById('remote-modal');
        if (modal && !modal.hidden && remoteState === '已连接') {
          key = 'remote:connected';
          if (last !== key) send('远程会话已连接', '客服端已建立远程画面。');
        } else {
          key = 'remote:' + remoteState;
        }
      }
      last = key;
    }, 1500);
  })()`;
  mainWindow.webContents.executeJavaScript(script, true).catch(() => {});
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: IS_AGENT ? 1480 : 1180,
    height: IS_AGENT ? 940 : 820,
    minWidth: 980,
    minHeight: 640,
    show: false,
    center: true,
    backgroundColor: '#f4f7fb',
    title: PRODUCT_NAME,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('close', (event) => {
    if (isQuitting || !config.closeToTray) return;
    event.preventDefault();
    mainWindow.hide();
    if (!trayHintShown) {
      trayHintShown = true;
      notify(`${PRODUCT_NAME}仍在运行`, IS_AGENT ? '关闭窗口不会断开客服工作台，可从托盘重新打开。' : '关闭窗口不会中断排队，可从托盘重新打开。');
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  mainWindow.webContents.on('page-title-updated', (event) => {
    event.preventDefault();
    mainWindow.setTitle(PRODUCT_NAME);
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isHttpUrl(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isTrustedUrl(url)) return;
    event.preventDefault();
    if (isHttpUrl(url)) shell.openExternal(url).catch(() => {});
  });
  mainWindow.webContents.on('did-finish-load', injectDesktopHelpers);
  mainWindow.webContents.on('render-process-gone', () => {
    if (!isQuitting) mainWindow?.reload();
  });
  mainWindow.loadURL(buildStartUrl()).catch((error) => {
    console.error('Failed to load helpdesk:', error.message);
  });
}

function openSetupWindow({ firstRun = false } = {}) {
  if (setupWindow) {
    if (setupWindow.isMinimized()) setupWindow.restore();
    setupWindow.show();
    setupWindow.focus();
    return setupWindow;
  }
  setupWindow = new BrowserWindow({
    width: 560,
    height: 360,
    resizable: false,
    minimizable: false,
    maximizable: false,
    autoHideMenuBar: true,
    center: true,
    title: `设置服务器地址 - ${PRODUCT_NAME}`,
    backgroundColor: '#f4f7fb',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  setupWindow.setMenuBarVisibility(false);
  setupWindow.on('closed', () => {
    setupWindow = null;
    // First run: if the user closed the window without saving anything, quit
    // instead of leaving a windowless background process behind.
    if (firstRun && !serverUrl && !mainWindow) {
      isQuitting = true;
      app.quit();
    }
  });
  setupWindow.loadFile(path.join(__dirname, 'assets', 'setup.html')).catch((error) => {
    console.error('Failed to load setup window:', error.message);
  });
  return setupWindow;
}

function applyServerUrl(value) {
  let normalized;
  try {
    normalized = normalizeServerUrl(value);
  } catch {
    return { ok: false, error: '请输入 http:// 或 https:// 开头的服务器地址，例如 http://desk.example.com' };
  }
  try {
    writeUserConfig({ serverUrl: normalized });
  } catch (error) {
    return { ok: false, error: `保存配置失败：${error.message}` };
  }
  serverUrl = normalized;
  config = { ...config, serverUrl: normalized };
  if (setupWindow) {
    const window = setupWindow;
    setupWindow = null;
    window.close();
  }
  if (!mainWindow) {
    createWindow();
  } else {
    mainWindow.loadURL(buildStartUrl()).catch((error) => {
      console.error('Failed to load helpdesk:', error.message);
    });
    showWindow();
  }
  return { ok: true, serverUrl: normalized };
}

function createTray() {
  if (!fs.existsSync(trayPath)) return;
  const image = nativeImage.createFromPath(trayPath);
  tray = new Tray(image.resize({ width: 16, height: 16 }));
  tray.setToolTip(PRODUCT_NAME);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `打开${PRODUCT_NAME}`, click: showWindow },
    { label: '设置服务器地址…', click: () => openSetupWindow() },
    { type: 'separator' },
    { label: '刷新页面', click: () => mainWindow?.reload() },
    { label: '退出', click: () => { isQuitting = true; app.quit(); } },
  ]));
  tray.on('double-click', showWindow);
  tray.on('click', showWindow);
}

function configureSession() {
  const allowed = new Set(['media', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'notifications']);
  const checkOrigin = (origin) => {
    try {
      return new URL(origin).origin === serverUrl;
    } catch {
      return false;
    }
  };
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const url = webContents?.getURL() || '';
    callback(checkOrigin(url) && allowed.has(permission));
  });
  session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    const origin = requestingOrigin || webContents?.getURL() || '';
    return checkOrigin(origin) && allowed.has(permission);
  });
}

function installApplicationMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        { label: '显示主窗口', accelerator: 'CmdOrCtrl+Shift+H', click: showWindow },
        { label: '刷新', accelerator: 'CmdOrCtrl+R', click: () => mainWindow?.reload() },
        { type: 'separator' },
        { label: '设置服务器地址…', click: () => openSetupWindow() },
        { type: 'separator' },
        { label: '退出', accelerator: 'CmdOrCtrl+Q', click: () => { isQuitting = true; app.quit(); } },
      ],
    },
    {
      label: '帮助',
      submenu: [
        { label: '打开求助端网页', click: () => shell.openExternal(`${serverUrl}/help/`).catch(() => {}) },
        { label: '打开客服端网页', click: () => shell.openExternal(`${serverUrl}/agent/`).catch(() => {}) },
        { label: '打开 CrossDesk 官网', click: () => shell.openExternal('https://crossdesk.cn').catch(() => {}) },
      ],
    },
  ];
  if (!app.isPackaged) {
    template.push({
      label: '开发',
      submenu: [{ role: 'toggleDevTools', label: '开发者工具', accelerator: 'F12' }],
    });
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function registerIpc() {
  ipcMain.handle('desktop:notify', (_event, title, body) => notify(title, body));
  ipcMain.handle('desktop:get-info', () => ({
    role: ROLE,
    productName: PRODUCT_NAME,
    serverUrl,
    configured: Boolean(serverUrl),
    version: app.getVersion(),
    packaged: app.isPackaged,
  }));
  ipcMain.handle('desktop:set-server-url', (_event, value) => applyServerUrl(String(value || '')));
  ipcMain.handle('desktop:close-setup', () => {
    setupWindow?.close();
    return true;
  });
  ipcMain.handle('desktop:read-identity', async () => {
    const helper = path.join(app.isPackaged ? process.resourcesPath : __dirname, 'identity-helper.ps1');
    if (!fs.existsSync(helper)) return { ok: false, error: 'identity helper missing' };
    const output = path.join(app.getPath('temp'), `crossdesk-identity-${Date.now()}.json`);
    const quote = (value) => `'${String(value).replace(/'/g, "''")}'`;
    const command = [
      '$ErrorActionPreference = "Stop"',
      `$p = Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -PassThru -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',${quote(helper)},'-OutputFile',${quote(output)})`,
      'exit $p.ExitCode',
    ].join('; ');
    return await new Promise((resolve) => {
      execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command], { windowsHide: true, timeout: 60000 }, (error) => {
        let result = { ok: false, error: error ? error.message : '读取失败' };
        try {
          result = JSON.parse(fs.readFileSync(output, 'utf8'));
        } catch {
          // Keep the fallback error; the helper may have been cancelled at UAC.
        }
        try { fs.unlinkSync(output); } catch {}
        resolve(result);
      });
    });
  });
  ipcMain.handle('desktop:open-external', (_event, url) => {
    if (!isHttpUrl(url)) return false;
    shell.openExternal(String(url)).catch(() => {});
    return true;
  });
  ipcMain.handle('desktop:show', () => {
    showWindow();
    return true;
  });
  ipcMain.handle('desktop:quit', () => {
    isQuitting = true;
    app.quit();
    return true;
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.on('before-quit', () => { isQuitting = true; });
  app.on('window-all-closed', () => {
    // Keep the tray process alive so customer heartbeats and agent SSE continue.
  });
  app.whenReady().then(() => {
    const needsSetup = applyConfiguration();
    configureSession();
    registerIpc();
    menuSafeInstall();
    createTray();
    if (needsSetup) {
      openSetupWindow({ firstRun: true });
    } else {
      createWindow();
    }
    app.on('activate', () => {
      if (serverUrl) showWindow();
      else openSetupWindow({ firstRun: true });
    });
  }).catch((error) => {
    console.error(error);
    app.quit();
  });
}

function menuSafeInstall() {
  try {
    installApplicationMenu();
  } catch (error) {
    console.error('menu setup failed:', error.message);
  }
}
