// Builds a Windows installer (.exe) around an already packaged desktop app.
//
//   pnpm build:installer                       # wrap dist-final/CrossDesk-win32-x64
//   pnpm build:installer -- --brand brands/a-company.json
//   pnpm build:installer -- --app-dir dist-final/company-customer-win32-x64
//
// Requires NSIS (makensis). On Windows install it once with:
//   winget install --id NSIS.NSIS -e
// The output is written to dist-final/installers/.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadBrand } from './brand.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
const args = process.argv.slice(2);

function arg(name) {
  const index = args.indexOf(name);
  return index !== -1 ? args[index + 1] : '';
}

const brandFile = arg('--brand') || process.env.DESKTOP_BRAND || '';
// Template packages intentionally ship without a server address: the customer
// fills it on first launch. So the installer step only requires it when the
// brand JSON itself claims to be locked to a server.
const brand = brandFile ? loadBrand(brandFile, { requireServer: false }) : null;
const installerServerUrl = String(arg('--server-url') || '').trim();
if (brand && installerServerUrl) {
  const parsed = new URL(installerServerUrl);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    console.error(`[installer] --server-url 需要 http/https: ${installerServerUrl}`);
    process.exit(1);
  }
  brand.serverUrl = parsed.origin;
  brand.lockServer = true;
  brand.locked = brand.lockRole && brand.lockServer;
}
if (brand && !brand.serverUrl) {
  console.warn('[installer] 品牌包没有服务器地址：安装后首次启动会要求填写（模板包行为）');
}
const distRoot = path.join(__dirname, 'dist-final');

function defaultAppDir() {
  if (brand) return path.join(distRoot, `${brand.slug}-${brand.role}-win32-x64`);
  return path.join(distRoot, 'CrossDesk-win32-x64');
}

const appDir = path.resolve(arg('--app-dir') || process.env.DESKTOP_APP_DIR || defaultAppDir());
if (!fs.existsSync(appDir)) {
  console.error(`[installer] 找不到已打包目录: ${appDir}`);
  console.error('[installer] 先运行 pnpm build（或 pnpm build -- --brand ...）');
  process.exit(1);
}

function readPackagedConfig() {
  try {
    return JSON.parse(fs.readFileSync(path.join(appDir, 'config.json'), 'utf8'));
  } catch {
    return {};
  }
}

const packaged = readPackagedConfig();
const appName = String(brand?.appName || packaged.appName || 'CrossDesk 协助台').trim();
const company = String(brand?.company || packaged.company || 'CrossDesk').trim();
const role = String(brand?.role || packaged.role || '').trim();
const slug = brand?.slug || 'crossdesk';
const appId = `com.crossdesk.helpdesk.${slug}`;

const executables = fs.readdirSync(appDir).filter((name) => name.toLowerCase().endsWith('.exe'));
if (executables.length === 0) {
  console.error(`[installer] ${appDir} 里没有 .exe，确认这是打包产物而不是安装包目录`);
  process.exit(1);
}
const appExe = executables[0];

function directorySizeKb(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += directorySizeKb(full);
    else if (entry.isFile()) total += fs.statSync(full).size;
  }
  return total;
}

const estimatedKb = Math.max(1, Math.ceil(directorySizeKb(appDir) / 1024));
const version = pkg.version;
const parts = String(version).split('.').map((part) => Number.parseInt(part, 10) || 0);
while (parts.length < 4) parts.push(0);
const viVersion = parts.slice(0, 4).join('.');

const outDir = path.join(distRoot, 'installers');
fs.mkdirSync(outDir, { recursive: true });
const safeName = `${slug}${role ? `-${role}` : ''}-Setup-${version}.exe`;
const installerFileName = brand?.installerName
  ? `${brand.installerName.replace(/[\\/:*?"<>|]/g, '-').trim()}-Setup-${version}.exe`
  : safeName;
const outFile = path.resolve(arg('--out') || path.join(outDir, installerFileName));

const iconArg = arg('--icon') || brand?.icon || '';
const iconFile = iconArg ? path.resolve(iconArg) : path.join(__dirname, 'assets', 'app.ico');
if (iconArg && !fs.existsSync(iconFile)) {
  console.error(`[installer] 找不到图标文件: ${iconFile}`);
  process.exit(1);
}
const appDirName = brand ? `CrossDesk-${slug}` : 'CrossDesk';

const escapeNsis = (value) => String(value).replace(/\$/g, '$$');
const replacements = {
  APP_NAME: escapeNsis(appName),
  APP_VERSION: escapeNsis(version),
  APP_PUBLISHER: escapeNsis(company),
  APP_ID: escapeNsis(appId),
  APP_EXE: escapeNsis(appExe),
  APP_DIR_NAME: escapeNsis(appDirName),
  SOURCE_DIR: escapeNsis(appDir),
  OUT_FILE: escapeNsis(outFile),
  ICON_FILE: escapeNsis(iconFile),
  ESTIMATED_KB: String(estimatedKb),
  VI_VERSION: viVersion,
};

let script = fs.readFileSync(path.join(__dirname, 'installer', 'installer.nsi.tmpl'), 'utf8');
for (const [key, value] of Object.entries(replacements)) {
  script = script.split(`{{${key}}}`).join(value);
}
const leftover = script.match(/\{\{[A-Z_]+\}\}/);
if (leftover) {
  console.error(`[installer] 模板占位符没有全部替换: ${leftover[0]}`);
  process.exit(1);
}

const generatedDir = path.join(__dirname, 'installer', 'generated');
fs.mkdirSync(generatedDir, { recursive: true });
const scriptPath = path.join(generatedDir, `${slug}${role ? `-${role}` : ''}.nsi`);
// NSIS needs a UTF-8 BOM to accept non-ASCII (Chinese) strings.
fs.writeFileSync(scriptPath, `\uFEFF${script}`, 'utf8');

function resolveMakensis() {
  const candidates = [
    process.env.MAKENSIS,
    'C:\\Program Files (x86)\\NSIS\\makensis.exe',
    'C:\\Program Files\\NSIS\\makensis.exe',
    'makensis',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate === 'makensis') {
      const probe = spawnSync('makensis', ['/VERSION'], { encoding: 'utf8' });
      if (probe.status === 0) return candidate;
      continue;
    }
    if (fs.existsSync(candidate)) return candidate;
  }
  return '';
}

const makensis = resolveMakensis();
if (!makensis) {
  console.error('[installer] 找不到 makensis（NSIS）。安装方式：winget install --id NSIS.NSIS -e');
  process.exit(1);
}

console.log(`[installer] app: ${appDir}`);
console.log(`[installer] ${appName} / ${company}${role ? ` / ${role}` : ''} / v${version}`);
const result = spawnSync(makensis, ['/V2', scriptPath], { encoding: 'utf8' });
if (result.status !== 0) {
  console.error(result.stdout || '');
  console.error(result.stderr || '');
  console.error(`[installer] makensis 失败（退出码 ${result.status}），脚本: ${scriptPath}`);
  process.exit(1);
}

if (!fs.existsSync(outFile)) {
  console.error(`[installer] 未生成安装包: ${outFile}`);
  process.exit(1);
}
const sizeMb = (fs.statSync(outFile).size / 1024 / 1024).toFixed(1);
console.log(`[installer] built: ${outFile} (${sizeMb} MB)`);
console.log(`[installer] 双击安装即可；静默安装：setup.exe /S /D=C:\\path`);
