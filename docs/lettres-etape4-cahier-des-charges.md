# Lettres d'assurance : étape 4, opérations en lot étendues et annulation d'un lot

**État : à réaliser (rédigé le 09.12.2026).** Les étapes 1 (versionnement), 2a (administrateurs par clinique), 2b (page de gestion) et 3 (éditeur du texte) sont en production. Destiné à l'agent `developpeur`. Dépôt public : aucune donnée réelle, aucun fichier Word.

## 1. Objectif

Aujourd'hui, une seule opération en lot existe (remplacer le nom commercial ou la firme d'une substance). Elle écrit lettre par lettre depuis le navigateur (un `letters_patch` par lettre, sans transaction commune), son journal (`letters_changes`) n'est pas relié aux versions, et la seule façon de revenir en arrière est de restaurer chaque lettre à la main.

L'étape 4 apporte :
1. la notion de **lot** : chaque opération en lot a un numéro, un auteur, une description, et toutes les versions créées portent ce numéro ;
2. **l'annulation d'un lot entier** en un clic, sans jamais réécrire l'historique (l'annulation crée de nouvelles versions) et sans écraser une lettre modifiée depuis ;
3. des **opérations en lot supplémentaires** sur la sélection de la page de gestion ;
4. une **application plus sûre** (par paquets transactionnels, contrôle de concurrence par lettre, rapport clair des lettres non modifiées).

Hors périmètre (étape 5 et suivantes) : dépôt d'un Word comme nouvelle version, régénération du Word depuis le texte, blocs de texte partagés, statuts et dates de révision, lots programmés, validation à deux, expressions régulières.

## 2. Contexte technique à respecter

- Pages statiques en JavaScript sans compilation côté site ; CSP stricte inchangée, aucun nouveau CDN, aucune nouvelle dépendance. `el()` et `textContent` (jamais `innerHTML` avec des données hors `LetterParse.sanitize`), `OnconicDialog`, module `assets/js/lettres-actions.js`, page `app/lettres-gestion.html` et `assets/js/lettres-gestion.js`.
- Code existant à réutiliser et généraliser, pas à réécrire : `assets/js/lettres-bulk.js` (`patchHtml`, `patchDocx`, `replaceInNodes`, aperçu avec cases à cocher), sélection de la page de gestion (`fetchSelection`, `resetBulk`, `openBulk`).
- Droits : tout passe par des RPC `security definer` qui appellent `letters_is_admin_any()` puis `letters_assert_manage(clinique)` pour chaque lettre touchée (migration 202612090003). Le client ne fait que masquer. Un administrateur par clinique ne peut ni modifier, ni déplacer vers une clinique non gérée, ni annuler une lettre hors de ses cliniques.
- Migration numérotée `supabase/migrations/202612090006_lettres_lots.sql`, transactionnelle, réexécutable, testée deux fois en PGlite. **Ne pas modifier les migrations 0001 à 0005.** Une migration de plus de 25 Ko est appliquée par lots d'environ 22 Ko (voir CLAUDE.md) : le dire dans le compte rendu si c'est le cas.
- Compatibilité à vérifier par test : `letters_snapshot` (redéfini ici), `letters_restore`, `letters_sync`, `letters_patch`, `letters_upsert`, `letters_delete`, `letters_save_html`, `letters_touch`, `letters_word_md5`, colonnes générées de 2b et 3.
- Montage de test : `tests/absences/lettres-versions.test.mjs`, `lettres-administrateurs.test.mjs`, `lettres-gestion.test.mjs`, `lettres-editeur.test.mjs`. Données fictives uniquement.

## 3. Base de données (migration 202612090006)

