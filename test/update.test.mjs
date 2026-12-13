import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  healthUrlFor,
  parseArgs,
  parseEnvFile,
  pruneBackups,
  readVersion,
  timestamp,
} from "../scripts/update.mjs";

test("parseArgs 读取发布包与部署参数", () => {
  const options = parseArgs([
    "--bundle", "release.tar.gz",
    "--app-dir", "/srv/helpdesk",
    "--service", "desk",
    "--keep", "3",
    "--no-health",
    "--dry-run",
  ]);
  assert.equal(options.bundle, "release.tar.gz");
  assert.equal(options.appDir, "/srv/helpdesk");
  assert.equal(options.service, "desk");
  assert.equal(options.keep, 3);
  assert.equal(options.noHealth, true);
  assert.equal(options.dryRun, true);
  assert.equal(options.check, false);
});

test("parseArgs 拒绝缺少参数与未知参数", () => {
  assert.throws(() => parseArgs(["--bundle"]), /缺少参数/);
  assert.throws(() => parseArgs(["--what"]), /未知参数/);
});

test("parseEnvFile 支持引号、注释与空行", () => {
  const env = parseEnvFile([
    "# comment",
    "PORT=8899",
    'BASE_URL="https://desk.example.com"',
    "ADMIN_PASSWORD='maaktest'",
    "",
    "EMPTY=",
  ].join("\n"));
  assert.equal(env.get("PORT"), "8899");
  assert.equal(env.get("BASE_URL"), "https://desk.example.com");
  assert.equal(env.get("ADMIN_PASSWORD"), "maaktest");
  assert.equal(env.get("EMPTY"), "");
  assert.equal(env.has("# comment"), false);
});

test("healthUrlFor 使用 .env 的 PORT，显式地址优先", () => {
  assert.equal(healthUrlFor("PORT=9000\n"), "http://127.0.0.1:9000/healthz");
  assert.equal(healthUrlFor(""), "http://127.0.0.1:8787/healthz");
  assert.equal(healthUrlFor("PORT=9000", "http://127.0.0.1:7000/healthz"), "http://127.0.0.1:7000/healthz");
});

test("timestamp 生成稳定且可排序的目录名", () => {
  const value = timestamp(new Date(2026, 11, 13, 21, 7));
  assert.equal(value, "20261213-2107");
});

test("pruneBackups 只保留最近 N 份", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "helpdesk-backup-test-"));
  for (const name of ["20260101-0001", "20260102-0001", "20260103-0001"]) {
    fs.mkdirSync(path.join(dir, name));
  }
  const removed = pruneBackups(dir, 2, { dryRun: false });
  assert.equal(removed, 1);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["20260102-0001", "20260103-0001"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("readVersion 读取 package.json，缺失时返回 unknown", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "helpdesk-version-test-"));
  assert.equal(readVersion(dir), "unknown");
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version: "9.9.9" }), "utf8");
  assert.equal(readVersion(dir), "9.9.9");
  fs.rmSync(dir, { recursive: true, force: true });
});
