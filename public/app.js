'use strict';
/* Spanwerk – Browser-Oberfläche (Vanilla JS, kein Build-Schritt) */

// ================= Grundbausteine =================
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const raw = (s) => new Raw(s);
const esc = NC.esc;
const fmtVal = (v) => (v == null || v === false ? '' : v instanceof Raw ? v.s : Array.isArray(v) ? v.map(fmtVal).join('') : esc(String(v)));
function html(strings, ...vals) { let o = ''; strings.forEach((s, i) => { o += s; if (i < vals.length) o += fmtVal(vals[i]); }); return raw(o); }
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const main = () => $('#main');
const setMain = (h) => { main().innerHTML = h.s; main().scrollTop = 0; };

const TYPE = { nc: 'NC-Programm', setup: 'Rüstplan', drawing: 'Zeichnung', cad: 'CAD/CAM', doc: 'Dokument', other: 'Sonstiges' };
const TYPE_SHORT = { nc: 'NC', setup: 'RP', drawing: 'ZG', cad: '3D', doc: 'DOC', other: '…' };
const STATUS = { draft: 'Entwurf', review: 'In Prüfung', released: 'Freigegeben', rejected: 'Abgelehnt', obsolete: 'Ersetzt' };
const ORDER_STATUS = { open: 'Offen', in_progress: 'In Arbeit', done: 'Erledigt' };
const ROLE = { admin: 'Administrator', programmer: 'NC-Programmierer / AV', operator: 'Maschinenbediener' };
const ACTION = {
  'document.create': 'Dokument angelegt', 'document.update': 'Dokument geändert', 'document.checkout': 'Ausgecheckt',
  'document.checkin': 'Eingecheckt', 'document.unlock': 'Sperre aufgehoben', 'revision.create': 'Neue Revision',
  'revision.submit': 'Zur Prüfung gegeben', 'revision.approve': 'Freigegeben', 'revision.reject': 'Abgelehnt',
  'revision.withdraw': 'Freigabe zurückgezogen', 'revision.download': 'Heruntergeladen', 'comment.create': 'Kommentar',
  'customer.create': 'Kunde angelegt', 'customer.update': 'Kunde geändert', 'customer.delete': 'Kunde gelöscht',
  'project.create': 'Projekt angelegt', 'project.update': 'Projekt geändert', 'project.delete': 'Projekt gelöscht',
  'order.create': 'Auftrag angelegt', 'order.update': 'Auftrag geändert', 'order.delete': 'Auftrag gelöscht',
  'machine.create': 'Maschine angelegt', 'machine.update': 'Maschine geändert', 'user.create': 'Benutzer angelegt',
  'user.update': 'Benutzer geändert', 'user.password': 'Passwort geändert', 'settings.update': 'Einstellungen', login: 'Anmeldung',
};

