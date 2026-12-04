// Redirection vers la version française en conservant la requête et l'ancre (liens Supabase d'invitation ou de réinitialisation).
// La cible est lue dans l'attribut data-to de la balise script.
location.replace(document.currentScript.dataset.to + location.search + location.hash);
