// letter-diff.js : comparaison de deux textes (mots, plus longue sous-séquence commune, tableaux cellule par cellule). Sans DOM : chargé via vm,
// le rendu est vérifié avec un mini DOM de test ; le rendu dans un vrai navigateur est couvert par lettres-word-ui.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const ctx = vm.createContext({});
vm.runInContext(readFileSync(new URL('../../assets/js/letter-diff.js', import.meta.url), 'utf8'), ctx);
const D = ctx.LetterDiff;
const sig = (r) => r.ops.filter((o) => o.t === 'w').map((o) => o.op + o.v).join(' ');

// Mini DOM : assez pour render()
class Node_ { constructor(tag) { this.tag = tag; this.kids = []; this.parentNode = null; this.className = ''; this.attrs = {}; }
  append(...xs) { for (const x of xs) { const n = typeof x === 'string' ? Object.assign(new Node_('#text'), { data: x }) : x; n.parentNode = this; this.kids.push(n); } }
  get childNodes() { return this.kids; } get firstChild() { return this.kids[0]; } get lastChild() { return this.kids[this.kids.length - 1]; }
  setAttribute(k, v) { this.attrs[k] = v; }
  get textContent() { return this.tag === '#text' ? this.data : this.kids.map((k) => k.textContent).join(''); }
  set textContent(v) { if (this.tag === '#text') this.data = v; else { this.kids = []; this.append(String(v)); } } }
const doc = { createElement: (t) => new Node_(t) };
const walk = (n, f) => { f(n); n.kids.forEach((k) => walk(k, f)); };
const tags = (n, tag) => { const o = []; walk(n, (x) => { if (x.tag === tag) o.push(x); }); return o; };

test('texte identique : aucune différence, accents et espaces insécables compris', () => {
  const r = D.compare('<p>Prise en charge à 100 % : été</p>', '<p>Prise   en charge à 100 % : été</p>');
  assert.equal(r.changed, false);
  assert.equal(r.added + r.removed, 0);
  assert.equal(D.summary(r), 'Les deux textes sont identiques.');
  assert.equal(D.compare('', '').changed, false);
});

test('ajout, suppression, remplacement', () => {
  assert.equal(sig(D.compare('<p>un deux trois</p>', '<p>un deux trois quatre</p>')), '=un =deux =trois +quatre');
  assert.equal(sig(D.compare('<p>un deux trois</p>', '<p>un trois</p>')), '=un -deux =trois');
  const r = D.compare('<p>le patient est traité</p>', '<p>le patient reste traité</p>');
  assert.equal(sig(r), '=le =patient -est +reste =traité');
  assert.deepEqual([r.added, r.removed], [1, 1]);
  assert.equal(D.summary(r), '1 mot ajouté, 1 mot supprimé.');
  assert.equal(D.summary(D.compare('<p>a</p>', '<p>a b c</p>')), '2 mots ajoutés, 0 mot supprimé.');
});

test('déplacement : un paragraphe déplacé apparaît supprimé puis ajouté', () => {
  const r = D.compare('<p>Alpha beta</p><p>Gamma delta</p>', '<p>Gamma delta</p><p>Alpha beta</p>');
  assert.equal(r.changed, true);
  assert.equal(r.added, r.removed);
  assert.ok(r.added >= 2);
});

test('texte seulement différent par la casse ou la ponctuation : différence signalée', () => {
  assert.equal(D.compare('<p>Keytruda</p>', '<p>keytruda</p>').changed, true);
  assert.equal(D.compare('<p>fin.</p>', '<p>fin</p>').changed, true);
});

test('mise en forme ignorée, mots coupés par une balise conservés', () => {
  const r = D.compare('<p>pembro<b>lizumab</b> et <i>nivolumab</i></p>', '<p>pembrolizumab et nivolumab</p>');
  assert.equal(r.changed, false);
  assert.equal(D.plain('<p>a<br>b</p><ul><li>c</li><li>d</li></ul>'), 'a b c d');
});

test('entités et caractères spéciaux décodés', () => {
  assert.equal(D.plain('<p>AT&amp;T &lt;5 &gt;3 &quot;x&quot; &#233; &#xE9;</p>'), 'AT&T <5 >3 "x" é é');
  assert.equal(D.plain('<p>& non terminé &inconnu;</p>'), '& non terminé &inconnu;');
  assert.equal(D.plain('<script>alert(1)</script><p>ok</p><style>p{}</style>'), 'ok');
  assert.equal(D.plain('<!-- c --><p>ok</p>'), 'ok');
});

test('balises mal fermées tolérées', () => {
  assert.equal(D.plain('<p>un <b>deux</p><p>trois</i>'), 'un deux trois');
  assert.equal(D.plain('texte nu <p>puis paragraphe'), 'texte nu puis paragraphe');
});