### 3.1 Table des lots
`public.letter_batches` :
- `id bigint generated always as identity primary key`
- `created_at timestamptz not null default now()`, `created_by uuid default auth.uid() references auth.users on delete set null`
- `kind text not null` parmi `brand_company`, `drug_code`, `text_replace`, `fields`, `delete` (liste extensible par migration)
- `label text not null` (description lisible, 200 caractères au plus, ex. « Keytruda : nom commercial A → B »)
- `params jsonb not null default '{}'` (paramètres de l'opération, 8 Ko au plus, sans html)
- `clinics text[] not null default '{}'` (cliniques touchées, clés normalisées par `letters_clinic_key`, mises à jour à la clôture et à chaque paquet)
- `letters_total int not null default 0`, `letters_done int not null default 0`, `letters_skipped int not null default 0`
- `status text not null default 'open'` parmi `open` (en cours ou interrompu), `closed`, `undone`, `partly_undone`
- `closed_at timestamptz`, `undone_at timestamptz`, `undone_by uuid references auth.users on delete set null`, `undo_summary jsonb`
- RLS activée, `revoke all` pour anon et authenticated puis `grant select` ; politique de lecture : administrateur global (`is_app_admin('lettres')`) voit tout, un administrateur par clinique voit les lots dont `clinics` recoupe ses cliniques (comparaison par `letters_clinic_key`) ou qu'il a créés. Aucune écriture directe.

### 3.2 Numéro de lot dans les versions
- `letter_versions.batch_id bigint` (sans clé étrangère, comme `letter_id`, pour survivre à la suppression), index `(batch_id)` partiel `where batch_id is not null`.
- Redéfinir `letters_snapshot` (même signature, liste de colonnes explicite) pour renseigner `batch_id` depuis `nullif(current_setting('onconic.letter_batch', true), '')::bigint` ; sans réglage, `batch_id` reste null. Le comportement existant (motif, `docx_same`, pas de version si rien ne change) est inchangé et couvert par les tests des étapes 1 à 3.
- `letters_history(p_id)` renvoie aussi `batch_id` (si la signature de sortie change : `drop function` puis `create`, à signaler) pour que l'historique affiche « lot n° 12 ».

### 3.3 RPC (toutes `security definer`, `search_path = public, pg_temp`, revoke public/anon, grant authenticated)
1. `letters_batch_begin(p_kind text, p_label text, p_params jsonb, p_total int) returns bigint` : contrôle `letters_is_admin_any()` ; `kind` dans la liste ; plafonds (label 200, params 8 Ko, `p_total` de 1 à 500) ; insère le lot ; retourne l'identifiant.
2. `letters_batch_apply(p_batch bigint, p_items jsonb) returns jsonb` : le lot doit être `open` et créé par l'appelant (ou administrateur global). `p_items` est un tableau de 1 à 25 éléments `{ id, base, html?, drugs?, docx?, fields?, delete? }` (`base` = `updated_at` lu au chargement de la lettre). Un seul paquet = une transaction. Pour chaque élément, dans l'ordre : verrouille la lettre (`for update`), `letters_assert_manage(clinique actuelle)` ; si `updated_at <> base`, l'élément est **ignoré** avec le motif `conflit` (pas d'exception) ; sinon, règle `onconic.letter_batch` et `onconic.letter_reason` (`lot n° X : label`, 200 caractères) puis :
   - `delete: true` : supprime la lettre (version `delete` créée par le déclencheur) ;
   - sinon met à jour `html`, `drugs`, `docx` s'ils sont fournis, et les champs de `fields` **sur liste blanche** : `clinic`, `lines` (tableau de codes parmi les codes de lignes existants, voir `LetterParse`), `trial`, `keywords`, `note`, `diagnosis`, `markers`. Un changement de `clinic` exige `letters_can_manage` sur l'ancienne **et** la nouvelle clinique, et la nouvelle doit appartenir à la liste officielle des cliniques ; toute autre clé de `fields` est refusée (exception `22023`).
   Plafonds : 8 Mo de JSON par appel, `html` 2 Mo, `drugs` 512 Ko par lettre (comme `letters_save_html`). Retourne `{ applied: n, skipped: [{ id, reason }] }` avec les motifs `conflit`, `introuvable`, `droit` (droit refusé sur cette lettre : ignorée, les autres continuent), `identique` (rien à changer). Met à jour les compteurs et `clinics` du lot, et `letters_meta.imported_at`.
