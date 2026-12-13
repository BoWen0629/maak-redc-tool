import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packagerModule = await import('@electron/packager');
const packager = packagerModule.packager || packagerModule.default;

const icon = path.join(__dirname, 'assets', 'app.ico');
const outRoot = process.env.DESKTOP_OUT || path.join(__dirname, 'dist-final');
const pkg = JSON.parse(await fs.readFile(path.join(__dirname, 'package.json'), 'utf8'));

// One executable serves both roles. The server address and the initial role
// can be baked into the shipped config.json; both can also be changed from the
// in-app setup window without repackaging.
//   DESKTOP_SERVER_URL=https://desk.customer.com pnpm build
//   DESKTOP_ROLE=customer|agent pnpm build     (optional: pre-select a role)
const deliveryServerUrl = (process.env.DESKTOP_SERVER_URL || '').trim();
const deliveryRole = (process.env.DESKTOP_ROLE || '').trim().toLowerCase();
if (deliveryRole && !['customer', 'agent'].includes(deliveryRole)) {
  throw new Error(`DESKTOP_ROLE must be customer or agent, got: ${deliveryRole}`);
}
if (deliveryServerUrl) {
  const parsed = new URL(deliveryServerUrl);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`DESKTOP_SERVER_URL must use http or https, got: ${deliveryServerUrl}`);
  }
  console.log(`[desktop] baking serverUrl (origin only): ${parsed.origin}`);
}
if (deliveryRole) console.log(`[desktop] default role: ${deliveryRole}`);
const deliveryConfig = {
  serverUrl: deliveryServerUrl ? new URL(deliveryServerUrl).origin : '',
  role: deliveryRole,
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

console.log('[desktop] packaging CrossDesk (customer + agent in one app)...');
const appPaths = await packager({
  dir: __dirname,
  name: 'CrossDesk',
  executableName: 'CrossDesk',
  platform: 'win32',
  arch: 'x64',
  out: outRoot,
  overwrite: true,
  asar: true,
  prune: true,
  ...(electronZipDir ? { electronZipDir } : {}),
  icon,
  appVersion: pkg.version,
  appCopyright: 'CrossDesk helpdesk',
  ignore: [
    /^\/dist/,
    /^\/dist-final/,
    /^\/\.cache/,
    /^\/node_modules\/\.cache/,
    /^\/\.git/,
    /^\/README\.md$/,
  ],
});
const appPath = appPaths[0];
if (deliveryRole) {
  await fs.writeFile(path.join(appPath, 'resources', 'role.txt'), `${deliveryRole}\n`, 'utf8');
}
await fs.copyFile(path.join(__dirname, 'identity-helper.ps1'), path.join(appPath, 'resources', 'identity-helper.ps1'));
await fs.writeFile(path.join(appPath, 'config.json'), `${JSON.stringify(deliveryConfig, null, 2)}\n`, 'utf8');
console.log(`[desktop] built: ${appPath}`);
console.log('[desktop] all packages built');
