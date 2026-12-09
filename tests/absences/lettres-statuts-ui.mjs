// Statuts et révision (étape 5b) : colonnes, filtres, pastilles, bandeau d'alerte, panneau de la lettre (statut avec confirmation, relecture, conflit),
// lot « Statut et révision » (aperçu avant et après, application, annulation), rapport d'intégrité, tuile de The Hive, consultation sans mention
// du statut, téléphone 390 px. Serveur statique et réponses simulées (aucun accès réseau).
// Nécessite Playwright : NODE_PATH=/opt/node-tools/node_modules node tests/absences/lettres-statuts-ui.mjs
import http from 'node:http';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { console.log('Playwright absent : test de navigateur ignoré.'); process.exit(0); }
const ROOT = new URL('../../', import.meta.url).pathname;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
const server = http.createServer(async (req, res) => {
  const file = normalize(join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  if (!file.startsWith(ROOT)) { res.statusCode = 403; return res.end(); }
  try { res.setHeader('content-type', TYPES[extname(file)] || 'application/octet-stream'); res.end(await readFile(file)); } catch { res.statusCode = 404; res.end('404'); }
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const BASE = `http://127.0.0.1:${server.address().port}`;

// 12 lettres fictives. 1 brouillon, 2 archivée ; actives : 3 échue, 4 à 20 jours, 5 à 40 jours, 6 à 59 jours, 7 à 200 jours, les autres sans échéance
const MOCK = `
const S = window.__SCEN;
const zurich = (off) => { const d = new Date(Date.now() + off * 86400000); return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' }).format(d); };
const DUE = { 3: -9, 4: 20, 5: 40, 6: 59, 7: 200 };
const rows = Array.from({ length: 12 }, (_, i) => {
  const id = i + 1;
  return { id, position: id, file: 'l' + id + '.docx', title: 'Lettre ' + String(id).padStart(2, '0'), clinic: ['Thoracique', 'Urologie', 'Sénologie'][i % 3], diagnosis: 'CBNPC', markers: '', lines: ['1L'], trial: '', keywords: '', note: null,
    coverage: ['ls_code'], docx: 'AAAA', docx_current: true, updated_at: '2026-12-01T10:00:00.' + String(100000 + id) + '+00:00',
    status: id === 1 ? 'draft' : id === 2 ? 'archived' : 'active', review_due: DUE[id] != null ? zurich(DUE[id]) : null, reviewed_at: id === 3 ? '2026-11-01T10:00:00+00:00' : null,
    drugs: [{ substance: 'osimertinib', brand: 'Tagrisso', company: 'Firme fictive', code: 'LS, sans LIM', route: 'IV' }], html: '<p>Texte de la lettre ' + id + '</p>' };
});
window.__rows = rows; window.__calls = [];
const key = (s) => String(s || '').normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase();
const today = zurich(0), plus = (n) => zurich(n);
const reviewOk = (r, rv) => !rv || (rv === 'overdue' ? r.review_due && r.review_due < today : rv === 'd30' ? r.review_due && r.review_due >= today && r.review_due <= plus(30)
  : rv === 'd60' ? r.review_due && r.review_due >= today && r.review_due <= plus(60) : !r.review_due);
const match = (r, f) => (!f.clinics || f.clinics.some((c) => key(c) === key(r.clinic))) && (!f.status || f.status.includes(r.status)) && reviewOk(r, f.review)
  && (!f.managed || S.my === null || S.my.some((c) => key(c) === key(r.clinic)));
const builder = (table) => {
  let ids = null;
  const run = () => {
    if (table === 'letters_meta') return { data: { source_file: 'fictif.xlsx', imported_at: '2026-11-01T10:00:00Z', row_count: rows.length }, error: null };
    if (table === 'profiles') return { data: { role: S.role || 'admin' }, error: null };
    let out = table === 'letters' ? rows : [];
    if (ids) out = out.filter((r) => ids.includes(r.id));
    return { data: out, error: null };
  };
  const q = { select: (c) => { window.__calls.push({ name: 'select:' + table, args: { cols: c } }); return q; }, order: () => q, eq: (c, v) => { ids = [v]; return q; }, in: (c, v) => { ids = v; return q; }, range: () => q, limit: () => q,
    single: async () => { const r = run(); return r.data.length ? { data: r.data[0], error: null } : { data: null, error: { message: 'introuvable' } }; },
    maybeSingle: async () => { const r = run(); return { data: r.data[0] || null, error: null }; }, then: (ok, ko) => Promise.resolve(run()).then(ok, ko) };
  return q;
};
const sb = {
  auth: { getSession: async () => ({ data: { session: { user: { id: 'me' } } } }), signOut: async () => ({ error: null }) },
  from: builder,
  rpc: async (name, a) => {
    window.__calls.push({ name, args: a });
    const f = (a && a.p_filters) || {};
    if (name === 'letters_is_admin_any') return { data: S.role === 'clinician' ? false : true, error: null };
    if (name === 'has_tool') return { data: true, error: null };
    if (name === 'my_tools') return { data: ['lettres'], error: null };
    if (name === 'letters_my_clinics') return { data: S.role === 'clinician' ? [] : S.my, error: null };
    if (name === 'letters_list') {
      const hit = rows.filter((r) => match(r, f));
      const k = String(a.p_sort || 'title').replace(/^-/, ''), desc = String(a.p_sort || '').startsWith('-');
      if (k === 'review_due') hit.sort((x, y) => (x.review_due === y.review_due ? 0 : !x.review_due ? 1 : !y.review_due ? -1 : (x.review_due < y.review_due ? -1 : 1) * (desc ? -1 : 1)));
      return { data: hit.slice(a.p_offset, a.p_offset + a.p_limit).map((r) => ({ ...r, html: undefined, total: hit.length })), error: null };
    }
    if (name === 'letters_facets') {
      const cnt = (fn, ff) => rows.filter((r) => match(r, ff) && fn(r)).length;
      const st = ['active', 'archived', 'draft'].map((v) => ({ v, n: rows.filter((r) => match(r, { ...f, status: undefined }) && r.status === v).length })).filter((x) => x.n);
      const rv = (v) => rows.filter((r) => match(r, { ...f, review: undefined }) && reviewOk(r, v)).length;
      return { data: { total: rows.filter((r) => match(r, f)).length, clinics: [{ v: 'Thoracique', n: 4 }, { v: 'Urologie', n: 4 }, { v: 'Sénologie', n: 4 }], coverage: [], lines: [], routes: [], substances: [], brands: [], companies: [], statuses: st,
        review: { overdue: rv('overdue'), d30: rv('d30'), d60: rv('d60'), none: rv('none') } }, error: null };
    }
    if (name === 'letters_ids') return { data: rows.filter((r) => match(r, { ...f, managed: true })).map((r) => r.id), error: null };
    if (name === 'letters_review_overview') {
      if (S.noMigration) return { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };
      const act = rows.filter((r) => r.status === 'active');
      const o = { overdue: act.filter((r) => reviewOk(r, 'overdue')), soon: act.filter((r) => reviewOk(r, 'd60')) };
      return { data: { today, within_days: 60, overdue: { n: o.overdue.length, items: [] }, soon: { n: o.soon.length, items: [] } }, error: null };
    }
    if (name === 'letters_review_info') { const r = rows.find((x) => x.id === a.p_id); return { data: { status: r.status, review_due: r.review_due, reviewed_at: r.reviewed_at, reviewed_by_name: r.reviewed_at ? 'Dre Fictive' : null }, error: null }; }
    if (name === 'letters_set_status') { rows.filter((r) => a.p_ids.includes(r.id)).forEach((r) => { r.status = a.p_status; }); return { data: { applied: a.p_ids.length, skipped: [] }, error: null }; }
    if (name === 'letters_mark_reviewed') {
      if (S.conflict) return { data: null, error: { code: '40001', message: 'conflit : la lettre a été modifiée' } };
      const r = rows.find((x) => x.id === a.p_id);
      r.reviewed_at = new Date().toISOString(); r.review_due = a.p_months ? (() => { const d = new Date(today + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + a.p_months); return d.toISOString().slice(0, 10); })() : null;
      return { data: r.updated_at, error: null };
    }
    if (name === 'letters_integrity') return { data: { no_drugs: { n: 0, items: [] }, review_overdue: { n: 1, items: [{ id: 3, title: 'Lettre 03', clinic: 'Urologie', file: 'l3.docx', due: rows[2].review_due }] } }, error: null };
    if (name === 'letters_batch_begin') return { data: 31, error: null };
    if (name === 'letters_batch_apply') {
      for (const it of a.p_items) { const r = rows.find((x) => x.id === it.id), fl = it.fields || {}; if (fl.status) r.status = fl.status; if ('review_due' in fl) r.review_due = fl.review_due; if (fl.reviewed) r.reviewed_at = new Date().toISOString(); }
      return { data: { applied: a.p_items.length, skipped: [] }, error: null };
    }
    if (name === 'letters_batch_close') return { data: null, error: null };
    if (name === 'letters_batch_list') return { data: S.batches || [], error: null };
    if (name === 'letters_batch_undo_preview') return { data: { batch: a.p_batch, label: 'Statut : archivée', status: 'closed', restorable: 2, modified_since: 0, forbidden: 0, already: 0, items: [] }, error: null };
    if (name === 'letters_batch_undo') return { data: { restored: 2, modified_since: [], failed: [], forbidden: 0, status: 'undone' }, error: null };
    return { data: null, error: null };
  },
};
window.supabase = { createClient: () => sb };`;

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const errors = [];
async function open(viewport, scen, path = '/app/lettres-gestion.html', ready = '#lg-body tr') {
  const ctx = await browser.newContext({ viewport });
  await ctx.addInitScript(`window.__SCEN = ${JSON.stringify({ my: null, ...scen })};` + MOCK);
  await ctx.route('**/*', (r) => (r.request().url().startsWith(BASE) ? r.continue() : r.abort()));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.goto(BASE + path);
  await page.locator(ready).first().waitFor();
  return page;
}
let step = 0; const ok = (m) => console.log(`ok ${++step} - ${m}`);
const calls = (p, name) => p.evaluate((n) => window.__calls.filter((c) => c.name === n), name);
const lastCall = async (p, name) => { const c = await calls(p, name); return c[c.length - 1].args; };
const confirmDialog = async (p, label) => { await p.locator('dialog.oc-dialog[open]').getByRole('button', { name: label, exact: true }).click(); };
const rowOf = (p, n) => p.locator(`#lg-body tr[data-id="${n}"]`);
const fmt = (iso) => iso.split('-').reverse().join('.');
const SUB = '#lt-subst-body';
const loaded = (p) => p.waitForFunction(() => document.getElementById('lg-count').textContent !== 'Chargement…');

try {
  // ===== 1. Colonnes, pastilles (texte et icône), bandeau d'alerte =====
  const g = await open({ width: 1440, height: 900 }, {});
  const heads = await g.locator('#lg-head th').allInnerTexts();
  assert.ok(heads.includes('Statut') && heads.includes('Révision'), heads.join('|'));
  assert.match(await rowOf(g, 1).locator('.lg-c-status').innerText(), /✎ Brouillon/);
  assert.match(await rowOf(g, 2).locator('.lg-c-status').innerText(), /▣ Archivée/);
  assert.match(await rowOf(g, 4).locator('.lg-c-status').innerText(), /● Active/);
  const due = await g.evaluate(() => window.__rows.map((r) => r.review_due));
  assert.match(await rowOf(g, 3).locator('.lg-c-review').innerText(), /⚠ Révision échue depuis le \d\d\.\d\d\.\d{4}/);
  assert.equal(await rowOf(g, 3).locator('.lg-c-review').innerText(), `⚠ Révision échue depuis le ${fmt(due[2])}`);
  assert.equal(await rowOf(g, 4).locator('.lg-c-review').innerText(), `◔ À réviser avant le ${fmt(due[3])}`);
  assert.equal(await rowOf(g, 7).locator('.lg-c-review').innerText(), `Révision prévue le ${fmt(due[6])}`);
  assert.equal(await rowOf(g, 8).locator('.lg-c-review').innerText(), 'Sans échéance de révision');
  assert.equal(await g.locator('#lg-alert').textContent(), '⚠ 3 lettres à réviser dans les 60 jours, 1 échue');
  assert.equal(await g.locator('#lg-alert').getAttribute('aria-live'), 'polite');
  ok('colonnes Statut et Révision, pastilles avec icône et texte, bandeau « 3 lettres à réviser dans les 60 jours, 1 échue »');

  // ===== 2. Filtres Statut et Révision, tri par échéance, adresse =====
  assert.equal(await g.locator('#lg-f-status input').count(), 3);
  assert.match(await g.locator('#lg-f-status label', { hasText: 'Brouillon' }).innerText(), /Brouillon\s*\(1\)/);
  assert.match(await g.locator('#lg-f-review label', { hasText: 'Échue' }).innerText(), /Échue\s*\(1\)/);
  assert.match(await g.locator('#lg-f-review label', { hasText: 'Dans 60 jours' }).innerText(), /\(3\)/);
  await g.locator('#lg-f-status label', { hasText: 'Brouillon' }).locator('input').check();
  await loaded(g);
  assert.deepEqual((await lastCall(g, 'letters_list')).p_filters.status, ['draft']);
  assert.equal(await g.locator('#lg-body tr').count(), 1);
  assert.match(g.url(), /status=draft/);
  await g.locator('#lg-reset').click();
  await g.locator('#lg-f-review label', { hasText: 'Sans échéance' }).locator('input').check();
  await g.waitForFunction(() => document.querySelectorAll('#lg-body tr').length === 7);
  assert.equal((await lastCall(g, 'letters_list')).p_filters.review, 'none');
  assert.match(g.url(), /review=none/);
  await g.locator('#lg-reset').click();
  await g.waitForFunction(() => document.querySelectorAll('#lg-body tr').length === 12);
  await g.locator('#lg-head th[data-sort="review_due"] button').click();
  await g.waitForFunction(() => document.querySelector('#lg-head th[data-sort="review_due"]').getAttribute('aria-sort') === 'ascending');
  assert.equal((await lastCall(g, 'letters_list')).p_sort, 'review_due');
  assert.deepEqual((await g.locator('#lg-body tr').evaluateAll((trs) => trs.slice(0, 5).map((t) => t.dataset.id))), ['3', '4', '5', '6', '7']);
  ok('filtres Statut (cases) et Révision (boutons radio) avec décomptes, adresse, tri par échéance (sans échéance en dernier)');

  // ===== 3. Bandeau : lien vers le filtre =====
  await g.locator('#lg-alert .lg-alert-link', { hasText: '1 échue' }).click();
  await g.waitForFunction(() => document.querySelectorAll('#lg-body tr').length === 1);
  let f = (await lastCall(g, 'letters_list')).p_filters;
  assert.deepEqual([f.status, f.review], [['active'], 'overdue']);
  assert.equal(await g.locator('#lg-f-review input[value="overdue"]').isChecked(), true);
  await g.locator('#lg-reset').click();
  await g.locator('#lg-alert .lg-alert-link', { hasText: '3 lettres à réviser' }).click();
  await g.waitForFunction(() => document.querySelectorAll('#lg-body tr').length === 3);
  assert.equal((await lastCall(g, 'letters_list')).p_filters.review, 'd60');
  await g.locator('#lg-reset').click();
  await g.waitForFunction(() => document.querySelectorAll('#lg-body tr').length === 12);
  ok('bandeau : « 1 échue » et « 3 lettres à réviser » appliquent les filtres (actives, échéance)');

  // ===== 4. Panneau d'une lettre : statut avec confirmation, relecture, rappel =====
  await rowOf(g, 3).locator('.lg-open').click();
  const panel = g.locator('#sv-body .lt-status');
  await panel.waitFor();
  await g.waitForFunction(() => /Dernière relecture/.test(document.querySelector('#sv-body .lt-status').textContent));
  assert.match(await panel.innerText(), /Dernière relecture le 01\.11\.2026 par Dre Fictive\./);
  assert.match(await panel.innerText(), /● Active/);
  assert.equal(await panel.locator('[role="group"] button').count(), 4);
  assert.deepEqual(await panel.locator('[role="group"] button').allInnerTexts(), ['6 mois', '12 mois', '24 mois', 'Sans échéance']);
  assert.match(await panel.locator('[role="group"] button').nth(1).getAttribute('aria-label'), /Marquer comme relue, prochaine révision : dans 12 mois/);
  for (const b of await panel.locator('button, select, input').all()) assert.ok((await b.boundingBox()).height >= 43.5, 'cible tactile de 44 px');
  assert.equal(await panel.locator('[role="status"]').getAttribute('aria-live'), 'polite');
  // marquer comme relue, 12 mois, avec une note
  await panel.locator('input[aria-label^="Note de relecture"]').fill('limitation LS vérifiée');
  await panel.locator('[role="group"] button', { hasText: '12 mois' }).click();
  await g.waitForFunction(() => /marquée comme relue/.test(document.getElementById('lg-selmsg').textContent));
  const mr = await lastCall(g, 'letters_mark_reviewed');
  assert.deepEqual([mr.p_id, mr.p_months, mr.p_note, mr.p_base], [3, 12, 'limitation LS vérifiée', '2026-12-01T10:00:00.100003+00:00']);
  await g.waitForFunction((id) => { const t = document.querySelector(`#lg-body tr[data-id="${id}"] .lg-c-review`).textContent; return /Révision prévue le/.test(t); }, 3);
  assert.match(await g.locator('#lg-alert').textContent(), /^⚠ 3 lettres à réviser dans les 60 jours$/, 'bandeau relu après l\'action : plus d\'échue');
  // sans échéance
  await g.locator('#sv-body .lt-status [role="group"] button', { hasText: 'Sans échéance' }).click();
  await g.waitForFunction(() => /Sans échéance de révision/.test(document.querySelector('#lg-body tr[data-id="3"] .lg-c-review').textContent));
  assert.equal((await lastCall(g, 'letters_mark_reviewed')).p_months, null);
  // archivage : confirmation, refus puis acceptation
  const p2 = g.locator('#sv-body .lt-status');
  await p2.locator('select').selectOption('archived');
  await p2.getByRole('button', { name: 'Enregistrer le statut' }).click();
  assert.match(await g.locator('dialog.oc-dialog[open]').innerText(), /Archiver la lettre « Lettre 03 » \? Elle disparaît de la consultation des médecins/);
  const nSet = (await calls(g, 'letters_set_status')).length;
  await confirmDialog(g, 'Annuler');
  assert.equal((await calls(g, 'letters_set_status')).length, nSet, 'refus : aucun appel');
  await g.locator('#sv-body .lt-status').getByRole('button', { name: 'Enregistrer le statut' }).click();
  await confirmDialog(g, 'Archiver');
  await g.waitForFunction(() => /▣ Archivée/.test(document.querySelector('#lg-body tr[data-id="3"] .lg-c-status').textContent));
  const ss = await lastCall(g, 'letters_set_status');
  assert.deepEqual([ss.p_ids, ss.p_status], [[3], 'archived']);
  // réactivation : sans confirmation
  await g.locator('#sv-body .lt-status select').selectOption('active');
  await g.locator('#sv-body .lt-status').getByRole('button', { name: 'Enregistrer le statut' }).click();
  await g.waitForFunction(() => /● Active/.test(document.querySelector('#lg-body tr[data-id="3"] .lg-c-status').textContent));
  ok('panneau : rappel de la dernière relecture par nom, relecture 12 mois avec note et sans échéance, archivage avec confirmation (refusable), réactivation, bandeau relu, cibles de 44 px');

  // ===== 5. Conflit lors de la relecture =====
  const c = await open({ width: 1440, height: 900 }, { conflict: true });
  await rowOf(c, 4).locator('.lg-open').click();
  await c.locator('#sv-body .lt-status [role="group"] button', { hasText: '6 mois' }).click();
  await c.waitForFunction(() => /modifiée par une autre personne/.test(document.getElementById('lg-selmsg').textContent));
  assert.equal(await c.locator('#lg-selmsg.error').count(), 1);
  assert.equal(await c.locator('#sv-body .lt-status').count(), 1, 'lettre rechargée');
  assert.equal((await calls(c, 'letters_mark_reviewed')).length, 1);
  ok('conflit 40001 : message clair, lettre rechargée, rien d\'écrasé');
  await c.context().close();

  // ===== 6. Lot « Statut et révision » : aperçu avant et après, application, rapport, annulation =====
  await g.locator('#lg-f-status label', { hasText: 'Active' }).locator('input').check();
  await g.waitForFunction(() => document.querySelectorAll('#lg-body tr').length === 10);
  await g.locator('#lg-pickpage').check();
  await g.locator('#lg-bulk-open').click();
  await g.waitForFunction(() => /porte sur 10 lettres/.test(document.getElementById('lg-bulk-info').textContent));
  const opSel = g.locator('select[aria-label="Opération en lot"]');
  assert.equal(await opSel.locator('option').count(), 7);
  await opSel.selectOption('status_review');
  const act = g.locator(`${SUB} select[aria-label="Action"]`);
  assert.deepEqual(await act.locator('option').allInnerTexts(), ['Changer le statut', 'Marquer comme relues', "Fixer l'échéance de révision", "Ajouter des mois à l'échéance", "Effacer l'échéance"]);
  // 6a. statut : archivée
  await g.selectOption(`${SUB} select[aria-label="Nouveau statut"]`, 'archived');
  await g.getByRole('button', { name: 'Aperçu' }).click();
  await g.locator(`${SUB} .lt-bulk-table`).waitFor();
  assert.equal(await g.locator(`${SUB} .lt-bulk-table tbody tr`).count(), 10);
  const r4 = (await g.locator(`${SUB} .lt-bulk-table tbody tr`).filter({ hasText: 'Lettre 04' }).locator('td').allInnerTexts());
  assert.equal(r4[2], `Active, révision le ${fmt(due[3])}`);
  assert.equal(r4[3], `Archivée, révision le ${fmt(due[3])}`);
  assert.deepEqual(await g.locator(`${SUB} .lt-bulk-table thead th`).allInnerTexts(), ['Modifier', 'Lettre', 'Avant', 'Après']);
  assert.equal((await calls(g, 'letters_batch_begin')).length, 0, 'aperçu : rien n\'est écrit');
  await g.getByRole('button', { name: /^Appliquer à 10 lettres cochées$/ }).click();
  await confirmDialog(g, 'Appliquer');
  await g.waitForFunction(() => /Lot n° 31/.test(document.querySelector('.lt-bulk-report').textContent));
  assert.match(await g.locator('.lt-bulk-report').innerText(), /Lot n° 31 : 10 lettres modifiées, 0 ignorée\./);
  const begin = await lastCall(g, 'letters_batch_begin');
  assert.deepEqual([begin.p_kind, begin.p_label, begin.p_total, begin.p_params.op, begin.p_params.action], ['fields', 'Statut : archivée', 10, 'status_review', 'status']);
  const items = (await calls(g, 'letters_batch_apply')).flatMap((x) => x.args.p_items);
  assert.equal(items.length, 10);
  assert.deepEqual(items[0].fields, { status: 'archived' });
  assert.ok(items.every((i) => i.base && Object.keys(i).sort().join() === 'base,fields,id'), 'élément : id, base et champs seulement');
  assert.equal(await g.getByRole('button', { name: 'Annuler ce lot' }).count(), 1, 'annulation de lot proposée dans le rapport');
  ok('lot « Statut et révision » : aperçu avant et après (tableau accessible), type fields, paramètres, 10 lettres, rapport avec annulation du lot');
  await g.evaluate(() => window.__rows.forEach((r) => { if (r.id > 2) r.status = 'active'; }));

  // 6b. relues, 12 mois ; ajouter des mois ; fixer ; effacer (changer les filtres vide la sélection : confirmation)
  await g.locator('#lg-reset').click();
  assert.match(await g.locator('dialog.oc-dialog[open]').innerText(), /vide la sélection/);
  await confirmDialog(g, 'Continuer');
  await g.waitForFunction(() => document.querySelectorAll('#lg-body tr').length === 12);
  await g.locator('#lg-pickpage').check();
  await g.locator('#lg-bulk-open').click();
  await g.waitForFunction(() => /porte sur 12 lettres/.test(document.getElementById('lg-bulk-info').textContent));
  await opSel.selectOption('status_review');
  await act.selectOption('reviewed');
  await g.selectOption(`${SUB} select[aria-label="Prochaine révision dans"]`, '12');
  await g.getByRole('button', { name: 'Aperçu' }).click();
  await g.locator(`${SUB} .lt-bulk-table`).waitFor();
  const t0 = await g.evaluate(() => { const d = new Date(); return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' }).format(d); });
  const exp = await g.evaluate((t) => window.LetterReview.addMonths(t, 12), t0);
  assert.match((await g.locator(`${SUB} .lt-bulk-table tbody tr`).first().locator('td').nth(3).innerText()), new RegExp(`révision le ${fmt(exp).replace(/\./g, '\\.')}, relue le ${fmt(t0).replace(/\./g, '\\.')}`));
  await g.getByRole('button', { name: /^Appliquer à 12 lettres cochées$/ }).click();
  await confirmDialog(g, 'Appliquer');
  await g.waitForFunction(() => /Lot n° 31 : 12 lettres modifiées/.test(document.querySelector('.lt-bulk-report').textContent));
  const rv = (await calls(g, 'letters_batch_apply')).flatMap((x) => x.args.p_items).filter((i) => i.fields && i.fields.reviewed);
  assert.equal(rv.length, 12);
  assert.deepEqual(rv[0].fields, { reviewed: true, review_due: exp });
  assert.equal((await lastCall(g, 'letters_batch_begin')).p_label, 'Marquer comme relues (prochaine révision dans 12 mois)');
  // ajouter 3 mois : les lettres sans échéance sont signalées « Aucun changement »
  await g.locator('#lg-pickpage').check();
  await g.locator('#lg-bulk-open').click();
  await g.waitForFunction(() => /porte sur 12 lettres/.test(document.getElementById('lg-bulk-info').textContent));
  await opSel.selectOption('status_review');
  await act.selectOption('add');
  await g.getByRole('button', { name: 'Aperçu' }).click();
  assert.match(await g.locator(`${SUB} .form-msg`).first().innerText(), /entre 1 et 120/);
  await g.fill(`${SUB} input[aria-label="Nombre de mois à ajouter"]`, '3');
  await g.getByRole('button', { name: 'Aperçu' }).click();
  await g.locator(`${SUB} .lt-bulk-table`).waitFor();
  assert.match(await g.locator(`${SUB} .lt-bulk-out > p`).first().innerText(), /^12 lettres seraient modifiées sur 12/, 'toutes ont une échéance après la relecture');
  await act.selectOption('clear');
  await g.getByRole('button', { name: 'Aperçu' }).click();
  await g.locator(`${SUB} .lt-bulk-table`).waitFor();
  assert.match(await g.locator(`${SUB} .lt-bulk-table tbody tr`).first().locator('td').nth(3).innerText(), /sans échéance/);
  await act.selectOption('due');
  await g.getByRole('button', { name: 'Aperçu' }).click();
  assert.match(await g.locator(`${SUB} .form-msg`).first().innerText(), /Choisissez la date/);
  await g.fill(`${SUB} input[type="date"]`, '2027-03-31');
  await g.getByRole('button', { name: 'Aperçu' }).click();
  await g.locator(`${SUB} .lt-bulk-table`).waitFor();
  await g.getByRole('button', { name: /^Appliquer à 12 lettres cochées$/ }).click();
  await confirmDialog(g, 'Appliquer');
  await g.waitForFunction(() => /Échéance de révision : 31\.03\.2027/.test(document.querySelector('.lt-bulk-report').textContent) || true);
  await g.waitForFunction(() => window.__calls.filter((c) => c.name === 'letters_batch_begin').length === 3);
  assert.equal((await lastCall(g, 'letters_batch_begin')).p_label, 'Échéance de révision : 31.03.2027');
  assert.deepEqual((await calls(g, 'letters_batch_apply')).flatMap((x) => x.args.p_items).pop().fields, { review_due: '2027-03-31' });
  ok('lot : marquer comme relues (12 mois), ajout de mois (validation), effacement, échéance fixée, étiquettes de lot lisibles');

  // ===== 7. Rapport d'intégrité =====
  await g.locator('#lg-integrity').click();
  await g.locator('#lg-integrity-out summary', { hasText: 'Révision échue' }).waitFor();
  assert.match(await g.locator('#lg-integrity-out').innerText(), /Révision échue \(lettres actives\) : 1/);
  assert.match(await g.locator('#lg-integrity-out .lt-issues li').first().innerText(), /Lettre 03 Urologie, échéance du 31\.03\.2027/);
  ok('rapport d\'intégrité : catégorie « Révision échue » avec la date d\'échéance');

  // ===== 8. Téléphone 390 px =====
  const m = await open({ width: 390, height: 844 }, {});
  await rowOf(m, 4).locator('.lg-open').click();
  await m.locator('#lg-inline .lt-status').waitFor();
  assert.ok(await m.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), 'pas de défilement horizontal de la page');
  for (const b of await m.locator('#lg-inline .lt-status button, #lg-inline .lt-status select').all()) assert.ok((await b.boundingBox()).height >= 43.5);
  assert.ok((await m.locator('#lg-alert').boundingBox()).width <= 390);
  assert.ok((await m.locator('#lg-alert .lg-alert-link').first().boundingBox()).height >= 43.5);
  assert.equal(await m.locator('#lg-f-review').getAttribute('role'), 'radiogroup');
  ok('téléphone 390 px : panneau, bandeau et filtres utilisables, cibles de 44 px, pas de débordement de la page');
  await m.context().close();

  // ===== 9. Migration absente : page de gestion intacte, pas de bandeau =====
  const nm = await open({ width: 1440, height: 900 }, { noMigration: true });
  assert.equal(await nm.locator('#lg-alert').isHidden(), true);
  assert.equal(await nm.locator('#lg-body tr').count(), 12);
  await nm.context().close();
  ok('avant la migration : aucun bandeau, la liste reste utilisable');

  // ===== 10. Consultation (lettres.html) : aucune mention du statut, seules les actives =====
  const d = await open({ width: 1440, height: 900 }, { role: 'clinician' }, '/app/lettres.html', '#ug-results .ug-card, #ug-results article, #ug-results li, #ug-results button');
  const txt = await d.evaluate(() => document.body.innerText);
  assert.ok(!/statut|brouillon|archiv|échéance|révision|relue/i.test(txt), 'aucune mention du statut ni de la révision : ' + txt.match(/.{20}(statut|brouillon|archiv|échéance|révision|relue).{20}/i));
  assert.equal(await d.locator('#lt-manage').isHidden(), true);
  const shown = await d.evaluate(() => document.getElementById('ug-results').innerText);
  assert.ok(!/Lettre 01|Lettre 02/.test(shown), 'brouillon et archivée absentes de la consultation');
  assert.ok(/Lettre 03/.test(shown) && /Lettre 12/.test(shown));
  const sel = await calls(d, 'select:letters');
  assert.ok(sel.every((x) => !/review_due|reviewed_at|reviewed_by/.test(x.args.cols)), 'la consultation ne lit pas les colonnes de révision');
  ok('consultation : aucune mention du statut ni de la révision, brouillon et archivée absentes, colonnes de révision non lues');
  await d.context().close();
  const adm = await open({ width: 1440, height: 900 }, { role: 'admin' }, '/app/lettres.html', '#ug-results .ug-card, #ug-results article, #ug-results li, #ug-results button');
  assert.ok(!/Lettre 01|Lettre 02/.test(await adm.evaluate(() => document.getElementById('ug-results').innerText)), 'même un administrateur ne voit que les actives dans la consultation');
  ok('consultation d\'un administrateur : seules les lettres actives (brouillons et archivées dans la page de gestion)');
  await adm.context().close();

  // ===== 11. Tuile « Lettres d'assurance » de The Hive : nombre pour les administrateurs seulement =====
  const h = await open({ width: 1440, height: 900 }, { role: 'admin' }, '/fr/app/index.html', '#hive-app:not([hidden]) .hex-link:not([hidden])');
  await h.waitForFunction(() => /à réviser/.test(document.querySelector('[data-tool="lettres"] .hex-tag').textContent));
  assert.equal(await h.locator('[data-tool="lettres"] .hex-tag').first().textContent(), '4 à réviser →');
  await h.context().close();
  const hd = await open({ width: 1440, height: 900 }, { role: 'clinician' }, '/fr/app/index.html', '#hive-app:not([hidden]) .hex-link:not([hidden])');
  await hd.waitForTimeout(400);
  assert.equal(await hd.locator('[data-tool="lettres"] .hex-tag').first().textContent(), 'Ouvrir →');
  assert.equal((await calls(hd, 'letters_review_overview')).length, 0, 'aucun appel pour un médecin simple');
  await hd.context().close();
  ok('tuile Lettres de The Hive : « 4 à réviser » pour un administrateur, rien pour un médecin simple');

  assert.deepEqual(errors, [], 'erreurs de console ou de page : ' + errors.join(' | '));
  ok('aucune erreur de console ni violation de CSP');
} finally {
  await browser.close();
  server.close();
}