3. `letters_batch_close(p_batch bigint) returns void` : passe le lot à `closed`, `closed_at = now()`. Un lot resté `open` (navigateur fermé, coupure) reste visible, annulable et peut être clôturé plus tard par un administrateur.
4. `letters_batch_list(p_limit int default 50, p_offset int default 0) returns table(...)` : lots visibles (politique ci-dessus), plus récent d'abord, avec nom de l'auteur (`member_name`), plafond 200. (Peut être remplacé par une lecture directe de la table si plus simple, sans le nom de l'auteur ; à choisir et signaler.)
5. `letters_batch_undo_preview(p_batch bigint) returns jsonb` : lecture seule. Pour chaque lettre ayant une version portant `batch_id = p_batch` : `restorable` (la dernière version de la lettre est celle du lot, donc inchangée depuis), `modified_since` (une version plus récente existe : ne sera pas touchée), `forbidden` (clinique hors périmètre de l'appelant), `already` (déjà annulée). Retourne les comptes et jusqu'à 500 éléments `{ id, title, clinic, state }`.
6. `letters_batch_undo(p_batch bigint) returns jsonb` : pour chaque lettre `restorable` et gérée par l'appelant, dans une seule transaction : restaure le contenu de la version précédente (`n - 1`) comme **nouvelle version** de motif `annulation du lot n° X`, sous le même mécanisme que `letters_restore` (le développeur lit `letters_restore` et en extrait une fonction interne partagée plutôt que de dupliquer), y compris pour une suppression (la lettre est recréée avec son identifiant, sa position et son Word). Les lettres `modified_since`, `forbidden` ou `already` sont laissées intactes. Les versions d'annulation portent `batch_id = null` (pas de lot d'annulation). Met `undone` si toutes les lettres du lot sont annulées, sinon `partly_undone` ; enregistre `undone_at`, `undone_by`, `undo_summary` (comptes et identifiants non annulés). Idempotent : rejouer l'annulation ne refait rien. Un administrateur par clinique n'annule que les lettres de ses cliniques ; le lot reste `partly_undone` pour le reste.
7. `letters_log_change` (journal de 2a) n'est plus appelée par le client ; la fonction et la table `letters_changes` restent en base (historique des anciens changements). Ne pas les supprimer.

### 3.4 Intégrité
Étendre `letters_integrity()` d'une 9e catégorie `batch_open` : lots restés `open` depuis plus d'une heure (interrompus), visibles selon la même restriction par clinique. Mettre à jour le rapport de l'interface.

## 4. Opérations en lot (client)

Toutes portent sur la **sélection** de la page de gestion (limitée aux lettres que l'administrateur gère, comme en 2b), 500 lettres au plus par lot (message clair au-delà : réduire la sélection). Le calcul des modifications reste côté navigateur (texte, tableau, Word) ; le serveur applique, contrôle les droits et la concurrence.

Chaque opération suit le même parcours : **paramètres, aperçu, application, rapport**.

1. **Nom commercial et firme d'une substance** (opération existante, reprise dans le nouveau mécanisme) : inchangée pour l'utilisateur, plus le choix « Remplacer aussi dans le texte (hors tableau) ».
2. **Code d'indication d'une substance** : remplace le texte du code dans le tableau des médicaments pour une substance donnée (ancien code choisi parmi ceux présents, nouveau texte), met à jour `drugs[].code` (donc la base de prise en charge `coverage` et les filtres de 2b), et le Word quand le texte y est trouvé.
3. **Rechercher et remplacer dans le texte** : texte exact (pas d'expression régulière), options « respecter la casse » (défaut non), « mot entier » (défaut non), portée « tableau », « hors tableau » ou « partout » (défaut partout), minimum 3 caractères à rechercher. Aperçu : pour chaque lettre, le nombre d'occurrences et un extrait avec contexte avant et après, cases à cocher par lettre. Le Word est modifié avec la même fonction que pour les autres opérations ; s'il n'est pas modifiable, la lettre est listée comme « Word non modifié » (il sera signalé périmé par `docx_current` de l'étape 3).
4. **Champs de la fiche** : sur la sélection, pour un champ choisi : **clinique** (déplacer, liste officielle), **lignes thérapeutiques** (ajouter ou retirer une ligne), **étude de référence** (remplacer), **mots-clés** (ajouter ou retirer un mot), **remarque** (remplacer ou effacer), **diagnostic** et **marqueurs** (remplacer par une valeur). Aperçu : tableau « avant / après » par lettre. Aucun changement du HTML ni du Word. Un administrateur par clinique ne voit dans la liste de destination que ses cliniques.
5. **Supprimer** les lettres sélectionnées (mise à la corbeille, restaurable, jusqu'à 200 lettres) : confirmation en saisissant le nombre de lettres, rappel que le lot est annulable.

Pour chaque opération : l'aperçu n'écrit rien ; « Appliquer » est désactivé tant que l'aperçu n'a pas été calculé pour les paramètres actuels (modifier un paramètre invalide l'aperçu) ; les lettres sans changement sont grisées et non cochables ; le nombre de lettres cochées est rappelé sur le bouton.

### Application
1. `letters_batch_begin` ; 2. chargement des lettres par paquets (html, docx, `updated_at`), calcul des modifications ; 3. envoi par paquets de 25 avec `letters_batch_apply` (le `base` de chaque lettre est son `updated_at` de lecture) ; 4. `letters_batch_close`. Barre de progression et libellé « Paquet 3 sur 12 », avertissement `beforeunload` pendant l'application, boutons désactivés. Un paquet en échec réseau est retenté deux fois (le serveur est idempotent par `base` : une lettre déjà modifiée par le premier essai est ignorée avec le motif `conflit` ou `identique`) ; si l'échec persiste, l'application s'arrête, le lot reste annulable et le rapport indique ce qui est fait.
- **Rapport final** : « n lettres modifiées, m ignorées », avec la liste des ignorées et leur motif en français (« modifiée par quelqu'un d'autre depuis l'aperçu », « droit refusé », « introuvable », « identique »), la liste « Word non modifié », un bouton **Annuler ce lot** et le numéro du lot. Rafraîchissement de la liste, des décomptes et de la sélection.

## 5. Interface : historique des lots et annulation

Section « Historique des lots » dans les outils de la page de gestion (repliable, sous « Outils d'import ») :
- tableau accessible (légende, `scope`) : n° du lot, date, auteur, opération (`label`), cliniques, lettres modifiées / ignorées, état (en cours, terminé, annulé, annulé en partie) ; 20 par page ;
- bouton « Détail » : liste des lettres du lot (titre, clinique, état d'annulation) ;
- bouton **« Annuler ce lot »** (visible si le lot a des lettres annulables que l'utilisateur gère) : appelle `letters_batch_undo_preview`, affiche « n lettres seront remises dans leur état d'avant ; m lettres modifiées depuis ne seront pas touchées ; k hors de vos cliniques », confirmation par `OnconicDialog.confirm`, puis `letters_batch_undo`, puis rapport ;
- l'historique d'une lettre (panneau, bouton Historique) affiche « lot n° X : label » sur les versions concernées ;
- le rapport d'intégrité affiche les lots interrompus (`batch_open`) avec un bouton « Clôturer » (administrateur global) qui appelle `letters_batch_close`.
- Remplacer l'ancien panneau « Modifier par substance » et l'ancien journal « Derniers changements » par cette section ; les anciennes entrées de `letters_changes` ne sont plus affichées (elles restent en base).
- Textes en français sans tiret cadratin ; incrémenter les `?v=` des fichiers modifiés ; cibles tactiles de 44 px, étiquettes `aria-label`, navigation au clavier, annonces `aria-live` pour la progression et les rapports ; téléphone (390 px) utilisable.

## 6. Tests

- **PGlite** `tests/absences/lettres-lots.test.mjs` :
  - cycle `begin`, `apply`, `close` ; versions portant `batch_id` et le motif `lot n° X : …` ; auteur correct ; compteurs et `clinics` du lot ;
  - conflit (`base` périmé) : lettre ignorée, les autres appliquées dans le même paquet ; paquet de 26 éléments refusé ; plafonds de taille ; `kind` inconnu refusé ; lot créé par un autre utilisateur non modifiable (sauf administrateur global) ;
  - droits : administrateur par clinique sur sa clinique (appliqué) et sur une autre (ignoré avec le motif `droit`, appel direct inclus), déplacement vers une clinique non gérée refusé, médecin simple refusé, clé de `fields` hors liste blanche refusée, clinique de destination hors liste officielle refusée ;
  - suppression en lot puis annulation (la lettre revient avec son identifiant, sa position, son Word) ;
  - annulation : lettre inchangée restaurée avec une nouvelle version `annulation du lot n° X` ; lettre modifiée depuis ignorée (`modified_since`) ; `letters_batch_undo_preview` cohérent avec le résultat ; second appel sans effet ; état `undone` ou `partly_undone` ; administrateur par clinique n'annule que ses lettres ; lot interrompu (`open`) annulable ;
  - visibilité des lots (RLS) : global voit tout, par clinique voit les siens ;
  - `letters_snapshot` : aucune version parasite, `docx_same` inchangé, `batch_id` null hors lot ; `letters_restore`, `letters_sync`, `letters_patch`, `letters_upsert`, `letters_delete`, `letters_save_html` et les colonnes générées inchangés ; `letters_history` renvoie `batch_id` ; `letters_integrity` catégorie `batch_open` restreinte par clinique ;
  - migration jouée deux fois ; mesure : lot de 300 lettres fictives (Word court) appliqué par paquets de 25, temps donné.
- **Node** `tests/absences/letters-bulk.test.mjs` (ou équivalent, via `vm`/Playwright si le DOM est requis, à justifier) : `patchHtml` généralisé (texte exact, casse, mot entier, portée tableau et hors tableau, accents, caractères spéciaux, remplacement sans effet), extrait d'aperçu, code d'indication.
- **Interface navigateur** `tests/absences/lettres-lots-ui.mjs` (Playwright, réponses simulées, style `lettres-gestion-ui.mjs`) : chaque opération (aperçu, application, rapport), progression et paquets, paramètres modifiés qui invalident l'aperçu, conflit simulé sur une lettre, échec réseau d'un paquet avec reprise, historique des lots, annulation avec aperçu et confirmation, lettre modifiée depuis, administrateur par clinique (liste de destination limitée, boutons absents sur les lots des autres), téléphone, aucune erreur de console, aucune violation de CSP.
- `cd tests/absences && npm test` complet, `lettres-gestion-ui.mjs`, `lettres-editeur-ui.mjs`, `split-view-ui.mjs` sans régression (sorties réelles ; `notify-prefs-ui.mjs` échoue déjà sur `main`, hors sujet).

## 7. Critères d'acceptation

1. Un lot « Keytruda : nom commercial A → B » sur 40 lettres appliqué en moins de 2 minutes, avec un numéro de lot visible dans l'historique de chaque lettre concernée.
2. « Annuler ce lot » remet les 40 lettres dans leur état d'avant en une action ; une lettre modifiée entre-temps n'est pas touchée et est listée.
3. Deux administrateurs : si l'un modifie une lettre entre l'aperçu et l'application de l'autre, cette lettre est ignorée avec le motif « modifiée par quelqu'un d'autre » et les autres sont appliquées.
4. Un administrateur par clinique ne peut ni modifier, ni déplacer, ni annuler, ni voir dans l'historique des lots les lettres d'une autre clinique (contrôle serveur, y compris par appel direct des RPC).
5. Une coupure du navigateur au milieu d'un lot laisse un lot « en cours » annulable et signalé dans le rapport d'intégrité.
6. Aucune version parasite, aucune régression des étapes 1 à 3, aucun nouveau CDN, CSP inchangée.

## 8. Mise en service (session chef)

Application de la migration au projet de test d'emblée (contrôle et advisors), relectures `relecteur-securite` et `relecteur-code`, PR avec aperçu Cloudflare, production uniquement sur feu vert explicite de Nicolas pour cette migration et après sauvegarde du jour, **migration appliquée avant la fusion du site** (les pages dépendent des nouvelles fonctions). Mise à jour de `CLAUDE.md` (dernière migration en production) et de `memory/projects/lettres-assurance.md`.

## 9. Décisions déjà prises (à ne pas rouvrir)

- Le HTML est la source de la lettre ; le Word est un export ; pas de validation à deux pour l'instant.
- Annuler un lot ne réécrit jamais l'historique : il crée de nouvelles versions, et ne touche jamais une lettre modifiée depuis.
- Les administrateurs par clinique agissent uniquement sur leurs cliniques ; l'administrateur global (admin, pharmacien autorisé) sur toutes.
- Pas d'expressions régulières dans les opérations en lot (risque d'erreur trop élevé pour un usage clinique).
