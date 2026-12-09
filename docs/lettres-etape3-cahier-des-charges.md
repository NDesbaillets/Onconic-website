# Lettres d'assurance : étape 3, éditeur WYSIWYG du texte des lettres

**État : à réaliser (rédigé le 09.12.2026).** Les étapes 1 (versionnement), 2a (administrateurs par clinique) et 2b (page de gestion) sont en production. Destiné à l'agent `developpeur`. Dépôt public : aucune donnée réelle, aucun fichier Word.

## 1. Objectif

Permettre à un administrateur des lettres (global ou par clinique) de modifier le **texte** d'une lettre dans un éditeur visuel, depuis la page de gestion, sans passer par Word. Le HTML stocké dans `letters.html` est la source de la lettre (décision du 09.12.2026) ; le Word est un export.

Chaque enregistrement crée une version (déclencheur `letters_snapshot` existant, avec auteur et motif), la restauration reste possible, et deux personnes qui éditent la même lettre ne s'écrasent pas (contrôle optimiste).

Hors périmètre (étapes suivantes) : régénération du Word depuis le HTML et dépôt d'un Word comme nouvelle version (étape 5), blocs de texte partagés (5), opérations en lot étendues et annulation de lot (4), validation à deux, comparaison visuelle de deux versions, enregistrement automatique de brouillons.

## 2. Contexte technique à respecter

