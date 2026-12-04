// Menu « Mes outils » de l'en-tête : passer d'un outil à l'autre sans repasser par The Hive.
// Mêmes règles d'affichage que la ruche (auth.js, bloc hive-app) ; les outils non autorisés sont absents. Confort seulement : les droits restent contrôlés par la base.
// TOOLS doit rester en phase avec les alvéoles de fr/app/index.html (garde-fou : tests/absences/tools-menu-ui.mjs).
(function () {
  const nav = document.getElementById("nav");
  const anchor = nav && [...nav.querySelectorAll("a")].find((a) => /^\/(fr\/)?app\/$/.test(a.getAttribute("href") || ""));
  const cfg = window.ONCONIC_CONFIG || {};
  // autoRefreshToken désactivé : le client de la page (même clé de stockage) gère le rafraîchissement, celui-ci ne fait que lire la session.
  const sb = window.__onconicSb || (window.supabase && cfg.supabaseUrl ? (window.__onconicSb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { auth: { autoRefreshToken: false } })) : null);
  if (!anchor || !sb) return;
  // [libellé, href, clé d'outil, rôles, drapeau : "plus" | "private" | ""]
  const TOOLS = [
    ["Espace collaboratif", [
      ["Formation", "/app/formation.html", "formation", "clinician assistant nurse", ""],
      ["Congrès & formations", "/app/congres.html", "congres", "clinician", ""],
      ["Oncoodle", "/app/oncoodle.html", "oncoodle", "clinician assistant nurse", ""],
      ["Absences", "/app/absences.html", "absences", "clinician cadre", ""],
      ["Mon compte", "/fr/app/compte.html", "", "", ""],
      ["Administration", "/admin/membres.html", "", "admin direction", ""]]],
    ["Espace médecins", [
      ["Annuaire pour médecins", "/app/contacts.html", "contacts", "clinician assistant nurse", ""],
      ["Grading CTCAE", "/app/ctcae.html", "", "clinician", ""],
      ["Key trials", "/app/trials.html", "trials", "clinician nurse", ""],
      ["Lettres d'assurance", "/app/lettres.html", "lettres", "clinician assistant", ""],
      ["Limitations LS", "/app/limitations.html", "limitations", "clinician", ""],
      ["Lettres médicales", "/app/lettres-medicales.html", "medletters", "clinician", "plus"]]],
    ["Espace admin", [
      ["Annuaire des prestataires", "/app/annuaire.html", "annuaire", "clinician assistant nurse", ""],
      ["Durée de traitement", "/app/duree.html", "duree", "assistant nurse", ""],
      ["Planning admin", "/app/planning.html", "planning", "clinician assistant nurse", ""],
      ["Comptes temporaires", "/app/temporaires.html", "temporaires", "assistant", "private"]]],
  ];
  window.ONCONIC_TOOLS = TOOLS; // lu par le test de cohérence avec la ruche

  const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };

  async function build() {
    const { data: role, error } = await sb.rpc("current_role_name");
    if (error || !role || role === "member") return;
    const eff = role === "cdc" || role === "cadre" ? "clinician" : role;
    const { data: tools, error: toolsError } = await sb.rpc("my_tools");
    const mine = toolsError ? null : tools || [];
    const plus = mine ? mine.includes("medletters") : role === "admin";
    const has = (list) => role === "admin" || list.includes(eff) || (role === "pharmacist" && (list.includes("clinician") || list.includes("assistant")));
    const allowed = ([, , tool, roles, flag]) => {
      if (flag === "plus" && !plus) return false;
      if (flag === "private" && !(mine && mine.includes(tool))) return false;
      return tool && mine ? mine.includes(tool) : roles === "" || has(roles.split(" "));
    };

    const wrap = el("div", "tm");
    const btn = el("button", "tm-btn", "Mes outils ▾");
    btn.type = "button";
    btn.setAttribute("aria-expanded", "false");
    btn.setAttribute("aria-controls", "tm-panel");
    const panel = el("div", "tm-panel");
    panel.id = "tm-panel";
    panel.hidden = true;
    let count = 0;
    for (const [title, entries] of TOOLS) {
      const ok = entries.filter(allowed);
      if (!ok.length) continue;
      const ul = el("ul", "tm-list");
      ul.setAttribute("aria-label", title);
      panel.append(el("p", "tm-group", title), ul);
      for (const [label, href] of ok) {
        const a = el("a", "", label);
        a.href = href;
        if (location.pathname.replace(/\/$/, "").replace(/\.html$/, "") === href.replace(/\.html$/, "")) a.setAttribute("aria-current", "page");
        const li = el("li");
        li.append(a);
        ul.append(li);
        count++;
      }
    }
    if (!count) return;
    const all = el("a", "tm-all", "Toutes les alvéoles → The Hive");
    all.href = "/fr/app/";
    panel.append(all);
    wrap.append(btn, panel);
    anchor.after(wrap);

    const set = (open, focusBtn) => {
      panel.hidden = !open;
      btn.setAttribute("aria-expanded", String(open));
      if (!open && focusBtn && btn.offsetParent !== null) btn.focus(); // masqué si le hamburger s'est refermé
    };
    btn.addEventListener("click", () => set(panel.hidden));
    btn.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") { e.preventDefault(); set(true); panel.querySelector("a").focus(); }
    });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !panel.hidden) set(false, true); });
    document.addEventListener("click", (e) => { if (!panel.hidden && !wrap.contains(e.target)) set(false); });
    panel.addEventListener("click", (e) => { if (e.target.closest("a")) set(false); });
    const toggle = document.querySelector(".nav-toggle"); // hamburger refermé : le panneau ne reste pas ouvert
    if (toggle) new MutationObserver(() => { if (toggle.getAttribute("aria-expanded") !== "true") set(false); }).observe(toggle, { attributes: true, attributeFilter: ["aria-expanded"] });
  }
  build().catch(() => {}); // sans menu en cas d'échec : l'en-tête reste utilisable
})();
