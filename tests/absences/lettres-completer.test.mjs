// « Compléter la lettre » (étape 6a), logique pure : brackets, fillBrackets (letter-parse.js) et Word rempli (letter-docx.js).
// DOMParser n'existe pas dans Node : les fonctions sont exécutées dans un Chromium réel (Playwright, page vide, aucun réseau).
// Ignoré avec avertissement si Playwright ou JSZip est absent (NODE_PATH=/opt/node-tools/node_modules).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let chromium, jszipPath;
try { ({ chromium } = require('playwright')); jszipPath = require.resolve('jszip/dist/jszip.min.js'); } catch { /* absent */ }
const skip = chromium && jszipPath ? false : 'Playwright ou JSZip absent (NODE_PATH=/opt/node-tools/node_modules)';
if (skip) console.warn('\n!!! AVERTISSEMENT : Playwright/JSZip absent, lettres-completer.test.mjs est IGNORÉ. !!!\n');
const ROOT = new URL('../../', import.meta.url).pathname;
let browser, page;
before(async () => {
  if (skip) return;
  browser = await chromium.launch({ args: ['--no-sandbox'] });
  page = await (await browser.newContext()).newPage();
  await page.setContent('<!doctype html><body></body>');
  for (const p of [jszipPath, ROOT + 'assets/js/letter-parse.js', ROOT + 'assets/js/letter-diff.js', ROOT + 'assets/js/letter-docx.js']) await page.addScriptTag({ path: p });
});
after(async () => { if (browser) await browser.close(); });
const brackets = (html) => page.evaluate((h) => window.LetterParse.brackets(h), html);
const fill = (html, v) => page.evaluate(([h, x]) => window.LetterParse.fillBrackets(h, x), [html, v]);

test('brackets : zones simples, doublons fusionnés, ordre d\'apparition', { skip }, async () => {
  assert.deepEqual(await brackets('<p>Patient [Nom du patient], né le [date]. Le [date] encore, [Nom du patient].</p>'), ['[Nom du patient]', '[date]']);
});
test('brackets : crochets sur deux lignes ignorés, texte sans zone, vide', { skip }, async () => {
  assert.deepEqual(await brackets('<p>[début</p><p>fin]</p>'), []);
  assert.deepEqual(await brackets('<p>a [x<br>y] b</p>'), []);
  assert.deepEqual(await brackets('<p>Aucune zone ici, ni [] vide.</p>'), []);
  assert.deepEqual(await brackets(''), []);
});
test('brackets : zones dans un tableau de médicaments, attributs ignorés', { skip }, async () => {
  assert.deepEqual(await brackets('<table><tr><th>Substance</th></tr><tr><td><p>[substance]</p><p>[dose] mg</p></td></tr></table><p title="[attribut]">x</p>'), ['[substance]', '[dose]']);
});

test('fillBrackets : valeur normale, doublons remplis ensemble, valeur vide conservée', { skip }, async () => {
  const out = await fill('<p>[Nom], né le [date]. [Nom] [vide]</p>', { '[Nom]': 'Dupont Test', '[date]': '01.02.2003', '[vide]': '  ' });
  assert.equal(out, '<p>Dupont Test, né le 01.02.2003. Dupont Test [vide]</p>');
  assert.equal(await fill('<p>[a]</p>', {}), '<p>[a]</p>');
  assert.equal(await fill('<p>[a]</p>', null), '<p>[a]</p>');
});
test('fillBrackets : valeur hostile échappée, aucun élément créé', { skip }, async () => {
  const v = '<script>alert(1)</script> & "x" <img src=x onerror=alert(1)>';
  const out = await fill('<p>Nom : [Nom]</p>', { '[Nom]': v });
  assert.equal(out, '<p>Nom : &lt;script&gt;alert(1)&lt;/script&gt; &amp; "x" &lt;img src=x onerror=alert(1)&gt;</p>');
  const created = await page.evaluate(([h, x]) => { const s = window.LetterParse.sanitize(window.LetterParse.fillBrackets(h, x)); const d = document.createElement('div'); d.innerHTML = s; return [d.querySelectorAll('*').length, d.textContent]; }, ['<p>Nom : [Nom]</p>', { '[Nom]': v }]);
  assert.equal(created[0], 1, 'seul <p> existe, même après sanitize');
  assert.ok(created[1].includes('<script>alert(1)</script> & "x"'));
});
test('fillBrackets : une valeur contenant une zone n\'est pas re-substituée', { skip }, async () => {
  assert.equal(await fill('<p>[a] et [b]</p>', { '[a]': '[b]', '[b]': 'B' }), '<p>[b] et B</p>');
});
test('fillBrackets : zone dans un attribut ou une balise non touchée', { skip }, async () => {
  assert.equal(await fill('<p title="[a]">[a]</p>', { '[a]': 'X' }), '<p title="[a]">X</p>');
});
test('fillBrackets : valeur sans aucune clé de la lettre ignorée, clé inconnue du prototype', { skip }, async () => {
  assert.equal(await fill('<p>[constructor] [a]</p>', { '[a]': 'ok' }), '<p>[constructor] ok</p>');
  assert.equal(await fill('<p>[toString]</p>', {}), '<p>[toString]</p>');
});

test('Word rempli : valeur dans document.xml, zone remplie disparue, valeur échappée en XML', { skip }, async () => {
  const r = await page.evaluate(async () => {
    const html = window.LetterParse.sanitize(window.LetterParse.fillBrackets('<p>Patient [Nom du patient] et [autre zone].</p>', { '[Nom du patient]': 'Dupont & Fils <test>' }));
    const g = await window.LetterDocx.generate(html, { JSZip: window.JSZip });
    return window.JSZip.loadAsync(g.base64, { base64: true }).then((z) => z.file('word/document.xml').async('string'));
  });
  assert.ok(r.includes('Dupont &amp; Fils &lt;test&gt;'), 'valeur échappée en XML');
  assert.ok(!r.includes('[Nom du patient]'), 'zone remplie absente');
  assert.ok(r.includes('[autre zone]'), 'zone vide conservée');
  assert.ok(!/Dupont & Fils|<test>/.test(r), 'ni esperluette ni balise brutes');
});

test('textZones : seules les zones d\'un nœud texte unique sont remplissables', { skip }, async () => {
  const h = '<p>[a <b>b</b>] et [c] et <b>[d]</b></p>';
  assert.deepEqual(await page.evaluate((x) => window.LetterParse.textZones(x), h), ['[c]', '[d]']);
  assert.deepEqual(await brackets(h), ['[a b]', '[c]', '[d]'], 'brackets() inchangée pour l\'éditeur');
});