- Pages statiques en JavaScript sans compilation côté site ; CSP stricte (`script-src 'self' https://cdn.jsdelivr.net`, `style-src 'self'`, pas de style en ligne). **La CSP ne change pas.** Aucun nouveau CDN.
- Réutiliser `el()` et `textContent` (jamais `innerHTML` avec des données, sauf `LetterParse.sanitize` comme aujourd'hui), `OnconicDialog`, `SplitView`, `LetterParse` (`sanitize`, `drugs`, `isDrugTable`), le module partagé `assets/js/lettres-actions.js`, la page `app/lettres-gestion.html` et `assets/js/lettres-gestion.js`.
- Droits : les écritures passent par un RPC `security definer` qui appelle `letters_assert_manage(clinique de la lettre)` (migration 202612090003). Le client ne fait que masquer le bouton (`canManage`).
- Migration numérotée `supabase/migrations/202612090005_lettres_editeur.sql`, transactionnelle, réexécutable, testée deux fois en PGlite. Ne pas modifier les migrations 0001 à 0004. Montage de test : `tests/absences/lettres-gestion.test.mjs` et `lettres-versions.test.mjs`.
- Le HTML d'une lettre est restreint aux balises de `LetterParse.sanitize` (`TAGS` : P, STRONG, B, EM, I, U, BR, TABLE, THEAD, TBODY, TR, TD, TH, UL, OL, LI, H1 à H4, SUP, SUB), **sans aucun attribut**. L'éditeur ne doit pouvoir produire que cela.

## 3. Choix de la bibliothèque (décidé : confidentialité maximale)

**Tiptap (noyau ProseMirror), compilé une fois avec esbuild et versionné dans le dépôt.** Licence MIT, fonctionne entièrement dans le navigateur, extension de tableaux mature, schéma strict (on ne déclare que les nœuds autorisés).

Écartés : TinyMCE et CKEditor 5 (licences GPL ou commerciales, services d'hébergement et de licence), Quill (tableaux insuffisants), édition libre en `contenteditable` (fragile avec les tableaux et le collage depuis Word).

Exigences de confidentialité, à vérifier par test :
1. Le texte des lettres ne quitte jamais le navigateur sauf vers Supabase (`connect-src` inchangé). Aucun appel réseau initié par l'éditeur : pas de CDN, pas de télémétrie, pas de police ni d'icône distante.
2. Le fichier compilé est dans le dépôt (`assets/vendor/`), chargé en `<script src>` same-origin, à la demande (seulement à l'ouverture de l'éditeur).
3. Versions exactes épinglées (`package-lock.json`), `npm audit` sans vulnérabilité élevée ou critique au moment de la compilation, empreinte SHA-256 des fichiers générés consignée.

### Chaîne de compilation (hors site)
- Dossier `tools/letter-editor/` : `package.json` (versions exactes de `@tiptap/core`, `@tiptap/pm`, et seulement les extensions utilisées : document, paragraph, text, heading niveaux 1 à 4, bold, italic, underline, subscript, superscript, bullet list, ordered list, list item, hard break, table, table row, table cell, table header, history), `package-lock.json`, `src/entry.js`, `build.mjs` (esbuild, format IIFE, minifié, cible navigateurs récents), `README.md` (comment recompiler et vérifier les empreintes). `node_modules/` jamais commité (vérifier `.gitignore`).
- Sorties commitées : `assets/vendor/letter-editor.js` et `assets/css/letter-editor.css` (styles écrits à la main pour le contenu ProseMirror, sans style en ligne), plus `assets/vendor/LICENSES.txt` (licences et versions des composants embarqués) et `assets/vendor/SHA256SUMS`.
- `entry.js` expose un objet global `LetterEditor` : `create(element, html, options)` retourne `{ getHTML(), setHTML(html), isDirty(), focus(), destroy(), commands }`.
- Le schéma n'accepte aucun attribut : désactiver le redimensionnement des colonnes, ignorer `colspan`, `rowspan`, `colwidth`, `style`, `class`. Tout contenu collé (Word, web) est converti par le schéma, puis le HTML final passe encore par `LetterParse.sanitize` avant enregistrement (double barrière). Option de collage « texte brut » dans la barre.
- Si le registre npm n'est pas joignable depuis l'environnement du développeur, **s'arrêter et le signaler** : ne pas recopier de code d'éditeur écrit de mémoire.

## 4. Base de données (migration 202612090005)

1. **Contrôle optimiste et enregistrement du texte.** Nouveau RPC :
   `letters_save_html(p_id bigint, p_html text, p_drugs jsonb, p_title text, p_base timestamptz, p_reason text default null) returns timestamptz`
   - `security definer`, `search_path = public, pg_temp`, revoke public/anon, grant authenticated.
   - Contrôle `letters_is_admin_any()` puis `letters_assert_manage(clinique de la lettre)` (même schéma que `letters_patch`).
   - Verrouille la ligne (`select ... for update`). Si `updated_at` est différent de `p_base`, lève une exception d'erreur SQLSTATE `40001` avec le message `conflit : la lettre a été modifiée` (le client distingue ce cas).
   - `p_html` ne doit pas être vide ni dépasser 2 Mo ; `p_title` vide est refusé s'il est fourni ; `p_drugs` doit être un tableau JSON.
   - Si `p_html`, `p_drugs` et le titre sont identiques à l'existant : aucune écriture, retourne l'`updated_at` actuel (pas de version parasite).
   - Sinon : `set_config('onconic.letter_reason', coalesce(nullif(btrim(p_reason), ''), 'modification du texte'), true)`, met à jour `html`, `drugs`, et `title` si fourni, **sans toucher à `docx`**, met à jour `letters_meta.imported_at`, retourne le nouvel `updated_at`. Le déclencheur d'historique existant produit la version avec l'auteur.
2. **Le Word devient « périmé » quand le texte change.** Ajouter à `letters` `docx_md5 text` et une colonne générée `docx_current boolean generated always as (docx is null or docx_md5 = md5(html)) stored`. Un déclencheur `before insert or update` renseigne `docx_md5 := md5(html)` à l'insertion et chaque fois que `docx` change (nouveau Word, restauration d'une version avec Word différent). Reprise des données existantes : `docx_md5 = md5(html)` pour toutes les lettres, sans créer de version (suspendre le déclencheur d'historique le temps de la reprise, comme dans 0004, uniquement à la première exécution). Les listes de colonnes explicites de `letters_snapshot`, `letters_restore` et `letters_sync` ne changent pas ; vérifier par test qu'elles continuent de fonctionner et que `letters_touch` (0004) n'est pas cassé.
   Conséquence voulue : une lettre dont le texte a été modifié mais dont le Word n'a pas été remplacé a `docx_current = false` ; la restauration d'une version ou le retour à un texte identique la remet à `true`.
3. **Intégrité.** Étendre `letters_integrity()` d'une 8e catégorie `word_stale` (lettres avec Word et `docx_current = false`), même forme que les autres (n, items plafonnés à 500), même restriction par clinique. Mettre à jour l'interface du rapport.
4. `letters_list` n'est pas modifié (pas de html ni de docx). Ajouter `docx_current` à sa sortie seulement si le développeur peut le faire sans casser l'appel existant (changement de la signature de sortie : `drop function` puis `create`, à signaler) ; sinon la page de gestion lit `docx_current` avec la lettre ouverte.

## 5. Interface

Dans `app/lettres-gestion.html`, panneau latéral d'une lettre (bouton visible seulement si `canManage`) : **« Modifier le texte »**. Pas dans la page de consultation.

- Ouvre l'éditeur dans une vue pleine largeur de la zone principale (le tableau est masqué, la sélection est conservée), avec le titre de la lettre, sa clinique et un lien « Retour au tableau ».
- Chargement à la demande de `letter-editor.js` et `letter-editor.css` (même mécanisme que ExcelJS et mammoth dans `lettres-actions.js`, `A.loadScript`).
- **Barre d'outils** (`role="toolbar"`, boutons étiquetés par `aria-label` et `title`, cibles d'au moins 44 px, navigation au clavier) : style de paragraphe (Texte, Titre 1 à 4), gras, italique, souligné, exposant, indice, liste à puces, liste numérotée, tableau (insérer 2 x 2, ajouter ou supprimer ligne et colonne, supprimer le tableau), annuler, rétablir, effacer la mise en forme, coller en texte brut. Raccourcis habituels (Ctrl ou Cmd + B, I, U, Z, Maj + Z).
- Zone d'édition à largeur lisible, même rendu que l'aperçu de la lettre (mêmes styles de tableau), `aria-label="Texte de la lettre"`.
- Pied : champ **« Motif de la modification »** (facultatif, 200 caractères), boutons **Enregistrer** et **Annuler**. Annuler avec des modifications demande confirmation (`OnconicDialog.confirm`). `beforeunload` prévient aussi si des modifications ne sont pas enregistrées.
- Indicateur « modifié » : état *sale* seulement si le HTML produit par l'éditeur diffère du HTML produit **juste après le chargement** (ligne de base). Ouvrir puis enregistrer sans toucher ne crée donc pas de version, même si l'éditeur normalise le HTML d'origine.
- **À l'enregistrement** :
  1. HTML final = `LetterParse.sanitize(editor.getHTML())`.
  2. Titre : si la première ligne a changé, proposer de mettre à jour le titre (case cochée par défaut, titre éditable) ; sinon `p_title` null.
  3. `p_drugs = LetterParse.drugs(html)`. Si le tableau des médicaments n'est plus reconnu, ou si le nombre de médicaments change, ou si une substance, un nom commercial, une firme ou un code d'indication change : afficher le résumé du changement et demander confirmation (`OnconicDialog.confirm`). Les médicaments ne se modifient pas dans cet éditeur au-delà du texte du tableau : ce sont les valeurs relues du tableau qui alimentent `drugs`.
  4. Zones entre crochets restantes (`[...]`) : avertissement non bloquant avec la liste.
  5. Appel `letters_save_html` avec `p_base` = `updated_at` lu à l'ouverture de l'éditeur. En cas de succès : message « Enregistré (version n) », rafraîchissement de la ligne et des décomptes, l'`updated_at` retourné devient la nouvelle base.
- **Conflit (SQLSTATE 40001)** : boîte de dialogue indiquant qui a modifié la lettre et quand (dernière entrée de `letters_history`, auteur et date) et trois actions : « Copier mon texte » (HTML en texte brut dans le presse-papiers), « Recharger la lettre » (perd les modifications, après confirmation) et « Rester dans l'éditeur ». Rien n'est écrasé.
- **Autres erreurs** (droit refusé 42501, lettre supprimée, réseau) : message précis dans le pattern `form-msg` ou `OnconicDialog`, le texte reste dans l'éditeur.
- **Word périmé** : dans le panneau d'une lettre, si `docx_current` est faux, bandeau « Le Word enregistré ne correspond plus au texte modifié. » Les boutons « Télécharger le Word » (consultation et gestion) restent disponibles mais l'info-bulle précise « Word d'origine, avant les dernières modifications du texte ». Le bouton « Copier le texte » (consultation) utilise toujours le HTML à jour. Le rapport d'intégrité liste ces lettres. (La régénération du Word est l'étape 5.)
- Historique et restauration : inchangés, ils voient les nouvelles versions avec le motif saisi.
- Textes en français, sans tiret cadratin. Incrémenter les paramètres `?v=` des fichiers modifiés.

## 6. Tests

- **PGlite** `tests/absences/lettres-editeur.test.mjs` (montage comme `lettres-gestion.test.mjs`) : enregistrement par un administrateur global, puis par un administrateur par clinique sur sa clinique (réussit) et sur une autre (42501, aussi par appel direct) ; médecin simple refusé ; conflit (`p_base` périmé, SQLSTATE 40001, aucune écriture) ; texte identique sans version ni changement d'`updated_at` ; version créée avec le motif et l'auteur ; motif par défaut ; `drugs` et `title` mis à jour, `docx` inchangé ; `docx_current` faux après modification du texte, vrai après restauration de la version précédente et après dépôt d'un nouveau Word ; reprise initiale sans version parasite et migration jouée deux fois ; `letters_restore`, `letters_sync` et `letters_patch` inchangés ; `letters_integrity` catégorie `word_stale` restreinte par clinique ; plafonds (html vide, trop long).
- **Contrôle du paquet compilé** (Node, dans `npm test`) : `assets/vendor/letter-editor.js` existe, taille inférieure à 600 Ko, aucune URL `http(s)://` hors espaces de noms et licences connus (liste blanche explicite : `www.w3.org`, `github.com` en commentaire de licence seulement), aucune occurrence de `fetch(`, `XMLHttpRequest`, `sendBeacon`, `WebSocket`, `eval(`, `new Function`, et empreinte conforme à `SHA256SUMS`.
- **Interface navigateur** `tests/absences/lettres-editeur-ui.mjs` (Playwright, réponses simulées, style `lettres-gestion-ui.mjs`) : ouverture de l'éditeur, saisie, gras, liste, ajout et suppression de ligne de tableau, enregistrement (appel RPC avec le bon `p_base`), ouverture puis enregistrement sans modification = aucune écriture, annulation avec confirmation, conflit simulé et trois actions, collage de HTML contenant `script`, `style`, `span` avec attributs, `colspan` (tout est éliminé), bouton absent pour un utilisateur sans droit sur la clinique, bandeau Word périmé, **aucune requête réseau externe** pendant l'ouverture et l'usage de l'éditeur, **aucune violation de CSP en console**, téléphone (390 px), navigation clavier de la barre d'outils.
- **Aller-retour** (Node ou navigateur) : sur des fixtures de lettres fictives reprenant la structure réelle (titre, paragraphes, tableau des médicaments avec en-têtes « Code d'indication », listes, exposants), `LetterParse.sanitize(editor.getHTML())` conserve le tableau reconnu par `LetterParse.drugs` et le même nombre de médicaments.
- `cd tests/absences && npm test` complet, sorties réelles, ainsi que `lettres-gestion-ui.mjs`, `lettres-editeur-ui.mjs`, `split-view-ui.mjs`.

## 7. Critères d'acceptation

1. Un administrateur par clinique ouvre une lettre de sa clinique, modifie un paragraphe et un tableau, enregistre : une version apparaît dans l'historique avec son nom et le motif ; sur une autre clinique, le bouton n'existe pas et l'appel direct du RPC est refusé.
2. Deux fenêtres ouvertes sur la même lettre : la seconde sauvegarde est refusée avec le nom de l'auteur de la première, sans perte de texte.
3. Le tableau des médicaments modifié est relu dans `drugs` ; les filtres de la page de gestion reflètent le changement.
4. Ouvrir et fermer sans modifier ne crée aucune version.
5. Aucun contenu actif, attribut ou style ne peut être enregistré, quel que soit le collage.
6. Aucune requête réseau externe, CSP inchangée, bundle sans appel réseau (test automatique).
7. Le Word périmé est signalé dans le panneau et le rapport d'intégrité ; la restauration d'une version corrige l'indicateur.
8. Les 31 lettres actuelles s'ouvrent dans l'éditeur sans perdre leur tableau des médicaments.

## 8. Mise en service (session chef)

Application de la migration au projet de test d'emblée (contrôle et advisors), relectures `relecteur-securite` et `relecteur-code`, PR avec aperçu Cloudflare, mesure de la taille du paquet, production uniquement sur feu vert explicite de Nicolas pour cette migration et après sauvegarde du jour. Mise à jour de `CLAUDE.md` (dernière migration en production) et de `memory/projects/lettres-assurance.md` (étape 3, procédure de recompilation de l'éditeur).

## 9. Décisions déjà prises (à ne pas rouvrir)

- Le HTML est la source de la lettre ; le Word est un export. Pas de validation à deux pour l'instant.
- Éditeur auto-hébergé (aucun CDN, aucun service tiers) pour la confidentialité.
- Chaque enregistrement est une version ; la restauration crée une nouvelle version.
- La régénération du Word et le dépôt d'un Word comme version viennent à l'étape 5.
