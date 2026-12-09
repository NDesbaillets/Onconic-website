# Lettres d'assurance

**Page :** `/app/lettres.html` · **JS :** `assets/js/lettres.js`, `assets/js/letter-parse.js`, `assets/js/lettres-bulk.js` · **SQL :** `supabase/lettres.sql`, `supabase/lettres_bulk.sql`

Les lettres (Word) ne sont jamais dans le dépôt : import par un admin dans la page. Chaque lettre a un texte HTML affiché et copié, le fichier Word d'origine (`docx`, base64) et les médicaments indexés (`drugs` : substance, posologie, nom commercial, firme, code).

## Changement en bloc d'un fournisseur (03.11.2026)
- Admin, section « Changer le nom commercial ou la firme d'une substance (en bloc) ». On tape la substance (recherche par fragment : « pemetrexed »), on choisit l'ancien nom commercial et/ou l'ancienne firme parmi les valeurs détectées, on saisit le nouveau texte, puis **Aperçu** (avant → après par lettre, lettres décochables) et **Appliquer**.
- Le remplacement vise la ligne de la substance dans le tableau « Médicament demandé » (colonne nom commercial + firme) : les autres médicaments d'une même lettre, même de la même firme, ne sont pas touchés. Option : remplacer aussi dans le texte de la lettre (hors tableau).
- Appliqué au texte affiché, aux `drugs` et au fichier Word d'origine (texte coupé en plusieurs morceaux de mise en forme géré). Si le Word n'a pas pu être modifié, la lettre est signalée pour vérification ou réimport.
- La casse est ignorée à la recherche ; le nouveau texte est écrit tel que saisi. Pas d'annulation : refaire le remplacement dans l'autre sens. Journal des 5 derniers changements affiché sous l'outil (`letters_changes`).
- SQL : `letters_patch()` (une lettre), `letters_log_change()`, table `letters_changes`.

## Mise en page liste et lettre (13.11.2026)
Sur ordinateur (≥ 1100 px), la liste et les filtres occupent un tiers de la fenêtre et la lettre choisie s'ouvre sur les deux tiers de droite (copier, télécharger le Word, modifier et supprimer pour l'admin) ; un résultat unique s'ouvre seul, Échap ferme. En dessous, les cartes dépliables d'avant. Module partagé `assets/js/split-view.js` et `assets/css/split-view.css` (utilisé aussi par CTCAE). Test : `node tests/absences/split-view-ui.mjs`.

