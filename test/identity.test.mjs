import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  extractIdentity,
  extractIdentityFromBuffer,
  listCandidateFiles,
  profileDirectories,
  readLocalIdentity,
} = require("../desktop/identity-source.js");

function makeProfile(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "crossdesk-identity-"));
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(root, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, "utf8");
  }
  return root;
}

test("extracts device id and password from a nested JSON profile", () => {
  const text = JSON.stringify({
    user: { id: 123456789, password: "ab12CD", nickname: "desk" },
    lastLogin: 1760000000000,
  });
  assert.deepEqual(extractIdentity(text), { deviceId: "123456789", password: "ab12CD" });
});

test("extracts from ini style key/value lines", () => {
  const text = ["[Remote]", "Device ID=987654321", "Password=A1B2C3", "Theme=dark"].join("\n");
  assert.deepEqual(extractIdentity(text), { deviceId: "987654321", password: "A1B2C3" });
});

test("ignores ids and passwords that do not match the expected shape", () => {
  const tooShortId = JSON.stringify({ deviceId: "12345678", password: "ab12CD" });
  const tooLongPassword = JSON.stringify({ deviceId: "123456789", password: "abcdefg" });
  const unrelatedKeys = JSON.stringify({ sessionId: "123456789", timeout: "ab12CD" });
  assert.equal(extractIdentity(tooShortId), null);
  assert.equal(extractIdentity(tooLongPassword), null);
  assert.equal(extractIdentity(unrelatedKeys), null);
});

test("readLocalIdentity finds the file and reports its source", () => {
  const root = makeProfile({
    "cache/identity.json": JSON.stringify({ identity: { device: "112233445", secret: "z9y8x7" } }),
  });
  const result = readLocalIdentity({ directories: [root] });
  assert.equal(result.ok, true);
  assert.equal(result.deviceId, "112233445");
  assert.equal(result.password, "z9y8x7");
  assert.equal(result.source, path.join(root, "cache", "identity.json"));
});

test("readLocalIdentity explains when nothing matches", () => {
  const empty = makeProfile({ "cache/settings.json": JSON.stringify({ theme: "dark" }) });
  const missing = path.join(empty, "does-not-exist");
  const emptyResult = readLocalIdentity({ directories: [empty] });
  assert.equal(emptyResult.ok, false);
  assert.equal(emptyResult.scanned, 1);
  assert.match(emptyResult.error, /9 位设备 ID 与 6 位密码/);

  const missingResult = readLocalIdentity({ directories: [missing] });
  assert.equal(missingResult.ok, false);
  assert.equal(missingResult.scanned, 0);
  assert.match(missingResult.error, /没有找到 CrossDesk 配置目录/);
});

test("listCandidateFiles only returns supported text files inside the depth limit", () => {
  const root = makeProfile({
    "a.json": "{}",
    "b/notes.log": "x",
    "b/tool.exe": "x",
    "c/d/e/file.ini": "[x]",
  });
  const files = listCandidateFiles([root]).map((file) => path.relative(root, file).split(path.sep).join("/"));
  assert.deepEqual(files.sort(), ["a.json", "c/d/e/file.ini"].sort());
});

test("profileDirectories follows APPDATA and LOCALAPPDATA", () => {
  const directories = profileDirectories({ APPDATA: "C:\\roaming", LOCALAPPDATA: "C:\\local" });
  assert.equal(directories[0], path.join("C:\\local", "CrossDesk", "cache"));
  assert.equal(directories[1], path.join("C:\\local", "CrossDesk"));
  assert.equal(directories[2], path.join("C:\\roaming", "CrossDesk"));
});

test("reads the identity out of CrossDesk's binary credential cache", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "crossdesk-cache-"));
  const cacheDir = path.join(root, "cache");
  fs.mkdirSync(cacheDir, { recursive: true });
  // Mimic the fixed-size struct: magic/version + "id@password" in a char array.
  const body = Buffer.alloc(512, 0);
  body.write("210022241@T0wvfL", 64, "latin1");
  fs.writeFileSync(path.join(cacheDir, "secure_cache_v3.enc"), body);

  const result = readLocalIdentity({ directories: [root] });
  assert.equal(result.ok, true);
  assert.equal(result.deviceId, "210022241");
  assert.equal(result.password, "T0wvfL");
  assert.equal(result.source, path.join(cacheDir, "secure_cache_v3.enc"));
});

