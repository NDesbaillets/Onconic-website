# Lettres d'assurance : étape 6, utilisation par les médecins (compléter, favoris, signaler)

**État : à réaliser (rédigé le 10.12.2026).** Les étapes 1 à 5b sont en production (dernière migration : `202612090008`). 5c (blocs de texte partagés, `202612090009`) reste spécifiée dans `lettres-etape5-cahier-des-charges.md`, non lancée. Destiné à l'agent `developpeur`.

**Hypothèse de périmètre à valider par Nicolas.** « Étape 6 » n'avait pas été définie. Les étapes 1 à 5 ont outillé les administrateurs ; l'étape 6 outille les médecins qui utilisent les lettres tous les jours. Si une autre direction est préférée (alertes par courriel, lien avec Limitations LS, intégration aux Lettres médicales), seule la section 0 change.

## 0. Découpage et ordre

| Sous-étape | Contenu | Migration |
|---|---|---|
| **6a** | « Compléter la lettre » : saisie des zones `[...]` dans le navigateur, copie et Word remplis. Aucun SQL | aucune |
| **6b** | Favoris et lettres récentes par utilisateur ; signalement d'un problème dans une lettre | `202612090010_lettres_usage.sql` |

6a d'abord (valeur immédiate, sans SQL, donc sans risque de production). 6b ensuite, une PR chacune. Une sous-étape à la fois.

Hors périmètre : stockage de quoi que ce soit saisi dans le formulaire, courriels, PDF, signature électronique, modèles, lien avec les Lettres médicales, statistiques d'usage par lettre pour les administrateurs.

## 1. Contexte technique à respecter

- Site statique JavaScript, CSP stricte inchangée, **aucune dépendance ni CDN nouveau**. `el()` et `textContent`, jamais `innerHTML` avec une donnée, sauf `LetterParse.sanitize`. Pas de style en ligne.
- Réutiliser : `LettersActions` (`copy`, téléchargement du Word), `LetterDocx` (régénération du Word, 5a), `LetterParse.sanitize`, `OnconicDialog`, la fonction pure `brackets()` de `lettres-editeur.js` (à déplacer dans un module partagé, par exemple `letter-parse.js`, sans changer son comportement ni ses tests).
- **Règle de sécurité absolue : jamais de données patients.** Ce qu'un médecin tape dans le formulaire de 6a (nom, date de naissance, numéro d'assuré, diagnostic) reste **en mémoire de la page** : aucun envoi réseau, aucun `localStorage`/`sessionStorage`/IndexedDB/cookie, aucun journal console, pas de remplissage automatique par le navigateur (`autocomplete="off"` sur chaque champ), rien dans l'URL. Fermer ou recharger la page efface tout. Un test doit l'établir (voir 6a.5).
- Droits : médecins avec accès Lettres seulement ; lecture limitée aux lettres actives (politique existante de 5b).
- Migration (6b) : numérotée, transactionnelle, réexécutable, testée deux fois en PGlite, appliquée d'abord au projet de test. Ne jamais modifier 0001 à 0008.

---

## 2. Sous-étape 6a : compléter la lettre

### 2.1 Objectif
Aujourd'hui le médecin copie la lettre puis remplace à la main les zones entre crochets. 6a ajoute, sur la page de consultation, un bouton **« Compléter »** qui présente un champ par zone et produit une lettre remplie (copie ou Word).

### 2.2 Détection des zones
- Zone = `[texte]` sur une seule ligne, dans le texte visible (hors attributs), comme `brackets()` (regex `\[[^\]\n]+\]`). Zones identiques fusionnées en un seul champ (une valeur remplit toutes ses occurrences).
- Le libellé du champ est le texte entre crochets (« Nom du patient », « date »). Ordre d'apparition dans la lettre.
- Aucune zone : le bouton n'apparaît pas.
- Les crochets d'un tableau de médicaments sont traités comme les autres.

