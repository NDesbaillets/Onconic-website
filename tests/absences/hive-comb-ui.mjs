// The Hive : alvéoles imbriquées en ruche (rangées décalées d'une demi-alvéole, contiguës, ordre du DOM conservé).
// Serveur statique et réponses simulées (aucune base distante). Nécessite Playwright :
//   NODE_PATH=/opt/node-tools/node_modules node tests/absences/hive-comb-ui.mjs   (SHOTS=<dossier> pour les captures)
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

const MOCK = `
const ok = (data) => ({ data, error: null });
const q = { select: () => q, eq: () => q, single: async () => ok({ full_name: 'Test Fictif', role: 'admin', med_plus: true }) };
window.supabase = { createClient: () => ({ auth: { getSession: async () => ({ data: { session: { user: { id: 'me', email: 'a@example.com' } } } }), signOut: async () => ({ error: null }) },
  rpc: async (n) => ok(n === 'my_tools' ? ['formation','congres','oncoodle','absences','contacts','trials','lettres','limitations','medletters','annuaire','duree','planning','temporaires'] : null), from: () => q }) };`;

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const errors = [];
let step = 0; const ok = (m) => console.log(`ok ${++step} - ${m}`);

async function open(width, height = 900) {
  const ctx = await browser.newContext({ viewport: { width, height } });
  await ctx.addInitScript(MOCK);
  await ctx.route('**/*', (r) => (r.request().url().startsWith(BASE) ? r.continue() : r.abort()));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE + '/fr/app/index.html');
  await page.locator('#hive-app:not([hidden]) .hex-link:not([hidden])').first().waitFor();
  return page;
}
// Ne garde visibles que n alvéoles de la première rangée (les autres reçoivent hidden, comme auth.js) puis mesure.
async function measure(p, n) {
  return p.evaluate(async (n) => {
    const row = document.querySelector('.hive-group[data-group="common"] .hex-row');
    document.querySelectorAll('.hive-group').forEach((g, i) => { g.hidden = i !== 0; });
    while (row.querySelectorAll('.hex').length < n) row.appendChild(row.querySelector('.hex').cloneNode(true)); // complète à n alvéoles
    const all = [...row.querySelectorAll('.hex')];
    all.forEach((el, i) => { el.hidden = i >= n; el.classList.add('revealed'); });
    await new Promise((r) => setTimeout(r, 800));
    const w = parseFloat(getComputedStyle(row).getPropertyValue('--w')), g = parseFloat(getComputedStyle(row).getPropertyValue('--g'));
    const vis = all.filter((el) => !el.hidden).map((el) => { const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; });
    return { w, g, vis, rowBox: row.getBoundingClientRect().toJSON(), over: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  }, n);
}
const near = (a, b, tol, m) => assert.ok(Math.abs(a - b) <= tol, `${m} : ${a} vs ${b}`);

try {
  for (const width of [1280, 390]) {
    const p = await open(width);
    for (const n of [5, 7, 9]) {
      const { w, g, vis, rowBox, over } = await measure(p, n);
      assert.equal(vis.length, n, 'alvéoles visibles');
      const rows = [];
      for (const t of vis) { const r = rows.find((r) => Math.abs(r[0].y - t.y) < 2); r ? r.push(t) : rows.push([t]); }
      assert.ok(over <= 1, `${width} px : pas de défilement horizontal`);
      const H = vis[0].h;
      rows.forEach((r, i) => {
        r.sort((a, b) => a.x - b.x);
        for (let j = 1; j < r.length; j++) near(r[j].x - (r[j - 1].x + r[j - 1].w), g, 1, `écart de ${g} px`);
        if (i > 0) near(r[0].y - rows[i - 1][0].y, 0.75 * (H + g * 1.1547), 2, 'pas vertical');
        const centre = r.reduce((s, t) => s + t.x + t.w / 2, 0) / r.length;
        near(centre, rowBox.x + rowBox.width / 2, 2, 'rangée centrée');
      });
      if (rows.length > 1 && rows[1].length === rows[0].length - 1) { // rangée impaire complète
        // rangées consécutives : décalage d'une demi-alvéole entre leurs bords gauches (n et n-1 alvéoles centrées)
        near(Math.abs(rows[0][0].x - rows[1][0].x), w / 2, 1, 'décalage d\'une demi-alvéole');
      }
    }
    // ordre de tabulation = ordre du DOM
    const { w, vis } = await measure(p, 6);
    const order = await p.evaluate(() => [...document.querySelectorAll('.hive-group[data-group="common"] .hex:not([hidden])')].map((e) => e.textContent.trim().slice(0, 12)));
    const dom = await p.evaluate(() => { const row = document.querySelector('.hive-group[data-group="common"] .hex-row'); return [...row.querySelectorAll('.hex')].filter((e) => !e.hidden).map((e) => e.textContent.trim().slice(0, 12)); });
    assert.deepEqual(order, dom);
    assert.ok(w > 0 && vis.length === 6);
    if (SHOTS) {
      await mkdir(SHOTS, { recursive: true });
      await p.evaluate(() => document.querySelectorAll('.hive-group').forEach((g) => { g.hidden = false; }));
      await p.evaluate(() => document.querySelectorAll('.hex').forEach((el) => el.classList.add('revealed')));
      await p.screenshot({ path: join(SHOTS, `hive-${width}.png`), fullPage: true });
    }
    await p.context().close();
    ok(`${width} px : rangées décalées d'une demi-alvéole, écart constant, pas de 0,75 × hauteur, centrées, sans débordement`);
  }
  assert.deepEqual(errors, [], 'aucune erreur JS');
  console.log('The Hive en ruche : tout est passé.');
} finally { await browser.close(); server.close(); }
