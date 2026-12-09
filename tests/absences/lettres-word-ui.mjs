// Word d'une lettre (étape 5a) : régénération avec contrôle (réussi, écart, Word d'origine illisible), aperçu et téléchargement, dépôt d'un Word
// avec comparaison et trois choix, conflit, comparaison de deux versions, lot docx_regen avec annulation, clavier, aria-live, téléphone.
// Serveur statique et réponses simulées (aucun accès réseau). JSZip réel servi à la place du CDN (NODE_PATH=/opt/node-tools/node_modules),
// mammoth remplacé par fixtures/mammoth-lite.js : l'ouverture dans Microsoft Word n'est pas testée ici.
// Nécessite Playwright : NODE_PATH=/opt/node-tools/node_modules node tests/absences/lettres-word-ui.mjs
import http from 'node:http';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
let chromium, JSZip, jszipPath;
try { ({ chromium } = require('playwright')); JSZip = require('jszip'); jszipPath = require.resolve('jszip/dist/jszip.min.js'); } catch { console.log('Playwright ou JSZip absent : test de navigateur ignoré.'); process.exit(0); }
const ROOT = new URL('../../', import.meta.url).pathname;
const MAMMOTH_LITE = new URL('./fixtures/mammoth-lite.js', import.meta.url).pathname;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
const server = http.createServer(async (req, res) => {
  const file = normalize(join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  if (!file.startsWith(ROOT)) { res.statusCode = 403; return res.end(); }
  try { res.setHeader('content-type', TYPES[extname(file)] || 'application/octet-stream'); res.end(await readFile(file)); } catch { res.statusCode = 404; res.end('404'); }
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const BASE = `http://127.0.0.1:${server.address().port}`;

// ----- Données fictives : Word d'origine avec en-tête et pied de page, construits en mémoire -----
const vmCtx = vm.createContext({ JSZip });
for (const f of ['assets/js/letter-diff.js', 'assets/js/letter-docx.js']) vm.runInContext(readFileSync(ROOT + f, 'utf8'), vmCtx);
const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
async function origin(text) {
  const z = new JSZip();
  z.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  z.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  z.file('word/_rels/document.xml.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId10" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/><Relationship Id="rId11" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/></Relationships>');
  z.file('word/header1.xml', `<w:hdr ${NS}><w:p><w:r><w:t>EN-TETE FICTIF DU SERVICE</w:t></w:r></w:p></w:hdr>`);
  z.file('word/footer1.xml', `<w:ftr ${NS}><w:p><w:r><w:t>PIED DE PAGE FICTIF</w:t></w:r></w:p></w:ftr>`);
  z.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="rId10"/><w:footerReference w:type="default" r:id="rId11"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="2000" w:right="1000" w:bottom="1700" w:left="1300" w:header="500" w:footer="400" w:gutter="0"/></w:sectPr></w:body></w:document>`);
  return z.generateAsync({ type: 'base64' });
}
const page_html = (i, code = 'LS, sans LIM', extra = '') => `<p>Demande de garantie ${i}</p><table><tr><th>Substance</th><th>Nom commercial</th><th>Code d'indication</th></tr><tr><td><p>pembrolizumab</p><p>200 mg IV</p></td><td><p>Keytruda</p><p>MSD</p></td><td><p>${code}</p></td></tr></table><p>Texte de la lettre ${i} avec [zone à compléter].${extra}</p>`;
const drugOf = (code = 'LS, sans LIM') => ({ substance: 'pembrolizumab', posology: '200 mg IV', brand: 'Keytruda', company: 'MSD', code, route: 'IV', offLabel: false, art71: null });
const goodDocx = await origin('Ancien texte');
const rowsData = [
  { id: 1, html: page_html(1), docx: goodDocx, stale: true },
  { id: 2, html: page_html(2), docx: goodDocx, stale: false },
  { id: 3, html: page_html(3), docx: null, stale: false },
  { id: 4, html: '<p>Texte avec\u0001contrôle</p>', docx: goodDocx, stale: true },
  { id: 5, html: page_html(5), docx: 'UEsDpasunzip', stale: true },
  { id: 6, html: page_html(6), docx: goodDocx, stale: false }
];
// Nouveau Word fictif à déposer (généré par le module lui-même, en mémoire)
const newHtml = page_html(2, '21251.01', ' Nouvelle phrase ajoutée.').replace('garantie 2', 'garantie 2 révisée');
const newWord = Buffer.from((await vmCtx.LetterDocx.generate(newHtml, { JSZip })).base64, 'base64');
const sameWord = Buffer.from((await vmCtx.LetterDocx.generate(page_html(6), { JSZip })).base64, 'base64');
const long = (n, w) => '<p>' + Array.from({ length: n }, (_, i) => w + i).join(' ') + '</p>';
const VERSIONS = { 21: { html: page_html(2), drugs: [drugOf()], title: 'Lettre 002', docx_same: true, n: 3 }, 20: { html: page_html(2, 'LS, sans LIM', ' Phrase supprimée plus tard.'), drugs: [drugOf()], title: 'Lettre 002', docx_same: false, n: 2 },
  19: { html: page_html(2, '21251.01'), drugs: [drugOf('21251.01')], title: 'Lettre 002', docx_same: true, n: 1 }, 30: { html: long(20001, 'a'), drugs: [], title: 'x', docx_same: true, n: 4 } };

const MOCK = `
const S = window.__SCEN;
const rows = S.rows.map((d, i) => ({ id: d.id, position: d.id, file: 'l' + d.id + '.docx', title: 'Lettre ' + String(d.id).padStart(3, '0'), clinic: 'Thoracique', diagnosis: 'CBNPC', markers: '', lines: ['1L'], trial: '', keywords: '', note: null,
  coverage: ['ls_code'], docx: d.docx, docx_current: !d.stale, updated_at: '2026-12-01T10:00:00.' + String(100000 + d.id) + '+00:00', drugs: d.html.includes('pembrolizumab') ? [S.drug] : [], html: d.html }));
window.__rows = rows; window.__calls = []; let applyCalls = 0, stamp = 1;
const builder = () => {
  let ids = null, nullDocx = false;
  const run = () => { let out = rows; if (ids) out = out.filter((r) => ids.includes(r.id)); if (nullDocx) out = out.filter((r) => r.docx == null); return { data: out, error: null }; };
  const q = { select: () => q, order: () => q, eq: (c, v) => { ids = [v]; return q; }, in: (c, v) => { ids = v; return q; }, is: () => { nullDocx = true; return q; }, range: () => q, limit: () => q,
    single: async () => { const r = run(); return r.data.length ? { data: JSON.parse(JSON.stringify(r.data[0])), error: null } : { data: null, error: { message: 'introuvable' } }; },
    maybeSingle: async () => { const r = run(); return { data: r.data[0] || null, error: null }; }, then: (ok, ko) => Promise.resolve(run()).then(ok, ko) };
  return q;
};
const sb = {
  auth: { getSession: async () => ({ data: { session: { user: { id: 'me' } } } }), signOut: async () => ({ error: null }) },
  from: builder,
  rpc: async (name, a) => {
    window.__calls.push({ name, args: JSON.parse(JSON.stringify(a || {})) });
    if (name === 'letters_is_admin_any') return { data: true, error: null };
    if (name === 'letters_my_clinics') return { data: null, error: null };
    if (name === 'letters_list') return { data: rows.slice(a.p_offset, a.p_offset + a.p_limit).map((r) => ({ ...r, html: undefined, docx: undefined, total: rows.length })), error: null };
    if (name === 'letters_facets') return { data: { total: rows.length, clinics: [{ v: 'Thoracique', n: rows.length }], coverage: [], lines: [], routes: [], substances: [], brands: [], companies: [] }, error: null };
    if (name === 'letters_ids') return { data: rows.map((r) => r.id), error: null };
    if (name === 'letters_history') return { data: S.history, error: null };
    if (name === 'letters_version_get') { if (S.noMigration) return { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }; const v = S.versions[a.p_version_id]; return v ? { data: [{ ...v, created_at: '2026-12-09T10:00:00Z' }], error: null } : { data: null, error: { message: 'version introuvable' } }; }
    if (name === 'letters_save_word') {
      const err = S.saveErrors && S.saveErrors.shift();
      if (err) return { data: null, error: err };
      const r = rows.find((x) => x.id === a.p_id);
      r.docx = a.p_docx; if (a.p_html != null) { r.html = a.p_html; r.docx_current = true; } else r.docx_current = false; if (a.p_drugs) r.drugs = a.p_drugs;
      r.updated_at = '2026-12-09T11:00:00.' + String(100000 + (++stamp)) + '+00:00';
      return { data: r.updated_at, error: null };
    }
    if (name === 'letters_batch_begin') return { data: 12, error: null };
    if (name === 'letters_batch_apply') {
      applyCalls++;
      for (const it of a.p_items) { const r = rows.find((x) => x.id === it.id); r.docx = it.docx; r.docx_current = true; r.updated_at = '2026-12-09T12:00:00.' + String(100000 + (++stamp)) + '+00:00'; }
      return { data: { applied: a.p_items.length, skipped: [] }, error: null };
    }
    if (name === 'letters_batch_close') return { data: null, error: null };
    if (name === 'letters_batch_list') return { data: [], error: null };
    if (name === 'letters_batch_undo_preview') return { data: { batch: a.p_batch, label: 'Régénérer le Word', status: 'closed', restorable: 3, modified_since: 0, forbidden: 0, already: 0, items: [] }, error: null };
    if (name === 'letters_batch_undo') return { data: { restored: 3, modified_since: [], failed: [], forbidden: 0, status: 'undone' }, error: null };
    return { data: null, error: null };
  },
};
window.supabase = { createClient: () => sb };`;

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const errors = [], external = [];
async function open(viewport, scen = {}) {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true });
  await ctx.addInitScript(`window.__SCEN = ${JSON.stringify({ rows: rowsData, drug: drugOf(), history: [], versions: VERSIONS, ...scen })};` + MOCK);
  await ctx.route('**/*', (r) => { const u = r.request().url(); if (u.startsWith(BASE)) return r.continue(); if (!/supabase/.test(u) && !/jszip|mammoth/.test(u)) external.push(u); return r.abort(); });
  await ctx.route('https://cdn.jsdelivr.net/npm/jszip@3.10.1/**', (r) => r.fulfill({ path: jszipPath, contentType: 'text/javascript' }));
  await ctx.route('https://cdn.jsdelivr.net/npm/mammoth@1.8.0/**', (r) => r.fulfill({ path: MAMMOTH_LITE, contentType: 'text/javascript' }));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.goto(BASE + '/app/lettres-gestion.html');
  await page.locator('#lg-body tr').first().waitFor();
  return page;
}
let step = 0; const ok = (m) => console.log(`ok ${++step} - ${m}`);
const calls = (p, name) => p.evaluate((n) => window.__calls.filter((c) => c.name === n), name);
const openLetter = async (p, n) => { await p.locator('#lg-body .lg-open', { hasText: 'Lettre ' + String(n).padStart(3, '0') }).click(); await p.getByRole('button', { name: 'Historique', exact: true }).waitFor(); };
const status = (p) => p.locator('.lt-word [role=status]').first();
const waitStatus = (p, re) => p.waitForFunction((s) => new RegExp(s).test(document.querySelector('.lt-word [role=status]').textContent), re);
const dialogBtn = (p, label) => p.locator('dialog.oc-dialog[open]').getByRole('button', { name: label, exact: true });
const zipOf = async (b64) => JSZip.loadAsync(b64, { base64: true });
const wordSaves = (p) => calls(p, 'letters_save_word');

try {
  // ===== 1. Régénération réussie : aperçu, téléchargement, enregistrement, bandeau retiré =====
  const g = await open({ width: 1440, height: 900 });
  await openLetter(g, 1);
  assert.match(await g.locator('.ug-attn').first().innerText(), /Word enregistré ne correspond plus au texte modifié/);
  await g.getByRole('button', { name: 'Régénérer le Word' }).click();
  await waitStatus(g, 'Contrôle réussi');
  assert.equal(await status(g).getAttribute('aria-live'), 'polite');
  assert.match(await g.locator('.lt-word-preview').innerText(), /Demande de garantie 1[\s\S]*Substance[\s\S]*pembrolizumab[\s\S]*\[zone à compléter\]/);
  assert.match(await g.locator('.lt-word .ug-note').first().innerText(), /colonnes, zones de texte, champs, images flottantes/);
  assert.match(await g.locator('.lt-word .ug-note').first().innerText(), /ancien Word reste récupérable dans l'historique/);
  assert.equal(await g.locator('.lt-word-preview').getAttribute('aria-label'), 'Aperçu du texte du Word produit');
  assert.equal((await wordSaves(g)).length, 0, 'rien n\'est écrit avant « Enregistrer »');
  assert.equal(await g.evaluate(() => document.activeElement.textContent), 'Enregistrer ce Word', 'focus sur l\'action principale');
  const [dl] = await Promise.all([g.waitForEvent('download'), g.getByRole('button', { name: 'Télécharger pour vérifier' }).click()]);
  assert.equal(dl.suggestedFilename(), 'verification-l1.docx');
  const dz = await JSZip.loadAsync(readFileSync(await dl.path()));
  assert.match(await dz.file('word/header1.xml').async('string'), /EN-TETE FICTIF DU SERVICE/);
  assert.match(await dz.file('word/footer1.xml').async('string'), /PIED DE PAGE FICTIF/);
  assert.match(await dz.file('word/document.xml').async('string'), /<w:pgMar w:top="2000" w:right="1000"/);
  assert.equal((await wordSaves(g)).length, 0);
  // enregistrement au clavier : le bouton « Enregistrer ce Word » a le focus
  await g.getByRole('button', { name: 'Enregistrer ce Word' }).focus();
  await g.keyboard.press('Enter');
  await g.waitForFunction(() => /régénéré et enregistré/.test(document.getElementById('lg-selmsg').textContent));
  const saved = (await wordSaves(g))[0].args;
  assert.deepEqual([saved.p_id, saved.p_reason, saved.p_drugs, saved.p_html, saved.p_base], [1, 'Word régénéré', null, page_html(1), '2026-12-01T10:00:00.100001+00:00']);
  assert.ok(saved.p_docx.startsWith('UEsD'));
  const sz = await zipOf(saved.p_docx);
  assert.match(await sz.file('word/document.xml').async('string'), /Demande de garantie 1/);
  assert.match(await sz.file('word/header1.xml').async('string'), /EN-TETE FICTIF DU SERVICE/);
  assert.equal(await g.locator('.ug-attn', { hasText: 'ne correspond plus' }).count(), 0, 'bandeau « Word périmé » retiré après l\'enregistrement');
  assert.equal(await g.locator('.lt-word').count(), 0);
  assert.equal(await g.locator('#lg-selmsg').getAttribute('aria-live'), 'polite');
  ok('Régénération : contrôle réussi, aperçu texte, limites annoncées, téléchargement (en-tête, pied de page, marges conservés), enregistrement au clavier (motif, base, texte renvoyé), bandeau périmé retiré');

  // ===== 2. Échecs : écart de texte, Word d'origine illisible : aucun enregistrement =====
  const f = await open({ width: 1440, height: 900 });
  await openLetter(f, 4);
  await f.getByRole('button', { name: 'Régénérer le Word' }).click();
  await waitStatus(f, 'Le contrôle a échoué');
  assert.match(await f.locator('.lt-word .lt-issues').innerText(), /écart de texte après relecture du Word/);
  assert.equal(await f.getByRole('button', { name: 'Enregistrer ce Word' }).count(), 0);
  await f.locator('.lt-word').getByRole('button', { name: 'Fermer', exact: true }).click();
  await f.locator('#lg-body .lg-open', { hasText: 'Lettre 005' }).click();
  await f.getByRole('button', { name: 'Régénérer le Word' }).click();
  await waitStatus(f, 'Le contrôle a échoué');
  assert.match(await f.locator('.lt-word').innerText(), /Word d'origine illisible/);
  assert.match(await f.locator('.lt-word').innerText(), /Remplacer par un nouveau Word/);
  assert.equal((await wordSaves(f)).length, 0);
  ok('Contrôle en échec (écart de texte) et Word d\'origine illisible : message clair, pas de bouton d\'enregistrement, aucune écriture');

  // ===== 3. Lettre sans Word : modèle standard ; conflit : trois choix =====
  const c = await open({ width: 1440, height: 900 }, { saveErrors: [{ code: '40001', message: 'conflit : la lettre a été modifiée' }] });
  await openLetter(c, 3);
  await c.getByRole('button', { name: 'Régénérer le Word' }).click();
  await waitStatus(c, 'Contrôle réussi');
  await c.getByRole('button', { name: 'Enregistrer ce Word' }).click();
  await c.locator('dialog.oc-dialog[open]').waitFor();
  assert.match(await c.locator('dialog.oc-dialog[open]').innerText(), /modifiée par une autre personne/);
  assert.deepEqual(await c.locator('dialog.oc-dialog[open] button').allInnerTexts(), ['Télécharger ce Word', 'Régénérer à nouveau', 'Rester ici']);
  assert.match(await status(c).innerText(), /Rien n'a été écrasé/);
  await dialogBtn(c, 'Rester ici').click();
  assert.equal((await wordSaves(c)).length, 1);
  assert.equal(await c.locator('.lt-word').count(), 1, 'le panneau reste ouvert');
  await c.getByRole('button', { name: 'Enregistrer ce Word' }).click();
  await c.waitForFunction(() => /régénéré et enregistré/.test(document.getElementById('lg-selmsg').textContent));
  const created = (await wordSaves(c))[1].args;
  assert.match(await (await zipOf(created.p_docx)).file('word/styles.xml').async('string'), /Calibri/, 'modèle standard pour une lettre sans Word');
  const c2 = await open({ width: 1440, height: 900 }, { saveErrors: [{ code: '40001', message: 'conflit : la lettre a été modifiée' }] });
  await openLetter(c2, 1);
  await c2.getByRole('button', { name: 'Régénérer le Word' }).click(); await waitStatus(c2, 'Contrôle réussi');
  await c2.getByRole('button', { name: 'Enregistrer ce Word' }).click();
  await dialogBtn(c2, 'Régénérer à nouveau').click();
  await waitStatus(c2, 'Contrôle réussi');
  await c2.getByRole('button', { name: 'Enregistrer ce Word' }).click();
  await c2.waitForFunction(() => /régénéré et enregistré/.test(document.getElementById('lg-selmsg').textContent));
  assert.equal((await wordSaves(c2)).length, 2);
  const c3 = await open({ width: 1440, height: 900 }, { saveErrors: [{ code: '42501', message: 'admin only' }, { code: 'PGRST202', message: 'Could not find the function' }] });
  await openLetter(c3, 1);
  await c3.getByRole('button', { name: 'Régénérer le Word' }).click(); await waitStatus(c3, 'Contrôle réussi');
  await c3.getByRole('button', { name: 'Enregistrer ce Word' }).click();
  await waitStatus(c3, 'Droit refusé');
  await c3.getByRole('button', { name: 'Enregistrer ce Word' }).click();
  await waitStatus(c3, 'migration Word n\'est pas encore appliquée');
  ok('Lettre sans Word : modèle standard ; conflit : trois choix (rester, régénérer à nouveau), droit refusé et migration absente signalés');

  // ===== 4. Dépôt d'un Word : comparaison, trois choix =====
  const d = await open({ width: 1440, height: 900 });
  await openLetter(d, 2);
  await d.getByRole('button', { name: 'Remplacer par un nouveau Word' }).click();
  const file = d.locator('#lt-word-file');
  assert.equal(await file.getAttribute('accept'), '.docx');
  await file.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('bonjour') });
  assert.match(await status(d).innerText(), /Choisissez un fichier Word \(\.docx\)/);
  await file.setInputFiles({ name: 'faux.docx', mimeType: 'application/octet-stream', buffer: Buffer.from('bonjour pas un zip') });
  assert.match(await status(d).innerText(), /n'est pas un document Word/);
  await file.setInputFiles({ name: 'gros.docx', mimeType: 'application/octet-stream', buffer: Buffer.alloc(20 * 1024 * 1024 + 1) });
  assert.match(await status(d).innerText(), /20 Mo au plus/);
  assert.equal((await d.evaluate(() => window.__calls.filter((c) => /save_word/.test(c.name)).length)), 0);
  await file.setInputFiles({ name: 'Nouveau nom de fichier.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: newWord });
  await d.locator('.lt-cmp').waitFor();
  assert.match(await status(d).innerText(), /Comparaison prête : rien n'est enregistré/);
  assert.equal(await d.locator('.lt-cmp section').count(), 2);
  assert.equal(await d.locator('.lt-cmp section[aria-label="Texte actuel"]').count(), 1);
  assert.match(await d.locator('.lt-cmp section').nth(1).locator('ins').allInnerTexts().then((x) => x.join(' ')), /ajout\s*:\s*Nouvelle phrase ajoutée\./);
  assert.match(await d.locator('.lt-cmp section').first().locator('del').allInnerTexts().then((x) => x.join(' ')), /LS, sans LIM/);
  assert.match(await d.locator('.lt-word-view').innerText(), /mots? ajoutés?, \d+ mots? supprimés?/);
  assert.match(await d.locator('.lt-word-view .ld-legend').innerText(), /souligné.*barré/);
  assert.match(await d.locator('.lt-drugcmp').innerText(), /Modifié/);
  assert.match(await d.locator('.lt-drugcmp tbody tr').first().innerText(), /LS, sans LIM\s+21251\.01/);
  assert.match(await d.locator('.lt-word-view').innerText(), /1 ligne diffère/);
  assert.deepEqual(await d.locator('.lt-word .btn-row button').allInnerTexts(), ['Enregistrer le Word et le texte', 'Enregistrer le Word seulement', 'Annuler']);
  assert.equal((await wordSaves(d)).length, 0);
  // Annuler : rien n'est écrit
  await d.getByRole('button', { name: 'Annuler' }).click();
  assert.equal(await d.locator('.lt-word').count(), 0);
  assert.equal((await wordSaves(d)).length, 0);
  // Word et texte
  await d.getByRole('button', { name: 'Remplacer par un nouveau Word' }).click();
  await d.locator('#lt-word-file').setInputFiles({ name: 'Nouveau nom de fichier.docx', mimeType: 'application/octet-stream', buffer: newWord });
  await d.locator('.lt-cmp').waitFor();
  await d.getByRole('button', { name: 'Enregistrer le Word et le texte' }).click();
  await d.waitForFunction(() => /Word déposé sur/.test(document.getElementById('lg-selmsg').textContent));
  const both = (await wordSaves(d))[0].args;
  assert.equal(both.p_reason, 'Word déposé : Nouveau nom de fichier.docx');
  assert.ok(both.p_html.includes('Nouvelle phrase ajoutée.') && both.p_html.includes('garantie 2 révisée'));
  assert.equal(both.p_drugs[0].code, '21251.01');
  assert.equal(both.p_base, '2026-12-01T10:00:00.100002+00:00');
  assert.ok(both.p_docx.startsWith('UEsD'));
  assert.ok(!('p_file' in both) && !('p_title' in both), 'le nom de fichier de la lettre n\'est jamais changé');
  assert.equal(await d.evaluate(() => window.__rows[1].file), 'l2.docx');
  // Word seulement (écarts de texte) : texte et médicaments non envoyés
  await openLetter(d, 6);
  await d.getByRole('button', { name: 'Remplacer par un nouveau Word' }).click();
  await d.locator('#lt-word-file').setInputFiles({ name: 'autre.docx', mimeType: 'application/octet-stream', buffer: newWord });
  await d.locator('.lt-cmp').waitFor();
  await d.getByRole('button', { name: 'Enregistrer le Word seulement' }).click();
  await d.waitForFunction(() => /texte inchangé : la lettre est signalée « Word périmé »/.test(document.getElementById('lg-selmsg').textContent));
  const only = (await wordSaves(d))[1].args;
  assert.deepEqual([only.p_id, only.p_html, only.p_drugs, only.p_reason], [6, null, null, 'Word déposé : autre.docx']);
  assert.match(await d.locator('.ug-attn').first().innerText(), /ne correspond plus au texte/, 'lettre marquée Word périmé');
  // aucun écart de texte : le texte actuel est renvoyé, le Word reste à jour
  await openLetter(d, 6);
  await d.getByRole('button', { name: 'Remplacer par un nouveau Word' }).click();
  await d.locator('#lt-word-file').setInputFiles({ name: 'identique.docx', mimeType: 'application/octet-stream', buffer: sameWord });
  await d.locator('.lt-cmp').waitFor();
  assert.match(await d.locator('.lt-word-view').innerText(), /Les (deux textes|mots) sont identiques/);
  await d.getByRole('button', { name: 'Enregistrer le Word seulement' }).click();
  await d.waitForFunction(() => /aucun écart de mots : la lettre reste à jour/.test(document.getElementById('lg-selmsg').textContent));
  assert.equal((await wordSaves(d))[2].args.p_html, page_html(6), 'texte identique : le texte actuel est renvoyé, le Word reste à jour');
  ok('Dépôt : refus .txt, faux .docx et plus de 20 Mo ; comparaison côte à côte avec ajouts et suppressions, légende, tableau des médicaments ; Annuler sans écriture ; Word et texte (motif, base, nom de fichier intact) ; Word seulement (texte non envoyé, lettre périmée)');

  // ===== 5. Conflit au dépôt : relancer la comparaison, copier =====
  const k = await open({ width: 1440, height: 900 }, { saveErrors: [{ code: '40001', message: 'conflit : la lettre a été modifiée' }] });
  await openLetter(k, 2);
  await k.getByRole('button', { name: 'Remplacer par un nouveau Word' }).click();
  await k.locator('#lt-word-file').setInputFiles({ name: 'x.docx', mimeType: 'application/octet-stream', buffer: newWord });
  await k.locator('.lt-cmp').waitFor();
  await k.getByRole('button', { name: 'Enregistrer le Word et le texte' }).click();
  await k.locator('dialog.oc-dialog[open]').waitFor();
  assert.deepEqual(await k.locator('dialog.oc-dialog[open] button').allInnerTexts(), ['Copier le texte du nouveau Word', 'Relancer la comparaison', 'Rester ici']);
  assert.match(await status(k).innerText(), /Rien n'a été écrasé/);
  await dialogBtn(k, 'Relancer la comparaison').click();
  await waitStatus(k, 'Comparaison prête');
  assert.equal((await wordSaves(k)).length, 1);
  await k.getByRole('button', { name: 'Enregistrer le Word et le texte' }).click();
  await k.waitForFunction(() => /Word déposé sur/.test(document.getElementById('lg-selmsg').textContent));
  assert.equal((await wordSaves(k)).length, 2);
  ok('Conflit au dépôt : boîte à trois actions, comparaison relancée, enregistrement ensuite');

  // ===== 6. Comparaison de versions dans l'historique =====
  const h = await open({ width: 1440, height: 900 }, { history: [
    { version_id: 21, n: 3, action: 'update', created_at: '2026-12-09T10:00:00Z', author: 'Test', reason: 'modification du texte', title: 'x', batch_id: null },
    { version_id: 20, n: 2, action: 'update', created_at: '2026-12-05T10:00:00Z', author: 'Test', reason: 'Word déposé : a.docx', title: 'x', batch_id: null },
    { version_id: 19, n: 1, action: 'insert', created_at: '2026-12-01T10:00:00Z', author: null, reason: 'état initial', title: 'x', batch_id: null }] });
  await openLetter(h, 2);
  await h.getByRole('button', { name: 'Historique', exact: true }).click();
  await h.locator('.lt-history li').first().waitFor();
  assert.equal(await h.locator('.lt-history input[type=checkbox]').count(), 4);
  const cmp = h.getByRole('button', { name: 'Comparer les deux versions cochées' });
  assert.equal(await cmp.isDisabled(), true);
  await h.getByLabel('Comparer : version 2').check();
  assert.equal(await cmp.isDisabled(), true);
  await h.getByLabel('Comparer : version 3').check();
  assert.equal(await cmp.isDisabled(), false);
  assert.equal(await h.getByLabel('Comparer : version 1').isDisabled(), true, 'au plus deux entrées cochées');
  await cmp.click();
  await h.locator('.lt-compare .ld-diff').waitFor();
  assert.match(await h.locator('.lt-compare').innerText(), /Comparaison : version 2 puis version 3/);
  assert.match(await h.locator('.lt-compare .ld-diff del').first().innerText(), /suppression\s*:\s*Phrase supprimée plus tard\./);
  assert.match(await h.locator('.lt-compare').innerText(), /Le Word se compare par son texte/);
  assert.equal(await h.locator('.lt-compare').getAttribute('aria-live'), 'polite');
  assert.deepEqual((await calls(h, 'letters_version_get')).map((x) => x.args.p_version_id).sort(), [20, 21]);
  // version et texte actuel ; tableaux : cellule modifiée
  await h.getByLabel('Comparer : version 2').uncheck();
  await h.getByLabel('Comparer : version 3').uncheck();
  await h.getByLabel('Comparer : version 1').check();
  await h.getByLabel('Comparer : texte actuel').check();
  await cmp.click();
  await h.waitForFunction(() => /version 1 puis texte actuel/.test(document.querySelector('.lt-compare').textContent));
  assert.match(await h.locator('.lt-compare').innerText(), /21251\.01/);
  assert.match(await h.locator('.lt-compare .lt-drugcmp').innerText(), /Modifié/);
  assert.equal((await calls(h, 'letters_version_get')).length, 3, 'le texte actuel est lu dans la lettre, pas par letters_version_get');
  ok('Historique : cases (deux au plus), comparaison de deux versions, version et texte actuel, tableaux, Word comparé par son texte, aria-live');

  const t = await open({ width: 1440, height: 900 }, { history: [
    { version_id: 30, n: 4, action: 'update', created_at: '2026-12-09T10:00:00Z', author: 'Test', reason: 'x', title: 'x', batch_id: null },
    { version_id: 21, n: 3, action: 'update', created_at: '2026-12-08T10:00:00Z', author: 'Test', reason: 'x', title: 'x', batch_id: null }] });
  await openLetter(t, 2);
  await t.getByRole('button', { name: 'Historique', exact: true }).click();
  await t.getByLabel('Comparer : version 3').check(); await t.getByLabel('Comparer : version 4').check();
  await t.getByRole('button', { name: 'Comparer les deux versions cochées' }).click();
  await t.waitForFunction(() => /trop long pour la comparaison/.test(document.querySelector('.lt-compare').textContent));
  assert.equal(await t.locator('.lt-compare .ld-diff ins, .lt-compare .ld-diff del').count(), 0);
  const nm = await open({ width: 1440, height: 900 }, { noMigration: true, history: [
    { version_id: 21, n: 3, action: 'update', created_at: '2026-12-08T10:00:00Z', author: 'Test', reason: 'x', title: 'x', batch_id: null },
    { version_id: 20, n: 2, action: 'update', created_at: '2026-12-05T10:00:00Z', author: 'Test', reason: 'x', title: 'x', batch_id: null }] });
  await openLetter(nm, 2);
  await nm.getByRole('button', { name: 'Historique', exact: true }).click();
  await nm.getByLabel('Comparer : version 2').check(); await nm.getByLabel('Comparer : version 3').check();
  await nm.getByRole('button', { name: 'Comparer les deux versions cochées' }).click();
  await nm.waitForFunction(() => /migration Word n'est pas encore appliquée/.test(document.querySelector('.lt-compare').textContent));
  ok('Plafond de 20 000 mots : message sans calcul ; migration absente : message clair');

  // ===== 7. Lot docx_regen : aperçu, grisées non cochables, application, annulation =====
  const b = await open({ width: 1440, height: 900 });
  await b.locator('#lg-selall').click();
  await b.waitForFunction(() => /^6 lettres? s/.test(document.getElementById('lg-selcount').textContent));
  await b.locator('#lg-bulk-open').click();
  await b.waitForFunction(() => /porte sur 6 lettre/.test(document.getElementById('lg-bulk-info').textContent));
  await b.selectOption('select[aria-label="Opération en lot"]', 'docx_regen');
  const SUB = '#lt-subst-body';
  assert.match(await b.locator(SUB).innerText(), /La mise en page fine \(colonnes, zones de texte, champs, images flottantes\) n'est pas reproduite/);
  await b.getByRole('button', { name: 'Aperçu' }).click();
  await b.locator(`${SUB} .lt-bulk-list li`).first().waitFor();
  assert.equal(await b.locator(`${SUB} .lt-bulk-list li`).count(), 4, 'Word périmé (1, 4, 5) ou absent (3) : les lettres à jour sont exclues');
  const item = (n) => b.locator(`${SUB} .lt-bulk-list li`, { hasText: 'Lettre ' + String(n).padStart(3, '0') });
  assert.match(await item(1).innerText(), /Contrôle réussi/);
  assert.match(await item(3).innerText(), /Pas de Word : un Word est créé/);
  assert.match(await item(4).innerText(), /Écart de texte, lettre non régénérée/);
  assert.match(await item(5).innerText(), /Word d'origine illisible/);
  assert.equal(await item(4).locator('input').isDisabled(), true);
  assert.equal(await item(5).locator('input').isDisabled(), true);
  assert.equal(await item(4).evaluate((e) => e.className), 'is-unchanged');
  assert.equal(await item(1).locator('input').isChecked(), true);
  assert.match(await b.getByRole('button', { name: /^Appliquer à/ }).innerText(), /^Appliquer à 2 lettres cochées$/);
  assert.equal((await calls(b, 'letters_batch_begin')).length, 0, 'aperçu : aucune écriture');
  // case « inclure » : aperçu invalidé, puis six lettres
  await b.getByLabel('Inclure les lettres dont le Word est à jour').check();
  assert.equal(await b.locator(`${SUB} .lt-bulk-list li`).count(), 0);
  await b.getByRole('button', { name: 'Aperçu' }).click();
  await b.locator(`${SUB} .lt-bulk-list li`).first().waitFor();
  assert.equal(await b.locator(`${SUB} .lt-bulk-list li`).count(), 6);
  assert.match(await b.getByRole('button', { name: /^Appliquer à/ }).innerText(), /^Appliquer à 4 lettres cochées$/);
  await b.getByLabel('Inclure les lettres dont le Word est à jour').uncheck();
  await b.getByRole('button', { name: 'Aperçu' }).click();
  await b.locator(`${SUB} .lt-bulk-list li`).first().waitFor();
  await b.getByRole('button', { name: /^Appliquer à/ }).click();
  assert.match(await b.locator('dialog.oc-dialog[open]').innerText(), /Régénérer le Word \(lettres au Word périmé ou absent\)/);
  await dialogBtn(b, 'Appliquer').click();
  await b.waitForFunction(() => /Lot n° 12/.test(document.querySelector('.lt-bulk-report').textContent));
  assert.match(await b.locator('.lt-bulk-report').innerText(), /Lot n° 12 : 2 lettres modifiées, 0 ignorée\./);
  const begin = (await calls(b, 'letters_batch_begin'))[0].args;
  assert.deepEqual([begin.p_kind, begin.p_total, begin.p_params, begin.p_label], ['docx_regen', 2, { include: false }, 'Régénérer le Word (lettres au Word périmé ou absent)']);
  const items = (await calls(b, 'letters_batch_apply')).flatMap((x) => x.args.p_items);
  assert.deepEqual(items.map((i) => i.id).sort(), [1, 3]);
  assert.ok(items.every((i) => i.docx.startsWith('UEsD') && !('html' in i) && !('drugs' in i) && !('fields' in i) && /^2026-12-01/.test(i.base)));
  assert.match(await (await zipOf(items.find((i) => i.id === 1).docx)).file('word/header1.xml').async('string'), /EN-TETE FICTIF/);
  assert.equal((await calls(b, 'letters_batch_close')).length, 1);
  await b.locator('.lt-bulk-report').getByRole('button', { name: 'Annuler ce lot' }).click();
  await b.locator('dialog.oc-dialog[open]').waitFor();
  await dialogBtn(b, 'Annuler le lot').click();
  await b.locator('dialog.oc-dialog[open]', { hasText: 'remises' }).waitFor();
  assert.equal((await calls(b, 'letters_batch_undo')).length, 1);
  await dialogBtn(b, 'OK').click();
  ok('Lot docx_regen : lettres périmées ou sans Word seulement, contrôle par lettre, lettres en écart grisées et non cochables, case « inclure » (aperçu invalidé), paquet avec le seul Word, annulation du lot');

  // aucun périmé ni absent : message
  const none = await open({ width: 1440, height: 900 }, { rows: rowsData.filter((r) => r.id === 2 || r.id === 6) });
  await none.locator('#lg-selall').click();
  await none.waitForFunction(() => /^2 lettres? s/.test(document.getElementById('lg-selcount').textContent));
  await none.locator('#lg-bulk-open').click();
  await none.waitForFunction(() => /porte sur 2 lettre/.test(document.getElementById('lg-bulk-info').textContent));
  await none.selectOption('select[aria-label="Opération en lot"]', 'docx_regen');
  await none.getByRole('button', { name: 'Aperçu' }).click();
  await none.locator(`${SUB} .lt-bulk-out p`).first().waitFor();
  assert.match(await none.locator(`${SUB} .lt-bulk-out`).innerText(), /Aucune lettre sélectionnée n'a un Word périmé ou absent/);
  assert.equal(await none.getByRole('button', { name: /^Appliquer à/ }).count(), 0);
  ok('Lot sans lettre à régénérer : message, pas de bouton d\'application');

  // ===== 8. Téléphone 390 px =====
  const ph = await open({ width: 390, height: 844 });
  await openLetter(ph, 2);
  await ph.getByRole('button', { name: 'Remplacer par un nouveau Word' }).click();
  await ph.locator('#lt-word-file').setInputFiles({ name: 'tel.docx', mimeType: 'application/octet-stream', buffer: newWord });
  await ph.locator('.lt-cmp').waitFor();
  assert.ok((await ph.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 1, 'pas de défilement horizontal de la page');
  const tall = await ph.evaluate(() => [...document.querySelectorAll('.lt-word button, .lt-actions button')].filter((x) => x.getBoundingClientRect().height < 43).map((x) => x.textContent));
  assert.deepEqual(tall, [], 'cibles tactiles de 44 px');
  assert.equal(await ph.evaluate(() => getComputedStyle(document.querySelector('.lt-cmp')).gridTemplateColumns.split(' ').length), 1, 'colonnes l\'une sous l\'autre');
  await ph.getByRole('button', { name: 'Annuler' }).click();
  await ph.getByRole('button', { name: 'Régénérer le Word' }).click();
  await ph.locator('.lt-word-preview').waitFor();
  assert.ok((await ph.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 1);
  ok('Téléphone 390 px : comparaison et aperçu sans débordement, colonnes empilées, cibles de 44 px');

  assert.deepEqual(external, [], 'aucune requête externe hors CDN déjà autorisés');
  assert.deepEqual(errors, []);
  ok('aucune erreur de console ni requête externe inattendue');
} finally {
  await browser.close();
  server.close();
}
