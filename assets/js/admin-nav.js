// Barre d'onglets commune des pages d'administration (membres, validation des absences, diffusion, calendrier).
(function () {
  const nav = document.getElementById("admin-nav");
  if (!nav) return;
  const TABS = [["Membres", "Membres et accès", "/admin/membres.html"], ["Validation", "Validation des absences", "/admin/circuit-absences.html"], ["Diffusion", "Diffusion et agendas", "/admin/diffusion-absences.html"], ["Calendrier", "Calendrier", "/admin/calendrier.html"]];
  const link = (cls, txt, href) => { const a = document.createElement("a"); a.className = cls; a.textContent = txt; a.href = href; return a; };
  nav.append(link("an-back", "← The Hive", "/fr/app/"));
  for (const [txt, full, href] of TABS) {
    const a = link("an-tab", txt, href);
    a.title = full; a.setAttribute("aria-label", full);
    if (location.pathname === href) a.setAttribute("aria-current", "page");
    nav.append(a);
  }
  // Si la barre déborde (très petit écran), l'onglet courant est centré sans faire défiler la page.
  const cur = nav.querySelector('[aria-current="page"]');
  if (cur) nav.scrollLeft += cur.getBoundingClientRect().left - nav.getBoundingClientRect().left - (nav.clientWidth - cur.offsetWidth) / 2;
})();
