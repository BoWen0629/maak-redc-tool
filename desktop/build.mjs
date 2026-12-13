import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBrand, toPackagedConfig } from './brand.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packagerModule = await import('@electron/packager');
const packager = packagerModule.packager || packagerModule.default;

let icon = path.join(__dirname, 'assets', 'app.ico');
const outRoot = process.env.DESKTOP_OUT || path.join(__dirname, 'dist-final');
const pkg = JSON.parse(await fs.readFile(path.join(__dirname, 'package.json'), 'utf8'));
const args = process.argv.slice(2);
const brandIndex = args.indexOf('--brand');
const brandFile = (brandIndex !== -1 ? args[brandIndex + 1] : '') || process.env.DESKTOP_BRAND || '';
// --server-url lets the delivery team fill in the company address at build time
// without editing the brand JSON (brands/example.json ships with an empty one).
const serverIndex = args.indexOf('--server-url');
const brandServerUrl = String((serverIndex !== -1 ? args[serverIndex + 1] : '') || '').trim();
const brand = brandFile ? loadBrand(brandFile, { requireServer: false }) : null;
if (brand && brandServerUrl) {
  const parsed = new URL(brandServerUrl);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`--server-url must use http or https, got: ${brandServerUrl}`);
  }
  brand.serverUrl = parsed.origin;
  brand.lockServer = true;
  brand.locked = brand.lockRole && brand.lockServer;
}
if (brand) {
  console.log(`[desktop] company build: ${brand.company} / ${brand.role} / ${brand.serverUrl || '(未设置，首次启动填写)'}`);
  if (brand.icon) {
    const available = await fs.stat(brand.icon).then((s) => s.isFile(), () => false);
    if (available) {
      if (path.extname(brand.icon).toLowerCase() !== '.ico') {
        throw new Error(`品牌图标必须是 .ico 文件（管理员界面会自动把 PNG 转成 ICO）：${brand.icon}`);
      }
      icon = brand.icon;
      console.log(`[desktop] brand icon: ${brand.icon}`);
    } else {
      console.warn(`[desktop] brand.icon not found: ${brand.icon}; falling back to the default icon`);
    }
  }
  if (!brand.serverUrl) {
    console.warn(
      '[desktop] 品牌包没有服务器地址：安装后首次启动会要求填写。'
        + '正式交付请用 --server-url https://客户服务器 重新打包，或先在品牌 JSON 里填 serverUrl。'
    );
  }
}

// One executable serves both roles. The server address and the initial role
// can be baked into the shipped config.json; both can also be changed from the
// in-app setup window without repackaging.
//   DESKTOP_SERVER_URL=https://desk.customer.com pnpm build
//   DESKTOP_ROLE=customer|agent pnpm build     (optional: pre-select a role)
//   pnpm build -- --brand brands/acme.json     (locked delivery build, see docs/MULTI-TENANT.md)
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
const deliveryConfig = brand
  ? toPackagedConfig(brand)
  : {
    serverUrl: deliveryServerUrl ? new URL(deliveryServerUrl).origin : '',
    role: deliveryRole,
    closeToTray: true,
  };

// 离线打包时可以指定已下载的 Electron ZIP 目录；未指定时由 @electron/packager 自行下载。
// 兼容旧机器上的 D:\electron-zips：该目录存在时自动沿用，不存在则忽略。
const LEGACY_ZIP_DIR = 'D:\\electron-zips';
const legacyZipExists = await fs.stat(LEGACY_ZIP_DIR).then((s) => s.isDirectory(), () => false);
const electronZipDir = process.env.ELECTRON_ZIP_DIR || (legacyZipExists ? LEGACY_ZIP_DIR : undefined);
if (!electronZipDir) {
  console.log('[desktop] no local Electron ZIP dir; @electron/packager will download it');
}

console.log(`[desktop] packaging ${brand ? `${brand.company} (${brand.role})` : 'CrossDesk (customer + agent in one app)'}...`);
const appPaths = await packager({
  dir: __dirname,
  name: brand ? `${brand.slug}-${brand.role}` : 'CrossDesk',
  executableName: brand ? brand.executableName : 'CrossDesk',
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
  ...(brand ? {
    win32metadata: {
      CompanyName: brand.company,
      ProductName: brand.appName,
      FileDescription: brand.appName,
      InternalName: brand.executableName,
      OriginalFilename: `${brand.executableName}.exe`,
    },
  } : {}),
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
if (deliveryRole && !brand) {
  await fs.writeFile(path.join(appPath, 'resources', 'role.txt'), `${deliveryRole}\n`, 'utf8');
}
await fs.copyFile(path.join(__dirname, 'identity-helper.ps1'), path.join(appPath, 'resources', 'identity-helper.ps1'));
await fs.writeFile(path.join(appPath, 'config.json'), `${JSON.stringify(deliveryConfig, null, 2)}\n`, 'utf8');
// Ship the official CrossDesk installer so customer machines can install the
// native client from our own package (silently, on first launch).
if (brand?.bundleCrossDesk) {
  const installerSource = process.env.CROSSDESK_INSTALLER
    || path.join(__dirname, '..', 'tools', 'crossdesk-win-x64-v1.7.10.exe');
  const installerTarget = path.join(appPath, 'resources', 'crossdesk', 'CrossDesk-Setup.exe');
  const available = await fs.stat(installerSource).then((s) => s.isFile(), () => false);
  if (available) {
    await fs.mkdir(path.dirname(installerTarget), { recursive: true });
    await fs.copyFile(installerSource, installerTarget);
    console.log(`[desktop] bundled CrossDesk installer: ${path.relative(appPath, installerTarget)}`);
  } else {
    console.warn(`[desktop] CrossDesk installer not found at ${installerSource}; package will not bundle it`);
  }
}
console.log(`[desktop] built: ${appPath}`);
console.log('[desktop] all packages built');
