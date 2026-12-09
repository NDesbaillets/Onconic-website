// Opérations en lot de la page de gestion (étape 4) : cinq opérations (aperçu, application par paquets, rapport), progression, aperçu invalidé par un
// changement de paramètre, conflit, échec réseau avec reprise, historique des lots, annulation, administrateur par clinique, téléphone, migration absente.
// Serveur statique et réponses simulées (aucun accès réseau). Nécessite Playwright : node tests/absences/lettres-lots-ui.mjs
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

// 60 lettres fictives : pembrolizumab (Keytruda) une sur quatre, sinon osimertinib (Tagrisso) ; clinique Thoracique, Urologie ou Sénologie
const MOCK = `
const S = window.__SCEN;
const rows = Array.from({ length: S.n }, (_, i) => {
  const id = i + 1, keytruda = i % 4 === 0, substance = keytruda ? 'pembrolizumab' : 'osimertinib', code = i % 2 ? '21251.01' : 'LS, sans LIM';
  return { id, position: id, file: 'l' + id + '.docx', title: 'Lettre ' + String(id).padStart(3, '0') + ' ' + substance, clinic: ['Thoracique', 'Urologie', 'Sénologie'][i % 3],
    diagnosis: 'CBNPC', markers: '', lines: ['1L'], trial: 'ESSAI ' + id, keywords: 'alpha ; beta', note: i % 5 === 0 ? 'Remarque ' + id : null, coverage: ['ls_code'], docx: S.noDocx ? null : 'AAAA', updated_at: '2026-12-01T10:00:00.' + String(100000 + id) + '+00:00',
    drugs: [{ substance, brand: keytruda ? 'Keytruda' : 'Tagrisso', company: 'Firme fictive', code, route: 'IV' }],
    html: '<table><tr><th>Substance</th><th>Nom commercial</th><th>Code d’indication</th></tr><tr><td><p>' + substance + '</p></td><td><p>' + (keytruda ? 'Keytruda' : 'Tagrisso') + '</p><p>Firme fictive</p></td><td><p>' + code + '</p></td></tr></table><p>Texte de la lettre ' + id + ' : le keytruda reste en première ligne.</p>' };
});
window.__rows = rows; window.__calls = []; let applyCalls = 0;
const key = (s) => String(s || '').normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase();
const match = (r, f) => (!f.clinics || f.clinics.some((c) => key(c) === key(r.clinic))) && (!f.managed || S.my === null || S.my.some((c) => key(c) === key(r.clinic)));
const builder = (table) => {
  let ids = null;
  const run = () => {
    if (table === 'letters_meta') return { data: { source_file: 'fictif.xlsx', imported_at: '2026-11-01T10:00:00Z', row_count: rows.length }, error: null };
    if (table === 'profiles') return { data: { role: 'admin' }, error: null };
    let out = table === 'letters' ? rows : [];
    if (ids) out = out.filter((r) => ids.includes(r.id));
    return { data: out, error: null };
  };
  const q = { select: () => q, order: () => q, eq: (c, v) => { ids = [v]; return q; }, in: (c, v) => { ids = v; return q; }, range: () => q, limit: () => q,
    single: async () => { const r = run(); return r.data.length ? { data: r.data[0], error: null } : { data: null, error: { message: 'introuvable' } }; },
    maybeSingle: async () => { const r = run(); return { data: r.data[0] || null, error: null }; }, then: (ok, ko) => Promise.resolve(run()).then(ok, ko) };
  return q;
};
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const sb = {
  auth: { getSession: async () => ({ data: { session: { user: { id: 'me' } } } }), signOut: async () => ({ error: null }) },
  from: builder,
  rpc: async (name, a) => {
    window.__calls.push({ name, args: a });
    const f = (a && a.p_filters) || {};
    if (name === 'letters_is_admin_any') return { data: true, error: null };
    if (name === 'letters_my_clinics') return { data: S.my, error: null };
    if (name === 'letters_list') { const hit = rows.filter((r) => match(r, f)); return { data: hit.slice(a.p_offset, a.p_offset + a.p_limit).map((r) => ({ ...r, html: undefined, total: hit.length })), error: null }; }
    if (name === 'letters_facets') return { data: { total: rows.length, clinics: [{ v: 'Thoracique', n: 20 }, { v: 'Urologie', n: 20 }, { v: 'Sénologie', n: 20 }].concat(S.extraClinic ? [{ v: S.extraClinic, n: 1 }] : []), coverage: [], lines: [], routes: [], substances: [], brands: [], companies: [] }, error: null };
    if (name === 'letters_ids') return { data: rows.filter((r) => match(r, { ...f, managed: true })).map((r) => r.id), error: null };
    if (name === 'letters_integrity') return { data: { no_drugs: { n: 0, items: [] }, batch_open: { n: 1, items: [{ id: 31, title: 'Lot interrompu fictif', clinic: 'thoracique', file: '2026-12-09T08:00:00Z' }] } }, error: null };
    if (name === 'letters_history') return { data: [{ version_id: 5, n: 2, action: 'update', created_at: '2026-12-09T10:00:00Z', author: 'Test', reason: 'lot n° 12 : Keytruda fictif', title: 'x', batch_id: 12 }, { version_id: 4, n: 1, action: 'insert', created_at: '2026-12-01T10:00:00Z', author: null, reason: 'état initial', title: 'x', batch_id: null }], error: null };
    if (name === 'letters_batch_begin') { if (S.noMigration) return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.letters_batch_begin in the schema cache' } }; return { data: 12, error: null }; }
    if (name === 'letters_batch_apply') {
      applyCalls++;
      await sleep(S.delay || 0);
      if ((S.failCalls || []).includes(applyCalls)) return { data: null, error: { code: '', message: 'TypeError: Failed to fetch' } };
      const skipped = a.p_items.filter((i) => (S.conflicts || []).includes(i.id)).map((i) => ({ id: i.id, reason: 'conflit' }));
      return { data: { applied: a.p_items.length - skipped.length, skipped }, error: null };
    }
    if (name === 'letters_batch_close') return { data: null, error: null };
    if (name === 'letters_batch_list') {
      if (S.noMigration) return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.letters_batch_list in the schema cache' } };
      return { data: S.batches.map((b) => ({ total: S.batches.length, params: {}, closed_at: null, undone_at: null, undone_by_name: null, undo_summary: null, letters_total: b.letters_done, ...b })), error: null };
    }
    if (name === 'letters_batch_undo_preview') return { data: S.previews[a.p_batch] || { batch: a.p_batch, label: 'Lot', status: 'closed', restorable: 0, modified_since: 0, forbidden: 0, already: 0, items: [] }, error: null };
    if (name === 'letters_batch_undo') return { data: S.undo, error: null };
    return { data: null, error: null };
  },
};
window.supabase = { createClient: () => sb };`;

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const errors = [];
async function open(viewport, scen) {
  const ctx = await browser.newContext({ viewport });
  await ctx.addInitScript(`window.__SCEN = ${JSON.stringify({ n: 60, my: null, batches: [], previews: {}, ...scen })};` + MOCK);
  await ctx.route('**/*', (r) => (r.request().url().startsWith(BASE) ? r.continue() : r.abort()));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.goto(BASE + '/app/lettres-gestion.html');
  await page.locator('#lg-body tr').first().waitFor();
  return page;
}
let step = 0; const ok = (m) => console.log(`ok ${++step} - ${m}`);
const calls = (p, name) => p.evaluate((n) => window.__calls.filter((c) => c.name === n), name);
const confirmDialog = async (p, label) => { await p.locator('dialog.oc-dialog[open]').getByRole('button', { name: label, exact: true }).click(); };
const selectAll = async (p, n) => { await p.locator('#lg-selall').click(); await p.waitForFunction((n) => new RegExp('^' + n + ' lettres? s').test(document.getElementById('lg-selcount').textContent), n); await p.locator('#lg-bulk-open').click(); await p.waitForFunction((n) => new RegExp('porte sur ' + n + ' lettre').test(document.getElementById('lg-bulk-info').textContent), n); };
const op = (p, v) => p.selectOption('select[aria-label="Opération en lot"]', v);
const preview = async (p) => { await p.getByRole('button', { name: 'Aperçu' }).click(); await p.locator('#lt-subst-body .lt-bulk-out .btn').waitFor(); };
const applyBtn = (p) => p.getByRole('button', { name: /^Appliquer à/ });
const report = (p) => p.locator('.lt-bulk-report');
const waitReport = (p, re) => p.waitForFunction((s) => new RegExp(s).test(document.querySelector('.lt-bulk-report').textContent), re);
const SUB = '#lt-subst-body';
const rowsOf = (p) => p.evaluate(() => window.__rows);

