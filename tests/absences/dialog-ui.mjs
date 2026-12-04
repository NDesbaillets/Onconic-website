// Composant OnconicDialog (assets/js/dialog.js) : confirmation, information, focus, file d'attente, mobile, repli natif.
// Serveur statique, aucune base. Nécessite Playwright :
//   NODE_PATH=/opt/node-tools/node_modules node tests/absences/dialog-ui.mjs      (captures : SHOTS_DIR=/dossier)
import http from 'node:http';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { console.log('Playwright absent : test de navigateur ignoré.'); process.exit(0); }
const ROOT = new URL('../../', import.meta.url).pathname;
const SHOTS = process.env.SHOTS_DIR || '';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };
const server = http.createServer(async (req, res) => {
  const file = normalize(join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  if (!file.startsWith(ROOT)) { res.statusCode = 403; return res.end(); }
  try { res.setHeader('content-type', TYPES[extname(file)] || 'application/octet-stream'); res.end(await readFile(file)); } catch { res.statusCode = 404; res.end('404'); }
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const URL_ = `http://127.0.0.1:${server.address().port}/tests/absences/fixtures/dialog.html`;
const browser = await chromium.launch({ args: ['--no-sandbox'] });
const ok = (m) => console.log('OK  ' + m);

async function open(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: opts.width || 1280, height: opts.height || 800 } });
  if (opts.init) await ctx.addInitScript(opts.init);
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(URL_);
  await p.waitForFunction(() => window.OnconicDialog);
  await p.evaluate(() => { window.R = []; window.ask = (m, o) => { const x = window.OnconicDialog.confirm(m, o).then((v) => window.R.push(v)); return x; }; });
  p._errs = errs;
  return p;
}
const D = 'dialog[open]';
const result = (p) => p.evaluate(() => window.R.slice());
const focusedText = (p) => p.evaluate(() => document.activeElement.textContent);

