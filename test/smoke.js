'use strict';
// End-to-End-Test der API gegen eine frische Datenbank in einem Temp-Verzeichnis.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'spanwerk-test-'));
const { server } = require('../server');
const NC = require('../public/nc.js');

let base;
function client() {
  let cookie = '';
  return async (method, url, body, rawBody) => {
    const headers = { 'X-Requested-With': 'spanwerk' };
    if (cookie) headers.Cookie = cookie;
    let payload;
    if (rawBody !== undefined) { payload = rawBody; headers['Content-Type'] = 'application/octet-stream'; }
    else if (body !== undefined) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
    const res = await fetch(base + url, { method, headers, body: payload });
    const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, data };
  };
}
const ok = (r, s = 200) => { assert.equal(r.status, s, JSON.stringify(r.data)); return r.data; };

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const admin = client(); const prog = client(); const op = client();

  assert.equal((await admin('GET', '/api/me')).status, 401);
  assert.equal((await admin('POST', '/api/login', { username: 'admin', password: 'falsch' })).status, 401);
  ok(await admin('POST', '/api/login', { username: 'admin', password: 'admin' }));
  ok(await admin('POST', '/api/users', { username: 'p1', display_name: 'Programmierer 1', role: 'programmer', password: 'geheim1' }), 201);
  ok(await admin('POST', '/api/users', { username: 'op', display_name: 'Bediener', role: 'operator', password: 'geheim2' }), 201);
  ok(await prog('POST', '/api/login', { username: 'p1', password: 'geheim1' }));
  ok(await op('POST', '/api/login', { username: 'op', password: 'geheim2' }));

  // CSRF-Header Pflicht
  const noHdr = await fetch(base + '/api/customers', { method: 'POST', body: '{}' });
  assert.equal(noHdr.status, 403);

  const c = ok(await prog('POST', '/api/customers', { name: 'Testkunde', number: 'K1' }), 201).id;
  const p = ok(await prog('POST', '/api/projects', { customer_id: c, name: 'Projekt' }), 201).id;
  const o = ok(await prog('POST', '/api/orders', { project_id: p, number: 'A-1', part_number: 'T-100' }), 201).id;
  const m = ok(await prog('POST', '/api/machines', { name: 'DMU', controller: 'TNC 640' }), 201).id;
  assert.equal((await op('POST', '/api/customers', { name: 'x' })).status, 403);

  // Upload NC-Programm (Latin-1 mit Umlaut)
  const v1 = Buffer.from('%\nO1000 (FRÄSEN)\nT1 M6 (SCHAFTFRAESER D10)\nG0 X0 Y0 S3000 M3\nG1 Z-5 F200\nM30\n', 'latin1');
  const doc = ok(await prog('POST', `/api/documents?type=nc&filename=O1000&order_id=${o}&machine_id=${m}`, undefined, v1), 201).id;
  let d = ok(await prog('GET', '/api/documents/' + doc));
  assert.equal(d.customer_id, c); assert.equal(d.project_id, p); assert.equal(d.revisions.length, 1);
  const r1 = d.revisions[0].id;
  const t1 = ok(await prog('GET', '/api/revisions/' + r1));
  assert.ok(t1.text_content.includes('FRÄSEN'), 'Latin-1 korrekt dekodiert');

  // Bediener sieht nichts Unfreigegebenes
  assert.equal(ok(await op('GET', '/api/documents?order_id=' + o)).length, 0);
  assert.equal((await op('GET', `/api/revisions/${r1}/file`)).status, 403);

  // Workflow: Prüfung -> Vier-Augen -> Freigabe
  ok(await prog('POST', `/api/revisions/${r1}/submit`));
  assert.equal((await prog('POST', `/api/revisions/${r1}/approve`, {})).status, 403, 'Vier-Augen-Prinzip');
  assert.equal(ok(await admin('POST', `/api/revisions/${r1}/approve`, { comment: 'ok' })).index_label, 'A');
  assert.equal(ok(await op('GET', '/api/documents?order_id=' + o)).length, 1);
  const file = await op('GET', `/api/revisions/${r1}/file?download=1`);
  assert.equal(file.status, 200); assert.deepEqual(file.data, v1, 'Datei bitgenau');

  // Identischer Inhalt -> abgelehnt
  assert.equal((await prog('POST', `/api/documents/${doc}/revisions?comment=x`, undefined, v1)).status, 400);

  // Sperre
  ok(await admin('POST', `/api/documents/${doc}/lock`));
  const v2 = Buffer.from(v1.toString('latin1').replace('F200', 'F150'), 'latin1');
  assert.equal((await prog('POST', `/api/documents/${doc}/revisions?comment=F`, undefined, v2)).status, 409);
  ok(await admin('POST', `/api/documents/${doc}/unlock`));
  const r2 = ok(await prog('POST', `/api/documents/${doc}/revisions?comment=Vorschub`, undefined, v2), 201).id;
  ok(await prog('POST', `/api/revisions/${r2}/submit`));
  ok(await admin('POST', `/api/revisions/${r2}/reject`, { comment: 'Bitte prüfen' }));
  ok(await prog('POST', `/api/revisions/${r2}/submit`));
  assert.equal(ok(await admin('POST', `/api/revisions/${r2}/approve`, {})).index_label, 'B');
  d = ok(await prog('GET', '/api/documents/' + doc));
  assert.deepEqual(d.revisions.map((r) => r.status), ['released', 'obsolete']);
  assert.equal(d.released_index, 'B');

  // Suche im Inhalt
  const s = ok(await prog('GET', '/api/search?q=F150'));
  assert.equal(s.content.length, 1); assert.equal(s.content[0].matches[0].line, 5);
  assert.equal(ok(await prog('GET', '/api/search?q=T-100')).orders.length, 1);
  const ts = ok(await prog('GET', '/api/search?q=T1'));
  assert.equal(ts.content.length, 1); assert.equal(ts.content[0].matches[0].line, 3, 'Werkzeugsuche T1 (nicht T10)');

  // Kommentar vom Bediener, Verlauf
  ok(await op('POST', `/api/documents/${doc}/comments`, { body: 'läuft gut', revision_id: r2 }), 201);
  const audit = ok(await prog('GET', '/api/audit?document_id=' + doc));
  assert.ok(audit.some((a) => a.action === 'revision.approve'));

  // Löschen geschützt
  assert.equal((await admin('DELETE', '/api/orders/' + o)).status, 400);
  // Pfad-Traversal
  const trav = await fetch(base + '/..%2f..%2fdb.js');
  assert.equal(trav.status, 404);

  // NC-Hilfsfunktionen
  const tools = NC.extractTools('TOOL CALL 5 Z S8000 ; FRAESER D16\nL X+0\nTOOL CALL "BOHRER_6.8" Z S3000\nT12 M6 (ANBOHRER)\n');
  assert.deepEqual(tools.map((t) => t.tool), ['5', 'BOHRER_6.8', '12']);
  assert.equal(tools[0].description, 'FRAESER D16'); assert.equal(tools[0].speed, '8000');
  const df = NC.diffLines(['a', 'b', 'c', 'd'], ['a', 'x', 'c', 'd', 'e']);
  assert.deepEqual(df.stats, { added: 1, removed: 0, changed: 1 });
  assert.equal(NC.detectController('0 BEGIN PGM X MM'), 'Heidenhain Klartext');
  const big = Array.from({ length: 5000 }, (_, i) => 'N' + i + ' G1 X' + i);
  const big2 = big.slice(); big2[2500] = 'N2500 G1 X9999'; big2.splice(100, 1);
  const bd = NC.diffLines(big, big2);
  assert.deepEqual(bd.stats, { added: 0, removed: 1, changed: 1 });

  console.log('✓ Alle Tests bestanden');
  server.close(); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
})().catch((e) => { console.error(e); process.exit(1); });
