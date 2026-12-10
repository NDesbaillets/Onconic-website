// Lettres d'assurance : « Compléter la lettre » (étape 6a). Un champ par zone « [...] », aperçu à la frappe, copie et Word remplis.
// CONFIDENTIALITÉ : ce que le médecin saisit (nom, date de naissance, numéro d'assuré...) reste en mémoire de cette fenêtre. Aucun envoi, aucun
// stockage (ni localStorage, sessionStorage, cookie ni IndexedDB), aucun journal, rien dans l'URL, autocomplete="off". La fermeture efface tout.
(function () {
  const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
  const left = (n) => (n === 0 ? "Toutes les zones sont complétées." : `${n} zone${n > 1 ? "s" : ""} à compléter`);

  // Surligne les zones encore vides de l'aperçu (nœuds texte seulement)
  function mark(root, empty) {
    const w = document.createTreeWalker(root, 4), nodes = [];
    while (w.nextNode()) nodes.push(w.currentNode);
    for (const n of nodes) {
      const parts = n.nodeValue.split(/(\[[^\]\n]+\])/);
      if (parts.length > 1) n.replaceWith(...parts.map((s) => (empty.has(s) ? el("mark", "lc-zone", s) : s)));
    }
  }

  // o : { html, copy(html, bouton) (async), word(html) (async, ou null) }
  function open(o) {
    const P = window.LetterParse;
    const zones = P.textZones(o.html);
    const cut = P.brackets(o.html).filter((z) => !zones.includes(z)).length;   // zones coupées par une balise : non remplissables ici
    if (!zones.length) return;
    let values = Object.create(null);
    const opener = document.activeElement;
    const d = el("dialog", "oc-dialog lc-dialog");
    d.setAttribute("aria-labelledby", "lc-title");
    const box = el("div", "oc-dialog-box");
    const h = el("h2", null, "Compléter la lettre"); h.id = "lc-title";
    const form = el("form", "lc-form");
    form.setAttribute("autocomplete", "off");
    form.addEventListener("submit", (e) => e.preventDefault());
    const inputs = zones.map((z, i) => {
      const lab = el("label", null, z.slice(1, -1));
      const inp = el("input"); inp.type = "text"; inp.id = "lc-f" + i;
      inp.setAttribute("autocomplete", "off"); inp.spellcheck = false; inp.setAttribute("autocapitalize", "off");
      inp.addEventListener("input", () => { values[z] = inp.value; refresh(); });
      lab.append(inp); form.append(lab);
      return inp;
    });
    const count = el("p", "lc-count"); count.setAttribute("role", "status"); count.setAttribute("aria-live", "polite");
    const left_ = el("div", "lc-left"); left_.append(form, count);
    const preview = el("div", "lt-letter lc-preview"); preview.tabIndex = 0; preview.setAttribute("role", "region"); preview.setAttribute("aria-label", "Aperçu de la lettre remplie");
    const grid = el("div", "lc-grid"); grid.append(left_, preview);
    const warn = el("p", "lc-warn", "Ce que vous saisissez reste dans cette fenêtre et n'est ni enregistré ni envoyé.");
    if (cut) left_.append(el("p", "lc-warn", `${cut} zone${cut > 1 ? "s sont coupées" : " est coupée"} par la mise en forme et ne peu${cut > 1 ? "vent" : "t"} pas être complétée${cut > 1 ? "s" : ""} ici : à corriger dans la lettre copiée.`));
    const msg = el("p", "form-msg"); msg.setAttribute("role", "status"); msg.setAttribute("aria-live", "polite");
    const closeBtn = el("button", "btn btn-outline", "Fermer"); closeBtn.type = "button";
    closeBtn.addEventListener("click", () => d.close());
    const filled = () => P.sanitize(P.fillBrackets(o.html, values));
    const emptyZones = () => zones.filter((z) => !(values[z] || "").trim());
    function refresh() {
      const empty = emptyZones();
      preview.innerHTML = filled();   // HTML nettoyé par LetterParse.sanitize ; les valeurs sont des nœuds texte
      mark(preview, new Set(empty));
      count.textContent = left(empty.length);
    }
    // Zones vides : confirmation explicite, sans bloquer
    async function proceed() {
      const n = emptyZones().length;
      if (!n) return true;
      return await OnconicDialog.confirm(`${n} zone${n > 1 ? "s restent vides" : " reste vide"}. Continuer quand même ?`, { confirmLabel: "Continuer", title: "Zones à compléter" });
    }
    const copyBtn = el("button", "btn", "Copier la lettre remplie"); copyBtn.type = "button";
    copyBtn.addEventListener("click", async () => { if (await proceed()) await o.copy(filled(), copyBtn); });
    const actions = el("div", "oc-dialog-actions");
    actions.append(closeBtn);
    if (o.word) {
      const wb = el("button", "btn btn-outline", "Télécharger le Word rempli"); wb.type = "button";
      wb.addEventListener("click", async () => {
        if (!(await proceed())) return;
        wb.disabled = true; msg.textContent = "";
        try { await o.word(filled()); } catch { msg.textContent = "Le Word n'a pas pu être généré."; }
        wb.disabled = false;
      });
      actions.append(wb);
    }
    actions.append(copyBtn);
    box.append(h, grid, warn, msg, actions);
    d.append(box);
    d.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.stopPropagation(); return; }
      if (e.key !== "Tab") return;
      const f = [...d.querySelectorAll("input, button, [tabindex='0']")].filter((x) => !x.disabled);
      const edge = e.shiftKey ? f[0] : f[f.length - 1];
      if (document.activeElement === edge) { e.preventDefault(); (e.shiftKey ? f[f.length - 1] : f[0]).focus(); }
    });
    d.addEventListener("close", () => {
      inputs.forEach((i) => { i.value = ""; });
      values = null; preview.replaceChildren();
      d.remove();
      if (opener && opener.isConnected && typeof opener.focus === "function") opener.focus();
    });
    document.body.append(d);
    refresh();
    d.showModal();
    inputs[0].focus();
  }

  window.LettersCompleter = { open };
})();
