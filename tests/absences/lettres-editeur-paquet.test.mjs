// Contrôle du paquet compilé de l'éditeur des lettres (assets/vendor/letter-editor.js) : taille, empreinte, aucun appel réseau.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const root = new URL('../../assets/', import.meta.url);

test('éditeur des lettres : paquet compilé', async () => {
  const buf = await readFile(new URL('vendor/letter-editor.js', root));
  const src = buf.toString('utf8');
  assert.ok((await stat(new URL('vendor/letter-editor.js', root))).size < 600 * 1024, 'moins de 600 Ko');
  // Empreinte conforme à SHA256SUMS (format : « <sha256>  vendor/letter-editor.js »)
  const sums = Object.fromEntries((await readFile(new URL('vendor/SHA256SUMS', root), 'utf8')).trim().split('\n').map((l) => l.split(/\s+/).reverse()));
  assert.equal(createHash('sha256').update(buf).digest('hex'), sums['vendor/letter-editor.js'], 'empreinte SHA-256');
  // Aucun appel réseau ni évaluation de code
  for (const bad of ['fetch(', 'XMLHttpRequest', 'sendBeacon', 'WebSocket', 'eval(', 'new Function'])
    assert.ok(!src.includes(bad), `le paquet ne doit pas contenir ${bad}`);
  // Seules URL admises : espace de noms W3C et message d'erreur de ProseMirror (texte, jamais appelée)
  const ALLOWED = new Set(['www.w3.org', 'prosemirror.net']);
  const hosts = [...src.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].map((m) => m[1].toLowerCase());
  assert.deepEqual(hosts.filter((h) => !ALLOWED.has(h)), [], 'URL hors liste blanche');
  assert.ok(src.includes('LetterEditor'), 'expose LetterEditor');
});
