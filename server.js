'use strict';
// Spanwerk – Server (Node.js, ohne externe Abhängigkeiten)
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const D = require('./db');
const { one, all, run, tx } = D;

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_UPLOAD = Number(process.env.MAX_UPLOAD_MB || 200) * 1024 * 1024;
const SESSION_DAYS = 14;

const TYPES = ['nc', 'setup', 'drawing', 'cad', 'doc', 'other'];
const ROLES = ['admin', 'programmer', 'operator'];

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = (msg) => new HttpError(400, msg);

// ---------- Hilfsfunktionen ----------
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'Datei zu groß')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) {
  const buf = await readBody(req, 2 * 1024 * 1024);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch { throw bad('Ungültiges JSON'); }
}
function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
const toInt = (v) => (v === undefined || v === null || v === '' ? null : (Number.isInteger(Number(v)) ? Number(v) : (() => { throw bad('Ungültige ID'); })()));
const str = (v, max = 2000) => (v === undefined || v === null ? null : String(v).trim().slice(0, max) || null);

function audit(user, action, entity, entityId, documentId, details) {
  run('INSERT INTO audit(user_id, action, entity, entity_id, document_id, details) VALUES (?,?,?,?,?,?)',
    user ? user.id : null, action, entity, entityId, documentId, details ? String(details).slice(0, 1000) : null);
}
function requireRole(user, ...roles) {
  if (!roles.includes(user.role)) throw new HttpError(403, 'Keine Berechtigung für diese Aktion');
}
const canEdit = (u) => u.role === 'admin' || u.role === 'programmer';

// Text-Erkennung: NC-Programme sind Text, oft in ISO-8859-1 (Umlaute in Kommentaren)
function extractText(buf) {
  if (buf.length > 10 * 1024 * 1024) return null;
  const probe = buf.subarray(0, Math.min(buf.length, 8192));
  if (probe.includes(0)) return null;
  let text = buf.toString('utf8');
  if (text.includes('�')) text = buf.toString('latin1');
  let ctrl = 0;
  for (let i = 0; i < Math.min(text.length, 8192); i++) {
    const c = text.charCodeAt(i);
    if (c < 32 && c !== 9 && c !== 10 && c !== 13 && c !== 12) ctrl++;
  }
  return ctrl > 8 ? null : text;
}
const MIME = {
  '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.json': 'application/json',
  '.txt': 'text/plain', '.csv': 'text/csv', '.step': 'model/step', '.stp': 'model/step', '.dxf': 'image/vnd.dxf',
};
const mimeFor = (filename) => MIME[path.extname(filename || '').toLowerCase()] || 'application/octet-stream';

function indexLabel(n) { // 0 -> A, 25 -> Z, 26 -> AA
  let s = ''; n += 1;
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

function resolveLocation({ customer_id, project_id, order_id }) {
  order_id = toInt(order_id); project_id = toInt(project_id); customer_id = toInt(customer_id);
  if (order_id) {
    const o = one('SELECT o.id, o.project_id, p.customer_id FROM orders o JOIN projects p ON p.id = o.project_id WHERE o.id = ?', order_id);
    if (!o) throw bad('Auftrag nicht gefunden');
    return { customer_id: o.customer_id, project_id: o.project_id, order_id: o.id };
  }
  if (project_id) {
    const p = one('SELECT id, customer_id FROM projects WHERE id = ?', project_id);
    if (!p) throw bad('Projekt nicht gefunden');
    return { customer_id: p.customer_id, project_id: p.id, order_id: null };
  }
  if (customer_id) {
    if (!one('SELECT id FROM customers WHERE id = ?', customer_id)) throw bad('Kunde nicht gefunden');
    return { customer_id, project_id: null, order_id: null };
  }
  return { customer_id: null, project_id: null, order_id: null };
}

const DOC_SELECT = `
  SELECT d.*, c.name AS customer_name, p.name AS project_name, p.number AS project_number,
         o.number AS order_number, m.name AS machine_name, lu.display_name AS locked_by_name,
         lr.id AS latest_id, lr.version AS latest_version, lr.status AS latest_status, lr.index_label AS latest_index,
         lr.filename AS latest_filename, lr.size AS latest_size, lr.created_at AS latest_at, lu2.display_name AS latest_by,
         rr.id AS released_id, rr.version AS released_version, rr.index_label AS released_index, rr.reviewed_at AS released_at
  FROM documents d
  LEFT JOIN customers c ON c.id = d.customer_id
  LEFT JOIN projects p ON p.id = d.project_id
  LEFT JOIN orders o ON o.id = d.order_id
  LEFT JOIN machines m ON m.id = d.machine_id
  LEFT JOIN users lu ON lu.id = d.locked_by
  LEFT JOIN revisions lr ON lr.id = (SELECT id FROM revisions WHERE document_id = d.id ORDER BY version DESC LIMIT 1)
  LEFT JOIN users lu2 ON lu2.id = lr.created_by
  LEFT JOIN revisions rr ON rr.id = (SELECT id FROM revisions WHERE document_id = d.id AND status = 'released' ORDER BY version DESC LIMIT 1)
`;

function getDoc(id) {
  const d = one(DOC_SELECT + ' WHERE d.id = ?', toInt(id));
  if (!d) throw new HttpError(404, 'Dokument nicht gefunden');
  return d;
}
function getRev(id) {
  const r = one('SELECT * FROM revisions WHERE id = ?', toInt(id));
  if (!r) throw new HttpError(404, 'Revision nicht gefunden');
  return r;
}
function assertRevVisible(user, rev) {
  // Maschinenbediener dürfen nur freigegebene Stände sehen – Sicherheitsregel an der Maschine.
  if (user.role === 'operator' && rev.status !== 'released') throw new HttpError(403, 'Nur freigegebene Revisionen sind für Bediener sichtbar');
}

function addRevision(user, doc, buf, filename, comment) {
  const text = extractText(buf);
  const sha = D.storeBlob(buf);
  const last = one('SELECT MAX(version) AS v FROM revisions WHERE document_id = ?', doc.id);
  const version = (last && last.v ? last.v : 0) + 1;
  const prev = version > 1 ? one('SELECT sha256 FROM revisions WHERE document_id = ? AND version = ?', doc.id, version - 1) : null;
  if (prev && prev.sha256 === sha) throw bad('Inhalt ist identisch mit der letzten Revision – keine neue Revision angelegt');
  const r = run(`INSERT INTO revisions(document_id, version, filename, mime, size, sha256, text_content, comment, created_by)
                 VALUES (?,?,?,?,?,?,?,?,?)`, doc.id, version, filename, mimeFor(filename), buf.length, sha, text, comment, user.id);
  run("UPDATE documents SET updated_at = datetime('now') WHERE id = ?", doc.id);
  audit(user, 'revision.create', 'revision', Number(r.lastInsertRowid), doc.id, `Version ${version}${comment ? ': ' + comment : ''}`);
  return Number(r.lastInsertRowid);
}

// ---------- Router ----------
const routes = [];
const route = (method, pattern, handler, opts = {}) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, handler, opts });
};

