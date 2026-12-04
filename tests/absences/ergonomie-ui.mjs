// Ergonomie : cibles tactiles, barre d'administration sur téléphone, aides repliables, sans débordement horizontal.
// Serveur statique et réponses simulées (aucune base distante, données fictives). Nécessite Playwright :
//   NODE_PATH=/opt/node-tools/node_modules node tests/absences/ergonomie-ui.mjs
import http from 'node:http';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch {
  if (process.env.ALLOW_NO_BROWSER === '1') { console.log('Playwright absent : test de navigateur ignoré (ALLOW_NO_BROWSER=1).'); process.exit(0); }
  console.error('Playwright absent : test en échec (ALLOW_NO_BROWSER=1 pour l\'ignorer).'); process.exit(1);
}
const ROOT = new URL('../../', import.meta.url).pathname;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
const server = http.createServer(async (req, res) => {
  const file = normalize(join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  if (!file.startsWith(ROOT)) { res.statusCode = 403; return res.end(); }
  try { res.setHeader('content-type', TYPES[extname(file)] || 'application/octet-stream'); res.end(await readFile(file)); } catch { res.statusCode = 404; res.end('404'); }
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const BASE = `http://127.0.0.1:${server.address().port}`;

const MOCK = (role, opt = {}) => `
window.__calls = []; window.__clients = 0;
let validators = [];
const rpc = async (name, args) => {
  window.__calls.push([name, args]);
  const ok = (data) => ({ data, error: null });
  switch (name) {
    case 'current_role_name': return ok(${JSON.stringify(role)});
    case 'admin_absence_config': return ok({ clinics: ${opt.emptyConfig ? '[]' : "[{ clinic: 'Thoracique', max_absent: 2, members: 3, validators }]"}, cadres: [{ id: 'c1', name: 'Alice Zed', role: 'cadre' }], cadres_sans_validation: 1 });
    case 'admin_members': if (${!!opt.membersFail}) return { data: null, error: { message: 'boom' } }; return ok([{ id: 'c1', role: 'cadre', absence_validator: true, full_name: 'Alice Zed' }, { id: 'c2', role: 'cadre', absence_validator: false, full_name: 'Bob Blanc' }]);
    case 'admin_set_absence_validators': validators = args.p_users; return ok(validators);
    case 'absence_circuit_overview': return ok({ circuits: [{ id: 1, name: 'Circuit général', is_default: true, pos: 0, assignments: [], active_steps: 0, members: 0 }], clinics: [{ clinic: 'Thoracique', members: 3, validators: validators.map((id) => ({ id, name: 'Alice Zed', role: 'cadre', active: true })), active_count: validators.length, goes_to: validators.length ? 'validators' : 'direction' }], members: [], steps: [], warnings: [], direction: [], admins: [] });
    case 'absence_circuit_get': return ok({ circuit: { id: 1, name: 'Circuit général', is_default: true }, steps: [], assignments: [], log: [] });
    case 'absence_notification_status': return ok({ pending: 0, failed: 0, sent: 0 });
    case 'absence_notification_failures': return ok([]);
    case 'absence_worker_health': return ok({ scheduled: true, configured: true });
    default: return ok(null);
  }
};
window.supabase = { createClient: () => (window.__clients++, { auth: { getSession: async () => ({ data: { session: { user: { id: 'me' } } } }), signOut: async () => ({ error: null }) }, rpc,
  from: () => { const q = { select: () => q, eq: () => q, order: () => q, limit: () => q, single: async () => ({ data: { role: 'admin' } }), then: (r) => Promise.resolve({ data: [], error: null }).then(r) }; return q; } }) };`;


const browser = await chromium.launch({ args: ['--no-sandbox'] });
let step = 0; const ok = (m) => console.log(`ok ${++step} - ${m}`);
async function open(path, viewport, touch) {
  const ctx = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch });
  await ctx.addInitScript(MOCK('admin', {}));
  await ctx.route('**/*', (r) => (r.request().url().startsWith(BASE) ? r.continue() : r.abort()));
  const page = await ctx.newPage();
  await page.goto(BASE + path);
  await page.waitForTimeout(600);
  return page;
}
const h = (p, sel) => p.locator(sel).evaluateAll((els) => els.map((e) => ({ h: e.getBoundingClientRect().height, w: e.getBoundingClientRect().width, t: (e.textContent || e.id || '').trim().slice(0, 20) })));
// éléments à mesurer : [page, sélecteurs] ; les conteneurs masqués par les rôles sont dévoilés pour la mesure
const TARGETS = [
  ['/app/planning.html', ['.pl-seg button']],
  ['/app/absences.html', ['#ab-prev', '#ab-next']],
  ['/app/ctcae.html', ['#ct-ver .ug-chip', '#ct-lang .ug-chip']],
  ['/admin/circuit-absences.html', ['.cc-ib', '.cc-b', '#cc-member']],
  ['/admin/diffusion-absences.html', ['#df-q']],
];
const PAGES = ['/admin/membres.html', '/admin/circuit-absences.html', '/admin/diffusion-absences.html', '/admin/calendrier.html', '/app/planning.html', '/app/absences.html', '/app/ctcae.html'];
const reveal = (p) => p.evaluate(() => document.querySelectorAll('[hidden]').forEach((e) => { if (!/^(cc-back|cc-ro-note|admin-nav|cc-scrim|cc-panel)$/.test(e.id) && !e.closest('dialog,template')) e.hidden = false; }));
try {
  for (const [vp, touch, min] of [[{ width: 390, height: 844 }, true, 44], [{ width: 1280, height: 900 }, false, 32]]) {
    for (const path of PAGES) {
      const p = await open(path, vp, touch);
      assert.ok((await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 1, `${path} ${vp.width} px : pas de défilement horizontal`);
      await p.context().close();
    }
    ok(`${vp.width} px : aucune page sans débordement horizontal`);
    for (const [path, sels] of TARGETS) {
      const p = await open(path, vp, touch);
      await reveal(p);
      for (const sel of sels) {
        const r = await h(p, sel);
        if (process.env.PROBE) console.log(vp.width, path, sel, JSON.stringify(r.map((x) => [x.t, Math.round(x.h), Math.round(x.w)])));
        assert.ok(r.length > 0, `${path} ${sel} : introuvable`);
        for (const x of r) if (x.h > 0) assert.ok(x.h >= min - 0.5, `${path} ${sel} « ${x.t} » : ${x.h} px < ${min}`);
      }
      await p.context().close();
    }
    ok(`${vp.width} px : cibles d'au moins ${min} px`);
  }
  // Tablette tactile large : circuit horizontal conservé, cibles de 44 px
  for (const width of [820, 1024]) {
    const p = await open('/admin/circuit-absences.html', { width, height: 900 }, true);
    await reveal(p);
    assert.equal(await p.locator('.cc-builder').evaluate((e) => getComputedStyle(e).flexDirection), 'row', `${width} px tactile : circuit horizontal`);
    for (const sel of ['.cc-ib', '.cc-b', '#cc-member']) for (const x of await h(p, sel)) if (x.h > 0) assert.ok(x.h >= 43.5, `${width} px tactile ${sel} : ${x.h} px`);
    await p.context().close();
  }
  ok('820 et 1024 px tactile : circuit horizontal, cibles de 44 px');
  // Ancre #valideurs : la barre ne fait pas défiler la page
  for (const width of [390, 360]) {
    const p = await open('/admin/circuit-absences.html#valideurs', { width, height: 800 }, true);
    const r = await p.evaluate(() => ({ y: window.scrollY, top: document.getElementById('valideurs').getBoundingClientRect().top }));
    assert.ok(r.y > 0 && Math.abs(r.top) <= 2, `${width} px : l'ancre reste au sommet, la barre ne remonte pas la page (${JSON.stringify(r)})`);
    await p.context().close();
  }
  ok('ancre #valideurs : scrollY non remonté par la barre');
  // Barre d'onglets : tout est visible, sans troncature, à 390 et 360 px
  for (const width of [390, 360]) {
    const p = await open('/admin/calendrier.html', { width, height: 800 }, true);
    const r = await p.locator('#admin-nav a').evaluateAll((as) => as.map((a) => [a.textContent, a.scrollWidth <= a.clientWidth, a.getBoundingClientRect().right]));
    assert.deepEqual(r.map((x) => x[0]), ['← The Hive', 'Membres', 'Validation', 'Diffusion', 'Calendrier']);
    const nav = await p.locator('#admin-nav').evaluate((e) => ({ s: e.scrollWidth, c: e.clientWidth }));
    if (width >= 390) assert.ok(nav.s <= nav.c, `${width} px : barre entièrement visible (${nav.s} > ${nav.c})`);
    else assert.match(await p.locator('#admin-nav').evaluate((e) => getComputedStyle(e).backgroundImage), /linear-gradient/, 'défilement avec dégradé de bord');
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth <= 1), true);
    assert.ok(await p.locator('#admin-nav a[aria-current="page"]').evaluate((a) => { const n = a.getBoundingClientRect(); return n.left >= -1 && n.right <= window.innerWidth + 1; }), 'onglet courant visible');
    assert.equal(await p.locator('#admin-nav a[aria-label="Validation des absences"]').count(), 1);
    await p.context().close();
  }
  ok('barre d\'administration entièrement visible à 390 px, défilable avec dégradé à 360 px');
  // Aides repliables : fermées par défaut, s'ouvrent au clic, #df-q de 44 px
  for (const [path, n] of [['/admin/diffusion-absences.html', 1], ['/admin/calendrier.html', 1], ['/admin/circuit-absences.html', 2]]) {
    for (const [vp, touch] of [[{ width: 390, height: 844 }, true], [{ width: 1280, height: 900 }, false]]) {
      const p = await open(path, vp, touch);
      await reveal(p);
      const d = p.locator('details.help');
      assert.equal(await d.count(), n, path);
      for (let i = 0; i < n; i++) {
        assert.equal(await d.nth(i).evaluate((e) => e.open), false, path + ' fermé par défaut');
        assert.ok((await d.nth(i).locator('summary').evaluate((e) => e.getBoundingClientRect().height)) >= 44);
        await d.nth(i).locator('summary').click();
        assert.equal(await d.nth(i).evaluate((e) => e.open), true, path + ' ouvert au clic');
      }
      await p.context().close();
    }
  }
  const p = await open('/admin/diffusion-absences.html', { width: 390, height: 844 }, true);
  await reveal(p);
  assert.equal(Math.round(await p.locator('#df-q').evaluate((e) => e.getBoundingClientRect().height)), 44);
  if (process.env.SHOT_DIR) await p.screenshot({ path: process.env.SHOT_DIR + '/diffusion-390.png', fullPage: true });
  await p.context().close();
  if (process.env.SHOT_DIR) {
    const m = await open('/admin/membres.html', { width: 390, height: 844 }, true);
    await m.screenshot({ path: process.env.SHOT_DIR + '/membres-390.png', fullPage: true }); await m.context().close();
  }
  ok('aides repliables fermées puis ouvertes au clic ; #df-q de 44 px');
} finally { await browser.close(); server.close(); }
