# Site Onconic : historique et points ouverts

## Livré (PR mergées)
- #15 retrait de l'app d'initiation de traitement (tables `protocols`, `sl_*` laissées en base).
- #16-17 Lettres d'assurance (+ filtre clinique). #18 icône écran d'accueil.
- #19 Congrès ; #21 lot de 8 changements (page d'accueil, The Hive, groupes médecins/secrétariat, bouton retour, Neuro-oncologie, calendrier congrès, page À propos, accueil premier login).
- #22-24 Key trials (fiches, schémas/traitements, courbes digitalisées).
- #25 page d'accueil plus médicale, cercles bleu marine pour les étapes 1-4.

## En attente
- Relire et publier les 14 fiches Key trials.
- Recoller `supabase/templates/invite.html` dans Supabase.
- Noms et rôles des contributeurs pour la section équipe de la page À propos (`#team`).
- Tâche planifiée « Veille congrès Onconic (mensuelle) » (1er de chaque mois, 7h37 Zurich, fenêtre de 18 mois, créée le 01.11.2026) ; l'ancienne tâche trimestrielle est désactivée. Le connecteur Supabase ne peut pas être attaché par Claude : à ajouter dans l'interface des tâches planifiées, sinon la tâche ne rend qu'une requête SQL à coller.
- Lettres Word à corriger puis redéposer : titre de la lettre atezolizumab 1L ; Tafinlar® au lieu de Mekinist® dans dabrafenib-trametinib.
- Proposés non retenus pour l'instant : 2FA admin, page d'administration des membres.

## Menu « Mes outils » (04.12.2026)
- En-tête de toutes les pages connectées sauf la ruche et la page de compte anglaise `app/account.html` : `assets/js/tools-menu.js` et `assets/css/tools-menu.css`, bouton de divulgation sous « The Hive » (accordéon dans le menu hamburger sur téléphone).
- Entrées : constante `TOOLS` du script, recopiée des alvéoles de `fr/app/index.html`. Droits calculés comme la ruche (`current_role_name`, `my_tools`, repli sur les rôles) ; les outils non autorisés sont absents, pas grisés ; rôle `member` ou lecture en échec : pas de menu. La base reste la référence.
- Garde-fou : `tests/absences/tools-menu-ui.mjs` lit la ruche et vérifie adresses, clés d'outil, rôles et drapeaux.
- Limite : deux listes à tenir en phase (ruche et `TOOLS`) ; toute nouvelle alvéole s'ajoute aux deux.

## Dialogues de confirmation (04.12.2026)
- `assets/js/dialog.js` et `assets/css/dialog.css` : `OnconicDialog.confirm(message, { title, confirmLabel, cancelLabel, danger })` (promesse de booléen) et `OnconicDialog.alert(message, { title })`. Élément `<dialog>` natif en modal, un seul à la fois (file d'attente), message en texte brut, Échap et clic sur le fond annulent, focus initial sur Annuler si `danger`.
- Usage : `if (!(await OnconicDialog.confirm(msg, { confirmLabel: "Supprimer", danger: true }))) return;` dans un gestionnaire `async`. Erreurs serveur : `OnconicDialog.alert(error.message, { title: "Action impossible" })`. Toute page qui charge un script de l'application charge `dialog.js` (et `dialog.css`) avant lui.
- Garde-fou : `tests/absences/no-native-dialogs.test.mjs` échoue si `assets/js/` contient un `confirm(`, `alert(` ou `prompt(` natif, ou si une page charge un script converti sans `dialog.js` avant. Composant testé par `tests/absences/dialog-ui.mjs` (Playwright).
- Repli : sans `HTMLDialogElement` (Safari avant 15.4), `dialog.js` appelle `window.confirm` / `window.alert`, seul endroit du dépôt où ils subsistent.

## Français par défaut (04.12.2026)
- FR par défaut depuis le 04.12.2026 : `/` redirige vers `/fr/` (`assets/js/to-fr.js`, cible dans `data-to`, requête et ancre conservées, plus meta refresh et lien de secours), accueil EN à `/en/`, `/app/` et `/app/account.html` redirigent vers `/fr/app/` et `/fr/app/compte.html`. Les pages EN publiques gardent leur adresse (liens e-mail) ; leur logo et « Home » pointent vers `/en/`. `hreflang` fr, en et x-default sur les pages publiques.
- Les outils `/app/<outil>.html` restent. Garde-fou : `tests/absences/fr-defaut-ui.mjs`.