// --- Authentifizierung ---
route('POST', '/api/login', async (req, res) => {
  const { username, password } = await readJson(req);
  const u = one('SELECT * FROM users WHERE username = ? AND active = 1', str(username, 100));
  if (!u || !D.verifyPassword(password || '', u.pw_hash)) {
    await new Promise((r) => setTimeout(r, 400));
    throw new HttpError(401, 'Benutzername oder Passwort falsch');
  }
  const sid = crypto.randomBytes(32).toString('hex');
  run("INSERT INTO sessions(id, user_id, expires_at) VALUES (?, ?, datetime('now', ?))", sid, u.id, `+${SESSION_DAYS} days`);
  run("DELETE FROM sessions WHERE expires_at < datetime('now')");
  audit(u, 'login', 'user', u.id);
  res.setHeader('Set-Cookie', `sid=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}`);
  send(res, 200, { ok: true });
}, { public: true });

route('POST', '/api/logout', async (req, res, { sid }) => {
  run('DELETE FROM sessions WHERE id = ?', sid);
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  send(res, 200, { ok: true });
});

route('GET', '/api/me', async (req, res, { user }) => {
  send(res, 200, { user: { id: user.id, username: user.username, display_name: user.display_name, role: user.role }, settings: D.getSettings() });
});
route('POST', '/api/me/password', async (req, res, { user }) => {
  const { old_password, new_password } = await readJson(req);
  if (!D.verifyPassword(old_password || '', user.pw_hash)) throw bad('Altes Passwort ist falsch');
  if (!new_password || String(new_password).length < 6) throw bad('Neues Passwort muss mindestens 6 Zeichen haben');
  run('UPDATE users SET pw_hash = ? WHERE id = ?', D.hashPassword(new_password), user.id);
  audit(user, 'user.password', 'user', user.id);
  send(res, 200, { ok: true });
});

// --- Benutzer (Admin) ---
route('GET', '/api/users', async (req, res, { user }) => {
  send(res, 200, all('SELECT id, username, display_name, role, active, created_at FROM users ORDER BY display_name'));
});
route('POST', '/api/users', async (req, res, { user }) => {
  requireRole(user, 'admin');
  const b = await readJson(req);
  if (!str(b.username) || !str(b.display_name)) throw bad('Benutzername und Name sind Pflicht');
  if (!ROLES.includes(b.role)) throw bad('Ungültige Rolle');
  if (!b.password || String(b.password).length < 6) throw bad('Passwort muss mindestens 6 Zeichen haben');
  if (one('SELECT id FROM users WHERE username = ?', str(b.username))) throw bad('Benutzername existiert bereits');
  const r = run('INSERT INTO users(username, display_name, role, pw_hash) VALUES (?,?,?,?)', str(b.username, 100), str(b.display_name, 200), b.role, D.hashPassword(b.password));
  audit(user, 'user.create', 'user', Number(r.lastInsertRowid), null, b.username);
  send(res, 201, { id: Number(r.lastInsertRowid) });
});
route('PUT', '/api/users/:id', async (req, res, { user, params }) => {
  requireRole(user, 'admin');
  const b = await readJson(req);
  const u = one('SELECT * FROM users WHERE id = ?', toInt(params.id));
  if (!u) throw new HttpError(404, 'Benutzer nicht gefunden');
  if (b.role && !ROLES.includes(b.role)) throw bad('Ungültige Rolle');
  if (u.id === user.id && (b.role && b.role !== 'admin' || b.active === false || b.active === 0)) throw bad('Eigenen Admin-Zugang nicht entziehen');
  run('UPDATE users SET display_name = COALESCE(?, display_name), role = COALESCE(?, role), active = COALESCE(?, active) WHERE id = ?',
    str(b.display_name, 200), b.role, b.active === undefined ? null : (b.active ? 1 : 0), u.id);
  if (b.password) {
    if (String(b.password).length < 6) throw bad('Passwort muss mindestens 6 Zeichen haben');
    run('UPDATE users SET pw_hash = ? WHERE id = ?', D.hashPassword(b.password), u.id);
    run('DELETE FROM sessions WHERE user_id = ?', u.id);
  }
  if (b.active === false || b.active === 0) run('DELETE FROM sessions WHERE user_id = ?', u.id);
  audit(user, 'user.update', 'user', u.id, null, u.username);
  send(res, 200, { ok: true });
});

