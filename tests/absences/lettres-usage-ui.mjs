// Favoris, récentes et signalements (étape 6b) : étoile (aria-pressed, annulation en cas d'erreur), filtre « Mes favoris », section « Mes lettres »,
// appel silencieux de letters_touch, formulaire de signalement (avertissement, compteur, limite, états ouvert puis traité), rubrique Signalements de
// la page de gestion, tuile de The Hive, migration absente (tout masqué, aucune erreur), aucun stockage navigateur écrit, téléphone 390 px.
// Serveur statique et réponses simulées (aucun accès réseau). Données fictives.
// Nécessite Playwright : NODE_PATH=/opt/node-tools/node_modules node tests/absences/lettres-usage-ui.mjs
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

// 12 lettres fictives : 1 brouillon, 2 archivée, 3 à 12 actives
const MOCK = `
const S = window.__SCEN;
window.__calls = []; window.__storage = 0;
for (const m of ['setItem', 'removeItem', 'clear']) { const o = Storage.prototype[m]; Storage.prototype[m] = function () { window.__storage++; return o.apply(this, arguments); }; }
const rows = Array.from({ length: 12 }, (_, i) => {
  const id = i + 1;
  return { id, position: id, file: 'l' + id + '.docx', title: 'Lettre ' + String(id).padStart(2, '0'), clinic: ['Thoracique', 'Urologie', 'Sénologie'][i % 3], diagnosis: 'CBNPC', markers: '', lines: ['1L'], trial: '', keywords: '', note: null,
    coverage: ['ls_code'], docx: 'AAAA', docx_current: true, updated_at: '2026-12-01T10:00:00.' + String(100000 + id) + '+00:00', status: id === 1 ? 'draft' : id === 2 ? 'archived' : 'active', review_due: null, reviewed_at: null,
    drugs: [{ substance: 'osimertinib', brand: 'Tagrisso', company: 'Firme fictive', code: 'LS, sans LIM', route: 'IV' }], html: '<p>Texte de la lettre ' + id + '</p>' };
});
const favs = (S.favs || []).slice(), recents = (S.recents || []).slice(), reports = (S.reports || []).map((x) => ({ ...x })), admReports = (S.adminReports || []).map((x) => ({ ...x }));
window.__favs = favs; window.__recents = recents; window.__reports = reports; window.__adm = admReports;
const MISSING = { code: '42P01', message: 'relation does not exist' };
const builder = (table) => {
  let ids = null, deleteId = null;
  const run = () => {
    if (table === 'letters_meta') return { data: { source_file: 'fictif.xlsx', imported_at: '2026-11-01T10:00:00Z', row_count: rows.length }, error: null };
    if (table === 'profiles') return { data: { role: S.role || 'clinician' }, error: null };
    if (table === 'letter_favorites') return S.noMigration ? { data: null, error: MISSING } : { data: favs.map((id) => ({ letter_id: id })), error: null };
    if (table === 'letter_recents') return S.noMigration ? { data: null, error: MISSING } : { data: recents.map((id) => ({ letter_id: id })), error: null };
    let out = table === 'letters' ? rows : [];
    if (ids) out = out.filter((r) => ids.includes(r.id));
    return { data: out, error: null };
  };
  const q = { select: (c) => { window.__calls.push({ name: 'select:' + table, args: { cols: c } }); return q; }, order: () => q, in: (c, v) => { ids = v; return q; }, range: () => q, limit: () => q,
    eq: (c, v) => { ids = [v]; return q; },
    insert: async (row) => { window.__calls.push({ name: 'fav:insert', args: row }); if (S.favFail) return { error: { message: 'refusé' } }; favs.push(row.letter_id); return { error: null }; },
    delete: () => ({ eq: async (c, v) => { window.__calls.push({ name: 'fav:delete', args: { id: v } }); if (S.favFail) return { error: { message: 'refusé' } }; const i = favs.indexOf(v); if (i >= 0) favs.splice(i, 1); return { error: null }; } }),
    single: async () => { const r = run(); return r.data.length ? { data: r.data[0], error: null } : r.data && !Array.isArray(r.data) ? r : { data: null, error: { message: 'introuvable' } }; },
    maybeSingle: async () => { const r = run(); return { data: Array.isArray(r.data) ? r.data[0] || null : r.data, error: r.error }; }, then: (ok, ko) => Promise.resolve(run()).then(ok, ko) };
  return q;
};
const gone = { code: 'PGRST202', message: 'Could not find the function' };
const sb = {
  auth: { getSession: async () => ({ data: { session: { user: { id: 'me' } } } }), signOut: async () => ({ error: null }) },
  from: builder,
  rpc: async (name, a) => {
    window.__calls.push({ name, args: a });
    const adm = S.role === 'admin';
    if (name === 'letters_is_admin_any') return { data: adm, error: null };
    if (name === 'has_tool') return { data: true, error: null };
    if (name === 'my_tools') return { data: ['lettres'], error: null };
    if (name === 'letters_my_clinics') return { data: adm ? null : [], error: null };
    if (name === 'letters_list') { const hit = rows; return { data: hit.slice(a.p_offset, a.p_offset + a.p_limit).map((r) => ({ ...r, html: undefined, total: hit.length })), error: null }; }
    if (name === 'letters_facets') return { data: { total: rows.length, clinics: [{ v: 'Thoracique', n: 4 }], coverage: [], lines: [], routes: [], substances: [], brands: [], companies: [], statuses: [{ v: 'active', n: 10 }], review: { overdue: 0, d30: 0, d60: 0, none: 10 } }, error: null };
    if (name === 'letters_ids') return { data: [], error: null };
    if (name === 'letters_review_overview') return { data: { today: '2026-12-10', within_days: 60, overdue: { n: 1, items: [] }, soon: { n: 1, items: [] } }, error: null };
    if (name === 'letters_review_info') return { data: { status: 'active', review_due: null, reviewed_at: null, reviewed_by_name: null }, error: null };
    if (name === 'letters_batch_list') return { data: [], error: null };
    if (name === 'letters_touch') {
      if (S.noMigration) return { data: null, error: gone };
      if (S.touchThrow) throw new Error('réseau');
      if (S.touchFails) return { data: null, error: { code: '42501', message: 'accès refusé' } };
      const i = recents.indexOf(a.p_letter_id); if (i >= 0) recents.splice(i, 1);
      recents.unshift(a.p_letter_id); recents.length = Math.min(recents.length, 8);
      return { data: null, error: null };
    }
    if (name === 'letters_report_mine') return S.noMigration ? { data: null, error: gone } : { data: reports.filter((x) => x.letter_id === a.p_letter_id), error: null };
    if (name === 'letters_report') {
      if (S.limit) return { data: null, error: { code: '54000', message: 'limite atteinte : 5 signalements ouverts au plus sur une même lettre' } };
      reports.push({ id: reports.length + 1, letter_id: a.p_letter_id, reason: a.p_reason, handled_at: null, handled_note: null });
      return { data: reports.length, error: null };
    }
    if (name === 'letters_report_list') {
      if (S.noMigration) return { data: null, error: gone };
      return { data: admReports.filter((x) => !a.p_only_open || !x.handled_at), error: null };
    }
    if (name === 'letters_reports_count') return S.noMigration ? { data: null, error: gone } : { data: admReports.filter((x) => !x.handled_at).length, error: null };
    if (name === 'letters_report_handle') { const x = admReports.find((y) => y.id === a.p_id); x.handled_at = '2026-12-10T10:00:00+00:00'; x.handled_by_name = 'Dre Fictive'; x.handled_note = a.p_note; return { data: null, error: null }; }
    return { data: null, error: null };
  },
};
window.supabase = { createClient: () => sb };`;

