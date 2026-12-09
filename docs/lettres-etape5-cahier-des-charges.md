# Lettres d'assurance : étape 5, Word, statuts et révision, blocs de texte partagés

**État : à réaliser (rédigé le 09.12.2026).** Les étapes 1 à 4 (versionnement, administrateurs par clinique, page de gestion, éditeur, lots avec annulation) sont en production (dernière migration : `202612090006`). Destiné à l'agent `developpeur`. Dépôt public : aucune donnée réelle, aucun fichier Word réel (les tests fabriquent leurs propres .docx fictifs).

## 0. Découpage et ordre (à respecter)

L'étape 5 est livrée en **trois sous-étapes**, chacune avec sa branche, sa PR, sa migration et son feu vert de production. Le développeur ne traite qu'une sous-étape à la fois, dans cet ordre :

| Sous-étape | Contenu | Migration |
|---|---|---|
| **5a** | Word : régénération depuis le texte, dépôt d'un Word sur une lettre précise, comparaison de deux versions | `202612090007_lettres_word.sql` |
| **5b** | Statuts (brouillon, active, archivée), dates de révision, alertes | `202612090008_lettres_statuts.sql` |
| **5c** | Blocs de texte partagés et propagation par lot | `202612090009_lettres_blocs.sql` |

Raison de l'ordre : 5a ferme la boucle ouverte à l'étape 3 (un texte modifié rend le Word « périmé » sans moyen de le corriger) et porte le risque technique principal ; 5b est simple et demande surtout une décision sur la visibilité ; 5c est la plus conceptuelle et gagne à être décidée sur l'usage réel des lettres.

Hors périmètre : validation à deux, lots programmés, expressions régulières, alertes par courriel (voir section 6, point 7), modèles de lettre, signature électronique, génération PDF.

## 1. Contexte technique à respecter (commun)

- Site statique en JavaScript sans compilation ; CSP stricte inchangée ; **aucun nouveau CDN ni nouvelle dépendance** (JSZip 3.10.1 et mammoth 1.8.0 sont déjà chargés depuis `cdn.jsdelivr.net` par la page de gestion, c'est tout ce qui sert). `el()` et `textContent`, jamais `innerHTML` avec des données hors `LetterParse.sanitize`, `OnconicDialog`, `SplitView`.
- Réutiliser : `LetterParse` (`sanitize`, `fromDocx`, `isDrugTable`), `LettersBulk` (`patchDocx`, `splitPackets`, aperçu, rapport), `LettersActions`, `lettres-lots.js`, `lettres-editeur.js`, mécanisme de lots (`letters_batch_begin/apply/close/undo`), `letters_save_html`, `letters_history`.
- Droits : toute écriture par RPC `security definer` avec `letters_is_admin_any()` puis `letters_assert_manage(clinique)` ; le client ne fait que masquer. Un administrateur par clinique n'agit que sur ses cliniques.
- Migrations numérotées, transactionnelles, réexécutables, testées deux fois en PGlite, appliquées au projet de test d'emblée, **ne jamais modifier les migrations 0001 à 0006**. Au-delà de 25 Ko : lots d'environ 22 Ko (voir CLAUDE.md). Pour chaque fonction redéfinie (`letters_snapshot`, `letters_batch_apply`, `letters_batch_begin`, `letters_integrity`, `letters_restore_apply`, `letters_touch`…), lire la version en vigueur (la dernière migration qui la définit) et ne changer que le nécessaire.
- Le HTML reste la source de la lettre ; le Word est un export. Données de test fictives uniquement.

---

## 2. Sous-étape 5a : Word et comparaison

### 2.1 Objectif
1. **Régénérer le Word** d'une lettre à partir de son texte actuel, en gardant l'en-tête, le pied de page, les styles et les marges du Word d'origine.
2. **Déposer un Word sur une lettre précise** (quel que soit son nom de fichier), avec comparaison avant enregistrement, comme nouvelle version.
3. **Comparer deux versions** d'une lettre (ou une version et l'état actuel) dans l'historique.