// --- Einstellungen ---
route('PUT', '/api/settings', async (req, res, { user }) => {
  requireRole(user, 'admin');
  const b = await readJson(req);
  if ('four_eyes' in b) D.setSetting('four_eyes', b.four_eyes ? '1' : '0');
  if ('company' in b) D.setSetting('company', str(b.company, 200) || '');
  audit(user, 'settings.update', 'settings', null, null, JSON.stringify(b));
  send(res, 200, D.getSettings());
});

// --- Struktur: Kunden / Projekte / Aufträge ---
route('GET', '/api/tree', async (req, res) => {
  const customers = all('SELECT id, number, name FROM customers ORDER BY name');
  const projects = all('SELECT id, customer_id, number, name, status FROM projects ORDER BY number, name');
  const orders = all('SELECT id, project_id, number, part_number, part_name, status, due_date FROM orders ORDER BY number');
  const pById = new Map();
  for (const c of customers) c.projects = [];
  const cById = new Map(customers.map((c) => [c.id, c]));
  for (const p of projects) { p.orders = []; pById.set(p.id, p); cById.get(p.customer_id)?.projects.push(p); }
  for (const o of orders) pById.get(o.project_id)?.orders.push(o);
  const unassigned = one('SELECT COUNT(*) AS n FROM documents WHERE customer_id IS NULL AND archived = 0').n;
  send(res, 200, { customers, unassigned });
});

route('GET', '/api/customers/:id', async (req, res, { params }) => {
  const c = one('SELECT * FROM customers WHERE id = ?', toInt(params.id));
  if (!c) throw new HttpError(404, 'Kunde nicht gefunden');
  c.projects = all(`SELECT p.*, (SELECT COUNT(*) FROM orders WHERE project_id = p.id) AS order_count,
                    (SELECT COUNT(*) FROM documents WHERE project_id = p.id AND archived = 0) AS doc_count
                    FROM projects p WHERE customer_id = ? ORDER BY number, name`, c.id);
  send(res, 200, c);
});
route('POST', '/api/customers', async (req, res, { user }) => {
  if (!canEdit(user)) throw new HttpError(403, 'Keine Berechtigung');
  const b = await readJson(req);
  if (!str(b.name)) throw bad('Name ist Pflicht');
  const r = run('INSERT INTO customers(number, name, contact, notes) VALUES (?,?,?,?)', str(b.number, 50), str(b.name, 200), str(b.contact, 500), str(b.notes, 5000));
  audit(user, 'customer.create', 'customer', Number(r.lastInsertRowid), null, b.name);
  send(res, 201, { id: Number(r.lastInsertRowid) });
});
route('PUT', '/api/customers/:id', async (req, res, { user, params }) => {
  if (!canEdit(user)) throw new HttpError(403, 'Keine Berechtigung');
  const b = await readJson(req);
  if (!str(b.name)) throw bad('Name ist Pflicht');
  run('UPDATE customers SET number = ?, name = ?, contact = ?, notes = ? WHERE id = ?', str(b.number, 50), str(b.name, 200), str(b.contact, 500), str(b.notes, 5000), toInt(params.id));
  audit(user, 'customer.update', 'customer', toInt(params.id), null, b.name);
  send(res, 200, { ok: true });
});
route('DELETE', '/api/customers/:id', async (req, res, { user, params }) => {
  requireRole(user, 'admin');
  const id = toInt(params.id);
  if (one('SELECT id FROM projects WHERE customer_id = ? LIMIT 1', id) || one('SELECT id FROM documents WHERE customer_id = ? LIMIT 1', id))
    throw bad('Kunde hat noch Projekte oder Dokumente');
  run('DELETE FROM customers WHERE id = ?', id);
  audit(user, 'customer.delete', 'customer', id);
  send(res, 200, { ok: true });
});

route('GET', '/api/projects/:id', async (req, res, { params }) => {
  const p = one('SELECT p.*, c.name AS customer_name FROM projects p JOIN customers c ON c.id = p.customer_id WHERE p.id = ?', toInt(params.id));
  if (!p) throw new HttpError(404, 'Projekt nicht gefunden');
  p.orders = all(`SELECT o.*, (SELECT COUNT(*) FROM documents WHERE order_id = o.id AND archived = 0) AS doc_count
                  FROM orders o WHERE project_id = ? ORDER BY number`, p.id);
  send(res, 200, p);
});
route('POST', '/api/projects', async (req, res, { user }) => {
  if (!canEdit(user)) throw new HttpError(403, 'Keine Berechtigung');
  const b = await readJson(req);
  if (!str(b.name)) throw bad('Name ist Pflicht');
  if (!one('SELECT id FROM customers WHERE id = ?', toInt(b.customer_id))) throw bad('Kunde fehlt');
  const r = run('INSERT INTO projects(customer_id, number, name, status, notes) VALUES (?,?,?,?,?)',
    toInt(b.customer_id), str(b.number, 50), str(b.name, 200), b.status === 'closed' ? 'closed' : 'active', str(b.notes, 5000));
  audit(user, 'project.create', 'project', Number(r.lastInsertRowid), null, b.name);
  send(res, 201, { id: Number(r.lastInsertRowid) });
});
route('PUT', '/api/projects/:id', async (req, res, { user, params }) => {
  if (!canEdit(user)) throw new HttpError(403, 'Keine Berechtigung');
  const b = await readJson(req);
  if (!str(b.name)) throw bad('Name ist Pflicht');
  run('UPDATE projects SET number = ?, name = ?, status = ?, notes = ? WHERE id = ?',
    str(b.number, 50), str(b.name, 200), b.status === 'closed' ? 'closed' : 'active', str(b.notes, 5000), toInt(params.id));
  audit(user, 'project.update', 'project', toInt(params.id), null, b.name);
  send(res, 200, { ok: true });
});
route('DELETE', '/api/projects/:id', async (req, res, { user, params }) => {
  requireRole(user, 'admin');
  const id = toInt(params.id);
  if (one('SELECT id FROM orders WHERE project_id = ? LIMIT 1', id) || one('SELECT id FROM documents WHERE project_id = ? LIMIT 1', id))
    throw bad('Projekt hat noch Aufträge oder Dokumente');
  run('DELETE FROM projects WHERE id = ?', id);
  audit(user, 'project.delete', 'project', id);
  send(res, 200, { ok: true });
});