const REPORTS = [
  { id: 11, letter_id: 4, title: 'Lettre 04', clinic: 'Thoracique', reason: 'Posologie erronée <b>pour</b> la firme', created_at: '2026-12-08T10:00:00+00:00', reporter_name: 'Dr Fictif', handled_at: null, handled_by_name: null, handled_note: null },
  { id: 12, letter_id: 5, title: 'Lettre 05', clinic: 'Urologie', reason: 'Texte périmé', created_at: '2026-12-09T10:00:00+00:00', reporter_name: 'Dre Fictive', handled_at: null, handled_by_name: null, handled_note: null },
  { id: 13, letter_id: 6, title: 'Lettre 06', clinic: 'Sénologie', reason: 'Ancien problème', created_at: '2026-11-01T10:00:00+00:00', reporter_name: 'Dr Fictif', handled_at: '2026-11-02T10:00:00+00:00', handled_by_name: 'Dre Fictive', handled_note: 'corrigé' }
];

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const errors = [];
async function open(viewport, scen, path = '/app/lettres.html', ready = '#ug-results .ug-card') {
  const ctx = await browser.newContext({ viewport });
  await ctx.addInitScript(`window.__SCEN = ${JSON.stringify(scen)};` + MOCK);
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
const card = (p, n) => p.locator(`#ug-results .lt-card[data-id="${n}"]`);
const starOf = (p, n) => p.locator(`#ug-results .lt-card[data-id="${n}"] .lt-star`);

try {
  // ===== 1. Étoile, filtre, « Mes lettres », touch =====
  const g = await open({ width: 1440, height: 900 }, { role: 'clinician', favs: [5] });
  assert.equal(await g.locator('#ug-results .lt-card').count(), 10, 'brouillon et archivée absentes');
  assert.equal(await g.locator('#ug-results .lt-star').count(), 10);
  assert.equal(await starOf(g, 5).getAttribute('aria-pressed'), 'true');
  assert.equal(await starOf(g, 5).getAttribute('aria-label'), 'Retirer des favoris');
  assert.equal(await starOf(g, 4).getAttribute('aria-pressed'), 'false');
  assert.equal(await starOf(g, 4).getAttribute('aria-label'), 'Ajouter aux favoris');
  assert.equal(await starOf(g, 4).getAttribute('type'), 'button');
  await starOf(g, 4).click();
  assert.equal(await starOf(g, 4).getAttribute('aria-pressed'), 'true');
  assert.deepEqual((await calls(g, 'fav:insert'))[0].args, { user_id: 'me', letter_id: 4 });
  assert.equal(await card(g, 4).evaluate((d) => d.open), false, "l'étoile n'ouvre pas la carte");
  assert.equal(await g.evaluate(() => window.__calls.filter((c) => c.name === 'letters_touch').length), 0, 'une étoile n\'est pas une ouverture');
  ok('étoile : aria-pressed et libellé, insertion avec user_id, la carte reste fermée');

  const chip = g.locator('#ug-fav button');
  assert.equal(await chip.getAttribute('aria-pressed'), 'false');
  await chip.click();
  assert.equal(await g.locator('#ug-results .lt-card').count(), 2);
  assert.equal((await g.locator('#ug-count').textContent()).trim(), '2 lettres sur 10');
  await g.locator('#f-clinic').selectOption({ index: 0 });
  await starOf(g, 4).click();   // retirer depuis la liste filtrée : la lettre disparaît du filtre
  await g.waitForFunction(() => document.querySelectorAll('#ug-results .lt-card').length === 1);
  assert.deepEqual((await calls(g, 'fav:delete'))[0].args, { id: 4 });
  await chip.click();
  assert.equal(await g.locator('#ug-results .lt-card').count(), 10);
  ok('filtre « Mes favoris » : combinable, compteur, retrait depuis la liste filtrée');

  const mine = g.locator('#lt-mine');
  assert.equal(await mine.evaluate((d) => d.open), false, 'repliée par défaut');
  assert.match(await mine.locator('summary').textContent(), /Mes lettres \(2\)/);
  await mine.locator('summary').click();
  // la lettre unique du filtre s'est ouverte d'elle-même : elle est déjà dans les récentes
  assert.deepEqual(await mine.locator('.lt-mine-item').allInnerTexts(), ['Lettre 05', 'Lettre 05']);
  await mine.locator('.lt-mine-item').first().click();
  await g.locator('#sv-body .lt-letter').waitFor();
  assert.match(await g.locator('#sv-body').innerText(), /Texte de la lettre 5/);
  await g.waitForFunction(() => window.__recents.length === 1);
  assert.equal((await calls(g, 'letters_touch'))[0].args.p_letter_id, 5);
  // même lettre rouverte dans la minute : un seul appel
  await card(g, 5).locator('summary').click();
  await g.waitForTimeout(150);
  assert.equal((await calls(g, 'letters_touch')).length, 1, 'une fois par lettre et par minute');
  await card(g, 6).locator('summary').click();
  await g.waitForFunction(() => window.__recents.length === 2);
  await g.waitForFunction(() => /Lettre 06/.test(document.getElementById('lt-mine-body').textContent));
  assert.deepEqual(await mine.locator('.lt-mine-item').allInnerTexts(), ['Lettre 05', 'Lettre 06', 'Lettre 05'], 'favoris puis récentes (la plus récente d\'abord)');
  assert.equal(await g.locator('#sv-body .lt-star').count(), 1, 'étoile aussi dans le panneau');
  await g.locator('#sv-body .lt-star').click();   // lettre 6 (ouverte) mise en favori depuis le panneau
  assert.equal(await starOf(g, 6).getAttribute('aria-pressed'), 'true', 'la carte suit le panneau');
  ok('« Mes lettres » repliée, favoris puis récentes cliquables, touch une fois par minute, étoile du panneau synchronisée');

  // ===== 2. Signalement =====
  await g.locator('#sv-body .lt-report').waitFor();
  const rep = g.locator('#sv-body .lt-report');
  assert.equal(await rep.locator('.lt-report-state').textContent(), '');
  await rep.getByRole('button', { name: 'Signaler un problème' }).click();
  const dlg = g.locator('dialog.lu-dialog[open]');
  assert.match(await dlg.innerText(), /Ne saisissez aucune donnée patient\./);
  assert.equal(await dlg.locator('textarea').getAttribute('autocomplete'), 'off');
  assert.equal(await dlg.locator('textarea').getAttribute('maxlength'), '500');
  const send = dlg.getByRole('button', { name: 'Envoyer' });
  assert.equal(await send.isDisabled(), true, 'envoi impossible sans motif');
  await dlg.locator('textarea').fill('ab');
  assert.equal(await send.isDisabled(), true);
  await dlg.locator('textarea').fill('Posologie erronée');
  assert.equal((await dlg.locator('.lu-count').textContent()).trim(), '17 / 500');
  assert.equal(await send.isDisabled(), false);
  await send.click();
  await g.locator('dialog.lu-dialog').waitFor({ state: 'detached' });
  const rc = (await calls(g, 'letters_report'))[0].args;
  assert.deepEqual(rc, { p_letter_id: 6, p_reason: 'Posologie erronée' });
  await g.waitForFunction(() => /Merci, l'équipe a été prévenue/.test(document.querySelector('#sv-body .lt-report-state').textContent));
  assert.match(await rep.locator('.lt-report-state').innerText(), /Vous avez 1 signalement ouvert sur cette lettre\./);
  assert.equal(await g.evaluate(() => window.__storage), 0, 'aucune donnée écrite dans le navigateur');
  // traité : la note de l'administrateur apparaît à la réouverture
  await g.evaluate(() => { window.__reports[0].handled_at = '2026-12-10T10:00:00+00:00'; window.__reports[0].handled_note = 'corrigé dans la version du 10.12.2026'; });
  await card(g, 7).locator('summary').click();
  await card(g, 6).locator('summary').click();
  await g.waitForFunction(() => /Signalement traité : corrigé dans la version du 10\.12\.2026/.test(document.querySelector('#sv-body .lt-report-state').textContent));
  ok('signalement : avertissement, compteur, envoi, message de remerciement, état ouvert puis traité avec la note');

  // limite
  await g.close();
  const l = await open({ width: 1440, height: 900 }, { role: 'clinician', limit: true });
  await card(l, 3).locator('summary').click();
  await l.locator('#sv-body .lt-report button').click();
  await l.locator('dialog.lu-dialog textarea').fill('encore un problème');
  await l.locator('dialog.lu-dialog').getByRole('button', { name: 'Envoyer' }).click();
  await l.waitForFunction(() => /limite atteinte/.test(document.querySelector('dialog.lu-dialog .form-msg').textContent));
  assert.equal(await l.locator('dialog.lu-dialog[open]').count(), 1, 'la boîte reste ouverte');
  assert.equal(await l.locator('dialog.lu-dialog textarea').inputValue(), 'encore un problème', 'le texte n\'est pas perdu');
  await l.locator('dialog.lu-dialog').getByRole('button', { name: 'Annuler' }).click();
  await l.locator('dialog.lu-dialog').waitFor({ state: 'detached' });
  await l.context().close();
  ok('erreur 54000 : message de limite dans la boîte, texte conservé, annulation possible');

  // ===== 3. Échec silencieux =====
  for (const scen of [{ touchFails: true }, { touchThrow: true }, { favFail: true }]) {
    const f = await open({ width: 1440, height: 900 }, { role: 'clinician', ...scen });
    await card(f, 4).locator('summary').click();
    await f.locator('#sv-body .lt-letter').waitFor();
    await f.waitForTimeout(150);
    if (scen.favFail) {
      await starOf(f, 4).click();
      assert.equal(await starOf(f, 4).getAttribute('aria-pressed'), 'false', 'annulée après l\'erreur');
      await f.waitForFunction(() => /n'a pas pu être enregistré/.test(document.getElementById('lt-usage-msg').textContent));
    } else {
      assert.equal(await f.locator('#lt-usage-msg').textContent(), '', 'aucun message');
      assert.equal(await f.locator('.form-msg.error, [role="alert"]').count(), 0);
      assert.match(await f.locator('#sv-body').innerText(), /Texte de la lettre 4/, 'la consultation continue');
    }
    await f.context().close();
  }
  ok('échec de letters_touch (erreur ou exception) : aucun message ; échec d\'une étoile : annulée avec message discret');

  // ===== 4. Migration absente =====
  const nm = await open({ width: 1440, height: 900 }, { role: 'clinician', noMigration: true });
  assert.equal(await nm.locator('#ug-results .lt-card').count(), 10);
  assert.equal(await nm.locator('.lt-star').count(), 0);
  assert.equal(await nm.locator('#lt-mine').isHidden(), true);
  assert.equal(await nm.locator('#ug-fav').isHidden(), true);
  await card(nm, 4).locator('summary').click();
  await nm.locator('#sv-body .lt-letter').waitFor();
  assert.equal(await nm.locator('.lt-report, #sv-body button:has-text("Signaler")').count(), 0);
  assert.equal((await calls(nm, 'letters_touch')).length, 0, 'aucun appel inutile');
  assert.ok(!/signal|favori|Mes lettres/i.test(await nm.locator('#ug-tool').innerText()));
  await nm.context().close();
  ok('migration absente : étoile, section, filtre et signalement masqués, consultation intacte, aucune erreur');

  // ===== 5. Téléphone 390 px =====
  const m = await open({ width: 390, height: 800 }, { role: 'clinician', favs: [4] });
  assert.ok((await starOf(m, 4).boundingBox()).height >= 43.5 && (await starOf(m, 4).boundingBox()).width >= 43.5);
  await m.locator('#lt-mine summary').click();
  await m.locator('.lt-mine-item').click();
  await m.locator('#lt-mine-view .lt-letter').waitFor();
  assert.match(await m.locator('#lt-mine-view').innerText(), /Texte de la lettre 4/);
  const rb = m.locator('#lt-mine-view .lt-report button');
  await rb.waitFor();
  assert.ok((await rb.boundingBox()).height >= 43.5);
  await rb.click();
  for (const b of await m.locator('dialog.lu-dialog button').all()) assert.ok((await b.boundingBox()).height >= 43.5, 'cible tactile de 44 px');
  await m.locator('dialog.lu-dialog').getByRole('button', { name: 'Annuler' }).click();
  assert.ok(await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'pas de débordement horizontal');
  await m.locator('#lt-mine-view button', { hasText: 'Fermer' }).click();
  assert.equal(await m.locator('#lt-mine-view').innerText(), '');
  await m.context().close();
  ok('téléphone 390 px : étoile et boutons de 44 px, lettre ouverte depuis « Mes lettres », boîte de signalement utilisable');

  // ===== 6. Page de gestion : rubrique Signalements =====
  const a = await open({ width: 1440, height: 900 }, { role: 'admin', adminReports: REPORTS }, '/app/lettres-gestion.html', '#lg-body tr');
  const box = a.locator('#lg-reports');
  await box.locator('summary').waitFor();
  assert.equal((await box.locator('summary').textContent()).trim(), 'Signalements (2)');
  assert.equal(await box.evaluate((d) => d.open), true, 'ouverte quand il y a des signalements');
  assert.equal(await box.locator('.lg-report').count(), 2, 'ouverts seulement');
  assert.match(await box.locator('.lg-report').first().innerText(), /Lettre 04 · Thoracique/);
  assert.equal(await box.locator('.lg-report-reason').first().textContent(), 'Posologie erronée <b>pour</b> la firme', 'motif affiché en texte seul');
  assert.equal(await box.locator('.lg-report b').count(), 0);
  assert.match(await box.locator('.lg-report').first().innerText(), /Signalé par Dr Fictif le 08\.12\.2026/);
  assert.equal(await a.locator('.lt-star').count(), 0, 'pas d\'étoile dans la gestion');
  assert.equal(await box.locator('.lg-report').first().locator('button').count(), 2);
  await box.locator('.lg-report').first().getByRole('button', { name: /Ouvrir la lettre/ }).click();
  await a.locator('#sv-body .lt-letter').waitFor();
  assert.match(await a.locator('#sv-body').innerText(), /Texte de la lettre 4/);
  // traité avec une note
  await box.locator('.lg-report').first().getByRole('button', { name: /Marquer comme traité/ }).click();
  const hd = a.locator('dialog.lu-dialog[open]');
  assert.match(await hd.innerText(), /Ne saisissez aucune donnée patient\./);
  const hsend = hd.getByRole('button', { name: 'Marquer comme traité' });
  assert.equal(await hsend.isDisabled(), false, 'note facultative');
  await hd.locator('textarea').fill('Corrigé le 10.12.2026');
  await hsend.click();
  await a.locator('dialog.lu-dialog').waitFor({ state: 'detached' });
  const hc = (await calls(a, 'letters_report_handle'))[0].args;
  assert.deepEqual(hc, { p_id: 11, p_note: 'Corrigé le 10.12.2026' });
  await a.waitForFunction(() => document.querySelectorAll('#lg-reports .lg-report').length === 1);
  assert.equal((await box.locator('summary').textContent()).trim(), 'Signalements (1)');
  // traités : bascule
  await box.getByLabel('Voir aussi les traités').check();
  await a.waitForFunction(() => document.querySelectorAll('#lg-reports .lg-report').length === 3);
  assert.equal((await calls(a, 'letters_report_list')).pop().args.p_only_open, false);
  assert.match(await box.innerText(), /Traité le 02\.11\.2026 par Dre Fictive : corrigé/);
  assert.equal(await box.locator('.lg-report', { hasText: 'Ancien problème' }).getByRole('button', { name: /Marquer comme traité/ }).count(), 0, 'déjà traité : plus de bouton');
  assert.equal(await a.evaluate(() => window.__storage), 0);
  await a.context().close();
  ok('gestion : liste (motif en texte seul), ouverture de la lettre, « Traité » avec note, bascule des traités, compteur');

  const an = await open({ width: 1440, height: 900 }, { role: 'admin', noMigration: true }, '/app/lettres-gestion.html', '#lg-body tr');
  await an.waitForTimeout(200);
  assert.equal(await an.locator('#lg-reports').isHidden(), true);
  assert.equal(await an.locator('#lg-body tr').count(), 12);
  await an.context().close();
  ok('gestion avant la migration : rubrique masquée, tableau intact');

  // ===== 7. Tuile de The Hive =====
  const hive = '#hive-app:not([hidden]) .hex-link:not([hidden])';
  const h = await open({ width: 1440, height: 900 }, { role: 'admin', adminReports: REPORTS }, '/fr/app/index.html', hive);
  await h.waitForFunction(() => /signalement/.test(document.querySelector('[data-tool="lettres"] .hex-tag').textContent));
  assert.equal(await h.locator('[data-tool="lettres"] .hex-tag').first().textContent(), '2 à réviser · 2 signalements →');
  await h.context().close();
  const hn = await open({ width: 1440, height: 900 }, { role: 'admin', noMigration: true }, '/fr/app/index.html', hive);
  await hn.waitForFunction(() => /à réviser/.test(document.querySelector('[data-tool="lettres"] .hex-tag').textContent));
  assert.equal(await hn.locator('[data-tool="lettres"] .hex-tag').first().textContent(), '2 à réviser →', 'fonction absente : silence');
  await hn.context().close();
  const hm = await open({ width: 1440, height: 900 }, { role: 'clinician', adminReports: REPORTS }, '/fr/app/index.html', hive);
  await hm.waitForTimeout(400);
  assert.equal(await hm.locator('[data-tool="lettres"] .hex-tag').first().textContent(), 'Ouvrir →');
  assert.equal((await calls(hm, 'letters_reports_count')).length, 0, 'aucun appel pour un médecin simple');
  await hm.context().close();
  ok('tuile Lettres de The Hive : « 2 signalements » pour un administrateur, silence si la fonction manque, rien pour un médecin');

  assert.deepEqual(errors, [], 'erreurs de console ou de page : ' + errors.join(' | '));
  ok('aucune erreur de console ni violation de CSP');
} finally {
  await browser.close();
  server.close();
}
