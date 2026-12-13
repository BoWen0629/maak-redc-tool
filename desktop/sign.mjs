// Self-signed code signing for delivery builds.
//
//   node sign.mjs --app-dir dist-final/CrossDesk-win32-x64
//   node sign.mjs --files dist-final/installers/crossdesk-Setup-1.0.0.exe
//
// The first run creates a code-signing certificate in the current user store,
// exports it to desktop/signing/ (PFX + CER) and reuses it afterwards. The CER
// file is the one to install on customer machines (Trusted Root + Trusted
// Publisher) — without that, Windows still shows "unknown publisher".
//
// Self-signed signatures do NOT remove SmartScreen warnings unless the
// certificate is trusted on the target machine; code-signing certificates from
// a public CA are required for that.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const signingDir = path.join(__dirname, 'signing');
const pfxFile = path.join(signingDir, 'codesign.pfx');
const cerFile = path.join(signingDir, 'codesign.cer');
const passwordFile = path.join(signingDir, 'codesign-password.txt');
const subject = process.env.SIGN_SUBJECT || 'CN=CrossDesk Helpdesk Delivery, O=CrossDesk, C=CN';

const args = process.argv.slice(2);
const targets = [];

for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === '--files') {
    const value = args[index + 1] || '';
    for (const file of value.split(',')) if (file.trim()) targets.push(path.resolve(file.trim()));
    index += 1;
  } else if (arg === '--app-dir') {
    const dir = path.resolve(args[index + 1] || '');
    if (fs.existsSync(dir)) {
      targets.push(...listExecutables(dir));
    }
    index += 1;
  } else if (!arg.startsWith('--')) {
    targets.push(path.resolve(arg));
  }
}

function listExecutables(dir) {
  const found = [];
  const queue = [dir];
  let depth = 0;
  while (queue.length && depth < 3) {
    const current = queue.shift();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (['resources', 'locales', 'node_modules'].includes(entry.name)) continue;
        queue.push(full);
      } else if (entry.name.toLowerCase().endsWith('.exe')) {
        found.push(full);
      }
    }
    depth += 1;
  }
  return found;
}

if (!targets.length) {
  console.error('用法: node sign.mjs --app-dir <打包目录> | --files a.exe,b.exe');
  process.exit(1);
}

fs.mkdirSync(signingDir, { recursive: true });
let password = process.env.SIGN_PFX_PASSWORD || '';
if (!password) {
  if (fs.existsSync(passwordFile)) {
    password = fs.readFileSync(passwordFile, 'utf8').trim();
  } else {
    password = crypto.randomBytes(9).toString('base64url');
    fs.writeFileSync(passwordFile, `${password}\n`, 'utf8');
  }
}

const psQuote = (value) => `'${String(value).replace(/'/g, "''")}'`;
const filesBlock = targets.map((file) => `  ${psQuote(file)}`).join(',\n');
const script = `
$ErrorActionPreference = 'Stop'
$subject = ${psQuote(subject)}
$cert = Get-ChildItem Cert:\\CurrentUser\\My -CodeSigningCert -ErrorAction SilentlyContinue |
  Where-Object { $_.Subject -eq $subject -and $_.NotAfter -gt (Get-Date) } |
  Sort-Object NotAfter -Descending |
  Select-Object -First 1
if (-not $cert) {
  $cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject $subject -KeyUsage DigitalSignature -KeyExportPolicy Exportable -NotAfter (Get-Date).AddYears(3) -CertStoreLocation Cert:\\CurrentUser\\My
  Write-Output "CREATED $($cert.Thumbprint)"
}
$secure = ConvertTo-SecureString -String ${psQuote(password)} -AsPlainText -Force
Export-PfxCertificate -Cert $cert -FilePath ${psQuote(pfxFile)} -Password $secure -Force | Out-Null
Export-Certificate -Cert $cert -FilePath ${psQuote(cerFile)} -Type CERT -Force | Out-Null
Write-Output "CERT $($cert.Thumbprint) $($cert.Subject)"
$files = @(
${filesBlock}
)
foreach ($file in $files) {
  if (-not (Test-Path $file)) { Write-Output "MISSING $file"; continue }
  try {
    $sig = Set-AuthenticodeSignature -FilePath $file -Certificate $cert -HashAlgorithm SHA256 -TimestampServer 'http://timestamp.digicert.com'
  } catch {
    $sig = Set-AuthenticodeSignature -FilePath $file -Certificate $cert -HashAlgorithm SHA256
  }
  Write-Output ("SIGNED " + $sig.Status + " " + $file)
}
`;

const scriptFile = path.join(signingDir, 'sign.ps1');
fs.writeFileSync(scriptFile, script, 'utf8');

execFile(
  'powershell.exe',
  ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptFile],
  { windowsHide: true, timeout: 180000 },
  (error, stdout, stderr) => {
    const output = `${stdout || ''}${stderr || ''}`.trim();
    if (output) console.log(output);
    if (error) {
      console.error(`签名失败: ${error.message}`);
      process.exitCode = 1;
    }
    console.log(`[sign] 证书：${cerFile}`);
    console.log('[sign] 在客户端导入证书：Trusted Root Certification Authorities + Trusted Publishers');
  },
);
