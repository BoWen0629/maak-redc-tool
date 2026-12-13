import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packagerModule = await import('@electron/packager');
const packager = packagerModule.packager || packagerModule.default;

const roles = [
  { role: 'customer', name: 'CrossDesk-Customer' },
  { role: 'agent', name: 'CrossDesk-Agent' },
];
const icon = path.join(__dirname, 'assets', 'app.ico');
const outRoot = process.env.DESKTOP_OUT || path.join(__dirname, 'dist-final');
const pkg = JSON.parse(await fs.readFile(path.join(__dirname, 'package.json'), 'utf8'));

// Server address baked into the shipped config.json. Leave DESKTOP_SERVER_URL
// empty to ship an unconfigured client: it asks for the server on first launch.
// Example: DESKTOP_SERVER_URL=https://desk.customer.com pnpm build
const deliveryServerUrl = (process.env.DESKTOP_SERVER_URL || '').trim();
if (deliveryServerUrl) {
  const parsed = new URL(deliveryServerUrl);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`DESKTOP_SERVER_URL must use http or https, got: ${deliveryServerUrl}`);
  }
  console.log(`[desktop] baking serverUrl (origin only): ${parsed.origin}`);
}
const deliveryConfig = {
  serverUrl: deliveryServerUrl ? new URL(deliveryServerUrl).origin : '',
  closeToTray: true,
  notifications: true,
};

// 离线打包时可以指定已下载的 Electron ZIP 目录；未指定时由 @electron/packager 自行下载。
// 兼容旧机器上的 D:\electron-zips：该目录存在时自动沿用，不存在则忽略。
const LEGACY_ZIP_DIR = 'D:\\electron-zips';
const legacyZipExists = await fs.stat(LEGACY_ZIP_DIR).then((s) => s.isDirectory(), () => false);
const electronZipDir = process.env.ELECTRON_ZIP_DIR || (legacyZipExists ? LEGACY_ZIP_DIR : undefined);
if (!electronZipDir) {
  console.log('[desktop] no local Electron ZIP dir; @electron/packager will download it');
}

for (const item of roles) {
  console.log(`[desktop] packaging ${item.role}...`);
  const appPaths = await packager({
    dir: __dirname,
    name: item.name,
    executableName: item.role === 'agent' ? 'CrossDesk-Agent' : 'CrossDesk-Customer',
    platform: 'win32',
    arch: 'x64',
    out: outRoot,
    overwrite: true,
    asar: true,
    prune: true,
    ...(electronZipDir ? { electronZipDir } : {}),
    icon: icon,
    appVersion: pkg.version,
    appCopyright: 'CrossDesk helpdesk',
    win32metadata: item.role === 'customer'
      ? { 'requested-execution-level': 'requireAdministrator' }
      : undefined,
    ignore: [
      /^\/dist/,
      /^\/dist-final/,
      /^\/node_modules\/\.cache/,
      /^\/\.git/,
      /^\/README\.md$/,
    ],
  });
  const appPath = appPaths[0];
  await fs.writeFile(path.join(appPath, 'resources', 'role.txt'), `${item.role}\n`, 'utf8');
  await fs.copyFile(path.join(__dirname, 'identity-helper.ps1'), path.join(appPath, 'resources', 'identity-helper.ps1'));
  await fs.writeFile(path.join(appPath, 'config.json'), `${JSON.stringify(deliveryConfig, null, 2)}\n`, 'utf8');
  console.log(`[desktop] ${item.role}: ${appPath}`);
}

console.log('[desktop] all packages built');
