'use strict';
// NC-Werkzeuge: Syntax-Hervorhebung, Werkzeug-Extraktion, Steuerungserkennung, Zeilen-Diff.
// Reine Funktionen – im Browser als window.NC, in Node per require() nutzbar.
(function (root) {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---- Steuerung erkennen ----
  function detectController(text) {
    const head = text.slice(0, 20000);
    if (/BEGIN PGM/i.test(head)) return 'Heidenhain Klartext';
    if (/^%_N_|\bT\s*=\s*"|\bMSG\s*\(|\bCYCLE\d{2,3}\b/m.test(head)) return 'Siemens Sinumerik';
    if (/^\s*O\d{3,5}\b|^\s*:\d{4}/m.test(head)) return 'Fanuc / ISO';
    if (/^\s*%/m.test(head) && /\bG\d+/.test(head)) return 'DIN/ISO (G-Code)';
    if (/\bG\d+/.test(head)) return 'G-Code';
    return null;
  }

  // ---- Syntax-Hervorhebung (eine Zeile -> HTML) ----
  const TOKEN = new RegExp([
    '(\\([^)]*\\)?|;.*$)', // 1 Kommentar
    '("[^"]*"?)', // 2 String
    '\\b(BEGIN PGM|END PGM|BLK FORM|TOOL CALL|TOOL DEF|CYCL DEF|CYCL CALL|CALL LBL|CALL PGM|LBL|FN \\d+|L|CC|CR|CT|RND|CHF|APPR|DEP|STOP|M99|PLANE|FUNCTION|DEF|IF|ELSE|ENDIF|WHILE|ENDWHILE|GOTOF|GOTOB|REPEAT|MSG|TRANS|ATRANS|ROT|AROT|CYCLE\\d+|POCKET\\d|SLOT\\d|MCALL)\\b', // 3 Schlüsselwort
    '\\b([GM])(\\d+(?:\\.\\d+)?)', // 4,5 G/M
    '\\b(T)\\s*(=?\\s*\\d+)', // 6,7 Werkzeug
    '\\b([XYZABCUVWIJKR])([+-]?\\d*\\.?\\d+)', // 8,9 Achsen
    '\\b([FSDHE])([+-]?\\d*\\.?\\d+)', // 10,11 Vorschub/Drehzahl/Korrektur
    '\\b([QRP]\\d+|R\\d+)\\b', // 12 Parameter
    '^(\\s*N\\d+|\\s*\\d+(?=\\s)|\\s*[%:O]\\S*)', // 13 Satznummer/Programmkopf
  ].join('|'), 'g');

  function highlight(line) {
    let out = ''; let last = 0; let m;
    TOKEN.lastIndex = 0;
    while ((m = TOKEN.exec(line))) {
      if (m[0] === '') { TOKEN.lastIndex++; continue; }
      out += esc(line.slice(last, m.index));
      if (m[1]) out += `<span class="nc-cmt">${esc(m[1])}</span>`;
      else if (m[2]) out += `<span class="nc-str">${esc(m[2])}</span>`;
      else if (m[3]) out += `<span class="nc-kw">${esc(m[3])}</span>`;
      else if (m[4]) out += `<span class="${m[4] === 'G' ? 'nc-g' : 'nc-m'}">${esc(m[4] + m[5])}</span>`;
      else if (m[6]) out += `<span class="nc-t">${esc(m[6] + m[7])}</span>`;
      else if (m[8]) out += `<span class="nc-ax">${esc(m[8])}</span><span class="nc-num">${esc(m[9])}</span>`;
      else if (m[10]) out += `<span class="nc-fs">${esc(m[10] + m[11])}</span>`;
      else if (m[12]) out += `<span class="nc-par">${esc(m[12])}</span>`;
      else if (m[13]) out += `<span class="nc-n">${esc(m[13])}</span>`;
      last = m.index + m[0].length;
    }
    return out + esc(line.slice(last));
  }

  // ---- Werkzeuge aus NC-Programm extrahieren ----
  function splitComment(line) {
    let cmt = null; let code = line;
    const sc = line.indexOf(';');
    if (sc >= 0) { cmt = line.slice(sc + 1).trim(); code = line.slice(0, sc); }
    code = code.replace(/\(([^)]*)\)?/g, (_, c) => { cmt = cmt ? cmt + ' ' + c.trim() : c.trim(); return ' '; });
    return { code, cmt };
  }
  function extractTools(text) {
    const tools = new Map(); const lines = text.split(/\r?\n/);
    let prevCmt = null;
    lines.forEach((line, i) => {
      const { code, cmt } = splitComment(line);
      let id = null; let speed = null;
      let m = code.match(/TOOL CALL\s+(?:"([^"]+)"|(\d+))(?:\s+[XYZ])?(?:.*?\bS(\d+(?:\.\d+)?))?/i);
      if (m) { id = m[1] || m[2]; speed = m[3] || null; }
      else {
        m = code.match(/(?:^|[\s\d])T\s*(?:=\s*)?(?:"([^"]+)"|(\d+))/i);
        if (m) { id = m[1] || m[2]; const s = code.match(/\bS(\d+(?:\.\d+)?)/); speed = s ? s[1] : null; }
      }
      if (id !== null) {
        const key = String(id);
        if (!tools.has(key)) tools.set(key, { tool: key, description: cmt || prevCmt || '', line: i + 1, speed, uses: 0 });
        const t = tools.get(key); t.uses++;
        if (!t.speed && speed) t.speed = speed;
        if (!t.description && cmt) t.description = cmt;
      }
      if (code.trim() === '' || /^\s*N?\d*\s*$/.test(code)) prevCmt = cmt; else prevCmt = null;
    });
    return [...tools.values()];
  }

  // ---- Zeilen-Diff (Myers, O(ND)) ----
  function myers(a, b, maxD) {
    const n = a.length; const m = b.length; const max = n + m;
    if (max === 0) return [];
    const O = max + 1; const V = new Int32Array(2 * max + 3); V[O + 1] = 0;
    const trace = [];
    for (let d = 0; d <= max; d++) {
      if (d > maxD) return null;
      trace.push(V.slice(O - d, O + d + 2));
      for (let k = -d; k <= d; k += 2) {
        let x = (k === -d || (k !== d && V[O + k - 1] < V[O + k + 1])) ? V[O + k + 1] : V[O + k - 1] + 1;
        let y = x - k;
        while (x < n && y < m && a[x] === b[y]) { x++; y++; }
        V[O + k] = x;
        if (x >= n && y >= m) return backtrack(trace, d, n, m);
      }
    }
    return null;
  }
  function backtrack(trace, D, n, m) {
    const ops = []; let x = n; let y = m;
    for (let d = D; d > 0; d--) {
      const vv = trace[d]; const get = (k) => vv[k + d];
      const k = x - y;
      const pk = (k === -d || (k !== d && get(k - 1) < get(k + 1))) ? k + 1 : k - 1;
      const px = get(pk); const py = px - pk;
      while (x > px && y > py) { ops.push(['=', x - 1, y - 1]); x--; y--; }
      if (x === px) ops.push(['+', -1, y - 1]); else ops.push(['-', x - 1, -1]);
      x = px; y = py;
    }
    while (x > 0 && y > 0) { ops.push(['=', x - 1, y - 1]); x--; y--; }
    return ops.reverse();
  }
  // Ergebnis: Zeilen für die Seite-an-Seite-Ansicht
  function diffLines(a, b) {
    let pre = 0; while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
    let suf = 0; while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
    const A = a.slice(pre, a.length - suf); const B = b.slice(pre, b.length - suf);
    let core = myers(A, B, 3000);
    if (!core) core = [...A.map((_, i) => ['-', i, -1]), ...B.map((_, j) => ['+', -1, j])]; // zu verschieden
    const ops = [];
    for (let i = 0; i < pre; i++) ops.push(['=', i, i]);
    for (const [t, i, j] of core) ops.push([t, i < 0 ? -1 : i + pre, j < 0 ? -1 : j + pre]);
    for (let i = 0; i < suf; i++) ops.push(['=', a.length - suf + i, b.length - suf + i]);
    // in Zeilenpaare umwandeln
    const rows = []; let dels = []; let adds = [];
    const flush = () => {
      const len = Math.max(dels.length, adds.length);
      for (let i = 0; i < len; i++) {
        const l = dels[i]; const r = adds[i];
        rows.push({ t: l !== undefined && r !== undefined ? 'chg' : (l !== undefined ? 'del' : 'add'), l, r });
      }
      dels = []; adds = [];
    };
    for (const [t, i, j] of ops) {
      if (t === '=') { flush(); rows.push({ t: 'eq', l: i, r: j }); }
      else if (t === '-') dels.push(i); else adds.push(j);
    }
    flush();
    const stats = { added: 0, removed: 0, changed: 0 };
    for (const r of rows) { if (r.t === 'add') stats.added++; else if (r.t === 'del') stats.removed++; else if (r.t === 'chg') stats.changed++; }
    return { rows, stats };
  }
  // Markiert den geänderten Mittelteil einer Zeile
  function inlineDiff(l, r) {
    let p = 0; while (p < l.length && p < r.length && l[p] === r[p]) p++;
    let s = 0; while (s < l.length - p && s < r.length - p && l[l.length - 1 - s] === r[r.length - 1 - s]) s++;
    const mark = (str) => esc(str.slice(0, p)) + (str.length - s > p ? `<mark>${esc(str.slice(p, str.length - s))}</mark>` : '') + esc(str.slice(str.length - s));
    return [mark(l), mark(r)];
  }

  const api = { esc, detectController, highlight, extractTools, diffLines, inlineDiff };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.NC = api;
})(typeof window !== 'undefined' ? window : globalThis);
