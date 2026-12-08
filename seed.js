'use strict';
// Demo-Daten laden: node seed.js   (nur in eine leere Datenbank)
const D = require('./db');
const { one, run, tx } = D;

if (one('SELECT id FROM customers LIMIT 1')) {
  console.log('Datenbank enthält bereits Kunden – Demo-Daten werden nicht geladen.');
  process.exit(0);
}

const uid = (u) => one('SELECT id FROM users WHERE username = ?', u).id;
const ins = (sql, ...p) => Number(run(sql, ...p).lastInsertRowid);

// ---------- NC-Programme (fiktiv) ----------
const heidenhainV1 = `0  BEGIN PGM GEH4711_OP10 MM
1  BLK FORM 0.1 Z  X-52.5  Y-42.5  Z-42
2  BLK FORM 0.2  X+52.5  Y+42.5  Z+0
3  ; Rohteil 105x85x42 AlMg4,5Mn - Nullpunkt Mitte/Oberkante
4  ;
5  ; PLANFRAESEN
6  TOOL CALL 1 Z S6000 F2400 ; PLANFRAESER D63
7  L  Z+100 R0 FMAX M3
8  L  X-90  Y-30 R0 FMAX
9  L  Z+0.5 FMAX
10 L  X+90 F2400
11 L  Y+10
12 L  X-90
13 L  Y+45
14 L  X+90
15 L  Z+100 FMAX
16 ;
17 ; KONTUR SCHRUPPEN
18 TOOL CALL 5 Z S8000 F1800 ; VHM-SCHAFTFRAESER D16 Z3
19 L  Z+100 R0 FMAX M3
20 CYCL DEF 256 RECHTECKZAPFEN ~
    Q218=+100 ;1. SEITEN-LAENGE ~
    Q424=+105 ;ROHTEILMASS 1 ~
    Q219=+80 ;2. SEITEN-LAENGE ~
    Q425=+85 ;ROHTEILMASS 2 ~
    Q201=-20 ;TIEFE ~
    Q202=+2 ;ZUSTELL-TIEFE ~
    Q368=+0.2 ;AUFMASS SEITE
21 CYCL CALL POS X+0 Y+0 Z+0 FMAX
22 ;
23 ; BOHREN 4x M8
24 TOOL CALL 12 Z S2500 F250 ; NC-ANBOHRER D10 90 GRAD
25 L  Z+100 R0 FMAX M3
26 CYCL DEF 200 BOHREN ~
    Q200=+2 ;SICHERHEITS-ABST. ~
    Q201=-3 ;TIEFE ~
    Q206=+250 ;VORSCHUB TIEFENZ.
27 L  X-40  Y-30 R0 FMAX M99
28 L  X+40  Y-30 R0 FMAX M99
29 L  X+40  Y+30 R0 FMAX M99
30 L  X-40  Y+30 R0 FMAX M99
31 TOOL CALL 14 Z S3200 F400 ; VHM-BOHRER D6.8
32 L  Z+100 R0 FMAX M3
33 CYCL DEF 200 BOHREN ~
    Q200=+2 ;SICHERHEITS-ABST. ~
    Q201=-18 ;TIEFE ~
    Q206=+400 ;VORSCHUB TIEFENZ.
34 L  X-40  Y-30 R0 FMAX M99
35 L  X+40  Y-30 R0 FMAX M99
36 L  X+40  Y+30 R0 FMAX M99
37 L  X-40  Y+30 R0 FMAX M99
38 L  Z+100 R0 FMAX M5
39 M30
40 END PGM GEH4711_OP10 MM
`;
const heidenhainV2 = heidenhainV1
  .replace('Q202=+2 ;ZUSTELL-TIEFE', 'Q202=+1.5 ;ZUSTELL-TIEFE')
  .replace('TOOL CALL 5 Z S8000 F1800', 'TOOL CALL 5 Z S7500 F1500');
const heidenhainV3 = heidenhainV2
  .replace('31 TOOL CALL 14 Z S3200 F400 ; VHM-BOHRER D6.8', '31 TOOL CALL 14 Z S3200 F400 ; VHM-BOHRER D6.8 MIT IK')
  .replace('Q201=-18 ;TIEFE', 'Q201=-20 ;TIEFE')
  .replace('38 L  Z+100 R0 FMAX M5', '38 ; GEWINDE M8\n38 TOOL CALL 22 Z S800 ; GEWINDEFORMER M8\n38 L  Z+100 R0 FMAX M3\n38 CYCL DEF 207 GEW.-BOHREN GS ~\n    Q201=-16 ;GEWINDETIEFE ~\n    Q239=+1.25 ;GEWINDESTEIGUNG\n38 L  X-40  Y-30 R0 FMAX M99\n38 L  X+40  Y-30 R0 FMAX M99\n38 L  X+40  Y+30 R0 FMAX M99\n38 L  X-40  Y+30 R0 FMAX M99\n38 L  Z+100 R0 FMAX M5');

