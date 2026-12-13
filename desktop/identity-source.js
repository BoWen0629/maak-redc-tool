'use strict';

// Reads the CrossDesk device ID and connection password from CrossDesk's own
// local profile instead of clicking buttons on its window.
//
// CrossDesk stores its connection identity under the current user's profile
// (%APPDATA%\CrossDesk and %LOCALAPPDATA%\CrossDesk\cache on Windows). The exact
// file name differs between releases, so this module scans a small allow-list of
// text/JSON/INI files and accepts only a 9-digit device ID paired with a 6
// character alphanumeric password.
//
// The file scan is intentionally read-only and bounded: no file larger than
// 2 MiB, at most 80 files, three directory levels.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const DEVICE_ID_RE = /^\d{9}$/;
const PASSWORD_RE = /^[0-9A-Za-z]{6}$/;
const TEXT_EXTENSIONS = new Set(['.json', '.ini', '.cfg', '.conf', '.txt', '.xml', '.dat', '.properties', '.yaml', '.yml']);
// CrossDesk keeps the logged-in identity in a fixed-size binary credential
// cache (secure_cache_v3.enc). Its name has no text extension, so it must be
// allow-listed explicitly.
const BINARY_CACHE_RE = /^secure_cache(_v\d+)?\.enc$/i;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_FILES = 80;

function profileDirectories(env = process.env) {
  const home = os.homedir();
  const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  return [
    path.join(localAppData, 'CrossDesk', 'cache'),
    path.join(localAppData, 'CrossDesk'),
    path.join(appData, 'CrossDesk'),
    path.join(appData, 'CrossDesk', 'cache'),
  ];
}

function keyScore(key, kind) {
  if (!key) return 0;
  const normalized = String(key).toLowerCase().replace(/[\s_-]+/g, '');
  if (kind === 'id') {
    if (/^(deviceid|userid|clientid|remoteid|id)$/.test(normalized)) return 3;
    if (/(device|user|client|remote)/.test(normalized) && /id$/.test(normalized)) return 3;
    if (/^(device|client|user|remote)$/.test(normalized)) return 2;
    if (normalized === 'id') return 2;
    return 0;
  }
  if (/^(password|passwd|pwd|secret|passcode)$/.test(normalized)) return 3;
  if (/(password|passwd|pwd|passcode)/.test(normalized)) return 2;
  return 0;
}

function toText(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  return '';
}

function validPair(deviceId, password) {
  return DEVICE_ID_RE.test(deviceId) && PASSWORD_RE.test(password);
}

function pairFromEntries(entries) {
  let bestId = null;
  let bestPassword = null;
  for (const { key, value } of entries) {
    const text = toText(value);
    if (!text) continue;
    if (DEVICE_ID_RE.test(text)) {
      const score = keyScore(key, 'id');
      if (score > 0 && (!bestId || score > bestId.score)) bestId = { value: text, score };
    } else if (PASSWORD_RE.test(text)) {
      const score = keyScore(key, 'password');
      if (score > 0 && (!bestPassword || score > bestPassword.score)) bestPassword = { value: text, score };
    }
  }
  if (bestId && bestPassword && validPair(bestId.value, bestPassword.value)) {
    return { deviceId: bestId.value, password: bestPassword.value };
  }
  return null;
}

function walkJson(node, entries, depth = 0) {
  if (!node || depth > 6) return;
  if (Array.isArray(node)) {
    for (const item of node.slice(0, 200)) walkJson(item, entries, depth + 1);
    return;
  }
  if (typeof node !== 'object') return;
  for (const [key, value] of Object.entries(node)) {
    if (value && typeof value === 'object') {
      walkJson(value, entries, depth + 1);
    } else {
      entries.push({ key, value });
    }
  }
}