test('tableaux : comparés cellule par cellule', () => {
  const t = (c1, c2) => `<table><tr><th>Substance</th><th>Code</th></tr><tr><td><p>${c1}</p></td><td><p>${c2}</p></td></tr></table>`;
  const r = D.compare(t('pembrolizumab', 'LS sans LIM'), t('pembrolizumab', '21251.01'));
  assert.equal(sig(r).includes('-LS'), true);
  assert.equal(r.removed, 3);
  assert.equal(r.added, 1);
  assert.equal(r.ops.filter((o) => o.t === 'td').every((o) => o.op === '='), true, 'la structure du tableau est commune');
  // tableau ajouté
  const r2 = D.compare('<p>avant</p>', '<p>avant</p>' + t('a', 'b'));
  assert.equal(r2.removed, 0);
  assert.equal(r2.added, 4);
  assert.equal(r2.ops.some((o) => o.t === 'tb' && o.op === '+'), true);
});

test('plafond : 20 000 mots par texte, au-delà message sans calcul', () => {
  const mk = (n, w) => '<p>' + Array.from({ length: n }, (_, i) => w + i).join(' ') + '</p>';
  const ok = D.compare(mk(20000, 'a'), mk(20000, 'a'));
  assert.equal(ok.tooLong, false);
  const r = D.compare(mk(20001, 'a'), '<p>x</p>');
  assert.equal(r.tooLong, true);
  assert.equal(D.summary(r), 'Texte trop long pour la comparaison (20 000 mots au plus par texte).');
  assert.equal(D.compare('<p>x</p>', mk(20001, 'a')).tooLong, true);
  assert.match(D.render(r, { doc }).textContent, /trop long pour la comparaison/);
});

test('performance : lettre de 3000 mots avec 5 % de modifications, moins d\'une seconde', () => {
  const base = Array.from({ length: 3000 }, (_, i) => 'mot' + (i % 400)).join(' ');
  const mod = base.split(' ').map((w, i) => (i % 20 === 0 ? 'x' + i : w)).join(' ');
  const t0 = Date.now();
  const r = D.compare(`<p>${base}</p>`, `<p>${mod}</p>`);
  assert.ok(Date.now() - t0 < 1000, `durée ${Date.now() - t0} ms`);
  assert.equal(r.added, 150);
  assert.equal(r.removed, 150);
});

test('deux textes entièrement différents de 3000 mots : repli sans erreur et dans le temps', () => {
  const a = Array.from({ length: 3000 }, (_, i) => 'a' + i).join(' '), b = Array.from({ length: 3000 }, (_, i) => 'b' + i).join(' ');
  const t0 = Date.now();
  const r = D.compare(`<p>${a}</p>`, `<p>${b}</p>`);
  assert.ok(Date.now() - t0 < 2000);
  assert.deepEqual([r.added, r.removed], [3000, 3000]);
});

test('rendu : ajouts en ins, suppressions en del, texte commun brut, trois côtés', () => {
  const r = D.compare('<p>un deux trois</p>', '<p>un quatre trois cinq</p>');
  const merged = D.render(r, { doc });
  assert.equal(merged.attrs.role, 'group');
  assert.deepEqual(tags(merged, 'del').map((n) => n.textContent), ['suppression : deux']);
  assert.deepEqual(tags(merged, 'ins').map((n) => n.textContent), ['ajout : quatre', 'ajout : cinq']);
  const a = D.render(r, { doc, side: 'a' }), b = D.render(r, { doc, side: 'b' });
  assert.equal(tags(a, 'ins').length, 0);
  assert.equal(tags(b, 'del').length, 0);
  assert.equal(a.textContent.replace(/suppression : /, ''), 'un deux trois');
  assert.equal(b.textContent.replace(/ajout : /g, ''), 'un quatre trois cinq');
  // mots consécutifs ajoutés : un seul élément
  assert.equal(tags(D.render(D.compare('<p>a</p>', '<p>a b c d</p>'), { doc }), 'ins').length, 1);
  // aucun texte : message
  assert.match(D.render(D.compare('', ''), { doc }).textContent, /Texte vide/);
});

test('rendu : tableau reconstruit, listes et titres, jamais de HTML brut', () => {
  const r = D.compare('<h2>Titre</h2><ul><li>a</li></ul><table><tr><td>x</td><td>y</td></tr></table>', '<h2>Titre</h2><ul><li>a</li></ul><table><tr><td>x</td><td>z</td></tr></table>');
  const out = D.render(r, { doc });
  assert.equal(tags(out, 'table').length, 1);
  assert.equal(tags(out, 'td').length, 2);
  assert.equal(tags(out, 'td')[1].textContent, 'suppression : y ajout : z');
  assert.equal(out.kids.filter((k) => k.tag === 'p' && /ld-h/.test(k.className)).length, 1);
  // un texte qui ressemble à du HTML reste du texte
  const x = D.render(D.compare('<p>a</p>', '<p>a &lt;img src=x onerror=alert(1)&gt;</p>'), { doc });
  assert.equal(tags(x, 'img').length, 0);
  assert.match(x.textContent, /<img src=x onerror=alert\(1\)>/);
  assert.equal(tags(D.legend(doc), 'ins').length, 1);
});
