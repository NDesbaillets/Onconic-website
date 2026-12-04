// Garde-fou : plus de confirm(), alert() ni prompt() natifs hors du repli de dialog.js,
// et toute page qui charge un de ces scripts charge dialog.js (et dialog.css) avant lui.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('../../', import.meta.url).pathname;
const JS = join(ROOT, 'assets/js');
const NATIVE = /(?<![\w.$])(?:window\.)?(?:confirm|alert|prompt)\s*\(|window\.(?:confirm|alert|prompt)\s*\(/;
// Fichiers qui utilisent OnconicDialog (les 17 convertis)
const USERS = ['absences', 'admin-circuit', 'admin-diffusion', 'admin-members', 'annuaire', 'congres', 'contacts', 'duree', 'formation', 'lettres-bulk', 'lettres', 'limitations', 'medletters', 'planning', 'review', 'temporaires', 'trials'];

const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/(^|\s)\/\/.*$/, '$1')).join('\n');

test('aucun confirm(), alert() ni prompt() natif dans assets/js (hors dialog.js)', () => {
  const bad = [];
  for (const f of readdirSync(JS).filter((n) => n.endsWith('.js') && n !== 'dialog.js')) {
    stripComments(readFileSync(join(JS, f), 'utf8')).split('\n').forEach((l, i) => { if (NATIVE.test(l)) bad.push(`${f}:${i + 1}: ${l.trim()}`); });
  }
  assert.deepEqual(bad, []);
});

test('le détecteur reconnaît les appels natifs et ignore les faux positifs', () => {
  for (const ok of ['confirm("x")', 'if (!confirm(`a`)) return;', 'return alert(e.message)', 'window.alert("x")', 'x; prompt ("y")']) assert.ok(NATIVE.test(ok), ok);
  for (const ko of ['askConfirm(1)', 'OnconicDialog.confirm("x")', 'o.alert(1)', 'const confirmLeave = 1']) assert.ok(!NATIVE.test(ko), ko);
});

test('les pages qui chargent un script converti chargent dialog.js et dialog.css avant lui', () => {
  const pages = ['app', 'admin', '.'].flatMap((d) => readdirSync(join(ROOT, d)).filter((n) => n.endsWith('.html')).map((n) => join(ROOT, d, n)));
  const re = new RegExp(`/assets/js/(${USERS.join('|')})\\.js`);
  let seen = 0;
  for (const p of pages) {
    const h = readFileSync(p, 'utf8');
    const m = re.exec(h);
    if (!m) continue;
    seen++;
    const d = h.indexOf('/assets/js/dialog.js');
    assert.ok(d >= 0 && d < m.index, `${p} : dialog.js absent ou après ${m[1]}.js`);
    assert.ok(h.includes('/assets/css/dialog.css'), `${p} : dialog.css absent`);
  }
  assert.ok(seen >= 16, `pages vérifiées : ${seen}`);
});
