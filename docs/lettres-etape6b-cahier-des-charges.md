# Lettres d'assurance : étape 6b, favoris, récentes et signalement d'un problème

**État : à réaliser (rédigé le 10.12.2026).** 6a (« Compléter la lettre ») est en production (PR 158, sans SQL). Dernière migration en production : `202612090008`. 6b ajoute **une migration** : `supabase/migrations/202612090010_lettres_usage.sql` (le numéro `0009` reste réservé à 5c, non lancée). Destiné à l'agent `developpeur`. Complète la section 3 de `lettres-etape6-cahier-des-charges.md`, qui reste la référence générale ; en cas de contradiction, ce document prévaut.

## 0. Objectif

1. **Favoris** : étoile sur chaque lettre, filtre « Mes favoris ».
2. **Récentes** : les 8 dernières lettres ouvertes ou copiées par l'utilisateur.
3. **Signaler un problème** : un médecin signale une erreur (firme, posologie, texte périmé) sans pouvoir modifier ; le signalement apparaît chez les administrateurs de la clinique de la lettre, qui le traitent.

Hors périmètre : courriel ou notification poussée, statistiques d'usage par lettre pour les administrateurs, partage de favoris entre utilisateurs, dossiers de favoris, pièces jointes aux signalements, modification d'une lettre par le déclarant, lien avec les Lettres médicales.

## 1. Contexte technique à respecter