test("binary cache files are listed even though .enc is not a text extension", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "crossdesk-cache-"));
  fs.writeFileSync(path.join(root, "secure_cache.enc"), Buffer.alloc(8));
  const files = listCandidateFiles([root]).map((file) => path.basename(file));
  assert.ok(files.includes("secure_cache.enc"));
  assert.equal(extractIdentityFromBuffer(Buffer.from("no identity here")), null);
});

test("parses the CacheV3 struct and prefers the public identity", () => {
  const buffer = Buffer.alloc(448, 0);
  buffer.writeUInt32LE(0x33444358, 0);
  buffer.writeUInt32LE(3, 4);
  buffer.write("883435311@qmREhc", 8, "latin1");
  buffer.write("210022241@T0wvfL", 79, "latin1");
  assert.deepEqual(extractIdentityFromBuffer(buffer), {
    deviceId: "883435311",
    password: "qmREhc",
    field: "public",
  });
});

test("readLocalIdentity prefers the most recently written cache", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "crossdesk-cache-"));
  const cacheDir = path.join(root, "cache");
  fs.mkdirSync(cacheDir, { recursive: true });
  const makeCache = (identity) => {
    const buffer = Buffer.alloc(448, 0);
    buffer.writeUInt32LE(0x33444358, 0);
    buffer.writeUInt32LE(3, 4);
    buffer.write(identity, 8, "latin1");
    return buffer;
  };
  const stale = path.join(cacheDir, "secure_cache_v3.enc");
  const fresh = path.join(root, "secure_cache.enc");
  fs.writeFileSync(stale, makeCache("111111111@aaaaaa"));
  fs.writeFileSync(fresh, makeCache("222222222@bbbbbb"));
  const past = new Date(Date.now() - 60_000);
  fs.utimesSync(stale, past, past);
  const result = readLocalIdentity({ directories: [root] });
  assert.equal(result.ok, true);
  assert.equal(result.deviceId, "222222222");
  assert.equal(result.source, fresh);
  assert.equal(result.field, "public");
});

function makeCacheProfile(settings) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "crossdesk-cache-"));
  const cacheDir = path.join(root, "cache");
  fs.mkdirSync(cacheDir, { recursive: true });
  const buffer = Buffer.alloc(448, 0);
  buffer.writeUInt32LE(0x33444358, 0);
  buffer.writeUInt32LE(3, 4);
  buffer.write("883435311@qWREkc", 8, "latin1");
  buffer.write("210022241@T0wvfL", 79, "latin1");
  fs.writeFileSync(path.join(cacheDir, "secure_cache_v3.enc"), buffer);
  if (settings) fs.writeFileSync(path.join(cacheDir, "config.ini"), settings, "utf8");
  return { root, cacheDir };
}

test("self-hosted mode selects the self-hosted identity and reports the server", () => {
  const { root } = makeCacheProfile(
    [
      "[Settings]",
      "enable_self_hosted = true",
      "signal_server_host = 111.230.146.51",
      "signal_server_port = 9099",
    ].join("\n")
  );
  const result = readLocalIdentity({ directories: [root] });
  assert.equal(result.ok, true);
  assert.equal(result.deviceId, "210022241");
  assert.equal(result.password, "T0wvfL");
  assert.equal(result.field, "self-hosted");
  assert.deepEqual(result.selfHosted, {
    known: true,
    enabled: true,
    host: "111.230.146.51",
    port: 9099,
    source: path.join(root, "cache", "config.ini"),
  });
});

test("official mode selects the public identity even when a stale self-hosted one exists", () => {
  const { root } = makeCacheProfile("[Settings]\nenable_self_hosted = false\n");
  const result = readLocalIdentity({ directories: [root] });
  assert.equal(result.deviceId, "883435311");
  assert.equal(result.password, "qWREkc");
  assert.equal(result.field, "public");
  assert.equal(result.selfHosted.enabled, false);
  assert.equal(result.selfHosted.known, true);
});

test("without config.ini the public identity is used by default", () => {
  const { root } = makeCacheProfile(null);
  const result = readLocalIdentity({ directories: [root] });
  assert.equal(result.deviceId, "883435311");
  assert.equal(result.field, "public");
  assert.equal(result.selfHosted.known, false);
});
