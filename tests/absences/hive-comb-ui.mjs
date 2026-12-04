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
  for (const width of [1280, 768, 390, 320]) {
    const p = await open(width);
    for (let n = 1; n <= 14; n++) {
      const { w, g, vis, rowBox, over } = await measure(p, n);
      assert.equal(vis.length, n, 'alvéoles visibles');
      assert.ok(over <= 1, `${width} px, ${n} alvéoles : pas de défilement horizontal`);
      // ordre visuel (y puis x) = ordre du DOM
      const idx = vis.map((_, i) => i);
      idx.sort((a, b) => (Math.abs(vis[a].y - vis[b].y) < 2 ? vis[a].x - vis[b].x : vis[a].y - vis[b].y));
      assert.deepEqual(idx, vis.map((_, i) => i), `${width} px, ${n} alvéoles : ordre visuel = ordre du DOM`);
      const rows = [];
      for (const t of vis) { const r = rows.find((r) => Math.abs(r[0].y - t.y) < 2); r ? r.push(t) : rows.push([t]); }
      const H = vis[0].h;
      // aucun chevauchement hors imbrication : en y moins de 0,25 × hauteur, aucun en x au même niveau
      for (let a = 0; a < vis.length; a++) for (let b = a + 1; b < vis.length; b++) {
        const A = vis[a], B = vis[b];
        const ox = Math.min(A.x + A.w, B.x + B.w) - Math.max(A.x, B.x), oy = Math.min(A.y + A.h, B.y + B.h) - Math.max(A.y, B.y);
        if (ox > 0.5 && oy > 0.5) assert.ok(Math.abs(A.y - B.y) >= 2 ? oy < 0.25 * H : ox <= 0.5, `${width} px, ${n} alvéoles : ${a} chevauche ${b}`);
      }
      rows.forEach((r, i) => {
        r.sort((a, b) => a.x - b.x);
        for (let j = 1; j < r.length; j++) near(r[j].x - (r[j - 1].x + r[j - 1].w), g, 1, `écart de ${g} px`);
        if (i > 0) {
          near(r[0].y - rows[i - 1][0].y, 0.75 * (H + g * 1.1547), 2, 'pas vertical');
          const d = Math.abs(r[0].x - rows[i - 1][0].x) / (w / 2); // décalage en demi-alvéoles : multiple impair
          near(Math.abs(d - 2 * Math.round((d - 1) / 2) - 1), 0, 0.05, `${width} px, ${n} alvéoles : décalage impair de demi-alvéoles (${d})`);
        }
        const centre = r.reduce((s, t) => s + t.x + t.w / 2, 0) / r.length;
        near(centre, rowBox.x + rowBox.width / 2, w / 2 + 2, 'rangée au plus près du centre');
      });
    }
    if (SHOTS) {
      for (const n of width === 1280 ? [6] : width === 390 ? [4] : []) {
        await measure(p, n);
        await mkdir(SHOTS, { recursive: true });
        await p.locator('.hive-group[data-group="common"]').screenshot({ path: join(SHOTS, `hive-${width}-${n}.png`) });
      }
    }
    await p.context().close();
    ok(`${width} px : 1 à 14 alvéoles, sans chevauchement, ordre visuel = DOM, décalages impairs, sans débordement`);
  }
  assert.deepEqual(errors, [], 'aucune erreur JS');
  console.log('The Hive en ruche : tout est passé.');
} finally { await browser.close(); server.close(); }
