# Lettres d'assurance : étape 2, écran de gestion (cahier des charges)

Rédigé le 09.12.2026. Suite de l'étape 1 (versionnement, import par nom de fichier, PR #149, en production). Destiné à l'agent `developpeur`. Dépôt public : aucune donnée réelle, aucun fichier Word.

## 1. Objectif

Donner à l'admin et au pharmacien un écran pour retrouver, filtrer et sélectionner des lettres parmi plus de 1000, et y appliquer le changement en bloc existant (nom commercial, firme) sur la sélection. Introduire la **base de prise en charge** (code LS, LS sans limitation, LS sans code, art. 71a à 71d OAMal) comme donnée filtrable. Lever le plafond silencieux de 1000 lettres.

Hors périmètre (étapes suivantes) : éditeur WYSIWYG (3), autres opérations en lot et annulation d'un lot (4), dépôt d'un Word comme nouvelle version, blocs de texte partagés, statuts et dates de relecture (5).

## 2. Contexte technique à respecter

- Pages statiques en JavaScript sans compilation ; CSP stricte (`script-src 'self' https://cdn.jsdelivr.net`, `style-src 'self'`, pas de style en ligne). Aucun nouveau CDN.
- Réutiliser : `el()` et `textContent` (jamais `innerHTML` avec des données), `OnconicDialog`, `SplitView` (`assets/js/split-view.js`), `LetterParse`, `LettersBulk` (`assets/js/lettres-bulk.js`), `tools-menu`.
- Droits : lecture `has_tool('lettres')`, écriture `is_app_admin('lettres')` (admin et pharmacien autorisé). Les RPC d'écriture existantes gardent leurs signatures : `letters_upsert`, `letters_patch`, `letters_delete`, `letters_sync`, `letters_restore`, `letters_history`, `letters_trash`.
- Migration numérotée `supabase/migrations/202612090003_lettres_gestion.sql`, transactionnelle, réexécutable, testée deux fois en PGlite. Ne pas modifier `0001` ni `0002`.
- Montage de test : `tests/absences/lettres-versions.test.mjs` et `lettres-sync.test.mjs` (fixture, stubs `has_tool` et `is_app_admin`). Données fictives uniquement.
- Le déclencheur `letters_snapshot` ne doit pas être cassé : les colonnes ajoutées ne doivent ni créer de version parasite ni être perdues à la restauration.

## 3. Constat de départ (production, lecture seule du 09.12.2026)

- 31 lettres ; le champ `code` de chaque médicament contient soit un code numérique, soit un texte : « LS, sans LIM » (17 lignes), « Hors limitation LS – art. 71a OAMal » (8), « LS, sans code d'indication » (7).
- Le parseur ne reconnaît que 71a (`/71a/`) ; l'interface affiche en dur le badge « Art. 71a OAMal ».
- Le tableau des médicaments est repéré par l'en-tête « code d'indication », dans `letter-parse.js` et dans `lettres-bulk.js` (`isDrugTable`) : un modèle sans cette colonne donnerait `drugs = []`, invisible pour le lot.
- `loadRows` de `lettres.js` fait `.range(0, 999)` : au-delà de 1000 lettres, les suivantes disparaissent sans message.

## 4. Base de données (migration 202612090003)