## Versionnement (étape 1) (09.12.2026)
- Migration `202612090001_lettres_versions.sql`. Table `letter_versions` (immuable, sans clé étrangère : les versions survivent à la suppression de la lettre), lisible par les admins seulement, écrite uniquement par le déclencheur `letters_snapshot()` sur `letters` (insertion, modification réelle, suppression). Numéro `n` par lettre. Le Word (`docx`) n'est stocké que s'il change (`docx_same` = identique à la version précédente).
- Motifs : « import complet » (`letters_replace`), « ajout ou modification » (`letters_upsert`), « modification en bloc ou texte » (`letters_patch`), « suppression » (`letters_delete`), « restauration de la version N », « état initial » (reprise de l'existant, sans auteur). Les signatures des fonctions n'ont pas changé.
- Nouvelles fonctions admin : `letters_history(p_letter)`, `letters_trash()`, `letters_restore(p_version_id)`. Restaurer met à jour la lettre, ou la recrée avec le même id si elle a été supprimée ; la restauration crée elle-même une nouvelle version. Page : bouton « Historique » sur chaque lettre, section « Lettres supprimées » dans l'administration.
- Limites : `letters_replace` crée un cliché de suppression par lettre puis de nouvelles lettres avec de nouveaux id (l'ancienne lettre se restaure par la corbeille) ; pas de purge automatique des versions ; une version ne conserve pas `letters_meta`.
- Test : `tests/absences/lettres-versions.test.mjs`.
- Import par nom de fichier (migration `202612090002_lettres_sync.sql`, `letters_sync(p_rows, p_source, p_keep_meta)`) : remplace l'« import complet » côté interface. Une lettre au même nom de fichier est mise à jour (id et historique conservés, motif « import par nom de fichier », aucune version si rien ne change), les autres sont ajoutées, rien n'est supprimé. Sans tableur d'index (`p_keep_meta` vrai), seuls texte, médicaments et Word sont mis à jour. `letters_replace` reste en base mais n'est plus appelée par l'interface. Test : `tests/absences/lettres-sync.test.mjs`.
- Mesure sur le projet de test : 1000 lettres avec un Word de 27 Ko = 2,2 s à l'insertion, 28 Mo de versions par import complet de ce type.

## Administrateurs des lettres par clinique (2a) (09.12.2026)
- Migration `202612090003_lettres_administrateurs.sql` (pas encore appliquée). Colonne `profiles.letters_clinics text[]` (jamais modifiable par l'utilisateur, vidée si le rôle n'est plus `cdc` ni `cadre` : `admin_set_role` redéfinie avec une ligne de plus). Attribution par l'admin seul : `admin_set_letters_admin(p_user, p_clinics)` (cliniques lues dans `absence_clinic_settings`, hors Plateforme et Administration) et lecture `admin_letters_admins()`.
- Droits : `letters_my_clinics()` (null = toutes : admin et pharmacien autorisé ; liste ; vide), `letters_can_manage(clinique)` (casse et accents ignorés, lettre sans clinique = administrateur global seulement), `letters_is_admin_any()`. Un CDC ou cadre doit aussi avoir l'outil Lettres.
- Les fonctions de l'étape 1 (`letters_upsert`, `patch`, `delete`, `restore`, `history`, `trash`, `sync`, `letters_log_change`) et la lecture de `letter_versions` contrôlent la clinique ; `letters_sync` refuse tout l'import si une ligne sort des cliniques gérées ; `letters_replace` reste réservée aux administrateurs globaux. Lecture des lettres inchangée.
- Interface : Membres et accès (case « Administrateur des lettres », cliniques, badge « admin des lettres ») ; page Lettres (boutons selon la clinique, zone d'administration pour tout administrateur, sélecteur limité aux cliniques gérées, lot limité aux lettres gérées).
- Tests : `tests/absences/lettres-administrateurs.test.mjs`, `tests/absences/admin-members-ui.mjs`. Non fait : attribution dès la création du membre (Edge Function `member-create`).

## Page de gestion (2b) (09.12.2026)
- Page séparée `app/lettres-gestion.html` (`assets/js/lettres-gestion.js`, `assets/css/lettres-gestion.css`), comme la validation des absences l'est du planning. Réservée à `letters_is_admin_any()` (sinon retour vers `lettres.html`). Liens : « Gérer les lettres » en haut de `lettres.html` et dans sa carte d'administration (tout administrateur, global ou par clinique), « Consulter les lettres » en retour. Pas d'entrée dans `admin-nav.js` : cette barre est celle des pages `/admin/` (admin et direction), alors que les administrateurs des lettres sont aussi des CDC, cadres ou pharmaciens sans accès à ces pages.
- Migration `202612090004_lettres_gestion.sql` (pas encore appliquée) : `letters.updated_at` (déclencheur `letters_touch`, ne change que si le contenu change, reprise depuis la dernière version sans créer de version), colonnes générées `coverage`, `substances`, `brands`, `companies`, `search` (repli d'accents `letters_fold`), index GIN, RPC `letters_list` (page de 200 au plus), `letters_facets` (chaque groupe sans son propre filtre), `letters_ids` (2000 au plus), `letters_integrity` (définer, par clinique pour un administrateur par clinique). Filtre `managed` : limite aux cliniques gérées par l'appelant.
- Base de prise en charge dérivée du texte `code` : `art71a` à `art71d`, `ls_sans_lim`, `ls_sans_code`, `ls_code`, `autre`. Recherche texte par `ilike` sur `search` (pas de `pg_trgm`, non vérifié sur les deux projets) ; au volume actuel un balayage suffit.
- Client : `letter-parse.js` (`isDrugTable` partagée, `art71`), `lettres-actions.js` (actions sur une lettre partagées avec `lettres.js`), lecture de `lettres.js` par pages de 1000, badge « Art. 71x OAMal » réel. Lot : `LettersBulk` sur la sélection (lettres lues par groupes de 50).
- Tests : `lettres-gestion.test.mjs`, `letter-parse.test.mjs`, `lettres-gestion-ui.mjs`.


## Consultation seule, outils dans la gestion (09.12.2026)
`app/lettres.html` ne sert plus qu'à consulter (recherche, filtres, aperçu, copier, Word ; plus de Modifier, Supprimer, Historique ni de zone d'administration ni de ExcelJS, JSZip, mammoth, lettres-bulk) ; l'import tableur et Word, le dépôt d'un Word, l'export de l'index complet et les lettres supprimées sont des sections repliables « Outils d'import » de `app/lettres-gestion.html` (droits par clinique inchangés), le lot par substance restant celui de la sélection.