### 2.3 Interface
- Bouton « Compléter » dans la rangée d'actions de la consultation, à côté de « Copier la lettre ». Ouvre une boîte (`OnconicDialog`) en deux colonnes : formulaire à gauche, aperçu de la lettre à droite, mis à jour à la frappe.
- Un champ texte par zone, `autocomplete="off"`, `spellcheck="false"`. Champ vide : la zone reste affichée telle quelle (crochets visibles) dans l'aperçu, en surbrillance ; le nombre de zones restantes est affiché (« 3 zones à compléter »).
- Boutons : **Copier la lettre remplie** (même mécanisme HTML + texte brut que `copy`), **Télécharger le Word rempli**, Fermer. Si des zones restent vides : confirmation explicite avant copie ou téléchargement (« 2 zones restent vides »), sans bloquer.
- Avertissement visible en bas de la boîte : « Ce que vous saisissez reste dans cette fenêtre et n'est ni enregistré ni envoyé. »
- Fermer la boîte vide les champs et les variables.

### 2.4 Substitution
- Fonction pure `fillBrackets(html, valeurs)` : remplace chaque zone par la valeur saisie, **échappée** (texte, jamais du HTML), via parcours du DOM d'un fragment parsé et remplacement dans les nœuds texte. Pas de remplacement dans les attributs ni dans les balises. Valeur vide : zone conservée.
- Le résultat passe par `LetterParse.sanitize` avant copie.
- Word rempli : générer avec `LetterDocx` (5a) à partir du HTML rempli et du Word d'origine de la lettre s'il existe, comme pour « Télécharger le Word » après régénération. Si le Word d'origine est absent ou illisible, modèle minimal de 5a. Nom du fichier : celui de la lettre (jamais d'élément saisi par le médecin, donc aucun nom de patient dans le nom de fichier).
- Aucun appel RPC, aucune écriture : 6a ne modifie ni la lettre ni sa version.

### 2.5 Tests
Node, sans réseau ni navigateur réel pour la logique ; navigateur simulé (comme `lettres-word-ui.mjs`) pour l'interface.
- `brackets` : zones simples, doublons, crochets sur deux lignes ignorés, crochets dans un tableau, texte sans zone.
- `fillBrackets` : valeur normale ; valeur contenant `<script>`, `&`, `"` (échappée, aucun élément créé) ; valeur contenant `[autre]` (non re-substituée) ; doublons remplis ensemble ; valeur vide ; zone dans un attribut non touchée.
- Word rempli : le `document.xml` contient la valeur, ne contient plus la zone remplie, et la valeur est échappée en XML (`&`, `<`).
- **Confidentialité** : pendant tout un scénario (ouverture, saisie, copie, téléchargement, fermeture), aucun `fetch`/`XMLHttpRequest`/`sendBeacon` n'est appelé, `localStorage` et `sessionStorage` restent vides, `document.cookie` inchangé, l'URL inchangée ; après fermeture, plus aucun champ ni valeur dans le DOM.
- Interface : bouton absent sans zone ; compteur de zones restantes ; confirmation si zones vides ; l'aperçu suit la frappe.
- Suite existante (432 tests) inchangée, résultat à rapporter.

### 2.6 Critères d'acceptation
- Une lettre à 5 zones se remplit, se copie et se télécharge en Word sans quitter la page.
- Aucune donnée saisie n'apparaît dans le réseau, le stockage du navigateur ni l'historique des versions.
- Aucune migration, aucun changement de droits.

---

## 3. Sous-étape 6b : favoris, récents, signalement

### 3.1 Objectif
1. **Favoris** : étoile sur chaque lettre, filtre « Mes favoris ».
2. **Récentes** : les 8 dernières lettres ouvertes ou copiées par l'utilisateur, en tête de la page.
3. **Signaler un problème** : le médecin signale une erreur (firme, posologie, texte périmé) sans pouvoir modifier ; le signalement apparaît chez les administrateurs concernés.