- Site statique JavaScript, CSP stricte inchangée, aucune dépendance ni CDN nouveau. `el()` et `textContent`, jamais `innerHTML` avec une donnée. Pas de style en ligne. `OnconicDialog` pour confirmations et saisies simples (jamais `alert/confirm/prompt` natifs : garde-fou `no-native-dialogs.test.mjs`).
- **Jamais de données patients.** Le motif d'un signalement est du texte libre : le formulaire affiche en permanence « Ne saisissez aucune donnée patient. », le motif est limité à 500 caractères, jamais copié ailleurs que dans `letter_reports`, jamais affiché hors déclarant et administrateurs concernés, jamais journalisé.
- Droits d'accès à l'outil : `public.has_tool('lettres')` (comme la politique de lecture de `letters`). Administrateur global : `is_app_admin('lettres')`. Cliniques gérées : `letters_my_clinics()` (null = toutes), `letters_can_manage(clinique)`, `letters_assert_manage(clinique)` (non appelable directement, à utiliser dans les RPC), `letters_is_admin_any()`, `letters_clinic_key()` pour comparer les cliniques (accents, casse).
- Conventions SQL de 0008 à reprendre telles quelles : fonctions `set search_path = public, pg_temp`, `security definer` pour les écritures, `revoke execute ... from public, anon` puis `grant execute ... to authenticated`, `(select fonction())` dans les politiques RLS (avis `auth_rls_initplan`), migration transactionnelle (`begin; ... commit;`), réexécutable (`create ... if not exists`, `create or replace`, politiques supprimées puis recréées, ou `do $$` comme en 0008). **Ne jamais modifier 0001 à 0008.**
- `letters.id` est `bigint`. **Attention : `letters_replace` (réimport complet) fait `delete from public.letters` puis réinsère : les identifiants changent et le `on delete cascade` effacerait favoris, récentes et signalements.** Comportement accepté (réimport complet = repartir de zéro, rare, réservé à l'administrateur global) ; à documenter dans `memory/projects/lettres-assurance.md`. Les lots (`letters_batch_*`, suppression en lot) conservent les identifiants des lettres non supprimées. Les signalements ouverts d'une lettre supprimée disparaissent avec elle (voulu).
- Les étoiles, récentes et signalements **ne passent ni par `letter_versions` ni par le déclencheur `letters_snapshot`**, et ne modifient aucune colonne de `letters` (une modification déclencherait une version et `updated_at`).
- Données de test fictives uniquement.

---

## 2. Base de données : `202612090010_lettres_usage.sql`

### 2.1 Favoris : `letter_favorites`
```
user_id uuid not null references auth.users(id) on delete cascade,
letter_id bigint not null references public.letters(id) on delete cascade,
created_at timestamptz not null default now(),
primary key (user_id, letter_id)
```
RLS activée, trois politiques pour `authenticated` seulement : `select`, `insert`, `delete`, chacune avec `user_id = (select auth.uid())`. Pas de politique `update`. L'insertion exige aussi `(select public.has_tool('lettres'))`. Index implicite sur la clé primaire ; ajouter un index sur `letter_id` (suppression en cascade). Aucun droit pour `anon` (`revoke all ... from anon, public`). Les favoris sont lus et écrits **directement par PostgREST** (pas de RPC) : l'étoile est un `insert` ou `delete` simple ; une lettre non visible (brouillon, archivée, hors clinique) ne peut pas être mise en favori de fait, car la clé étrangère passe par la visibilité de `letters` seulement pour la lecture ; pour l'insertion, ajouter dans la politique `with check` : `exists (select 1 from public.letters l where l.id = letter_id)` (la politique de lecture de `letters` s'applique à l'utilisateur, donc une lettre invisible est refusée).

### 2.2 Récentes : `letter_recents`
```
user_id uuid not null references auth.users(id) on delete cascade,
letter_id bigint not null references public.letters(id) on delete cascade,
last_at timestamptz not null default now(),
primary key (user_id, letter_id)
```
RLS activée ; **lecture seule directe** pour l'utilisateur (`select` avec `user_id = (select auth.uid())`) ; aucune politique d'écriture. Écriture par RPC `letters_touch(p_letter_id bigint) returns void`, `security definer` : exige `auth.uid()` non nul et `has_tool('lettres')`, vérifie que la lettre existe **et est visible pour l'appelant** (même condition que la politique de lecture : lettre `active`, ou clinique gérée, ou administrateur global ; sinon retour silencieux sans erreur), fait l'upsert (`on conflict do update set last_at = now()`), puis supprime les lignes de l'utilisateur au-delà des 8 plus récentes (`order by last_at desc, letter_id`). Index sur `(user_id, last_at desc)`. Aucune autre donnée stockée.

### 2.3 Signalements : `letter_reports`
```
id bigint generated always as identity primary key,
letter_id bigint not null references public.letters(id) on delete cascade,
reporter uuid not null references auth.users(id) on delete cascade,
reason text not null check (char_length(reason) between 3 and 500),
created_at timestamptz not null default now(),
handled_at timestamptz,
handled_by uuid references auth.users(id) on delete set null,
handled_note text check (handled_note is null or char_length(handled_note) <= 500)
```
Index : `(letter_id) where handled_at is null`, `(reporter)`, `(handled_by)` (avis des advisors sur les clés étrangères non indexées, cf. `letters_reviewed_by_fkey` signalée en 5b).

RLS activée, **aucune politique d'écriture** (écriture par RPC seulement). Politique `select` pour `authenticated` : `reporter = (select auth.uid())` **ou** administrateur concerné : `(select public.letters_can_manage((select l.clinic from public.letters l where l.id = letter_id)))` (une sous-requête sur `letters` ; vérifier le coût et le plan, sinon passer par la RPC de liste uniquement et ne laisser que le déclarant lire en direct). Si l'administrateur global (`letters_can_manage` renvoie vrai) : voit tout.

RPC (toutes `security definer`, droits comme en 0008) :
- `letters_report(p_letter_id bigint, p_reason text) returns bigint` : `has_tool('lettres')` exigé ; lettre **visible et active** (sinon exception `22023` « lettre introuvable ou non active ») ; motif nettoyé (`btrim`, espaces multiples réduits), longueur 3 à 500 sinon `22023` ; **limite de 5 signalements ouverts par utilisateur et par lettre** (exception `54000`, message clair) et **30 signalements par utilisateur par 24 h** (anti-abus ; `54000`). Renvoie l'identifiant.
- `letters_report_list(p_only_open boolean default true, p_limit int default 200) returns jsonb` : administrateurs seulement (`letters_is_admin_any()`, sinon `42501`) ; renvoie, pour les lettres des cliniques gérées (ou toutes pour l'administrateur global), un tableau trié du plus ancien ouvert au plus récent : `id, letter_id, title, clinic, reason, created_at, reporter_name` (nom via la même fonction que l'historique des versions, `public.member_name(...)`), `handled_at, handled_by_name, handled_note`. `p_limit` borné de 1 à 500. Jamais d'adresse courriel.
- `letters_report_handle(p_id bigint, p_note text default null) returns void` : administrateur de la clinique de la lettre (`letters_assert_manage`), pose `handled_at = now()`, `handled_by = auth.uid()`, `handled_note` (nettoyée, ≤ 500) ; idempotent (un signalement déjà traité reste inchangé, pas d'erreur).
- `letters_report_mine(p_letter_id bigint default null) returns jsonb` : le déclarant voit l'état de **ses** signalements (ouvert, traité avec la note), pour la lettre demandée ou toutes (limite 50). Permet d'afficher « votre signalement a été traité ».
- `letters_reports_count() returns int` : nombre de signalements ouverts dans les cliniques gérées ; `0` pour un non-administrateur (jamais d'exception, utilisée par la tuile de The Hive). Ne **pas** modifier `letters_review_overview` ni 0008.

Toutes les fonctions : `revoke execute ... from public, anon`, `grant execute ... to authenticated`. `letters_touch` et les cinq fonctions ci-dessus doivent apparaître dans le contrôle final de la migration.

### 2.4 Intégrité et nettoyage
- Aucune tâche cron. Les signalements traités restent (historique) ; un administrateur global peut les supprimer ? **Non** : pas de suppression dans 6b.
- `letters_integrity()` (0008) n'est pas modifiée.

---

## 3. Interface

### 3.1 Page de consultation (`lettres.js`, `lettres-actions.js`, `app/lettres.html`)
- **Étoile** sur chaque ligne de lettre et dans le panneau de détail : bouton `type="button"` avec `aria-pressed` et libellé accessible (« Ajouter aux favoris » / « Retirer des favoris ») ; mise à jour optimiste, annulée avec message discret en cas d'erreur. Un seul chargement des favoris (liste d'identifiants) à l'ouverture de la page.
- **Section « Mes lettres »** repliable en tête de la page (repliée par défaut si vide ; aucun stockage navigateur, l’état d’ouverture revient à la valeur par défaut) : favoris puis récentes (8), chacune cliquable comme dans la liste ; lettre devenue invisible (archivée, brouillon) simplement absente.
- **Filtre « Mes favoris »** dans la barre de filtres, combinable avec les autres filtres ; compteur correct.
- `letters_touch` appelé à l'ouverture du détail d'une lettre et à la copie ou au téléchargement ; **toujours en silence** : une erreur ou une migration absente ne doit jamais perturber la consultation (aucun message, aucune exception non rattrapée). Ne pas appeler plus d'une fois par lettre et par minute côté client (anti-rafale).
- **Bouton « Signaler un problème »** dans le panneau de détail : ouvre une boîte avec un champ texte (500 caractères, compteur), la mention « Ne saisissez aucune donnée patient. », `autocomplete="off"`, boutons Envoyer et Annuler. Après envoi : message « Merci, l'équipe a été prévenue » et, dans le panneau, indication discrète « Vous avez 1 signalement ouvert sur cette lettre » (via `letters_report_mine`) ; si traité : « Signalement traité » avec la note de l'administrateur. Erreur `54000` : message clair de limite.
- Si la migration est absente (`42883`, `42P01`, `PGRST202`, `PGRST205`) : étoile, section, signalement masqués, rien d'autre ne change ; aucune erreur visible.

### 3.2 Page de gestion (`lettres-gestion.js`, `lettre-review.js`, `app/lettres-gestion.html`)
- Dans la section de révision de 5b, **nouvelle rubrique « Signalements (N) »** (N = ouverts) : liste avec titre, clinique, motif (texte seul), déclarant, date ; boutons « Ouvrir la lettre » (ouvre le panneau de la lettre), « Traité » (boîte avec note facultative de 500 caractères max). Bascule « Voir aussi les traités ». Visible aux administrateurs seulement ; un administrateur de clinique ne voit que ses cliniques.
- **Tuile « Lettres d'assurance » de The Hive** (`auth.js`, bloc existant « N à réviser ») : ajouter « · N signalements » aux administrateurs seulement, via `letters_reports_count()` ; aucun appel pour les autres rôles, silence si la fonction est absente.
- Aucun changement du flux de versions, lots, statuts, alertes de 5b.

### 3.3 Mémoire et documentation
Section « 6b » dans `memory/projects/lettres-assurance.md` : tables, fonctions, comportement après réimport complet, limites acceptées.

---

## 4. Tests

### 4.1 PGlite (`tests/absences/lettres-usage.test.mjs`, deux exécutions de la migration d'affilée)
- **Favoris** : un utilisateur ne lit, n'insère ni ne supprime les favoris d'un autre ; insertion refusée sur une lettre invisible (brouillon, archivée hors de ses cliniques) ; `anon` sans accès ; suppression d'une lettre efface ses favoris ; pas de `update`.
- **Récentes** : `letters_touch` crée puis met à jour (pas de doublon), conserve 8 lignes au plus par utilisateur en supprimant les plus anciennes, ignore silencieusement une lettre invisible, refuse `anon`, n'écrit rien chez un autre utilisateur ; écriture directe impossible.
- **Signalements** : `letters_report` refuse lettre non active, inexistante, motif de 2 ou 501 caractères, sixième signalement ouvert sur la même lettre, trente-et-unième en 24 h ; accepte un motif normal et le nettoie ; `anon` refusé. Lecture directe : le déclarant voit les siens, pas ceux d'un autre médecin ; un administrateur de la clinique A voit ceux de A et pas ceux de B ; l'administrateur global voit tout. `letters_report_list` : refusé à un médecin (`42501`), filtre par clinique, ordre, borne de `p_limit`, aucun courriel dans le résultat. `letters_report_handle` : refusé à un médecin et à un administrateur d'une autre clinique, idempotent, note tronquée refusée au-delà de 500. `letters_report_mine` : seulement ses propres lignes. `letters_reports_count` : 0 pour un médecin, bon nombre par clinique.
- **Versionnement** : aucune ligne ajoutée à `letter_versions` par favoris, récentes ou signalements ; `letters.updated_at` inchangé.
- **Droits de fonction** : `anon` ne peut exécuter aucune des six fonctions ; `authenticated` oui ; politiques présentes ; migration réexécutable sans erreur.

### 4.2 Interface (`tests/absences/lettres-usage-ui.mjs`, navigateur simulé comme `lettres-statuts-ui.mjs`)
Étoile (`aria-pressed`, annulation en cas d'erreur), filtre « Mes favoris », section « Mes lettres », appel silencieux de `letters_touch` (aucune erreur visible même si la fonction échoue ou est absente), formulaire de signalement (avertissement visible, compteur, erreur de limite, état « ouvert » puis « traité »), rubrique d'administration (liste, « Traité » avec note, filtre traités), tuile de The Hive (nombre pour un administrateur, absent pour un médecin), **migration absente : tout masqué, aucune erreur**, aucun `localStorage`/`sessionStorage` écrit.

### 4.3 Non-régression
Suite complète (455 tests avec `NODE_PATH=/opt/node-tools/node_modules`, 0 échec ; sans `NODE_PATH`, aucun échec), `lettres-gestion-ui`, `lettres-statuts-ui`, `lettres-completer-ui`, `no-native-dialogs.test.mjs`. Rapporter les totaux.

---

## 5. Critères d'acceptation
1. Un médecin met une lettre en favori, la retrouve dans « Mes lettres » et par le filtre, et voit ses 8 dernières lettres ouvertes.
2. Un signalement atteint les administrateurs de la bonne clinique et seulement eux ; l'administrateur d'une autre clinique ne le voit ni en liste ni par l'API directe ; le déclarant voit l'état de ses propres signalements.
3. Un médecin ne peut ni lire ni écrire les favoris, récentes ou signalements d'un autre.
4. Aucun effet sur les versions, lots, statuts et alertes de 5b ; aucune donnée saisie hors `letter_reports`.
5. Sans la migration, la page de consultation fonctionne comme avant, sans message d'erreur.

## 6. Mise en service
1. Le développeur commite sans pousser. La session chef rejoue les tests, pousse, ouvre la PR, lance `relecteur-code` et `relecteur-securite`.
2. Migration appliquée d'abord au **projet de test** `uubowlcyekbgmizrlyxb` (taille < 25 Ko attendue, un seul lot ; sinon lots de 22 Ko), requête de contrôle (tables, six fonctions, politiques, droits `anon`) et advisors.
3. Validation de Nicolas sur l'aperçu Cloudflare de la PR.
4. **Production `icqrobnqvidusajburcu` : seulement après le feu vert explicite de Nicolas pour `202612090010`** et une sauvegarde du jour (nocturne réussie ce jour-là, sinon lancement manuel du workflow « Sauvegarde nocturne »). Migration appliquée **avant** la fusion, requête de contrôle, advisors, fusion, mise à jour de `CLAUDE.md` (dernière migration en production) et de `memory/projects/lettres-assurance.md`.

## 7. Décisions déjà prises et points à confirmer

Reprises : HTML source de la lettre ; alertes dans l'application seulement ; un administrateur de clinique n'agit que sur ses cliniques ; jamais de donnée patient ; pas de stockage navigateur.

À confirmer par Nicolas :
1. **Destinataires des signalements** : administrateurs de la clinique de la lettre et administrateur global, pas la direction (recommandation). Une lettre sans clinique n'est vue que de l'administrateur global.
2. **Réimport complet** : efface favoris, récentes et signalements (comportement accepté, rare). Alternative : conserver par `file` (nom du fichier Word) ; plus lourd, non recommandé.
3. **Limites anti-abus** : 5 signalements ouverts par lettre et par utilisateur, 30 par 24 h. À ajuster si trop strict.
4. **Pas de notification** : les administrateurs voient les signalements dans la page de gestion et sur la tuile de The Hive. Un courriel de synthèse hebdomadaire peut venir plus tard (Edge Function existante `notify-*`).
