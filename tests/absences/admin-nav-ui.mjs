// Administration des absences : barre d'onglets commune et page « Validation des absences » (section « Qui valide »).
// Serveur statique et réponses simulées (aucune base distante, données fictives). Nécessite Playwright :
//   NODE_PATH=/opt/node-tools/node_modules node tests/absences/admin-nav-ui.mjs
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
  from: () => { const q = { select: () => q, eq: () => q, order: () => q, limit: () => q, single: async () => ({ data: null }), then: (r) => Promise.resolve({ data: [], error: null }).then(r) }; return q; } }) };`;

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const errors = [];
let step = 0; const ok = (m) => console.log(`ok ${++step} - ${m}`);
async function open(role, path, viewport = { width: 1280, height: 900 }, opt = {}) {
  const ctx = await browser.newContext({ viewport });
  await ctx.addInitScript(MOCK(role, opt));
  await ctx.route('**/*', (r) => (r.request().url().startsWith(BASE) ? r.continue() : r.abort()));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { if (path.includes('circuit-absences')) errors.push(path + ' : ' + e.message); }); // les autres pages ne sont pas simulées en détail
  await page.goto(BASE + path);
  return page;
}
const calls = (p, name) => p.evaluate((n) => window.__calls.filter((c) => c[0] === n), name);

try {
  // Barre commune : quatre onglets, l'onglet courant porte aria-current
  const PAGES = [['/admin/membres.html', 'Membres et accès'], ['/admin/circuit-absences.html', 'Validation des absences'], ['/admin/diffusion-absences.html', 'Diffusion et agendas'], ['/admin/calendrier.html', 'Calendrier']];
  for (const [path, label] of PAGES) {
    const p = await open('admin', path);
    assert.deepEqual(await p.locator('#admin-nav a').allInnerTexts(), ['← The Hive', 'Membres', 'Validation', 'Diffusion', 'Calendrier']);
    assert.deepEqual(await p.locator('#admin-nav a[aria-current="page"]').evaluateAll((a) => a.map((x) => x.getAttribute('aria-label'))), [label]);
    assert.equal(await p.locator('.hive-back:visible').count(), 0, path + ' : plus de bouton de retour ni de rangée de boutons croisés');
    await p.context().close();
  }
  ok('barre présente sur les 4 pages, bon onglet courant');

  // Téléphone : barre sans troncature, cibles de 44 px, page sans défilement horizontal
  let p = await open('admin', '/admin/circuit-absences.html', { width: 390, height: 844 });
  assert.ok(await p.locator('#admin-nav').evaluate((e) => e.scrollWidth <= e.clientWidth), 'barre entièrement visible');
  assert.ok((await p.locator('#admin-nav a').first().evaluate((e) => e.getBoundingClientRect().height)) >= 44);
  assert.ok((await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 1, 'pas de défilement horizontal de la page');
  await p.context().close();
  ok('390 px : barre entièrement visible, cibles de 44 px');

  // Médecin cadre : lecture seule, ni barre, ni « Qui valide », ni suivi ; lien « ← Absences » ; aucun appel d'administration
  p = await open('cadre', '/admin/circuit-absences.html');
  await p.locator('#cc-tool').waitFor({ state: 'visible' });
  assert.equal(await p.locator('#admin-nav').isVisible(), false);
  assert.equal(await p.locator('#cc-back').isVisible(), true);
  assert.equal(await p.locator('#cc-back').getAttribute('href'), '/app/absences.html');
  assert.equal(await p.locator('#valideurs').isVisible(), false);
  assert.equal(await p.locator('#aa-notif-box').isVisible(), false);
  assert.equal((await calls(p, 'admin_absence_config')).length + (await calls(p, 'admin_members')).length, 0);
  await p.context().close();
  ok('cadre : pas de barre, « ← Absences » visible, section « Qui valide » absente et aucun appel');

  // Admin : section « Qui valide » en premier, lien « ← Absences » masqué, changement de valideur : RPC puis tableau rafraîchi
  p = await open('admin', '/admin/circuit-absences.html');
  await p.locator('#valideurs').waitFor({ state: 'visible' });
  assert.equal(await p.locator('#cc-back').isVisible(), false);
  const titles = await p.locator('#cc-tool h2').allTextContents();
  assert.match(titles.join('|'), /^Qui valide\|Circuit.*\|Simulateur/);
  assert.equal(await p.locator('#aa-notif-box').isVisible(), true);
  assert.match(await p.locator('.aa-off').innerText(), /Bob Blanc : pas encore validateur/);
  await p.locator('#cc-clinics-box > summary').click();
  assert.match(await p.locator('#cc-table').innerText(), /Aucun/);
  const before = (await calls(p, 'absence_circuit_overview')).length;
  await p.locator('.aa-cadres input[type=checkbox]').check();
  await p.waitForFunction(() => /Alice Zed/.test(document.getElementById('cc-table').textContent));
  const set = await calls(p, 'admin_set_absence_validators');
  assert.equal(set.length, 1); assert.deepEqual(set[0][1], { p_clinic: 'Thoracique', p_users: ['c1'] });
  assert.ok((await calls(p, 'absence_circuit_overview')).length > before, 'circuit relu');
  ok('admin : « Qui valide » en tête, changement de valideur enregistré et tableau du circuit rafraîchi');
  await p.locator('.aa-off button').click();
  await p.waitForFunction(() => window.__calls.some((c) => c[0] === 'admin_set_absence_validator'));
  assert.deepEqual((await calls(p, 'admin_set_absence_validator'))[0][1], { p_user: 'c2', p_on: true });
  ok('« Le rendre validateur » appelle admin_set_absence_validator');
  await p.context().close();

  // Un seul client Supabase partagé par admin-circuit.js et admin-absences.js
  p = await open('admin', '/admin/circuit-absences.html');
  await p.locator('#valideurs').waitFor({ state: 'visible' });
  assert.equal(await p.evaluate(() => window.__clients), 1);
  await p.context().close();
  ok('un seul client Supabase créé');

  // Direction : voit la barre et « Qui valide »
  p = await open('direction', '/admin/circuit-absences.html');
  await p.locator('#valideurs').waitFor({ state: 'visible' });
  assert.equal(await p.locator('#admin-nav').isVisible(), true);
  await p.context().close();
  ok('direction : barre et « Qui valide » visibles');

  // admin_members en échec : avertissement, pas de faux « aucun cadre »
  p = await open('admin', '/admin/circuit-absences.html', undefined, { membersFail: true });
  await p.locator('#valideurs').waitFor({ state: 'visible' });
  assert.match(await p.locator('#aa-msg').innerText(), /Liste des autres cadres indisponible/);
  assert.equal(await p.locator('.aa-off').count(), 0);
  assert.doesNotMatch(await p.locator('#aa-list').innerText(), /Aucun membre n'a encore le rôle/);
  await p.context().close();
  ok('admin_members en échec : avertissement discret');

  // Configuration vide : message explicite
  p = await open('admin', '/admin/circuit-absences.html', undefined, { emptyConfig: true });
  await p.locator('#valideurs').waitFor({ state: 'visible' });
  assert.match(await p.locator('#aa-list').innerText(), /Aucune clinique n'est configurée/);
  await p.context().close();
  ok('configuration vide : message explicite');

  // Ancienne adresse : simple redirection
  const old = await readFile(join(ROOT, 'admin/absences.html'), 'utf8');
  assert.match(old, /http-equiv="refresh" content="0;url=\/admin\/circuit-absences\.html#valideurs"/);
  assert.doesNotMatch(old, /<script/);
  ok('admin/absences.html redirige vers la section « Qui valide »');

  assert.deepEqual(errors, [], 'aucune erreur de page');
  ok('aucune erreur de page');
} finally { await browser.close(); server.close(); }