### 3.2 Base de données (`202612090010_lettres_usage.sql`)
- `letter_favorites(user_id uuid, letter_id <type de letters.id>, created_at timestamptz default now(), primary key (user_id, letter_id))`, `on delete cascade` des deux côtés. RLS : un utilisateur lit, insère et supprime **ses** lignes seulement (`user_id = auth.uid()`) ; aucune mise à jour.
- `letter_recents(user_id, letter_id, last_at timestamptz, primary key (user_id, letter_id))`, mêmes règles ; écriture par RPC `letters_touch(p_letter_id)` (upsert, puis suppression au-delà des 8 plus récentes de l'utilisateur). Aucune donnée autre que l'identifiant de la lettre et l'horodatage.
- `letter_reports(id bigint identity, letter_id, reporter uuid, reason text check (char_length between 3 and 500), created_at, handled_at, handled_by, handled_note)`. RLS : le déclarant lit les siens ; les administrateurs lisent ceux de leurs cliniques (`letters_assert_manage` sur la clinique de la lettre ; administrateur global : tous). Écriture uniquement par RPC :
  - `letters_report(p_letter_id, p_reason)` : médecin ayant accès Lettres, lettre **active**, limite de 5 signalements ouverts par utilisateur et par lettre, texte nettoyé (espaces, longueur). **Le formulaire interdit par un avertissement toute donnée patient ; le texte n'est jamais affiché hors administrateurs et déclarant.**
  - `letters_report_handle(p_id, p_note)` : administrateur concerné, pose `handled_at/by/note`.
  - `letters_report_list(p_only_open boolean)` : administrateurs, lettres de leurs cliniques.
- `letters_review_overview` (5b) n'est pas modifiée : le nombre de signalements ouverts est ajouté dans une **nouvelle** fonction `letters_reports_count()` pour ne pas toucher à 0008.
- `grant execute` aux seuls `authenticated`, `revoke` à `public` et `anon` ; fonctions `security definer`, `set search_path = ''` ou équivalent déjà utilisé dans 0008, qualifiées par schéma.
- Les étoiles et récents ne passent **pas** par `letter_versions` ni par le déclencheur de versionnement ; aucune modification de la table `letters`.

### 3.3 Interface
- Consultation : étoile (accessible au clavier, `aria-pressed`) ; section « Mes lettres » (favoris puis récentes) repliable en tête ; bouton « Signaler un problème » ouvrant un champ texte court avec la mention « Ne saisissez aucune donnée patient. ».
- Appel de `letters_touch` à l'ouverture d'une lettre ou à la copie, en silence (une erreur n'interrompt jamais la consultation).
- Page de gestion : bandeau ou filtre « Signalements ouverts (N) » dans la section de révision de 5b, liste avec lettre, motif, date, bouton « Traité » avec note. Tuile de The Hive : « N à réviser » existante, plus « N signalements » pour les administrateurs seulement.
- Si la migration est absente (42883/42P01) : fonctionnalités masquées, message clair, jamais d'erreur bloquante.

### 3.4 Tests
PGlite (deux exécutions successives de la migration) :
- RLS : un médecin ne lit ni n'écrit les favoris, récents ou signalements d'un autre ; `anon` aucun accès ; un administrateur de clinique voit les signalements de ses cliniques seulement ; un médecin ne peut pas signaler une lettre non active ; limite de 5 ; `letters_touch` ne conserve que 8 lettres ; suppression d'une lettre supprime ses favoris et récents ; `letters_report_handle` refusé à un médecin ; les fonctions ne sont pas exécutables par `anon`.
- Interface : étoile, filtre, récents, formulaire de signalement, avertissement, section administrateur.
- Non-régression : suite 5a et 5b complète.

### 3.5 Critères d'acceptation
- Un médecin retrouve ses lettres habituelles en un clic.
- Un signalement atteint l'administrateur de la bonne clinique et seulement lui ; un administrateur d'une autre clinique ne le voit pas.
- Aucun changement de comportement des versions, lots, statuts ou alertes de 5b.

---

## 4. Mise en service

- 6a : PR, relectures `relecteur-code` et `relecteur-securite`, aperçu Cloudflare validé par Nicolas, fusion. Pas de SQL.
- 6b : projet de test d'abord (contrôle + advisors), validation sur l'aperçu, puis **feu vert explicite de Nicolas pour `202612090010`** et sauvegarde du jour, application en production **avant** la fusion, contrôle, mise à jour de `CLAUDE.md` (dernière migration en production) et de `memory/projects/lettres-assurance.md`.

## 5. Décisions déjà prises (rappel) et points à confirmer

Déjà prises : HTML source de la lettre, Word en export ; pas de validation à deux ; alertes dans l'application seulement ; un administrateur par clinique n'agit que sur ses cliniques ; jamais de donnée patient.

À confirmer par Nicolas :
1. Périmètre de l'étape 6 (hypothèse en tête de document).
2. Le Word rempli est-il utile dès 6a, ou la copie suffit-elle ? (Recommandation : garder le Word, le coût est faible grâce à 5a.)
3. Les signalements doivent-ils aussi aller à la direction ? (Recommandation : non, les administrateurs de la clinique de la lettre, plus l'administrateur global.)
