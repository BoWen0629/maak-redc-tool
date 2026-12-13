import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "./config.js";
import { generatePassword, hashPassword } from "./security.js";

fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });

export const db = new DatabaseSync(config.dbPath);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  PRAGMA synchronous = NORMAL;
`);

export function transaction(fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore rollback failure; the original error is more useful
    }
    throw error;
  }
}

export async function migrate() {
  const versionRow = db.prepare("PRAGMA user_version").get();
  const version = Number(versionRow?.user_version || 0);
  if (version < 1) {
    db.exec(`
    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('agent', 'admin')),
      disabled INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_sessions (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      csrf_token TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      revoked_at INTEGER,
      ip_hash TEXT,
      user_agent TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_agent_sessions_agent
      ON agent_sessions(agent_id, revoked_at, expires_at);

    CREATE TABLE IF NOT EXISTS requests (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      note TEXT,
      device_id_cipher TEXT,
      password_cipher TEXT,
      device_id_hash TEXT NOT NULL,
      device_id_last4 TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN (
        'waiting', 'offline', 'assigned', 'connected',
        'completed', 'cancelled', 'expired', 'failed'
      )),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,
      assigned_agent_id TEXT REFERENCES agents(id),
      assigned_at INTEGER,
      claim_expires_at INTEGER,
      connected_at INTEGER,
      closed_at INTEGER,
      close_reason TEXT,
      client_token_hash TEXT NOT NULL,
      client_ip_hash TEXT,
      client_user_agent TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_requests_status_created
      ON requests(status, created_at);
    CREATE INDEX IF NOT EXISTS idx_requests_device
      ON requests(device_id_hash, status);
    CREATE INDEX IF NOT EXISTS idx_requests_client
      ON requests(client_token_hash, created_at);

    CREATE TABLE IF NOT EXISTS request_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      request_id TEXT NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      actor_type TEXT,
      actor_id TEXT,
      detail TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_request_events_request
      ON request_events(request_id, created_at);

    PRAGMA user_version = 1;
  `);
  }

  if (version < 2) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS customers (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        display_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        disabled INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        last_login_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS customer_sessions (
        id TEXT PRIMARY KEY,
        customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        csrf_token TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        revoked_at INTEGER,
        ip_hash TEXT,
        user_agent TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_customer_sessions_customer
        ON customer_sessions(customer_id, revoked_at, expires_at);

      ALTER TABLE requests ADD COLUMN customer_id TEXT REFERENCES customers(id);
      CREATE INDEX IF NOT EXISTS idx_requests_customer
        ON requests(customer_id, created_at);

      PRAGMA user_version = 2;
    `);
  }

  if (version < 3) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        updated_by TEXT
      );

      PRAGMA user_version = 3;
    `);
  }

  await seedInitialAdmin();
}

async function seedInitialAdmin() {
  const count = Number(db.prepare("SELECT COUNT(*) AS n FROM agents").get().n);
  if (count > 0) return;

  let password = config.adminPassword;
  let generated = false;
  if (!password) {
    password = generatePassword();
    generated = true;
  }

  const id = crypto.randomUUID();
  const passwordHash = await hashPassword(password);
  db.prepare(`
    INSERT INTO agents (id, username, display_name, password_hash, role, created_at)
    VALUES (?, ?, ?, ?, 'admin', ?)
  `).run(id, config.adminUsername, config.adminDisplayName, passwordHash, Date.now());

  if (generated) {
    const file = path.join(config.dataDir, "initial-admin-password.txt");
    fs.writeFileSync(
      file,
      `username: ${config.adminUsername}\npassword: ${password}\ngenerated: ${new Date().toISOString()}\n`,
      { mode: 0o600 },
    );
    console.log("=".repeat(72));
    console.log("[setup] Created the initial administrator account.");
    console.log(`[setup] Username: ${config.adminUsername}`);
    console.log(`[setup] Password: ${password}`);
    console.log(`[setup] Also written to: ${file}`);
    console.log("[setup] Change this password after logging in.");
    console.log("=".repeat(72));
  } else {
    console.log(`[setup] Created initial administrator "${config.adminUsername}" from ADMIN_PASSWORD.`);
  }
}