const ORDER_STATUS = ['open', 'in_progress', 'done'];
route('GET', '/api/orders/:id', async (req, res, { params }) => {
  const o = one(`SELECT o.*, p.name AS project_name, p.number AS project_number, p.customer_id, c.name AS customer_name
                 FROM orders o JOIN projects p ON p.id = o.project_id JOIN customers c ON c.id = p.customer_id WHERE o.id = ?`, toInt(params.id));
  if (!o) throw new HttpError(404, 'Auftrag nicht gefunden');
  send(res, 200, o);
});
function orderFields(b) {
  if (!str(b.number)) throw bad('Auftragsnummer ist Pflicht');
  const qty = b.quantity === '' || b.quantity == null ? null : Number(b.quantity);
  if (qty !== null && (!Number.isFinite(qty) || qty < 0)) throw bad('Ungültige Stückzahl');
  if (b.due_date && !/^\d{4}-\d{2}-\d{2}$/.test(b.due_date)) throw bad('Ungültiges Datum');
  return [str(b.number, 50), str(b.part_number, 100), str(b.part_name, 200), str(b.material, 100), qty, str(b.due_date, 10),
    ORDER_STATUS.includes(b.status) ? b.status : 'open', str(b.notes, 5000)];
}
route('POST', '/api/orders', async (req, res, { user }) => {
  if (!canEdit(user)) throw new HttpError(403, 'Keine Berechtigung');
  const b = await readJson(req);
  if (!one('SELECT id FROM projects WHERE id = ?', toInt(b.project_id))) throw bad('Projekt fehlt');
  const r = run('INSERT INTO orders(project_id, number, part_number, part_name, material, quantity, due_date, status, notes) VALUES (?,?,?,?,?,?,?,?,?)',
    toInt(b.project_id), ...orderFields(b));
  audit(user, 'order.create', 'order', Number(r.lastInsertRowid), null, b.number);
  send(res, 201, { id: Number(r.lastInsertRowid) });
});
route('PUT', '/api/orders/:id', async (req, res, { user, params }) => {
  const b = await readJson(req);
  // Bediener dürfen nur den Status setzen
  if (!canEdit(user)) {
    if (!ORDER_STATUS.includes(b.status) || Object.keys(b).some((k) => k !== 'status')) throw new HttpError(403, 'Keine Berechtigung');
    run('UPDATE orders SET status = ? WHERE id = ?', b.status, toInt(params.id));
  } else if (Object.keys(b).length === 1 && b.status) {
    if (!ORDER_STATUS.includes(b.status)) throw bad('Ungültiger Status');
    run('UPDATE orders SET status = ? WHERE id = ?', b.status, toInt(params.id));
  } else {
    run('UPDATE orders SET number = ?, part_number = ?, part_name = ?, material = ?, quantity = ?, due_date = ?, status = ?, notes = ? WHERE id = ?',
      ...orderFields(b), toInt(params.id));
  }
  audit(user, 'order.update', 'order', toInt(params.id), null, b.number || b.status);
  send(res, 200, { ok: true });
});
route('DELETE', '/api/orders/:id', async (req, res, { user, params }) => {
  requireRole(user, 'admin');
  const id = toInt(params.id);
  if (one('SELECT id FROM documents WHERE order_id = ? LIMIT 1', id)) throw bad('Auftrag hat noch Dokumente');
  run('DELETE FROM orders WHERE id = ?', id);
  audit(user, 'order.delete', 'order', id);
  send(res, 200, { ok: true });
});

// --- Maschinen ---
route('GET', '/api/machines', async (req, res) => {
  send(res, 200, all(`SELECT m.*, (SELECT COUNT(*) FROM documents WHERE machine_id = m.id AND archived = 0) AS doc_count
                      FROM machines m ORDER BY active DESC, name`));
});
route('POST', '/api/machines', async (req, res, { user }) => {
  if (!canEdit(user)) throw new HttpError(403, 'Keine Berechtigung');
  const b = await readJson(req);
  if (!str(b.name)) throw bad('Name ist Pflicht');
  const r = run('INSERT INTO machines(name, controller, kind, notes) VALUES (?,?,?,?)', str(b.name, 200), str(b.controller, 100), str(b.kind, 100), str(b.notes, 5000));
  audit(user, 'machine.create', 'machine', Number(r.lastInsertRowid), null, b.name);
  send(res, 201, { id: Number(r.lastInsertRowid) });
});
route('PUT', '/api/machines/:id', async (req, res, { user, params }) => {
  if (!canEdit(user)) throw new HttpError(403, 'Keine Berechtigung');
  const b = await readJson(req);
  if (!str(b.name)) throw bad('Name ist Pflicht');
  run('UPDATE machines SET name = ?, controller = ?, kind = ?, notes = ?, active = ? WHERE id = ?',
    str(b.name, 200), str(b.controller, 100), str(b.kind, 100), str(b.notes, 5000), b.active === false || b.active === 0 ? 0 : 1, toInt(params.id));
  audit(user, 'machine.update', 'machine', toInt(params.id), null, b.name);
  send(res, 200, { ok: true });
});

