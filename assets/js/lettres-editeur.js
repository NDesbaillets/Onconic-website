// Lettres d'assurance : éditeur visuel du texte d'une lettre (page de gestion, étape 3).
// L'éditeur (assets/vendor/letter-editor.js, Tiptap compilé, sans réseau) est chargé à l'ouverture seulement. Le HTML enregistré passe
// toujours par LetterParse.sanitize ; l'écriture se fait par letters_save_html avec le updated_at lu à l'ouverture (contrôle optimiste).
// Le serveur contrôle les droits : l'interface ne fait que masquer le bouton.
(function () {
  const A = window.LettersActions;
  const { el } = A;
  const $ = (id) => document.getElementById(id);
  const JS = "/assets/vendor/letter-editor.js?v=20261209b";
  const CSS = "/assets/css/letter-editor.css?v=20261209a";
  const COLS = "id, title, clinic, html, drugs, updated_at, docx_current";

  // Fonctions pures, testables : texte brut d'un HTML, première ligne, zones entre crochets, écarts du tableau des médicaments
  function plainText(html) {
    const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
    doc.body.querySelectorAll("p, h1, h2, h3, h4, li, tr, br").forEach((n) => n.after("\n"));
    doc.body.querySelectorAll("td, th").forEach((n) => n.after("\t"));
    return doc.body.textContent.replace(/\n{3,}/g, "\n\n").trim();
  }
  function firstLine(html) {
    const p = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html").querySelector("p");
    return p ? p.textContent.trim() : "";
  }
  const brackets = (html) => [...new Set(plainText(html).match(/\[[^\]\n]+\]/g) || [])];
  function drugDiff(oldD, newD) {
    const t = (v) => String(v || "").trim();
    const out = [];
    if (oldD.length && !newD.length) out.push("Le tableau des médicaments n'est plus reconnu.");
    else if (oldD.length !== newD.length) out.push(`Nombre de médicaments : ${oldD.length} avant, ${newD.length} après.`);
    for (let i = 0; i < Math.min(oldD.length, newD.length); i++)
      for (const [k, label] of [["substance", "Substance"], ["posology", "Posologie"], ["route", "Voie"], ["brand", "Nom commercial"], ["company", "Firme"], ["code", "Code d'indication"], ["offLabel", "Hors AMM"], ["art71", "Article 71"]])
        if (t(oldD[i][k]) !== t(newD[i][k])) out.push(`${label} : « ${t(oldD[i][k])} » devient « ${t(newD[i][k])} ».`);
    return out;
  }
  // Tableau des médicaments d'un HTML, espaces normalisés : sert à savoir s'il a été touché (sinon les drugs stockés sont renvoyés tels quels)
  function drugTable(html) {
    const t = [...new DOMParser().parseFromString(html, "text/html").querySelectorAll("table")].find(window.LetterParse.isDrugTable);
    return t ? t.outerHTML.replace(/\s+/g, " ") : "";
  }
  const fmt = (iso) => { const d = new Date(iso); return `${d.toLocaleDateString("fr-CH")} à ${d.toLocaleTimeString("fr-CH", { hour: "2-digit", minute: "2-digit" })}`; };

  function loadCss(href) {
    return new Promise((ok, ko) => {
      if (document.querySelector(`link[rel=stylesheet][href="${href}"]`)) return ok();
      const l = el("link");
      l.rel = "stylesheet"; l.href = href; l.onload = ok; l.onerror = () => ko(new Error("chargement des styles de l'éditeur impossible"));
      document.head.append(l);
    });
  }

  // ctx : { sb, refresh() (async : liste et panneau relus), onClose() }
  function create(ctx) {
    const { sb } = ctx;
    let ed = null, cur = null, base = null, baseFirst = "", baseDrugs = [], baseTable = "", plain = false, busy = false, buttons = [];
    const msg = (text, cls) => { const p = $("lg-edit-msg"); p.className = "form-msg" + (cls ? " " + cls : ""); p.textContent = text; };
    const isDirty = () => !!ed && ed.isDirty();
    const finalHtml = () => window.LetterParse.sanitize(ed.getHTML());

    // ----- Barre d'outils -----
    const TOOLS = [
      ["Style", [["Texte", "Texte normal", (c) => c.paragraph(), (a) => a.heading === 0 && !a.bulletList && !a.orderedList],
        ...[1, 2, 3, 4].map((n) => [`Titre ${n}`, `Titre de niveau ${n}`, (c) => c.heading(n), (a) => a.heading === n])]],
      ["Caractères", [["G", "Gras (Ctrl+B)", (c) => c.bold(), (a) => a.bold, "Gras"], ["I", "Italique (Ctrl+I)", (c) => c.italic(), (a) => a.italic, "Italique"],
        ["S", "Souligné (Ctrl+U)", (c) => c.underline(), (a) => a.underline, "Souligné"], ["x²", "Exposant", (c) => c.sup(), (a) => a.sup, "Exposant"], ["x₂", "Indice", (c) => c.sub(), (a) => a.sub, "Indice"]]],
      ["Listes", [["Liste à puces", "Liste à puces", (c) => c.bulletList(), (a) => a.bulletList], ["Liste numérotée", "Liste numérotée", (c) => c.orderedList(), (a) => a.orderedList]]],
      ["Tableau", [["Tableau 2 x 2", "Insérer un tableau de 2 lignes et 2 colonnes", (c) => c.insertTable(), null, null, "outside"],
        ["+ Ligne", "Ajouter une ligne", (c) => c.addRow(), null, "Ajouter une ligne", "in"], ["− Ligne", "Supprimer la ligne", (c) => c.deleteRow(), null, "Supprimer la ligne", "in"],
        ["+ Colonne", "Ajouter une colonne", (c) => c.addColumn(), null, "Ajouter une colonne", "in"], ["− Colonne", "Supprimer la colonne", (c) => c.deleteColumn(), null, "Supprimer la colonne", "in"],
        ["Suppr. tableau", "Supprimer le tableau", (c) => c.deleteTable(), null, "Supprimer le tableau", "in"]]],
      ["Édition", [["Annuler", "Annuler la dernière modification (Ctrl+Z)", (c) => c.undo(), null, "Annuler la dernière modification", "undo"],
        ["Rétablir", "Rétablir (Ctrl+Maj+Z)", (c) => c.redo(), null, "Rétablir", "redo"], ["Effacer le format", "Effacer la mise en forme de la sélection", (c) => c.clear()],
        ["Coller en texte brut", "Coller en texte brut : le prochain collage ne garde que le texte", null, null, "Coller en texte brut"]]]
    ];
    function buildToolbar() {
      const bar = $("lg-edit-toolbar");
      buttons = [];
      bar.replaceChildren(...TOOLS.map(([group, items]) => {
        const g = el("div", "lg-tool-group");
        g.setAttribute("role", "group"); g.setAttribute("aria-label", group);
        items.forEach(([label, title, run, on, aria, rule]) => {
          const b = el("button", "lg-tool", label);
          b.type = "button"; b.title = title; b.setAttribute("aria-label", aria || title); b.tabIndex = -1;
          if (on || !run) b.setAttribute("aria-pressed", "false");
          b.addEventListener("click", () => {
            try { if (!run) plain = !plain; else run(ed.commands); } catch (e) { msg("Commande impossible : " + e.message, "error"); }
            sync(); if (run) ed.focus();
          });
          buttons.push({ b, on, rule, plainToggle: !run });
          g.append(b);
        });
        return g;
      }));
      buttons[0].b.tabIndex = 0;
    }
    // Navigation au clavier : un seul bouton dans l'ordre de tabulation, flèches, Début et Fin
    function wireToolbar() {
      $("lg-edit-toolbar").addEventListener("keydown", (e) => {
        const on = buttons.map((x) => x.b).filter((b) => !b.disabled), i = on.indexOf(document.activeElement);
        if (e.key === "Escape") { e.preventDefault(); return ed && ed.focus(); }
        if (i < 0 || !/^(ArrowRight|ArrowLeft|Home|End)$/.test(e.key)) return;
        e.preventDefault();
        const j = e.key === "Home" ? 0 : e.key === "End" ? on.length - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + on.length) % on.length;
        on[j].focus();
      });
      $("lg-edit-toolbar").addEventListener("focusin", (e) => { if (buttons.some((x) => x.b === e.target)) buttons.forEach((x) => { x.b.tabIndex = x.b === e.target ? 0 : -1; }); });
    }

    // État des boutons, indicateur « modifié » et proposition de titre
    function sync() {
      if (!ed) return;
      const a = ed.active();
      buttons.forEach((x) => {
        if (x.plainToggle) x.b.setAttribute("aria-pressed", String(plain));
        else if (x.on) x.b.setAttribute("aria-pressed", String(!!x.on(a)));
        if (x.rule === "in") x.b.disabled = !a.table;
        if (x.rule === "outside") x.b.disabled = !!a.table;
        if (x.rule === "undo") x.b.disabled = !a.canUndo;
        if (x.rule === "redo") x.b.disabled = !a.canRedo;
      });
      if (!buttons.some((x) => x.b.tabIndex === 0 && !x.b.disabled)) { buttons.forEach((x) => { x.b.tabIndex = -1; }); const f = buttons.find((x) => !x.b.disabled); if (f) f.b.tabIndex = 0; }
      const d = isDirty();
      $("lg-edit-dirty").textContent = d ? "Modifications non enregistrées" : "Aucune modification";
      $("lg-edit-dirty").classList.toggle("is-dirty", d);
      // Première ligne changée : proposer de mettre à jour le titre (case cochée par défaut)
      const first = d ? firstLine(finalHtml()) : baseFirst;
      const row = $("lg-edit-title-row");
      const show = d && first !== baseFirst && first !== "";
      if (show && row.hidden) { $("lg-edit-newtitle").value = first; $("lg-edit-usetitle").checked = true; delete $("lg-edit-newtitle").dataset.edited; }
      else if (show && !$("lg-edit-newtitle").dataset.edited) $("lg-edit-newtitle").value = first;
      row.hidden = !show;
    }

    // ----- Ouverture, fermeture -----
    async function load(id) {
      const q = (cols) => sb.from("letters").select(cols).eq("id", id).single();
      let { data, error } = await q(COLS);
      // Avant la migration docx_current : colonne absente (42703), on relit sans elle et le Word est tenu pour à jour
      if (error && error.code === "42703") { ({ data, error } = await q(COLS.replace(", docx_current", ""))); if (data) data.docx_current = true; }
      if (error || !data) throw new Error(error ? error.message : "lettre introuvable");
      return data;
    }
    async function open(id) {
      if (ed || busy) return;
      busy = true;
      try {
        const data = await load(id);
        await Promise.all([A.loadScript(JS, "LetterEditor"), loadCss(CSS)]);
        cur = data; base = data.updated_at;
        $("lg-edit-title").textContent = data.title;
        $("lg-edit-meta").textContent = `Clinique : ${data.clinic || "sans clinique"}. Les médicaments du tableau alimentent les filtres : leur modification est contrôlée à l'enregistrement.`;
        $("lg-edit-reason").value = "";
        $("lg-edit-newtitle").value = ""; delete $("lg-edit-newtitle").dataset.edited;
        msg("");
        $("lg-main").hidden = true;
        $("lg-edit").hidden = false;
        $("lg-edit-area").replaceChildren();
        plain = false;
        buildToolbar();
        ed = window.LetterEditor.create($("lg-edit-area"), window.LetterParse.sanitize(data.html), { onChange: sync, label: "Texte de la lettre", plainPaste: () => plain });
        baseFirst = firstLine(finalHtml());
        baseDrugs = data.drugs || []; baseTable = drugTable(finalHtml());
        sync();
        window.scrollTo(0, 0);
        ed.focus();
      } catch (e) {
        if (ed) close(true);
        await OnconicDialog.alert("Ouverture de l'éditeur impossible : " + e.message, { title: "Action impossible" });
      } finally { busy = false; }
    }
    function close(force) {
      if (!ed) return;
      ed.destroy(); ed = null; cur = null;
      $("lg-edit").hidden = true;
      $("lg-main").hidden = false;
      if (!force) ctx.onClose();
    }
    async function cancel() {
      if (!ed || busy) return;
      if (isDirty() && !(await OnconicDialog.confirm("Abandonner les modifications non enregistrées du texte de cette lettre ?", { confirmLabel: "Abandonner", danger: true, title: "Modifications non enregistrées" }))) return ed.focus();
      close();
    }

    // ----- Enregistrement -----
    async function save() {
      if (!ed || busy) return;
      if (!isDirty()) return msg("Aucune modification à enregistrer.");
      const html = finalHtml();
      if (!html.trim()) return msg("Le texte est vide : rien n'a été enregistré.", "error");
      // Tableau intact : drugs stockés renvoyés tels quels (posologie, voie, art. 71 corrigés à la main), sinon relecture du tableau
      const tbl = drugTable(html), touched = tbl !== baseTable;
      const drugs = touched ? window.LetterParse.drugs(html) : baseDrugs;
      const diff = touched ? drugDiff(baseDrugs, drugs) : [];
      if (diff.length && !(await OnconicDialog.confirm(`${diff.slice(0, 8).join(" ")}${diff.length > 8 ? ` (et ${diff.length - 8} autres écarts)` : ""} Ces valeurs alimentent les filtres de la page. Enregistrer quand même ?`, { confirmLabel: "Enregistrer", title: "Tableau des médicaments modifié" }))) return ed.focus();
      const useTitle = !$("lg-edit-title-row").hidden && $("lg-edit-usetitle").checked && $("lg-edit-newtitle").value.trim();
      const reason = $("lg-edit-reason").value.trim().slice(0, 200) || null;
      const lock = (v) => { busy = v; ["lg-edit-save", "lg-edit-cancel", "lg-edit-back"].forEach((i) => { $(i).disabled = v; }); };
      lock(true);
      msg("Enregistrement…");
      const { data, error } = await sb.rpc("letters_save_html", { p_id: cur.id, p_html: html, p_drugs: drugs, p_title: useTitle ? $("lg-edit-newtitle").value.trim() : null, p_base: base, p_reason: reason });
      lock(false);
      if (error) return failed(error);
      const same = data === base;
      base = data;
      baseFirst = firstLine(html); baseDrugs = drugs; baseTable = tbl;
      // Nouvelle ligne de base seulement si rien n'a été tapé pendant l'envoi ; sinon le texte tapé reste « modifié »
      if (finalHtml() === html) ed.setHTML(html);
      if (useTitle) { cur.title = $("lg-edit-newtitle").value.trim(); $("lg-edit-title").textContent = cur.title; }
      $("lg-edit-reason").value = "";
      sync();
      if (same) return msg("Le texte est identique à la version enregistrée : aucune version créée.");
      const { data: h } = await sb.rpc("letters_history", { p_letter: cur.id });
      const warn = brackets(html);
      msg(`Enregistré${h && h[0] ? ` (version ${h[0].n})` : ""}.` + (warn.length ? ` Attention : zones entre crochets à compléter : ${warn.join(" ; ")}.` : ""), warn.length ? "error" : "ok");
      await ctx.refresh();
    }
    async function failed(error) {
      if (error.code === "40001" || /conflit/.test(error.message || "")) return conflict();
      const text = error.code === "42501" ? "Droit refusé : vous n'administrez pas la clinique de cette lettre."
        : /introuvable/.test(error.message || "") ? "La lettre n'existe plus (supprimée par un autre administrateur). Votre texte reste dans l'éditeur : copiez-le avant de quitter."
        : "Enregistrement impossible : " + (error.message || "erreur réseau") + ". Votre texte reste dans l'éditeur.";
      msg(text, "error");
    }

    // ----- Conflit : trois actions, rien n'est écrasé -----
    async function conflict() {
      const dlg = $("lg-conflict"), info = $("lg-conflict-m"), note = $("lg-conflict-note");
      info.textContent = "Cette lettre a été modifiée depuis l'ouverture de l'éditeur.";
      note.textContent = "";
      const { data } = await sb.rpc("letters_history", { p_letter: cur.id });
      const last = data && data[0];
      if (last) info.textContent = `Cette lettre a été modifiée par ${last.author || "le système"} le ${fmt(last.created_at)} (version ${last.n}, ${last.reason || "modification"}).`;
      msg("Enregistrement refusé : la lettre a été modifiée par une autre personne. Rien n'a été écrasé.", "error");
      dlg.showModal();
      $("lg-conflict-stay").focus();
    }
    async function copyMine() {
      try { await navigator.clipboard.writeText(plainText(finalHtml())); $("lg-conflict-note").textContent = "Texte copié dans le presse-papiers."; }
      catch { $("lg-conflict-note").textContent = "Copie impossible : sélectionnez le texte dans l'éditeur et copiez-le."; }
    }
    async function reload() {
      $("lg-conflict").close();
      if (!(await OnconicDialog.confirm("Recharger la lettre perd vos modifications non enregistrées. Continuer ?", { confirmLabel: "Recharger", danger: true, title: "Recharger la lettre" }))) return ed && ed.focus();
      try {
        const data = await load(cur.id);
        cur = data; base = data.updated_at;
        ed.setHTML(window.LetterParse.sanitize(data.html));
        baseFirst = firstLine(finalHtml()); baseDrugs = data.drugs || []; baseTable = drugTable(finalHtml());
        $("lg-edit-title").textContent = data.title;
        sync(); msg("Lettre rechargée.", "ok"); ed.focus();
      } catch (e) { msg("Rechargement impossible : " + e.message, "error"); }
    }

    function wire() {
      wireToolbar();
      // Échap ne doit pas fermer le panneau de la lettre (SplitView écoute le document) pendant l'édition
      $("lg-edit").addEventListener("keydown", (e) => { if (e.key === "Escape") e.stopPropagation(); });
      $("lg-edit-save").addEventListener("click", save);
      $("lg-edit-cancel").addEventListener("click", cancel);
      $("lg-edit-back").addEventListener("click", cancel);
      $("lg-edit-newtitle").addEventListener("input", () => { $("lg-edit-newtitle").dataset.edited = "1"; });
      $("lg-conflict-copy").addEventListener("click", copyMine);
      $("lg-conflict-reload").addEventListener("click", reload);
      $("lg-conflict-stay").addEventListener("click", () => { $("lg-conflict").close(); if (ed) ed.focus(); });
      window.addEventListener("beforeunload", (e) => { if (isDirty()) { e.preventDefault(); e.returnValue = ""; } });
    }
    wire();
    return { open, isOpen: () => !!ed };
  }

  window.LettersEditor = { create, plainText, firstLine, brackets, drugDiff };
})();