const fanucV1 = `%
O1200 (FLANSCH 23-117 OP20)
(ERSTELLT CAM - 1.4301)
G21 G17 G40 G49 G80 G90
G54
(PLANDREHEN)
T0101 (CNMG 120408 PLAN/LAENGS)
G96 S180 M04
G50 S2500
G00 X85.0 Z2.0 M08
G01 Z0.0 F0.25
X-1.6 F0.18
G00 Z2.0
(AUSSENKONTUR SCHLICHTEN)
T0303 (VBMT 160404 SCHLICHTEN)
G96 S220 M04
G00 X62.0 Z2.0
G01 Z0.0 F0.12
X64.0 Z-1.0
Z-25.0
X78.0
Z-40.0
G00 X150.0 Z150.0 M09
(BOHRUNG D30H7)
T0505 (BOHRSTANGE D20)
G97 S1400 M03
G00 X29.6 Z2.0 M08
G01 Z-30.0 F0.08
G00 X29.0 Z2.0
G00 X150.0 Z150.0 M09
M05
M30
%
`;
const fanucV2 = fanucV1.replace('G01 Z-30.0 F0.08', 'G01 Z-30.0 F0.06 (VORSCHUB REDUZIERT - OBERFLAECHE)').replace('X29.6 Z2.0 M08', 'X29.98 Z2.0 M08');

const siemens = `; %_N_WELLE_OP10_MPF
; WELLE 88-204 OP10 - 42CrMo4
G17 G90 G54 G71
T="SCHRUPP_55GRAD" D1
M6
G96 S200 M4 LIMS=3000
G0 X52 Z2 M8
CYCLE95("KONTUR_A", 2, 0.1, 0.2, , 0.3, 0.2, 0.1, 9, , , 0.5)
G0 X200 Z200
T="SCHLICHT_35GRAD" D1
M6
G96 S260 M4
CYCLE95("KONTUR_A", 2, 0.1, 0.2, , 0.3, 0.2, 0.1, 5, , , 0.5)
G0 X200 Z200 M9
T="EINSTECH_3MM" D1
M6
G97 S900 M4
G0 X42 Z-38
G1 X35.8 F0.05
G4 F0.5
G0 X42
G0 X200 Z200
M30
`;

// Heidenhain-Satznummern fortlaufend neu vergeben
function renumber(t) { let n = 0; return t.split('\n').map((l) => (/^\d+\s/.test(l) ? l.replace(/^\d+(\s+)/, (m, sp) => String(n++).padEnd(2) + ' ') : l)).join('\n'); }