// --- Dokumente ---
route('GET', '/api/documents', async (req, res, { query, user }) => {
  const where = ['d.archived = ?']; const p = [query.get('archived') === '1' ? 1 : 0];
  const deep = query.get('deep') !== '0';
  for (const k of ['customer_id', 'project_id', 'order_id']) {
    if (query.has(k)) { where.push(`d.${k} = ?`); p.push(toInt(query.get(k))); }
  }
  if (!deep) { // nur direkt auf dieser Ebene
    if (query.has('customer_id') && !query.has('project_id')) where.push('d.project_id IS NULL');
    if (query.has('project_id') && !query.has('order_id')) where.push('d.order_id IS NULL');
  }
  if (query.get('unassigned') === '1') where.push('d.customer_id IS NULL');
  if (query.has('machine_id')) { where.push('d.machine_id = ?'); p.push(toInt(query.get('machine_id'))); }
  if (query.has('type')) { where.push('d.type = ?'); p.push(query.get('type')); }
  if (query.get('released') === '1' || user.role === 'operator') where.push('rr.id IS NOT NULL');
  send(res, 200, all(DOC_SELECT + ' WHERE ' + where.join(' AND ') + ' ORDER BY d.updated_at DESC LIMIT 1000', ...p));
});

route('POST', '/api/documents', async (req, res, { user, query }) => {
  if (!canEdit(user)) throw new HttpError(403, 'Keine Berechtigung');
  const type = query.get('type');
  if (!TYPES.includes(type)) throw bad('Ungültiger Dokumenttyp');
  const filename = str(query.get('filename'), 255);
  if (!filename) throw bad('Dateiname fehlt');
  const name = str(query.get('name'), 255) || filename;
  const buf = await readBody(req, MAX_UPLOAD);
  if (!buf.length) throw bad('Leere Datei');
  const loc = resolveLocation({ customer_id: query.get('customer_id'), project_id: query.get('project_id'), order_id: query.get('order_id') });
  const machine_id = toInt(query.get('machine_id'));
  const id = tx(() => {
    const r = run(`INSERT INTO documents(type, name, description, tags, customer_id, project_id, order_id, machine_id, created_by)
                   VALUES (?,?,?,?,?,?,?,?,?)`, type, name, str(query.get('description')), str(query.get('tags'), 500),
    loc.customer_id, loc.project_id, loc.order_id, machine_id, user.id);
    const docId = Number(r.lastInsertRowid);
    audit(user, 'document.create', 'document', docId, docId, name);
    addRevision(user, { id: docId }, buf, filename, str(query.get('comment')) || 'Ersterstellung');
    return docId;
  });
  send(res, 201, { id });
});

route('GET', '/api/documents/:id', async (req, res, { params, user }) => {
  const d = getDoc(params.id);
  d.revisions = all(`SELECT r.id, r.version, r.index_label, r.status, r.filename, r.mime, r.size, r.sha256, r.comment, r.created_at,
                     r.submitted_at, r.reviewed_at, r.review_comment, (r.text_content IS NOT NULL) AS is_text,
                     u.display_name AS created_by_name, r.created_by, rv.display_name AS reviewed_by_name
                     FROM revisions r LEFT JOIN users u ON u.id = r.created_by LEFT JOIN users rv ON rv.id = r.reviewed_by
                     WHERE r.document_id = ? ORDER BY r.version DESC`, d.id);
  if (user.role === 'operator') d.revisions = d.revisions.filter((r) => r.status === 'released');
  d.comments = all(`SELECT cm.*, u.display_name AS user_name, r.version FROM comments cm LEFT JOIN users u ON u.id = cm.user_id
                    LEFT JOIN revisions r ON r.id = cm.revision_id WHERE cm.document_id = ? ORDER BY cm.created_at DESC`, d.id);
  send(res, 200, d);
});

route('PUT', '/api/documents/:id', async (req, res, { params, user }) => {
  if (!canEdit(user)) throw new HttpError(403, 'Keine Berechtigung');
  const d = getDoc(params.id);
  const b = await readJson(req);
  if (b.type && !TYPES.includes(b.type)) throw bad('Ungültiger Typ');
  const loc = ('customer_id' in b || 'project_id' in b || 'order_id' in b) ? resolveLocation(b) : d;
  run(`UPDATE documents SET name = ?, type = ?, description = ?, tags = ?, machine_id = ?, customer_id = ?, project_id = ?, order_id = ?,
       archived = ?, updated_at = datetime('now') WHERE id = ?`,
  str(b.name, 255) || d.name, b.type || d.type, 'description' in b ? str(b.description) : d.description,
  'tags' in b ? str(b.tags, 500) : d.tags, 'machine_id' in b ? toInt(b.machine_id) : d.machine_id,
  loc.customer_id, loc.project_id, loc.order_id, 'archived' in b ? (b.archived ? 1 : 0) : d.archived, d.id);
  const what = 'archived' in b ? (b.archived ? 'archiviert' : 'wiederhergestellt') : 'Stammdaten geändert';
  audit(user, 'document.update', 'document', d.id, d.id, what);
  send(res, 200, { ok: true });
});

