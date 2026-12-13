import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const INSTALLER = path.join(ROOT, "scripts", "install.mjs");

function runInstaller(args) {
  return spawnSync(process.execPath, [INSTALLER, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 30_000,
  });
}

test("systemd 模式生成 .env、service 与 nginx 站点", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "helpdesk-install-"));
  try {
    const envFile = path.join(dir, ".env");
    const outDir = path.join(dir, "generated");
    const result = runInstaller([
      "--mode", "systemd",
      "--domain", "desk.example.com",
      "--signaling", "wss://signal.example.com:9099",
      "--app-dir", "/opt/helpdesk",
      "--env", envFile,
      "--out", outDir,
      "--admin-password", "Test-Pass-123",
      "--non-interactive",
    ]);
    assert.equal(result.status, 0, result.stderr || result.stdout);

    const env = readFileSync(envFile, "utf8");
    assert.match(env, /^BASE_URL=https:\/\/desk\.example\.com$/m);
    assert.match(env, /^PORT=8787$/m);
    assert.match(env, /^HOST=127\.0\.0\.1$/m);
    assert.match(env, /^DB_PATH=\/opt\/helpdesk\/data\/helpdesk\.db$/m);
    assert.match(env, /^COOKIE_SECURE=1$/m);
    assert.match(env, /^CROSSDESK_SIGNALING_URL=wss:\/\/signal\.example\.com:9099$/m);
    assert.match(env, /^ADMIN_PASSWORD=Test-Pass-123$/m);
    assert.match(env, /^CREDENTIALS_KEY=[A-Za-z0-9+/=]{40,}$/m);

    const unit = readFileSync(path.join(outDir, "helpdesk.service"), "utf8");
    assert.match(unit, /^ExecStart=\S+ \/opt\/helpdesk\/src\/server\.js$/m);
    assert.match(unit, /^EnvironmentFile=\/opt\/helpdesk\/\.env$/m);
    assert.match(unit, /^ReadWritePaths=\/opt\/helpdesk\/data$/m);

    const site = readFileSync(path.join(outDir, "helpdesk.conf"), "utf8");
    assert.match(site, /server_name desk\.example\.com;/);
    assert.match(site, /proxy_pass http:\/\/127\.0\.0\.1:8787;/);
    assert.match(site, /proxy_buffering off;/);

    const tls = readFileSync(path.join(outDir, "helpdesk-tls.conf"), "utf8");
    assert.match(tls, /\/etc\/letsencrypt\/live\/desk\.example\.com\/fullchain\.pem/);
    assert.match(tls, /\/etc\/letsencrypt\/live\/desk\.example\.com\/privkey\.pem/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("docker 模式生成 DOMAIN 与容器内数据目录", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "helpdesk-install-"));
  try {
    const envFile = path.join(dir, ".env");
    const result = runInstaller([
      "--mode", "docker",
      "--domain", "docker.example.com",
      "--signaling", "wss://signal.example.com:9099",
      "--env", envFile,
      "--admin-password", "Test-Pass-123",
      "--non-interactive",
    ]);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const env = readFileSync(envFile, "utf8");
    assert.match(env, /^DOMAIN=docker\.example\.com$/m);
    assert.match(env, /^BASE_URL=https:\/\/docker\.example\.com$/m);
    assert.match(env, /^DATA_DIR=\/app\/data$/m);
    assert.match(env, /^DB_PATH=\/app\/data\/helpdesk\.db$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--print 不写文件且输出关键配置", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "helpdesk-install-"));
  try {
    const envFile = path.join(dir, ".env");
    const result = runInstaller([
      "--mode", "systemd",
      "--ip", "203.0.113.10",
      "--no-https",
      "--signaling", "wss://signal.example.com:9099",
      "--env", envFile,
      "--admin-password", "Test-Pass-123",
      "--print",
      "--non-interactive",
    ]);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.ok(!existsSync(envFile), "print 模式不应写文件");
    assert.match(result.stdout, /--- \.env ---/);
    assert.match(result.stdout, /BASE_URL=http:\/\/203\.0\.113\.10/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("缺少域名/IP 时非零退出", () => {
  const result = runInstaller(["--mode", "systemd", "--non-interactive"]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /--domain 或 --ip/);
});

test("非法域名被拒绝", () => {
  const result = runInstaller([
    "--mode", "systemd",
    "--domain", "not a domain",
    "--non-interactive",
  ]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /域名格式/);
});

test("重跑向导保留已有密钥与管理员密码", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "helpdesk-install-"));
  try {
    const envFile = path.join(dir, ".env");
    const outDir = path.join(dir, "generated");
    const baseArgs = [
      "--mode", "systemd",
      "--domain", "desk.example.com",
      "--signaling", "wss://signal.example.com:9099",
      "--app-dir", "/opt/helpdesk",
      "--env", envFile,
      "--out", outDir,
      "--non-interactive",
    ];
    const first = runInstaller([...baseArgs, "--admin-password", "First-Pass-123"]);
    assert.equal(first.status, 0, first.stderr || first.stdout);
    const before = readFileSync(envFile, "utf8");
    const keyBefore = before.match(/^CREDENTIALS_KEY=(.+)$/m)[1];
    assert.match(before, /^ADMIN_PASSWORD=First-Pass-123$/m);

    const second = runInstaller(baseArgs);
    assert.equal(second.status, 0, second.stderr || second.stdout);
    const after = readFileSync(envFile, "utf8");
    assert.equal(after.match(/^CREDENTIALS_KEY=(.+)$/m)[1], keyBefore);
    assert.match(after, /^ADMIN_PASSWORD=First-Pass-123$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
