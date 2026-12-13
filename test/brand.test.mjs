import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadBrand, slugify, toPackagedConfig, validateBrand } from '../desktop/brand.mjs';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'brand-test-'));
}

test('validateBrand 生成锁定配置与默认值', () => {
  const brand = validateBrand({ company: '示例科技', serverUrl: 'https://help.example.com/app' }, { requireServer: true });
  assert.equal(brand.company, '示例科技');
  assert.equal(brand.appName, '示例科技 远程协助');
  assert.equal(brand.serverUrl, 'https://help.example.com');
  assert.equal(brand.role, 'customer');
  assert.equal(brand.locked, true);
  assert.equal(brand.lockRole, true);
  assert.equal(brand.lockServer, true);
  assert.equal(brand.allowRoleSwitch, false);
  assert.equal(brand.bundleCrossDesk, true);
  assert.equal(brand.slug, 'company');
});

test('allowRoleSwitch 可以显式解锁', () => {
  const brand = validateBrand({ company: 'Acme', serverUrl: 'http://10.0.0.5:8787', allowRoleSwitch: true });
  assert.equal(brand.locked, false);
  assert.equal(brand.lockRole, false);
  assert.equal(brand.lockServer, false);
  assert.equal(brand.slug, 'acme');
});

test('模板品牌包可以留空服务器地址，首次启动再填写', () => {
  const brand = validateBrand({ company: '示例科技', serverUrl: '', role: 'customer' });
  assert.equal(brand.serverUrl, '');
  assert.equal(brand.lockRole, true);
  assert.equal(brand.lockServer, false);
  assert.equal(brand.locked, false);
});

test('lockServer false 允许打包时留地址、首次启动填写', () => {
  const brand = validateBrand({ company: 'Acme', serverUrl: '', lockServer: false });
  assert.equal(brand.lockServer, false);
  const withServer = validateBrand({ company: 'Acme', serverUrl: 'https://a.example.com', lockServer: false });
  assert.equal(withServer.serverUrl, 'https://a.example.com');
  assert.equal(withServer.lockServer, false);
  assert.equal(withServer.locked, false);
});

test('交付包必须预置服务器地址', () => {
  assert.throws(() => validateBrand({ company: '示例科技' }, { requireServer: true }), /brand\.serverUrl 必填/);
  assert.throws(() => validateBrand({ company: '示例科技', serverUrl: 'ftp://x' }), /http 或 https/);
});

test('非法公司名或角色直接报错', () => {
  assert.throws(() => validateBrand({}), /brand\.company 必填/);
  assert.throws(() => validateBrand({ company: '示例', role: 'admin' }), /brand\.role/);
});

test('安装包名与 Logo 字段会解析为绝对路径', () => {
  const dir = tempDir();
  const logo = path.join(dir, 'logo.ico');
  fs.writeFileSync(logo, Buffer.from('fake'));
  const file = path.join(dir, 'brand.json');
  fs.writeFileSync(file, JSON.stringify({
    company: '示例科技',
    installerName: '示例远程协助',
    icon: 'logo.ico',
  }));
  const brand = loadBrand(file);
  assert.equal(brand.installerName, '示例远程协助');
  assert.equal(brand.icon, logo);

  const fallback = validateBrand({ company: 'Acme', appName: 'Acme 助手' });
  assert.equal(fallback.installerName, 'Acme 助手');
  assert.equal(fallback.icon, '');
});

test('管理员导出的品牌文件可以直接被 loadBrand 读取（含 BOM）', () => {
  const dir = tempDir();
  const file = path.join(dir, 'brand.json');
  fs.writeFileSync(file, `\uFEFF${JSON.stringify({ company: 'B 公司', lockRole: true, lockServer: false })}`, 'utf8');
  const brand = loadBrand(file);
  assert.equal(brand.company, 'B 公司');
  assert.equal(brand.lockRole, true);
  assert.equal(brand.lockServer, false);
});

test('toPackagedConfig 只包含随包下发的字段', () => {
  const brand = validateBrand({ company: '示例科技', serverUrl: 'https://help.example.com', appName: '示例远程' });
  const config = toPackagedConfig(brand);
  assert.deepEqual(config, {
    company: '示例科技',
    appName: '示例远程',
    serverUrl: 'https://help.example.com',
    role: 'customer',
    locked: true,
    lockRole: true,
    lockServer: true,
    closeToTray: true,
  });
});

test('loadBrand 读取 JSON 文件并保留路径', () => {
  const dir = tempDir();
  const file = path.join(dir, 'acme.json');
  fs.writeFileSync(file, JSON.stringify({ company: 'Acme', serverUrl: 'https://a.example.com', role: 'agent' }));
  const brand = loadBrand(file, { requireServer: true });
  assert.equal(brand.company, 'Acme');
  assert.equal(brand.role, 'agent');
  assert.equal(brand.file, file);
});

test('loadBrand 容忍 Windows 编辑器写入的 BOM', () => {
  const dir = tempDir();
  const file = path.join(dir, 'bom.json');
  fs.writeFileSync(file, `\uFEFF${JSON.stringify({ company: 'Acme', serverUrl: 'https://a.example.com' })}`);
  const brand = loadBrand(file, { requireServer: true });
  assert.equal(brand.company, 'Acme');
});

test('loadBrand 对缺失或损坏的文件给出中文错误', () => {
  const dir = tempDir();
  assert.throws(() => loadBrand(path.join(dir, 'missing.json')), /无法读取品牌配置/);
  const broken = path.join(dir, 'broken.json');
  fs.writeFileSync(broken, '{ not json');
  assert.throws(() => loadBrand(broken), /无法读取品牌配置/);
});

test('slugify 生成可用的目录名', () => {
  assert.equal(slugify('示例科技'), '');
  assert.equal(slugify('Acme 科技 Ltd.'), 'acme-ltd');
  assert.equal(slugify('  ---  '), '');
});