try {
  // ===== 1. Nom commercial : aperçu, paramètre modifié, application, rapport, annulation du lot =====
  const g = await open({ width: 1440, height: 900 }, { previews: { 12: { batch: 12, label: 'pembrolizumab : nom commercial « Keytruda » → « Keytruda B »', status: 'closed', restorable: 14, modified_since: 1, forbidden: 0, already: 0,
    items: [{ id: 1, title: 'Lettre 001 pembrolizumab', clinic: 'Thoracique', state: 'modified_since' }] } }, undo: { restored: 14, modified_since: [1], failed: [], forbidden: 0, status: 'partly_undone' } });
  await selectAll(g, 60);
  assert.equal(await g.locator('select[aria-label="Opération en lot"] option').count(), 5);
  assert.equal(await applyBtn(g).count(), 0);
  await g.fill(`${SUB} input[aria-label="Substance"]`, 'pembro');
  await g.selectOption(`${SUB} select[aria-label="Ancien nom commercial"]`, 'Keytruda');
  await g.fill(`${SUB} input[aria-label="Nouveau nom commercial"]`, 'Keytruda B');
  await preview(g);
  assert.equal(await g.locator('.lt-bulk-list li').count(), 15);
  assert.match(await applyBtn(g).innerText(), /^Appliquer à 15 lettres cochées$/);
  assert.equal((await calls(g, 'letters_batch_begin')).length, 0, 'aperçu : aucune écriture');
  // décocher une lettre met à jour le bouton ; un paramètre modifié invalide l'aperçu
  await g.locator('.lt-bulk-list li input').first().uncheck();
  assert.match(await applyBtn(g).innerText(), /^Appliquer à 14 lettres cochées$/);
  await g.fill(`${SUB} input[aria-label="Nouveau nom commercial"]`, 'Keytruda C');
  assert.equal(await applyBtn(g).count(), 0, 'paramètre modifié : aperçu et bouton retirés');
  assert.equal(await g.locator('.lt-bulk-list li').count(), 0);
  await g.fill(`${SUB} input[aria-label="Nouveau nom commercial"]`, 'Keytruda B');
  await preview(g);
  await g.locator('.lt-bulk-list li input').first().uncheck();
  await applyBtn(g).click();
  assert.match(await g.locator('dialog.oc-dialog[open]').innerText(), /Modifier 14 lettres|14 lettres/);
  await confirmDialog(g, 'Appliquer');
  await waitReport(g, 'Lot n° 12');
  assert.match(await report(g).innerText(), /Lot n° 12 : 14 lettres modifiées, 0 ignorée\./);
  const begin = (await calls(g, 'letters_batch_begin'))[0].args;
  assert.deepEqual([begin.p_kind, begin.p_total, begin.p_label], ['brand_company', 14, 'pembrolizumab : nom commercial « Keytruda » → « Keytruda B »']);
  const items = (await calls(g, 'letters_batch_apply')).flatMap((c) => c.args.p_items);
  assert.equal(items.length, 14);
  const rows = await rowsOf(g);
  assert.ok(items.every((i) => i.base === rows.find((r) => r.id === i.id).updated_at), 'base = updated_at lu à l\'aperçu, chaîne d\'origine');
  assert.ok(items.every((i) => i.html.includes('Keytruda B') && i.drugs[0].brand === 'Keytruda B' && !('fields' in i)));
  assert.match(await report(g).innerText(), /Word non modifié/);   // JSZip (réseau externe) est bloqué ici : le Word n'est pas modifiable
  assert.equal((await calls(g, 'letters_batch_close')).length, 1);
  assert.equal(await g.locator('.lg-progress').isVisible(), false);
  // annuler ce lot depuis le rapport : aperçu, confirmation, rapport
  await report(g).getByRole('button', { name: 'Annuler ce lot' }).click();
  assert.match(await g.locator('dialog.oc-dialog[open]').innerText(), /14 lettres seront remises dans leur état d'avant ; 1 lettre modifiée depuis ne sera pas touchée/);
  await confirmDialog(g, 'Annuler le lot');
  await g.locator('dialog.oc-dialog[open]', { hasText: '14 lettres remises' }).waitFor();
  assert.match(await g.locator('dialog.oc-dialog[open]').innerText(), /Non touchées, modifiées depuis : Lettre 001 pembrolizumab/);
  await confirmDialog(g, 'OK');
  assert.equal((await calls(g, 'letters_batch_undo')).length, 1);
  ok('Opération 1 : aperçu sans écriture, bouton avec le nombre de cochées, paramètre modifié invalide l\'aperçu, lot n° 12 de 14 lettres, base d\'origine, Word non modifié signalé, annulation du lot avec aperçu et confirmation');

  // ===== 2. Paquets de 25, progression, avertissement de fermeture, conflit =====
  const p = await open({ width: 1440, height: 900 }, { delay: 250, conflicts: [3] });
  await selectAll(p, 60);
  await op(p, 'text_replace');
  await p.fill(`${SUB} input[aria-label="Texte à rechercher"]`, 'Texte de la lettre');
  await p.fill(`${SUB} input[aria-label="Remplacer par"]`, 'Corps de la lettre');
  await preview(p);
  assert.equal(await p.locator('.lt-bulk-list li').count(), 60);
  assert.match(await p.locator('.lt-bulk-list li').first().innerText(), /1 occurrence/);
  assert.equal(await p.locator('.lt-bulk-list mark').first().innerText(), 'Texte de la lettre');
  await applyBtn(p).click();
  await confirmDialog(p, 'Appliquer');
  await p.waitForFunction(() => /Paquet 2 sur 3/.test(document.querySelector('.lg-progress').textContent));
  assert.equal(await p.locator('.lg-progress progress').getAttribute('max'), '3');
  assert.equal(await p.locator('.lg-progress [aria-live=polite]').count(), 1);
  assert.equal(await p.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))), true, 'avertissement avant de quitter pendant l\'application');
  assert.equal(await p.getByRole('button', { name: 'Aperçu' }).isDisabled(), true);
  await waitReport(p, 'Lot n° 12');
  assert.match(await report(p).innerText(), /Lot n° 12 : 59 lettres modifiées, 1 ignorée\./);
  assert.match(await report(p).innerText(), /Lettre 003 osimertinib : modifiée par quelqu'un d'autre depuis l'aperçu/);
  assert.equal((await report(p).innerText()).split('Lettre 003 osimertinib').length - 1, 1, 'lettre ignorée : absente de la liste Word non modifié');
  assert.deepEqual((await calls(p, 'letters_batch_apply')).map((c) => c.args.p_items.length), [25, 25, 10]);
  assert.equal(await p.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))), false, 'avertissement retiré après l\'application');
  assert.equal(await p.getByRole('button', { name: 'Aperçu' }).isDisabled(), false);
  ok('Paquets de 25 (25, 25, 10), « Paquet 2 sur 3 » annoncé, avertissement de fermeture seulement pendant l\'application, conflit simulé : lettre ignorée avec son motif, 59 appliquées');

  // ===== 3. Échec réseau : reprise, puis échec persistant =====
  const r1 = await open({ width: 1440, height: 900 }, { failCalls: [2] });
  await selectAll(r1, 60);
  await op(r1, 'text_replace');
  await r1.fill(`${SUB} input[aria-label="Texte à rechercher"]`, 'Texte de la lettre');
  await r1.fill(`${SUB} input[aria-label="Remplacer par"]`, 'Corps');
  await preview(r1); await applyBtn(r1).click(); await confirmDialog(r1, 'Appliquer');
  await waitReport(r1, 'Lot n° 12');
  assert.match(await report(r1).innerText(), /60 lettres modifiées, 0 ignorée\./);
  assert.equal((await calls(r1, 'letters_batch_apply')).length, 4, 'un paquet retenté une fois');
  const r2 = await open({ width: 1440, height: 900 }, { failCalls: [2, 3, 4] });
  await selectAll(r2, 60);
  await op(r2, 'text_replace');
  await r2.fill(`${SUB} input[aria-label="Texte à rechercher"]`, 'Texte de la lettre');
  await r2.fill(`${SUB} input[aria-label="Remplacer par"]`, 'Corps');
  await preview(r2); await applyBtn(r2).click(); await confirmDialog(r2, 'Appliquer');
  await waitReport(r2, 'Application interrompue');
  assert.match(await report(r2).innerText(), /Lot n° 12 : 25 lettres modifiées/);
  assert.match(await report(r2).innerText(), /annulable depuis l'historique des lots/);
  assert.equal((await calls(r2, 'letters_batch_apply')).length, 4, 'deux reprises puis arrêt');
  assert.equal((await calls(r2, 'letters_batch_close')).length, 1);
  assert.equal(await report(r2).getByRole('button', { name: 'Annuler ce lot' }).count(), 1, 'lot annulable après interruption');
  ok('Échec réseau d\'un paquet : retenté, lot complet ; échec persistant : arrêt après deux reprises, rapport de ce qui est fait, lot clos et annulable');

  // ===== 4. Code d'indication =====
  const c = await open({ width: 1440, height: 900 }, {});
  await selectAll(c, 60);
  await op(c, 'drug_code');
  await c.fill(`${SUB} input[aria-label="Substance"]`, 'osimertinib');
  const codes = await c.locator(`${SUB} select[aria-label="Ancien code d'indication"] option`).allInnerTexts();
  assert.deepEqual(codes, ['(choisir)', '21251.01 (30)', 'LS, sans LIM (15)']);
  await c.getByRole('button', { name: 'Aperçu' }).click();
  assert.match(await c.locator('#lt-subst-body .form-msg').innerText(), /Choisissez le code/);
  await c.selectOption(`${SUB} select[aria-label="Ancien code d'indication"]`, '21251.01');
  await c.fill(`${SUB} input[aria-label="Nouveau code d'indication"]`, 'Art. 71b OAMal');
  await preview(c);
  const nCode = await c.evaluate(() => window.__rows.filter((r) => r.drugs[0].substance === 'osimertinib' && r.drugs[0].code === '21251.01').length);
  assert.equal(await c.locator('.lt-bulk-list li:not(.is-unchanged)').count(), nCode);
  assert.equal(await c.locator('.lt-bulk-list li.is-unchanged input:disabled').count(), 45 - nCode, 'lettres sans changement grisées et non cochables');
  assert.match(await c.locator('.lt-bulk-diff').first().innerText(), /Tableau : 21251\.01\s+→\s+Art\. 71b OAMal/);
  await applyBtn(c).click(); await confirmDialog(c, 'Appliquer');
  await waitReport(c, 'Lot n° 12');
  const ci = (await calls(c, 'letters_batch_apply')).flatMap((x) => x.args.p_items);
  assert.equal(ci.length, nCode);
  assert.ok(ci.every((i) => i.drugs[0].code === 'Art. 71b OAMal' && i.drugs[0].art71 === 'b' && i.drugs[0].offLabel === false && i.html.includes('Art. 71b OAMal')));
  assert.equal((await calls(c, 'letters_batch_begin'))[0].args.p_kind, 'drug_code');
  ok(`Opération 2 : codes présents proposés avec leur nombre, ${nCode} lettres modifiées (html et drugs[].code, art71 recalculé), lettres sans changement grisées`);

  // ===== 5. Rechercher et remplacer : minimum, casse, mot entier, portée, extrait =====
  const t = await open({ width: 1440, height: 900 }, {});
  await selectAll(t, 60);
  await op(t, 'text_replace');
  await t.fill(`${SUB} input[aria-label="Texte à rechercher"]`, 'ke');
  await t.fill(`${SUB} input[aria-label="Remplacer par"]`, 'X');
  await t.getByRole('button', { name: 'Aperçu' }).click();
  assert.match(await t.locator(`${SUB} .form-msg`).innerText(), /au moins 3 caractères/);
  const count = async () => { await preview(t); return t.evaluate(() => [...document.querySelectorAll('.lt-bulk-list li:not(.is-unchanged)')].length); };
  await t.fill(`${SUB} input[aria-label="Texte à rechercher"]`, 'keytruda');
  assert.equal(await count(), 60, 'partout, sans casse : 15 lettres Keytruda (tableau) + corps de 60 lettres');
  await t.selectOption(`${SUB} select[aria-label="Portée"]`, 'table');
  assert.equal(await count(), 15, 'tableau seulement');
  await t.selectOption(`${SUB} select[aria-label="Portée"]`, 'body');
  assert.equal(await count(), 60, 'hors tableau');
  await t.locator(`${SUB} label:has-text("Respecter la casse") input`).check();
  assert.equal(await count(), 60, 'avec la casse : « keytruda » en minuscules se trouve dans le corps des 60 lettres');
  await t.fill(`${SUB} input[aria-label="Texte à rechercher"]`, 'Keytruda');
  assert.equal(await count(), 0, 'avec la casse, hors tableau : « Keytruda » en capitale absent du corps');
  await t.selectOption(`${SUB} select[aria-label="Portée"]`, 'table');
  assert.equal(await count(), 15);
  await t.locator(`${SUB} label:has-text("Mot entier") input`).check();
  await t.fill(`${SUB} input[aria-label="Texte à rechercher"]`, 'Keytrud');
  assert.equal(await count(), 0, 'mot entier : « Keytrud » n\'est pas un mot de la lettre');
  await t.fill(`${SUB} input[aria-label="Texte à rechercher"]`, 'Keytruda');
  await t.fill(`${SUB} input[aria-label="Remplacer par"]`, 'Keytruda');
  assert.equal(await count(), 0, 'remplacement sans effet : aucune lettre à modifier');
  assert.equal(await applyBtn(t).isDisabled(), true);
  await t.fill(`${SUB} input[aria-label="Remplacer par"]`, 'Keytruda B');
  await t.locator(`${SUB} label:has-text("Respecter la casse") input`).uncheck();
  await t.selectOption(`${SUB} select[aria-label="Portée"]`, 'all');
  await t.fill(`${SUB} input[aria-label="Texte à rechercher"]`, 'première ligne');
  await t.fill(`${SUB} input[aria-label="Remplacer par"]`, '1re ligne');
  assert.equal(await count(), 60);
  assert.match(await t.locator('.lt-bulk-list li').first().innerText(), /… .*le keytruda reste en première ligne\. …/);
  ok('Opération 3 : 3 caractères au minimum, portée tableau / hors tableau / partout, casse, mot entier, remplacement sans effet inerte, extrait avec contexte');

  // ===== 6. Champs de la fiche =====
  const f = await open({ width: 1440, height: 900 }, {});
  await selectAll(f, 60);
  await op(f, 'fields');
  await f.getByRole('button', { name: 'Aperçu' }).click();
  assert.match(await f.locator(`${SUB} .form-msg`).innerText(), /Choisissez la clinique/);
  await f.selectOption(`${SUB} select[aria-label="Clinique de destination"]`, 'Urologie');
  await preview(f);
  assert.equal(await f.locator('table.lt-bulk-table caption').count(), 1);
  assert.equal(await f.locator('table.lt-bulk-table th[scope=col]').count(), 4);
  assert.equal(await f.locator('table.lt-bulk-table tbody tr.is-unchanged').count(), 20, 'les lettres déjà à Urologie sont inchangées');
  assert.match(await f.locator('table.lt-bulk-table tbody tr').first().innerText(), /Lettre 001 pembrolizumab\s+Thoracique\s+Urologie/);
  await applyBtn(f).click(); await confirmDialog(f, 'Appliquer');
  await waitReport(f, 'Lot n° 12');
  const fi = (await calls(f, 'letters_batch_apply')).flatMap((x) => x.args.p_items);
  assert.equal(fi.length, 40);
  assert.ok(fi.every((i) => i.fields.clinic === 'Urologie' && !('html' in i) && !('docx' in i) && !('drugs' in i)), 'aucun changement du texte ni du Word');
  // lignes, mots-clés, remarque
  await f.selectOption('select[aria-label="Champ à modifier"]', 'lines');
  await f.selectOption(`${SUB} select[aria-label="Ligne thérapeutique"]`, '2L');
  await preview(f);
  assert.match(await f.locator('table.lt-bulk-table tbody tr').first().innerText(), /1re ligne\s+1re ligne, 2e ligne/);
  await f.selectOption('select[aria-label="Champ à modifier"]', 'keywords');
  await f.selectOption(`${SUB} select[aria-label="Action"]`, 'remove');
  await f.fill(`${SUB} input[aria-label="Mot-clé"]`, 'ALPHA');
  await preview(f);
  assert.match(await f.locator('table.lt-bulk-table tbody tr').first().innerText(), /alpha ; beta\s+beta/);
  await f.selectOption('select[aria-label="Champ à modifier"]', 'note');
  await f.locator(`${SUB} label:has-text("Effacer la remarque") input`).check();
  await preview(f);
  assert.equal(await f.locator('table.lt-bulk-table tbody tr:not(.is-unchanged)').count(), 12, 'une lettre sur cinq porte une remarque');
  await applyBtn(f).click(); await confirmDialog(f, 'Appliquer');
  await f.waitForFunction(() => (window.__calls.filter((c) => c.name === 'letters_batch_close').length === 2));
  const ni = (await calls(f, 'letters_batch_apply')).flatMap((x) => x.args.p_items).filter((i) => 'note' in i.fields);
  assert.deepEqual([ni.length, ni[0].fields], [12, { note: null }]);
  ok('Opération 4 : clinique de destination, tableau avant / après accessible, lettres déjà conformes grisées, lignes, mots-clés, effacement de la remarque ; ni HTML ni Word envoyés');

  // ===== 7. Suppression : plafond, confirmation par le nombre =====
  const d = await open({ width: 1440, height: 900 }, { n: 250 });
  await selectAll(d, 250);
  await op(d, 'delete');
  await d.getByRole('button', { name: 'Aperçu' }).click();
  assert.match(await d.locator(`${SUB} .form-msg`).innerText(), /200 lettres au plus/);
  const d2 = await open({ width: 1440, height: 900 }, { n: 12 });
  await selectAll(d2, 12);
  await op(d2, 'delete');
  await preview(d2);
  assert.equal(await applyBtn(d2).isDisabled(), true, 'confirmation par le nombre de lettres');
  await d2.fill(`${SUB} input[aria-label="Nombre de lettres à confirmer"]`, '11');
  assert.equal(await applyBtn(d2).isDisabled(), true);
  await d2.fill(`${SUB} input[aria-label="Nombre de lettres à confirmer"]`, '12');
  assert.equal(await applyBtn(d2).isDisabled(), false, 'la saisie du nombre n\'invalide pas l\'aperçu');
  await applyBtn(d2).click();
  assert.match(await d2.locator('dialog.oc-dialog[open]').innerText(), /mettre à la corbeille 12 lettres/i);
  await confirmDialog(d2, 'Supprimer');
  await waitReport(d2, 'Lot n° 12');
  const di = (await calls(d2, 'letters_batch_apply')).flatMap((x) => x.args.p_items);
  assert.deepEqual([di.length, di.every((i) => i.delete === true && !('html' in i)), (await calls(d2, 'letters_batch_begin'))[0].args.p_kind], [12, true, 'delete']);
  ok('Opération 5 : plafond de 200 lettres, confirmation par saisie du nombre, lot de suppression');

  // ===== 8. Historique des lots, détail, annulation, administrateur par clinique =====
  const batches = [
    { id: 12, created_at: '2026-12-09T09:30:00Z', author: 'Test Un', kind: 'brand_company', label: 'Keytruda : nom commercial « A » → « B »', clinics: ['thoracique', 'urologie'], letters_done: 14, letters_skipped: 1, status: 'closed' },
    { id: 11, created_at: '2026-12-08T09:30:00Z', author: 'Test Deux', kind: 'fields', label: 'Champ « clinique » : déplacer vers Urologie', clinics: ['urologie'], letters_done: 3, letters_skipped: 0, status: 'closed' },
    { id: 10, created_at: '2026-12-07T09:30:00Z', author: 'Test Un', kind: 'delete', label: 'Suppression de lettres (corbeille)', clinics: ['thoracique'], letters_done: 2, letters_skipped: 0, status: 'undone' },
    { id: 9, created_at: '2026-12-06T09:30:00Z', author: null, kind: 'text_replace', label: 'Remplacer « x » par « y »', clinics: ['thoracique'], letters_done: 5, letters_skipped: 0, status: 'open' }
  ];
  const previews = {
    12: { batch: 12, label: batches[0].label, status: 'closed', restorable: 12, modified_since: 2, forbidden: 3, already: 0, items: [{ id: 1, title: 'Lettre 001', clinic: 'Thoracique', state: 'restorable' }, { id: 2, title: 'Lettre 002', clinic: 'Urologie', state: 'modified_since' }] },
    9: { batch: 9, label: batches[3].label, status: 'open', restorable: 5, modified_since: 0, forbidden: 0, already: 0, items: [] }
  };
  const h = await open({ width: 1440, height: 900 }, { batches, previews, undo: { restored: 12, modified_since: [2], failed: [], forbidden: 3, status: 'partly_undone' } });
  assert.equal(await h.locator('#lg-t-batches').count(), 1);
  assert.equal((await calls(h, 'letters_batch_list')).length, 0, 'lu à l\'ouverture de la section seulement');
  await h.locator('#lg-t-batches summary').click();
  await h.locator('#lg-batches-body table tbody tr').first().waitFor();
  assert.deepEqual((await calls(h, 'letters_batch_list'))[0].args, { p_limit: 20, p_offset: 0 });
  assert.equal(await h.locator('#lg-batches-body table caption').count(), 1);
  assert.equal(await h.locator('#lg-batches-body table th[scope=col]').count(), 8);
  assert.equal(await h.locator('#lg-batches-body table tbody th[scope=row]').count(), 4);
  assert.match(await h.locator('#lg-batches-body tbody tr').first().innerText(), /12\s+09\.12\.2026.*Test Un\s+Keytruda : nom commercial « A » → « B »\s+thoracique, urologie\s+14 \/ 1\s+terminé/);
  assert.deepEqual(await h.locator('#lg-batches-body tbody tr td:nth-child(7)').allInnerTexts(), ['terminé', 'terminé', 'annulé', 'en cours']);
  assert.equal(await h.getByRole('button', { name: 'Annuler le lot n° 10' }).count(), 0, 'lot déjà annulé : pas de bouton');
  assert.equal(await h.getByRole('button', { name: 'Annuler le lot n° 12' }).count(), 1);
  const small = await h.evaluate(() => [...document.querySelectorAll('#lg-batches-body .lg-batch-actions .btn')].filter((e) => e.getBoundingClientRect().height < 43.5).length);
  assert.equal(small, 0, 'cibles de 44 px');
  // détail
  await h.getByRole('button', { name: 'Détail du lot n° 12' }).click();
  await h.locator('.lg-batch-detail li').first().waitFor();
  assert.match(await h.locator('.lg-batch-detail').innerText(), /Lettre 002 \(Urologie\) : modifiée depuis, non touchée/);
  assert.match(await h.locator('.lg-batch-detail').innerText(), /3 hors de vos cliniques/);
  // lot interrompu annulable
  await h.getByRole('button', { name: 'Annuler le lot n° 9' }).click();
  assert.match(await h.locator('dialog.oc-dialog[open]').innerText(), /5 lettres seront remises dans leur état d'avant ; 0 lettres modifiées depuis ne seront pas touchées/);
  await confirmDialog(h, 'Annuler');
  assert.equal((await calls(h, 'letters_batch_undo')).length, 0, 'refus : rien n\'est annulé');
  // annulation du lot 12 : aperçu, confirmation, rapport
  await h.getByRole('button', { name: 'Annuler le lot n° 12' }).click();
  const txt = await h.locator('dialog.oc-dialog[open]').innerText();
  assert.match(txt, /12 lettres seront remises dans leur état d'avant ; 2 lettres modifiées depuis ne seront pas touchées ; 3 hors de vos cliniques/);
  await h.locator('dialog.oc-dialog[open]').getByRole('button', { name: 'Annuler le lot' }).click();
  await h.locator('dialog.oc-dialog[open]', { hasText: '12 lettres remises' }).waitFor();
  assert.match(await h.locator('dialog.oc-dialog[open]').innerText(), /Non touchées, modifiées depuis : Lettre 002/);
  await confirmDialog(h, 'OK');
  assert.match(await h.locator('#lg-batches-body .form-msg').innerText(), /12 lettres remises/);
  assert.deepEqual((await calls(h, 'letters_batch_undo'))[0].args, { p_batch: 12 });
  // historique d'une lettre : numéro de lot
  await h.locator('#lg-body .lg-open').first().click();
  await h.getByRole('button', { name: 'Historique' }).click();
  await h.locator('.lt-history li').first().waitFor();
  assert.match(await h.locator('.lt-history li').first().innerText(), /lot n° 12 : Keytruda fictif/);
  assert.doesNotMatch(await h.locator('.lt-history li').first().innerText(), /\(lot n° 12\)/, 'numéro non répété quand le motif le contient');
  // rapport d'intégrité : lots interrompus, Clôturer
  await h.locator('#lg-integrity').click();
  await h.locator('#lg-integrity-out summary', { hasText: 'Lots interrompus' }).waitFor();
  assert.match(await h.locator('#lg-integrity-out li', { hasText: 'Lot n° 31' }).innerText(), /Lot interrompu fictif, thoracique, ouvert le 09\.12\.2026/);
  await h.getByRole('button', { name: 'Clôturer le lot n° 31' }).click();
  await h.waitForFunction(() => window.__calls.some((c) => c.name === 'letters_batch_close' && c.args.p_batch === 31));
  ok('Historique des lots : tableau accessible (légende, scope), 20 par page, date, auteur, état, détail, annulation avec aperçu et refus, rapport après annulation, lot n° dans l\'historique d\'une lettre, lots interrompus avec Clôturer');

  // ===== 9. Administrateur par clinique =====
  const k = await open({ width: 1440, height: 900 }, { my: ['Thoracique'], batches, previews });
  await selectAll(k, 20);
  await op(k, 'fields');
  const dests = await k.locator(`${SUB} select[aria-label="Clinique de destination"] option`).allInnerTexts();
  assert.deepEqual(dests, ['Choisir…', 'Thoracique'], 'liste de destination limitée à ses cliniques');
  await k.locator('#lg-t-batches summary').click();
  await k.locator('#lg-batches-body tbody tr').first().waitFor();
  assert.equal(await k.getByRole('button', { name: 'Annuler le lot n° 12' }).count(), 1);
  assert.equal(await k.getByRole('button', { name: 'Annuler le lot n° 11' }).count(), 0, 'lot d\'une autre clinique : pas de bouton');
  await k.locator('#lg-integrity').click();
  await k.locator('#lg-integrity-out summary', { hasText: 'Lots interrompus' }).waitFor();
  assert.equal(await k.getByRole('button', { name: /Clôturer le lot/ }).count(), 0, 'clôture réservée à l\'administrateur global');
  ok('Administrateur par clinique : destinations limitées, boutons « Annuler ce lot » seulement sur les lots de ses cliniques, pas de clôture');

  // ===== 9b. Destination : clinique hors liste officielle absente ; Word : pas de promesse pour les lettres sans Word ni ignorées =====
  const x = await open({ width: 1440, height: 900 }, { extraClinic: 'Clinique hors liste' });
  await selectAll(x, 60);
  await op(x, 'fields');
  const dests2 = await x.locator(`${SUB} select[aria-label="Clinique de destination"] option`).allInnerTexts();
  assert.ok(dests2.includes('Thoracique') && !dests2.includes('Clinique hors liste'), 'destination limitée à la liste officielle');
  const nw = await open({ width: 1440, height: 900 }, { noDocx: true });
  await selectAll(nw, 60);
  await op(nw, 'text_replace');
  await nw.fill(`${SUB} input[aria-label="Texte à rechercher"]`, 'Texte de la lettre');
  await nw.fill(`${SUB} input[aria-label="Remplacer par"]`, 'Corps');
  await preview(nw); await applyBtn(nw).click(); await confirmDialog(nw, 'Appliquer');
  await waitReport(nw, 'Lot n° 12');
  assert.doesNotMatch(await report(nw).innerText(), /Word non modifié|périmé/, 'lettres sans Word : rien à signaler');
  const sp = await x.evaluate(() => {
    const big = (i) => ({ id: i, docx: 'A'.repeat(300 * 1024) });
    const parts = window.LettersBulk.splitPackets(Array.from({ length: 60 }, (_, i) => big(i)));
    const solo = window.LettersBulk.splitPackets([big(1), { id: 2, docx: 'A'.repeat(6 * 1024 * 1024) }, big(3)]);
    return { sizes: parts.map((q) => q.length), max: Math.max(...parts.map((q) => JSON.stringify(q).length)), total: parts.flat().length, solo: solo.map((q) => q.length), few: window.LettersBulk.splitPackets(Array.from({ length: 60 }, (_, i) => ({ id: i }))).map((q) => q.length) };
  });
  assert.ok(sp.max <= 5 * 1024 * 1024 + 1024 && sp.total === 60 && Math.max(...sp.sizes) <= 25, 'aucun paquet de Word ne dépasse 5 Mo');
  assert.deepEqual(sp.solo, [1, 1, 1], 'une lettre trop grosse part seule'); assert.deepEqual(sp.few, [25, 25, 10]);
  ok('Destination limitée à la liste officielle, lettres sans Word non signalées, découpage des paquets par taille (lettres de 300 Ko)');

  // ===== 10. Migration non appliquée : pages utilisables, section et application explicites =====
  const m = await open({ width: 1440, height: 900 }, { noMigration: true });
  assert.ok(await m.locator('#lg-body tr').count() > 0, 'la page n\'est pas vide');
  await m.locator('#lg-t-batches summary').click();
  await m.waitForFunction(() => /migration des lots n'est pas encore appliquée/.test(document.querySelector('#lg-batches-body .form-msg').textContent));
  await selectAll(m, 60);
  await op(m, 'text_replace');
  await m.fill(`${SUB} input[aria-label="Texte à rechercher"]`, 'Texte de la lettre');
  await m.fill(`${SUB} input[aria-label="Remplacer par"]`, 'Corps');
  await preview(m); await applyBtn(m).click(); await confirmDialog(m, 'Appliquer');
  await waitReport(m, 'pas pu être ouvert');
  assert.equal((await calls(m, 'letters_batch_apply')).length, 0);
  assert.match(await report(m).innerText(), /Application interrompue : .*migration/);
  ok('Migration absente : liste intacte, historique des lots signalé indisponible, application refusée avec message, rien d\'écrit');

  // ===== 10b. patchHtml et patchDocx dans un vrai DOM (JSZip simulé : le CDN est bloqué ici) =====
  const dom = await m.evaluate(async () => {
    const B = window.LettersBulk;
    const html = '<table><tr><th>Substance</th><th>Nom commercial</th><th>Code d’indication</th></tr><tr><td><p>Pembrolizumab</p></td><td><p>Keytruda</p><p>MSD</p></td><td><p>21251.01</p></td></tr>'
      + '<tr><td><p>Carboplatine</p></td><td><p>Carbo</p><p>Teva</p></td><td><p>LS, sans LIM</p></td></tr></table><p>Le Keytruda (MSD) est prescrit. Zoé &amp; Co : 21251.01, côté « é ».</p>';
    const r = (spec) => { const o = B.patchHtml(html, { changes: [{ find: 'x', repl: 'y' }], ...spec }); return [o.tableCount, o.bodyCount, o.changed]; };
    const out = {
      table: r({ substance: 'pembro', changes: [{ find: 'Keytruda', repl: 'K2' }] }),
      tableAndBody: r({ substance: 'pembro', body: true, changes: [{ find: 'Keytruda', repl: 'K2' }] }),
      code: r({ substance: 'pembro', col: 2, changes: [{ find: '21251.01', repl: 'Art. 71b OAMal' }] }),
      codeOther: r({ substance: 'carbo', col: 2, changes: [{ find: '21251.01', repl: 'Z' }] }),
      scopeTable: r({ scope: 'table', changes: [{ find: '21251.01', repl: 'Z' }] }),
      scopeBody: r({ scope: 'body', changes: [{ find: '21251.01', repl: 'Z' }] }),
      all: r({ scope: 'all', changes: [{ find: '21251.01', repl: 'Z' }] }),
      accents: r({ scope: 'all', changes: [{ find: 'Zoé', repl: 'Zoe' }] }),
      noAccent: r({ scope: 'all', changes: [{ find: 'Zoe', repl: 'Z' }] }),
      special: r({ scope: 'body', changes: [{ find: '« é »', repl: '(e)' }] }),
      amp: r({ scope: 'body', changes: [{ find: 'Zoé & Co', repl: 'Zoé et Co' }] }),
      dot: r({ scope: 'all', matchCase: true, changes: [{ find: '21251.01', repl: '21251.01' }] }),
      noop: r({ scope: 'all', changes: [{ find: 'Keytruda', repl: 'Keytruda' }] }),
      excerpt: B.patchHtml(html, { scope: 'body', excerpts: true, changes: [{ find: 'Keytruda', repl: 'K2' }] }).excerpts
    };
    // Word : JSZip simulé autour d'un document.xml minimal
    const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    const cell = (t) => `<w:tc><w:p><w:r><w:t>${t}</w:t></w:r></w:p></w:tc>`;
    const xml = `<?xml version="1.0"?><w:document xmlns:w="${W}"><w:body><w:tbl><w:tr>${cell('Substance')}${cell('Nom commercial')}${cell('Code d’indication')}</w:tr><w:tr>${cell('Pembrolizumab')}${cell('Keytruda')}${cell('21251.01')}</w:tr></w:tbl><w:p><w:r><w:t>Le Keytruda </w:t></w:r><w:r><w:t>est prescrit.</w:t></w:r></w:p></w:body></w:document>`;
    let saved = null;
    window.JSZip = { loadAsync: async () => ({ file: (n, c) => (c === undefined ? { async: async () => xml } : (saved = c)), generateAsync: async () => 'WORD2' }) };
    const w = async (spec) => { saved = null; const o = await B.patchDocx('x', { changes: [{ find: 'Keytruda', repl: 'K2' }], ...spec }); return [o.changed, o.tableCount, o.bodyCount, o.base64 || null, saved && saved.includes('K2')]; };
    out.docx = {
      table: await w({ substance: 'pembro' }), body: await w({ scope: 'body' }), all: await w({ scope: 'all' }),
      code: await w({ substance: 'pembro', col: 2, changes: [{ find: '21251.01', repl: 'Z' }] }),
      noop: await w({ scope: 'all', changes: [{ find: 'Keytruda', repl: 'Keytruda' }] }), absent: await w({ scope: 'all', changes: [{ find: 'Introuvable', repl: 'x' }] })
    };
    return out;
  });
  assert.deepEqual(dom.table, [1, 0, true]); assert.deepEqual(dom.tableAndBody, [1, 1, true]);
  assert.deepEqual(dom.code, [1, 0, true]); assert.deepEqual(dom.codeOther, [0, 0, false], 'la colonne du code ne change que la ligne de la substance choisie');
  assert.deepEqual([dom.scopeTable, dom.scopeBody, dom.all], [[1, 0, true], [0, 1, true], [1, 1, true]]);
  assert.deepEqual([dom.accents[0] + dom.accents[1], dom.noAccent[2]], [1, false], 'accents respectés : « Zoe » ne trouve pas « Zoé »');
  assert.deepEqual(dom.special, [0, 1, true]); assert.deepEqual(dom.amp, [0, 1, true], 'entités HTML : le texte est comparé décodé');
  assert.deepEqual([dom.dot[2], dom.noop[2]], [false, false], 'remplacement sans effet : rien de modifié');
  assert.deepEqual(dom.excerpt, [{ before: 'Le ', found: 'Keytruda', after: ' (MSD) est prescrit. Zoé & Co : 21251.01' }]);
  assert.deepEqual(dom.docx.table, [true, 1, 0, 'WORD2', true]); assert.deepEqual(dom.docx.body, [true, 0, 1, 'WORD2', true], 'texte coupé en deux morceaux de mise en forme : remplacé');
  assert.deepEqual(dom.docx.all, [true, 1, 1, 'WORD2', true]); assert.deepEqual(dom.docx.code.slice(0, 3), [true, 1, 0]);
  assert.deepEqual([dom.docx.noop[0], dom.docx.noop[3], dom.docx.absent[0]], [false, null, false], 'Word non réécrit sans changement réel');
  ok('patchHtml et patchDocx dans un vrai DOM : substance, colonne du code, portées, accents, caractères spéciaux, entités, remplacement sans effet, extrait, Word coupé en morceaux');

  // ===== 11. Téléphone =====
  const ph = await open({ width: 390, height: 844 }, { batches, previews });
  await selectAll(ph, 60);
  await op(ph, 'fields');
  await ph.selectOption(`${SUB} select[aria-label="Clinique de destination"]`, 'Urologie');
  await preview(ph);
  await ph.locator('#lg-t-batches summary').click();
  await ph.locator('#lg-batches-body tbody tr').first().waitFor();
  assert.ok((await ph.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 1, 'pas de défilement horizontal de la page');
  assert.equal(await applyBtn(ph).isVisible(), true);
  ok('Téléphone 390 px : opération, aperçu et historique utilisables sans débordement de la page');

  assert.deepEqual(errors, [], 'aucune erreur JavaScript, de console ni de CSP');
  ok('aucune erreur de console ni violation de CSP');
} finally { await browser.close(); server.close(); }
