// Calendrier de la direction : vues Liste, Semaine, Mois et Glissante (admin/calendrier.html).
// Serveur statique et réponses simulées (aucune base distante, données fictives). Nécessite Playwright :
//   NODE_PATH=/opt/node-tools/node_modules node tests/absences/calendrier-vues-ui.mjs      (captures : SHOTS_DIR=/dossier)
import http from 'node:http';
import { createRequire } from 'node:module';
import { readFile, mkdir } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { if (process.env.ALLOW_NO_BROWSER === '1') { console.log('Playwright absent : test ignoré.'); process.exit(0); } console.error('Playwright absent.'); process.exit(1); }
const ROOT = new URL('../../', import.meta.url).pathname;
const SHOTS = process.env.SHOTS_DIR || '';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
const server = http.createServer(async (req, res) => {
  const file = normalize(join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  if (!file.startsWith(ROOT)) { res.statusCode = 403; return res.end(); }
  try { res.setHeader('content-type', TYPES[extname(file)] || 'application/octet-stream'); res.end(await readFile(file)); } catch { res.statusCode = 404; res.end('404'); }
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const BASE = `http://127.0.0.1:${server.address().port}`;

const shot = async (page, name) => { if (SHOTS) { await mkdir(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, name + '.png'), fullPage: true }); } };
const MOCK = `
window.__calls = [];
const E = (id, kind, label, s, e, extra) => Object.assign({ id, kind, label, start_date: s, end_date: e, source: 'manuel', to_confirm: false, created_by_name: null, updated_by_name: null, updated_at: null }, extra || {});
const entries = [E(1, 'vacances_scolaires', 'Vacances scolaires VD : Noël', '2026-12-24', '2027-01-10', { source: 'openholidays', to_confirm: true }),
  E(3, 'ferie', 'Pont fictif', '2026-11-20', '2026-11-20'), E(4, 'presence_obligatoire', 'Séminaire fictif', '2026-11-24', '2026-11-26')];
const rpc = async (name, args) => {
  window.__calls.push({ name, args });
  const ok = (data) => ({ data, error: null });
  switch (name) {
    case 'current_role_name': return ok('direction');
    case 'admin_calendar_list': if (window.__slow) await new Promise((r) => setTimeout(r, 800)); return ok(JSON.parse(JSON.stringify(entries)));
    case 'admin_calendar_log_list': return ok([]);
    case 'admin_calendar_sync_status': return ok({ last_run: null });
    default: return ok(null);
  }
};
window.supabase = { createClient: () => ({
  auth: { getSession: async () => ({ data: { session: { user: { id: 'me' } } } }), signOut: async () => ({ error: null }) },
  rpc, functions: { invoke: async () => ({ data: null, error: null }) } }) };`;

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const errors = [];
async function open(viewport = { width: 1280, height: 900 }, extra = '', pre = null) {
  const ctx = await browser.newContext({ viewport });
  await ctx.clock.setFixedTime(new Date('2026-11-18T10:00:00'));
  await ctx.addInitScript(MOCK + extra);
  await ctx.route('**/*', (r) => (r.request().url().startsWith(BASE) ? r.continue() : r.abort()));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.goto(BASE + '/admin/calendrier.html');
  await page.locator('#ac-tool').waitFor({ state: 'visible' });
  if (pre) await pre(page);
  await page.locator('#ac-list .ac-item').first().waitFor();
  return page;
}
const view = (p, v) => p.locator(`#ac-views button[data-view="${v}"]`).click();
const cell = (p, d) => p.locator(`.ac-cell[data-day="${d}"]`);
const title = (p) => p.locator('#ac-ctitle').innerText();
const noOverflow = (p) => p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
let step = 0; const ok = (m) => console.log(`ok ${++step} - ${m}`);

try {
  let p = await open();
  // ===== Bascule des vues et mémorisation =====
  assert.equal(await p.locator('#ac-views button[aria-pressed="true"]').innerText(), 'Liste', 'Liste par défaut');
  assert.equal(await p.locator('#ac-nav').isVisible(), false);
  for (const [v, lab] of [['week', 'Semaine'], ['month', 'Mois'], ['window', 'Glissante'], ['list', 'Liste']]) {
    await view(p, v);
    assert.equal(await p.locator('#ac-views button[aria-pressed="true"]').innerText(), lab);
    assert.equal(await p.locator('#ac-list').isVisible(), v === 'list');
    assert.equal(await p.locator('#ac-list-title').isVisible(), v === 'list');
    assert.equal(await p.locator('#ac-year').isVisible(), v === 'list');
    assert.equal(await p.locator('#ac-nav').isVisible(), v !== 'list');
    assert.equal(await p.locator('#ac-winlen').isVisible(), v === 'window');
    assert.equal(await p.locator('#ac-legend').isVisible(), v !== 'list');
  }
  await view(p, 'month');
  await p.reload(); await p.locator('#ac-cal .ac-grid').waitFor();
  assert.equal(await p.getAttribute('#ac-views button[data-view="month"]', 'aria-pressed'), 'true', 'vue mémorisée');
  assert.equal(await p.evaluate(() => localStorage.getItem('onconic-ac-view')), 'month');
  await p.evaluate(() => localStorage.setItem('onconic-ac-view', 'n-importe-quoi')); await p.reload(); await p.locator('#ac-list .ac-item').first().waitFor();
  assert.equal(await p.getAttribute('#ac-views button[data-view="list"]', 'aria-pressed'), 'true', 'valeur invalide : retour à la liste');
  ok('4 vues, Liste par défaut, choix mémorisé et validé');

  // ===== Semaine =====
  await view(p, 'week');
  assert.match(await title(p), /Semaine du 16\.11\.2026 au 22\.11\.2026/);
  assert.equal(await p.locator('#ac-cal .ac-wd').count(), 7);
  assert.equal(await p.locator('#ac-cal .ac-cell').count(), 7);
  assert.match(await cell(p, '2026-11-20').innerText(), /Pont fictif/);
  assert.match(await cell(p, '2026-11-18').getAttribute('class'), /ac-today/);
  for (let i = 0; i < 5; i++) await p.click('#ac-cnext');
  assert.match(await title(p), /Semaine du 21\.12\.2026 au 27\.12\.2026/);
  const noel = cell(p, '2026-12-25');
  assert.match(await noel.innerText(), /Noël/);
  assert.equal(await noel.locator('button.ac-k-calc').count(), 0, 'férié calculé non cliquable');
  assert.equal(await noel.locator('.ac-k-calc').count(), 1);
  assert.match(await noel.locator('.ac-k-calc').getAttribute('aria-label'), /férié vaudois/);
  assert.match(await cell(p, '2026-12-24').innerText(), /à confirmer/, 'vacances importées : marqueur textuel');
  assert.match(await cell(p, '2026-12-24').locator('button.ac-ev').first().innerText(), /^V\?/);
  await p.click('#ac-ctoday');
  assert.match(await title(p), /16\.11\.2026/);
  ok('semaine : 7 colonnes, férié calculé non cliquable, à confirmer, aujourd\'hui');

  // ===== Mois =====
  await view(p, 'month');
  assert.match(await title(p), /novembre 2026/);
  for (const d of ['2026-11-24', '2026-11-25', '2026-11-26']) assert.match(await cell(p, d).innerText(), /Séminaire fictif/, d);
  assert.doesNotMatch(await cell(p, '2026-11-27').innerText(), /Séminaire/);
  assert.match(await p.locator('.ac-cell.ac-out').first().getAttribute('class'), /ac-out/);
  await p.click('#ac-cnext');
  assert.match(await title(p), /décembre 2026/);
  assert.match(await cell(p, '2026-12-26').innerText(), /Vacances scolaires/, 'multi-jours continu');
  await p.click('#ac-ctoday');
  for (let i = 0; i < 4; i++) await p.click('#ac-cnext');
  assert.match(await title(p), /mars 2027/);
  assert.match(await cell(p, '2027-03-29').innerText(), /Lundi de Pâques/, 'férié calculé d\'une autre année');
  await p.click('#ac-ctoday');
  assert.equal(await p.locator('#ac-legend li').count(), 6, 'légende');
  assert.match(await p.locator('#ac-legend').innerText(), /Présence obligatoire[\s\S]*à confirmer[\s\S]*calculé/i);
  ok('mois : entrée multi-jours sur chaque jour couvert, jours hors mois estompés');

  // ===== Glissante =====
  await view(p, 'window');
  assert.equal(await p.inputValue('#ac-winlen'), '42');
  for (const n of [28, 42, 91, 182]) {
    await p.selectOption('#ac-winlen', String(n));
    assert.equal(await p.locator('#ac-cal .ac-cell[data-day]').count(), n, `${n} jours`);
    const last = new Date(Date.UTC(2026, 10, 16 + n - 1)).toISOString().slice(0, 10), after = new Date(Date.UTC(2026, 10, 16 + n)).toISOString().slice(0, 10);
    assert.equal(await cell(p, last).count(), 1, `${n} : dernier jour`);
    assert.equal(await cell(p, after).count(), 0, `${n} : rien après la fenêtre`);
  }
  await p.selectOption('#ac-winlen', '42');
  assert.match(await title(p), /Du 16\.11\.2026 au 27\.12\.2026/);
  await p.click('#ac-cnext');
  assert.match(await title(p), /Du 23\.11\.2026 au 03\.01\.2027/, 'décalage d\'une semaine');
  await p.click('#ac-cprev'); await p.click('#ac-cprev');
  assert.match(await title(p), /Du 09\.11\.2026/);
  await p.click('#ac-ctoday');
  assert.match(await title(p), /Du 16\.11\.2026/);
  await p.selectOption('#ac-winlen', '91');
  await p.click('#ac-cnext');
  assert.match(await title(p), /Du 14\.12\.2026/, 'décalage d\'un mois, recalé sur le lundi');
  await p.click('#ac-ctoday');
  // fin de mois : pas de dérive 31 -> 28, retour au point de départ
  for (const n of ['91', '182']) {
    await view(p, 'week'); await p.click('#ac-ctoday'); await p.click('#ac-cnext'); await p.click('#ac-cnext');
    await view(p, 'window'); await p.selectOption('#ac-winlen', n);
    const t0 = await title(p);
    assert.match(t0, /Du 30\.11\.2026/);
    await p.click('#ac-cprev'); const t1 = await title(p);
    await p.click('#ac-cprev'); await p.click('#ac-cnext');
    assert.equal(await title(p), t1, `${n} : aller-retour`);
    await p.click('#ac-cnext');
    assert.equal(await title(p), t0, `${n} : retour au départ`);
    await p.click('#ac-cnext'); await p.click('#ac-cnext'); await p.click('#ac-cprev'); await p.click('#ac-cprev');
    assert.equal(await title(p), t0, `${n} : deux mois puis retour`);
  }
  await p.selectOption('#ac-winlen', '42'); await p.click('#ac-ctoday');
  ok('glissante : durées 28, 42, 91, 182, navigation et Aujourd\'hui');

  // ===== Clics, filtres =====
  await view(p, 'month');
  await cell(p, '2026-11-20').locator('button.ac-ev').click();
  assert.equal(await p.inputValue('#ac-label'), 'Pont fictif');
  assert.equal(await p.locator('#ac-form-title').innerText(), 'Modifier l\'entrée');
  await cell(p, '2026-11-10').locator('.ac-num').click();
  assert.equal(await p.inputValue('#ac-start'), '2026-11-10');
  assert.equal(await p.inputValue('#ac-end'), '2026-11-10');
  assert.equal(await p.inputValue('#ac-label'), '', 'modification abandonnée, formulaire d\'ajout');
  assert.equal(await p.evaluate(() => document.activeElement.id), 'ac-label');
  assert.equal((await p.evaluate(() => window.__calls.filter((c) => c.name === 'admin_calendar_save').length)), 0, 'rien n\'est envoyé');
  await p.selectOption('#ac-filter-kind', 'ferie');
  assert.doesNotMatch(await p.locator('#ac-cal').innerText(), /Séminaire/);
  assert.match(await p.locator('#ac-cal').innerText(), /Pont fictif/);
  await p.selectOption('#ac-filter-kind', '');
  await p.fill('#ac-q', 'seminaire');
  assert.doesNotMatch(await p.locator('#ac-cal').innerText(), /Pont fictif/);
  assert.match(await p.locator('#ac-cal').innerText(), /Séminaire/);
  await p.fill('#ac-q', 'zzz');
  assert.match(await p.locator('#ac-cal').innerText(), /Aucune entrée pour ces critères\./);
  await p.fill('#ac-q', '');
  assert.doesNotMatch(await p.locator('#ac-cal').innerText(), /Aucune entrée/);
  // enregistrement d'une entrée hors période : l'affichage suit
  await p.selectOption('#ac-kind', 'evenement'); await p.fill('#ac-label', 'Test fictif'); await p.fill('#ac-start', '2027-02-10'); await p.fill('#ac-end', '2027-02-10');
  await p.click('#ac-save');
  await p.waitForFunction(() => /février 2027/.test(document.getElementById('ac-ctitle').textContent));
  await view(p, 'window'); await p.click('#ac-ctoday');
  await p.fill('#ac-label', 'Test fictif'); await p.fill('#ac-start', '2027-05-05'); await p.fill('#ac-end', '2027-05-05');
  await p.click('#ac-save');
  await p.waitForFunction(() => /Du 03\.05\.2027/.test(document.getElementById('ac-ctitle').textContent));
  ok('clic sur une entrée : édition ; clic sur un jour vide : dates préremplies ; filtres');
  await p.context().close();

  // ===== Téléphone =====
  p = await open({ width: 390, height: 800 });
  for (const v of ['week', 'month', 'window']) { await view(p, v); assert.ok(await noOverflow(p), `390 px sans débordement : ${v}`); }
  await view(p, 'month');
  const c24 = cell(p, '2026-11-24');
  assert.equal(await c24.locator('.ac-ev').first().innerText(), 'P', 'pastille de lettre');
  assert.equal((await c24.boundingBox()).height >= 44, true, 'cible d\'au moins 44 px');
  await c24.click();
  assert.equal(await p.evaluate(() => document.activeElement.id), 'ac-day', 'panneau du jour focalisé');
  assert.match(await p.locator('#ac-day').innerText(), /Séminaire fictif/);
  await p.locator('#ac-day').getByRole('button', { name: 'Modifier' }).click();
  assert.equal(await p.inputValue('#ac-label'), 'Séminaire fictif');
  await shot(p, 'calendrier-vues-mobile');
  await p.context().close();
  ok('390 px : pas de débordement, pastilles, panneau du jour, modification');

  // ===== Robustesse : stockage en exception, matchMedia ancien, pas d'état vide transitoire =====
  p = await open(undefined, `Storage.prototype.getItem = () => { throw new Error('stockage refusé'); };`);
  assert.equal(await p.getAttribute('#ac-views button[data-view="list"]', 'aria-pressed'), 'true');
  await view(p, 'month'); await p.locator('#ac-cal .ac-grid').waitFor();
  await p.context().close();
  p = await open({ width: 390, height: 800 }, `const mm = window.matchMedia.bind(window); window.matchMedia = (q) => { const r = mm(q); return { get matches() { return r.matches; }, addListener() { window.__legacyListener = true; } }; };`);
  assert.equal(await p.evaluate(() => window.__legacyListener), true, 'addListener utilisé');
  await view(p, 'month'); await p.locator('#ac-cal .ac-grid').waitFor();
  await p.context().close();
  p = await open(undefined, 'window.__slow = true;', async (pg) => assert.doesNotMatch(await pg.locator('#ac-list').innerText(), /Aucune entrée/, 'pas d\'état vide avant les données'));
  await p.context().close();
  ok('localStorage en exception, matchMedia sans addEventListener, pas de « Aucune entrée » transitoire');
} finally { await browser.close(); server.close(); }
if (errors.length) { console.error('Erreurs de page :\n' + errors.join('\n')); process.exit(1); }
console.log('Vues du calendrier : tout est passé.');