// Minimal-PDF als Platzhalter-Zeichnung
function pdf(title) {
  const body = `BT /F1 18 Tf 60 760 Td (${title}) Tj ET\nBT /F1 11 Tf 60 735 Td (Platzhalter-Zeichnung - Demo-Datensatz) Tj ET\n60 120 480 560 re S\n150 400 m 450 400 l S\n300 250 m 300 550 l S`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${body.length} >>\nstream\n${body}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n'; const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

tx(() => {
  const pw = D.hashPassword('demo1234');
  ins("INSERT INTO users(username, display_name, role, pw_hash) VALUES ('mueller', 'Jonas Müller', 'programmer', ?)", pw);
  ins("INSERT INTO users(username, display_name, role, pw_hash) VALUES ('schmidt', 'Lea Schmidt', 'programmer', ?)", pw);
  ins("INSERT INTO users(username, display_name, role, pw_hash) VALUES ('werker', 'Tobias Werker', 'operator', ?)", pw);
  D.setSetting('company', 'Musterfertigung GmbH');

  const m1 = ins("INSERT INTO machines(name, controller, kind, notes) VALUES ('DMU 50 (Halle 1)', 'Heidenhain TNC 640', '5-Achs-Fräsen', 'Werkzeugmagazin 30 Plätze, HSK-A63\nArbeitsraum X500 Y450 Z400')");
  const m2 = ins("INSERT INTO machines(name, controller, kind) VALUES ('Hermle C 22', 'Heidenhain TNC 640', '5-Achs-Fräsen')");
  const m3 = ins("INSERT INTO machines(name, controller, kind, notes) VALUES ('QTN 200 Drehmaschine', 'Fanuc 0i-TF', 'Drehen', 'Revolver 12 Plätze, Stangenlader bis D65')");
  const m4 = ins("INSERT INTO machines(name, controller, kind) VALUES ('CTX 450', 'Siemens 840D sl', 'Dreh-Fräsen')");

  const c1 = ins("INSERT INTO customers(number, name, contact, notes) VALUES ('K-1001', 'Hydrotec Antriebe GmbH', 'Hr. Becker, Einkauf · 0711 123456', 'Rahmenvertrag 2026, EMPB bei Erstmuster')");
  const c2 = ins("INSERT INTO customers(number, name, contact) VALUES ('K-1002', 'Bergmann Sondermaschinen', 'Fr. Wolf, Konstruktion')");
  const c3 = ins("INSERT INTO customers(number, name) VALUES ('K-1003', 'Alpina Medizintechnik AG')");

  const p1 = ins("INSERT INTO projects(customer_id, number, name) VALUES (?, 'P-26-014', 'Hydraulikblock HB-40')", c1);
  const p2 = ins("INSERT INTO projects(customer_id, number, name) VALUES (?, 'P-26-021', 'Flanschserie DN50')", c1);
  const p3 = ins("INSERT INTO projects(customer_id, number, name) VALUES (?, 'P-26-030', 'Vorschubeinheit VE-2')", c2);
  ins("INSERT INTO projects(customer_id, number, name, status) VALUES (?, 'P-25-102', 'Prototyp Implantathalter', 'closed')", c3);

  const due = (d) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
  const o1 = ins("INSERT INTO orders(project_id, number, part_number, part_name, material, quantity, due_date, status) VALUES (?, 'A-26-0412', 'GEH-4711', 'Gehäuse Ventilblock', 'AlMg4,5Mn', 120, ?, 'in_progress')", p1, due(9));
  const o2 = ins("INSERT INTO orders(project_id, number, part_number, part_name, material, quantity, due_date) VALUES (?, 'A-26-0431', 'DEK-4712', 'Deckel', 'AlMg4,5Mn', 120, ?)", p1, due(16));
  const o3 = ins("INSERT INTO orders(project_id, number, part_number, part_name, material, quantity, due_date) VALUES (?, 'A-26-0455', '23-117', 'Flansch DN50', '1.4301', 40, ?)", p2, due(-2));
  const o4 = ins("INSERT INTO orders(project_id, number, part_number, part_name, material, quantity, due_date, status) VALUES (?, 'A-26-0460', '88-204', 'Antriebswelle', '42CrMo4', 15, ?, 'open')", p3, due(25));

  const mueller = uid('mueller'); const schmidt = uid('schmidt');
  const ago = (min) => `datetime('now', '-${min} minutes')`;
  let auditTs = 0;
  function doc(type, name, loc, machine, by, revs, extra = {}) {
    const ord = loc.order ? one('SELECT o.id, o.project_id, p.customer_id FROM orders o JOIN projects p ON p.id = o.project_id WHERE o.id = ?', loc.order) : null;
    const pr = !ord && loc.project ? one('SELECT id, customer_id FROM projects WHERE id = ?', loc.project) : null;
    const l = ord ? [ord.customer_id, ord.project_id, ord.id] : pr ? [pr.customer_id, pr.id, null] : [loc.customer || null, null, null];
    const id = ins('INSERT INTO documents(type, name, customer_id, project_id, order_id, machine_id, created_by, tags, description) VALUES (?,?,?,?,?,?,?,?,?)',
      type, name, ...l, machine, by, extra.tags || null, extra.description || null);
    run('INSERT INTO audit(ts, user_id, action, entity, entity_id, document_id, details) VALUES (datetime(\'now\', ?), ?, ?, ?, ?, ?, ?)', `-${5000 - (auditTs++)} minutes`, by, 'document.create', 'document', id, id, name);
    let released = 0;
    revs.forEach((r, i) => {
      const buf = Buffer.isBuffer(r.content) ? r.content : Buffer.from(r.content, r.latin1 ? 'latin1' : 'utf8');
      const sha = D.storeBlob(buf);
      const text = Buffer.isBuffer(r.content) ? null : r.content;
      const t = 4000 - i * 900 - auditTs * 3;
      const st = r.status || 'draft';
      const isRel = st === 'released' || st === 'obsolete';
      const label = isRel && r.label !== false ? String.fromCharCode(65 + released++) : null;
      const reviewer = r.by === mueller || (!r.by && by === mueller) ? schmidt : mueller;
      const rid = ins(`INSERT INTO revisions(document_id, version, index_label, status, filename, mime, size, sha256, text_content, comment, created_by, created_at, submitted_at, reviewed_by, reviewed_at, review_comment)
        VALUES (?,?,?,?,?,?,?,?,?,?,?, ${ago(t)}, ?, ?, ${isRel || st === 'rejected' ? ago(t - 60) : 'NULL'}, ?)`,
      id, i + 1, label, st, r.filename, r.mime || 'application/octet-stream', buf.length, sha, text, r.comment, r.by || by,
      st !== 'draft' ? new Date(Date.now() - (t - 30) * 60000).toISOString().replace('T', ' ').slice(0, 19) : null,
      isRel || st === 'rejected' ? reviewer : null, r.review || null);
      run(`INSERT INTO audit(ts, user_id, action, entity, entity_id, document_id, details) VALUES (${ago(t)}, ?, 'revision.create', 'revision', ?, ?, ?)`, r.by || by, rid, id, `Version ${i + 1}: ${r.comment}`);
      if (isRel) run(`INSERT INTO audit(ts, user_id, action, entity, entity_id, document_id, details) VALUES (${ago(t - 60)}, ?, 'revision.approve', 'revision', ?, ?, ?)`, reviewer, rid, id, `Version ${i + 1} freigegeben als Index ${label}`);
      if (st === 'review') run(`INSERT INTO audit(ts, user_id, action, entity, entity_id, document_id, details) VALUES (${ago(t - 30)}, ?, 'revision.submit', 'revision', ?, ?, ?)`, r.by || by, rid, id, `Version ${i + 1} zur Prüfung`);
    });
    return id;
  }

  const ncOp10 = doc('nc', 'GEH4711_OP10.H', { order: o1 }, m1, mueller, [
    { filename: 'GEH4711_OP10.H', content: heidenhainV1, comment: 'Ersterstellung aus CAM', status: 'obsolete', review: 'Simulation ok' },
    { filename: 'GEH4711_OP10.H', content: heidenhainV2, comment: 'Zustellung Schruppen 2,0 → 1,5 mm, Drehzahl T5 reduziert (Rattern)', status: 'released', review: 'An Maschine eingefahren, i.O.' },
    { filename: 'GEH4711_OP10.H', content: renumber(heidenhainV3), comment: 'Gewindeformen M8 ergänzt, Kernloch tiefer', status: 'review' },
  ], { tags: 'OP10, Schruppen, Bohren' });
  doc('nc', 'GEH4711_OP20.H', { order: o1 }, m1, schmidt, [
    { filename: 'GEH4711_OP20.H', content: heidenhainV1.replace(/OP10/g, 'OP20').replace('PLANFRAESEN', 'RUECKSEITE PLANFRAESEN AUF MASS'), comment: 'Ersterstellung', status: 'draft' },
  ]);
  doc('drawing', 'Zeichnung GEH-4711 Rev. C', { order: o1 }, null, mueller, [
    { filename: 'GEH-4711_C.pdf', content: pdf('GEH-4711 Gehaeuse Ventilblock - Index C'), mime: 'application/pdf', comment: 'Kundenzeichnung Index C', status: 'released', review: 'Kundenstand geprüft' },
  ]);
  doc('cad', 'GEH-4711 3D-Modell', { order: o1 }, null, mueller, [
    { filename: 'GEH-4711.stp', content: Buffer.from('ISO-10303-21;\nHEADER;\n/* Demo-Platzhalter */\nENDSEC;\nEND-ISO-10303-21;\n'), mime: 'model/step', comment: 'STEP vom Kunden', status: 'released' },
  ]);

  const setup = {
    schema: 'spanwerk.setup/1', title: 'Rüstplan OP10 – Gehäuse Ventilblock', operation: 'OP10', machine_id: m1,
    part_number: 'GEH-4711', part_name: 'Gehäuse Ventilblock', material: 'AlMg4,5Mn', raw_part: '105 × 85 × 42 gesägt', cycle_time: '7,5',
    clamping: 'Zentrischspanner 125 mm auf Nullpunktspannsystem\nSpanntiefe 5 mm, Anschlag links', zero_point: 'G54 / Preset 1: X/Y Mitte Rohteil (Taster), Z Oberkante Rohteil',
    nc_programs: [{ id: ncOp10, name: 'GEH4711_OP10.H' }],
    tools: [
      { pos: '1', tool: '1', description: 'Planfräser D63', holder: 'HSK-A63 Aufsteckfräserdorn', length: '92.4', radius: '31.5', notes: 'Wendeplatten AL' },
      { pos: '5', tool: '5', description: 'VHM-Schaftfräser D16 Z3', holder: 'Schrumpffutter', length: '110.2', radius: '8', notes: '' },
      { pos: '12', tool: '12', description: 'NC-Anbohrer D10 90°', holder: 'Spannzange ER32', length: '95.0', radius: '5', notes: '' },
      { pos: '14', tool: '14', description: 'VHM-Bohrer D6,8', holder: 'Hydrodehnspannfutter', length: '120.7', radius: '3.4', notes: 'IK 40 bar' },
    ],
    steps: ['Spanner reinigen, Nullpunktsystem prüfen', 'Rohteil einlegen, gegen Anschlag links, Spannkraft 25 kN', 'Nullpunkt mit Taster antasten (Zyklus 410)', 'Programm GEH4711_OP10.H Index B starten', 'Erstteil komplett vermessen'],
    checks: 'Außenmaß 100 × 80 ±0,05 – Bügelmessschraube, jedes 10. Teil\nBohrbild 80/60 – Messmaschine Erstteil', notes: 'Späne aus Bohrungen blasen, bevor Teil gewendet wird.',
  };
  const setup2 = { ...setup, steps: [...setup.steps, 'Teil entgraten, Kanten 0,3×45° brechen'], cycle_time: '7,2' };
  doc('setup', 'Rüstplan OP10 – Gehäuse Ventilblock', { order: o1 }, m1, schmidt, [
    { filename: 'ruestplan.json', content: JSON.stringify(setup, null, 2), mime: 'application/json', comment: 'Ersterstellung', status: 'obsolete' },
    { filename: 'ruestplan.json', content: JSON.stringify(setup2, null, 2), mime: 'application/json', comment: 'Entgratschritt ergänzt, Laufzeit aktualisiert', status: 'released', review: 'ok' },
  ]);

  doc('nc', 'O1200 Flansch OP20', { order: o3 }, m3, schmidt, [
    { filename: 'O1200', content: fanucV1, comment: 'Ersterstellung', status: 'released' },
    { filename: 'O1200', content: fanucV2, comment: 'Bohrung Ø30H7: Vorschub reduziert, Durchmesser korrigiert', status: 'rejected', review: 'Bitte Ø29,98 prüfen – Toleranzmitte ist 30,01. Erst mit Messprotokoll freigeben.' },
  ]);
  doc('nc', 'WELLE_OP10.MPF', { order: o4 }, m4, mueller, [
    { filename: 'WELLE_OP10.MPF', content: siemens, comment: 'Ersterstellung aus ShopTurn', status: 'review' },
  ]);
  doc('drawing', 'Zeichnung Deckel DEK-4712', { order: o2 }, null, mueller, [
    { filename: 'DEK-4712_A.pdf', content: pdf('DEK-4712 Deckel - Index A'), mime: 'application/pdf', comment: 'Kundenzeichnung', status: 'released' },
  ]);
  doc('doc', 'Prüfplan Hydraulikblock', { project: p1 }, null, schmidt, [
    { filename: 'Pruefplan_HB40.csv', content: 'Merkmal;Soll;Tol+;Tol-;Prüfmittel\nAußenmaß L;100;0,05;-0,05;Bügelmessschraube\nBohrung D;20;0,021;0;Messdorn\n', comment: 'Erstellt', status: 'released' },
  ]);
  doc('nc', 'Messzyklus Werkzeugbruch TNC', { customer: null }, m1, mueller, [
    { filename: 'TOOLCHECK.H', content: '0 BEGIN PGM TOOLCHECK MM\n1 ; WERKZEUGBRUCHKONTROLLE MIT TT160\n2 TOOL CALL 0 Z\n3 TCH PROBE 33.0 WERKZEUG MESSEN\n4 END PGM TOOLCHECK MM\n', comment: 'Standardmakro', status: 'released' },
  ], { tags: 'Standard, Makro', description: 'Wird von allen Programmen auf DMU 50 / Hermle aufgerufen' });
  run("INSERT INTO comments(document_id, user_id, body, created_at) VALUES (?, ?, 'Einfahrnotiz: Bei T5 leichtes Rattern an der Ecke Y+, mit S7500 ruhig. Spannkraft 25 kN reicht.', datetime('now', '-2000 minutes'))", ncOp10, uid('werker'));
});
console.log('Demo-Daten geladen. Benutzer: admin/admin, mueller/demo1234, schmidt/demo1234 (Programmierer), werker/demo1234 (Bediener)');