try {
  // ===== Résolution : Confirmer, Annuler, Échap, fond =====
  let p = await open();
  await p.focus('#opener');
  for (const [how, expected] of [['confirm', true], ['cancel', false], ['escape', false], ['backdrop', false]]) {
    await p.evaluate(() => { window.R = []; window.ask('Supprimer <b>x</b> ?\nDeuxième ligne.', { title: 'Supprimer', confirmLabel: 'Supprimer', danger: true }); });
    await p.waitForSelector(D);
    if (how === 'confirm') await p.click(D + ' button:has-text("Supprimer")');
    if (how === 'cancel') await p.click(D + ' button:has-text("Annuler")');
    if (how === 'escape') await p.keyboard.press('Escape');
    if (how === 'backdrop') await p.mouse.click(5, 5);
    await p.waitForFunction(() => window.R.length === 1);
    assert.deepEqual(await result(p), [expected], how);
    assert.equal(await p.locator('dialog').count(), 0, 'le dialogue est retiré du DOM');
  }
  ok('confirm : true à Confirmer, false à Annuler, Échap et clic sur le fond');

  // ===== Échap isolé de la page ; clic de fond seulement si l'appui a aussi eu lieu sur le fond =====
  await p.evaluate(() => { window.K = []; document.addEventListener('keydown', (e) => window.K.push(e.key)); window.R = []; window.ask('Message'); });
  await p.waitForSelector(D);
  await p.keyboard.press('Escape');
  await p.waitForFunction(() => window.R.length === 1);
  assert.deepEqual(await result(p), [false]);
  assert.deepEqual(await p.evaluate(() => window.K), [], 'Échap ne remonte pas au document');
  await p.keyboard.press('Escape');
  assert.deepEqual(await p.evaluate(() => window.K), ['Escape'], 'sans dialogue, l\'écouteur du document reçoit Échap');
  await p.evaluate(() => { window.R = []; window.ask('Message'); });
  await p.waitForSelector(D);
  const pb = await p.locator(D + ' p').boundingBox(); await p.mouse.move(pb.x + 5, pb.y + 5); await p.mouse.down(); await p.mouse.move(5, 5); await p.mouse.up();
  assert.equal(await p.locator(D).count(), 1, 'appui dans le dialogue, relâchement sur le fond : reste ouvert');
  await p.keyboard.press('Escape');
  await p.waitForFunction(() => window.R.length === 1);
  ok('Échap isolé du document, sélection relâchée sur le fond sans fermeture');

  // ===== Focus initial, retour du focus, Entrée =====
  await p.focus('#other'); await p.evaluate(() => { window.R = []; });
  await p.evaluate(() => { window.ask('Message', { danger: true, confirmLabel: 'Supprimer' }); });
  await p.waitForSelector(D);
  assert.equal(await focusedText(p), 'Annuler', 'danger : focus sur Annuler');
  await p.keyboard.press('Escape');
  await p.waitForFunction(() => window.R.length === 1);
  assert.equal(await p.evaluate(() => document.activeElement.id), 'other', 'le focus revient à l\'élément d\'origine');
  await p.evaluate(() => { window.R = []; window.ask('Message'); });
  await p.waitForSelector(D);
  assert.equal(await focusedText(p), 'Confirmer', 'sans danger : focus sur Confirmer');
  await p.keyboard.press('Enter');
  await p.waitForFunction(() => window.R.length === 1);
  assert.deepEqual(await result(p), [true], 'Entrée active le bouton focalisé');
  ok('focus initial, retour du focus, Entrée');

  // ===== Piège à focus =====
  await p.evaluate(() => { window.ask('Message'); });
  await p.waitForSelector(D);
  for (let i = 0; i < 6; i++) { await p.keyboard.press('Tab'); assert.ok(await p.evaluate(() => !!document.activeElement.closest('dialog')), 'Tab reste dans le dialogue'); }
  for (let i = 0; i < 6; i++) { await p.keyboard.press('Shift+Tab'); assert.ok(await p.evaluate(() => !!document.activeElement.closest('dialog')), 'Maj+Tab reste dans le dialogue'); }
  await p.keyboard.press('Escape');
  await p.waitForSelector('dialog', { state: 'detached' });
  ok('piège à focus');

  // ===== ARIA, texte brut =====
  await p.evaluate(() => { window.R = []; window.ask('Texte <b>x</b>', { title: 'Mon titre' }); });
  await p.waitForSelector(D);
  const aria = await p.evaluate(() => { const d = document.querySelector('dialog'); return { t: document.getElementById(d.getAttribute('aria-labelledby')).textContent, m: document.getElementById(d.getAttribute('aria-describedby')).textContent, b: d.querySelectorAll('b').length }; });
  assert.deepEqual(aria, { t: 'Mon titre', m: 'Texte <b>x</b>', b: 0 });
  await p.keyboard.press('Escape');
  await p.waitForFunction(() => window.R.length === 1);
  ok('aria-labelledby, aria-describedby, message non interprété comme HTML');

  // ===== File d'attente =====
  await p.evaluate(() => { window.R = []; window.ask('Premier'); window.ask('Second'); });
  await p.waitForSelector(D);
  assert.equal(await p.locator('dialog').count(), 1);
  assert.match(await p.locator(D + ' p').innerText(), /Premier/);
  await p.click(D + ' button:has-text("Confirmer")');
  await p.waitForFunction(() => document.querySelector('dialog[open] p')?.textContent === 'Second');
  assert.equal(await p.locator('dialog').count(), 1);
  await p.click(D + ' button:has-text("Annuler")');
  await p.waitForFunction(() => window.R.length === 2);
  assert.deepEqual(await result(p), [true, false]);
  ok('deux appels simultanés traités l\'un après l\'autre');

  // ===== alert =====
  await p.evaluate(() => { window.R = []; window.OnconicDialog.alert('Erreur', { title: 'Action impossible' }).then(() => window.R.push('ok')); });
  await p.waitForSelector(D);
  assert.equal(await p.locator(D + ' button').count(), 1);
  assert.equal(await p.locator(D + ' h2').innerText(), 'Action impossible');
  await p.click(D + ' button:has-text("OK")');
  await p.waitForFunction(() => window.R.length === 1);
  ok('alert : un seul bouton OK, résolu');
  assert.deepEqual(p._errs, []);
  await p.context().close();

  // ===== Captures et mobile =====
  const long = 'Supprimer le circuit « Thoracique » ? Ses membres suivront le circuit général pour leurs nouvelles demandes ; les demandes en cours gardent leur circuit.';
  for (const w of [1280, 390]) {
    p = await open({ width: w, height: w === 390 ? 780 : 800 });
    await p.evaluate((m) => { window.ask(m, { title: 'Supprimer', confirmLabel: 'Supprimer', danger: true }); }, long);
    await p.waitForSelector(D);
    await p.waitForTimeout(250);
    if (SHOTS) await p.screenshot({ path: `${SHOTS}/dialogue-${w}.png` });
    if (w === 390) {
      const g = await p.evaluate(() => { const r = document.querySelector('dialog').getBoundingClientRect(); return { l: r.left, r: r.right, w: innerWidth, sw: document.documentElement.scrollWidth, bh: [...document.querySelectorAll('dialog button')].map((b) => b.getBoundingClientRect().height) }; });
      assert.equal(g.l, 0); assert.equal(g.r, g.w, 'plein bord'); assert.ok(g.sw <= g.w, 'aucun débordement');
      assert.ok(g.bh.every((h) => h >= 44), 'boutons >= 44 px : ' + g.bh);
    }
    await p.context().close();
  }
  ok('390 px : plein bord, boutons >= 44 px, sans débordement');

  // ===== Repli natif =====
  p = await open({ init: 'delete window.HTMLDialogElement; window.__native = []; window.confirm = (m) => (window.__native.push("confirm:" + m), true); window.alert = (m) => window.__native.push("alert:" + m);' });
  const r = await p.evaluate(async () => { const c = await window.OnconicDialog.confirm('Q ?'); await window.OnconicDialog.alert('Info'); return { c, n: window.__native, d: document.querySelectorAll('dialog').length }; });
  assert.deepEqual(r, { c: true, n: ['confirm:Q ?', 'alert:Info'], d: 0 });
  ok('repli sur confirm et alert natifs sans HTMLDialogElement');
  await p.context().close();
} finally { await browser.close(); server.close(); }