route('POST', '/api/documents/:id/revisions', async (req, res, { params, user, query }) => {
  if (!canEdit(user)) throw new HttpError(403, 'Keine Berechtigung');
  const d = getDoc(params.id);
  if (d.locked_by && d.locked_by !== user.id) throw new HttpError(409, `Dokument ist ausgecheckt von ${d.locked_by_name}`);
  const buf = await readBody(req, MAX_UPLOAD);
  if (!buf.length) throw bad('Leere Datei');
  const filename = str(query.get('filename'), 255) || d.latest_filename;
  const id = tx(() => {
    const rid = addRevision(user, d, buf, filename, str(query.get('comment')));
    if (d.locked_by === user.id && query.get('keep_lock') !== '1') {
      run('UPDATE documents SET locked_by = NULL, locked_at = NULL WHERE id = ?', d.id);
      audit(user, 'document.checkin', 'document', d.id, d.id, 'Eingecheckt mit neuer Revision');
    }
    return rid;
  });
  send(res, 201, { id });
});

route('POST', '/api/documents/:id/lock', async (req, res, { params, user }) => {
  if (!canEdit(user)) throw new HttpError(403, 'Keine Berechtigung');
  const d = getDoc(params.id);
  if (d.locked_by && d.locked_by !== user.id) throw new HttpError(409, `Bereits ausgecheckt von ${d.locked_by_name}`);
  run("UPDATE documents SET locked_by = ?, locked_at = datetime('now') WHERE id = ?", user.id, d.id);
  audit(user, 'document.checkout', 'document', d.id, d.id, 'Ausgecheckt zur Bearbeitung');
  send(res, 200, { ok: true });
});
route('POST', '/api/documents/:id/unlock', async (req, res, { params, user }) => {
  const d = getDoc(params.id);
  if (!d.locked_by) return send(res, 200, { ok: true });
  if (d.locked_by !== user.id && user.role !== 'admin') throw new HttpError(403, 'Nur der Bearbeiter oder ein Admin kann die Sperre aufheben');
  run('UPDATE documents SET locked_by = NULL, locked_at = NULL WHERE id = ?', d.id);
  audit(user, 'document.unlock', 'document', d.id, d.id, d.locked_by !== user.id ? `Sperre von ${d.locked_by_name} aufgehoben` : 'Auschecken abgebrochen');
  send(res, 200, { ok: true });
});
route('POST', '/api/documents/:id/comments', async (req, res, { params, user }) => {
  const d = getDoc(params.id);
  const b = await readJson(req);
  const body = str(b.body, 5000);
  if (!body) throw bad('Kommentar ist leer');
  const revId = toInt(b.revision_id);
  if (revId && !one('SELECT id FROM revisions WHERE id = ? AND document_id = ?', revId, d.id)) throw bad('Revision gehört nicht zum Dokument');
  const r = run('INSERT INTO comments(document_id, revision_id, user_id, body) VALUES (?,?,?,?)', d.id, revId, user.id, body);
  audit(user, 'comment.create', 'comment', Number(r.lastInsertRowid), d.id, body.slice(0, 120));
  send(res, 201, { id: Number(r.lastInsertRowid) });
});