### 2.2 Régénération du Word (client, JSZip)
- Entrée : HTML nettoyé de la lettre (balises autorisées par `LetterParse.sanitize` : p, strong/b, em/i, u, br, table/thead/tbody/tr/td/th, ul/ol/li, h1 à h4, sup, sub) et, s'il existe, le .docx d'origine (base64).
- Principe : **remplacer le corps du Word d'origine**. Ouvrir le paquet avec JSZip, conserver tout sauf le contenu de `word/document.xml` entre `<w:body>` et le dernier `<w:sectPr>` (qui est conservé : pages, marges, références d'en-tête et de pied de page), et y écrire le XML généré depuis le HTML. Conserver `styles.xml`, `numbering.xml` (ajouter les définitions de liste manquantes), en-têtes, pieds de page, images, relations. Les styles utilisés (titre 1 à 4, liste, tableau) sont ceux du Word d'origine s'ils existent (par nom), sinon des styles par défaut ajoutés.
- Sans Word d'origine (lettre créée dans l'éditeur) : modèle minimal intégré au code (A4, marges 2,5 cm, Calibri 11, styles de base), produit par JSZip, sans fichier binaire commité (construit en code).
- Éléments à rendre : paragraphes, gras, italique, souligné, indice, exposant, sauts de ligne, titres, listes à puces et numérotées (un niveau d'imbrication), tableaux (largeur de page, bordures fines, en-tête gras, cellules multi-paragraphes). Tout le reste est ignoré avec le texte conservé. Échappement XML strict, espaces significatifs préservés (`xml:space="preserve"`), caractères de contrôle supprimés.
- **Zones à compléter** : les passages entre crochets `[...]` sont conservés tels quels (même mise en forme).
- Contrôle automatique après génération : relire le Word produit avec mammoth, passer le résultat dans `LetterParse.sanitize` et comparer le **texte brut normalisé** (espaces, casse conservée) avec celui du HTML source ; toute différence bloque l'enregistrement et l'affiche. Contrôler aussi que `[Content_Types].xml` et les relations sont cohérents et que le fichier s'ouvre (JSZip puis mammoth sans erreur). C'est le filet de sécurité principal, car l'ouverture dans Microsoft Word lui-même n'est pas testable ici.
- Interface (panneau d'une lettre, page de gestion) : bouton **« Régénérer le Word »** visible quand `docx_current` est faux ou sur demande. Étapes : génération, contrôle, **aperçu texte du Word produit** (extrait mammoth) et bouton « Télécharger pour vérifier » avant « Enregistrer ce Word ». Enregistrement par `letters_save_word` (2.4). Le bandeau « Le Word enregistré ne correspond plus au texte modifié » disparaît après enregistrement.
- Limite à documenter dans l'interface : la mise en page fine du Word d'origine (colonnes, zones de texte, champs, images flottantes dans le corps) n'est pas reproduite ; le bouton le dit avant d'enregistrer, et l'ancien Word reste récupérable dans l'historique (clé `docx` des versions).

### 2.3 Régénération en lot
Nouveau type de lot `docx_regen` (ajouté à la liste de `letters_batch_begin`) : « Régénérer le Word » sur la sélection, limitée aux lettres dont le Word est périmé ou absent (case « inclure les lettres à jour »). Aperçu : liste des lettres, résultat du contrôle 2.2 par lettre (ok, écart de texte, Word d'origine illisible) ; les lettres en écart sont grisées et non cochables. Application par paquets de `LettersBulk.splitPackets` (≤ 25 lettres et ≤ 5 Mo), clé `docx` des éléments existante dans `letters_batch_apply`, rapport et **annulation de lot** comme aux autres types. Plafond habituel de 500 lettres.

### 2.4 Dépôt d'un Word sur une lettre précise
- Bouton **« Remplacer par un nouveau Word »** dans le panneau d'une lettre (gestion) : choix d'un .docx (20 Mo au plus, extension et signature ZIP vérifiées), lecture par mammoth et `LetterParse.fromDocx` (HTML, médicaments, titre proposé).
- Écran de comparaison avant enregistrement : texte actuel et texte du nouveau Word côte à côte, **différences surlignées** (composant de comparaison de 2.5), tableau des médicaments avant et après (substance, posologie, nom commercial, firme, code) avec les écarts signalés, avertissement si le tableau n'est plus reconnu. Trois choix : « Enregistrer le Word et le texte » (le texte de la lettre devient celui du nouveau Word), « Enregistrer le Word seulement » (le texte reste ; la lettre est alors marquée Word non conforme au texte, comme `word_stale`), « Annuler ». Le nom de fichier de la lettre n'est jamais changé.
- Contrôle optimiste par `updated_at` comme `letters_save_html` (conflit : même boîte à trois actions que l'éditeur).
- Motif de version : « Word déposé : nom du fichier » (200 caractères au plus).

### 2.5 Comparaison de versions
- Dans le panneau **Historique** d'une lettre : cases pour choisir deux versions (ou une version et « actuelle »), bouton « Comparer ». Fonction pure `LetterDiff.compare(htmlA, htmlB)` (nouveau fichier `assets/js/letter-diff.js`, sans dépendance, testable sous Node) : texte brut en mots, plus longue sous-séquence commune, plafond de 20 000 mots par texte (au-delà : message « texte trop long pour la comparaison »), rendu en `<ins>` et `<del>` construits par `el()` (jamais de HTML brut), tableaux comparés cellule par cellule, légende non basée sur la seule couleur (souligné et barré, `aria-label`). Aussi utilisée par 2.4 et par la propagation des blocs (5c).
- Lecture de `letter_versions` : pas de nouvelle RPC si `letters_history` ne renvoie pas le HTML ; ajouter **`letters_version_get(p_version_id bigint) returns table (html, drugs, title, docx_same boolean, n int, created_at)`** (droit par clinique de la version, comme `letters_history`). Le Word lui-même n'est pas comparé (message : « le Word se compare par son texte »).

### 2.6 Base de données (migration 202612090007)
- `letters_save_word(p_id bigint, p_docx text, p_html text default null, p_drugs jsonb default null, p_base timestamptz, p_reason text default null) returns timestamptz` : droits par clinique, verrou de ligne, `p_base` = `updated_at` lu à l'ouverture (base absente : SQLSTATE `22023`, base périmée : SQLSTATE `40001`), `p_docx` obligatoire (base64, 20 Mo de texte au plus), `p_html` (2 Mo) et `p_drugs` (512 Ko) facultatifs : s'ils sont fournis le texte est remplacé, sinon il est conservé. Aucune écriture si rien ne change (`docx`, html, drugs identiques). Cas « rien à écrire » : si le Word, le texte et les médicaments sont identiques, rien n'est écrit et l'`updated_at` actuel est renvoyé ; une lettre déjà périmée le reste (l'empreinte n'est pas recalculée sans écriture). Motif par défaut « Word régénéré » ou celui fourni. Retourne le nouvel `updated_at`. Compatible avec `letters_word_md5` : `docx_md5` prend l'empreinte du texte **après** l'écriture (mettre à jour `html` et `docx` dans la même instruction), ce qui rend `docx_current` vrai.
- `letters_version_get` (2.5).
- Ajouter le type `docx_regen` à `letters_batch_begin` (reprendre la fonction, seule la liste change). `letters_batch_apply` accepte déjà `docx` : vérifier qu'une lettre dont seul le Word change est bien appliquée et que `docx_md5` suit ; sinon corriger.
- Ne modifier ni `letters_snapshot` ni `letters_restore_apply` sauf nécessité démontrée par un test (dire alors pourquoi).

### 2.7 Tests (5a)
- **PGlite** `tests/absences/lettres-word.test.mjs` : `letters_save_word` (droits global et par clinique, hors clinique refusé, médecin simple refusé, conflit `40001`, plafonds, texte seul inchangé, Word seul, Word et texte, `docx_current` vrai après écriture, version créée avec le bon motif, `docx_same` correct, aucune version si identique) ; `letters_version_get` (droits, version d'une lettre supprimée) ; lot `docx_regen` (appliqué, annulé, annulation restaure l'ancien Word) ; migration jouée deux fois ; non-régression des suites des étapes 1 à 4.
- **Node** `tests/absences/letter-docx.test.mjs` : générateur de Word (JSZip réel disponible en dev) sur des cas fictifs : paragraphes, styles de texte, listes imbriquées, tableau à cellules multiples, crochets, caractères spéciaux (`& < > "` , accents, espace en fin), texte vide, très long ; **aller-retour** HTML → Word → mammoth → `sanitize` → texte identique ; conservation de l'en-tête, du pied de page et de `sectPr` d'un Word fictif construit par le test ; Word d'origine illisible (erreur claire). `tests/absences/letter-diff.test.mjs` : ajout, suppression, déplacement, texte identique, accents, plafond, tableaux.
- **Interface** `tests/absences/lettres-word-ui.mjs` (Playwright, réponses simulées) : régénération avec contrôle réussi puis échec, aperçu et téléchargement, remplacement par un Word fictif avec comparaison, les trois choix, conflit, comparaison de deux versions, lot `docx_regen` avec annulation, clavier et `aria-live`, 390 px.
- `npm test` complet, `lettres-gestion-ui.mjs`, `lettres-lots-ui.mjs`, `lettres-editeur-ui.mjs`, `split-view-ui.mjs` sans régression (`notify-prefs-ui.mjs` échoue déjà sur `main`, hors sujet).

### 2.8 Critères d'acceptation (5a)
1. Une lettre au texte modifié voit son Word régénéré en un clic, avec en-tête et pied de page d'origine, et le bandeau « Word périmé » disparaît.
2. Aucun Word n'est enregistré si le contrôle d'aller-retour trouve un écart de texte.
3. Un Word déposé sur une lettre montre les différences avant enregistrement ; le nom de fichier de la lettre ne change pas ; l'ancien état reste dans l'historique.
4. La régénération de 100 lettres se fait en un lot, annulable.
5. Deux versions se comparent en moins d'une seconde pour une lettre de 3000 mots.
6. Droits et conflits contrôlés par le serveur ; aucun nouveau CDN, CSP inchangée.

---

## 3. Sous-étape 5b : statuts, dates de révision, alertes

### 3.1 Objectif
Savoir pour chaque lettre : est-elle utilisable (active), en préparation (brouillon) ou retirée (archivée), quand a-t-elle été relue pour la dernière fois et quand doit-elle l'être de nouveau, et être alerté avant l'échéance (limitations OFSP, nouvelles indications, changement de firme).

### 3.2 Décisions
- Trois statuts : `draft` (brouillon), `active`, `archived`. Défaut `active` pour toutes les lettres existantes et nouvelles (aucun changement de comportement à la mise en service).
- **Visibilité** : les médecins voient uniquement les lettres `active` (consultation, recherche, copie, Word). Les administrateurs (`letters_is_admin_any()`) voient tout dans la page de gestion. Appliqué par la **politique de lecture de la table `letters`** (et par `letters_list` et `letters_facets` s'ils la contournent), pas seulement par l'interface. Le développeur cherche toutes les lectures de `letters` (client et fonctions) et en dresse la liste dans le compte rendu.
- Révision : `review_due date` (échéance, facultative), `reviewed_at timestamptz`, `reviewed_by uuid`. Durées proposées à la relecture : 6, 12 ou 24 mois (12 par défaut), ou « sans échéance ».
- Pas de blocage automatique : une lettre échue reste active et affichée ; l'alerte est visuelle et dans les rapports.
- Pas de validation à deux : une seule personne administratrice de la clinique marque « relue ».

### 3.3 Base de données (migration 202612090008)
- Colonnes `letters.status text not null default 'active' check (status in ('draft','active','archived'))`, `review_due date`, `reviewed_at timestamptz`, `reviewed_by uuid references auth.users on delete set null`. Colonnes `status` et `review_due` ajoutées à `letter_versions` (nullables, anciennes versions : null) et à `letters_snapshot` ; `letters_restore_apply` les restaure (valeur null d'une ancienne version = `active`, sans échéance) ; `letters_touch` : tout changement de ces colonnes fait avancer `updated_at`. Index partiel sur `review_due` pour les lettres actives.
- Politique de lecture de `letters` : `status = 'active' or letters_is_admin_any()`. Contrôler le plan et le temps (31 lettres aujourd'hui, 1000 attendues) et l'avis de performance « auth_rls_initplan » (écrire `(select ...)`).
- `letters_set_status(p_ids bigint[], p_status text, p_reason text default null) returns jsonb` : 1 à 200 lettres, droits par lettre (les autres sont ignorées avec le motif `droit`), une version par lettre avec le motif « statut : archivée » etc. **Passer par un lot** (voir 3.4) pour la sélection ; cette RPC sert à une lettre ou une poignée depuis le panneau.
- `letters_mark_reviewed(p_id bigint, p_months int, p_base timestamptz, p_note text default null)` : `reviewed_at = now()`, `reviewed_by = auth.uid()`, `review_due = current_date + p_months mois` (null si `p_months` est null), conflit `40001`, motif « relecture » (+ note de 200 caractères au plus), droits par clinique.
- `letters_review_overview(p_within_days int default 60) returns jsonb` : comptes et listes (500 au plus) « échues », « échéant dans N jours », « sans échéance », « brouillons », « archivées », limités aux cliniques de l'appelant.
- `letters_batch_apply` : ajouter `status` (liste fermée) et `review_due` (date ou null) à la liste blanche `fields`. `letters_batch_begin` : aucun nouveau type, ces opérations sont de type `fields`.
- `letters_integrity()` : 10e catégorie `review_overdue` (échéance dépassée, lettres actives).

### 3.4 Interface
- Page de gestion : colonne et filtre « Statut » et « Révision » (échue, dans 30 jours, dans 60 jours, sans échéance), pastille de statut (texte et icône, pas la couleur seule), tri par échéance.
- Panneau d'une lettre : statut modifiable (liste, avec confirmation d'archivage), « Marquer comme relue » avec choix de durée, rappel « dernière relecture le JJ.MM.AAAA par Nom ».
- **Lots** : opération « Statut et révision » sur la sélection (changer le statut, fixer ou effacer l'échéance, marquer comme relues, ajouter N mois), aperçu avant et après, rapport, annulation de lot.
- Bandeau en haut de la page de gestion pour les administrateurs : « 4 lettres à réviser dans les 60 jours, 1 échue » (lien vers le filtre), et dans la carte « Lettres » du tableau de bord de The Hive pour les administrateurs seulement (pas de nombre pour les autres). Pas de courriel dans cette étape.
- Consultation (`lettres.html`) : aucune mention du statut pour les médecins, sauf une pastille « À réviser » **non** affichée (décision : l'échéance est une information de gestion). Les lettres brouillon et archivées disparaissent de leur vue.
- Textes en français sans tiret cadratin, dates JJ.MM.AAAA, cibles tactiles de 44 px, `aria-label`, `aria-live`, 390 px.

### 3.5 Tests (5b)
- **PGlite** `tests/absences/lettres-statuts.test.mjs` : lecture par un médecin simple (seulement les actives, y compris via `letters_list`, `letters_facets` et lecture directe), administrateurs voient tout, par clinique seulement les leurs ; `letters_set_status`, `letters_mark_reviewed` (droits, conflit, calcul des mois en fin de mois), versions avec `status` et `review_due`, restauration d'une ancienne version (null = active), annulation d'un lot de statut, `letters_review_overview` restreint par clinique, catégorie `review_overdue`, migration jouée deux fois, non-régression des étapes 1 à 5a, mesure du temps de lecture de 1000 lettres fictives avec la nouvelle politique.
- **Interface** `tests/absences/lettres-statuts-ui.mjs` : filtres, pastilles, relecture, archivage avec confirmation, lot, bandeau, médecin simple ne voyant pas les brouillons.

### 3.6 Critères d'acceptation (5b)
1. Archiver une lettre la retire de la consultation des médecins en une action, annulable ; rien ne change à la mise en service.
2. Les lettres échues ou à échéance proche sont listées en un clic pour chaque administrateur, limitées à ses cliniques.
3. Marquer 30 lettres comme relues (12 mois) se fait en un lot annulable.
4. Aucune lettre non active n'est lisible par un médecin, y compris par appel direct à l'API (contrôle serveur).

---

## 4. Sous-étape 5c : blocs de texte partagés

### 4.1 Objectif
Les lettres répètent des passages identiques (rappel de l'article 71 OAMal, paragraphe sur la limitation, adresse et coordonnées, formule de politesse, demande de réponse sous 7 jours). Une modification de ce texte doit se faire **une fois**, avec aperçu lettre par lettre et possibilité d'annuler, sans jamais rendre une lettre dépendante d'un contenu qu'on ne voit pas.

### 4.2 Décision de conception (à ne pas rouvrir)
**Insertion par copie, mise à jour par lot.** Un bloc est inséré dans la lettre comme du texte ordinaire (le HTML reste la source et chaque lettre reste autonome et versionnée). Il n'y a **ni référence vivante ni marqueur** dans le texte (le schéma de l'éditeur reste sans attribut). Quand le bloc change, une opération de lot remplace, dans chaque lettre qui contient **exactement** l'ancien texte du bloc, ce texte par le nouveau, avec aperçu par comparaison et annulation de lot. Une lettre dont le passage a été retouché localement n'est **pas touchée** et est signalée « passage modifié localement ».

Raisons : une référence vivante ferait changer le texte clinique ou assurantiel d'une lettre sans version ni relecture de son auteur, casserait le Word et la copie, et l'historique ne dirait plus ce qui a été envoyé.

### 4.3 Base de données (migration 202612090009)
- `letter_blocks` : `id`, `slug text unique` (minuscules, chiffres, tirets, 60 caractères), `title text` (120), `html text` (nettoyé, 64 Ko au plus, **éléments de bloc seulement** : p, h1 à h4, ul, ol, table ; pas de texte nu), `clinic text null` (null = tous, réservé aux administrateurs globaux ; sinon administrateurs de cette clinique), `created_at`, `updated_at`, `created_by`, `version int not null default 1`, `archived boolean not null default false`. RLS : lecture par tout administrateur de lettres (`letters_is_admin_any()`) pour les blocs qu'il peut gérer ou globaux ; écriture uniquement par RPC.
- `letter_block_versions` (immuable, comme `letter_versions`) : `block_id`, `version`, `html`, `title`, `created_at`, `created_by`, `reason`. Cliché par déclencheur, comme l'étape 1 ; survit à la suppression.
- `letters_block_save(p_id bigint, p_slug text, p_title text, p_html text, p_clinic text, p_base timestamptz, p_reason text)` (création si `p_id` est null) ; `letters_block_archive(p_id bigint, p_archived boolean)` ; `letters_block_list()` ; `letters_block_history(p_id)`. Contrôle optimiste `40001`. Un bloc n'est jamais supprimé (archivé seulement).
- `letters_block_usage(p_id bigint) returns jsonb` : liste (500 au plus) des lettres gérées par l'appelant dont le texte contient le dernier texte du bloc, **comparaison sur le texte normalisé côté serveur** (`regexp_replace` des espaces et balises minimaux, sans `pg_trgm`), plus le compte total et le compte « contient une ancienne version du bloc ». Plafond de temps : au volume visé (1000 lettres) un balayage suffit ; le dire dans le compte rendu avec la mesure.
- Type de lot `block_update` ajouté à `letters_batch_begin` ; `letters_batch_apply` inchangé (le client fournit le nouveau `html`, le serveur n'a pas à connaître le bloc), `params` du lot = `{ block: id, from: version, to: version }`.

### 4.4 Interface
- Section « Blocs de texte » dans les outils de la page de gestion : liste (titre, clinique, version, nombre de lettres concernées), création et modification dans l'éditeur du site (même composant que l'étape 3, schéma sans attribut), historique du bloc avec comparaison (`LetterDiff` de 5a), archivage.
- Dans l'éditeur d'une lettre : bouton **« Insérer un bloc »** (liste filtrée par clinique et recherche) qui insère le HTML du bloc **à la position du curseur, au niveau bloc**. Le texte inséré est ensuite du texte comme un autre.
- **Mise à jour d'un bloc** : après enregistrement d'une nouvelle version du bloc, proposition « Propager dans les lettres ». Parcours : paramètres (version de départ, par défaut la précédente) → aperçu par lettre (comparaison, cases à cocher, lettres « passage modifié localement » grisées et listées) → application par paquets (type `block_update`, motif « bloc : titre, version N ») → rapport et **annulation de lot**.
- Les lettres contenant une ancienne version d'un bloc sont repérables par un filtre « Bloc : titre (ancienne version) » dans la page de gestion (utilise `letters_block_usage`).
- Même soin d'accessibilité et de langue que les étapes précédentes.

### 4.5 Tests (5c)
- **PGlite** `tests/absences/lettres-blocs.test.mjs` : droits (global, par clinique, clinique d'un autre, médecin simple), nettoyage et refus du texte nu, clichés de versions, conflit, archivage, `letters_block_usage` (lettre identique, retouchée, hors clinique), propagation par lot puis annulation, migration jouée deux fois, non-régression des étapes précédentes.
- **Node** : insertion au niveau bloc (cas limites : curseur dans un tableau, dans une liste, document vide), correspondance exacte après normalisation.
- **Interface** `tests/absences/lettres-blocs-ui.mjs` : création, insertion dans une lettre, propagation avec lettre retouchée localement, annulation.

### 4.6 Critères d'acceptation (5c)
1. Modifier un bloc utilisé dans 40 lettres puis le propager prend moins de 2 minutes, avec aperçu comparé, et s'annule en un clic.
2. Une lettre dont le passage a été retouché n'est jamais modifiée par la propagation et est listée.
3. Aucune lettre ne change sans version ni numéro de lot ; aucun marqueur ni attribut dans le texte des lettres.

---

## 5. Mise en service (session chef, pour chaque sous-étape)
Application au projet de test d'emblée (contrôle et advisors), relectures `relecteur-securite` et `relecteur-code`, PR avec aperçu Cloudflare, production seulement sur feu vert explicite de Nicolas pour cette migration et après sauvegarde du jour, **migration appliquée avant la fusion du site**. Mise à jour de `CLAUDE.md` (dernière migration en production) et de `memory/projects/lettres-assurance.md`. Pour 5a, essai par Nicolas du Word régénéré dans Microsoft Word sur 3 vraies lettres avant tout lot de régénération en production (non testable ici).

## 6. Décisions déjà prises (à ne pas rouvrir)
1. Le HTML est la source ; le Word est un export, régénéré à la demande ; l'ancien Word reste dans l'historique.
2. Pas de validation à deux. Une seule personne administratrice de la clinique relit.
3. Annuler un lot ne réécrit jamais l'historique et ne touche jamais une lettre modifiée depuis.
4. Pas d'expressions régulières dans les opérations en lot.
5. Les blocs se copient et se propagent par lot ; pas de référence vivante (4.2).
6. Les administrateurs par clinique n'agissent que sur leurs cliniques ; l'administrateur global sur toutes.
7. Alertes dans l'application seulement ; pas de courriel en 5b (envisageable plus tard via les Edge Functions de notification existantes, si Nicolas le demande après usage).
