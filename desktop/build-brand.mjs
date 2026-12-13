#!/usr/bin/env node
/*
 * 一条命令产出公司专属交付包：
 *   1. 按品牌文件打包（图标、公司名、锁定身份/服务器）
 *   2. 生成 NSIS 安装程序
 *   3. 用 signing/ 里的证书给主程序与安装包签名
 *
 * 用法：
 *   node build-brand.mjs --brand brands/示例科技.json [--server-url https://help.公司域名.com] [--skip-sign]
 * 或：
 *   pnpm brand -- --brand brands/示例科技.json
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBrand } from './brand.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

function arg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : '';
}

const brandFile = arg('--brand') || process.env.DESKTOP_BRAND || '';
if (!brandFile) {
  console.error('用法：node build-brand.mjs --brand <品牌JSON> [--server-url <地址>] [--skip-sign]');
  process.exit(1);
}

const brand = loadBrand(brandFile, { requireServer: false });
const serverUrl = arg('--server-url') || process.env.DESKTOP_SERVER_URL || '';
const skipSign = process.argv.includes('--skip-sign');
const appDir = path.join(here, 'dist-final', `${brand.slug}-${brand.role}-win32-x64`);
const installerName = `${brand.installerName || brand.appName}-Setup-${version()}.exe`;
const installerPath = path.join(here, 'dist-final', 'installers', installerName);

function version() {
  const pkg = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8'));
  return String(pkg.version || '0.0.0');
}

function run(script, args) {
  console.log(`\n> node ${script} ${args.join(' ')}`);
  const result = spawnSync(process.execPath, [script, ...args], { cwd: here, stdio: 'inherit' });
  if (result.status !== 0) {
    console.error(`\n[brand] 失败：${script}（退出码 ${result.status}）`);
    process.exit(result.status || 1);
  }
}

console.log(`[brand] ${brand.company} / ${brand.appName} / ${brand.role} / v${version()}`);
if (serverUrl) console.log(`[brand] 预置服务器：${serverUrl}`);

if (skipSign) {
  console.log('[brand] 已跳过签名（--skip-sign）');
}

// 1) 打包应用
const buildArgs = ['--brand', brandFile];
if (serverUrl) buildArgs.push('--server-url', serverUrl);
run('build.mjs', buildArgs);

// 2) 先给主程序签名：安装程序会把应用目录整体压缩，必须先签再打包
if (!skipSign) {
  const signingDir = path.join(here, 'signing');
  if (!fs.existsSync(path.join(signingDir, 'codesign.pfx'))) {
    console.warn('[brand] 没有找到 signing/codesign.pfx，跳过签名；如需签名请先运行 node sign.mjs');
  } else {
    run('sign.mjs', ['--app-dir', appDir]);
  }
}

// 3) 生成安装程序（内含已签名的主程序）
const installerArgs = ['--brand', brandFile];
if (serverUrl) installerArgs.push('--server-url', serverUrl);
run('build-installer.mjs', installerArgs);

// 4) 再给安装包本身签名
if (!skipSign && fs.existsSync(path.join(here, 'signing', 'codesign.pfx'))) {
  if (fs.existsSync(installerPath)) run('sign.mjs', ['--files', installerPath]);
  else console.warn(`[brand] 未找到安装包 ${installerPath}，跳过安装包签名`);
}

console.log('\n[brand] 完成');
console.log(`[brand] 应用：${appDir}`);
console.log(`[brand] 安装包：${installerPath}`);
if (!fs.existsSync(installerPath)) {
  const dir = path.join(here, 'dist-final', 'installers');
  const latest = fs.readdirSync(dir)
    .filter((name) => name.toLowerCase().startsWith((brand.installerName || brand.appName).toLowerCase()))
    .map((name) => ({ name, time: fs.statSync(path.join(dir, name)).mtimeMs }))
    .sort((a, b) => b.time - a.time)[0];
  if (latest) console.log(`[brand] 安装包（实际文件名）：${path.join(dir, latest.name)}`);
}
