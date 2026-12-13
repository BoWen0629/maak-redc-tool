// Company (tenant) branding for delivery builds.
//
// A delivery build bakes the company name, the helpdesk server address and the
// locked role into config.json, so the people receiving the installer never
// have to choose a server. Example brand file:
//
//   {
//     "company": "示例科技",
//     "appName": "示例远程协助",
//     "serverUrl": "https://help.example.com",
//     "role": "customer",
//     "installerName": "示例远程协助",
//     "icon": "example-logo.ico"
//   }
//
// Build a customer package (no configuration possible) and a separate agent
// package (role "agent") from the same source tree.
//
// `icon` is resolved relative to the brand file (or absolute). Windows packages
// need an .ico file; the in-app brand editor converts PNG uploads for you.
import fs from 'node:fs';
import path from 'node:path';

export const ROLES = ['customer', 'agent'];
export const DEFAULT_APP_NAME = 'CrossDesk 协助台';

function normalizeServerUrl(value) {
  const url = new URL(String(value || '').trim());
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('brand.serverUrl 必须使用 http 或 https');
  }
  return url.origin;
}

export function slugify(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
}

export function validateBrand(input = {}, { requireServer = false } = {}) {
  const company = String(input.company || '').trim();
  if (!company) throw new Error('brand.company 必填（公司名称）');
  if (company.length > 40) throw new Error('brand.company 最长 40 个字符');

  const role = String(input.role || 'customer').trim().toLowerCase();
  if (!ROLES.includes(role)) throw new Error(`brand.role 必须是 ${ROLES.join(' 或 ')}`);

  const serverUrl = input.serverUrl ? normalizeServerUrl(input.serverUrl) : '';
  if (requireServer && !serverUrl) {
    throw new Error(
      'brand.serverUrl 必填：交付包必须预置服务器地址（也可以用 --server-url 在打包时填入）。'
        + '如果确实要让安装后首次启动再填写，请显式设置 "lockServer": false。'
    );
  }

  const appName = String(input.appName || `${company} 远程协助`).trim().slice(0, 40);
  const executableName = String(input.executableName || 'CrossDesk').trim() || 'CrossDesk';
  const installerName = String(input.installerName || appName).trim().slice(0, 60);
  const icon = String(input.icon || '').trim();
  const allowRoleSwitch = input.allowRoleSwitch === true;
  // Role and server address are locked independently: a template package may
  // fix the role but still ask for the company server on first launch.
  const lockRole = input.lockRole === false ? false : !allowRoleSwitch;
  const lockServer = input.lockServer === false || !serverUrl ? false : !allowRoleSwitch;

  return {
    company,
    appName,
    serverUrl,
    role,
    // Legacy flag: fully locked (role + server). Kept for older packages.
    locked: lockRole && lockServer,
    lockRole,
    lockServer,
    allowRoleSwitch,
    bundleCrossDesk: input.bundleCrossDesk !== false,
    executableName,
    installerName,
    icon,
    slug: slugify(company) || 'company',
    // Packaging metadata only, never written into the shipped config.
    installerVersion: String(input.installerVersion || '').trim(),
  };
}

export function loadBrand(filePath, options = {}) {
  const absolute = path.resolve(filePath);
  let parsed;
  try {
    // Windows editors often save JSON with a UTF-8 BOM; JSON.parse rejects it.
    parsed = JSON.parse(fs.readFileSync(absolute, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(`无法读取品牌配置 ${absolute}: ${error.message}`);
  }
  const brand = { ...validateBrand(parsed, options), file: absolute };
  if (brand.icon) {
    brand.icon = path.resolve(path.dirname(absolute), brand.icon);
  }
  return brand;
}

export function toPackagedConfig(brand) {
  return {
    company: brand.company,
    appName: brand.appName,
    serverUrl: brand.serverUrl,
    role: brand.role,
    locked: Boolean(brand.locked),
    lockRole: Boolean(brand.lockRole),
    lockServer: Boolean(brand.lockServer),
    closeToTray: true,
  };
}
