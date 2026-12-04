// Barre d'onglets commune des pages d'administration (membres, validation des absences, diffusion, calendrier).
(function () {
  const nav = document.getElementById("admin-nav");
  if (!nav) return;
  const TABS = [["Membres et accès", "/admin/membres.html"], ["Validation des absences", "/admin/circuit-absences.html"], ["Diffusion et agendas", "/admin/diffusion-absences.html"], ["Calendrier", "/admin/calendrier.html"]];
  const link = (cls, txt, href) => { const a = document.createElement("a"); a.className = cls; a.textContent = txt; a.href = href; return a; };
  nav.append(link("an-back", "← The Hive", "/fr/app/"));
  for (const [txt, href] of TABS) {
    const a = link("an-tab", txt, href);
    if (location.pathname === href) a.setAttribute("aria-current", "page");
    nav.append(a);
  }
})();
