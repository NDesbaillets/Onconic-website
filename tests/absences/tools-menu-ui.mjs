// Menu « Mes outils » de l'en-tête : droits, clavier, accessibilité, téléphone, cohérence avec la ruche. Serveur statique et réponses simulées.
//   NODE_PATH=/opt/node-tools/node_modules node tests/absences/tools-menu-ui.mjs   (SHOTS=<dossier> pour les captures)
import http from 'node:http';
import { createRequire } from 'node:module';
import { readFile, mkdir } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch {
  if (process.env.ALLOW_NO_BROWSER === '1') { console.log('Playwright absent : test de navigateur ignoré (ALLOW_NO_BROWSER=1).'); process.exit(0); }
  console.error('Playwright absent : test en échec (ALLOW_NO_BROWSER=1 pour l\'ignorer).'); process.exit(1);
}
const ROOT = new URL('../../', import.meta.url).pathname;
const SHOTS = process.env.SHOTS;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp' };
const server = http.createServer(async (req, res) => {
  const file = normalize(join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  if (!file.startsWith(ROOT)) { res.statusCode = 403; return res.end(); }
  try { res.setHeader('content-type', TYPES[extname(file)] || 'application/octet-stream'); res.end(await readFile(file)); } catch { res.statusCode = 404; res.end('404'); }
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const BASE = `http://127.0.0.1:${server.address().port}`;

const ALL = ['formation', 'congres', 'oncoodle', 'absences', 'contacts', 'trials', 'lettres', 'limitations', 'medletters', 'annuaire', 'duree', 'planning', 'temporaires'];
// Réponses simulées : rôle et outils fixés par page ; toute autre lecture renvoie un résultat vide.
const mock = (role, tools, fail) => `
const ok = (data) => ({ data, error: null });
const chain = () => new Proxy(function () {}, { get: (_, k) => (k === 'then' ? (f) => f(ok([])) : chain()), apply: () => chain() });
window.supabase = { createClient: () => ({ auth: { getSession: async () => ({ data: { session: { user: { id: 'me', email: 'a@example.com' } } } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }), signOut: async () => ({ error: null }) },
  rpc: async (n) => n === 'current_role_name' ? ${fail ? "({ data: null, error: { message: 'x' } })" : `ok(${JSON.stringify(role)})`} : n === 'my_tools' ? ${tools === null ? "({ data: null, error: { message: 'x' } })" : `ok(${JSON.stringify(tools)})`} : ok(null), from: () => chain() }) };`;

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const errors = [];
let step = 0; const ok = (m) => console.log(`ok ${++step} - ${m}`);
async function open(path, role, tools, width = 1280, fail = false) {
  const ctx = await browser.newContext({ viewport: { width, height: 800 } });
  await ctx.addInitScript(mock(role, tools, fail));
  await ctx.route('**/*', (r) => (r.request().url().startsWith(BASE) ? r.continue() : r.abort()));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(path + ' : ' + e.message));
  await page.goto(BASE + path);
  await page.waitForTimeout(400);
  return page;
}
const hrefs = (p) => p.locator('.tm-panel .tm-list a').evaluateAll((a) => a.map((x) => x.getAttribute('href')));
const fullTools = await (async () => { // TOOLS tel que publié par le script
  const p = await open('/app/planning.html', 'admin', ALL); const t = await p.evaluate(() => window.ONCONIC_TOOLS); await p.context().close(); return t;
})();
const flat = fullTools.flatMap(([, e]) => e);

try {
  // (5) cohérence avec la ruche : mêmes alvéoles, mêmes clés et rôles (Lettres d'assurance : deux tuiles fusionnées)
  const hive = await readFile(ROOT + 'fr/app/index.html', 'utf8');
  const tiles = new Map();
  for (const m of hive.matchAll(/<a class="hex hex-link"([^>]*)>/g)) {
    const at = (n) => (m[1].match(new RegExp(`${n}="([^"]*)"`)) || [])[1] || '';
    const href = at('href'), roles = new Set(at('data-roles').split(' ').filter(Boolean));
    const t = tiles.get(href) || { tool: at('data-tool'), roles: new Set(), plus: false, priv: false };
    roles.forEach((r) => t.roles.add(r));
    t.plus ||= /\sdata-plus[\s>=]/.test(m[1]); t.priv ||= /\sdata-private[\s>=]/.test(m[1]);
    tiles.set(href, t);
  }
  assert.deepEqual(flat.map((e) => e[1]).sort(), [...tiles.keys()].sort(), 'mêmes adresses que la ruche');
  for (const [, href, tool, roles, flag] of flat) {
    const t = tiles.get(href);
    assert.equal(tool, t.tool, `${href} : clé d'outil`);
    assert.deepEqual(new Set(roles.split(' ').filter(Boolean)), t.roles, `${href} : rôles`);
    assert.equal(flag === 'plus', t.plus, `${href} : plus`); assert.equal(flag === 'private', t.priv, `${href} : privé`);
  }
  ok('TOOLS identique aux alvéoles de la ruche');

  // (1) droits
  let p = await open('/app/planning.html', 'admin', ALL);
  assert.deepEqual(await hrefs(p), flat.map((e) => e[1]), 'admin : tout, dans l\'ordre de la ruche');
  assert.equal(await p.locator('.tm-panel .tm-all').getAttribute('href'), '/fr/app/');
  await p.locator('.tm-btn').click();
  assert.equal(await p.locator('.tm-panel .tm-all').isVisible(), true, 'lien final visible');
  assert.equal(await p.locator('.nav > a', { hasText: 'The Hive' }).count(), 1, 'lien The Hive conservé');
  ok('admin : toutes les entrées, lien The Hive conservé');
  await p.context().close();

  p = await open('/app/planning.html', 'clinician', ['formation', 'congres', 'oncoodle', 'absences', 'contacts', 'trials', 'lettres', 'limitations', 'annuaire', 'planning']);
  let h = await hrefs(p);
  assert.ok(!h.includes('/admin/membres.html') && !h.includes('/app/temporaires.html') && !h.includes('/app/duree.html') && !h.includes('/app/lettres-medicales.html'));
  assert.ok(h.includes('/app/ctcae.html') && h.includes('/app/absences.html') && h.includes('/fr/app/compte.html'));
  ok('médecin : ni Administration, ni Comptes temporaires, ni Durée, ni Lettres médicales');
  await p.context().close();

  p = await open('/app/planning.html', 'cadre', ['formation', 'absences', 'trials', 'planning', 'medletters']);
  h = await hrefs(p);
  assert.ok(h.includes('/app/lettres-medicales.html') && h.includes('/app/ctcae.html') && !h.includes('/app/congres.html'), 'cadre : droits du médecin, outils réels');
  await p.context().close();

  p = await open('/app/planning.html', 'assistant', ['formation', 'oncoodle', 'contacts', 'lettres', 'annuaire', 'duree', 'planning']);
  h = await hrefs(p);
  assert.ok(!h.includes('/app/congres.html') && !h.includes('/app/trials.html') && !h.includes('/app/absences.html') && !h.includes('/app/temporaires.html') && !h.includes('/admin/membres.html'));
  assert.ok(h.includes('/app/duree.html') && h.includes('/app/lettres.html'));
  assert.equal(await p.locator('.tm-group').count(), 3);
  ok('assistante : seulement les outils de my_tools, Comptes temporaires absent sans la fonction');
  await p.context().close();

  p = await open('/app/planning.html', 'assistant', ['formation', 'temporaires']);
  assert.ok((await hrefs(p)).includes('/app/temporaires.html'));
  await p.context().close();
  p = await open('/app/planning.html', 'direction', ['formation']);
  assert.deepEqual(await hrefs(p), ['/app/formation.html', '/fr/app/compte.html', '/admin/membres.html'], 'direction : Administration par rôle, sans clé');
  assert.equal(await p.locator('.tm-group').count(), 1, 'groupe vide non affiché');
  await p.context().close();

  // repli quand my_tools échoue : rôles seuls, sans outils « plus » ni privés
  const byRole = (r) => flat.filter(([, , , roles, flag]) => !flag && (roles === '' || roles.split(' ').includes(r))).map((e) => e[1]);
  p = await open('/app/planning.html', 'admin', null);
  h = await hrefs(p);
  assert.deepEqual(h, flat.filter((e) => e[4] !== 'private').map((e) => e[1]), 'admin en repli : tout sauf privé');
  await p.context().close();
  p = await open('/app/planning.html', 'clinician', null);
  assert.deepEqual(await hrefs(p), byRole('clinician'), 'médecin en repli : selon les rôles, sans plus ni privé');
  await p.context().close();
  p = await open('/app/planning.html', 'cdc', null);
  assert.deepEqual(await hrefs(p), byRole('clinician'), 'cdc traité comme médecin');
  await p.context().close();
  p = await open('/app/planning.html', 'pharmacist', null);
  h = await hrefs(p);
  assert.deepEqual(h, flat.filter(([, , , roles, flag]) => !flag && (roles === '' || /clinician|assistant/.test(roles))).map((e) => e[1]), 'pharmacien : médecin + assistante cumulés');
  assert.ok(!h.includes('/admin/membres.html') && !h.includes('/app/temporaires.html') && !h.includes('/app/lettres-medicales.html'));
  await p.context().close();
  p = await open('/app/planning.html', 'nurse', null);
  assert.deepEqual(await hrefs(p), byRole('nurse'));
  await p.context().close();
  // nurse avec my_tools : exactement les alvéoles de la ruche marquées nurse (+ Mon compte)
  const nurseKeys = flat.filter((e) => e[3].split(' ').includes('nurse')).map((e) => e[2]);
  const nurseHrefs = [...tiles].filter(([, t]) => t.roles.has('nurse')).map(([href]) => href).sort();
  assert.deepEqual(nurseHrefs.map((x) => x.replace(/^\/fr/, '')).sort(), flat.filter((e) => e[3].split(' ').includes('nurse')).map((e) => e[1]).sort(), 'nurse : ruche');
  p = await open('/app/planning.html', 'nurse', nurseKeys);
  assert.deepEqual((await hrefs(p)).filter((x) => x !== '/fr/app/compte.html').sort(), nurseHrefs.sort(), 'nurse : Durée, Key trials, Formation, annuaires, etc. seulement');
  await p.context().close();
  ok('repli sans my_tools, pharmacist, cdc, nurse');

  p = await open('/app/planning.html', 'member', []);
  assert.equal(await p.locator('.tm').count(), 0, 'member : pas de menu');
  await p.context().close();
  p = await open('/app/planning.html', 'admin', ALL, 1280, true);
  assert.equal(await p.locator('.tm').count(), 0, 'lecture en échec : pas de menu');
  await p.context().close();
  ok('member et lecture en échec : pas de menu');

  // (2)(3) clavier, aria, page courante
  p = await open('/app/absences.html', 'admin', ALL);
  const btn = p.locator('.tm-btn');
  assert.equal(await btn.getAttribute('aria-expanded'), 'false');
  assert.equal(await btn.getAttribute('aria-controls'), 'tm-panel');
  assert.equal(await p.locator('.tm-panel').isVisible(), false);
  await btn.focus(); await p.keyboard.press('Enter');
  assert.equal(await btn.getAttribute('aria-expanded'), 'true');
  assert.equal(await p.locator('.tm-panel').isVisible(), true);
  assert.equal(await p.locator('.tm-panel a[aria-current="page"]').getAttribute('href'), '/app/absences.html');
  await p.keyboard.press('Tab');
  assert.equal(await p.evaluate(() => document.activeElement.getAttribute('href')), '/app/formation.html', 'Tab : premier lien');
  await p.keyboard.press('Tab');
  assert.equal(await p.evaluate(() => document.activeElement.getAttribute('href')), '/app/congres.html', 'Tab : ordre visuel');
  if (SHOTS) { await mkdir(SHOTS, { recursive: true }); await p.screenshot({ path: join(SHOTS, 'tools-menu-1280.png') }); }
  await p.keyboard.press('Escape');
  assert.equal(await btn.getAttribute('aria-expanded'), 'false');
  assert.equal(await p.evaluate(() => document.activeElement.className), 'tm-btn', 'Échap rend le focus au bouton');
  await btn.focus(); await p.keyboard.press('ArrowDown');
  assert.equal(await p.evaluate(() => document.activeElement.getAttribute('href')), '/app/formation.html', 'flèche bas : premier lien');
  await p.mouse.click(5, 400);
  assert.equal(await btn.getAttribute('aria-expanded'), 'false', 'clic extérieur ferme');
  await btn.click(); assert.equal(await btn.getAttribute('aria-expanded'), 'true');
  const box = await p.locator('.tm-panel').boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 1280 && box.y + box.height <= 800 + 1, 'panneau dans la fenêtre');
  ok('clavier, aria-expanded, aria-current, clic extérieur');
  await p.context().close();

  // (4) téléphone
  for (const w of [390, 360]) {
    p = await open('/app/absences.html', 'admin', ALL, w);
    await p.locator('.nav-toggle').click();
    const b = p.locator('.tm-btn');
    assert.equal(await p.locator('.tm-panel').isVisible(), false);
    await b.click();
    assert.equal(await b.getAttribute('aria-expanded'), 'true');
    const m = await p.evaluate(() => ({
      over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      pos: getComputedStyle(document.querySelector('.tm-panel')).position,
      small: [...document.querySelectorAll('.tm-btn, .tm-panel a')].filter((a) => a.getBoundingClientRect().height < 43.5).map((a) => a.textContent),
      out: [...document.querySelectorAll('.tm-panel a')].filter((a) => a.getBoundingClientRect().right > innerWidth).length }));
    assert.ok(m.over <= 1, `${w} px : pas de débordement`); assert.equal(m.pos, 'static'); assert.deepEqual(m.small, [], 'cibles de 44 px'); assert.equal(m.out, 0);
    if (SHOTS && w === 390) await p.screenshot({ path: join(SHOTS, 'tools-menu-390.png'), fullPage: false });
    await p.context().close();
  }
  ok('téléphone 390 et 360 px : accordéon, cibles 44 px, pas de débordement');

  // 800 px : le panneau reste dans la fenêtre
  p = await open('/app/absences.html', 'admin', ALL, 800);
  await p.locator('.tm-btn').click();
  const b8 = await p.locator('.tm-panel').boundingBox();
  assert.ok(b8.x >= 0 && b8.x + b8.width <= 800, '800 px : pas de débordement horizontal');
  await p.context().close();
  ok('800 px : panneau dans la fenêtre');

  // téléphone : Échap ferme tout sans perdre le focus ; refermer le hamburger referme le panneau
  p = await open('/app/absences.html', 'admin', ALL, 390);
  await p.locator('.nav-toggle').click(); await p.locator('.tm-btn').click();
  await p.keyboard.press('Escape');
  assert.equal(await p.locator('.nav-toggle').getAttribute('aria-expanded'), 'false');
  assert.equal(await p.locator('.tm-btn').getAttribute('aria-expanded'), 'false');
  assert.equal(await p.evaluate(() => document.activeElement.className.includes('nav-toggle')), true, 'focus sur le hamburger visible');
  await p.locator('.nav-toggle').click();
  assert.equal(await p.locator('.tm-panel').isVisible(), false, 'panneau fermé à la réouverture');
  await p.locator('.tm-btn').click(); await p.locator('.nav-toggle').click();
  assert.equal(await p.locator('.tm-btn').getAttribute('aria-expanded'), 'false', 'hamburger refermé : panneau refermé');
  await p.context().close();
  ok('téléphone : Échap sans perte de focus, hamburger referme le panneau');

  // (6) autres pages, ruche sans menu
  for (const [path, role] of [['/app/planning.html', 'admin'], ['/admin/membres.html', 'admin'], ['/fr/app/compte.html', 'clinician'], ['/app/trials.html', 'clinician'], ['/admin/calendrier.html', 'admin']]) {
    p = await open(path, role, ALL);
    assert.equal(await p.locator('.tm-btn').count(), 1, path);
    assert.equal(await p.locator('.tm-panel a[aria-current="page"]').count(), path === '/admin/calendrier.html' ? 0 : 1, path);
    await p.context().close();
  }
  p = await open('/fr/app/index.html', 'admin', ALL);
  assert.equal(await p.locator('.tm').count(), 0, 'la ruche n\'a pas de menu');
  await p.context().close();
  ok('pages testées ; la ruche sans menu');
  assert.deepEqual(errors, [], 'aucune erreur JS');
  ok('aucune erreur JS');
} finally { await browser.close(); server.close(); }