function regexEntries(text) {
  const entries = [];
  const lineRe = /^[\s"']*([A-Za-z0-9_.\-]{1,64})["']?\s*[:=]\s*["']?([^"',\r\n{}]{1,160})/gm;
  let match;
  while ((match = lineRe.exec(text)) !== null) {
    entries.push({ key: match[1], value: match[2].trim() });
    if (entries.length > 400) break;
  }
  return entries;
}

function extractIdentity(text) {
  if (!text || typeof text !== 'string') return null;
  const head = text.replace(/^\uFEFF/, '').trim();
  if (!head) return null;

  if (head.startsWith('{') || head.startsWith('[')) {
    try {
      const entries = [];
      walkJson(JSON.parse(head), entries);
      const found = pairFromEntries(entries);
      if (found) return found;
    } catch {
      // Not valid JSON after all; fall through to the line parser.
    }
  }

  const fromLines = pairFromEntries(regexEntries(head));
  if (fromLines) return fromLines;

  // Last resort: a bare "device id" style key followed by 9 digits, plus a
  // password style key followed by 6 characters, anywhere in the text.
  const idMatch = head.match(/(?:device|user|client|remote)?[_\s-]?id["'\s:=]+(\d{9})\b/i);
  const passwordMatch = head.match(/(?:pass(?:word)?|pwd)[-_\s"']*[:=]\s*["']?([0-9A-Za-z]{6})\b/i);
  if (idMatch && passwordMatch && validPair(idMatch[1], passwordMatch[1])) {
    return { deviceId: idMatch[1], password: passwordMatch[1] };
  }
  return null;
}

// CacheV3 layout (apps/desktop/src/common/credential_cache.h):
//   uint32 magic = 0x33444358, uint32 version = 3,
//   CacheV2 { char client_id_with_password[17]; ... char self_hosted_id[17]; },
//   pending identity fields, checksum.
// The public identity therefore starts at byte 8 and the old self-hosted
// identity at byte 79. Both are stored as "<9 digit id>@<6 char password>".
const CACHE_MAGIC = 0x33444358;
const CACHE_VERSION = 3;
const CACHE_PUBLIC_OFFSET = 8;
const CACHE_SELF_HOSTED_OFFSET = 79;
// CacheV2 written without the magic header starts at byte 0; its self-hosted
// slot sits 71 bytes in (79 - 8 in the V3 layout).
const CACHE_V2_SELF_HOSTED_OFFSET = 71;
const IDENTITY_SLOT_BYTES = 17;

function readCString(buffer, offset, size) {
  if (offset + size > buffer.length) return '';
  const slice = buffer.subarray(offset, offset + size);
  const end = slice.indexOf(0);
  return slice.subarray(0, end < 0 ? size : end).toString('latin1').trim();
}

function parseIdentityString(value, field) {
  const match = String(value).match(/^(\d{9})@([0-9A-Za-z]{6})$/);
  if (match && validPair(match[1], match[2])) {
    return { deviceId: match[1], password: match[2], field };
  }
  return null;
}

function extractIdentitiesFromBuffer(buffer) {
  if (!buffer || !buffer.length) return null;
  const found = { public: null, selfHosted: null };
  const isV3 = buffer.length >= CACHE_SELF_HOSTED_OFFSET + IDENTITY_SLOT_BYTES
    && buffer.readUInt32LE(0) === CACHE_MAGIC && buffer.readUInt32LE(4) === CACHE_VERSION;
  if (isV3) {
    found.public = parseIdentityString(readCString(buffer, CACHE_PUBLIC_OFFSET, IDENTITY_SLOT_BYTES), 'public');
    found.selfHosted = parseIdentityString(readCString(buffer, CACHE_SELF_HOSTED_OFFSET, IDENTITY_SLOT_BYTES), 'self-hosted');
  } else if (buffer.length >= CACHE_V2_SELF_HOSTED_OFFSET + IDENTITY_SLOT_BYTES) {
    // Older caches have no magic header but keep the same CacheV2 payload.
    found.public = parseIdentityString(readCString(buffer, 0, IDENTITY_SLOT_BYTES), 'public');
    found.selfHosted = parseIdentityString(readCString(buffer, CACHE_V2_SELF_HOSTED_OFFSET, IDENTITY_SLOT_BYTES), 'self-hosted');
  }
  if (found.public || found.selfHosted) return found;
  // Unknown layout: take the first well-formed "id@password" string.
  const match = buffer.toString('latin1').match(/(\d{9})@([0-9A-Za-z]{6})/);
  if (match && validPair(match[1], match[2])) {
    found.public = { deviceId: match[1], password: match[2], field: 'raw' };
    return found;
  }
  return null;
}

function extractIdentityFromBuffer(buffer) {
  const found = extractIdentitiesFromBuffer(buffer);
  if (!found) return null;
  return found.public || found.selfHosted;
}

// CrossDesk stores its connection settings in cache/config.ini. The
// enable_self_hosted flag decides which of the two cached identities is the
// one the client is actually using right now.
function readSettings(directories) {
  for (const dir of directories) {
    for (const file of [path.join(dir, 'config.ini'), path.join(dir, 'cache', 'config.ini')]) {
      let text;
      try {
        text = fs.readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      const values = {};
      for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
        const match = line.match(/^\s*([A-Za-z0-9_.-]+)\s*=\s*(.*)$/);
        if (match) values[match[1].toLowerCase()] = match[2].trim();
      }
      return {
        known: true,
        enableSelfHosted: /^(1|true|yes|on)$/i.test(values.enable_self_hosted || ''),
        host: values.signal_server_host || '',
        port: Number.parseInt(values.signal_server_port || '0', 10) || 0,
        source: file,
      };
    }
  }
  return { known: false, enableSelfHosted: false, host: '', port: 0, source: '' };
}

function listCandidateFiles(directories, maxDepth = 3) {
  const files = [];
  const seen = new Set();
  const visit = (dir, depth) => {
    if (files.length >= MAX_FILES || depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= MAX_FILES) return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < maxDepth) visit(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      if (seen.has(full)) continue;
      const isBinaryCache = BINARY_CACHE_RE.test(entry.name);
      if (!isBinaryCache && !TEXT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
      if (/\.(lock|tmp|log)$/i.test(entry.name)) continue;
      seen.add(full);
      files.push(full);
    }
  };
  for (const dir of directories) visit(dir, 0);
  return files;
}

function readLocalIdentity({ directories = profileDirectories(), maxFiles = MAX_FILES } = {}) {
  const settings = readSettings(directories);
  const all = listCandidateFiles(directories).slice(0, maxFiles);
  const errors = [];
  const candidates = [];
  for (const file of all) {
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) continue;
    candidates.push({ file, mtime: stat.mtimeMs });
  }
  // Newest first: a stale cache left behind by an earlier CrossDesk version
  // must not win over the profile the user is actually logged into.
  candidates.sort((left, right) => right.mtime - left.mtime);
  for (const { file } of candidates) {
    let text;
    try {
      const buffer = fs.readFileSync(file);
      const fromBinary = extractIdentitiesFromBuffer(buffer);
      if (fromBinary) {
        return describeIdentity(fromBinary, settings, file);
      }
      text = buffer.toString('utf8');
    } catch (error) {
      errors.push(`${path.basename(file)}: ${error.code || error.message}`);
      continue;
    }
    const found = extractIdentity(text);
    if (found) {
      const identities = { public: { ...found, field: 'public' }, selfHosted: null };
      return describeIdentity(identities, settings, file);
    }
  }
  return {
    ok: false,
    error: candidates.length
      ? `已扫描 ${candidates.length} 个 CrossDesk 配置文件，但没有找到 9 位设备 ID 与 6 位密码（请确认 CrossDesk 已登录，并处于 ID 连接模式）`
      : '没有找到 CrossDesk 配置目录，请确认 CrossDesk 已安装并至少启动过一次',
    scanned: candidates.length,
    files: candidates.map((candidate) => candidate.file),
    directories,
    errors,
  };
}

function identitySummary(identity) {
  if (!identity) return null;
  return { deviceId: identity.deviceId, password: identity.password, field: identity.field };
}

function describeIdentity(identities, settings, source) {
  const selfHostedInfo = {
    known: settings.known,
    enabled: settings.enableSelfHosted,
    host: settings.host,
    port: settings.port,
    source: settings.source,
  };
  // Follow CrossDesk's own switch: self-hosted mode uses the self-hosted slot,
  // official mode uses the public slot. Fall back to whichever exists.
  let active = settings.known && settings.enableSelfHosted
    ? (identities.selfHosted || identities.public)
    : (identities.public || identities.selfHosted);
  if (!active) return null;
  return {
    ok: true,
    deviceId: active.deviceId,
    password: active.password,
    field: active.field,
    source,
    selfHosted: selfHostedInfo,
    identities: {
      public: identitySummary(identities.public),
      selfHosted: identitySummary(identities.selfHosted),
    },
  };
}

module.exports = {
  DEVICE_ID_RE,
  PASSWORD_RE,
  profileDirectories,
  extractIdentity,
  extractIdentityFromBuffer,
  extractIdentitiesFromBuffer,
  readSettings,
  listCandidateFiles,
  readLocalIdentity,
};
