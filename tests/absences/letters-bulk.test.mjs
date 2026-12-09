// lettres-bulk.js : recherche et remplacement de texte exact (replaceInNodes, findHits), sans DOM : le fichier est chargé dans un contexte vm.
// Les parties qui exigent un DOM (patchHtml, patchDocx, portées, code d'indication) sont vérifiées dans un vrai navigateur par lettres-lots-ui.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const win = { LetterParse: {} };
vm.runInNewContext(readFileSync(new URL('../../assets/js/lettres-bulk.js', import.meta.url), 'utf8'), { window: win });
const { replaceInNodes, findHits } = win.LettersBulk;
const nodes = (...parts) => { const t = [...parts]; return { list: t.map((_, i) => ({ get: () => t[i], set: (v) => { t[i] = v; } })), text: () => t.join('|') }; };
const run = (parts, find, repl, opts) => { const n = nodes(...parts); const hits = replaceInNodes(n.list, find, repl, opts); return [hits, n.text()]; };

test('texte exact : casse ignorée par défaut, respectée sur demande', () => {
  assert.deepEqual(run(['Keytruda et keytruda'], 'KEYTRUDA', 'K'), [2, 'K et K']);
  assert.deepEqual(run(['Keytruda et keytruda'], 'keytruda', 'K', { matchCase: true }), [1, 'Keytruda et K']);
});

test('mot entier : lettres accentuées et chiffres comptent comme lettres', () => {
  assert.deepEqual(run(['le cas casse un cassé, cas.'], 'cas', 'X', { wholeWord: true }), [2, 'le X casse un cassé, X.']);
  assert.deepEqual(run(['été étés'], 'été', 'X', { wholeWord: true }), [1, 'X étés']);
  assert.deepEqual(run(['a12 12 b12'], '12', 'X', { wholeWord: true }), [1, 'a12 X b12']);
  assert.deepEqual(run(['(LS) sans LIM'], '(LS)', 'X', { wholeWord: true }), [1, 'X sans LIM'], 'bord non alphanumérique : pas de contrainte');
});

test('accents et caractères spéciaux sont comparés tels quels, sans expression régulière', () => {
  assert.deepEqual(run(['Zoé Zoe'], 'Zoe', 'X'), [1, 'Zoé X']);
  assert.deepEqual(run(['a.b a+b a*b [x] (y) $1 \\d'], 'a.b', 'X'), [1, 'X a+b a*b [x] (y) $1 \\d']);
  assert.deepEqual(run(['a*b a.b'], 'a*b', 'X'), [1, 'X a.b']);
  assert.deepEqual(run(['prix $1'], '$1', '$&'), [1, 'prix $&'], 'le texte de remplacement est littéral');
  assert.deepEqual(run(['21251.01 et 21251x01'], '21251.01', 'Art. 71b'), [1, 'Art. 71b et 21251x01']);
});

test('texte coupé en plusieurs morceaux de mise en forme', () => {
  assert.deepEqual(run(['Key', 'truda B'], 'Keytruda', 'K2'), [1, 'K2| B']);
  assert.deepEqual(run(['abc'], 'zzz', 'X'), [0, 'abc']);
  assert.deepEqual(run(['abc'], '', 'X'), [0, 'abc']);
});

test('chevauchements : une occurrence de plus ne chevauche pas la précédente', () => {
  assert.deepEqual(run(['aaaa'], 'aa', 'X'), [2, 'XX']);
  assert.deepEqual([...findHits('aaa', 'aa').hits], [0]);
});

test('extraits : contexte avant et après limité à 40 caractères', () => {
  const ex = [];
  replaceInNodes(nodes('x'.repeat(50) + 'CIBLE' + 'y'.repeat(50)).list, 'cible', 'Z', { excerpts: ex });
  assert.deepEqual(JSON.parse(JSON.stringify(ex)), [{ before: 'x'.repeat(40), found: 'CIBLE', after: 'y'.repeat(40) }]);
});

test('remplacement sans effet : drapeau changed absent', () => {
  const opts = {};
  assert.equal(replaceInNodes(nodes('Keytruda').list, 'Keytruda', 'Keytruda', opts), 1);
  assert.equal(opts.changed, undefined);
  replaceInNodes(nodes('Keytruda').list, 'Keytruda', 'K2', opts);
  assert.equal(opts.changed, true);
});
