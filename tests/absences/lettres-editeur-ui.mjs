// Éditeur du texte des lettres (app/lettres-gestion.html + assets/vendor/letter-editor.js) : ouverture, saisie, mise en forme, tableau, enregistrement
// avec contrôle optimiste, conflit, collage hostile, barre d'outils au clavier, téléphone. Réponses simulées, aucune base distante.
// Nécessite Playwright (Chromium) : node tests/absences/lettres-editeur-ui.mjs
import http from 'node:http';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { console.log('Playwright absent : test de navigateur ignoré.'); process.exit(0); }
const ROOT = new URL('../../', import.meta.url).pathname;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
// EDITOR_BUNDLE=/chemin/letter-editor.js : essai d'un paquet recompilé sans toucher au fichier commité
const server = http.createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = process.env.EDITOR_BUNDLE && path === '/assets/vendor/letter-editor.js' ? process.env.EDITOR_BUNDLE : normalize(join(ROOT, path));
  if (!file.startsWith(ROOT) && file !== process.env.EDITOR_BUNDLE) { res.statusCode = 403; return res.end(); }
  try { res.setHeader('content-type', TYPES[extname(file)] || 'application/octet-stream'); res.end(await readFile(file)); } catch { res.statusCode = 404; res.end('404'); }
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const BASE = `http://127.0.0.1:${server.address().port}`;

