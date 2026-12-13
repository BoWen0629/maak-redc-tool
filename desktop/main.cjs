const { app, BrowserWindow, Menu, Notification, Tray, dialog, ipcMain, nativeImage, screen, session, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { readLocalIdentity } = require('./identity-source');

// One executable, two roles. The role is stored in the user config and can be
// switched from the setup window (or the tray/menu); the app relaunches into
// the chosen role. An explicit HELPDESK_ROLE / --role is still honored for
// development and for packaging a role-locked build.
const APP_NAME = 'CrossDesk 协助台';
const APP_ID = 'com.crossdesk.helpdesk';

const DEFAULT_CONFIG = {
  // Empty serverUrl / role means "not configured yet": the setup window is
  // shown on first launch (or the values are baked in at packaging time).
  serverUrl: '',
  role: '',
  // Delivery builds (see docs/MULTI-TENANT.md) bake the company name and lock
  // the server address / role so the people receiving the installer do not
  // configure anything.
  company: '',
  appName: '',
  locked: false,
  closeToTray: true,
  notifications: true,
  autoLaunch: false,
  crossDeskPromptSkipped: false,
};

let config = { ...DEFAULT_CONFIG };
let serverUrl = '';
let role = '';
let setupWindow = null;

const PACKAGED_ROLE = safelyRead(path.join(process.resourcesPath || '', 'role.txt'));
const EXPLICIT_ROLE = normalizeRole(process.env.HELPDESK_ROLE
  || (process.argv.find((arg) => arg.startsWith('--role=')) || '').split('=')[1]
  || '');

function safelyRead(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
}

function normalizeRole(value) {
  const normalized = String(value || '').toLowerCase();
  return normalized === 'agent' || normalized === 'customer' ? normalized : '';
}

function setRole(value) {
  role = normalizeRole(value);
}

function isAgent() {
  return role === 'agent';
}

function productName() {
  return isAgent() ? 'CrossDesk 客服端' : 'CrossDesk 求助端';
}

function displayName() {
  return String(config.appName || '').trim() || APP_NAME;
}

function windowTitle() {
  if (config.appName) return `${config.appName}（${isAgent() ? '客服端' : '求助端'}）`;
  return productName();
}

app.setName(APP_NAME);
app.setAppUserModelId(APP_ID);
app.commandLine.appendSwitch('disable-features', 'HttpsUpgrades,HttpsFirstBalancedModeAutoEnable');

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

// Loads env > user config > packaged config. Returns true when the app still
// needs configuration (server address and/or role).
function applyConfiguration() {
  const packaged = loadPackagedConfig();
  const user = readUserConfig();
  const locked = packaged.locked === true;
  config = { ...DEFAULT_CONFIG, ...packaged, ...user };
  if (locked) {
    // A locked delivery build always uses the packaged address and role; user
    // config and environment variables must not redirect it to another server.
    config = { ...config, company: packaged.company || '', appName: packaged.appName || '', locked: true, serverUrl: packaged.serverUrl || '', role: packaged.role || '' };
  }
  setRole(locked ? packaged.role : (EXPLICIT_ROLE || user.role || packaged.role || PACKAGED_ROLE));
  const candidate = String(locked
    ? packaged.serverUrl || ''
    : (process.env.HELPDESK_SERVER_URL || user.serverUrl || packaged.serverUrl || '')).trim();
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
  return !role;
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
  return `${serverUrl}/${isAgent() ? 'agent/' : 'help/'}?desktop=1&role=${role}`;
}

const iconPath = path.join(__dirname, 'assets', 'app.ico');
const trayPath = path.join(__dirname, 'assets', 'tray.png');

let mainWindow = null;
let tray = null;
let isQuitting = false;
let trayHintShown = false;
let offlineShown = false;
let persistTimer = null;

function showWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function notify(title, body) {
  if (!config.notifications) return false;
  const safeTitle = String(title || productName()).slice(0, 80);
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
  const roleLiteral = JSON.stringify(role);
  const script = `(() => {
    if (window.__crossdeskDesktopObserverInstalled) return;
    window.__crossdeskDesktopObserverInstalled = true;
    const role = ${roleLiteral};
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

function restoredWindowBounds() {
  const saved = config.window && typeof config.window === 'object' ? config.window : null;
  const defaultWidth = isAgent() ? 1480 : 1180;
  const defaultHeight = isAgent() ? 940 : 820;
  if (!saved) return { width: defaultWidth, height: defaultHeight };
  const width = Math.min(Math.max(Number(saved.width) || defaultWidth, 980), 4000);
  const height = Math.min(Math.max(Number(saved.height) || defaultHeight, 640), 4000);
  const x = Number(saved.x);
  const y = Number(saved.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return { width, height };
  const visible = screen.getAllDisplays().some((display) => {
    const area = display.workArea;
    return x + 120 > area.x && x < area.x + area.width - 120
      && y + 80 > area.y && y < area.y + area.height - 80;
  });
  return visible ? { width, height, x, y } : { width, height };
}

function saveWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    writeUserConfig({ window: mainWindow.getBounds() });
  } catch (error) {
    console.error('failed to save window state:', error.message);
  }
}

function schedulePersistWindow() {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    saveWindowState();
  }, 400);
}

function loadApp() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  offlineShown = false;
  mainWindow.loadURL(buildStartUrl()).catch(() => showOffline());
}

function showOffline() {
  if (!mainWindow || mainWindow.isDestroyed() || offlineShown) return;
  offlineShown = true;
  mainWindow.loadFile(path.join(__dirname, 'assets', 'offline.html')).catch((error) => {
    console.error('failed to load offline page:', error.message);
  });
}

function createWindow() {
  const bounds = restoredWindowBounds();
  mainWindow = new BrowserWindow({
    ...bounds,
    minWidth: 980,
    minHeight: 640,
    show: false,
    backgroundColor: '#f4f7fb',
    title: windowTitle(),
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
    saveWindowState();
    if (isQuitting || !config.closeToTray) return;
    event.preventDefault();
    mainWindow.hide();
    if (!trayHintShown) {
      trayHintShown = true;
      notify(`${displayName()}仍在运行`, isAgent()
        ? '关闭窗口不会断开客服工作台，可从托盘重新打开。'
        : '关闭窗口不会中断排队，可从托盘重新打开。');
    }
  });
  mainWindow.on('resize', schedulePersistWindow);
  mainWindow.on('move', schedulePersistWindow);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  mainWindow.webContents.on('page-title-updated', (event) => {
    event.preventDefault();
    mainWindow.setTitle(windowTitle());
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
  mainWindow.webContents.on('did-finish-load', () => {
    if (!offlineShown) injectDesktopHelpers();
  });
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, _description, url, isMainFrame) => {
    // -3 = ERR_ABORTED (navigation superseded by another load).
    if (isMainFrame && errorCode !== -3 && url.startsWith(serverUrl)) showOffline();
  });
  mainWindow.webContents.on('render-process-gone', () => {
    if (!isQuitting) mainWindow?.reload();
  });
  loadApp();
}

function openSetupWindow({ firstRun = false } = {}) {
  if (setupWindow) {
    if (setupWindow.isMinimized()) setupWindow.restore();
    setupWindow.show();
    setupWindow.focus();
    return setupWindow;
  }
  setupWindow = new BrowserWindow({
    width: 600,
    height: 430,
    resizable: false,
    minimizable: false,
    maximizable: false,
    autoHideMenuBar: true,
    center: true,
    title: `身份与服务器设置 - ${APP_NAME}`,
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
    // First run: if nothing was saved, quit instead of leaving a windowless
    // background process behind.
    if (firstRun && (!serverUrl || !role) && !mainWindow) {
      isQuitting = true;
      app.quit();
    }
  });
  setupWindow.loadFile(path.join(__dirname, 'assets', 'setup.html')).catch((error) => {
    console.error('Failed to load setup window:', error.message);
  });
  return setupWindow;
}

function relaunchWithConfiguration(message) {
  notify(productName(), message);
  setTimeout(() => {
    app.relaunch();
    app.exit(0);
  }, 600);
}

// Saves the setup form. When the role changes we relaunch: the window, menus
// and the page entry depend on it.
function applySetup(value) {
  if (config.locked) {
    return { ok: false, error: '这个安装包已锁定服务器配置，不能修改' };
  }
  const payload = value && typeof value === 'object' ? value : {};
  const requestedRole = normalizeRole(payload.role);
  if (!requestedRole) return { ok: false, error: '请选择身份：客服端或求助端' };
  if (EXPLICIT_ROLE && requestedRole !== EXPLICIT_ROLE) {
    return { ok: false, error: `当前由启动参数强制为 ${EXPLICIT_ROLE}，请去掉 --role 后再切换` };
  }
  let normalized;
  try {
    normalized = normalizeServerUrl(String(payload.serverUrl || ''));
  } catch {
    return { ok: false, error: '请输入 http:// 或 https:// 开头的服务器地址，例如 https://desk.example.com' };
  }
  const roleChanged = requestedRole !== role || !mainWindow;
  try {
    writeUserConfig({ serverUrl: normalized, role: requestedRole });
  } catch (error) {
    return { ok: false, error: `保存配置失败：${error.message}` };
  }
  serverUrl = normalized;
  config = { ...config, serverUrl: normalized, role: requestedRole };
  if (setupWindow) {
    const window = setupWindow;
    setupWindow = null;
    window.close();
  }
  if (!roleChanged) {
    if (!mainWindow) createWindow();
    else {
      loadApp();
      showWindow();
    }
    return { ok: true, switched: false };
  }
  setRole(requestedRole);
  relaunchWithConfiguration(`已切换为${productName()}，正在重启…`);
  return { ok: true, switched: true };
}

function applyAutoLaunch(enabled) {
  config = { ...config, autoLaunch: enabled };
  try {
    writeUserConfig({ autoLaunch: enabled });
  } catch (error) {
    console.error('failed to save autoLaunch:', error.message);
  }
  if (app.isPackaged) {
    try {
      app.setLoginItemSettings({ openAtLogin: enabled });
    } catch (error) {
      console.error('failed to apply login item:', error.message);
    }
  }
}

function createTray() {
  if (!fs.existsSync(trayPath)) return;
  const image = nativeImage.createFromPath(trayPath);
  tray = new Tray(image.resize({ width: 16, height: 16 }));
  tray.setToolTip(displayName());
  const template = [
    { label: '打开主窗口', click: showWindow },
    { type: 'separator' },
    { label: '刷新页面', click: loadApp },
    { label: '退出', click: () => { isQuitting = true; app.quit(); } },
  ];
  if (!config.locked) {
    template.splice(1, 0, { label: '身份与服务器设置…', click: () => openSetupWindow() });
  }
  tray.setContextMenu(Menu.buildFromTemplate(template));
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
        { label: '刷新', accelerator: 'CmdOrCtrl+R', click: loadApp },
        { type: 'separator' },
        ...(config.locked ? [] : [{ label: '身份与服务器设置…', click: () => openSetupWindow() }]),
        ...(crossDeskInstallerFile() ? [{ label: '安装 CrossDesk 组件…', click: () => promptInstallCrossDesk() }] : []),
        {
          label: `当前身份：${isAgent() ? '客服端' : '求助端'}`,
          enabled: false,
        },
        {
          label: '开机自动启动',
          type: 'checkbox',
          checked: Boolean(config.autoLaunch),
          click: (item) => applyAutoLaunch(item.checked),
        },
        {
          label: '关闭窗口时最小化到托盘',
          type: 'checkbox',
          checked: Boolean(config.closeToTray),
          click: (item) => {
            config = { ...config, closeToTray: item.checked };
            try { writeUserConfig({ closeToTray: item.checked }); } catch {}
          },
        },
        {
          label: '桌面通知',
          type: 'checkbox',
          checked: Boolean(config.notifications),
          click: (item) => {
            config = { ...config, notifications: item.checked };
            try { writeUserConfig({ notifications: item.checked }); } catch {}
          },
        },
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

// Last-resort identity reader: runs the elevated PowerShell helper that clicks
// the "copy device credentials" buttons in the CrossDesk window. Only used when
// CrossDesk's own profile files cannot be parsed.
function runIdentityHelper() {
  if (process.platform !== 'win32') {
    return Promise.resolve({ ok: false, error: '仅 Windows 支持读取 CrossDesk 身份' });
  }
  const helper = path.join(app.isPackaged ? process.resourcesPath : __dirname, 'identity-helper.ps1');
  if (!fs.existsSync(helper)) return Promise.resolve({ ok: false, error: 'identity helper missing' });
  const output = path.join(app.getPath('temp'), `crossdesk-identity-${Date.now()}.json`);
  const quote = (value) => `'${String(value).replace(/'/g, "''")}'`;
  const command = [
    '$ErrorActionPreference = "Stop"',
    `$p = Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -PassThru -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',${quote(helper)},'-OutputFile',${quote(output)})`,
    'exit $p.ExitCode',
  ].join('; ');
  return new Promise((resolve) => {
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
}

// The official CrossDesk client is shipped inside the package (resources/crossdesk).
// On first launch we install it silently so the customer machine can be remote
// controlled without visiting any website.
function crossDeskInstallerFile() {
  if (!app.isPackaged) return '';
  const file = path.join(process.resourcesPath, 'crossdesk', 'CrossDesk-Setup.exe');
  return fs.existsSync(file) ? file : '';
}

function isCrossDeskInstalled() {
  if (process.platform !== 'win32') return true;
  const executables = [
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'CrossDesk', 'CrossDesk.exe'),
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'CrossDesk', 'CrossDesk.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'CrossDesk', 'CrossDesk.exe'),
  ].filter(Boolean);
  if (executables.some((file) => fs.existsSync(file))) return true;
  // Running the client at least once also leaves its profile/cache directories.
  return Boolean(process.env.APPDATA && fs.existsSync(path.join(process.env.APPDATA, 'CrossDesk')))
    || Boolean(process.env.LOCALAPPDATA && fs.existsSync(path.join(process.env.LOCALAPPDATA, 'CrossDesk', 'cache')));
}

