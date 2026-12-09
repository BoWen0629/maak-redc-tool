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

function loadConfig() {
  const defaults = {
    serverUrl: 'http://127.0.0.1:8787',
    closeToTray: true,
    notifications: true,
  };
  const candidates = [
    path.join(path.dirname(process.execPath), 'config.json'),
    path.join(process.resourcesPath || '', 'config.json'),
    path.join(__dirname, 'config.json'),
  ];
  for (const file of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      const config = { ...defaults, ...parsed };
      config.serverUrl = normalizeServerUrl(config.serverUrl);
      return config;
    } catch {
      // Try the next candidate.
    }
  }
  return defaults;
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

const config = loadConfig();
const serverUrl = process.env.HELPDESK_SERVER_URL
  ? normalizeServerUrl(process.env.HELPDESK_SERVER_URL)
  : config.serverUrl;
const startUrl = `${serverUrl}/${IS_AGENT ? 'agent/' : 'help/'}?desktop=1&role=${ROLE}`;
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
  mainWindow.loadURL(startUrl).catch((error) => {
    console.error('Failed to load helpdesk:', error.message);
  });
}

function createTray() {
  if (!fs.existsSync(trayPath)) return;
  const image = nativeImage.createFromPath(trayPath);
  tray = new Tray(image.resize({ width: 16, height: 16 }));
  tray.setToolTip(PRODUCT_NAME);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `打开${PRODUCT_NAME}`, click: showWindow },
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
    version: app.getVersion(),
    packaged: app.isPackaged,
  }));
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
    configureSession();
    registerIpc();
    menuSafeInstall();
    createWindow();
    createTray();
    app.on('activate', showWindow);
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