// --- Revisionen & Freigabe-Workflow ---
route('GET', '/api/revisions/:id', async (req, res, { params, user }) => {
  const r = getRev(params.id);
  assertRevVisible(user, r);
  send(res, 200, r);
});
route('GET', '/api/revisions/:id/file', async (req, res, { params, user, query }) => {
  const r = getRev(params.id);
  assertRevVisible(user, r);
  const p = D.blobPath(r.sha256);
  if (!fs.existsSync(p)) throw new HttpError(500, 'Datei fehlt im Speicher');
  const inlineOk = query.get('inline') === '1' && /^(application\/pdf|image\/(png|jpeg|gif|webp))$/.test(r.mime);
  const fname = r.filename.replace(/["\\\r\n]/g, '_');
  res.writeHead(200, {
    'Content-Type': inlineOk ? r.mime : 'application/octet-stream',
    'Content-Length': r.size,
    'Content-Disposition': `${inlineOk ? 'inline' : 'attachment'}; filename="${fname.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(r.filename)}`,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
  });
  if (query.get('download') === '1') audit(user, 'revision.download', 'revision', r.id, r.document_id, `Version ${r.version}`);
  fs.createReadStream(p).pipe(res);
});

function reviewerCheck(user, rev) {
  if (!canEdit(user)) throw new HttpError(403, 'Keine Berechtigung');
  if (D.getSettings().four_eyes === '1' && rev.created_by === user.id)
    throw new HttpError(403, 'Vier-Augen-Prinzip: Eigene Revisionen kann nur ein anderer Benutzer freigeben');
}
route('POST', '/api/revisions/:id/submit', async (req, res, { params, user }) => {
  if (!canEdit(user)) throw new HttpError(403, 'Keine Berechtigung');
  const r = getRev(params.id);
  if (!['draft', 'rejected'].includes(r.status)) throw bad('Nur Entwürfe können zur Prüfung gegeben werden');
  run("UPDATE revisions SET status = 'review', submitted_at = datetime('now') WHERE id = ?", r.id);
  audit(user, 'revision.submit', 'revision', r.id, r.document_id, `Version ${r.version} zur Prüfung`);
  send(res, 200, { ok: true });
});
route('POST', '/api/revisions/:id/approve', async (req, res, { params, user }) => {
  const r = getRev(params.id);
  reviewerCheck(user, r);
  if (r.status !== 'review') throw bad('Nur Revisionen in Prüfung können freigegeben werden');
  const b = await readJson(req);
  const label = tx(() => {
    const cnt = one("SELECT COUNT(*) AS n FROM revisions WHERE document_id = ? AND index_label IS NOT NULL", r.document_id).n;
    const lbl = indexLabel(cnt);
    run("UPDATE revisions SET status = 'obsolete' WHERE document_id = ? AND status = 'released'", r.document_id);
    // ältere offene Stände werden durch die Freigabe hinfällig
    run("UPDATE revisions SET status = 'obsolete' WHERE document_id = ? AND version < ? AND status IN ('draft','review','rejected')", r.document_id, r.version);
    run("UPDATE revisions SET status = 'released', index_label = ?, reviewed_by = ?, reviewed_at = datetime('now'), review_comment = ? WHERE id = ?",
      lbl, user.id, str(b.comment), r.id);
    run("UPDATE documents SET updated_at = datetime('now') WHERE id = ?", r.document_id);
    audit(user, 'revision.approve', 'revision', r.id, r.document_id, `Version ${r.version} freigegeben als Index ${lbl}${b.comment ? ': ' + b.comment : ''}`);
    return lbl;
  });
  send(res, 200, { ok: true, index_label: label });
});
route('POST', '/api/revisions/:id/reject', async (req, res, { params, user }) => {
  const r = getRev(params.id);
  if (!canEdit(user)) throw new HttpError(403, 'Keine Berechtigung');
  if (r.status !== 'review') throw bad('Nur Revisionen in Prüfung können abgelehnt werden');
  const b = await readJson(req);
  if (!str(b.comment)) throw bad('Bitte Begründung angeben');
  run("UPDATE revisions SET status = 'rejected', reviewed_by = ?, reviewed_at = datetime('now'), review_comment = ? WHERE id = ?", user.id, str(b.comment), r.id);
  audit(user, 'revision.reject', 'revision', r.id, r.document_id, `Version ${r.version} abgelehnt: ${b.comment}`);
  send(res, 200, { ok: true });
});
route('POST', '/api/revisions/:id/withdraw', async (req, res, { params, user }) => {
  requireRole(user, 'admin');
  const r = getRev(params.id);
  if (r.status !== 'released') throw bad('Nur freigegebene Revisionen können gesperrt werden');
  const b = await readJson(req);
  if (!str(b.comment)) throw bad('Bitte Begründung angeben');
  run("UPDATE revisions SET status = 'obsolete', review_comment = ? WHERE id = ?", `Freigabe zurückgezogen: ${str(b.comment)}`, r.id);
  audit(user, 'revision.withdraw', 'revision', r.id, r.document_id, `Freigabe Index ${r.index_label} zurückgezogen: ${b.comment}`);
  send(res, 200, { ok: true });
});

// --- Suche ---
route('GET', '/api/search', async (req, res, { query, user }) => {
  const q = str(query.get('q'), 200);
  if (!q || q.length < 2) return send(res, 200, { customers: [], projects: [], orders: [], documents: [], content: [] });
  const like = '%' + q.replace(/[\\%_]/g, (m) => '\\' + m) + '%';
  const L = "LIKE ? ESCAPE '\\'";
  const customers = all(`SELECT id, number, name FROM customers WHERE name ${L} OR number ${L} OR contact ${L} LIMIT 20`, like, like, like);
  const projects = all(`SELECT p.id, p.number, p.name, c.name AS customer_name FROM projects p JOIN customers c ON c.id = p.customer_id
                        WHERE p.name ${L} OR p.number ${L} LIMIT 20`, like, like);
  const orders = all(`SELECT o.id, o.number, o.part_number, o.part_name, o.status, p.name AS project_name, c.name AS customer_name
                      FROM orders o JOIN projects p ON p.id = o.project_id JOIN customers c ON c.id = p.customer_id
                      WHERE o.number ${L} OR o.part_number ${L} OR o.part_name ${L} OR o.material ${L} LIMIT 30`, like, like, like, like);
  const op = user.role === 'operator' ? ' AND rr.id IS NOT NULL' : '';
  const documents = all(DOC_SELECT + ` WHERE d.archived = 0${op} AND (d.name ${L} OR d.description ${L} OR d.tags ${L} OR lr.filename ${L}) LIMIT 50`, like, like, like, like);
  // Volltext in NC-Programmen (jeweils maßgebliche Revision: freigegeben bzw. neueste)
  const revCol = user.role === 'operator' ? 'rr' : 'lr';
  // Werkzeugsuche: „T12“ findet auch Heidenhain „TOOL CALL 12“ und Siemens „T=12“
  const tm = q.match(/^T\s*0*(\d{1,4})$/i);
  const lineMatch = tm ? ((l) => new RegExp(`(\\bT\\s*=?\\s*0*${tm[1]}(?!\\d)|TOOL CALL\\s+${tm[1]}(?!\\d))`, 'i').test(l)) : ((l) => l.toLowerCase().includes(q.toLowerCase()));
  const contentCond = tm ? `(${revCol}.text_content ${L} OR ${revCol}.text_content LIKE ?)` : `${revCol}.text_content ${L}`;
  const contentParams = tm ? [like, `%TOOL CALL ${tm[1]}%`] : [like];
  const hits = all(`SELECT d.id AS document_id, d.name, d.type, ${revCol}.id AS revision_id, ${revCol}.version, ${revCol}.text_content AS text
                    FROM documents d
                    LEFT JOIN revisions lr ON lr.id = (SELECT id FROM revisions WHERE document_id = d.id ORDER BY version DESC LIMIT 1)
                    LEFT JOIN revisions rr ON rr.id = (SELECT id FROM revisions WHERE document_id = d.id AND status = 'released' ORDER BY version DESC LIMIT 1)
                    WHERE d.archived = 0 AND ${contentCond} AND d.type <> 'setup' LIMIT 50`, ...contentParams);
  const content = hits.map((h) => {
    const lines = h.text.split(/\r?\n/); const matches = []; let count = 0;
    lines.forEach((l, i) => { if (lineMatch(l)) { count++; if (matches.length < 5) matches.push({ line: i + 1, text: l.slice(0, 200) }); } });
    return { document_id: h.document_id, name: h.name, type: h.type, revision_id: h.revision_id, version: h.version, matches, count };
  }).filter((c) => c.count > 0);
  send(res, 200, { customers, projects, orders, documents, content });
});

// --- Übersicht & Verlauf ---
route('GET', '/api/dashboard', async (req, res, { user }) => {
  const stats = {
    customers: one('SELECT COUNT(*) AS n FROM customers').n,
    open_orders: one("SELECT COUNT(*) AS n FROM orders WHERE status <> 'done'").n,
    documents: one('SELECT COUNT(*) AS n FROM documents WHERE archived = 0').n,
    nc: one("SELECT COUNT(*) AS n FROM documents WHERE archived = 0 AND type = 'nc'").n,
    review: one("SELECT COUNT(*) AS n FROM revisions WHERE status = 'review'").n,
  };
  const revList = (cond, ...p) => all(`SELECT r.id, r.version, r.status, r.comment, r.created_at, r.submitted_at, r.review_comment, r.document_id,
                     d.name, d.type, u.display_name AS created_by_name, r.created_by
                     FROM revisions r JOIN documents d ON d.id = r.document_id LEFT JOIN users u ON u.id = r.created_by
                     WHERE d.archived = 0 AND ${cond} ORDER BY r.created_at DESC LIMIT 20`, ...p);
  const review = revList("r.status = 'review'");
  const mine = revList("r.status IN ('draft','rejected') AND r.created_by = ?", user.id);
  const locked = all(DOC_SELECT + ' WHERE d.locked_by IS NOT NULL AND d.archived = 0 ORDER BY d.locked_at');
  const orders = all(`SELECT o.*, p.name AS project_name, c.name AS customer_name FROM orders o JOIN projects p ON p.id = o.project_id
                      JOIN customers c ON c.id = p.customer_id WHERE o.status <> 'done' ORDER BY o.due_date IS NULL, o.due_date LIMIT 10`);
  const activity = all(`SELECT a.*, u.display_name AS user_name, d.name AS document_name FROM audit a LEFT JOIN users u ON u.id = a.user_id
                        LEFT JOIN documents d ON d.id = a.document_id WHERE a.action NOT IN ('login','revision.download') ORDER BY a.id DESC LIMIT 15`);
  send(res, 200, { stats, review, mine, locked, orders, activity });
});
route('GET', '/api/audit', async (req, res, { query, user }) => {
  const where = []; const p = [];
  if (query.has('document_id')) { where.push('a.document_id = ?'); p.push(toInt(query.get('document_id'))); }
  else if (user.role !== 'admin') where.push("a.action NOT IN ('login','user.create','user.update','user.password')");
  const limit = Math.min(Number(query.get('limit')) || 200, 1000);
  send(res, 200, all(`SELECT a.*, u.display_name AS user_name, d.name AS document_name FROM audit a LEFT JOIN users u ON u.id = a.user_id
                      LEFT JOIN documents d ON d.id = a.document_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
                      ORDER BY a.id DESC LIMIT ${limit}`, ...p));
});

// ---------- Statische Dateien ----------
const STATIC_MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png' };
function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || !path.extname(rel)) rel = '/index.html';
  const file = path.join(PUBLIC_DIR, path.normalize(rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Nicht gefunden');
  }
  res.writeHead(200, {
    'Content-Type': STATIC_MIME[path.extname(file)] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; frame-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'",
  });
  fs.createReadStream(file).pipe(res);
}

// ---------- Server ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (!url.pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Methode nicht erlaubt');
      return serveStatic(req, res, url.pathname);
    }
    // CSRF-Schutz: schreibende Anfragen nur vom eigenen Ursprung
    if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'spanwerk') throw new HttpError(403, 'Ungültige Anfrage');
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = url.pathname.match(r.re);
      if (!m) continue;
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      const sid = cookies(req).sid;
      let user = null;
      if (sid) user = one("SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.expires_at > datetime('now') AND u.active = 1", sid);
      if (!user && !r.opts.public) throw new HttpError(401, 'Bitte anmelden');
      return await r.handler(req, res, { params, query: url.searchParams, user, sid });
    }
    throw new HttpError(404, 'Unbekannter Endpunkt');
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    if (!res.headersSent) send(res, status, { error: status === 500 ? 'Interner Fehler' : e.message });
    else res.end();
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => console.log(`[spanwerk] läuft auf http://localhost:${PORT}  (Daten: ${D.DATA_DIR})`));
}
module.exports = { server };
