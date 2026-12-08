'use strict';
// Bestehende Ordnerstruktur importieren:
//   node import.js <Ordner> [--released] [--user=admin] [--dry-run]
// Erwartete Struktur:  <Ordner>/<Kunde>/<Projekt>/<Auftrag>/... Dateien
// Dateien direkt in Kunden- oder Projektordnern werden dort zugeordnet, Dateien in tieferen
// Unterordnern dem Auftrag (der Unterordnerpfad wird als Schlagwort übernommen).
// Ordnernamen wie "K-1001 Hydrotec" oder "P-26-014_Hydraulikblock" werden in Nummer + Name zerlegt.
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const root = args.find((a) => !a.startsWith('--'));
const released = args.includes('--released');
const dry = args.includes('--dry-run');
const username = (args.find((a) => a.startsWith('--user=')) || '--user=admin').slice(7);
if (!root || !fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
  console.log('Aufruf: node import.js <Ordner> [--released] [--user=admin] [--dry-run]');
  process.exit(1);
}
const D = require('./db');
const { one, run, tx } = D;
const user = one('SELECT id FROM users WHERE username = ?', username);
if (!user) { console.error(`Benutzer "${username}" nicht gefunden`); process.exit(1); }

const EXT = {
  nc: /\.(nc|h|i|mpf|spf|tap|iso|cnc|ngc|ptp|min|eia|gcode|arc|pgm|prg|anc)$|^[^.]+$/i,
  drawing: /\.(pdf|dxf|dwg|tif|tiff)$/i,
  cad: /\.(step|stp|igs|iges|stl|x_t|x_b|sat|sldprt|sldasm|prt|catpart|ipt|iam|f3d|mcam|esp|vc|par|jt)$/i,
  doc: /\.(doc|docx|xls|xlsx|odt|ods|csv|txt)$/i,
};
const MIME = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const typeOf = (f) => Object.keys(EXT).find((t) => EXT[t].test(f)) || 'other';
const IGNORE = /^(\.|~\$|thumbs\.db$|desktop\.ini$)/i;
function split(name) {
  const m = name.match(/^([A-Z]{0,3}[-_]?\d[\w.-]*?)[\s_-]+(.+)$/i);
  return m ? { number: m[1], name: m[2].replace(/_/g, ' ').trim() } : { number: null, name };
}
const ins = (sql, ...p) => Number(run(sql, ...p).lastInsertRowid);
function findOrCreate(table, parentCol, parentId, folder, extraCols = '') {
  const { number, name } = split(folder);
  const where = parentCol ? `${parentCol} = ? AND ` : '';
  const pp = parentCol ? [parentId] : [];
  const hit = table === 'orders'
    ? one('SELECT id FROM orders WHERE project_id = ? AND number = ?', parentId, number || folder)
    : one(`SELECT id FROM ${table} WHERE ${where}(name = ? OR number = ?)`, ...pp, name, number || folder);
  if (hit) return hit.id;
  if (table === 'orders') return ins('INSERT INTO orders(project_id, number, part_name) VALUES (?, ?, ?)', parentId, number || folder, number ? name : null);
  if (table === 'projects') return ins('INSERT INTO projects(customer_id, number, name) VALUES (?, ?, ?)', parentId, number, name);
  return ins('INSERT INTO customers(number, name) VALUES (?, ?)', number, name);
}

const stats = { customers: new Set(), files: 0, skipped: 0 };
function walk(dir, depth, loc, sub) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (IGNORE.test(ent.name)) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (depth === 0) { stats.customers.add(ent.name); walk(full, 1, { customer_id: dry ? 0 : findOrCreate('customers', null, null, ent.name) }, []); }
      else if (depth === 1) walk(full, 2, { ...loc, project_id: dry ? 0 : findOrCreate('projects', 'customer_id', loc.customer_id, ent.name) }, []);
      else if (depth === 2) walk(full, 3, { ...loc, order_id: dry ? 0 : findOrCreate('orders', 'project_id', loc.project_id, ent.name) }, []);
      else walk(full, depth + 1, loc, [...sub, ent.name]);
    } else if (ent.isFile()) {
      if (depth === 0) { stats.skipped++; continue; }
      const type = typeOf(ent.name);
      const rel = path.relative(root, full);
      console.log(`${dry ? '[Test] ' : ''}${type.padEnd(7)} ${rel}`);
      stats.files++;
      if (dry) continue;
      const buf = fs.readFileSync(full);
      const text = buf.length < 10 * 1024 * 1024 && !buf.subarray(0, 8192).includes(0)
        ? (buf.toString('utf8').includes('�') ? buf.toString('latin1') : buf.toString('utf8')) : null;
      const sha = D.storeBlob(buf);
      const docId = ins('INSERT INTO documents(type, name, customer_id, project_id, order_id, created_by, tags) VALUES (?,?,?,?,?,?,?)',
        type, ent.name, loc.customer_id, loc.project_id || null, loc.order_id || null, user.id, sub.length ? sub.join(' / ') : null);
      ins(`INSERT INTO revisions(document_id, version, index_label, status, filename, mime, size, sha256, text_content, comment, created_by, reviewed_by, reviewed_at)
           VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${released ? "datetime('now')" : 'NULL'})`,
      docId, released ? 'A' : null, released ? 'released' : 'draft', ent.name, MIME[path.extname(ent.name).toLowerCase()] || 'application/octet-stream', buf.length, sha, text,
      `Import aus Dateiablage (${rel}, Stand ${fs.statSync(full).mtime.toISOString().slice(0, 10)})`, user.id, released ? user.id : null);
      run("INSERT INTO audit(user_id, action, entity, entity_id, document_id, details) VALUES (?, 'document.create', 'document', ?, ?, ?)", user.id, docId, docId, 'Import: ' + rel);
    }
  }
}
tx(() => walk(path.resolve(root), 0, {}, []));
console.log(`\n${dry ? 'Testlauf: ' : ''}${stats.files} Dateien aus ${stats.customers.size} Kundenordnern ${dry ? 'würden importiert' : 'importiert'}${stats.skipped ? `, ${stats.skipped} Dateien im Wurzelordner übersprungen` : ''}.`);
if (!released && !dry) console.log('Hinweis: Importierte Stände sind Entwürfe. Mit --released werden sie direkt als Index A freigegeben.');
