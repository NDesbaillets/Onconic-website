// Absences : formulaire repliable, bandeau « À traiter », onglets groupés. Serveur statique et réponses simulées (données fictives).
// Nécessite Playwright : NODE_PATH=/opt/node-tools/node_modules node tests/absences/absences-page-ui.mjs
import http from 'node:http';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { console.log('Playwright absent : test de navigateur ignoré.'); process.exit(0); }
const ROOT = new URL('../../', import.meta.url).pathname;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
const server = http.createServer(async (req, res) => {
  const file = normalize(join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  if (!file.startsWith(ROOT)) { res.statusCode = 403; return res.end(); }
  try { res.setHeader('content-type', TYPES[extname(file)] || 'application/octet-stream'); res.end(await readFile(file)); } catch { res.statusCode = 404; res.end('404'); }
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const BASE = `http://127.0.0.1:${server.address().port}`;

// o : { role, validates, todo, agenda }
const MOCK = (o) => `
const o = ${JSON.stringify(o)};
const rpc = async (name) => {
  const ok = (data) => ({ data, error: null });
  switch (name) {
    case 'absence_context': return ok({ me: 'me', role: o.role, clinics: ['Thoracique'], validates: o.validates, pending: o.todo });
    case 'absence_people': return ok([{ id: 'me', name: 'Moi Fictive', role: o.role, clinics: ['Thoracique'], is_me: true }]);
    case 'absence_clinics': return ok([{ clinic: 'Thoracique', max_absent: 2 }]);
    case 'absence_grid': case 'absence_calendar': case 'absence_list': case 'absence_to_validate': case 'absence_approvals_all': case 'absence_rejected_to_manage': return ok([]);
    case 'absence_pending_count': return ok(o.todo);
    case 'absence_agenda_pending_count': return ok(o.agenda);
    case 'absence_agenda_context': return ok({ tab: o.agenda >= 0 && o.validates.length > 0, secretary_of: [] });
    case 'absence_agenda_tasks_list': return ok([]);
    case 'absence_notification_status': return ok({ pending: 0, failed: 0, sent: 0 });
    default: return ok(null);
  }
};
window.supabase = { createClient: () => ({
  auth: { getSession: async () => ({ data: { session: { user: { id: 'me' } } } }), signOut: async () => ({ error: null }) },
  rpc, functions: { invoke: async () => ({ data: null, error: null }) },
  from: () => { const q = { select: () => q, eq: () => q, single: async () => ({ data: { role: o.role } }), then: (r) => Promise.resolve({ data: [], error: null }).then(r) }; return q; } }) };`;

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const errors = [];
let step = 0; const ok = (m) => console.log(`ok ${++step} - ${m}`);
async function open(o, viewport = { width: 1280, height: 900 }) {
  const ctx = await browser.newContext({ viewport });
  await ctx.clock.setFixedTime(new Date('2026-11-18T10:00:00'));
  await ctx.addInitScript(MOCK(o));
  await ctx.route('**/*', (r) => (r.request().url().startsWith(BASE) ? r.continue() : r.abort()));
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await p.goto(BASE + '/app/absences.html');
  await p.locator('#ab-tool').waitFor({ state: 'visible' });
  await p.waitForTimeout(300);
  return p;
}
try {
  // Cadre validateur : formulaire replié, bandeau, groupes
  let p = await open({ role: 'cadre', validates: ['Thoracique'], todo: 3, agenda: 1 });
  assert.equal(await p.locator('#ab-form').isVisible(), false);
  assert.equal(await p.locator('#ab-new-btn').getAttribute('aria-expanded'), 'false');
  await p.locator('#ab-new-btn').click();
  assert.equal(await p.locator('#ab-form').isVisible(), true);
  assert.equal(await p.locator('#ab-new-btn').getAttribute('aria-expanded'), 'true');
  assert.equal(await p.evaluate(() => document.activeElement.id), 'ab-kind');
  await p.locator('#ab-new-btn').click();
  assert.equal(await p.locator('#ab-form').isVisible(), false);
  // erreur de validation : le formulaire reste ouvert
  await p.locator('#ab-new-btn').click();
  await p.locator('#ab-send').click();
  assert.match(await p.locator('#ab-msg').innerText(), /dates/);
  assert.equal(await p.locator('#ab-form').isVisible(), true);
  ok('formulaire replié par défaut, ouvert par le bouton, resté ouvert après erreur');

  const alerts = p.locator('#ab-alerts .ab-alert');
  assert.equal(await p.locator('#ab-t-plan').getAttribute('aria-selected'), 'true');
  assert.equal(await alerts.count(), 2);
  assert.match(await alerts.nth(0).innerText(), /3 demandes d'absence à valider/);
  assert.match(await alerts.nth(1).innerText(), /1 blocage Ultragenda à faire/);
  assert.equal(await p.locator('#ab-todo-n').innerText(), '3');
  await alerts.nth(0).getByRole('button', { name: 'Ouvrir' }).click();
  assert.equal(await p.locator('#ab-t-todo').getAttribute('aria-selected'), 'true');
  await p.locator('#ab-t-plan').click();
  await alerts.nth(1).getByRole('button', { name: 'Ouvrir' }).click();
  assert.equal(await p.locator('#ab-t-agenda').getAttribute('aria-selected'), 'true');
  assert.equal(await p.locator('.ab-grp-todo').isVisible(), true);
  assert.equal(await p.locator('.ab-grp-mgmt').isVisible(), true); // Historique visible pour tous
  ok('bandeau : compteurs sur Planning, clic vers le bon onglet, groupes visibles');
  await p.context().close();

  // n = 0 : aucune carte
  p = await open({ role: 'cadre', validates: ['Thoracique'], todo: 0, agenda: 0 });
  assert.equal(await p.locator('#ab-alerts .ab-alert').count(), 0);
  assert.equal(await p.locator('#ab-alerts').isVisible(), false);
  ok('aucune carte quand n = 0');
  await p.context().close();

  // Médecin assistant sans droit de validation : pas d'onglets ni de cartes « À traiter »
  p = await open({ role: 'clinician', validates: [], todo: 2, agenda: 2 });
  assert.equal(await p.locator('#ab-alerts .ab-alert').count(), 0);
  assert.equal(await p.locator('.ab-grp-todo').isVisible(), false);
  assert.equal(await p.locator('.ab-grp-lbl').isVisible(), false);
  assert.equal(await p.locator('#ab-t-todo').isVisible(), false);
  assert.equal(await p.locator('#ab-t-agenda').isVisible(), false);
  ok('médecin assistant : ni onglets ni cartes À traiter');
  await p.context().close();

  // Mobile : bandeau au-dessus de la ligne de flottaison, pas de défilement horizontal de la page
  p = await open({ role: 'cadre', validates: ['Thoracique'], todo: 3, agenda: 1 }, { width: 390, height: 800 });
  const top = await p.locator('#ab-alerts .ab-alert').first().evaluate((e) => e.getBoundingClientRect().top);
  assert.ok(top < 700, 'bandeau visible sans défilement : top=' + top);
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false);
  const left = (id) => p.locator('#' + id).evaluate((e) => e.getBoundingClientRect().left);
  assert.ok(await left('ab-t-todo') < await left('ab-t-plan'), 'À traiter en premier sur mobile');
  assert.ok((await p.locator('#ab-t-plan').evaluate((e) => e.getBoundingClientRect().height)) >= 44, 'onglets de 44 px');
  ok('mobile : bandeau visible (top ' + Math.round(top) + ' px), À traiter en premier');
  await p.context().close();

  assert.deepEqual(errors, [], 'aucune erreur de console');
  ok('aucune erreur de console');
} finally {
  await browser.close();
  server.close();
}
