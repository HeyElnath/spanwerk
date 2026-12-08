'use strict';
// Datenbank-Schicht: SQLite (in Node.js eingebaut, keine Abhängigkeiten)
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const BLOB_DIR = path.join(DATA_DIR, 'blobs');
fs.mkdirSync(BLOB_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'spanwerk.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','programmer','operator')),
  pw_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY,
  number TEXT, name TEXT NOT NULL, contact TEXT, notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  number TEXT, name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','closed')),
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  number TEXT NOT NULL,
  part_number TEXT, part_name TEXT, material TEXT,
  quantity INTEGER, due_date TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','done')),
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS machines (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL, controller TEXT, kind TEXT, notes TEXT,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('nc','setup','drawing','cad','doc','other')),
  name TEXT NOT NULL,
  description TEXT, tags TEXT,
  customer_id INTEGER REFERENCES customers(id),
  project_id INTEGER REFERENCES projects(id),
  order_id INTEGER REFERENCES orders(id),
  machine_id INTEGER REFERENCES machines(id),
  locked_by INTEGER REFERENCES users(id),
  locked_at TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_doc_loc ON documents(customer_id, project_id, order_id);
CREATE TABLE IF NOT EXISTS revisions (
  id INTEGER PRIMARY KEY,
  document_id INTEGER NOT NULL REFERENCES documents(id),
  version INTEGER NOT NULL,
  index_label TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','review','released','rejected','obsolete')),
  filename TEXT NOT NULL, mime TEXT, size INTEGER NOT NULL, sha256 TEXT NOT NULL,
  text_content TEXT,
  comment TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  submitted_at TEXT,
  reviewed_by INTEGER REFERENCES users(id),
  reviewed_at TEXT, review_comment TEXT,
  UNIQUE (document_id, version)
);
CREATE INDEX IF NOT EXISTS idx_rev_doc ON revisions(document_id);
CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY,
  document_id INTEGER NOT NULL REFERENCES documents(id),
  revision_id INTEGER REFERENCES revisions(id),
  user_id INTEGER REFERENCES users(id),
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY,
  ts TEXT NOT NULL DEFAULT (datetime('now')),
  user_id INTEGER REFERENCES users(id),
  action TEXT NOT NULL,
  entity TEXT, entity_id INTEGER,
  document_id INTEGER,
  details TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_doc ON audit(document_id);
`);

const nn = (v) => (v === undefined ? null : v);
const one = (sql, ...p) => db.prepare(sql).get(...p.map(nn));
const all = (sql, ...p) => db.prepare(sql).all(...p.map(nn));
const run = (sql, ...p) => db.prepare(sql).run(...p.map(nn));

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

// ---- Passwörter ----
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(String(pw), salt, 64);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}
function verifyPassword(pw, stored) {
  const [alg, saltHex, keyHex] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const key = crypto.scryptSync(String(pw), Buffer.from(saltHex, 'hex'), 64);
  const ref = Buffer.from(keyHex, 'hex');
  return ref.length === key.length && crypto.timingSafeEqual(ref, key);
}

// ---- Dateiablage (inhaltsadressiert, dedupliziert) ----
function blobPath(sha) { return path.join(BLOB_DIR, sha.slice(0, 2), sha); }
function storeBlob(buf) {
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  const p = blobPath(sha);
  if (!fs.existsSync(p)) {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = p + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, p);
  }
  return sha;
}

// ---- Einstellungen ----
const DEFAULT_SETTINGS = { four_eyes: '1', company: 'Mein CNC-Betrieb' };
function getSettings() {
  const s = { ...DEFAULT_SETTINGS };
  for (const r of all('SELECT key, value FROM settings')) s[r.key] = r.value;
  return s;
}
function setSetting(k, v) {
  run('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', k, String(v));
}

// Erststart: Admin anlegen
if (!one('SELECT id FROM users LIMIT 1')) {
  run("INSERT INTO users(username, display_name, role, pw_hash) VALUES ('admin', 'Administrator', 'admin', ?)", hashPassword('admin'));
  console.log('[spanwerk] Erststart: Benutzer "admin" mit Passwort "admin" angelegt – bitte sofort ändern.');
}

module.exports = { db, one, all, run, tx, hashPassword, verifyPassword, storeBlob, blobPath, getSettings, setSetting, DATA_DIR };