const parseTs = (s) => (s ? new Date(s.includes('T') ? s : s.replace(' ', 'T') + 'Z') : null);
const fmtDate = (s) => (s ? parseTs(s).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : '');
const fmtDay = (s) => (s ? new Date(s + 'T00:00:00').toLocaleDateString('de-DE') : '');
const fmtSize = (n) => (n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB');
const badge = (status) => html`<span class="badge ${status}">${STATUS[status] || status}</span>`;
const typeIco = (t) => html`<span class="type-ico ${t}" title="${TYPE[t]}">${TYPE_SHORT[t]}</span>`;
const today = () => new Date().toISOString().slice(0, 10);
function dueHtml(d, status) {
  if (!d) return '';
  const late = status !== 'done' && d < today();
  return html`<span class="${late ? 'error-text' : ''}">${fmtDay(d)}${late ? ' ⚠' : ''}</span>`;
}

const state = { me: null, settings: {}, tree: { customers: [] }, machines: [], expanded: new Set(JSON.parse(localStorage.getItem('sw.exp') || '[]')), active: null };
const isEditor = () => state.me && state.me.role !== 'operator';
const isAdmin = () => state.me && state.me.role === 'admin';
const shopMode = () => state.me && (state.me.role === 'operator' || localStorage.getItem('sw.shop') === '1');

// ================= API =================
async function api(method, url, body, { raw: rawBody, contentType } = {}) {
  const opts = { method, headers: { 'X-Requested-With': 'spanwerk' } };
  if (rawBody !== undefined) { opts.body = rawBody; opts.headers['Content-Type'] = contentType || 'application/octet-stream'; }
  else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['Content-Type'] = 'application/json'; }
  const res = await fetch(url, opts);
  if (res.status === 401 && !url.endsWith('/login')) { showLogin(); throw new Error('Bitte anmelden'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Fehler ${res.status}`);
  return data;
}
const GET = (u) => api('GET', u);
const POST = (u, b) => api('POST', u, b || {});
const PUT = (u, b) => api('PUT', u, b);
const DEL = (u) => api('DELETE', u);
const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== '')).toString();

// ================= Toast & Modal =================
function toast(msg, err) {
  const t = document.createElement('div'); t.className = 'toast' + (err ? ' err' : ''); t.textContent = msg;
  $('#toasts').appendChild(t); setTimeout(() => t.remove(), err ? 6000 : 3000);
}
const fail = (e) => toast(e.message || String(e), true);

function modal({ title, body, submit = 'Speichern', wide = false, danger = false, onSubmit, onOpen, cancel = 'Abbrechen' }) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div'); wrap.className = 'modal-back';
    wrap.innerHTML = html`<form class="modal ${wide ? 'wide' : ''}" novalidate>
      <div class="modal-head"><span>${title}</span><button type="button" class="btn ghost sm" data-close>✕</button></div>
      <div class="modal-body">${body}</div>
      <div class="modal-foot"><span class="error-text"></span>
        ${cancel ? html`<button type="button" class="btn" data-close>${cancel}</button>` : ''}
        ${submit ? html`<button class="btn ${danger ? 'danger' : 'primary'}" type="submit">${submit}</button>` : ''}</div></form>`.s;
    $('#modal-root').appendChild(wrap);
    const form = $('form', wrap);
    const onKey = (e) => { if (e.key === 'Escape') close(null); };
    const close = (v) => { document.removeEventListener('keydown', onKey); wrap.remove(); resolve(v); };
    document.addEventListener('keydown', onKey);
    $$('[data-close]', wrap).forEach((b) => (b.onclick = () => close(null)));
    wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) close(null); });
    form.onsubmit = async (e) => {
      e.preventDefault();
      const invalid = $$('[required]', form).find((el) => !el.value.trim());
      if (invalid) { $('.error-text', form).textContent = 'Bitte Pflichtfelder ausfüllen'; invalid.focus(); return; }
      const data = Object.fromEntries(new FormData(form));
      const btn = $('[type=submit]', form); if (btn) btn.disabled = true;
      try { const r = onSubmit ? await onSubmit(data, form) : data; close(r === undefined ? true : r); }
      catch (err) { $('.error-text', form).textContent = err.message; if (btn) btn.disabled = false; }
    };
    const first = $('input:not([type=hidden]):not([type=checkbox]),select,textarea', form); if (first) first.focus();
    if (onOpen) onOpen(form, close);
  });
}
const confirmBox = (title, text, submit = 'OK', danger = false) => modal({ title, body: html`<p>${text}</p>`, submit, danger });
const promptBox = (title, label, { required = false, submit = 'OK', textarea = true, value = '' } = {}) =>
  modal({ title, submit, body: html`<label>${label}${textarea ? html`<textarea name="v" ${required ? 'required' : ''}>${value}</textarea>` : html`<input name="v" value="${value}" ${required ? 'required' : ''}>`}</label>`, onSubmit: (d) => d.v });

// ================= Anmeldung =================
function showLogin() { $('#app').classList.add('hidden'); $('#login').classList.remove('hidden'); $('#login-form [name=username]').focus(); }
$('#login-form').onsubmit = async (e) => {
  e.preventDefault();
  const d = Object.fromEntries(new FormData(e.target));
  try { await POST('/api/login', d); $('#login').classList.add('hidden'); e.target.reset(); $('#login-error').textContent = ''; boot(); }
  catch (err) { $('#login-error').textContent = err.message; }
};

async function boot() {
  let me;
  try { me = await GET('/api/me'); } catch { return; }
  state.me = me.user; state.settings = me.settings;
  $('#app').classList.remove('hidden');
  $('#user-btn').textContent = `${state.me.display_name} ▾`;
  $('#user-btn').title = ROLE[state.me.role];
  $('#company').textContent = state.settings.company ? '· ' + state.settings.company : '';
  $$('.admin-only').forEach((el) => el.classList.toggle('hidden', !isAdmin()));
  $$('.editor-only').forEach((el) => el.classList.toggle('hidden', !isEditor()));
  const sm = $('#shop-mode'); sm.checked = shopMode(); sm.disabled = state.me.role === 'operator';
  await Promise.all([loadTree(), loadMachines()]);
  route();
}
async function loadTree() { state.tree = await GET('/api/tree'); renderTree(); }
async function loadMachines() { state.machines = await GET('/api/machines'); }

// Topbar
$('#user-btn').onclick = (e) => { e.stopPropagation(); $('#user-dropdown').classList.toggle('hidden'); };
document.addEventListener('click', () => $('#user-dropdown').classList.add('hidden'));
$('#user-dropdown').onclick = async (e) => {
  const act = e.target.dataset.act; if (!act) return; e.preventDefault();
  if (act === 'logout') { await POST('/api/logout').catch(() => {}); location.hash = '#/'; showLogin(); }
  if (act === 'password') {
    await modal({ title: 'Passwort ändern', body: html`<label>Altes Passwort<input type="password" name="old_password" required></label>
      <label>Neues Passwort (min. 6 Zeichen)<input type="password" name="new_password" required></label>`,
    onSubmit: (d) => POST('/api/me/password', d).then(() => toast('Passwort geändert')) });
  }
};
$('#shop-mode').onchange = (e) => { localStorage.setItem('sw.shop', e.target.checked ? '1' : '0'); route(); };
$('#search-form').onsubmit = (e) => { e.preventDefault(); const q = $('#search-input').value.trim(); if (q) location.hash = '#/search?' + qs({ q }); };

// ================= Navigationsbaum =================
function renderTree() {
  const f = $('#tree-filter').value.trim().toLowerCase();
  const m = (...s) => !f || s.some((x) => x && String(x).toLowerCase().includes(f));
  const ex = (k) => !!f || state.expanded.has(k);
  const node = (key, href, kids, num, label, extra = '') => html`<a class="node ${state.active === key ? 'active' : ''}" href="${href}" data-key="${key}">
      <span class="twisty" data-tw="${kids ? key : ''}">${kids ? (ex(key) ? '▾' : '▸') : ''}</span>
      ${num ? html`<span class="num">${num}</span>` : ''}<span class="label">${label}</span>${extra}</a>`;
  let out = node('u', '#/unassigned', false, '', html`Allgemein / ohne Zuordnung`, state.tree.unassigned ? html`<span class="num" style="margin-left:auto">${state.tree.unassigned}</span>` : '').s;
  for (const c of state.tree.customers) {
    const cm = m(c.name, c.number);
    let pOut = '';
    for (const p of c.projects) {
      const pm = cm || m(p.name, p.number);
      const oOut = p.orders.filter((o) => pm || m(o.number, o.part_number, o.part_name))
        .map((o) => node('o' + o.id, '#/order/' + o.id, false, o.number, o.part_name || o.part_number || '', html`<span class="dot ${o.status}" title="${ORDER_STATUS[o.status]}"></span>`).s).join('');
      if (!pm && !oOut) continue;
      pOut += node('p' + p.id, '#/project/' + p.id, p.orders.length > 0, p.number, p.name).s + (ex('p' + p.id) && oOut ? `<div class="children">${oOut}</div>` : '');
    }
    if (!cm && !pOut) continue;
    out += node('c' + c.id, '#/customer/' + c.id, c.projects.length > 0, c.number, c.name).s + (ex('c' + c.id) && pOut ? `<div class="children">${pOut}</div>` : '');
  }
  if (!state.tree.customers.length) out += '<div class="muted small" style="padding:8px 10px">Noch keine Kunden angelegt.</div>';
  $('#tree').innerHTML = out;
}
$('#tree').addEventListener('click', (e) => {
  const tw = e.target.closest('[data-tw]');
  if (tw && tw.dataset.tw) {
    e.preventDefault();
    const k = tw.dataset.tw; state.expanded.has(k) ? state.expanded.delete(k) : state.expanded.add(k);
    localStorage.setItem('sw.exp', JSON.stringify([...state.expanded])); renderTree();
  }
});
$('#tree-filter').oninput = renderTree;
$('#add-customer').onclick = () => editCustomer();
function setActive(key, ancestors = []) {
  state.active = key;
  let changed = false;
  for (const a of ancestors) if (a && !state.expanded.has(a)) { state.expanded.add(a); changed = true; }
  if (changed) localStorage.setItem('sw.exp', JSON.stringify([...state.expanded]));
  renderTree();
}

// ================= Router =================
const routes = [
  [/^\/?$/, viewDashboard, 'dashboard'],
  [/^\/customer\/(\d+)$/, viewCustomer],
  [/^\/project\/(\d+)$/, viewProject],
  [/^\/order\/(\d+)$/, viewOrder],
  [/^\/unassigned$/, viewUnassigned],
  [/^\/doc\/(\d+)$/, viewDocument],
  [/^\/diff\/(\d+)\/(\d+)\/(\d+)$/, viewDiff],
  [/^\/setup\/new$/, (q) => viewSetupEditor(null, q)],
  [/^\/setup\/edit\/(\d+)$/, (q, id) => viewSetupEditor(id, q)],
  [/^\/search$/, viewSearch],
  [/^\/machines$/, viewMachines, 'machines'],
  [/^\/machine\/(\d+)$/, viewMachine, 'machines'],
  [/^\/users$/, viewUsers, 'users'],
  [/^\/audit$/, viewAudit, 'audit'],
  [/^\/settings$/, viewSettings, 'settings'],
];
let routeSeq = 0;
async function route() {
  if (!state.me) return;
  const h = location.hash.replace(/^#/, '') || '/';
  const [p, q] = h.split('?');
  const query = new URLSearchParams(q || '');
  const seq = ++routeSeq;
  for (const [re, fn, nav] of routes) {
    const m = p.match(re);
    if (!m) continue;
    $$('.mainnav a').forEach((a) => a.classList.toggle('active', a.dataset.nav === nav));
    if (!nav && !/^\/(customer|project|order|unassigned|doc|diff|setup)/.test(p)) setActive(null);
    if (nav) setActive(null);
    main().innerHTML = '<div class="muted">Lade …</div>';
    try { await fn(query, ...m.slice(1)); } catch (e) { if (seq === routeSeq) setMain(html`<div class="card"><h2>Fehler</h2><p>${e.message}</p></div>`); }
    return;
  }
  setMain(html`<div class="card">Seite nicht gefunden.</div>`);
}
window.addEventListener('hashchange', route);
const go = (h) => { if (location.hash === h) route(); else location.hash = h; };

// ================= Übersicht =================
async function viewDashboard() {
  const d = await GET('/api/dashboard');
  const revRow = (r) => html`<tr class="click" data-href="#/doc/${r.document_id}?rev=${r.id}">
      <td><div class="doc-name">${typeIco(r.type)}<div><b>${r.name}</b><div class="small muted">V${r.version} · ${r.created_by_name} · ${fmtDate(r.submitted_at || r.created_at)}</div></div></div></td>
      <td>${r.status === 'rejected' ? html`<span class="small error-text">${r.review_comment}</span>` : html`<span class="small">${r.comment}</span>`}</td><td>${badge(r.status)}</td></tr>`;
  setMain(html`
    <div class="page-head"><div><h1>Übersicht</h1><div class="muted">Hallo ${state.me.display_name} – ${ROLE[state.me.role]}</div></div>
      <div class="actions">${isEditor() ? html`<button class="btn" id="d-new-cust">＋ Kunde</button>` : ''}</div></div>
    <div class="grid c4" style="margin-bottom:16px">
      <div class="stat ${d.stats.review ? 'hl' : ''}"><div class="v">${d.stats.review}</div><div class="l">Revisionen warten auf Freigabe</div></div>
      <div class="stat"><div class="v">${d.stats.open_orders}</div><div class="l">Offene Aufträge</div></div>
      <div class="stat"><div class="v">${d.stats.nc}</div><div class="l">NC-Programme</div></div>
      <div class="stat"><div class="v">${d.stats.documents}</div><div class="l">Dokumente gesamt</div></div>
      <div class="stat"><div class="v">${d.stats.customers}</div><div class="l">Kunden</div></div>
    </div>
    <div class="grid c2">
      ${isEditor() ? html`<div class="card flush"><div class="card-head"><h2>Zur Freigabe (Prüfung)</h2></div>
        ${d.review.length ? html`<table class="tbl"><tbody>${d.review.map(revRow)}</tbody></table>` : html`<div class="empty">Nichts zu prüfen 👍</div>`}</div>
      <div class="card flush"><div class="card-head"><h2>Meine Entwürfe & Ablehnungen</h2></div>
        ${d.mine.length ? html`<table class="tbl"><tbody>${d.mine.map(revRow)}</tbody></table>` : html`<div class="empty">Keine offenen Entwürfe</div>`}</div>` : ''}
      <div class="card flush"><div class="card-head"><h2>Anstehende Aufträge</h2></div>
        ${d.orders.length ? html`<table class="tbl"><thead><tr><th>Auftrag</th><th>Teil</th><th>Kunde</th><th>Termin</th><th>Status</th></tr></thead><tbody>
        ${d.orders.map((o) => html`<tr class="click" data-href="#/order/${o.id}"><td class="mono">${o.number}</td><td>${o.part_name}<div class="small muted mono">${o.part_number}</div></td>
          <td class="small">${o.customer_name}</td><td class="nowrap">${dueHtml(o.due_date, o.status)}</td><td><span class="badge ${o.status}">${ORDER_STATUS[o.status]}</span></td></tr>`)}
        </tbody></table>` : html`<div class="empty">Keine offenen Aufträge</div>`}</div>
      ${d.locked.length ? html`<div class="card flush"><div class="card-head"><h2>Ausgecheckt (in Bearbeitung)</h2></div><table class="tbl"><tbody>
        ${d.locked.map((x) => html`<tr class="click" data-href="#/doc/${x.id}"><td><div class="doc-name">${typeIco(x.type)}<b>${x.name}</b></div></td>
          <td><span class="badge lock">🔒 ${x.locked_by_name}</span></td><td class="small muted">${fmtDate(x.locked_at)}</td></tr>`)}</tbody></table></div>` : ''}
      <div class="card flush"><div class="card-head"><h2>Letzte Aktivitäten</h2><a href="#/audit" class="small">alle</a></div>
        <div class="activity">${d.activity.map(activityRow)}</div></div>
    </div>`);
  bindRowLinks();
  const nc = $('#d-new-cust'); if (nc) nc.onclick = () => editCustomer();
}
const activityRow = (a) => html`<div class="a-row"><span class="ts">${fmtDate(a.ts)}</span><span><b>${a.user_name || '–'}</b> · ${ACTION[a.action] || a.action}
  ${a.document_id ? html` · <a href="#/doc/${a.document_id}">${a.document_name}</a>` : ''}<div class="small muted">${a.details}</div></span></div>`;
function bindRowLinks(root = main()) {
  $$('[data-href]', root).forEach((el) => el.addEventListener('click', (e) => { if (e.target.closest('a,button,input,select')) return; location.hash = el.dataset.href; }));
}

// ================= Kunde / Projekt / Auftrag =================
async function editCustomer(c) {
  const id = await modal({
    title: c ? 'Kunde bearbeiten' : 'Neuer Kunde',
    body: html`<div class="form-row"><label>Kundennummer<input name="number" value="${c?.number}"></label><label style="grid-column: span 2">Name *<input name="name" required value="${c?.name}"></label></div>
      <label>Ansprechpartner / Kontakt<input name="contact" value="${c?.contact}"></label><label>Notizen<textarea name="notes">${c?.notes}</textarea></label>`,
    onSubmit: async (d) => (c ? (await PUT('/api/customers/' + c.id, d), c.id) : (await POST('/api/customers', d)).id),
  });
  if (id) { await loadTree(); go('#/customer/' + id); toast('Gespeichert'); }
}
async function editProject(p, customerId) {
  const id = await modal({
    title: p ? 'Projekt bearbeiten' : 'Neues Projekt',
    body: html`<div class="form-row"><label>Projektnummer<input name="number" value="${p?.number}"></label><label style="grid-column: span 2">Bezeichnung *<input name="name" required value="${p?.name}"></label></div>
      <label>Status<select name="status"><option value="active">Aktiv</option><option value="closed" ${p?.status === 'closed' ? 'selected' : ''}>Abgeschlossen</option></select></label>
      <label>Notizen<textarea name="notes">${p?.notes}</textarea></label>`,
    onSubmit: async (d) => (p ? (await PUT('/api/projects/' + p.id, d), p.id) : (await POST('/api/projects', { ...d, customer_id: customerId })).id),
  });
  if (id) { if (!p) state.expanded.add('c' + customerId); await loadTree(); go('#/project/' + id); toast('Gespeichert'); }
}
async function editOrder(o, projectId) {
  const opt = (v, l) => html`<option value="${v}" ${(o?.status || 'open') === v ? 'selected' : ''}>${l}</option>`;
  const id = await modal({
    title: o ? 'Auftrag bearbeiten' : 'Neuer Auftrag', wide: true,
    body: html`<div class="form-row"><label>Auftragsnummer *<input name="number" required value="${o?.number}"></label>
        <label>Teilenummer / Zeichnungsnr.<input name="part_number" value="${o?.part_number}"></label><label>Benennung<input name="part_name" value="${o?.part_name}"></label></div>
      <div class="form-row"><label>Werkstoff<input name="material" value="${o?.material}" placeholder="z. B. 1.4301, AlMg4,5Mn"></label>
        <label>Stückzahl<input name="quantity" type="number" min="0" value="${o?.quantity}"></label>
        <label>Liefertermin<input name="due_date" type="date" value="${o?.due_date}"></label>
        <label>Status<select name="status">${Object.entries(ORDER_STATUS).map(([v, l]) => opt(v, l))}</select></label></div>
      <label>Notizen<textarea name="notes">${o?.notes}</textarea></label>`,
    onSubmit: async (d) => (o ? (await PUT('/api/orders/' + o.id, d), o.id) : (await POST('/api/orders', { ...d, project_id: projectId })).id),
  });
  if (id) { if (!o) state.expanded.add('p' + projectId); await loadTree(); go('#/order/' + id); toast('Gespeichert'); }
}
async function deleteEntity(kind, id, label, back) {
  if (!await confirmBox('Löschen', `${label} wirklich löschen? (Nur möglich, wenn nichts mehr zugeordnet ist.)`, 'Löschen', true)) return;
  try { await DEL(`/api/${kind}/${id}`); await loadTree(); go(back); toast('Gelöscht'); } catch (e) { fail(e); }
}

async function viewCustomer(q, id) {
  const c = await GET('/api/customers/' + id);
  setActive('c' + c.id);
  setMain(html`
    <div class="page-head"><div><div class="crumbs">Kunde</div><h1>${c.name}</h1><div class="muted mono">${c.number}</div></div>
      <div class="actions">${isEditor() ? html`<button class="btn" id="e-edit">Bearbeiten</button><button class="btn primary" id="e-addp">＋ Projekt</button>` : ''}
      ${isAdmin() ? html`<button class="btn danger" id="e-del">Löschen</button>` : ''}</div></div>
    ${c.contact || c.notes ? html`<div class="card facts"><div><div class="k">Kontakt</div><div class="v">${c.contact || '–'}</div></div><div><div class="k">Notizen</div><div class="v">${c.notes || '–'}</div></div></div>` : ''}
    <div class="card flush"><div class="card-head"><h2>Projekte</h2></div>
      ${c.projects.length ? html`<table class="tbl"><thead><tr><th>Nr.</th><th>Projekt</th><th>Aufträge</th><th>Dokumente</th><th>Status</th></tr></thead><tbody>
      ${c.projects.map((p) => html`<tr class="click" data-href="#/project/${p.id}"><td class="mono">${p.number}</td><td><b>${p.name}</b></td><td>${p.order_count}</td><td>${p.doc_count}</td>
        <td><span class="badge ${p.status === 'active' ? 'released' : 'obsolete'}">${p.status === 'active' ? 'Aktiv' : 'Abgeschlossen'}</span></td></tr>`)}
      </tbody></table>` : html`<div class="empty">Noch keine Projekte</div>`}</div>
    <div id="docs"></div>`);
  bindRowLinks();
  if (isEditor()) { $('#e-edit').onclick = () => editCustomer(c); $('#e-addp').onclick = () => editProject(null, c.id); }
  if (isAdmin()) $('#e-del').onclick = () => deleteEntity('customers', c.id, `Kunde „${c.name}“`, '#/');
  await docSection($('#docs'), { customer_id: c.id }, 'Dokumente des Kunden');
}

async function viewProject(q, id) {
  const p = await GET('/api/projects/' + id);
  setActive('p' + p.id, ['c' + p.customer_id]);
  setMain(html`
    <div class="page-head"><div><div class="crumbs"><a href="#/customer/${p.customer_id}">${p.customer_name}</a> › Projekt</div>
      <h1>${p.name}</h1><div class="muted mono">${p.number}</div></div>
      <div class="actions">${isEditor() ? html`<button class="btn" id="e-edit">Bearbeiten</button><button class="btn primary" id="e-addo">＋ Auftrag</button>` : ''}
      ${isAdmin() ? html`<button class="btn danger" id="e-del">Löschen</button>` : ''}</div></div>
    ${p.notes ? html`<div class="card facts"><div><div class="k">Notizen</div><div class="v">${p.notes}</div></div></div>` : ''}
    <div class="card flush"><div class="card-head"><h2>Aufträge</h2></div>
      ${p.orders.length ? html`<table class="tbl"><thead><tr><th>Auftrag</th><th>Teil</th><th>Werkstoff</th><th>Stück</th><th>Termin</th><th>Dok.</th><th>Status</th></tr></thead><tbody>
      ${p.orders.map((o) => html`<tr class="click" data-href="#/order/${o.id}"><td class="mono"><b>${o.number}</b></td><td>${o.part_name}<div class="small muted mono">${o.part_number}</div></td>
        <td>${o.material}</td><td>${o.quantity}</td><td class="nowrap">${dueHtml(o.due_date, o.status)}</td><td>${o.doc_count}</td><td><span class="badge ${o.status}">${ORDER_STATUS[o.status]}</span></td></tr>`)}
      </tbody></table>` : html`<div class="empty">Noch keine Aufträge</div>`}</div>
    <div id="docs"></div>`);
  bindRowLinks();
  if (isEditor()) { $('#e-edit').onclick = () => editProject(p); $('#e-addo').onclick = () => editOrder(null, p.id); }
  if (isAdmin()) $('#e-del').onclick = () => deleteEntity('projects', p.id, `Projekt „${p.name}“`, '#/customer/' + p.customer_id);
  await docSection($('#docs'), { project_id: p.id }, 'Dokumente des Projekts');
}

async function viewOrder(q, id) {
  const o = await GET('/api/orders/' + id);
  setActive('o' + o.id, ['c' + o.customer_id, 'p' + o.project_id]);
  setMain(html`
    <div class="page-head"><div><div class="crumbs"><a href="#/customer/${o.customer_id}">${o.customer_name}</a> › <a href="#/project/${o.project_id}">${o.project_name}</a> › Auftrag</div>
      <h1><span class="mono">${o.number}</span> ${o.part_name ? '– ' + o.part_name : ''}</h1></div>
      <div class="actions"><select id="o-status" style="width:auto">${Object.entries(ORDER_STATUS).map(([v, l]) => html`<option value="${v}" ${o.status === v ? 'selected' : ''}>${l}</option>`)}</select>
      ${isEditor() ? html`<button class="btn" id="e-edit">Bearbeiten</button>` : ''}${isAdmin() ? html`<button class="btn danger" id="e-del">Löschen</button>` : ''}</div></div>
    <div class="card facts">
      <div><div class="k">Teilenummer</div><div class="v mono">${o.part_number || '–'}</div></div>
      <div><div class="k">Werkstoff</div><div class="v">${o.material || '–'}</div></div>
      <div><div class="k">Stückzahl</div><div class="v">${o.quantity ?? '–'}</div></div>
      <div><div class="k">Liefertermin</div><div class="v">${o.due_date ? dueHtml(o.due_date, o.status) : '–'}</div></div>
      ${o.notes ? html`<div style="grid-column:1/-1"><div class="k">Notizen</div><div class="v">${o.notes}</div></div>` : ''}
    </div>
    <div id="docs"></div>`);
  $('#o-status').onchange = async (e) => { try { await PUT('/api/orders/' + o.id, { status: e.target.value }); await loadTree(); toast('Status gesetzt'); } catch (err) { fail(err); } };
  if (isEditor()) $('#e-edit').onclick = () => editOrder(o);
  if (isAdmin()) $('#e-del').onclick = () => deleteEntity('orders', o.id, `Auftrag ${o.number}`, '#/project/' + o.project_id);
  await docSection($('#docs'), { order_id: o.id }, 'Dokumente zum Auftrag', o);
}

async function viewUnassigned() {
  setActive('u');
  setMain(html`<div class="page-head"><div><h1>Allgemein / ohne Zuordnung</h1><div class="muted">Standardprogramme, Messzyklen, Vorlagen, Werkzeuglisten, Maschinendokumentation …</div></div></div><div id="docs"></div>`);
  await docSection($('#docs'), { unassigned: 1 }, 'Dokumente');
}

// ================= Dokumentlisten =================
const docFilter = { type: '', deep: true };
async function docSection(el, loc, title, order) {
  const params = { ...loc, type: docFilter.type, released: shopMode() ? 1 : '', deep: loc.unassigned || docFilter.deep ? '' : 0 };
  const docs = await GET('/api/documents?' + qs(params));
  const hasLoc = !loc.order_id && !loc.unassigned;
  const showRel = shopMode();
  el.innerHTML = html`<div class="card flush">
    <div class="card-head"><h2>${title} <span class="muted small">(${docs.length})</span></h2>
      <div class="actions">
        <div class="chips">${[['', 'Alle'], ...Object.entries(TYPE)].map(([k, l]) => html`<span class="chip ${docFilter.type === k ? 'on' : ''}" data-type="${k}">${l}</span>`)}</div>
        ${hasLoc ? html`<label class="check small" style="margin:0"><input type="checkbox" id="f-deep" ${docFilter.deep ? 'checked' : ''}> inkl. Unterebenen</label>` : ''}
        ${isEditor() ? html`<button class="btn" id="new-setup">＋ Rüstplan</button><button class="btn primary" id="upl-btn">⇪ Hochladen</button>` : ''}
      </div></div>
    ${isEditor() ? html`<div class="dropzone" id="dz">Dateien hierher ziehen (NC-Programme, Zeichnungen, CAD-Modelle, Fotos …) – gleiche Dateinamen werden als neue Revision erkannt</div>` : ''}
    ${shopMode() ? html`<div class="small muted" style="padding:6px 16px">Werkstattansicht: nur freigegebene Stände werden angezeigt.</div>` : ''}
    ${docs.length ? docTable(docs, { showLoc: hasLoc, showRel }) : html`<div class="empty">Keine Dokumente${docFilter.type ? ' dieses Typs' : ''}.</div>`}
  </div>`.s;
  bindRowLinks(el);
  $$('.chip', el).forEach((c) => (c.onclick = () => { docFilter.type = c.dataset.type; docSection(el, loc, title, order); }));
  const fd = $('#f-deep', el); if (fd) fd.onchange = () => { docFilter.deep = fd.checked; docSection(el, loc, title, order); };
  if (!isEditor()) return;
  const reload = () => { loadTree(); docSection(el, loc, title, order); };
  $('#new-setup', el).onclick = () => go('#/setup/new?' + qs({ ...loc, unassigned: '' }));
  $('#upl-btn', el).onclick = () => {
    const inp = document.createElement('input'); inp.type = 'file'; inp.multiple = true;
    inp.onchange = () => inp.files.length && uploadDialog([...inp.files], loc, docs).then((ok) => ok && reload());
    inp.click();
  };
  const dz = $('#dz', el);
  dz.ondragover = (e) => { e.preventDefault(); dz.classList.add('over'); };
  dz.ondragleave = () => dz.classList.remove('over');
  dz.ondrop = (e) => { e.preventDefault(); dz.classList.remove('over'); const files = [...e.dataTransfer.files]; if (files.length) uploadDialog(files, loc, docs).then((ok) => ok && reload()); };
}
function locText(d) {
  if (d.order_number) return html`<span class="mono">${d.order_number}</span> <span class="muted">· ${d.project_name}</span>`;
  if (d.project_name) return html`${d.project_name}`;
  if (d.customer_name) return html`<span class="muted">${d.customer_name}</span>`;
  return html`<span class="muted">Allgemein</span>`;
}
function docTable(docs, { showLoc = true, showRel = false } = {}) {
  return html`<table class="tbl"><thead><tr><th>Dokument</th>${showLoc ? html`<th>Zuordnung</th>` : ''}<th>Maschine</th><th>Index</th><th>Status</th><th>Geändert</th></tr></thead><tbody>
  ${docs.map((d) => {
    const st = showRel ? 'released' : d.latest_status;
    return html`<tr class="click" data-href="#/doc/${d.id}">
      <td><div class="doc-name">${typeIco(d.type)}<div><b>${d.name}</b> ${d.locked_by ? html`<span class="badge lock" title="Ausgecheckt">🔒 ${d.locked_by_name}</span>` : ''}
        <div class="small muted mono">${d.latest_filename}</div></div></div></td>
      ${showLoc ? html`<td class="small">${locText(d)}</td>` : ''}
      <td class="small">${d.machine_name || html`<span class="muted">–</span>`}</td>
      <td>${d.released_index ? html`<span class="badge idx">${d.released_index}</span>` : html`<span class="muted small">–</span>`}
        ${!showRel && d.latest_version !== d.released_version ? html` <span class="small muted">V${d.latest_version}</span>` : ''}</td>
      <td>${badge(st)}</td>
      <td class="small muted nowrap">${fmtDate(showRel ? d.released_at : d.latest_at)}<div>${showRel ? '' : d.latest_by}</div></td></tr>`;
  })}</tbody></table>`;
}

// ================= Upload =================
const EXT_TYPES = {
  nc: ['nc', 'h', 'i', 'mpf', 'spf', 'tap', 'iso', 'cnc', 'ngc', 'ptp', 'min', 'eia', 'gcode', 'arc', 'pgm', 'prg', 'anc', 'fnc', 'xpi', 'mcr', 'dnc'],
  drawing: ['pdf', 'dxf', 'dwg', 'tif', 'tiff'],
  cad: ['step', 'stp', 'igs', 'iges', 'stl', 'x_t', 'x_b', 'sat', 'sldprt', 'sldasm', 'prt', 'catpart', 'ipt', 'iam', 'f3d', 'mcam', 'esp', 'hsmworks', 'vc', 'tdm', 'pim', '3dm', 'par', 'jt'],
  doc: ['doc', 'docx', 'xls', 'xlsx', 'odt', 'ods', 'csv', 'txt', 'msg', 'eml'],
  other: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'zip'],
};
function guessType(fn) {
  const ext = (fn.split('.').pop() || '').toLowerCase();
  if (!fn.includes('.') || /^\d+$/.test(ext)) return 'nc'; // Fanuc: O1234 ohne Endung
  for (const [t, list] of Object.entries(EXT_TYPES)) if (list.includes(ext)) return t;
  return 'other';
}
function machineOptions(sel) {
  return html`<option value="">– keine –</option>${state.machines.filter((m) => m.active || m.id === sel).map((m) => html`<option value="${m.id}" ${m.id === sel ? 'selected' : ''}>${m.name}${m.controller ? ' (' + m.controller + ')' : ''}</option>`)}`;
}
async function uploadDialog(files, loc, existing) {
  const match = (f) => existing.find((d) => d.type !== 'setup' && ((d.latest_filename || '').toLowerCase() === f.name.toLowerCase()));
  const rows = files.map((f, i) => {
    const ex = match(f); const t = ex ? ex.type : guessType(f.name);
    return html`<div class="row"><div><div class="fn" title="${f.name}">${f.name}</div><div class="small muted">${fmtSize(f.size)}</div></div>
      <select name="type${i}">${Object.entries(TYPE).filter(([k]) => k !== 'setup').map(([k, l]) => html`<option value="${k}" ${k === t ? 'selected' : ''}>${l}</option>`)}</select>
      <select name="target${i}"><option value="new">Neues Dokument</option>
        ${existing.filter((d) => d.type !== 'setup').map((d) => html`<option value="${d.id}" ${ex && ex.id === d.id ? 'selected' : ''}>Neue Revision von: ${d.name}</option>`)}</select></div>`;
  });
  return modal({
    title: `${files.length} Datei(en) hochladen`, wide: true, submit: 'Hochladen',
    body: html`<div class="upload-list">${rows}</div>
      <div class="form-row" style="margin-top:12px"><label>Maschine (für neue Dokumente)<select name="machine_id">${machineOptions(null)}</select></label>
      <label style="grid-column: span 2">Änderungskommentar<input name="comment" placeholder="z. B. Vorschub Schlichten reduziert, Werkzeug T12 ersetzt"></label></div>
      <div class="small muted" id="upl-progress"></div>`,
    onSubmit: async (d, form) => {
      const prog = $('#upl-progress', form);
      for (let i = 0; i < files.length; i++) {
        const f = files[i]; prog.textContent = `Lade ${i + 1}/${files.length}: ${f.name} …`;
        const target = d['target' + i];
        if (target === 'new') {
          await api('POST', '/api/documents?' + qs({ ...loc, unassigned: '', type: d['type' + i], filename: f.name, name: f.name, machine_id: d.machine_id, comment: d.comment }), undefined, { raw: f, contentType: f.type });
        } else {
          await api('POST', `/api/documents/${target}/revisions?` + qs({ filename: f.name, comment: d.comment }), undefined, { raw: f, contentType: f.type });
        }
      }
      toast(`${files.length} Datei(en) gespeichert`);
      return true;
    },
  });
}

// ================= Dokumentansicht =================
async function viewDocument(q, id) {
  const d = await GET('/api/documents/' + id);
  setActive(d.order_id ? 'o' + d.order_id : d.project_id ? 'p' + d.project_id : d.customer_id ? 'c' + d.customer_id : 'u',
    [d.customer_id && 'c' + d.customer_id, d.project_id && 'p' + d.project_id]);
  const revs = d.revisions;
  let sel = Number(q.get('rev')) || (shopMode() ? d.released_id : d.latest_id) || d.latest_id || revs[0]?.id;
  if (!revs.find((r) => r.id === sel)) sel = revs[0]?.id;
  const cur = revs.find((r) => r.id === sel);
  const me = state.me; const ed = isEditor();
  const lockedByOther = d.locked_by && d.locked_by !== me.id;
  const fourEyes = state.settings.four_eyes === '1';
  const crumbs = html`${d.customer_id ? html`<a href="#/customer/${d.customer_id}">${d.customer_name}</a> › ` : html`<a href="#/unassigned">Allgemein</a> › `}
    ${d.project_id ? html`<a href="#/project/${d.project_id}">${d.project_name}</a> › ` : ''}${d.order_id ? html`<a href="#/order/${d.order_id}">Auftrag ${d.order_number}</a> › ` : ''}${TYPE[d.type]}`;

  const revActions = (r) => {
    if (!ed) return '';
    const b = [];
    if (['draft', 'rejected'].includes(r.status)) b.push(html`<button class="btn sm" data-ra="submit" data-id="${r.id}">Zur Prüfung geben</button>`);
    if (r.status === 'review') {
      const self = fourEyes && r.created_by === me.id;
      b.push(html`<button class="btn sm ok" data-ra="approve" data-id="${r.id}" ${self ? 'disabled' : ''} title="${self ? 'Vier-Augen-Prinzip: Freigabe durch anderen Benutzer' : ''}">✓ Freigeben</button>`);
      b.push(html`<button class="btn sm danger" data-ra="reject" data-id="${r.id}">Ablehnen</button>`);
    }
    if (r.status === 'released' && isAdmin()) b.push(html`<button class="btn sm danger" data-ra="withdraw" data-id="${r.id}">Freigabe zurückziehen</button>`);
    return b.length ? html`<div class="ra">${b}</div>` : '';
  };
  const prevOf = (r) => revs.find((x) => x.version < r.version && (!shopMode() || x.status === 'released'));
  const revItem = (r) => html`<div class="rev ${r.id === sel ? 'sel' : ''}" data-rev="${r.id}">
      <div class="top">${r.is_text ? html`<input type="checkbox" class="cmp-box" data-cmp="${r.id}" title="Zum Vergleich auswählen">` : ''}
        <b>V${r.version}</b>${r.index_label ? html`<span class="badge idx">Index ${r.index_label}</span>` : ''}${badge(r.status)}
        ${r.is_text && prevOf(r) ? html`<a class="small" style="margin-left:auto" href="#/diff/${d.id}/${prevOf(r).id}/${r.id}" title="Mit Vorgänger vergleichen">↔ Vorgänger</a>` : ''}</div>
      <div class="meta">${r.created_by_name} · ${fmtDate(r.created_at)} · ${fmtSize(r.size)}</div>
      ${r.comment ? html`<div class="cmt">${r.comment}</div>` : ''}
      ${r.reviewed_by_name ? html`<div class="review-cmt">${r.status === 'rejected' ? '✗ Abgelehnt' : r.status === 'released' || r.index_label ? '✓ Geprüft' : 'Geprüft'} von <b>${r.reviewed_by_name}</b> · ${fmtDate(r.reviewed_at)}${r.review_comment ? html`<br>${r.review_comment}` : ''}</div>` : ''}
      ${revActions(r)}</div>`;

  setMain(html`
    <div class="page-head"><div><div class="crumbs">${crumbs}</div>
      <h1 class="doc-name">${typeIco(d.type)} ${d.name}</h1>
      <div class="small muted">${d.machine_name ? html`Maschine: <a href="#/machine/${d.machine_id}">${d.machine_name}</a> · ` : ''}${d.tags ? html`Schlagworte: ${d.tags} · ` : ''}angelegt ${fmtDate(d.created_at)}${d.archived ? html` · <b class="error-text">archiviert</b>` : ''}</div>
      ${d.description ? html`<div style="margin-top:6px;white-space:pre-wrap">${d.description}</div>` : ''}</div>
      <div class="actions">
        ${cur ? html`<a class="btn" href="/api/revisions/${cur.id}/file?download=1">⇩ Herunterladen</a>` : ''}
        ${ed && !d.archived ? html`
          ${d.type === 'setup' ? html`<button class="btn primary" id="a-edit-setup" ${lockedByOther ? 'disabled' : ''}>✎ Rüstplan bearbeiten</button>`
    : html`<button class="btn primary" id="a-newrev" ${lockedByOther ? 'disabled' : ''}>⇪ Neue Revision</button>`}
          ${!d.locked_by ? html`<button class="btn" id="a-lock" title="Sperrt das Dokument für andere, solange du daran arbeitest">🔒 Auschecken</button>` : ''}
          <button class="btn" id="a-props">Eigenschaften</button>` : ''}
        ${ed ? html`<button class="btn ${d.archived ? '' : 'danger'}" id="a-archive">${d.archived ? 'Wiederherstellen' : 'Archivieren'}</button>` : ''}
      </div></div>
    ${d.locked_by ? html`<div class="lockbar"><span>🔒 Ausgecheckt von <b>${d.locked_by_name}</b> seit ${fmtDate(d.locked_at)}${d.locked_by === me.id ? ' – lade eine neue Revision hoch, um wieder einzuchecken.' : ' – Änderungen sind gesperrt.'}</span>
      ${d.locked_by === me.id || isAdmin() ? html`<button class="btn sm" id="a-unlock">${d.locked_by === me.id ? 'Auschecken abbrechen' : 'Sperre aufheben'}</button>` : ''}</div>` : ''}
    ${!d.released_id && ed ? html`<div class="warnbar">⚠ Für dieses Dokument gibt es noch <b>keinen freigegebenen Stand</b>. In der Werkstattansicht ist es nicht sichtbar.</div>` : ''}
    ${cur && cur.status !== 'released' && d.released_id ? html`<div class="warnbar">Du siehst <b>V${cur.version} (${STATUS[cur.status]})</b> – gültig für die Fertigung ist <a href="#/doc/${d.id}?rev=${d.released_id}">Index ${d.released_index} (V${d.released_version})</a>.</div>` : ''}
    ${cur && cur.status === 'released' ? html`<div class="relbar">✓ Freigegebener Fertigungsstand – <b>Index ${cur.index_label}</b>, Version ${cur.version}${cur.reviewed_by_name ? `, freigegeben von ${cur.reviewed_by_name} am ${fmtDate(cur.reviewed_at)}` : ''}</div>` : ''}
    <div class="doc-layout">
      <div>
        <div class="card flush rev-list"><div class="card-head"><h2>Revisionen</h2><button class="btn sm" id="a-cmp" disabled>↔ Vergleichen</button></div>
          ${revs.length ? revs.map(revItem) : html`<div class="empty">Keine sichtbaren Revisionen</div>`}</div>
        <div class="card"><h3>Rückmeldungen & Notizen</h3>
          <form id="c-form"><textarea name="body" placeholder="z. B. Einfahrnotiz: Rattern bei T5, Drehzahl reduziert; Spannung prüfen …"></textarea>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-top:6px">
          <label class="check small" style="margin:0">${cur ? html`<input type="checkbox" name="rev" checked> zu V${cur.version}` : ''}</label><button class="btn sm primary">Speichern</button></div></form>
          <div style="margin-top:10px">${d.comments.map((c) => html`<div style="border-top:1px solid var(--line2);padding:8px 0"><div class="small muted"><b>${c.user_name}</b> · ${fmtDate(c.created_at)}${c.version ? ` · V${c.version}` : ''}</div><div style="white-space:pre-wrap">${c.body}</div></div>`)}</div>
        </div>
        <div class="card"><details id="hist"><summary><b>Änderungsverlauf</b></summary><div class="activity" id="hist-body" style="margin:8px -16px -16px"></div></details></div>
      </div>
      <div id="viewer" class="card flush"><div class="empty">Lade Inhalt …</div></div>
    </div>`);

  bindDocActions(d, cur);
  if (cur) renderViewer($('#viewer'), d, cur); else $('#viewer').innerHTML = '<div class="empty">Kein Inhalt</div>';
}

function bindDocActions(d, cur) {
  const reload = () => route();
  $$('.rev').forEach((el) => el.addEventListener('click', (e) => { if (e.target.closest('button,a,input')) return; go(`#/doc/${d.id}?rev=${el.dataset.rev}`); }));
  const cmpBtn = $('#a-cmp');
  $$('.cmp-box').forEach((b) => (b.onchange = () => {
    const sel = $$('.cmp-box:checked');
    if (sel.length > 2) { b.checked = false; return toast('Bitte genau zwei Revisionen wählen'); }
    cmpBtn.disabled = sel.length !== 2;
  }));
  cmpBtn.onclick = () => { const [a, b] = $$('.cmp-box:checked').map((x) => Number(x.dataset.cmp)).sort((x, y) => x - y); go(`#/diff/${d.id}/${a}/${b}`); };
  $$('[data-ra]').forEach((b) => (b.onclick = async () => {
    const rid = b.dataset.id; const act = b.dataset.ra;
    try {
      if (act === 'submit') { await POST(`/api/revisions/${rid}/submit`); toast('Zur Prüfung gegeben'); }
      if (act === 'approve') {
        const c = await modal({ title: 'Revision freigeben', submit: '✓ Freigeben',
          body: html`<p>Mit der Freigabe wird diese Revision zum gültigen Fertigungsstand mit neuem Index. Der bisherige freigegebene Stand wird als <b>ersetzt</b> markiert.</p>
            <label class="check"><input type="checkbox" name="ok" required value="1"> Programm geprüft (Werkzeuge, Nullpunkt, Vorschübe, Simulation)</label>
            <label>Prüfvermerk (optional)<textarea name="comment" placeholder="z. B. Simulation ok, an Maschine eingefahren"></textarea></label>`,
          onSubmit: (x) => { if (!x.ok) throw new Error('Bitte Prüfung bestätigen'); return x; } });
        if (!c) return;
        const r = await POST(`/api/revisions/${rid}/approve`, { comment: c.comment }); toast(`Freigegeben als Index ${r.index_label}`);
      }
      if (act === 'reject') {
        const c = await promptBox('Revision ablehnen', 'Begründung *', { required: true, submit: 'Ablehnen' }); if (!c) return;
        await POST(`/api/revisions/${rid}/reject`, { comment: c }); toast('Abgelehnt');
      }
      if (act === 'withdraw') {
        const c = await promptBox('Freigabe zurückziehen', 'Begründung * – danach gibt es keinen gültigen Stand mehr, bis eine neue Revision freigegeben ist.', { required: true, submit: 'Zurückziehen' }); if (!c) return;
        await POST(`/api/revisions/${rid}/withdraw`, { comment: c }); toast('Freigabe zurückgezogen');
      }
      reload();
    } catch (e) { fail(e); }
  }));
  const on = (sel, fn) => { const el = $(sel); if (el) el.onclick = () => fn().catch(fail); };
  on('#a-lock', async () => { await POST(`/api/documents/${d.id}/lock`); toast('Ausgecheckt'); reload(); });
  on('#a-unlock', async () => { await POST(`/api/documents/${d.id}/unlock`); toast('Sperre aufgehoben'); reload(); });
  on('#a-edit-setup', async () => go('#/setup/edit/' + d.id + (cur ? '?rev=' + cur.id : '')));
  on('#a-archive', async () => {
    if (!d.archived && !await confirmBox('Archivieren', `„${d.name}“ archivieren? Das Dokument verschwindet aus den Listen, bleibt aber mit allen Revisionen erhalten.`, 'Archivieren', true)) return;
    await PUT('/api/documents/' + d.id, { archived: !d.archived }); toast(d.archived ? 'Wiederhergestellt' : 'Archiviert'); await loadTree(); reload();
  });
  on('#a-newrev', async () => {
    const ok = await modal({ title: 'Neue Revision hochladen', submit: 'Hochladen',
      body: html`<label>Datei *<input type="file" name="file" required></label>
        <label>Was wurde geändert? *<textarea name="comment" required placeholder="z. B. Zustellung Schruppen 2,0 → 1,5 mm wegen Rattern"></textarea></label>
        ${d.locked_by === state.me.id ? html`<label class="check"><input type="checkbox" name="keep"> ausgecheckt lassen</label>` : ''}`,
      onSubmit: async (x, form) => {
        const f = $('[name=file]', form).files[0]; if (!f) throw new Error('Bitte Datei wählen');
        await api('POST', `/api/documents/${d.id}/revisions?` + qs({ filename: f.name, comment: x.comment, keep_lock: x.keep ? 1 : '' }), undefined, { raw: f, contentType: f.type });
      } });
    if (ok) { toast('Neue Revision gespeichert'); go('#/doc/' + d.id); }
  });
  on('#a-props', () => docProps(d).then((ok) => ok && (loadTree(), reload())));
  $('#c-form').onsubmit = async (e) => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    try { await POST(`/api/documents/${d.id}/comments`, { body: f.body, revision_id: f.rev && cur ? cur.id : null }); toast('Gespeichert'); reload(); } catch (err) { fail(err); }
  };
  $('#hist').ontoggle = async (e) => {
    if (!e.target.open || $('#hist-body').dataset.loaded) return;
    const rows = await GET('/api/audit?document_id=' + d.id);
    $('#hist-body').innerHTML = rows.map(activityRow).map((x) => x.s).join(''); $('#hist-body').dataset.loaded = 1;
  };
}

async function docProps(d) {
  const t = state.tree.customers;
  const locOpts = html`<option value="">Allgemein / ohne Zuordnung</option>${t.map((c) => html`<option value="c${c.id}" ${d.customer_id === c.id && !d.project_id ? 'selected' : ''}>${c.name}</option>
    ${c.projects.map((p) => html`<option value="p${p.id}" ${d.project_id === p.id && !d.order_id ? 'selected' : ''}>&nbsp;&nbsp;› ${p.number ? p.number + ' ' : ''}${p.name}</option>
      ${p.orders.map((o) => html`<option value="o${o.id}" ${d.order_id === o.id ? 'selected' : ''}>&nbsp;&nbsp;&nbsp;&nbsp;› Auftrag ${o.number} ${o.part_name || ''}</option>`)}`)}`)}`;
  return modal({
    title: 'Eigenschaften', wide: true,
    body: html`<div class="form-row"><label style="grid-column: span 2">Bezeichnung *<input name="name" required value="${d.name}"></label>
      <label>Typ<select name="type" ${d.type === 'setup' ? 'disabled' : ''}>${Object.entries(TYPE).filter(([k]) => k !== 'setup' || d.type === 'setup').map(([k, l]) => html`<option value="${k}" ${k === d.type ? 'selected' : ''}>${l}</option>`)}</select></label></div>
      <div class="form-row"><label>Zuordnung<select name="loc">${locOpts}</select></label><label>Maschine<select name="machine_id">${machineOptions(d.machine_id)}</select></label></div>
      <label>Schlagworte (kommagetrennt)<input name="tags" value="${d.tags}" placeholder="z. B. OP10, Schruppen, 5-Achs"></label>
      <label>Beschreibung<textarea name="description">${d.description}</textarea></label>`,
    onSubmit: async (x) => {
      const loc = { customer_id: null, project_id: null, order_id: null };
      if (x.loc) loc[{ c: 'customer_id', p: 'project_id', o: 'order_id' }[x.loc[0]]] = Number(x.loc.slice(1));
      await PUT('/api/documents/' + d.id, { name: x.name, type: x.type || d.type, tags: x.tags, description: x.description, machine_id: x.machine_id || null, ...loc });
    },
  });
}

// ---------- Inhaltsanzeige ----------
async function renderViewer(el, d, cur) {
  const fileUrl = `/api/revisions/${cur.id}/file`;
  if (!cur.is_text) {
    if (cur.mime === 'application/pdf') el.innerHTML = html`<iframe class="preview-frame" src="${fileUrl}?inline=1" title="Vorschau"></iframe>`.s;
    else if (/^image\/(png|jpeg|gif|webp)$/.test(cur.mime)) el.innerHTML = html`<div style="padding:12px"><img class="preview-img" src="${fileUrl}?inline=1" alt="${cur.filename}"></div>`.s;
    else el.innerHTML = html`<div class="empty"><div style="font-size:40px">📦</div><b>${cur.filename}</b><div>${fmtSize(cur.size)} · keine Vorschau für diesen Dateityp</div>
      <div class="small mono" style="margin:8px 0">SHA-256: ${cur.sha256.slice(0, 16)}…</div><a class="btn primary" href="${fileUrl}?download=1">⇩ Herunterladen</a></div>`.s;
    return;
  }
  const rev = await GET('/api/revisions/' + cur.id);
  if (d.type === 'setup') {
    let data; try { data = JSON.parse(rev.text_content); } catch { data = null; }
    el.innerHTML = data ? html`<div class="no-print nc-tools"><b>Rüstplan</b><span class="muted small">V${cur.version}${cur.index_label ? ' · Index ' + cur.index_label : ''}</span>
      <button class="btn sm" style="margin-left:auto" id="print-sheet">🖨 Drucken</button></div><div style="padding:18px">${sheetHtml(data, d, cur)}</div>`.s
      : '<div class="empty">Rüstplan konnte nicht gelesen werden.</div>';
    const pb = $('#print-sheet', el); if (pb) pb.onclick = () => window.print();
    return;
  }
  ncViewer(el, rev.text_content, cur, d);
}

function ncViewer(el, text, cur, d) {
  const lines = text.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const ctrl = NC.detectController(text);
  const tools = d.type === 'nc' ? NC.extractTools(text) : [];
  const big = lines.length > 20000;
  el.innerHTML = html`<div class="nc-tools">
      <input type="search" id="nc-q" placeholder="Im Programm suchen (Enter = nächster)">
      <span class="small muted" id="nc-hits"></span>
      <span class="small muted" style="margin-left:auto">${ctrl ? html`<b>${ctrl}</b> · ` : ''}${lines.length} Zeilen · ${fmtSize(cur.size)}</span>
      ${tools.length ? html`<button class="btn sm" id="nc-tl">Werkzeuge (${tools.length})</button>` : ''}
    </div>
    <div id="nc-toollist" class="hidden" style="border-bottom:1px solid var(--line)"><table class="tbl tool-tbl"><thead><tr><th>Werkzeug</th><th>Beschreibung (Kommentar)</th><th>Drehzahl</th><th>Aufrufe</th><th>Zeile</th></tr></thead><tbody>
      ${tools.map((t) => html`<tr class="click" data-line="${t.line}"><td class="mono"><b>T${t.tool}</b></td><td>${t.description}</td><td class="mono">${t.speed ? 'S' + t.speed : ''}</td><td>${t.uses}</td><td class="mono">${t.line}</td></tr>`)}</tbody></table></div>
    <div class="code" id="nc-code"><table><tbody>${raw(lines.map((l, i) => `<tr id="L${i + 1}"><td class="ln">${i + 1}</td><td>${big ? esc(l) : NC.highlight(l)}</td></tr>`).join(''))}</tbody></table></div>`.s;
  const code = $('#nc-code', el);
  const jump = (n) => { const r = $('#L' + n, code); if (r) { code.scrollTop = r.offsetTop - 60; $$('tr.hit', code).forEach((x) => x.classList.remove('hit')); r.classList.add('hit'); } };
  const tl = $('#nc-tl', el); if (tl) tl.onclick = () => $('#nc-toollist', el).classList.toggle('hidden');
  $$('#nc-toollist tr[data-line]', el).forEach((r) => (r.onclick = () => jump(r.dataset.line)));
  let hits = []; let hi = -1;
  const qi = $('#nc-q', el);
  qi.oninput = () => {
    const q = qi.value.trim().toLowerCase();
    $$('tr.hit', code).forEach((x) => x.classList.remove('hit'));
    hits = q ? lines.map((l, i) => (l.toLowerCase().includes(q) ? i + 1 : 0)).filter(Boolean) : [];
    hits.forEach((n) => $('#L' + n, code).classList.add('hit'));
    $('#nc-hits', el).textContent = q ? `${hits.length} Treffer` : '';
    hi = -1;
  };
  qi.onkeydown = (e) => {
    if (e.key !== 'Enter' || !hits.length) return; e.preventDefault();
    hi = (hi + 1) % hits.length; const r = $('#L' + hits[hi], code); code.scrollTop = r.offsetTop - 60;
    $('#nc-hits', el).textContent = `${hi + 1}/${hits.length} Treffer`;
  };
  const m = location.hash.match(/[?&]line=(\d+)/); if (m) jump(m[1]);
  const hl = location.hash.match(/[?&]q=([^&]+)/); if (hl) { qi.value = decodeURIComponent(hl[1]); qi.oninput(); }
}

// ================= Vergleich (Diff) =================
async function viewDiff(q, docId, a, b) {
  const [d, ra, rb] = await Promise.all([GET('/api/documents/' + docId), GET('/api/revisions/' + a), GET('/api/revisions/' + b)]);
  setActive(d.order_id ? 'o' + d.order_id : d.project_id ? 'p' + d.project_id : d.customer_id ? 'c' + d.customer_id : 'u');
  if (ra.text_content == null || rb.text_content == null) throw new Error('Nur Textdateien können verglichen werden');
  const prep = (r) => (d.type === 'setup' ? JSON.stringify(JSON.parse(r.text_content), null, 2) : r.text_content).split(/\r?\n/);
  const A = prep(ra); const B = prep(rb);
  const ignoreWs = q.get('ws') === '1';
  const norm = (l) => (ignoreWs ? l.replace(/\s+/g, ' ').trim() : l);
  const t0 = performance.now();
  const { rows, stats } = NC.diffLines(A.map(norm), B.map(norm));
  const ms = Math.round(performance.now() - t0);
  const lbl = (r) => `V${r.version}${r.index_label ? ' (Index ' + r.index_label + ')' : ''}`;
  const CTX = 4;
  const show = rows.map(() => false);
  rows.forEach((r, i) => { if (r.t !== 'eq') for (let k = Math.max(0, i - CTX); k <= Math.min(rows.length - 1, i + CTX); k++) show[k] = true; });
  const rowHtml = (r) => {
    const L = r.l !== undefined ? A[r.l] : ''; const R = r.r !== undefined ? B[r.r] : '';
    let lh; let rh;
    if (r.t === 'chg') [lh, rh] = NC.inlineDiff(L, R);
    else { const hl = (x) => (d.type === 'nc' ? NC.highlight(x) : esc(x)); lh = hl(L); rh = hl(R); }
    return `<tr class="${r.t}"><td class="ln">${r.l !== undefined ? r.l + 1 : ''}</td><td class="l" title="${esc(L)}">${lh}</td><td class="ln">${r.r !== undefined ? r.r + 1 : ''}</td><td class="r" title="${esc(R)}">${rh}</td></tr>`;
  };
  let body = ''; let i = 0; let gapId = 0; const gaps = {};
  while (i < rows.length) {
    if (show[i]) { body += rowHtml(rows[i]); i++; continue; }
    let j = i; while (j < rows.length && !show[j]) j++;
    gaps[gapId] = [i, j];
    body += `<tr class="gap" data-gap="${gapId++}"><td colspan="4">⋯ ${j - i} unveränderte Zeilen anzeigen</td></tr>`;
    i = j;
  }
  const same = !stats.added && !stats.removed && !stats.changed;
  setMain(html`
    <div class="page-head"><div><div class="crumbs"><a href="#/doc/${d.id}">${d.name}</a> › Vergleich</div>
      <h1>${lbl(ra)} ↔ ${lbl(rb)}</h1>
      <div class="diffstat small">${same ? html`<b>Keine Unterschiede</b>` : html`<span class="c">~${stats.changed} geändert</span> · <span class="a">+${stats.added} hinzugefügt</span> · <span class="r">−${stats.removed} entfernt</span>`}
        <span class="muted"> · ${A.length} → ${B.length} Zeilen · ${ms} ms</span></div></div>
      <div class="actions"><label class="check small" style="margin:0"><input type="checkbox" id="ws" ${ignoreWs ? 'checked' : ''}> Leerzeichen ignorieren</label>
        <button class="btn" id="swap">⇄ Tauschen</button><a class="btn" href="#/doc/${d.id}">Zurück zum Dokument</a></div></div>
    <div class="card flush">
      <div class="nc-tools small"><span style="flex:1"><b>${lbl(ra)}</b> · ${ra.comment || ''} <span class="muted">· ${fmtDate(ra.created_at)}</span></span>
        <span style="flex:1"><b>${lbl(rb)}</b> · ${rb.comment || ''} <span class="muted">· ${fmtDate(rb.created_at)}</span></span></div>
      <div class="diff"><table><colgroup><col style="width:52px"><col><col style="width:52px"><col></colgroup><tbody id="diff-body">${raw(body)}</tbody></table></div></div>`);
  $('#diff-body').addEventListener('click', (e) => {
    const g = e.target.closest('tr.gap'); if (!g) return;
    const [s, t] = gaps[g.dataset.gap];
    g.outerHTML = rows.slice(s, t).map(rowHtml).join('');
  });
  $('#ws').onchange = (e) => go(`#/diff/${docId}/${a}/${b}${e.target.checked ? '?ws=1' : ''}`);
  $('#swap').onclick = () => go(`#/diff/${docId}/${b}/${a}${ignoreWs ? '?ws=1' : ''}`);
}

// ================= Rüstplan =================
function sheetHtml(s, d, cur) {
  const m = state.machines.find((x) => x.id === Number(s.machine_id));
  const f = (k, v) => html`<div><div class="k">${k}</div><div class="v">${v || '–'}</div></div>`;
  return html`<div class="sheet">
    <div class="sheet-head"><div><div class="small muted">RÜSTPLAN · ${state.settings.company}</div><h2>${d ? d.name : s.title}</h2>
      <div>${s.operation ? html`<b>${s.operation}</b> · ` : ''}${s.part_number ? html`<span class="mono">${s.part_number}</span> ` : ''}${s.part_name}</div></div>
      <div style="text-align:right">${cur?.index_label ? html`<div class="badge idx" style="font-size:16px;padding:4px 12px">Index ${cur.index_label}</div>` : html`<div class="badge ${cur?.status}">${STATUS[cur?.status] || 'Entwurf'}</div>`}
        <div class="small muted" style="margin-top:4px">V${cur?.version ?? '–'}${cur?.reviewed_at && cur?.status === 'released' ? ' · frei ' + fmtDate(cur.reviewed_at) : ''}</div></div></div>
    <section class="facts">${f('Maschine', m ? `${m.name}${m.controller ? ' (' + m.controller + ')' : ''}` : '')}${f('Werkstoff', s.material)}${f('Rohteil', s.raw_part)}${f('Laufzeit / Stück', s.cycle_time ? s.cycle_time + ' min' : '')}</section>
    <section class="facts">${f('Spannmittel / Aufspannung', s.clamping)}${f('Nullpunkt / Bezug', s.zero_point)}</section>
    ${s.nc_programs?.length ? html`<section><h3>NC-Programme</h3><ul style="margin:0;padding-left:18px">${s.nc_programs.map((p) => html`<li><a href="#/doc/${p.id}">${p.name}</a></li>`)}</ul></section>` : ''}
    ${s.tools?.length ? html`<section><h3>Werkzeuge</h3><table class="tbl"><thead><tr><th>Platz</th><th>T-Nr.</th><th>Werkzeug</th><th>Aufnahme</th><th>Länge</th><th>Radius</th><th>Bemerkung</th></tr></thead><tbody>
      ${s.tools.map((t) => html`<tr><td class="mono">${t.pos}</td><td class="mono"><b>${t.tool}</b></td><td>${t.description}</td><td>${t.holder}</td><td class="mono">${t.length}</td><td class="mono">${t.radius}</td><td>${t.notes}</td></tr>`)}</tbody></table></section>` : ''}
    ${s.steps?.length ? html`<section><h3>Ablauf / Rüstschritte</h3><ol>${s.steps.map((x) => html`<li>${x}</li>`)}</ol></section>` : ''}
    ${s.checks ? html`<section><h3>Prüfmerkmale / Messen</h3><div class="photo-note">${s.checks}</div></section>` : ''}
    ${s.notes ? html`<section><h3>Hinweise</h3><div class="photo-note">${s.notes}</div></section>` : ''}
  </div>`;
}

async function viewSetupEditor(docId, q) {
  let d = null; let data = { tools: [], steps: [], nc_programs: [] }; let loc;
  if (docId) {
    d = await GET('/api/documents/' + docId);
    const rid = Number(q.get('rev')) || d.latest_id;
    const rev = await GET('/api/revisions/' + rid);
    try { data = JSON.parse(rev.text_content); } catch { /* leer */ }
    loc = { customer_id: d.customer_id, project_id: d.project_id, order_id: d.order_id };
    if (d.locked_by && d.locked_by !== state.me.id) throw new Error(`Rüstplan ist ausgecheckt von ${d.locked_by_name}`);
  } else {
    loc = { customer_id: q.get('customer_id'), project_id: q.get('project_id'), order_id: q.get('order_id') };
    if (loc.order_id) {
      const o = await GET('/api/orders/' + loc.order_id);
      Object.assign(data, { part_number: o.part_number, part_name: o.part_name, material: o.material });
    }
  }
  // NC-Programme im Umfeld zur Auswahl
  const scope = loc.order_id ? { order_id: loc.order_id } : loc.project_id ? { project_id: loc.project_id } : loc.customer_id ? { customer_id: loc.customer_id } : { unassigned: 1 };
  const ncDocs = await GET('/api/documents?' + qs({ ...scope, type: 'nc' }));
  const selected = new Set((data.nc_programs || []).map((p) => p.id));
  const toolRow = (t = {}) => html`<tr><td><input name="pos" value="${t.pos}" style="width:55px"></td><td><input name="tool" value="${t.tool}" style="width:70px"></td>
    <td><input name="description" value="${t.description}"></td><td><input name="holder" value="${t.holder}"></td><td><input name="length" value="${t.length}" style="width:75px"></td>
    <td><input name="radius" value="${t.radius}" style="width:65px"></td><td><input name="notes" value="${t.notes}"></td><td><button type="button" class="btn sm ghost" data-del>✕</button></td></tr>`;
  setMain(html`
    <div class="page-head"><div><div class="crumbs">${d ? html`<a href="#/doc/${d.id}">${d.name}</a> › bearbeiten` : 'Neuer Rüstplan'}</div><h1>${d ? 'Rüstplan bearbeiten' : 'Neuer Rüstplan'}</h1>
      <div class="muted small">Jede Speicherung erzeugt eine neue Revision, die wie ein NC-Programm geprüft und freigegeben wird.</div></div>
      <div class="actions"><a class="btn" href="${d ? '#/doc/' + d.id : loc.order_id ? '#/order/' + loc.order_id : loc.project_id ? '#/project/' + loc.project_id : loc.customer_id ? '#/customer/' + loc.customer_id : '#/unassigned'}">Abbrechen</a><button class="btn primary" id="s-save">Speichern</button></div></div>
    <form id="sf">
    <div class="card"><div class="form-row"><label style="grid-column: span 2">Bezeichnung *<input name="title" required value="${d ? d.name : data.title || ''}" placeholder="z. B. Rüstplan OP10 – Gehäuse"></label>
        <label>Aufspannung / OP<input name="operation" value="${data.operation}" placeholder="OP10"></label><label>Maschine<select name="machine_id">${machineOptions(Number(data.machine_id) || d?.machine_id || null)}</select></label></div>
      <div class="form-row"><label>Teilenummer<input name="part_number" value="${data.part_number}"></label><label>Benennung<input name="part_name" value="${data.part_name}"></label>
        <label>Werkstoff<input name="material" value="${data.material}"></label><label>Rohteil<input name="raw_part" value="${data.raw_part}" placeholder="z. B. 105 × 85 × 42 gesägt"></label><label>Laufzeit/Stk. (min)<input name="cycle_time" value="${data.cycle_time}"></label></div>
      <div class="form-row"><label>Spannmittel / Aufspannung<textarea name="clamping" placeholder="z. B. Zentrischspanner 125 mm, Spanntiefe 5 mm, Anschlag links">${data.clamping}</textarea></label>
        <label>Nullpunkt / Bezugspunkt<textarea name="zero_point" placeholder="z. B. G54: X/Y Mitte Rohteil, Z Oberkante Rohteil (Taster)">${data.zero_point}</textarea></label></div></div>
    <div class="card"><h3>NC-Programme</h3>
      ${ncDocs.length ? html`<div class="chips">${ncDocs.map((n) => html`<label class="check chip" style="margin:0"><input type="checkbox" name="nc" value="${n.id}" data-name="${n.name}" ${selected.has(n.id) ? 'checked' : ''}> ${n.name} ${n.released_index ? html`<span class="badge idx">${n.released_index}</span>` : ''}</label>`)}</div>`
    : html`<div class="muted small">Keine NC-Programme in dieser Zuordnung vorhanden.</div>`}</div>
    <div class="card"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px"><h3 style="margin:0">Werkzeuge</h3>
      <div class="actions"><button type="button" class="btn sm" id="t-import" title="Liest T-Aufrufe und Kommentare aus den gewählten NC-Programmen">⇣ Aus NC-Programmen übernehmen</button><button type="button" class="btn sm" id="t-add">＋ Zeile</button></div></div>
      <table class="tbl edit-tbl"><thead><tr><th>Platz</th><th>T-Nr.</th><th>Werkzeug</th><th>Aufnahme</th><th>Länge</th><th>Radius</th><th>Bemerkung</th><th></th></tr></thead>
      <tbody id="tools">${(data.tools || []).map(toolRow)}</tbody></table></div>
    <div class="card"><div class="form-row"><label>Ablauf / Rüstschritte (ein Schritt pro Zeile)<textarea name="steps" rows="7">${(data.steps || []).join('\n')}</textarea></label>
      <label>Prüfmerkmale / Messen<textarea name="checks" rows="7" placeholder="z. B. Bohrung Ø20H7 – Messdorn, jedes 5. Teil">${data.checks}</textarea></label></div>
      <label>Hinweise<textarea name="notes">${data.notes}</textarea></label>
      <label>Änderungskommentar${d ? ' *' : ''}<input name="comment" ${d ? 'required' : ''} placeholder="${d ? 'Was wurde geändert?' : 'Ersterstellung'}"></label></div>
    </form>`);
  const tb = $('#tools');
  tb.addEventListener('click', (e) => { if (e.target.closest('[data-del]')) e.target.closest('tr').remove(); });
  $('#t-add').onclick = () => tb.insertAdjacentHTML('beforeend', toolRow({ pos: tb.children.length + 1 }).s);
  $('#t-import').onclick = async () => {
    const ids = $$('[name=nc]:checked').map((x) => Number(x.value));
    if (!ids.length) return toast('Bitte zuerst NC-Programme auswählen', true);
    const have = new Set($$('[name=tool]', tb).map((x) => x.value.trim()));
    let added = 0;
    for (const id of ids) {
      const nd = ncDocs.find((n) => n.id === id); const rid = nd.released_id || nd.latest_id;
      const rev = await GET('/api/revisions/' + rid).catch(() => null);
      if (!rev?.text_content) continue;
      for (const t of NC.extractTools(rev.text_content)) {
        if (have.has(t.tool)) continue; have.add(t.tool); added++;
        tb.insertAdjacentHTML('beforeend', toolRow({ pos: /^\d+$/.test(t.tool) ? t.tool : '', tool: t.tool, description: t.description, notes: t.speed ? 'S' + t.speed : '' }).s);
      }
    }
    toast(added ? `${added} Werkzeug(e) übernommen` : 'Keine neuen Werkzeuge gefunden');
  };
  $('#s-save').onclick = async () => {
    const form = $('#sf'); const f = Object.fromEntries(new FormData(form));
    if (!f.title.trim()) return toast('Bezeichnung fehlt', true);
    if (d && !f.comment.trim()) return toast('Bitte Änderungskommentar angeben', true);
    const sheet = {
      schema: 'spanwerk.setup/1', title: f.title.trim(), operation: f.operation, machine_id: f.machine_id ? Number(f.machine_id) : null,
      part_number: f.part_number, part_name: f.part_name, material: f.material, raw_part: f.raw_part, cycle_time: f.cycle_time,
      clamping: f.clamping, zero_point: f.zero_point,
      nc_programs: $$('[name=nc]:checked').map((x) => ({ id: Number(x.value), name: x.dataset.name })),
      tools: $$('tr', tb).map((tr) => Object.fromEntries($$('input', tr).map((i) => [i.name, i.value.trim()]))).filter((t) => t.tool || t.description),
      steps: f.steps.split('\n').map((x) => x.trim()).filter(Boolean), checks: f.checks, notes: f.notes,
    };
    const body = new Blob([JSON.stringify(sheet, null, 2)], { type: 'application/json' });
    try {
      let id;
      if (d) {
        await api('POST', `/api/documents/${d.id}/revisions?` + qs({ filename: 'ruestplan.json', comment: f.comment }), undefined, { raw: body, contentType: 'application/json' });
        if (sheet.title !== d.name || sheet.machine_id !== d.machine_id) await PUT('/api/documents/' + d.id, { name: sheet.title, machine_id: sheet.machine_id });
        id = d.id;
      } else {
        id = (await api('POST', '/api/documents?' + qs({ ...loc, type: 'setup', name: sheet.title, filename: 'ruestplan.json', machine_id: sheet.machine_id, comment: f.comment || 'Ersterstellung' }), undefined, { raw: body, contentType: 'application/json' })).id;
      }
      toast('Rüstplan gespeichert'); await loadTree(); go('#/doc/' + id);
    } catch (e) { fail(e); }
  };
}

// ================= Suche =================
async function viewSearch(q) {
  const term = q.get('q') || ''; $('#search-input').value = term;
  const r = await GET('/api/search?' + qs({ q: term }));
  const mark = (s) => { const i = s.toLowerCase().indexOf(term.toLowerCase()); return i < 0 ? esc(s) : esc(s.slice(0, i)) + '<b>' + esc(s.slice(i, i + term.length)) + '</b>' + esc(s.slice(i + term.length)); };
  const total = r.customers.length + r.projects.length + r.orders.length + r.documents.length + r.content.length;
  setMain(html`<div class="page-head"><div><h1>Suche: „${term}“</h1><div class="muted">${total} Treffer</div></div></div>
    ${r.orders.length ? html`<div class="card flush"><div class="card-head"><h2>Aufträge</h2></div><table class="tbl"><tbody>${r.orders.map((o) => html`<tr class="click" data-href="#/order/${o.id}"><td class="mono"><b>${o.number}</b></td><td>${o.part_name} <span class="mono small muted">${o.part_number}</span></td><td class="small">${o.customer_name} › ${o.project_name}</td><td><span class="badge ${o.status}">${ORDER_STATUS[o.status]}</span></td></tr>`)}</tbody></table></div>` : ''}
    ${r.documents.length ? html`<div class="card flush"><div class="card-head"><h2>Dokumente</h2></div>${docTable(r.documents, { showRel: shopMode() })}</div>` : ''}
    ${r.content.length ? html`<div class="card flush"><div class="card-head"><h2>Im Programminhalt</h2><span class="small muted">${shopMode() ? 'freigegebene Stände' : 'jeweils neueste Revision'}</span></div><table class="tbl"><tbody>
      ${r.content.map((c) => html`<tr><td style="width:30%"><div class="doc-name">${typeIco(c.type)}<div><a href="#/doc/${c.document_id}?rev=${c.revision_id}&q=${encodeURIComponent(term)}"><b>${c.name}</b></a><div class="small muted">V${c.version} · ${c.count} Zeile(n)</div></div></div></td>
        <td>${c.matches.map((m) => html`<div class="hit-line"><a class="muted" href="#/doc/${c.document_id}?rev=${c.revision_id}&line=${m.line}">${String(m.line).padStart(4, ' ')}</a>  ${raw(mark(m.text))}</div>`)}</td></tr>`)}</tbody></table></div>` : ''}
    ${r.customers.length || r.projects.length ? html`<div class="card flush"><div class="card-head"><h2>Kunden & Projekte</h2></div><table class="tbl"><tbody>
      ${r.customers.map((c) => html`<tr class="click" data-href="#/customer/${c.id}"><td>Kunde</td><td><b>${c.name}</b></td><td class="mono">${c.number}</td></tr>`)}
      ${r.projects.map((p) => html`<tr class="click" data-href="#/project/${p.id}"><td>Projekt</td><td><b>${p.name}</b> <span class="muted small">${p.customer_name}</span></td><td class="mono">${p.number}</td></tr>`)}</tbody></table></div>` : ''}
    ${!total ? html`<div class="card empty">Nichts gefunden. Tipp: Suche nach Teilenummer, Auftragsnummer, Dateiname oder NC-Inhalt wie „T12“, „G54“, „CYCL DEF 200“.</div>` : ''}`);
  bindRowLinks();
}

// ================= Maschinen =================
async function editMachine(m) {
  const ok = await modal({ title: m ? 'Maschine bearbeiten' : 'Neue Maschine',
    body: html`<div class="form-row"><label>Bezeichnung *<input name="name" required value="${m?.name}" placeholder="z. B. DMU 50 – Halle 1"></label>
      <label>Steuerung<input name="controller" value="${m?.controller}" list="ctrls" placeholder="z. B. Heidenhain TNC 640"></label></div>
      <datalist id="ctrls"><option>Heidenhain TNC 640</option><option>Heidenhain TNC 530</option><option>Siemens 840D sl</option><option>Siemens 828D</option><option>Fanuc 0i-F</option><option>Fanuc 31i</option><option>Mazatrol SmoothG</option><option>Haas NGC</option><option>Okuma OSP-P300</option></datalist>
      <label>Art<input name="kind" value="${m?.kind}" placeholder="z. B. 5-Achs-Fräsen, Drehen, Dreh-Fräs"></label>
      <label>Notizen (Arbeitsraum, Werkzeugplätze, Besonderheiten)<textarea name="notes">${m?.notes}</textarea></label>
      ${m ? html`<label class="check"><input type="checkbox" name="active" ${m.active ? 'checked' : ''}> aktiv</label>` : ''}`,
    onSubmit: (d) => (m ? PUT('/api/machines/' + m.id, { ...d, active: !!d.active }) : POST('/api/machines', d)) });
  if (ok) { await loadMachines(); route(); toast('Gespeichert'); }
}
async function viewMachines() {
  await loadMachines();
  setMain(html`<div class="page-head"><div><h1>Maschinen</h1><div class="muted">Maschinenpark und Steuerungen – Programme und Rüstpläne lassen sich Maschinen zuordnen.</div></div>
    <div class="actions">${isEditor() ? html`<button class="btn primary" id="m-add">＋ Maschine</button>` : ''}</div></div>
    <div class="card flush">${state.machines.length ? html`<table class="tbl"><thead><tr><th>Maschine</th><th>Steuerung</th><th>Art</th><th>Dokumente</th><th></th></tr></thead><tbody>
    ${state.machines.map((m) => html`<tr class="click" data-href="#/machine/${m.id}"><td><b>${m.name}</b>${m.active ? '' : html` <span class="badge obsolete">inaktiv</span>`}</td><td>${m.controller}</td><td>${m.kind}</td><td>${m.doc_count}</td>
      <td>${isEditor() ? html`<button class="btn sm" data-edit="${m.id}">Bearbeiten</button>` : ''}</td></tr>`)}</tbody></table>` : html`<div class="empty">Noch keine Maschinen angelegt.</div>`}</div>`);
  bindRowLinks();
  if (isEditor()) { $('#m-add').onclick = () => editMachine(); $$('[data-edit]').forEach((b) => (b.onclick = () => editMachine(state.machines.find((m) => m.id === Number(b.dataset.edit))))); }
}
async function viewMachine(q, id) {
  await loadMachines();
  const m = state.machines.find((x) => x.id === Number(id)); if (!m) throw new Error('Maschine nicht gefunden');
  const docs = await GET('/api/documents?' + qs({ machine_id: m.id, released: shopMode() ? 1 : '' }));
  setMain(html`<div class="page-head"><div><div class="crumbs"><a href="#/machines">Maschinen</a></div><h1>${m.name}</h1><div class="muted">${m.controller} ${m.kind ? '· ' + m.kind : ''}</div></div>
    <div class="actions">${isEditor() ? html`<button class="btn" id="m-edit">Bearbeiten</button>` : ''}</div></div>
    ${m.notes ? html`<div class="card" style="white-space:pre-wrap">${m.notes}</div>` : ''}
    <div class="card flush"><div class="card-head"><h2>Programme & Rüstpläne für diese Maschine</h2></div>${docs.length ? docTable(docs, { showRel: shopMode() }) : html`<div class="empty">Keine Dokumente</div>`}</div>`);
  bindRowLinks();
  if (isEditor()) $('#m-edit').onclick = () => editMachine(m);
}

// ================= Benutzer, Verlauf, Einstellungen =================
async function viewUsers() {
  const users = await GET('/api/users');
  const edit = async (u) => {
    const ok = await modal({ title: u ? 'Benutzer bearbeiten' : 'Neuer Benutzer',
      body: html`<div class="form-row"><label>Benutzername *<input name="username" required value="${u?.username}" ${u ? 'disabled' : ''}></label><label>Name *<input name="display_name" required value="${u?.display_name}"></label></div>
        <label>Rolle<select name="role">${Object.entries(ROLE).map(([k, l]) => html`<option value="${k}" ${(u?.role || 'programmer') === k ? 'selected' : ''}>${l}</option>`)}</select></label>
        <label>${u ? 'Neues Passwort (leer = unverändert)' : 'Passwort *'}<input name="password" type="password" ${u ? '' : 'required'}></label>
        ${u ? html`<label class="check"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> aktiv</label>` : ''}
        <div class="small muted"><b>Administrator:</b> alles inkl. Benutzer. <b>NC-Programmierer / AV:</b> Dokumente anlegen, ändern, prüfen, freigeben. <b>Maschinenbediener:</b> sieht nur freigegebene Stände, kann Rückmeldungen schreiben und Auftragsstatus setzen.</div>`,
      onSubmit: (d) => (u ? PUT('/api/users/' + u.id, { display_name: d.display_name, role: d.role, active: !!d.active, password: d.password || undefined }) : POST('/api/users', d)) });
    if (ok) { toast('Gespeichert'); route(); }
  };
  setMain(html`<div class="page-head"><h1>Benutzer</h1><div class="actions"><button class="btn primary" id="u-add">＋ Benutzer</button></div></div>
    <div class="card flush"><table class="tbl"><thead><tr><th>Name</th><th>Benutzername</th><th>Rolle</th><th>Status</th><th></th></tr></thead><tbody>
    ${users.map((u) => html`<tr><td><b>${u.display_name}</b></td><td class="mono">${u.username}</td><td>${ROLE[u.role]}</td><td>${u.active ? html`<span class="badge released">aktiv</span>` : html`<span class="badge obsolete">deaktiviert</span>`}</td>
      <td><button class="btn sm" data-u="${u.id}">Bearbeiten</button></td></tr>`)}</tbody></table></div>`);
  $('#u-add').onclick = () => edit();
  $$('[data-u]').forEach((b) => (b.onclick = () => edit(users.find((u) => u.id === Number(b.dataset.u)))));
}
async function viewAudit() {
  const rows = await GET('/api/audit?limit=500');
  setMain(html`<div class="page-head"><div><h1>Verlauf</h1><div class="muted">Lückenlose Nachverfolgung: wer hat wann was geändert, geprüft, freigegeben.</div></div>
    <input id="au-f" placeholder="Filtern …" style="width:260px"></div>
    <div class="card flush"><table class="tbl"><thead><tr><th>Zeit</th><th>Benutzer</th><th>Aktion</th><th>Dokument</th><th>Details</th></tr></thead><tbody id="au-b">
    ${rows.map((a) => html`<tr data-s="${[a.user_name, ACTION[a.action], a.document_name, a.details].join(' ').toLowerCase()}"><td class="nowrap small">${fmtDate(a.ts)}</td><td>${a.user_name}</td><td>${ACTION[a.action] || a.action}</td>
      <td>${a.document_id ? html`<a href="#/doc/${a.document_id}">${a.document_name}</a>` : ''}</td><td class="small">${a.details}</td></tr>`)}</tbody></table></div>`);
  $('#au-f').oninput = (e) => { const f = e.target.value.toLowerCase(); $$('#au-b tr').forEach((r) => r.classList.toggle('hidden', !!f && !r.dataset.s.includes(f))); };
}
async function viewSettings() {
  const s = state.settings;
  setMain(html`<div class="page-head"><h1>Einstellungen</h1></div>
    <form class="card" id="set-f" style="max-width:640px">
      <label>Firmenname (erscheint im Kopf und auf Rüstplänen)<input name="company" value="${s.company}"></label>
      <label class="check"><input type="checkbox" name="four_eyes" ${s.four_eyes === '1' ? 'checked' : ''}> Vier-Augen-Prinzip: Revisionen dürfen nicht vom Ersteller selbst freigegeben werden</label>
      <p class="small muted">Für Ein-Mann-Betriebe kann das Vier-Augen-Prinzip abgeschaltet werden – die Freigabe wird trotzdem protokolliert.</p>
      <button class="btn primary">Speichern</button></form>`);
  $('#set-f').onsubmit = async (e) => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    try { state.settings = await PUT('/api/settings', { company: f.company, four_eyes: !!f.four_eyes }); $('#company').textContent = state.settings.company ? '· ' + state.settings.company : ''; toast('Gespeichert'); } catch (err) { fail(err); }
  };
}

boot();
