// Page de gestion des lettres (app/lettres-gestion.html), outils d'import déplacés depuis app/lettres.html (qui ne garde que la consultation) : filtres, sélection de tous les résultats,
// sélection conservée entre pages, aperçu du lot, administrateur par clinique, accès refusé. Serveur statique et réponses simulées.
// Nécessite Playwright : node tests/absences/lettres-gestion-ui.mjs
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

// Réponses simulées : N lettres fictives, filtres, tri, décomptes et identifiants calculés comme le ferait le serveur
const MOCK = `
const S = window.__SCEN;
const COV = ['ls_code', 'ls_sans_lim', 'ls_sans_code', 'art71a', 'art71b', 'autre'];
const CODE = { ls_code: '21251.01', ls_sans_lim: 'LS, sans LIM', ls_sans_code: 'LS, sans code d’indication', art71a: 'Hors limitation LS – art. 71a OAMal', art71b: 'Hors limitation LS – art. 71b OAMal', autre: '' };
const rows = Array.from({ length: S.n }, (_, i) => {
  const id = i + 1, cov = COV[i % 6], keytruda = i % 4 === 0, substance = keytruda ? 'pembrolizumab' : 'osimertinib';
  return { id, position: id, file: 'l' + id + '.docx', title: 'Lettre ' + String(id).padStart(3, '0') + ' ' + substance, clinic: ['Thoracique', 'Urologie', 'Sénologie'][i % 3],
    diagnosis: 'CBNPC', markers: '', lines: ['1L'], trial: '', keywords: '', note: null, coverage: [cov], updated_at: '2026-12-0' + (1 + i % 9) + 'T10:00:00Z',
    drugs: [{ substance, brand: keytruda ? 'Keytruda' : 'Tagrisso', company: 'Firme fictive', code: CODE[cov], route: 'IV', offLabel: cov === 'art71a', art71: cov.startsWith('art71') ? cov.slice(5) : null }],
    html: '<table><tr><th>Substance</th><th>Nom commercial</th><th>Code d’indication</th></tr><tr><td><p>' + substance + '</p></td><td><p>' + (keytruda ? 'Keytruda' : 'Tagrisso') + '</p><p>Firme fictive</p></td><td><p>' + CODE[cov] + '</p></td></tr></table><p>Texte de la lettre ' + id + '.</p>' };
});
window.__rows = rows; window.__calls = [];
const key = (s) => String(s || '').normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase();
const match = (r, f) => (!f.clinics || f.clinics.some((c) => key(c) === key(r.clinic)))
  && (!f.coverage || f.coverage.some((c) => r.coverage.includes(c)))
  && (!f.brand || r.drugs.some((d) => key(d.brand).includes(key(f.brand))))
  && (!f.q || f.q.split(/\\s+/).every((w) => key(r.title).includes(key(w))))
  && (!f.managed || S.my === null || S.my.some((c) => key(c) === key(r.clinic)));
const without = (f, k) => { const o = { ...f }; delete o[k]; return o; };
const tally = (list, fn) => { const m = {}; list.forEach((r) => fn(r).forEach((v) => { m[v] = (m[v] || 0) + 1; })); return Object.entries(m).map(([v, n]) => ({ v, n })); };
const builder = (table) => {
  let ids = null, from = null, to = null;
  const run = () => {
    let out = table === 'letters' ? rows : [];
    if (table === 'letters_meta') return { data: { source_file: 'fictif.xlsx', imported_at: '2026-11-01T10:00:00Z', row_count: rows.length }, error: null };
    if (table === 'profiles') return { data: { role: 'admin' }, error: null };
    if (ids) out = out.filter((r) => ids.includes(r.id));
    if (from != null) out = out.slice(from, to + 1);
    return { data: out, error: null };
  };
  const q = { select: () => q, order: () => q, eq: (c, v) => { ids = [v]; return q; }, in: (c, v) => { ids = v; return q; }, range: (a, b) => { from = a; to = b; return q; }, limit: () => q,
    single: async () => { const r = run(); return Array.isArray(r.data) ? (r.data.length ? { data: r.data[0], error: null } : { data: null, error: { message: 'introuvable' } }) : r; },
    maybeSingle: async () => { const r = run(); return Array.isArray(r.data) ? { data: r.data[0] || null, error: null } : r; },
    then: (ok, ko) => Promise.resolve(run()).then(ok, ko) };
  return q;
};
const sb = {
  auth: { getSession: async () => ({ data: { session: { user: { id: 'me' } } } }), signOut: async () => ({ error: null }) },
  from: builder,
  rpc: async (name, a) => {
    window.__calls.push({ name, args: a });
    const f = (a && a.p_filters) || {};
    if (name === 'letters_is_admin_any') return { data: S.admin, error: null };
    if (name === 'letters_my_clinics') return { data: S.my, error: null };
    if (name === 'has_tool') return { data: true, error: null };
    if (name === 'letters_list') {
      const hit = rows.filter((r) => match(r, f)); const desc = a.p_sort.startsWith('-'), k = a.p_sort.replace('-', '');
      hit.sort((x, y) => (k === 'title' || k === 'clinic' ? String(x[k]).localeCompare(String(y[k])) : k === 'updated_at' ? x.updated_at.localeCompare(y.updated_at) : x.position - y.position) * (desc ? -1 : 1) || x.id - y.id);
      return { data: hit.slice(a.p_offset, a.p_offset + a.p_limit).map((r) => ({ ...r, html: undefined, total: hit.length })), error: null };
    }
    if (name === 'letters_facets') return { data: { total: rows.filter((r) => match(r, f)).length,
      clinics: tally(rows.filter((r) => match(r, without(f, 'clinics'))), (r) => [r.clinic]), coverage: tally(rows.filter((r) => match(r, without(f, 'coverage'))), (r) => r.coverage),
      lines: [{ v: '1L', n: rows.length }], routes: [{ v: 'IV', n: rows.length }], substances: [{ v: 'pembrolizumab', n: 30 }, { v: 'osimertinib', n: 90 }],
      brands: [{ v: 'Keytruda', n: 30 }], companies: [{ v: 'Firme fictive', n: rows.length }] }, error: null };
    if (name === 'letters_trash') return { data: [{ version_id: 9, title: 'Lettre supprimée fictive', clinic: 'Urologie', created_at: '2026-12-01T10:00:00Z', author: 'Test' }], error: null };
    if (name === 'letters_ids') return { data: rows.filter((r) => match(r, f)).map((r) => r.id), error: null };
    if (name === 'letters_integrity') return { data: { no_drugs: { n: 1, items: [{ id: 7, title: 'Lettre sans tableau', clinic: 'Urologie', file: 'x.docx' }] }, no_clinic: { n: 0, items: [] }, no_line: { n: 0, items: [] },
      coverage_autre: { n: 0, items: [] }, dup_file: { n: 0, items: [] }, dup_title: { n: 0, items: [] }, dup_position: { n: 0, items: [] } }, error: null };
    if (name === 'letters_batch_begin') return { data: 7, error: null };
    if (name === 'letters_batch_apply') return { data: { applied: a.p_items.length, skipped: [] }, error: null };
    if (name === 'letters_batch_close') return { data: null, error: null };
    if (name === 'letters_batch_list') return { data: [], error: null };
    return { data: null, error: null };
  },
};
window.supabase = { createClient: () => sb };`;

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const errors = [];
async function open(viewport, path, scen) {
  const ctx = await browser.newContext({ viewport });
  await ctx.addInitScript(`window.__SCEN = ${JSON.stringify(scen)};` + MOCK);
  await ctx.route('**/*', (r) => (r.request().url().startsWith(BASE) ? r.continue() : r.abort()));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.goto(BASE + path);
  return page;
}
let step = 0; const ok = (m) => console.log(`ok ${++step} - ${m}`);
const calls = (p, name) => p.evaluate((n) => window.__calls.filter((c) => c.name === n), name);
const expected = (p, fnSrc) => p.evaluate((src) => window.__rows.filter(new Function('r', 'return ' + src)).length, fnSrc);
const confirmDialog = async (p, label) => { await p.locator('dialog.oc-dialog[open]').getByRole('button', { name: label }).click(); };

