// Français par défaut : redirections de la racine et de l'espace membre, accueil EN, plus aucun lien vers l'ancien /app/.
//   NODE_PATH=/opt/node-tools/node_modules node tests/absences/fr-defaut-ui.mjs
import http from 'node:http';
import { createRequire } from 'node:module';
import { readFile, readdir } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch {
  if (process.env.ALLOW_NO_BROWSER === '1') { console.log('Playwright absent : test de navigateur ignoré (ALLOW_NO_BROWSER=1).'); process.exit(0); }
  console.error('Playwright absent : test en échec (ALLOW_NO_BROWSER=1 pour l\'ignorer).'); process.exit(1);
}
const ROOT = new URL('../../', import.meta.url).pathname;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp' };
const server = http.createServer(async (req, res) => {
  let file = normalize(join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  if (!file.startsWith(ROOT)) { res.statusCode = 403; return res.end(); }
  if (file.endsWith('/')) file += 'index.html';
  try { res.setHeader('content-type', TYPES[extname(file)] || 'application/octet-stream'); res.end(await readFile(file)); } catch { res.statusCode = 404; res.end('404'); }
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const BASE = `http://127.0.0.1:${server.address().port}`;
let n = 0;
const ok = (m) => console.log(`ok ${++n} - ${m}`);

const browser = await chromium.launch();
const page = await browser.newPage();
const go = async (path) => { await page.goto(BASE + path); await page.waitForURL('**/fr/**', { timeout: 3000 }); const u = new URL(page.url()); return u.pathname + u.search + u.hash; };

assert.equal(await go('/'), '/fr/'); ok('/ mène à /fr/');
assert.equal(await go('/?x=1#frag'), '/fr/?x=1#frag'); ok('requête et ancre conservées');
assert.equal(await go('/app/'), '/fr/app/'); ok('/app/ mène à /fr/app/');
assert.equal(await go('/app/account.html#frag'), '/fr/app/compte.html#frag'); ok('/app/account.html mène à /fr/app/compte.html, ancre conservée');
await page.goto(BASE + '/en/');
assert.match(await page.title(), /Oncology made iconic/); ok('/en/ affiche l\'accueil anglais');
assert.equal(await page.getAttribute('a.brand', 'href'), '/en/');
await Promise.all([page.waitForURL('**/fr/'), page.click('a.lang')]);
ok('le lien FR de /en/ mène à /fr/');
await browser.close();
server.close();

// Aucun lien vers l'ancien espace membre anglais (les outils /app/<outil>.html restent)
async function html(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', 'tests', 'docs', 'memory', 'graphify-out'].includes(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...await html(p)); else if (e.name.endsWith('.html')) out.push(p);
  }
  return out;
}
const bad = [];
for (const f of await html(ROOT)) {
  const s = await readFile(f, 'utf8');
  if (/href="\/app\/"|\/app\/index\.html|\/app\/account\.html/.test(s) && !/to-fr\.js/.test(s)) bad.push(f.replace(ROOT, ''));
}
assert.deepEqual(bad, []); ok('aucune page ne renvoie vers /app/ ni /app/account.html');
console.log('Français par défaut : tout est passé.');
