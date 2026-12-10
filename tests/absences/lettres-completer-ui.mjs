// « Compléter la lettre » (étape 6a) dans app/lettres.html : bouton absent sans zone, champs, compteur, aperçu à la frappe, confirmation si zones vides,
// copie et Word remplis, fermeture, et CONFIDENTIALITÉ (aucun réseau, aucun stockage, URL et cookies inchangés, rien dans le DOM après fermeture).
// Serveur statique et réponses simulées (aucun accès réseau), JSZip réel à la place du CDN. Données fictives.
// Nécessite Playwright : NODE_PATH=/opt/node-tools/node_modules node tests/absences/lettres-completer-ui.mjs
import http from 'node:http';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
let chromium, JSZip, jszipPath;
try { ({ chromium } = require('playwright')); JSZip = require('jszip'); jszipPath = require.resolve('jszip/dist/jszip.min.js'); } catch { console.log('Playwright ou JSZip absent : test de navigateur ignoré.'); process.exit(0); }
const ROOT = new URL('../../', import.meta.url).pathname;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
const server = http.createServer(async (req, res) => {
  const file = normalize(join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  if (!file.startsWith(ROOT)) { res.statusCode = 403; return res.end(); }
  try { res.setHeader('content-type', TYPES[extname(file)] || 'application/octet-stream'); res.end(await readFile(file)); } catch { res.statusCode = 404; res.end('404'); }
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const BASE = `http://127.0.0.1:${server.address().port}`;

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
async function origin() {
  const z = new JSZip();
  z.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  z.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  z.file('word/_rels/document.xml.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId10" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/></Relationships>');
  z.file('word/header1.xml', `<w:hdr ${NS}><w:p><w:r><w:t>EN-TETE FICTIF DU SERVICE</w:t></w:r></w:p></w:hdr>`);
  z.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body><w:p><w:r><w:t>Ancien texte</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="rId10"/><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`);
  return z.generateAsync({ type: 'base64' });
}
const HTML1 = '<p>Demande pour [Nom du patient], né le [date de naissance].</p><table><tr><th>Substance</th><th>Code d\'indication</th></tr><tr><td><p>pembrolizumab</p></td><td><p>LS, sans LIM</p></td></tr></table><p>Diagnostic : [diagnostic]. Patient : [Nom du patient].</p>';
const ROWS = [
  { id: 1, position: 1, file: 'Lettre un.docx', title: 'Lettre avec zones', html: HTML1, docx: null },
  { id: 2, position: 2, file: 'Lettre deux.docx', title: 'Lettre sans zone', html: '<p>Texte sans zone.</p>', docx: null },
  { id: 3, position: 3, file: 'Lettre trois.docx', title: 'Lettre avec Word', html: '<p>Pour [Nom du patient] et [numéro d\'assuré].</p>', docx: await origin() },
  { id: 4, position: 4, file: 'Lettre quatre.docx', title: 'Lettre zone coupée', html: '<p>[a <b>b</b>] et [ok].</p>', docx: null },
  { id: 5, position: 5, file: 'Lettre cinq.docx', title: 'Lettre seulement coupée', html: '<p>[a <b>b</b>] seul.</p>', docx: null },
  { id: 6, position: 6, file: 'Lettre six.docx', title: 'Lettre lecture en échec', html: '<p>[x] ici.</p>', docx: null }
].map((r) => ({ clinic: 'Thoracique', diagnosis: 'CBNPC', markers: '', lines: ['1L'], trial: '', keywords: '', note: null, drugs: [], docx_current: true, status: 'active', ...r }));

const MOCK = `
const rows = ${JSON.stringify(ROWS)};
window.__calls = []; window.__net = { fetch: 0, xhr: 0, beacon: 0, storage: 0, idb: 0, console: [] };
const of = window.fetch; window.fetch = function () { window.__net.fetch++; return of.apply(this, arguments); };
const ox = XMLHttpRequest.prototype.send; XMLHttpRequest.prototype.send = function () { window.__net.xhr++; return ox.apply(this, arguments); };
navigator.sendBeacon = function () { window.__net.beacon++; return false; };
for (const m of ['setItem', 'removeItem', 'clear']) { const o = Storage.prototype[m]; Storage.prototype[m] = function () { window.__net.storage++; return o.apply(this, arguments); }; }
const oo = indexedDB.open.bind(indexedDB); indexedDB.open = function () { window.__net.idb++; return oo.apply(indexedDB, arguments); };
for (const k of ['log', 'info', 'warn', 'error', 'debug']) { const o = console[k]; console[k] = function () { window.__net.console.push([].slice.call(arguments).join(' ')); return o.apply(console, arguments); }; }
window.__clip = 0; const ow = navigator.clipboard.write.bind(navigator.clipboard); navigator.clipboard.write = (x) => { window.__clip++; return ow(x); };
const builder = (table) => {
  let id = null;
  const run = () => ({ data: table === 'letters' ? (id == null ? rows.map((r) => ({ ...r, docx: undefined })) : rows.filter((r) => r.id === id)) : [], error: null });
  const q = { select: (c) => { window.__calls.push({ table, cols: c }); return q; }, order: () => q, range: () => q, eq: (c, v) => { id = v; return q; },
    single: async () => table === 'letters' && id === 6 ? { data: null, error: { message: 'boom' } } : table === 'profiles' ? { data: { role: 'clinician' }, error: null } : { data: JSON.parse(JSON.stringify(run().data[0])), error: null },
    maybeSingle: async () => ({ data: null, error: null }), then: (ok, ko) => Promise.resolve(run()).then(ok, ko) };
  return q;
};
const sb = { auth: { getSession: async () => ({ data: { session: { user: { id: 'me' } } } }), signOut: async () => ({ error: null }) }, from: builder,
  rpc: async (name, a) => { window.__calls.push({ rpc: name, args: a }); return { data: name === 'letters_my_clinics' ? [] : true, error: null }; } };
window.supabase = { createClient: () => sb };`;

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const errors = [], requests = [];
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'] });
await ctx.addInitScript(MOCK);
await ctx.route('**/*', (r) => { const u = r.request(); requests.push(u.url() + ' ' + (u.postData() || '')); if (u.url().startsWith(BASE)) return r.continue(); return r.abort(); });
await ctx.route('https://cdn.jsdelivr.net/npm/jszip@3.10.1/**', (r) => r.fulfill({ path: jszipPath, contentType: 'text/javascript' }));
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
await page.goto(BASE + '/app/lettres.html');
await page.locator('#ug-results .lt-card').first().waitFor();
let step = 0; const ok = (m) => console.log(`ok ${++step} - ${m}`);
const open = (title) => page.locator('#ug-results .lt-card summary', { hasText: title }).click();
const dlg = page.locator('dialog.lc-dialog[open]');
const confirmBtn = (label) => page.locator('dialog.oc-dialog[open]:not(.lc-dialog)').getByRole('button', { name: label, exact: true });
const SECRET = 'Zz9Fictif & "Test" <b>x</b>', SECRET2 = '01.02.2003', SECRET3 = 'Tumeur fictive';
const url0 = page.url();
const cookie0 = await page.evaluate(() => document.cookie);

try {
  // ===== 1. Bouton : présent seulement avec des zones =====
  await open('Lettre sans zone');
  await page.getByRole('button', { name: 'Copier la lettre' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Compléter', exact: true }).count(), 0);
  await open('Lettre avec zones');
  await page.getByRole('button', { name: 'Compléter', exact: true }).waitFor();
  assert.deepEqual(await page.locator('.lt-actions button').allInnerTexts(), ['Copier la lettre', 'Compléter', 'Télécharger le Word']);
  ok('Bouton « Compléter » absent sans zone, présent à côté de « Copier la lettre » avec des zones');

  // ===== 2. Boîte : champs fusionnés, compteur, aperçu à la frappe =====
  await page.getByRole('button', { name: 'Compléter', exact: true }).click();
  await dlg.waitFor();
  assert.equal(await dlg.locator('input').count(), 3, 'zone en double : un seul champ');
  assert.deepEqual(await dlg.locator('.lc-form label').allInnerTexts(), ['Nom du patient', 'date de naissance', 'diagnostic']);
  for (const i of await dlg.locator('input').all()) { assert.equal(await i.getAttribute('autocomplete'), 'off'); assert.equal(await i.evaluate((e) => e.spellcheck), false); }
  assert.equal(await dlg.locator('form').getAttribute('autocomplete'), 'off');
  assert.equal(await dlg.locator('.lc-count').innerText(), '3 zones à compléter');
  assert.equal(await dlg.locator('.lc-count').getAttribute('aria-live'), 'polite');
  assert.equal(await dlg.locator('mark.lc-zone').count(), 4, 'quatre occurrences surlignées');
  assert.match(await dlg.locator('.lc-warn').innerText(), /Ce que vous saisissez reste dans cette fenêtre et n'est ni enregistré ni envoyé\./);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'lc-f0');
  await dlg.locator('input').first().fill(SECRET);
  assert.equal(await dlg.locator('.lc-count').innerText(), '2 zones à compléter');
  assert.equal(await dlg.locator('mark.lc-zone').count(), 2);
  assert.equal((await dlg.locator('.lc-preview').innerText()).split(SECRET).length - 1, 2, 'valeur affichée aux deux endroits');
  assert.equal(await dlg.locator('.lc-preview b').count(), 0, 'la valeur n\'est pas du HTML');
  assert.equal(await dlg.locator('.lc-preview script, .lc-preview img').count(), 0);
  ok('Champs fusionnés, autocomplete off, compteur, aperçu à la frappe, valeur échappée, avertissement');

  // ===== 3. Zones vides : confirmation, annulation =====
  await dlg.getByRole('button', { name: 'Copier la lettre remplie' }).click();
  await confirmBtn('Continuer').waitFor();
  assert.match(await page.locator('dialog.oc-dialog[open]:not(.lc-dialog)').innerText(), /2 zones restent vides/);
  await confirmBtn('Annuler').click();
  assert.equal(await page.evaluate(() => window.__clip), 0, 'rien copié après Annuler');
  assert.equal(await dlg.count(), 1, 'la boîte reste ouverte');
  ok('Zones vides : confirmation explicite, Annuler ne copie rien');

  // ===== 4. Tout rempli : copie sans confirmation, Word =====
  await dlg.locator('input').nth(1).fill(SECRET2);
  await dlg.locator('input').nth(2).fill(SECRET3);
  assert.equal(await dlg.locator('.lc-count').innerText(), 'Toutes les zones sont complétées.');
  await dlg.getByRole('button', { name: 'Copier la lettre remplie' }).click();
  await page.waitForFunction(() => /Copiée/.test(document.querySelector('dialog.lc-dialog .btn:not(.btn-outline)').textContent));
  assert.equal(await page.evaluate(() => window.__clip), 1);
  const clip = await page.evaluate(async () => { const [it] = await navigator.clipboard.read(); return { html: await (await it.getType('text/html')).text(), plain: await (await it.getType('text/plain')).text() }; });
  assert.ok(clip.html.includes('Zz9Fictif &amp; "Test" &lt;b&gt;x&lt;/b&gt;') && clip.html.includes(SECRET2) && clip.html.includes(SECRET3), 'HTML copié : valeurs échappées');
  assert.ok(!/\[(Nom du patient|date de naissance|diagnostic)\]/.test(clip.html + clip.plain));
  assert.ok(clip.plain.includes(SECRET) && clip.html.includes('<table border="1"'));
  const [dl] = await Promise.all([page.waitForEvent('download'), dlg.getByRole('button', { name: 'Télécharger le Word rempli' }).click()]);
  assert.equal(dl.suggestedFilename(), 'Lettre un.docx', 'nom du fichier = celui de la lettre');
  const xml = await (await JSZip.loadAsync(readFileSync(await dl.path()))).file('word/document.xml').async('string');
  assert.ok(xml.includes('Zz9Fictif &amp; &quot;Test&quot; &lt;b&gt;x&lt;/b&gt;') || xml.includes('Zz9Fictif &amp; "Test" &lt;b&gt;x&lt;/b&gt;'), 'valeur échappée en XML');
  assert.ok(xml.includes(SECRET2) && !xml.includes('[Nom du patient]') && !xml.includes('[diagnostic]'));
  ok('Copie remplie (HTML échappé et texte brut, tableau conservé), Word rempli au nom de la lettre, valeurs échappées en XML');

  // ===== 5. Fermeture : tout est effacé =====
  await dlg.getByRole('button', { name: 'Fermer', exact: true }).click();
  await page.locator('dialog.lc-dialog').waitFor({ state: 'detached' });
  assert.equal(await page.locator('.lc-form, .lc-preview, .lc-form input').count(), 0);
  const html = await page.evaluate(() => document.documentElement.outerHTML);
  for (const s of ['Zz9Fictif', SECRET2, SECRET3]) assert.ok(!html.includes(s), 'aucune valeur dans le DOM : ' + s);
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Compléter', 'focus rendu au bouton');
  await page.getByRole('button', { name: 'Compléter', exact: true }).click();
  await dlg.waitFor();
  assert.deepEqual(await dlg.locator('input').evaluateAll((l) => l.map((i) => i.value)), ['', '', ''], 'réouverture : champs vides');
  await page.keyboard.press('Escape');
  await page.locator('dialog.lc-dialog').waitFor({ state: 'detached' });   // Échap ferme
  ok('Fermeture : plus de champ ni de valeur dans le DOM, focus rendu, réouverture vide, Échap');

  // ===== 6. Lettre avec Word d'origine, zones vides confirmées =====
  await open('Lettre avec Word');
  await page.getByRole('button', { name: 'Compléter', exact: true }).click();
  await dlg.locator('input').first().fill('Patient Fictif');
  const [dl3] = await Promise.all([page.waitForEvent('download'), (async () => {
    await dlg.getByRole('button', { name: 'Télécharger le Word rempli' }).click();
    await confirmBtn('Continuer').click();
  })()]);
  assert.equal(dl3.suggestedFilename(), 'Lettre trois.docx');
  const z3 = await JSZip.loadAsync(readFileSync(await dl3.path()));
  assert.match(await z3.file('word/header1.xml').async('string'), /EN-TETE FICTIF DU SERVICE/);
  const x3 = await z3.file('word/document.xml').async('string');
  assert.ok(x3.includes('Patient Fictif') && x3.includes('[numéro d\'assuré]') && !x3.includes('[Nom du patient]'));
  await dlg.getByRole('button', { name: 'Fermer', exact: true }).click();
  ok('Word d\'origine conservé (en-tête), zone vide confirmée puis conservée');

  // ===== 6b. Copie rapide, zone coupée, lecture du Word en échec =====
  await open('Lettre avec zones');
  await page.getByRole('button', { name: 'Compléter', exact: true }).click();
  await dlg.locator('input').first().fill('Fictif');
  const cb = dlg.getByRole('button', { name: /^Copi/ });
  await dlg.locator('input').nth(1).fill('x'); await dlg.locator('input').nth(2).fill('y');
  await cb.click(); await cb.click();
  await page.waitForTimeout(1900);
  assert.equal(await cb.innerText(), 'Copier la lettre remplie', 'le libellé revient malgré deux clics rapprochés');
  await dlg.getByRole('button', { name: 'Fermer', exact: true }).click();
  await open('Lettre zone coupée');
  await page.getByRole('button', { name: 'Compléter', exact: true }).click();
  assert.equal(await dlg.locator('input').count(), 1);
  assert.equal(await dlg.locator('.lc-count').innerText(), '1 zone à compléter');
  assert.match(await dlg.innerText(), /1 zone est coupée par la mise en forme/);
  await dlg.locator('input').fill('ok');
  assert.equal(await dlg.locator('.lc-count').innerText(), 'Toutes les zones sont complétées.');
  await dlg.getByRole('button', { name: 'Fermer', exact: true }).click();
  await open('Lettre seulement coupée');
  await page.getByRole('button', { name: 'Copier la lettre' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Compléter', exact: true }).count(), 0, 'aucune zone remplissable : pas de bouton');
  await open('Lettre lecture en échec');
  await page.getByRole('button', { name: 'Compléter', exact: true }).click();
  await dlg.locator('input').fill('v');
  await dlg.getByRole('button', { name: 'Télécharger le Word rempli' }).click();
  await dlg.getByText("Le Word n'a pas pu être généré.").waitFor();
  await dlg.getByRole('button', { name: 'Fermer', exact: true }).click();
  ok('Libellé de copie restauré après deux clics, zone coupée signalée sans mentir, lecture du Word en échec : erreur affichée');

  // ===== 7. Confidentialité =====
  const net = await page.evaluate(() => window.__net);
  assert.deepEqual([net.fetch, net.xhr, net.beacon, net.storage, net.idb], [0, 0, 0, 0, 0], 'aucun fetch, XHR, sendBeacon, écriture de stockage ni IndexedDB');
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
  assert.equal(await page.evaluate(() => document.cookie), cookie0);
  assert.equal(page.url(), url0, 'URL inchangée');
  const secrets = ['Zz9Fictif', encodeURIComponent('Zz9Fictif'), SECRET2, SECRET3, 'Patient Fictif', encodeURIComponent(SECRET2)];
  const calls = JSON.stringify(await page.evaluate(() => window.__calls));
  for (const s of secrets) {
    assert.ok(!requests.some((r) => r.includes(s)), 'aucune requête ne contient ' + s);
    assert.ok(!calls.includes(s), 'aucun appel Supabase ne contient ' + s);
    assert.ok(!net.console.some((c) => c.includes(s)), 'aucun journal console ne contient ' + s);
  }
  assert.deepEqual(errors, []);
  ok('Confidentialité : aucun réseau, stockage, cookie, URL ni journal ne porte les valeurs saisies');

  // ===== 8. Téléphone =====
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(BASE + '/app/lettres.html');
  await page.locator('#ug-results .lt-card').first().waitFor();
  await page.locator('#ug-results .lt-card summary', { hasText: 'Lettre avec zones' }).click();
  await page.locator('#ug-results .lt-card.is-active, #ug-results details[open]').first().waitFor();
  await page.getByRole('button', { name: 'Compléter', exact: true }).first().click();
  await dlg.waitFor();
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.lc-grid')).gridTemplateColumns.split(' ').length), 1, 'colonnes empilées');
  assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 1);
  ok('Téléphone 390 px : colonnes empilées, sans débordement');
} finally {
  await browser.close();
  server.close();
}