try {
  // ===== Administrateur global =====
  const g = await open({ width: 1440, height: 900 }, '/app/lettres-gestion.html', { n: 120, admin: true, my: null });
  await g.locator('#lg-tool').waitFor({ state: 'visible' });
  await g.locator('#lg-body tr').first().waitFor();
  assert.equal(await g.locator('#lg-body tr').count(), 50, '50 lignes par page');
  assert.match(await g.locator('#lg-count').innerText(), /^120 lettres correspondent/);
  assert.match(await g.locator('#lg-page-info').innerText(), /Page 1 sur 3/);
  assert.equal(await g.locator('#lg-back').innerText(), '← Consulter les lettres');
  assert.equal(await g.locator('table.lg-table caption').count(), 1, 'tableau sémantique avec légende');
  assert.equal(await g.locator('#lg-count[aria-live=polite]').count(), 1, 'nombre de résultats annoncé');
  assert.ok(await g.locator('#lg-body input[type=checkbox][aria-label^="Sélectionner"]').count() === 50, 'cases étiquetées');
  // Cibles tactiles de 44 px
  const small = await g.evaluate(() => [...document.querySelectorAll('#lg-body .lg-pick, #lg-body .lg-open, .lg-bar .btn, .lg-check')].filter((e) => e.getBoundingClientRect().height < 43.5).length);
  assert.equal(small, 0, 'cibles de 44 px');
  ok('Gestion : 50 lignes par page, nombre annoncé, tableau et cases étiquetés, cibles de 44 px');

  // Filtre clinique + adresse
  await g.locator('#lg-f-clinics label', { hasText: 'Urologie' }).locator('input').check();
  await g.waitForFunction(() => /^40 lettres/.test(document.getElementById('lg-count').textContent));
  assert.match(g.url(), /clinic=Urologie/);
  assert.equal(await g.locator('#lg-body tr').count(), 40);
  assert.match(await g.locator('#lg-f-coverage label', { hasText: 'Art. 71b' }).innerText(), /\(7\)|\(6\)|\(\d+\)/, 'décomptes affichés');
  // Combinaison art. 71b + Keytruda + clinique : liste exacte et « sélectionner les N résultats » = N
  await g.locator('#lg-f-coverage label', { hasText: 'Art. 71b' }).locator('input').check();
  await g.fill('#lg-brand', 'keytruda');
  const n = await expected(g, "r.clinic === 'Urologie' && r.coverage.includes('art71b') && r.drugs[0].brand === 'Keytruda'");
  assert.ok(n > 0);
  await g.waitForFunction((n) => document.getElementById('lg-count').textContent.startsWith(n + ' lettre'), n);
  assert.equal(await g.locator('#lg-body tr').count(), n);
  assert.match(g.url(), /cov=art71b/); assert.match(g.url(), /brand=keytruda/);
  await g.locator('#lg-selall').click();
  await g.waitForFunction((n) => document.getElementById('lg-selcount').textContent.startsWith(n + ' lettre'), n);
  assert.equal(await g.locator('#lg-body input:checked').count(), n);
  const ids = (await calls(g, 'letters_ids')).at(-1).args.p_filters;
  assert.deepEqual([ids.clinics, ids.coverage, ids.brand, ids.managed], [['Urologie'], ['art71b'], 'keytruda', true]);
  ok(`Gestion : filtres clinique + art. 71b + Keytruda reflétés dans l'adresse, ${n} lettres, « sélectionner les ${n} résultats » donne ${n}`);

  // Changer de filtre avec une sélection : confirmation (refus puis acceptation)
  await g.locator('#lg-f-coverage label', { hasText: 'Art. 71b' }).locator('input').uncheck();
  await confirmDialog(g, 'Annuler');
  await g.waitForFunction(() => [...document.querySelectorAll('#lg-f-coverage label')].find((l) => /71b/.test(l.textContent)).querySelector('input').checked, null, { timeout: 3000 }).catch(() => assert.fail('filtre non rétabli après refus'));
  assert.match(await g.locator('#lg-selcount').innerText(), new RegExp('^' + n + ' lettre'));
  await g.locator('#lg-reset').click();
  await confirmDialog(g, 'Continuer');
  await g.waitForFunction(() => /^120 lettres/.test(document.getElementById('lg-count').textContent));
  assert.match(await g.locator('#lg-selcount').innerText(), /Aucune lettre/);
  assert.equal(await g.locator('#lg-brand').inputValue(), '');
  ok('Gestion : changement de filtre avec sélection demande confirmation (refus : rien ne change), réinitialisation');

  // Sélection conservée entre les pages et au changement de tri
  await g.locator('#lg-body tr').nth(0).locator('input').check();
  await g.locator('#lg-body tr').nth(1).locator('input').check();
  await g.locator('#lg-next').click();
  await g.waitForFunction(() => /Page 2 sur 3/.test(document.getElementById('lg-page-info').textContent));
  await g.locator('#lg-body tr').nth(0).locator('input').check();
  assert.match(await g.locator('#lg-selcount').innerText(), /^3 lettres/);
  await g.locator('th[data-sort=title] button').click();   // tri par défaut croissant : un clic donne décroissant
  await g.waitForFunction(() => document.querySelector('th[data-sort=title]').getAttribute('aria-sort') === 'descending');
  assert.match(g.url(), /sort=-title/);
  assert.match(await g.locator('#lg-selcount').innerText(), /^3 lettres/, 'sélection conservée après le tri');
  await g.waitForFunction(() => /Page 1 sur 3/.test(document.getElementById('lg-page-info').textContent));   // le tri revient à la première page
  await g.locator('#lg-pickpage').check();
  assert.match(await g.locator('#lg-selcount').innerText(), /^5[0-3] lettres/);
  await g.locator('#lg-selnone').click();
  assert.match(await g.locator('#lg-selcount').innerText(), /Aucune lettre/);
  ok('Gestion : sélection conservée entre pages et au changement de tri, case de page, tout désélectionner');

  // Panneau latéral
  await g.locator('#lg-body .lg-open').first().click();
  await g.locator('#sv-body .lt-letter').waitFor();
  assert.match(await g.locator('#sv-body').innerText(), /Texte de la lettre/);
  assert.ok(await g.getByRole('button', { name: 'Copier la lettre' }).isVisible());
  assert.ok(await g.getByRole('button', { name: 'Modifier', exact: true }).isVisible() && await g.getByRole('button', { name: 'Historique' }).isVisible());
  assert.equal(await g.locator('#lg-body tr.is-active').count(), 1);
  // Flèche bas : ligne suivante
  await g.locator('#lg-body .lg-open').first().focus();
  await g.keyboard.press('ArrowDown');
  assert.equal(await g.evaluate(() => document.activeElement.closest('tr') === document.querySelectorAll('#lg-body tr')[1]), true);
  ok('Gestion : panneau latéral avec les actions de la lettre, navigation clavier entre les lignes');

  // Lot sur la sélection : aperçu, puis application par paquets (letters_batch_begin, letters_batch_apply, letters_batch_close)
  await g.locator('#lg-reset').click().catch(() => {});
  await g.locator('#lg-f-coverage label', { hasText: 'Art. 71b' }).locator('input').check();
  await g.waitForFunction(() => /^20 lettres/.test(document.getElementById('lg-count').textContent));
  await g.locator('#lg-selall').click();
  await g.waitForFunction(() => /^20 lettres s/.test(document.getElementById('lg-selcount').textContent));
  await g.locator('#lg-bulk-open').click();
  await g.waitForFunction(() => /porte sur 20 lettres/.test(document.getElementById('lg-bulk-info').textContent));
  await g.fill('#lt-subst-body input[aria-label="Substance"]', 'pembro');
  const info = await g.locator('#lt-subst-body .muted').nth(1).innerText();
  const nKey = await expected(g, "r.coverage.includes('art71b') && r.drugs[0].substance === 'pembrolizumab'");
  assert.match(info, new RegExp('^' + nKey + ' lettres? contiennent'), 'seules les lettres de la sélection sont visées : ' + info);
  await g.selectOption('#lt-subst-body select[aria-label="Ancien nom commercial"]', 'Keytruda');
  await g.fill('#lt-subst-body input[aria-label="Nouveau nom commercial"]', 'Keytruda (nouveau)');
  await g.getByRole('button', { name: 'Aperçu' }).click();
  await g.locator('.lt-bulk-list li').first().waitFor();
  assert.equal(await g.locator('.lt-bulk-list li').count(), nKey);
  assert.match(await g.locator('.lt-bulk-diff').first().innerText(), /Keytruda.*→.*Keytruda \(nouveau\)/);
  assert.equal(await g.evaluate(() => window.__calls.filter((c) => /^letters_batch_/.test(c.name) || c.name === 'letters_patch').length), 0, 'aucune écriture avant « Appliquer »');
  await g.getByRole('button', { name: /^Appliquer à/ }).click();
  await confirmDialog(g, 'Appliquer');
  await g.waitForFunction(() => /Lot n° 7/.test(document.querySelector('.lt-bulk-report').textContent));
  assert.equal((await calls(g, 'letters_batch_begin')).length, 1);
  const applies = await calls(g, 'letters_batch_apply');
  assert.equal(applies.reduce((n, c) => n + c.args.p_items.length, 0), nKey);
  assert.ok(applies.every((c) => c.args.p_items.every((i) => /Keytruda \(nouveau\)/.test(JSON.stringify(i.drugs)) && typeof i.base === 'string')));
  assert.equal((await calls(g, 'letters_batch_close')).length, 1);
  assert.equal((await calls(g, 'letters_patch')).length + (await calls(g, 'letters_log_change')).length, 0, 'plus de letters_patch ni de journal par lettre');
  ok(`Gestion : lot sur la sélection de 20 lettres, ${nKey} concernées, aperçu avant/après, application par paquets (lot n° 7, ${nKey} lettres)`);

  // Le lot ne survit pas à un changement de sélection : « Tout désélectionner » puis changement de filtre referment le panneau
  assert.equal(await g.locator('#lg-bulk').isVisible(), true);
  await g.locator('#lg-selnone').click();
  assert.equal(await g.locator('#lg-bulk').isVisible(), false, 'panneau de lot fermé après « Tout désélectionner »');
  await g.locator('#lg-selall').click();
  await g.waitForFunction(() => /^20 lettres s/.test(document.getElementById('lg-selcount').textContent));
  await g.locator('#lg-bulk-open').click();
  await g.waitForFunction(() => /porte sur 20 lettres/.test(document.getElementById('lg-bulk-info').textContent));
  await g.locator('#lg-f-coverage label', { hasText: 'Art. 71b' }).locator('input').uncheck();
  await confirmDialog(g, 'Continuer');
  await g.waitForFunction(() => /^120 lettres/.test(document.getElementById('lg-count').textContent));
  assert.equal(await g.locator('#lg-bulk').isVisible(), false, 'panneau de lot fermé après changement de filtre');
  assert.equal(await g.locator('#lg-bulk-open').isDisabled(), true);
  ok('Gestion : le panneau de lot se referme dès que la sélection change');

  // Valeur choisie dans la liste : filtre exact ; saisie libre : « contient » ; listes de diagnostics et de marqueurs
  const lastFilters = async () => (await calls(g, 'letters_list')).at(-1).args.p_filters;
  await g.evaluate(() => { const i = document.getElementById('lg-sub'); i.value = 'pembrolizumab'; i.dispatchEvent(new Event('input')); });
  await g.waitForFunction(() => window.__calls.filter((c) => c.name === 'letters_list').at(-1).args.p_filters.substance_exact === 'pembrolizumab');
  assert.equal((await lastFilters()).substance, undefined);
  assert.match(g.url(), /sub_x=pembrolizumab/);
  await g.fill('#lg-sub', 'pembro');
  await g.waitForFunction(() => window.__calls.filter((c) => c.name === 'letters_list').at(-1).args.p_filters.substance === 'pembro');
  assert.equal((await lastFilters()).substance_exact, undefined);
  assert.ok(await g.locator('#dx-list option').count() > 0 && await g.locator('#mk-list').count() === 1, 'listes dx-list et mk-list alimentées');
  // Un délai par champ : deux champs remplis coup sur coup gardent chacun leur valeur
  await g.fill('#lg-dx', 'CBNPC'); await g.fill('#lg-mk', 'EGFR');
  await g.waitForFunction(() => { const f = window.__calls.filter((c) => c.name === 'letters_list').at(-1).args.p_filters; return f.diagnosis === 'CBNPC' && f.marker === 'EGFR'; });
  await g.locator('#lg-reset').click();
  await g.waitForFunction(() => document.getElementById('lg-sub').value === '' && document.getElementById('lg-dx').value === '');
  // Accord du pluriel
  await g.fill('#lg-q', 'Lettre 007');
  await g.waitForFunction(() => /^1 lettre correspond/.test(document.getElementById('lg-count').textContent));
  assert.equal(await g.locator('#lg-selall').innerText(), 'Sélectionner le résultat');
  await g.locator('#lg-reset').click();
  await g.waitForFunction(() => /^120 lettres/.test(document.getElementById('lg-count').textContent));
  assert.equal(await g.locator('#lg-selall').innerText(), 'Sélectionner les 120 résultats');
  ok('Gestion : filtre exact sur valeur choisie, saisie libre « contient », un délai par champ, listes dx/mk, pluriel');

  // Rapport d'intégrité
  await g.locator('#lg-integrity').click();
  await g.locator('#lg-integrity-out summary', { hasText: 'Sans médicament reconnu : 1' }).waitFor();
  await g.locator('#lg-integrity-out .lg-open', { hasText: 'Lettre sans tableau' }).click();
  await g.locator('#sv-body .sv-title').waitFor();
  ok('Gestion : rapport d\'intégrité par catégorie, lien vers la lettre');

  // Outils d'import déplacés ici : sections repliables, dépôt Word refusé hors .docx, export complet, corbeille
  for (const id of ['lg-t-import', 'lg-t-drop', 'lg-t-export', 'lt-trash']) assert.equal(await g.locator('details#' + id).count(), 1, id);
  assert.equal(await g.locator('#lg-tools #lt-index, #lg-tools #lt-docx, #lg-tools #ug-import, #lg-tools #lt-drop, #lg-tools #lt-export, #lg-tools #lt-issues').count(), 6);
  assert.equal(await g.locator('#lg-tools details[open]').count(), 0, 'sections repliées par défaut');
  await g.locator('#lg-t-drop summary').click();
  await g.locator('#lt-drop-input').setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
  await g.waitForFunction(() => /Déposez des fichiers Word/.test(document.getElementById('lt-drop-msg').textContent));
  await g.locator('#lt-trash summary').click();
  await g.waitForFunction(() => window.__calls.some((c) => c.name === 'letters_trash'));
  await g.locator('#lt-trash-body li', { hasText: 'Lettre supprimée fictive' }).waitFor();
  await g.locator('#lg-t-export summary').click();
  await g.locator('#lt-export').click();
  await g.waitForFunction(() => /Export impossible|exportée/.test(document.getElementById('lt-export-msg').textContent));   // ExcelJS (réseau externe) est bloqué ici : seul le chemin d'erreur est vérifiable
  assert.equal(await g.locator('#lg-body tr').count() > 0, true);
  ok('Gestion : outils d\'import présents et repliés, dépôt Word contrôlé, corbeille lue à l\'ouverture, export complet lancé');

  // ===== Page de gestion sur téléphone : lettre sous le tableau, pas de débordement de la page =====
  const m = await open({ width: 390, height: 844 }, '/app/lettres-gestion.html', { n: 120, admin: true, my: null });
  await m.locator('#lg-body tr').first().waitFor();
  await m.locator('#lg-body .lg-open').first().click();
  await m.locator('#lg-inline .lt-letter').waitFor();
  assert.equal(await m.locator('#sv-detail').isVisible(), false);
  assert.ok((await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 1, 'pas de défilement horizontal de la page');
  ok('Gestion, téléphone : lettre ouverte sous le tableau, pas de débordement');

  // ===== Administrateur par clinique =====
  const c = await open({ width: 1440, height: 900 }, '/app/lettres-gestion.html', { n: 120, admin: true, my: ['Thoracique'] });
  await c.locator('#lg-body tr').first().waitFor();
  assert.match(await c.locator('#lg-scope').innerText(), /Vous administrez les lettres de : Thoracique/);
  assert.match(c.url(), /clinic=Thoracique/, 'liste filtrée sur ses cliniques par défaut');
  assert.equal(await c.locator('#lg-f-clinics label', { hasText: 'Thoracique' }).locator('input').isChecked(), true);
  assert.match(await c.locator('#lg-count').innerText(), /^40 lettres/);
  await c.locator('#lg-selall').click();
  await c.waitForFunction(() => /^40 lettres s/.test(document.getElementById('lg-selcount').textContent));
  assert.equal((await calls(c, 'letters_ids')).at(-1).args.p_filters.managed, true);
  // Toutes les cliniques visibles : cases des autres cliniques désactivées, case de page limitée aux lettres gérées
  await c.locator('#lg-selnone').click();
  await c.locator('#lg-f-clinics label', { hasText: 'Thoracique' }).locator('input').uncheck();
  await c.waitForFunction(() => /^120 lettres/.test(document.getElementById('lg-count').textContent));
  const states = await c.evaluate(() => [...document.querySelectorAll('#lg-body tr')].map((tr) => [tr.children[3].textContent, tr.querySelector('input').disabled]));
  assert.ok(states.every(([clinic, disabled]) => disabled === (clinic !== 'Thoracique')), 'seules les lettres de Thoracique sont sélectionnables');
  await c.locator('#lg-pickpage').check();
  const picked = await c.evaluate(() => document.querySelectorAll('#lg-body input:checked:not(#lg-pickpage)').length);
  assert.equal(picked, states.filter(([cl]) => cl === 'Thoracique').length);
  await c.locator('#lg-selall').click();
  await c.waitForFunction(() => /^40 lettres s/.test(document.getElementById('lg-selcount').textContent));
  assert.match(await c.locator('#lg-selmsg').innerText(), /40 lettres sélectionnées sur 120 : les autres ne sont pas dans vos cliniques/);
  await c.locator('#lg-bulk-open').click();
  await c.waitForFunction(() => /porte sur 40 lettres/.test(document.getElementById('lg-bulk-info').textContent));
  assert.equal(await c.locator('#lg-tools').count(), 1, 'outils d\'import présents pour un administrateur par clinique');
  assert.equal(await c.locator('#lg-body tr input:disabled').count() > 0, true, 'lettres des autres cliniques non sélectionnables');
  ok('Gestion, administrateur par clinique : filtré sur ses cliniques, sélection, lot et « tous les résultats » limités aux lettres gérées');

  // ===== Accès refusé : redirection vers la consultation =====
  const d = await open({ width: 1440, height: 900 }, '/app/lettres-gestion.html', { n: 5, admin: false, my: [] });
  await d.waitForURL('**/app/lettres.html');
  ok('Gestion : accès refusé sans droit, redirection vers lettres.html');

  // ===== Page de consultation : lien, badge Art. 71 réel, plus de limite à 1000 lettres =====
  const l = await open({ width: 1440, height: 900 }, '/app/lettres.html', { n: 1200, admin: true, my: null });
  await l.locator('#ug-results .lt-card').first().waitFor();
  assert.equal(await l.locator('#lt-manage').isVisible(), true);
  assert.equal(await l.locator('#lt-manage').getAttribute('href'), '/app/lettres-gestion.html');
  assert.match(await l.locator('#ug-count').innerText(), /^1200 lettres/, 'les 1200 lettres sont chargées (pages de 1000)');
  await l.fill('#q', 'Lettre 005 ');
  await l.locator('#ug-results .lt-card').first().waitFor();
  const badges = await l.evaluate(() => { const o = {}; ['Lettre 005', 'Lettre 004', 'Lettre 010'].forEach((t) => { document.getElementById('q').value = t; document.getElementById('q').dispatchEvent(new Event('input')); o[t] = [...document.querySelectorAll('#ug-results .lt-card .ug-warn')].map((b) => b.textContent); }); return o; });
  assert.deepEqual(badges['Lettre 005'], ['Art. 71b OAMal']);   // id 5 : i = 4, base art71b
  assert.deepEqual(badges['Lettre 004'], ['Art. 71a OAMal']);   // id 4 : i = 3, base art71a
  const none = await open({ width: 1440, height: 900 }, '/app/lettres.html', { n: 5, admin: false, my: [] });
  await none.locator('#ug-results .lt-card').first().waitFor();
  assert.equal(await none.locator('#lt-manage').isVisible(), false);
  assert.equal(await none.locator('#ug-admin').count(), 0);
  assert.equal(await l.locator('a[href="/app/lettres-gestion.html"]').count(), 1, 'un seul lien « Gérer les lettres »');
  // La consultation ne contient plus aucun outil d'administration, même pour un administrateur global
  for (const sel of ['#ug-admin', '#lt-drop', '#lt-editors', '#lt-export', '#lt-trash', '#lt-subst', '#lt-subst-body', '#ug-import', '#lt-issues', '#lt-scope', '#lt-index', '#lt-docx']) assert.equal(await l.locator(sel).count(), 0, sel + ' absent de la consultation');
  assert.equal(await l.evaluate(() => typeof window.LettersBulk), 'undefined', 'lettres-bulk non chargé en consultation');
  const html = await l.content();
  assert.ok(!/lettres-bulk|exceljs|jszip|mammoth/i.test(html), 'aucune bibliothèque de gestion en consultation');
  await l.locator('#ug-results .lt-card summary').first().click();
  await l.locator('#sv-body .lt-letter').waitFor();
  assert.ok(await l.getByRole('button', { name: 'Copier la lettre' }).isVisible() && await l.getByRole('button', { name: 'Télécharger le Word' }).isVisible());
  for (const name of ['Modifier', 'Supprimer', 'Historique']) assert.equal(await l.getByRole('button', { name }).count(), 0, name + ' réservé à la gestion');
  const cl = await open({ width: 1440, height: 900 }, '/app/lettres.html', { n: 5, admin: true, my: ['Thoracique'] });
  await cl.locator('#ug-results .lt-card').first().waitFor();
  assert.equal(await cl.locator('#lt-manage').isVisible(), true, 'lien aussi pour un administrateur par clinique');
  ok('Consultation : lien « Gérer les lettres » pour tout administrateur, badge Art. 71 réel, 1200 lettres chargées');

  // ===== LetterParse dans un vrai DOM =====
  const parse = await open({ width: 800, height: 600 }, '/app/lettres.html', { n: 1, admin: false, my: [] });
  const res = await parse.evaluate(() => {
    const t = (head, code) => `<table><tr><th>${head[0]}</th><th>${head[1]}</th>${head[2] ? '<th>' + head[2] + '</th>' : ''}</tr><tr><td><p>Pembrolizumab</p><p>200 mg</p></td><td><p>Keytruda</p><p>MSD</p></td><td><p>${code}</p></td></tr></table>`;
    const d = (h) => window.LetterParse.drugs(h);
    return {
      a: d(t(["Substance", "Nom", "Code d'indication"], 'art. 71c OAMal')),
      b: d(t(['Médicament demandé', 'Nom commercial', ''], '21251.01')),
      c: d(t(['Substance et posologie', 'Marque', 'Code'], '')),
      none: d('<table><tr><th>Date</th><th>Lieu</th></tr><tr><td>1</td><td>2</td></tr></table><p>Texte</p>'),
      noTable: d('<p>Sans tableau</p>')
    };
  });
  assert.equal(res.a[0].art71, 'c'); assert.equal(res.a[0].substance, 'Pembrolizumab'); assert.equal(res.a[0].offLabel, false);
  assert.equal(res.b.length, 1); assert.equal(res.b[0].art71, null); assert.equal(res.b[0].code, '21251.01');
  assert.equal(res.c.length, 1); assert.equal(res.c[0].code, ''); assert.equal(res.c[0].art71, null);
  assert.deepEqual([res.none, res.noTable], [[], []]);
  ok('LetterParse (DOM réel) : trois variantes d\'en-tête, art71, tableau absent, code vide');

  assert.deepEqual(errors, [], 'aucune erreur JavaScript ni console');
  ok('aucune erreur de console');
} finally { await browser.close(); server.close(); }
