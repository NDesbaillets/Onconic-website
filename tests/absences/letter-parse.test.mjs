// letter-parse.js : détection du tableau des médicaments et article 71 OAMal (parties sans DOM, chargées via vm).
// L'extraction complète depuis du HTML (drugs, isDrugTable) est vérifiée dans le navigateur par lettres-gestion-ui.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
const code = await readFile(new URL('../../assets/js/letter-parse.js', import.meta.url), 'utf8');
const ctx = vm.createContext({});
vm.runInContext(code, ctx);
const LP = ctx.LetterParse;

test('art71 : a à d, graphies, code vide', () => {
  assert.equal(LP.art71('Hors limitation LS – art. 71a OAMal'), 'a');
  assert.equal(LP.art71('art. 71b OAMal'), 'b');
  assert.equal(LP.art71('Art. 71 C'), 'c');
  assert.equal(LP.art71('71D'), 'd');
  assert.equal(LP.art71('LS, sans LIM'), null);
  assert.equal(LP.art71('LS, sans code d’indication'), null);
  assert.equal(LP.art71('21251.01'), null);
  assert.equal(LP.art71('art. 71e'), null);
  assert.equal(LP.art71(''), null);
  assert.equal(LP.art71(null), null);
  assert.equal(LP.art71(undefined), null);
});

test('isDrugHeader : trois variantes d\'en-tête, tableau absent', () => {
  // 1. « code d'indication » (apostrophe droite ou typographique)
  assert.equal(LP.isDrugHeader("Médicament demandé Nom commercial Code d'indication", 'Médicament demandé', ''), true);
  assert.equal(LP.isDrugHeader('', '', 'Substance Nom Code d’indication'), true);
  // 2. « médicament demandé » sans colonne de code
  assert.equal(LP.isDrugHeader('Médicament demandé Nom commercial et firme', 'Médicament demandé', ''), true);
  assert.equal(LP.isDrugHeader('MEDICAMENT DEMANDE', 'x', ''), true);
  // 3. première cellule « substance »
  assert.equal(LP.isDrugHeader('Substance et posologie Marque', 'Substance et posologie', ''), true);
  assert.equal(LP.isDrugHeader('Substance', 'Substance active', ''), true);
  // autres tableaux ou absence de tableau
  assert.equal(LP.isDrugHeader('Date Lieu', 'Date', 'Date Lieu 09.12.2026 Lausanne'), false);
  assert.equal(LP.isDrugHeader('', '', ''), false);
  assert.equal(LP.isDrugHeader('Nom Prénom', 'Nom', 'Nom Prénom Dupont Jean Patient substance'), false);
});

test('API exposée', () => {
  for (const k of ['drugs', 'isDrugTable', 'isDrugHeader', 'art71', 'build', 'sanitize', 'fromDocx', 'guess', 'LINES']) assert.ok(LP[k], k);
});