1. **Colonne `updated_at timestamptz not null default now()`** sur `letters`, mise à jour par un déclencheur `before update` (uniquement si la ligne change réellement). Reprise : valeur de la dernière version de `letter_versions`, sinon `now()`.
2. **Fonction `letters_coverage(p_drugs jsonb) returns text[]`**, `immutable`, qui renvoie les bases distinctes des lignes de médicament, triées : `art71a`, `art71b`, `art71c`, `art71d` (regex `71\s*[a-d]` insensible à la casse sur `code`), `ls_sans_lim` (« sans lim »), `ls_sans_code` (« sans code »), `ls_code` (motif numérique `\d{4,6}\.\d{2}`), `autre` sinon. Une lettre peut en avoir plusieurs.
3. **Colonnes générées stockées** : `coverage text[]` (par `letters_coverage(drugs)`), `substances text[]`, `brands text[]`, `companies text[]` (valeurs minuscules, sans accents, extraites de `drugs`, dédoublonnées). Fonction de repli d'accents `letters_fold(text)` en `immutable` (`translate`, pas d'extension). Si une colonne générée n'est pas possible, déclencheur `before insert or update` équivalent.
4. **Colonne `search text`** (même mécanisme) : titre, fichier, diagnostic, marqueurs, étude, mots-clés, médicaments, repliée par `letters_fold`. Index GIN sur `coverage`, `substances`, `companies`, et index de recherche sur `search` (`pg_trgm` si l'extension est disponible sur les deux projets, sinon recherche par `ilike` sur `search`, à justifier dans le compte rendu).
5. **RPC `letters_list(p_filters jsonb, p_sort text, p_limit int, p_offset int)`**, `security invoker` (la RLS de lecture s'applique), sans `html` ni `docx`. Filtres : texte libre (tous les mots), `clinics[]`, `coverage[]`, `lines[]`, `routes[]`, `substance`, `co_substance` (la lettre contient aussi cette substance, donc au moins deux médicaments), `brand`, `company`, `diagnosis`, `marker`. Tri : titre, clinique, `updated_at`, position. Renvoie les lignes plus le total sans pagination (une seule requête). Limite maximale 200 par page.
6. **RPC `letters_facets(p_filters jsonb)`**, mêmes droits : décomptes par clinique, base de prise en charge, ligne, voie, firme, et les 50 substances les plus fréquentes, calculés sur les filtres courants.
7. **RPC `letters_ids(p_filters jsonb)`** : identifiants des lettres correspondant aux filtres (plafond 2000), pour « sélectionner tous les N résultats ».
8. **RPC `letters_integrity()`**, réservée à `is_app_admin('lettres')` : listes d'identifiants et titres pour lettres sans médicament reconnu, sans clinique, sans ligne thérapeutique, bases `autre`, noms de fichier en double après normalisation NFC, titres identiques dans la même clinique, `position` dupliquées.
9. Les nouvelles colonnes ne figurent pas dans `letter_versions` (dérivées ou sans valeur d'historique). Vérifier que `letters_restore` et `letters_sync` fonctionnent sans modification.

## 5. Parseur et lot (client)

- `letter-parse.js` : détection du tableau des médicaments plus tolérante, par l'en-tête « code d'indication » OU « médicament demandé » OU un tableau dont la première cellule d'en-tête contient « substance », puis structure à trois colonnes. Exposer cette détection une seule fois (`LetterParse.isDrugTable`) et la faire utiliser par `lettres-bulk.js` (supprimer la copie).
- Champ `offLabel` conservé pour compatibilité ; ajouter `art71` (`"a"` à `"d"` ou `null`) dans chaque médicament lu. Le badge de l'interface affiche l'article réel (« Art. 71b OAMal ») au lieu du texte fixe.
- `loadRows` : lecture par pages de 1000 jusqu'à épuisement, pour que la page de consultation continue de fonctionner au-delà de 1000 lettres. Aucun autre changement de la page de consultation.
- `LettersBulk` : l'ensemble de lettres visé peut venir d'une **sélection** (liste d'identifiants) au lieu de la seule recherche par substance. Le lot (aperçu avant/après, lettres décochables, patch du HTML, des `drugs` et du Word, journal `letters_changes`) reste identique. Il continue d'enregistrer une version par lettre via `letters_patch`.

## 6. Interface : page `app/lettres-gestion.html`

Réservée à l'admin et au pharmacien autorisé (même test que `appAdmin` de `lettres.js`, sinon redirection vers `lettres.html`). Lien « Gérer les lettres » dans la carte d'administration de `lettres.html`. Même en-tête et pied que `lettres.html`, même CSS (`onconic.css`, `split-view.css`) ; si du CSS est ajouté, l'ajouter à un fichier existant ou à un nouveau fichier du dossier `assets/css`, sans style en ligne.

- **Barre de filtres** : recherche libre ; cliniques (cases) ; base de prise en charge (cases : code LS, LS sans limitation, LS sans code, art. 71a, 71b, 71c, 71d, autre) ; lignes ; voie ; substance (liste avec décomptes) ; substance co-administrée ; firme ; diagnostic ; marqueur. Chaque filtre affiche des décomptes issus de `letters_facets`. Bouton « Réinitialiser ». Les filtres sont reflétés dans l'adresse (`?clinic=...&q=...`) pour partager ou retrouver une vue.
- **Tableau** (50 par page, pagination par `limit`/`offset`) : case à cocher, titre, clinique, substances et firme, base de prise en charge (badges), lignes, date de dernière modification. Tri par clic sur l'en-tête. Navigation clavier et étiquettes d'accessibilité (tableau sémantique, cases étiquetées, annonce du nombre de résultats).
- **Sélection** : case de page, « Sélectionner les N résultats » (via `letters_ids`), compteur persistant, « Tout désélectionner ». La sélection survit à la pagination et au changement de tri, pas à un changement de filtre (message demandant confirmation si elle serait vidée).
- **Barre d'actions sur la sélection** : « Changer le nom commercial ou la firme » (ouvre l'outil de lot existant sur la sélection), « Exporter l'index (.xlsx) » de la sélection (réutiliser `exportIndex`).
- **Panneau latéral** (`SplitView`, ordinateur) : au clic sur une ligne, la lettre s'ouvre avec les actions existantes de `lettres.js` (copier, Word, historique et restauration, modifier les champs, supprimer). Réutiliser le code existant en l'extrayant dans un module partagé plutôt que de le dupliquer.
- **Rapport d'intégrité** : bouton qui affiche `letters_integrity()` par catégorie, avec lien vers la lettre.
- Textes de l'interface en français, sans tiret cadratin.

## 7. Tests

- PGlite (`tests/absences/lettres-gestion.test.mjs`) : `letters_coverage` (71a à 71d dans différentes graphies, « sans LIM », « sans code », code numérique, mélange, drugs vide) ; colonnes générées après insertion, `letters_patch`, `letters_sync` et `letters_restore` ; `letters_list` (chaque filtre, combinaison, tri, total, pagination, plafond de page) ; `co_substance` ; `letters_facets` ; `letters_ids` ; `letters_integrity` ; `updated_at` (change seulement si la ligne change) ; droits (lecture pour un médecin avec l'outil, `integrity` refusé, anonyme refusé) ; migration exécutée deux fois ; aucune version parasite créée par le déclencheur `updated_at`.
- Node (`tests/absences/letter-parse.test.mjs`) : détection du tableau sur les trois variantes d'en-tête, extraction de `art71` pour 71a à 71d, tableau absent, code vide.
- Interface (même style que `split-view-ui.mjs`, navigateur avec données fictives) : filtres, « sélectionner tous les résultats », sélection conservée entre pages, aperçu du lot sur la sélection.
- Suite complète `npm test` dans `tests/absences` : aucune régression.

## 8. Critères d'acceptation

1. Avec 1500 lettres fictives, la page de consultation affiche les 1500 et la page de gestion répond en moins d'une seconde à un filtre.
2. Filtre « art. 71b » + « Keytruda » + clinique : la liste est exacte, les décomptes cohérents, « sélectionner les N résultats » donne N.
3. Un lot appliqué à la sélection crée une version par lettre modifiée et aucune pour les lettres inchangées.
4. Une lettre dont le tableau n'est pas reconnu apparaît dans le rapport d'intégrité.
5. Aucune écriture possible par un compte sans droit ; aucun `innerHTML` avec des données ; CSP inchangée.

## 9. Mise en service (session chef)

Test d'abord (projet `uubowlcyekbgmizrlyxb`), aperçu Cloudflare pour validation par Nicolas, relectures sécurité et code, puis production sur feu vert explicite et sauvegarde du jour. Mettre à jour la ligne « Dernière migration en production » de `CLAUDE.md` et `memory/projects/lettres-assurance.md`. Mesurer sur le projet de test, avec 1500 lettres fictives dans une transaction annulée, la durée de `letters_list` et de la création des index.

## 10. Décisions déjà prises (à ne pas rouvrir)

- Le HTML est la source de la lettre ; le Word en est un export (étape 3).
- Pas de validation à deux pour l'instant ; champ de statut prévu plus tard, hors de cette étape.
- Éditeur WYSIWYG hébergé dans le dépôt, sans CDN ni appel externe (étape 3).
- La base de prise en charge est dérivée du tableau de la lettre, pas saisie à part.