function installCrossDeskComponent(installer) {
  const quote = (value) => `'${String(value).replace(/'/g, "''")}'`;
  const command = [
    '$ErrorActionPreference = "Stop"',
    `$p = Start-Process -FilePath ${quote(installer)} -ArgumentList '/S' -Verb RunAs -Wait -PassThru`,
    'exit $p.ExitCode',
  ].join('; ');
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command], { windowsHide: true, timeout: 300000 }, (error) => {
      resolve({ ok: !error });
    });
  });
}

async function promptInstallCrossDesk() {
  const installer = crossDeskInstallerFile();
  if (!installer) return { ok: false, error: '安装包未内置 CrossDesk 组件' };
  if (isCrossDeskInstalled()) return { ok: true, alreadyInstalled: true };
  const answer = await dialog.showMessageBox({
    type: 'question',
    title: '安装 CrossDesk 组件',
    message: `${displayName()} 需要 CrossDesk 组件才能建立远程连接`,
    detail: 'CrossDesk 组件随本安装包提供，点击“立即安装”会以管理员权限静默安装（约 20 秒）。已经装过可以点“跳过”。',
    buttons: ['立即安装', '跳过'],
    defaultId: 0,
    cancelId: 1,
  });
  if (answer.response !== 0) {
    config = { ...config, crossDeskPromptSkipped: true };
    try { writeUserConfig({ crossDeskPromptSkipped: true }); } catch {}
    return { ok: false, skipped: true };
  }
  const result = await installCrossDeskComponent(installer);
  if (result.ok && isCrossDeskInstalled()) return { ok: true };
  await dialog.showMessageBox({
    type: 'warning',
    title: '安装未完成',
    message: 'CrossDesk 组件安装未完成',
    detail: '安装程序可能被取消或需要手动确认。可以从「文件 → 安装 CrossDesk 组件…」重新尝试。',
  });
  return { ok: false, error: 'installation failed' };
}

