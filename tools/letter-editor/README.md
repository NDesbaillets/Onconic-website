# Éditeur de lettres (Tiptap compilé)

Le site n'a pas de chaîne de compilation. Cet outil produit une seule fois `assets/vendor/letter-editor.js` (versionné), chargé à la demande par la page de gestion des lettres. Aucun appel réseau, aucun CDN.

Recompiler (à faire seulement pour changer de version) :

```bash
cd tools/letter-editor
npm ci
npm audit
npm run build
```

Puis commiter `assets/vendor/letter-editor.js` et `assets/vendor/SHA256SUMS`, et mettre à jour les versions dans `assets/vendor/LICENSES.txt`. `node_modules/` ne se commite jamais. Le test de `npm test` contrôle l'empreinte et l'absence d'appel réseau dans le paquet.