// Lettres fictives : tableau des médicaments avec thead/tbody (forme d'un import Word), titres, listes, exposants
const TABLE = '<table><thead><tr><th><p>Substance et posologie</p></th><th><p>Nom commercial et firme</p></th><th><p>Code d’indication</p></th></tr></thead><tbody><tr><td><p>Pembrolizumab</p><p>200 mg IV</p></td><td><p>Keytruda</p><p>MSD</p></td><td><p>21251.01</p></td></tr><tr><td><p>Carboplatine</p><p>AUC 5</p></td><td><p>Carboplatine Teva</p><p>Teva</p></td><td><p>LS, sans LIM</p></td></tr></tbody></table>';
const BODY = '<p>Demande de garantie : traitement fictif</p><h2>Diagnostic</h2><p>Carcinome fictif, stade IV<sup>1</sup>.</p><ul><li><p>Premier point</p></li><li><p>Second point</p></li></ul><p>Médicament demandé</p>' + TABLE + '<p><strong>Justification</strong> : texte de justification.</p><p>Zone [à compléter] fictive.</p>';
const MOCK = `
const S = window.__SCEN;
const mk = (id, clinic, title, stale) => ({ id, position: id, file: 'l' + id + '.docx', title, clinic, diagnosis: 'CBNPC', markers: '', lines: ['1L'], trial: '', keywords: '', note: null, coverage: ['ls_code'],
  updated_at: '2026-12-01T10:00:00Z', docx_current: !stale, drugs: [{ substance: 'Pembrolizumab', brand: 'Keytruda', company: 'MSD', code: '21251.01', route: 'IV' }, { substance: 'Carboplatine', brand: 'Carboplatine Teva', company: 'Teva', code: 'LS, sans LIM', route: 'IV' }], html: S.body });
const rows = [mk(1, 'Thoracique', 'Lettre fictive thoracique', false), mk(2, 'Urologie', 'Lettre fictive urologie', true), mk(3, 'Thoracique', 'Lettre fictive autre', false)];
// Lettre 3 : posologie et voie corrigées à la main en base (le tableau relu dirait autre chose)
Object.assign(rows[2].drugs[0], { posology: 'Posologie corrigée à la main', route: 'SC' });
window.__rows = rows; window.__calls = []; window.__external = []; window.__csp = [];
document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI + ' ' + (e.sample || '').slice(0, 70) + ' @' + (e.sourceFile || '').split('/').pop() + ':' + e.lineNumber));
const builder = (table) => {
  let ids = null, cols = '';
  const run = () => {
    // Avant la migration docx_current : la colonne n'existe pas, le serveur répond 42703 (puis succès sans la colonne)
    if (table === 'letters' && S.legacy && /docx_current/.test(cols)) { window.__legacy = (window.__legacy || 0) + 1; return { data: null, error: { code: '42703', message: 'column letters.docx_current does not exist' } }; }
    if (table === 'letters_meta') return { data: { source_file: 'fictif.xlsx', imported_at: '2026-11-01T10:00:00Z', row_count: rows.length }, error: null };
    if (table === 'profiles') return { data: { role: 'admin' }, error: null };
    let out = table === 'letters' ? rows : [];
    if (ids) out = out.filter((r) => ids.includes(r.id));
    return { data: JSON.parse(JSON.stringify(out)), error: null };
  };
  const q = { select: (c) => { cols = c || ''; return q; }, order: () => q, eq: (c, v) => { ids = [v]; return q; }, in: (c, v) => { ids = v; return q; }, range: () => q, limit: () => q,
    single: async () => { const r = run(); if (r.error) return r; return r.data.length ? { data: r.data[0], error: null } : { data: null, error: { message: 'introuvable' } }; },
    maybeSingle: async () => { const r = run(); return { data: r.data[0] || null, error: null }; }, then: (ok, ko) => Promise.resolve(run()).then(ok, ko) };
  return q;
};
let n = 0;
const sb = {
  auth: { getSession: async () => ({ data: { session: { user: { id: 'me' } } } }), signOut: async () => ({ error: null }) },
  from: builder,
  rpc: async (name, a) => {
    window.__calls.push({ name, args: JSON.parse(JSON.stringify(a || {})) });
    if (name === 'letters_is_admin_any') return { data: true, error: null };
    if (name === 'letters_my_clinics') return { data: S.my, error: null };
    if (name === 'letters_list') return { data: rows.filter((r) => !S.my || S.my.includes(r.clinic) || true).map((r) => ({ ...r, html: undefined, total: rows.length })), error: null };
    if (name === 'letters_facets') return { data: { total: rows.length, clinics: [{ v: 'Thoracique', n: 2 }, { v: 'Urologie', n: 1 }], coverage: [{ v: 'ls_code', n: 3 }], lines: [], routes: [], substances: [], brands: [], companies: [] }, error: null };
    if (name === 'letters_history') return { data: [{ version_id: 9, n: 3 + window.__saved, action: 'update', created_at: '2026-12-05T09:30:00Z', author: 'Dre Fictive', reason: 'mise à jour', title: 'x' }], error: null };
    if (name === 'letters_save_html') {
      if (window.__slow) await new Promise((ok) => setTimeout(ok, window.__slow));
      if (window.__conflict) return { data: null, error: { code: '40001', message: 'conflit : la lettre a été modifiée' } };
      if (window.__denied) return { data: null, error: { code: '42501', message: 'admin only : clinique non gérée (Urologie)' } };
      const r = rows.find((x) => x.id === a.p_id);
      if (a.p_html === r.html && !a.p_title) return { data: r.updated_at, error: null };
      r.html = a.p_html; r.drugs = a.p_drugs; if (a.p_title) r.title = a.p_title; r.updated_at = '2026-12-09T1' + (++n) + ':00:00Z'; window.__saved++;
      return { data: r.updated_at, error: null };
    }
    return { data: null, error: null };
  },
};
window.__saved = 0;
window.supabase = { createClient: () => sb };`;

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const errors = [];
const external = [];
async function open(viewport, scen, quiet) {
  const ctx = await browser.newContext({ viewport, permissions: ['clipboard-read', 'clipboard-write'] });
  await ctx.addInitScript(`window.__SCEN = ${JSON.stringify({ ...scen, body: BODY })};` + MOCK);
  await ctx.route('**/*', (r) => { const u = r.request().url(); if (u.startsWith(BASE)) return r.continue(); external.push(u); return r.abort(); });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (!quiet && m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.goto(BASE + '/app/lettres-gestion.html');
  await page.locator('#lg-body tr').first().waitFor();
  return page;
}
let step = 0; const ok = (m) => console.log(`ok ${++step} - ${m}`);
const calls = (p, name) => p.evaluate((n) => window.__calls.filter((c) => c.name === n), name);
const dlg = (p, label) => p.locator('dialog.oc-dialog[open]').getByRole('button', { name: label, exact: true }).click();
const EDIT = '.letter-editor-content';
// Tiptap rend le focus à l'éditeur au prochain affichage (après un bouton de la barre) : on l'attend avant de remplir un autre champ
const settled = (p) => p.waitForFunction(() => document.activeElement.classList.contains('letter-editor-content'), null, { timeout: 3000 });
const openEditor = async (p, title = 'Lettre fictive thoracique') => {
  await p.locator('#lg-body .lg-open', { hasText: title }).click();
  await p.getByRole('button', { name: 'Modifier le texte', exact: true }).click();
  await p.locator(EDIT).waitFor();
};
const edHtml = (p) => p.evaluate((s) => document.querySelector(s).innerHTML, EDIT);
const lastSave = async (p) => (await calls(p, 'letters_save_html')).at(-1).args;

try {
  const g = await open({ width: 1440, height: 900 }, { my: null });
  assert.equal(await g.evaluate(() => typeof window.LetterEditor), 'undefined', 'éditeur non chargé avant la demande');
  assert.equal(await g.evaluate(() => [...document.scripts].some((s) => /letter-editor\.js/.test(s.src))), false);
  external.length = 0;

  // ===== Ouverture : vue pleine largeur, barre d'outils accessible, aucun réseau externe =====
  await openEditor(g);
  assert.equal(await g.locator('#lg-main').isVisible(), false, 'le tableau est masqué');
  assert.equal(await g.locator('#lg-edit').isVisible(), true);
  assert.match(await g.locator('#lg-edit-title').innerText(), /Lettre fictive thoracique/);
  assert.match(await g.locator('#lg-edit-meta').innerText(), /Clinique : Thoracique/);
  assert.equal(await g.getByRole('button', { name: '← Retour au tableau' }).count(), 1);
  assert.equal(await g.locator(EDIT).getAttribute('aria-label'), 'Texte de la lettre');
  assert.equal(await g.getByRole('textbox', { name: 'Texte de la lettre' }).count(), 1);
  assert.equal(await g.getByRole('toolbar', { name: 'Mise en forme du texte' }).count(), 1);
  const tools = await g.evaluate(() => [...document.querySelectorAll('#lg-edit-toolbar .lg-tool')].map((b) => ({ l: b.getAttribute('aria-label'), t: b.title, h: b.getBoundingClientRect().height, w: b.getBoundingClientRect().width })));
  assert.ok(tools.length >= 20 && tools.every((b) => b.l && b.t), 'boutons étiquetés (aria-label et title)');
  assert.ok(tools.every((b) => b.h >= 43.5 && b.w >= 43.5), 'cibles de 44 px : ' + JSON.stringify(tools.filter((b) => b.h < 43.5 || b.w < 43.5)));
  assert.equal(await g.evaluate(() => document.querySelectorAll('#lg-edit-toolbar .lg-tool[tabindex="0"]').length), 1, 'un seul bouton dans l\'ordre de tabulation');
  assert.equal(await g.evaluate(() => /ProseMirror|prosemirror/.test(document.querySelector('.letter-editor-content').className)), true);
  assert.equal(await g.locator(`${EDIT} table`).count(), 1);
  assert.equal(await g.locator(`${EDIT} th`).count(), 3);
  assert.equal(await g.locator('#lg-edit-reason').getAttribute('maxlength'), '200');
  ok('Ouverture : vue pleine largeur, barre d\'outils étiquetée (44 px), éditeur chargé à la demande');

  // ===== Ouvrir puis enregistrer sans modification : aucune écriture =====
  await g.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await g.waitForFunction(() => /Aucune modification à enregistrer/.test(document.getElementById('lg-edit-msg').textContent));
  assert.equal((await calls(g, 'letters_save_html')).length, 0);
  assert.equal(await g.locator('#lg-edit-dirty').innerText(), 'Aucune modification');
  assert.equal(await g.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; }), false, 'beforeunload silencieux sans modification');
  ok('Ouvrir puis enregistrer sans toucher : aucune écriture, aucun avertissement de fermeture');

  // ===== Barre d'outils au clavier =====
  await g.locator('#lg-edit-toolbar .lg-tool').first().focus();
  await g.keyboard.press('ArrowRight');
  assert.equal(await g.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Titre de niveau 1');
  await g.keyboard.press('ArrowLeft'); await g.keyboard.press('ArrowLeft');
  assert.equal(await g.evaluate(() => document.activeElement.classList.contains('lg-tool') && document.activeElement.disabled), false, 'retour à la fin : bouton actif');
  await g.keyboard.press('Home');
  assert.equal(await g.evaluate(() => document.activeElement === document.querySelector('#lg-edit-toolbar .lg-tool')), true);
  await g.keyboard.press('End');
  assert.equal(await g.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Coller en texte brut');
  await g.keyboard.press('Escape');
  await g.waitForFunction(() => document.activeElement.classList.contains('letter-editor-content'), null, { timeout: 3000 });   // Tiptap rend le focus au prochain affichage
  ok('Barre d\'outils : un seul arrêt de tabulation, flèches, Début, Fin, Échap');

  // ===== Saisie, gras (raccourci), liste, lignes de tableau =====
  await g.locator(`${EDIT} p`, { hasText: 'Zone [à compléter] fictive.' }).click();
  await g.keyboard.press('End');
  await g.keyboard.type(' Ajout saisi.');
  assert.equal(await g.locator('#lg-edit-dirty').innerText(), 'Modifications non enregistrées');
  assert.equal(await g.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; }), true, 'beforeunload prévient si modifié');
  await g.keyboard.press('Shift+Home');
  await g.keyboard.press('Control+b');
  assert.match(await edHtml(g), /<strong>Zone \[à compléter\] fictive\. Ajout saisi\.<\/strong>/);
  assert.equal(await g.getByRole('button', { name: 'Gras', exact: true }).getAttribute('aria-pressed'), 'true');
  await g.getByRole('button', { name: 'Liste à puces', exact: true }).click();
  assert.equal(await g.locator(`${EDIT} ul`).count(), 2, 'une liste de plus');
  await g.getByRole('button', { name: 'Liste à puces', exact: true }).click();
  assert.equal(await g.locator(`${EDIT} ul`).count(), 1);
  // Lignes et colonnes sur un tableau inséré pour l'occasion (le tableau des médicaments reste intact)
  const dis = (name) => g.getByRole('button', { name }).isDisabled();
  assert.equal(await dis('Ajouter une ligne'), true, 'ligne : seulement dans un tableau');
  await g.locator(`${EDIT} p`, { hasText: 'Justification' }).click();
  await g.keyboard.press('End'); await g.keyboard.press('Enter');
  await g.getByRole('button', { name: 'Insérer un tableau de 2 lignes et 2 colonnes' }).click();
  assert.equal(await g.locator(`${EDIT} table`).count(), 2);
  const mine = g.locator(`${EDIT} table`).nth(1);
  assert.equal(await dis('Ajouter une ligne'), false);
  assert.equal(await dis('Insérer un tableau de 2 lignes et 2 colonnes'), true, 'pas de tableau dans un tableau');
  await g.getByRole('button', { name: 'Ajouter une ligne' }).click();
  assert.equal(await mine.locator('tr').count(), 3);
  await g.getByRole('button', { name: 'Supprimer la ligne' }).click();
  assert.equal(await mine.locator('tr').count(), 2);
  await g.getByRole('button', { name: 'Ajouter une colonne' }).click();
  assert.equal(await mine.locator('tr').first().locator('th, td').count(), 3);
  await g.getByRole('button', { name: 'Supprimer la colonne' }).click();
  assert.equal(await mine.locator('tr').first().locator('th, td').count(), 2);
  await g.getByRole('button', { name: 'Supprimer le tableau' }).click();
  assert.equal(await g.locator(`${EDIT} table`).count(), 1);
  assert.equal(await g.locator(`${EDIT} tr`).count(), 3, 'tableau des médicaments intact');
  await g.getByRole('button', { name: 'Annuler la dernière modification' }).click();
  assert.equal(await g.locator(`${EDIT} table`).count(), 2, 'annuler : le tableau supprimé revient');
  await g.getByRole('button', { name: 'Rétablir', exact: true }).click();
  assert.equal(await g.locator(`${EDIT} table`).count(), 1, 'rétablir');
  ok('Saisie, gras (Ctrl+B), listes, ajout et suppression de ligne et de colonne, annuler et rétablir');

  // ===== Enregistrement : p_base, motif, texte nettoyé, zones entre crochets signalées, nouvelle base =====
  await settled(g);
  await g.fill('#lg-edit-reason', 'Mise à jour fictive');
  await g.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await g.waitForFunction(() => /Enregistré \(version 4\)/.test(document.getElementById('lg-edit-msg').textContent));
  const s1 = await lastSave(g);
  assert.equal(s1.p_base, '2026-12-01T10:00:00Z');
  assert.equal(s1.p_reason, 'Mise à jour fictive');
  assert.equal(s1.p_title, null, 'première ligne inchangée : titre non touché');
  assert.equal(s1.p_id, 1);
  assert.match(s1.p_html, /Ajout saisi\./);
  assert.ok(!/<\w+ [^>]*=/.test(s1.p_html), 'aucun attribut dans le HTML enregistré : ' + s1.p_html.slice(0, 200));
  assert.deepEqual(s1.p_drugs.map((d) => [d.substance, d.brand, d.company, d.code]), [['Pembrolizumab', 'Keytruda', 'MSD', '21251.01'], ['Carboplatine', 'Carboplatine Teva', 'Teva', 'LS, sans LIM']], 'tableau des médicaments relu après passage dans l\'éditeur');
  assert.match(await g.locator('#lg-edit-msg').innerText(), /zones entre crochets à compléter : \[à compléter\]/);
  assert.equal(await g.locator('#lg-edit-dirty').innerText(), 'Aucune modification');
  assert.equal(await g.locator('#lg-edit-reason').inputValue(), '');
  assert.ok((await calls(g, 'letters_list')).length >= 2, 'liste relue après enregistrement');
  // Deuxième enregistrement : la base est l'updated_at retourné
  await g.locator(`${EDIT} p`, { hasText: 'Premier point' }).click();
  await g.keyboard.press('End'); await g.keyboard.type(' bis');
  await g.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await g.waitForFunction(() => window.__calls.filter((c) => c.name === 'letters_save_html').length === 2);
  assert.equal((await lastSave(g)).p_base, await g.evaluate(() => window.__rows[0].updated_at.replace(/1\d:00:00Z$/, (m) => '1' + (Number(m[1]) - 1) + ':00:00Z')), 'p_base = updated_at retourné par la première écriture');
  ok('Enregistrement : p_base, motif, HTML sans attribut, médicaments relus du tableau, zones entre crochets signalées, nouvelle base');

  // ===== Tableau des médicaments modifié : confirmation (refus puis acceptation) =====
  await g.locator(`${EDIT} td p`, { hasText: /^Teva$/ }).click();
  await g.keyboard.press('End'); await g.keyboard.type(' Pharma');
  await g.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await g.locator('dialog.oc-dialog[open]').waitFor();
  assert.match(await g.locator('dialog.oc-dialog[open]').innerText(), /Firme : « Teva » devient « Teva Pharma »/);
  const nSaves = (await calls(g, 'letters_save_html')).length;
  await dlg(g, 'Annuler');
  assert.equal((await calls(g, 'letters_save_html')).length, nSaves, 'refus : aucune écriture');
  await g.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await dlg(g, 'Enregistrer');
  await g.waitForFunction((n) => window.__calls.filter((c) => c.name === 'letters_save_html').length === n + 1, nSaves);
  assert.equal((await lastSave(g)).p_drugs[1].company, 'Teva Pharma');
  ok('Tableau des médicaments : écart résumé, confirmation, valeurs relues dans drugs');

  // ===== Première ligne modifiée : titre proposé (case cochée) =====
  await g.locator(`${EDIT} p`).first().click();
  await g.keyboard.press('End'); await g.keyboard.type(' (révisée)');
  await g.locator('#lg-edit-title-row').waitFor();
  assert.equal(await g.locator('#lg-edit-usetitle').isChecked(), true);
  assert.equal(await g.locator('#lg-edit-newtitle').inputValue(), 'Demande de garantie : traitement fictif (révisée)');
  await g.fill('#lg-edit-newtitle', 'Titre corrigé fictif');
  await g.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await g.waitForFunction(() => window.__calls.filter((c) => c.name === 'letters_save_html').at(-1).args.p_title === 'Titre corrigé fictif');
  await g.waitForFunction(() => document.getElementById('lg-edit-title').textContent === 'Titre corrigé fictif');
  assert.equal(await g.locator('#lg-edit-title-row').isVisible(), false);
  ok('Première ligne modifiée : titre proposé, modifiable, envoyé');

  // ===== drugs : tableau intact, valeurs stockées renvoyées telles quelles ; tableau touché, relecture et écarts de posologie =====
  await g.getByRole('button', { name: '← Retour au tableau' }).click();
  await g.locator('#lg-main').waitFor({ state: 'visible' });
  await openEditor(g, 'Lettre fictive autre');
  await g.locator(`${EDIT} p`, { hasText: 'Premier point' }).click();
  await g.keyboard.press('End'); await g.keyboard.type(' sans toucher au tableau');
  await g.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await g.waitForFunction(() => window.__calls.some((c) => c.name === 'letters_save_html' && c.args.p_id === 3));
  assert.equal(await g.locator('dialog.oc-dialog[open]').count(), 0, 'tableau intact : aucune confirmation');
  const kept = (await lastSave(g)).p_drugs;
  assert.equal(kept[0].posology, 'Posologie corrigée à la main');
  assert.equal(kept[0].route, 'SC');
  await g.waitForFunction(() => /Enregistré/.test(document.getElementById('lg-edit-msg').textContent));
  await g.locator(`${EDIT} td p`, { hasText: /^Teva$/ }).click();
  await g.keyboard.press('End'); await g.keyboard.type('x');
  await g.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await g.locator('dialog.oc-dialog[open]').waitFor();
  assert.match(await g.locator('dialog.oc-dialog[open]').innerText(), /Posologie : « Posologie corrigée à la main » devient « 200 mg IV »/);
  assert.match(await g.locator('dialog.oc-dialog[open]').innerText(), /Voie : « SC » devient « IV »/);
  await dlg(g, 'Annuler');
  await g.getByRole('button', { name: '← Retour au tableau' }).click();
  await dlg(g, 'Abandonner');
  await g.locator('#lg-main').waitFor({ state: 'visible' });
  await openEditor(g, 'Titre corrigé fictif');
  ok('drugs : tableau intact, valeurs stockées conservées ; tableau touché, relecture avec écarts de posologie et de voie');

  // ===== Enregistrement lent : texte tapé pendant l'envoi conservé, boutons bloqués =====
  await g.locator(`${EDIT} p`, { hasText: 'Zone [à compléter]' }).click();
  await g.keyboard.press('End'); await g.keyboard.type(' envoi');
  await g.evaluate(() => { window.__slow = 1200; });
  await g.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await g.waitForFunction(() => document.getElementById('lg-edit-save').disabled);
  assert.equal(await g.locator('#lg-edit-cancel').isDisabled(), true);
  assert.equal(await g.locator('#lg-edit-back').isDisabled(), true);
  await g.locator(`${EDIT} p`, { hasText: 'Second point' }).click();
  await g.keyboard.press('End'); await g.keyboard.type(' tapé pendant');
  await g.waitForFunction(() => !document.getElementById('lg-edit-save').disabled);
  await g.evaluate(() => { window.__slow = 0; });
  assert.match(await edHtml(g), /Second point tapé pendant/, 'texte tapé pendant l\'envoi conservé');
  assert.equal(await g.locator('#lg-edit-dirty').innerText(), 'Modifications non enregistrées', 'le texte tapé reste à enregistrer');
  assert.equal(await g.locator('#lg-edit-cancel').isDisabled(), false);
  await g.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await g.waitForFunction(() => window.__calls.filter((c) => c.name === 'letters_save_html').at(-1).args.p_html.includes('tapé pendant'));
  ok('Enregistrement lent : boutons Annuler et Retour bloqués, texte tapé pendant l\'envoi conservé puis enregistré');

  // ===== Conflit : trois actions, rien n'est écrasé =====
  await g.locator(`${EDIT} p`, { hasText: 'Premier point' }).click();
  await g.keyboard.press('End'); await g.keyboard.type(' conflit');
  await g.evaluate(() => { window.__conflict = true; });
  await g.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await g.locator('dialog#lg-conflict[open]').waitFor();
  const ctext = await g.locator('#lg-conflict-m').innerText();
  assert.match(ctext, /modifiée par Dre Fictive le 05\.12\.2026/);
  assert.equal(await g.locator('#lg-conflict button').count(), 3);
  assert.equal(await g.evaluate(() => document.activeElement.id), 'lg-conflict-stay');
  await g.getByRole('button', { name: 'Copier mon texte' }).click();
  await g.waitForFunction(() => /Texte copié/.test(document.getElementById('lg-conflict-note').textContent));
  const clip = await g.evaluate(() => navigator.clipboard.readText());
  assert.match(clip, /Premier point bis conflit/);
  assert.ok(!/<p>|<table/.test(clip), 'texte brut dans le presse-papiers');
  await g.getByRole('button', { name: 'Rester dans l\'éditeur' }).click();
  assert.equal(await g.locator('dialog#lg-conflict[open]').count(), 0);
  assert.match(await edHtml(g), /Premier point bis conflit/, 'le texte reste dans l\'éditeur');
  assert.equal(await g.locator('#lg-edit').isVisible(), true);
  // Recharger : confirmation, refus puis acceptation
  await g.evaluate(() => { window.__rows[0].html = '<p>Version de l\'autre personne</p>'; window.__rows[0].drugs = []; window.__rows[0].updated_at = '2026-12-09T18:00:00Z'; });
  await g.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await g.locator('dialog#lg-conflict[open]').waitFor();
  await g.getByRole('button', { name: 'Recharger la lettre' }).click();
  await dlg(g, 'Annuler');
  assert.match(await edHtml(g), /Premier point bis conflit/, 'refus du rechargement : texte conservé');
  await g.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await g.locator('dialog#lg-conflict[open]').waitFor();
  await g.getByRole('button', { name: 'Recharger la lettre' }).click();
  await dlg(g, 'Recharger');
  await g.waitForFunction(() => /autre personne/.test(document.querySelector('.letter-editor-content').textContent));
  assert.equal(await g.locator('#lg-edit-dirty').innerText(), 'Aucune modification');
  await g.evaluate(() => { window.__conflict = false; });
  await settled(g);   // le focus revient dans l'éditeur
  await g.keyboard.type('x');
  await g.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await g.waitForFunction(() => window.__calls.filter((c) => c.name === 'letters_save_html').at(-1).args.p_base === '2026-12-09T18:00:00Z');
  ok('Conflit : auteur et date, copier mon texte, rester, recharger (confirmé), nouvelle base après rechargement, aucun écrasement');

  // ===== Autre erreur : message précis, texte conservé =====
  await g.locator(EDIT).click();
  await g.keyboard.press('Control+End');
  await g.keyboard.type('y');
  await g.evaluate(() => { window.__denied = true; });
  await g.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await g.waitForFunction(() => /Droit refusé/.test(document.getElementById('lg-edit-msg').textContent));
  assert.match(await edHtml(g), /y/);
  await g.evaluate(() => { window.__denied = false; });
  ok('Droit refusé (42501) : message précis, texte conservé');

  // ===== Collage hostile (page à part : le navigateur signale les attributs bloqués par la CSP au moment de l'analyse du HTML collé) =====
  const hostile = '<script>alert(1)</script><style>p{color:red}</style><p style="color:red" class="x" onclick="alert(1)">Texte <span style="font-size:30px" class="Mso">collé</span> <b>fort</b></p><table><tr><td colspan="2" rowspan="2" style="width:9px" width="90">Cellule</td></tr></table><img src="x" onerror="alert(1)"><a href="https://example.com">lien</a>';
  const h = await open({ width: 1440, height: 900 }, { my: null }, true);
  await openEditor(h);
  await h.locator(`${EDIT} p`).last().click();
  await h.keyboard.press('End');
  await h.evaluate((html) => { const dt = new DataTransfer(); dt.setData('text/html', html); dt.setData('text/plain', 'Texte collé fort'); document.querySelector('.letter-editor-content').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }, hostile);
  assert.match(await h.locator(EDIT).innerText(), /Cellule/);
  await h.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await h.waitForFunction(() => window.__calls.some((c) => c.name === 'letters_save_html'));
  const pasted = (await lastSave(h)).p_html;
  assert.ok(!/<script|<style|<span|<img|<a[ >]|colspan|rowspan|style=|class=|onclick|onerror|alert\(1\)|href|width/i.test(pasted), 'contenu actif, attributs et styles éliminés : ' + pasted);
  assert.ok(!/<\w+ [^>]*=/.test(pasted), 'aucun attribut');
  assert.match(pasted, /Texte collé/);
  assert.match(pasted, /<strong>fort<\/strong>/);
  assert.match(pasted, /<td><p>Cellule<\/p><\/td>/);
  assert.deepEqual((await h.evaluate(() => window.__csp)).filter((v) => !/^(style-src-attr|script-src-attr|style-src-elem) /.test(v)), [], 'seuls les attributs et le style du HTML collé sont signalés (et bloqués) par la CSP');
  ok('Collage de script, style, span, colspan, attributs : aucun reste dans le HTML enregistré (la CSP bloque aussi les attributs collés)');

  // ===== Coller en texte brut =====
  const plainBtn = g.getByRole('button', { name: 'Coller en texte brut', exact: true });
  await plainBtn.click();
  assert.equal(await plainBtn.getAttribute('aria-pressed'), 'true');
  await g.locator(`${EDIT} p`).first().click();
  await g.keyboard.press('End');
  await g.evaluate(() => { const dt = new DataTransfer(); dt.setData('text/html', '<p><strong>GRAS COLLÉ</strong></p>'); dt.setData('text/plain', 'GRAS COLLÉ'); document.querySelector('.letter-editor-content').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); });
  assert.match(await edHtml(g), /GRAS COLLÉ/);
  assert.ok(!/<strong>GRAS COLLÉ/.test(await edHtml(g)), 'texte brut : sans mise en forme');
  ok('Coller en texte brut : la mise en forme du presse-papiers est ignorée');

  // ===== Annuler avec confirmation, retour au tableau =====
  await g.getByRole('button', { name: 'Annuler', exact: true }).click();
  assert.match(await g.locator('dialog.oc-dialog[open]').innerText(), /Abandonner les modifications non enregistrées/);
  await dlg(g, 'Annuler');
  assert.equal(await g.locator('#lg-edit').isVisible(), true, 'refus : on reste dans l\'éditeur');
  await g.getByRole('button', { name: '← Retour au tableau' }).click();
  await dlg(g, 'Abandonner');
  await g.locator('#lg-main').waitFor({ state: 'visible' });
  assert.equal(await g.locator('#lg-edit').isVisible(), false);
  assert.equal(await g.locator('#lg-body tr.is-active').count(), 1, 'la sélection est conservée');
  // Sans modification : aucune confirmation
  await g.getByRole('button', { name: 'Modifier le texte', exact: true }).click();
  await g.locator(EDIT).waitFor();
  await g.getByRole('button', { name: 'Annuler', exact: true }).click();
  await g.locator('#lg-main').waitFor({ state: 'visible' });
  assert.equal(await g.locator('dialog.oc-dialog[open]').count(), 0);
  ok('Annuler et « Retour au tableau » : confirmation seulement si modifié, sélection conservée');

  // ===== Bandeau Word périmé, info-bulle =====
  await g.locator('#lg-body .lg-open', { hasText: 'urologie' }).click();
  await g.locator('#sv-body .lt-letter').waitFor();
  assert.match(await g.locator('#sv-body').innerText(), /Le Word enregistré ne correspond plus au texte modifié\./);
  assert.equal(await g.getByRole('button', { name: 'Télécharger le Word' }).getAttribute('title'), 'Word d\'origine, avant les dernières modifications du texte');
  await g.locator('#lg-body .lg-open', { hasText: 'Lettre fictive autre' }).click();
  await g.waitForFunction(() => document.querySelector('#sv-body .sv-title, #sv-body .ug-body') && !/ne correspond plus/.test(document.getElementById('sv-body').textContent));
  assert.equal(await g.getByRole('button', { name: 'Télécharger le Word' }).getAttribute('title'), null);
  ok('Word périmé : bandeau et info-bulle seulement pour la lettre concernée');

  // ===== Aller-retour sur fixtures : tableau reconnu, aucun attribut, thead/tbody =====
  const rt = await g.evaluate(async () => {
    const out = [];
    const fixtures = {
      thead: window.__SCEN.body,
      noHead: '<p>Titre</p><table><tr><th><p>Substance</p></th><th><p>Nom</p></th><th><p>Code d’indication</p></th></tr><tr><td><p>Nivolumab</p><p>240 mg</p></td><td><p>Opdivo</p><p>BMS</p></td><td><p>art. 71b OAMal</p></td></tr></table><ol><li><p>un</p></li></ol><p>H<sub>2</sub>O et m<sup>2</sup></p>',
      medDemande: '<table><tr><th><p>Médicament demandé</p></th><th><p>Nom commercial</p></th><th><p>Code</p></th></tr><tr><td><p>Osimertinib</p></td><td><p>Tagrisso</p><p>AstraZeneca</p></td><td><p>12345.01</p></td></tr></table>'
    };
    for (const [k, html] of Object.entries(fixtures)) {
      const host = document.createElement('div');
      document.body.append(host);
      const e = window.LetterEditor.create(host, window.LetterParse.sanitize(html), {});
      const raw = e.getHTML(), clean = window.LetterParse.sanitize(raw);
      out.push({ k, raw, clean, before: window.LetterParse.drugs(html).length, after: window.LetterParse.drugs(clean).length, dirty: e.isDirty(), same: window.LetterParse.drugs(html), then: window.LetterParse.drugs(clean) });
      e.destroy(); host.remove();
    }
    return out;
  });
  for (const r of rt) {
    assert.ok(r.before > 0 && r.after === r.before, `${r.k} : ${r.before} médicament(s) avant, ${r.after} après`);
    assert.deepEqual(r.then, r.same, `${r.k} : médicaments identiques`);
    assert.equal(r.dirty, false, `${r.k} : ouvrir sans modifier n'est pas une modification`);
    assert.ok(!/<\w+ [^>]*=/.test(r.clean), `${r.k} : aucun attribut : ${r.clean.slice(0, 160)}`);
    assert.ok(!/colgroup|<tbody><tbody/.test(r.clean));
  }
  // Tiptap range la ligne d'en-tête (cellules th) dans tbody : le tableau reste reconnu, les th sont conservés
  assert.ok(rt.every((r) => /<th>/.test(r.clean)), 'cellules d\'en-tête conservées');
  console.log('   (import Word avec thead : getHTML() puis sanitize produit ' + (/<thead>/.test(rt[0].clean) ? 'thead + tbody' : 'tbody seul, th conservés') + ')');
  ok('Aller-retour : tableau des médicaments reconnu (3 variantes d\'en-tête, thead/tbody), mêmes valeurs, aucun attribut');

  // ===== Aucune requête externe, aucune violation de CSP =====
  // Seule requête externe tolérée : le client Supabase de la page (script CDN, remplacé ici par une réponse simulée), chargé par chaque page ouverte
  const pageDeps = external.filter((u) => /cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js@/.test(u));
  assert.deepEqual(external.filter((u) => !pageDeps.includes(u)), [], 'aucune requête externe depuis l\'ouverture de l\'éditeur');
  assert.deepEqual(await g.evaluate(() => window.__csp), [], 'aucune violation de CSP dans la page de l\'éditeur');
  ok('Aucune requête réseau externe ni violation de CSP pendant l\'ouverture et l\'usage de l\'éditeur');

  // ===== Administrateur par clinique : bouton absent hors de sa clinique =====
  const c = await open({ width: 1440, height: 900 }, { my: ['Thoracique'] });
  await c.locator('#lg-body .lg-open', { hasText: 'urologie' }).click();
  await c.locator('#sv-body .lt-letter').waitFor();
  assert.equal(await c.getByRole('button', { name: 'Modifier le texte', exact: true }).count(), 0, 'pas de bouton sur une autre clinique');
  await c.locator('#lg-body .lg-open', { hasText: 'thoracique' }).click();
  await c.waitForFunction(() => /Thoracique|thoracique/.test(document.querySelector('#sv-body').textContent) || true);
  await c.getByRole('button', { name: 'Modifier le texte', exact: true }).waitFor();
  ok('Administrateur par clinique : bouton « Modifier le texte » seulement sur sa clinique');

  // ===== Consultation : info-bulle Word périmé, pas de bouton d'édition =====
  const v = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await v.addInitScript(`window.__SCEN = ${JSON.stringify({ my: null, body: BODY })};` + MOCK);
  await v.route('**/*', (r) => (r.request().url().startsWith(BASE) ? r.continue() : r.abort()));
  const cp = await v.newPage();
  cp.on('pageerror', (e) => errors.push(e.message));
  await cp.goto(BASE + '/app/lettres.html');
  await cp.locator('#ug-results .lt-card', { hasText: 'urologie' }).first().waitFor();
  await cp.locator('#ug-results .lt-card summary', { hasText: 'urologie' }).first().click();
  await cp.locator('#sv-body .lt-letter').waitFor();
  assert.match(await cp.locator('#sv-body').innerText(), /Le Word enregistré ne correspond plus au texte modifié/);
  assert.equal(await cp.getByRole('button', { name: 'Télécharger le Word' }).getAttribute('title'), 'Word d\'origine, avant les dernières modifications du texte');
  assert.equal(await cp.getByRole('button', { name: 'Modifier le texte' }).count(), 0, 'pas d\'édition dans la consultation');
  ok('Consultation : bandeau et info-bulle Word périmé, aucun bouton d\'édition');

  // ===== Avant la migration : docx_current absent (42703), relecture sans la colonne =====
  const lg = await open({ width: 1440, height: 900 }, { my: null, legacy: true });
  await openEditor(lg);
  assert.ok(await lg.evaluate(() => window.__legacy >= 2), 'gestion et éditeur ont retenté sans la colonne');
  assert.equal(await lg.locator(`${EDIT} table`).count(), 1, 'l\'éditeur s\'ouvre');
  await lg.getByRole('button', { name: 'Annuler', exact: true }).click();
  await lg.locator('#lg-main').waitFor({ state: 'visible' });
  assert.equal(await lg.locator('#sv-body .lt-letter').count(), 1, 'la lettre ouverte reste affichée en gestion');
  assert.doesNotMatch(await lg.locator('#sv-body').innerText(), /ne correspond plus/);
  const lc = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await lc.addInitScript(`window.__SCEN = ${JSON.stringify({ my: null, legacy: true, body: BODY })};` + MOCK);
  await lc.route('**/*', (r) => (r.request().url().startsWith(BASE) ? r.continue() : r.abort()));
  const lp = await lc.newPage();
  lp.on('pageerror', (e) => errors.push(e.message));
  await lp.goto(BASE + '/app/lettres.html');
  await lp.locator('#ug-results .lt-card').first().waitFor();
  assert.equal(await lp.locator('#ug-results .lt-card').count(), 3, 'la consultation n\'est pas vide');
  assert.doesNotMatch(await lp.locator('#ug-results').innerText(), /ne correspond plus/);
  assert.ok(await lp.evaluate(() => window.__legacy >= 1));
  ok('Avant la migration (42703) : consultation, gestion et éditeur retentent sans docx_current');

  // ===== Téléphone =====
  const m = await open({ width: 390, height: 844 }, { my: null });
  await m.locator('#lg-body .lg-open').first().click();
  await m.locator('#lg-inline .lt-letter').waitFor();
  await m.getByRole('button', { name: 'Modifier le texte', exact: true }).click();
  await m.locator(EDIT).waitFor();
  assert.ok((await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 1, 'pas de défilement horizontal de la page');
  const small = await m.evaluate(() => [...document.querySelectorAll('#lg-edit-toolbar .lg-tool, #lg-edit .btn')].filter((b) => b.getBoundingClientRect().height < 43.5).length);
  assert.equal(small, 0, 'cibles de 44 px sur téléphone');
  assert.equal(await m.locator('#lg-edit-save').isVisible(), true);
  await m.locator(EDIT).click();
  await m.keyboard.type('Saisie mobile');
  assert.match(await m.locator(EDIT).innerText(), /Saisie mobile/);
  ok('Téléphone (390 px) : éditeur sans débordement, cibles de 44 px, saisie');

  assert.deepEqual(errors, [], 'aucune erreur JavaScript ni console (dont CSP)');
  ok('aucune erreur de console');
} finally { await browser.close(); server.close(); }