function registerIpc() {
  ipcMain.handle('desktop:notify', (_event, title, body) => notify(title, body));
  ipcMain.handle('desktop:get-info', () => ({
    role,
    productName: productName(),
    appName: displayName(),
    company: config.company || '',
    locked: Boolean(config.locked),
    serverUrl,
    configured: Boolean(serverUrl && role),
    version: app.getVersion(),
    packaged: app.isPackaged,
  }));
  ipcMain.handle('desktop:save-setup', (_event, value) => applySetup(value));
  ipcMain.handle('desktop:set-server-url', (_event, value) => applySetup({ serverUrl: value, role: role }));
  ipcMain.handle('desktop:close-setup', () => {
    setupWindow?.close();
    return true;
  });
  ipcMain.handle('desktop:retry-load', () => {
    if (offlineShown) loadApp();
    return true;
  });
  ipcMain.handle('desktop:read-identity', async () => {
    const cached = readLocalIdentity();
    if (cached.ok) return cached;
    const fallback = await runIdentityHelper();
    if (fallback.ok) return fallback;
    return {
      ok: false,
      error: `${fallback.error || '读取失败'}；本机配置缓存：${cached.error}`,
    };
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

function menuSafeInstall() {
  try {
    installApplicationMenu();
  } catch (error) {
    console.error('menu setup failed:', error.message);
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.on('before-quit', () => { isQuitting = true; });
  app.on('window-all-closed', () => {
    // Keep the tray process alive so customer heartbeats and agent SSE continue.
  });
  app.whenReady().then(async () => {
    const needsSetup = applyConfiguration();
    if (config.locked && needsSetup) {
      dialog.showErrorBox('安装包配置不完整', '这个安装包缺少服务器地址或身份配置，请联系提供安装包的公司重新获取。');
      app.quit();
      return;
    }
    if (typeof config.autoLaunch === 'boolean' && app.isPackaged) {
      try {
        const login = app.getLoginItemSettings();
        if (login.openAtLogin !== config.autoLaunch) {
          app.setLoginItemSettings({ openAtLogin: config.autoLaunch });
        }
      } catch {}
    }
    configureSession();
    registerIpc();
    menuSafeInstall();
    createTray();
    if (!needsSetup && app.isPackaged && !config.crossDeskPromptSkipped) {
      await promptInstallCrossDesk();
    }
    if (needsSetup) {
      openSetupWindow({ firstRun: true });
    } else {
      createWindow();
    }
    app.on('activate', () => {
      if (serverUrl && role) showWindow();
      else openSetupWindow({ firstRun: true });
    });
  }).catch((error) => {
    console.error(error);
    app.quit();
  });
}
