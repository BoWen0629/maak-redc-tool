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
const outRoot = process.env.DESKTOP_OUT || path.join(__dirname, 'dist');
const pkg = JSON.parse(await fs.readFile(path.join(__dirname, 'package.json'), 'utf8'));

for (const item of roles) {
  console.log(`[desktop] packaging ${item.role}...`);
  const appPaths = await packager({
    dir: __dirname,
    name: item.name,
    executableName: item.role === 'agent' ? 'CrossDesk-Agent' : 'CrossDesk-Customer',
    platform: 'win32',
    arch: 'x64',
    out: path.join(outRoot, item.role),
    overwrite: true,
    asar: true,
    prune: true,
    electronZipDir: 'D:\\electron-zips',
    icon: icon,
    appVersion: pkg.version,
    appCopyright: 'CrossDesk helpdesk',
    win32metadata: item.role === 'customer'
      ? { 'requested-execution-level': 'requireAdministrator' }
      : undefined,
    ignore: [
      /^\/dist/,
      /^\/node_modules\/\.cache/,
      /^\/\.git/,
      /^\/README\.md$/,
    ],
  });
  const appPath = appPaths[0];
  await fs.writeFile(path.join(appPath, 'resources', 'role.txt'), `${item.role}\n`, 'utf8');
  await fs.copyFile(path.join(__dirname, 'identity-helper.ps1'), path.join(appPath, 'resources', 'identity-helper.ps1'));
  await fs.copyFile(path.join(__dirname, 'config.json'), path.join(appPath, 'config.json'));
  console.log(`[desktop] ${item.role}: ${appPath}`);
}

console.log('[desktop] all packages built');
