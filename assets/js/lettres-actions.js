// Lettres d'assurance : actions sur une lettre, partagées par la page de consultation (lettres.js) et la page de gestion
// (lettres-gestion.js) : copier, Word, historique, restauration, modification des champs, suppression, export de l'index.
// Tout est construit avec createElement et textContent ; le serveur contrôle les droits, l'interface n'affiche que les boutons utiles.
(function () {
  const EXCELJS = "https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js";
  const JSZIP = "https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js";
  const MAMMOTH = "https://cdn.jsdelivr.net/npm/mammoth@1.8.0/mammoth.browser.min.js";
  const MAX_DOCX = 20 * 1024 * 1024;   // le serveur refuse au-delà de 20 Mo de base64 ; ce plafond évite d'aller jusque-là
  const LINES = window.LetterParse.LINES;
  const LINE_LABEL = Object.fromEntries(LINES);

  // Cliniques du CHUV, par bloc ; une clinique présente en base mais absente d'ici apparaît sous « Autres »
  const BLOCS = [
    ["Bloc 1", ["Sénologie", "Gynécologie", "Urologie"]],
    ["Bloc 2", ["Thoracique", "Neuro-oncologie", "Mélanome"]],
    ["Bloc 3", ["GI tube", "GI solide", "ORL", "Sarcomes", "Rad-Inter"]]
  ];

  const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9+<>≥≤%]+/g, " ").trim();
  function el(tag, cls, txt) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  }
  const badge = (txt, cls) => el("span", "ug-badge " + (cls || ""), txt);
  const splitList = (v) => String(v || "").split(";").map((x) => x.trim()).filter(Boolean);
  const plur = (n, one, many) => `${n} ${n > 1 ? many : one}`;

  function loadScript(src, global) {
    return new Promise((ok, ko) => {
      if (window[global]) return ok();
      const s = document.createElement("script");
      s.src = src; s.onload = ok; s.onerror = () => ko(new Error("chargement de " + global + " impossible"));
      document.head.append(s);
    });
  }

  // Pastilles de statut et de révision : icône et texte (la couleur ne porte jamais seule l'information)
  const LR = () => window.LetterReview;
  const statusPill = (s) => { const [v, label, icon] = LR().STATUS.find((x) => x[0] === s) || LR().STATUS[0]; const b = badge(`${icon} ${label}`, "lg-st lg-st-" + v); return b; };
  const reviewPill = (due) => {
    const st = LR().reviewState(due), text = LR().reviewText(due);
    const b = badge(`${st === "overdue" ? "\u26A0 " : st === "soon" ? "\u25D4 " : ""}${text}`, "lg-rv lg-rv-" + st);
    return b;
  };

  // Articles 71 OAMal cités par les médicaments d'une lettre, ex. ["a", "b"] (repli sur le code pour les lettres importées avant art71)
  function art71Of(drugs) {
    const set = new Set();
    (drugs || []).forEach((d) => { const a = d.art71 || window.LetterParse.art71(d.code) || (d.offLabel ? "a" : null); if (a) set.add(a); });
    return [...set].sort();
  }
  const art71Badges = (drugs) => art71Of(drugs).map((a) => badge(`Art. 71${a} OAMal`, "ug-warn"));

  // Fichier index (.xlsx) d'une liste de lettres (champs sans html ni Word)
  async function exportRows(rows) {
    await loadScript(EXCELJS, "ExcelJS");
    const wb = new window.ExcelJS.Workbook();
    const ws = wb.addWorksheet("Lettres");
    ws.columns = [["Fichier", 52], ["Titre", 44], ["Clinique", 14], ["Diagnostic", 28], ["Drivers / marqueurs", 32],
      ["Lignes", 36], ["Étude de référence", 24], ["Mots-clés", 36], ["Remarque", 50]].map(([header, width]) => ({ header, width }));
    ws.getRow(1).font = { bold: true };
    for (const r of rows) ws.addRow([r.file, r.title, r.clinic, r.diagnosis, r.markers,
      (r.lines || []).map((l) => LINE_LABEL[l]).join(" ; "), r.trial, r.keywords, r.note]);
    const url = URL.createObjectURL(new Blob([await wb.xlsx.writeBuffer()], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    const a = el("a");
    a.href = url; a.download = `index-lettres-${new Date().toISOString().slice(0, 10)}.xlsx`;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  // ctx : { sb, canManage(r), canClinic(c), clinics() (cliniques connues), lastClinic(), refresh() (async),
  //         afterSave(payload) (après un enregistrement du formulaire), editText(r) (facultatif : ouvre l'éditeur du texte),
  //         word (vrai : boutons Régénérer le Word et Remplacer par un nouveau Word), say(texte, classe) (message qui survit au rafraîchissement),
  //         usage (6b, consultation : { star(r), touch(r), reportBox(r) } de lettres-usage.js),
  //         status (vrai : section Statut et révision du panneau, page de gestion seulement) }
  function create(ctx) {
    const { sb } = ctx;

    // Copie HTML + texte brut (html : texte de la lettre, éventuellement rempli par « Compléter »)
    async function copyHtml(src, btn) {
      const label = (btn.dataset.label = btn.dataset.label || btn.textContent);   // lu une seule fois : deux clics rapprochés ne figent pas « Copiée »
      const html = window.LetterParse.sanitize(src).replace(/<table>/g, '<table border="1" cellpadding="4" cellspacing="0">');
      const plain = new DOMParser().parseFromString(src, "text/html").body.innerText;
      try {
        if (window.ClipboardItem) {
          await navigator.clipboard.write([new ClipboardItem({
            "text/html": new Blob([html], { type: "text/html" }),
            "text/plain": new Blob([plain], { type: "text/plain" })
          })]);
        } else await navigator.clipboard.writeText(plain);
        btn.textContent = "Copiée";
      } catch { btn.textContent = "Copie impossible"; }
      setTimeout(() => (btn.textContent = label), 1500);
    }
    const copy = (r, btn) => { if (ctx.usage) ctx.usage.touch(r); return copyHtml(r.html, btn); };

    function saveBase64(b64, name) {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }));
      const a = el("a");
      a.href = url; a.download = name;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    }
    async function download(r, btn) {
      btn.disabled = true;
      const { data, error } = await sb.from("letters").select("docx").eq("id", r.id).single();
      btn.disabled = false;
      if (error || !data || !data.docx) { btn.textContent = "Indisponible"; return; }
      saveBase64(data.docx, r.file);
      if (ctx.usage) ctx.usage.touch(r);
    }

    // Word rempli (« Compléter », 6a) : généré dans le navigateur à partir du HTML rempli et du Word d'origine de la lettre (modèle minimal s'il est
    // absent ou illisible). Seul le Word d'origine est lu en base ; le texte saisi n'est ni envoyé ni enregistré. Nom du fichier : celui de la lettre.
    async function filledWord(r, html) {
      await loadScript(JSZIP, "JSZip");
      const { data, error } = await sb.from("letters").select("docx").eq("id", r.id).single();
      if (error) throw new Error("lecture du Word d'origine impossible");
      const base64 = data && data.docx ? data.docx : null;
      let g;
      try { g = await window.LetterDocx.generate(html, { base64, JSZip: window.JSZip }); }
      catch (e) { if (!base64) throw e; g = await window.LetterDocx.generate(html, { base64: null, JSZip: window.JSZip }); }
      saveBase64(g.base64, r.file);
    }

    async function remove(r) {
      if (!(await OnconicDialog.confirm(`Supprimer définitivement la lettre « ${r.title} » ?`, { confirmLabel: "Supprimer", danger: true }))) return;
      const { error } = await sb.rpc("letters_delete", { p_id: r.id });
      if (error) return OnconicDialog.alert("Suppression refusée : " + error.message, { title: "Action impossible" });
      await ctx.refresh();
    }

    // Restauration d'une version (lettre existante ou supprimée) ; true si faite
    async function restore(versionId, title, what) {
      if (!(await OnconicDialog.confirm(`Restaurer ${what} de la lettre « ${title} » ?`, { confirmLabel: "Restaurer" }))) return false;
      const { error } = await sb.rpc("letters_restore", { p_version_id: versionId });
      if (error) { await OnconicDialog.alert("Restauration refusée : " + error.message, { title: "Action impossible" }); return false; }
      await ctx.refresh();
      return true;
    }

    const btn = (label, cls, fn) => { const x = el("button", cls, label); x.type = "button"; x.addEventListener("click", fn); return x; };
    const fmtDate = (iso) => { const d = new Date(iso); return `${d.toLocaleDateString("fr-CH")} ${d.toLocaleTimeString("fr-CH", { hour: "2-digit", minute: "2-digit" })}`; };

    // Avant et après d'une liste de médicaments : une ligne par rang, valeurs modifiées barrées puis soulignées, état écrit en toutes lettres
    const DRUG_COLS = [["substance", "Substance"], ["posology", "Posologie"], ["brand", "Nom commercial"], ["company", "Firme"], ["code", "Code d'indication"]];
    function drugsTable(oldD, newD) {
      const t = el("table", "lg-table lt-drugcmp");
      t.append(el("caption", "visually-hidden", "Médicaments du tableau : avant et après"));
      const head = el("tr");
      for (const h of ["Rang", ...DRUG_COLS.map((c) => c[1]), "État"]) { const th = el("th", null, h); th.scope = "col"; head.append(th); }
      const thead = el("thead"); thead.append(head);
      const tbody = el("tbody");
      const val = (d, k) => String((d && d[k]) || "").trim();
      let changes = 0;
      for (let i = 0; i < Math.max(oldD.length, newD.length); i++) {
        const o = oldD[i], n = newD[i], tr = el("tr");
        const th = el("th", null, String(i + 1)); th.scope = "row"; tr.append(th);
        let diff = !o || !n;
        for (const [k] of DRUG_COLS) {
          const td = el("td"), x = val(o, k), y = val(n, k);
          if (x === y) td.textContent = x;
          else {
            diff = true;
            if (x) td.append(el("del", null, x));
            if (x && y) td.append(" ");
            if (y) td.append(el("ins", null, y));
          }
          tr.append(td);
        }
        if (diff) changes++;
        tr.append(el("td", null, !o ? "Ajouté" : !n ? "Supprimé" : diff ? "Modifié" : "Inchangé"));
        tbody.append(tr);
      }
      t.append(thead, tbody);
      return { table: t, changes };
    }

    // Boîte à choix (conflit) : [[libellé, valeur, classe]] ; Échap et clic hors boîte = dernière valeur
    function choose(title, message, choices) {
      return new Promise((ok) => {
        const d = el("dialog", "oc-dialog"), box = el("div", "oc-dialog-box"), row = el("div", "oc-dialog-actions");
        const h = el("h2", null, title), m = el("p", null, message);
        h.id = "lt-choose-t"; m.id = "lt-choose-m";
        d.setAttribute("aria-labelledby", h.id); d.setAttribute("aria-describedby", m.id);
        for (const [label, value, cls] of choices) { const x = btn(label, cls || "btn btn-outline", () => d.close(value)); row.append(x); }
        box.append(h, m, row); d.append(box);
        d.addEventListener("close", () => { const v = d.returnValue || choices[choices.length - 1][1]; d.remove(); ok(v); });
        document.body.append(d); d.showModal();
        row.lastChild.focus();
      });
    }

    // Historique des versions d'une lettre, sous les boutons ; cases pour comparer deux versions (ou une version et le texte actuel)
    async function history(r, b, actions) {
      const old = b.querySelector(".lt-history");
      if (old) return old.remove();
      const box = el("div", "lt-history", "Chargement…");
      b.insertBefore(box, actions.nextSibling);
      const { data, error } = await sb.rpc("letters_history", { p_letter: r.id });
      if (error) { box.className = "lt-history form-msg error"; box.textContent = "Historique indisponible : " + error.message; return; }
      const ul = el("ul", "lt-issues");
      const canCompare = !!window.LetterDiff && (data || []).length > 0;
      const picks = [];
      const out = el("div", "lt-compare");
      const cmpBtn = btn("Comparer les deux versions cochées", "btn btn-outline", () => compareVersions(r, picks.filter((x) => x.checked).map((x) => x.dataset), out, cmpBtn));
      cmpBtn.disabled = true;
      const sync = () => { const n = picks.filter((x) => x.checked).length; cmpBtn.disabled = n !== 2; picks.forEach((x) => { x.disabled = n >= 2 && !x.checked; }); };
      const pick = (label, ds) => {
        const c = el("input"); c.type = "checkbox"; Object.assign(c.dataset, ds); c.setAttribute("aria-label", label);
        c.addEventListener("change", sync); picks.push(c);
        const l = el("label", "lt-pick-cmp"); l.append(c);
        return l;
      };
      if (canCompare) {
        const li = el("li", "lt-cmp-cur");
        li.append(pick("Comparer : texte actuel", { v: "cur", n: String(Infinity) }), " Texte actuel de la lettre");
        ul.append(li);
      }
      (data || []).forEach((v, i) => {
        // Version créée par un lot : « lot n° X : description » (le motif la contient déjà ; sinon le numéro est ajouté)
        const reason = v.reason || "modification";
        const lot = v.batch_id && !reason.includes(`lot n° ${v.batch_id}`) ? ` (lot n° ${v.batch_id})` : "";
        const li = el("li");
        if (canCompare) li.append(pick(`Comparer : version ${v.n}`, { v: String(v.version_id), n: String(v.n) }), " ");
        li.append(`Version ${v.n} : ${fmtDate(v.created_at)}, ${v.author || "système"}, ${reason}${lot} `);
        if (i) li.append(btn("Restaurer", "btn btn-outline", () => restore(v.version_id, r.title, `la version ${v.n}`)));
        ul.append(li);
      });
      box.replaceChildren(ul);
      if (canCompare) box.append(el("p", "muted", "Cochez deux entrées. Le Word se compare par son texte."), cmpBtn, out);
    }

    async function compareVersions(r, chosen, out, trigger) {
      if (chosen.length !== 2) return;
      const [a, b] = chosen.sort((x, y) => Number(x.n) - Number(y.n));
      trigger.disabled = true;
      out.replaceChildren(el("p", "muted", "Comparaison en cours…"));
      out.setAttribute("role", "status"); out.setAttribute("aria-live", "polite");
      try {
        const get = async (c) => {
          if (c.v === "cur") { const { data, error } = await sb.from("letters").select("html, drugs, title").eq("id", r.id).single(); if (error) throw error; return Object.assign({}, data, { label: "texte actuel" }); }
          const { data, error } = await sb.rpc("letters_version_get", { p_version_id: Number(c.v) });
          if (error) throw new Error(error.code === "PGRST202" ? "la migration Word n'est pas encore appliquée" : error.message);
          const v = data && data[0];
          if (!v) throw new Error("version introuvable");
          return Object.assign({}, v, { label: `version ${v.n}` });
        };
        const [va, vb] = await Promise.all([get(a), get(b)]);
        const res = window.LetterDiff.compare(va.html || "", vb.html || "");
        const kids = [el("h3", null, `Comparaison : ${va.label} puis ${vb.label}`), el("p", null, window.LetterDiff.summary(res))];
        if (!res.tooLong) kids.push(window.LetterDiff.legend(document), window.LetterDiff.render(res, { doc: document }));
        const dc = drugsTable(va.drugs || [], vb.drugs || []);
        if (dc.changes) { const w = el("div", "lg-wrap"); w.append(dc.table); kids.push(el("h4", null, "Médicaments"), w); }
        if (vb.docx_same === false && vb.label !== "texte actuel") kids.push(el("p", "muted", `Le Word de la ${vb.label} est différent de celui de la version précédente.`));
        kids.push(el("p", "muted", "Le Word se compare par son texte : seul le texte de la lettre est comparé ici."));
        out.replaceChildren(...kids);
      } catch (e) { out.replaceChildren(el("p", "form-msg error", "Comparaison impossible : " + (e.message || e))); }
      trigger.disabled = false;
    }

    // ----- Word : régénération et dépôt d'un nouveau Word -----
    async function wordDeps() {
      await Promise.all([loadScript(JSZIP, "JSZip"), loadScript(MAMMOTH, "mammoth")]);
      return { JSZip: window.JSZip, mammoth: window.mammoth, sanitize: window.LetterParse.sanitize };
    }
    // Panneau sous les boutons ; un seul à la fois
    function wordPanel(b, actions, title) {
      b.querySelectorAll(".lt-word").forEach((x) => x.remove());
      const box = el("section", "lt-word"), msg = el("p", "form-msg"), body = el("div", "lt-word-body"), bar = el("div", "btn-row");
      box.setAttribute("aria-label", title);
      msg.setAttribute("role", "status"); msg.setAttribute("aria-live", "polite");
      box.append(el("h3", null, title), msg, body, bar);
      b.insertBefore(box, actions.nextSibling);
      return { box, body, bar, say: (t, cls) => { msg.className = "form-msg" + (cls ? " " + cls : ""); msg.textContent = t; }, close: () => box.remove() };
    }
    const LIMIT = "La mise en page fine du Word d'origine (colonnes, zones de texte, champs, images flottantes dans le corps) n'est pas reproduite ; l'en-tête, le pied de page, les styles et les marges sont conservés. L'ancien Word reste récupérable dans l'historique de la lettre.";
    const writeError = (e) => (e.code === "42501" ? "Droit refusé : vous n'administrez pas la clinique de cette lettre."
      : /introuvable/.test(e.message || "") ? "La lettre n'existe plus (supprimée par un autre administrateur)."
        : e.code === "PGRST202" ? "La migration Word n'est pas encore appliquée."
          : "Enregistrement impossible : " + (e.message || "erreur réseau") + ".");

    async function regen(r, b, actions) {
      const p = wordPanel(b, actions, "Régénérer le Word");
      p.say("Lecture de la lettre et génération du Word…");
      p.bar.append(btn("Annuler", "btn btn-outline", p.close));
      let res, fresh;
      try {
        const { data, error } = await sb.from("letters").select("id, html, docx, updated_at").eq("id", r.id).single();
        if (error || !data) throw new Error(error ? error.message : "lettre introuvable");
        fresh = data;
        res = await window.LetterDocx.regenerate(fresh.html, fresh.docx, await wordDeps());
      } catch (e) { p.say("Régénération impossible : " + e.message, "error"); return; }
      p.bar.replaceChildren();
      if (!res.ok) {
        p.say("Le contrôle a échoué : aucun Word n'a été enregistré.", "error");
        const ul = el("ul", "lt-issues");
        res.problems.forEach((x) => ul.append(el("li", null, x)));
        p.body.append(ul);
        if (res.kind === "illisible") p.body.append(el("p", "muted", "Le Word d'origine ne peut pas être relu : déposez un nouveau Word avec « Remplacer par un nouveau Word »."));
        p.bar.append(btn("Fermer", "btn btn-outline", p.close));
        return;
      }
      p.say("Contrôle réussi : le texte relu dans le Word produit est identique au texte de la lettre. Vérifiez l'aperçu avant d'enregistrer.", "ok");
      p.body.append(el("p", "ug-note", LIMIT));
      res.warnings.forEach((w) => p.body.append(el("p", "ug-note ug-attn", `Le Word d'origine contient ${w} : ils ne seront pas reproduits.`)));
      const pre = el("pre", "lt-word-preview", res.preview || "(texte vide)");
      pre.tabIndex = 0; pre.setAttribute("role", "region"); pre.setAttribute("aria-label", "Aperçu du texte du Word produit");
      p.body.append(pre);
      const save = btn("Enregistrer ce Word", "btn", async () => {
        save.disabled = true; p.say("Enregistrement…");
        // Le texte actuel est renvoyé tel quel : il rend le Word « à jour » sans changer le texte
        const { error } = await sb.rpc("letters_save_word", { p_id: r.id, p_docx: res.base64, p_html: fresh.html, p_drugs: null, p_base: fresh.updated_at, p_reason: "Word régénéré" });
        if (!error) { if (ctx.say) ctx.say(`Word de « ${r.title} » régénéré et enregistré.`, "ok"); return ctx.refresh(); }
        save.disabled = false;
        if (error.code !== "40001" && !/conflit/.test(error.message || "")) return p.say(writeError(error), "error");
        p.say("Enregistrement refusé : la lettre a été modifiée par une autre personne. Rien n'a été écrasé.", "error");
        const c = await choose("Lettre modifiée par une autre personne", "Cette lettre a été modifiée depuis la génération du Word. Régénérez le Word à partir du texte à jour.", [["Télécharger ce Word", "dl"], ["Régénérer à nouveau", "again", "btn"], ["Rester ici", "stay"]]);
        if (c === "again") regen(r, b, actions); else if (c === "dl") saveBase64(res.base64, "verification-" + r.file);
      });
      p.bar.append(btn("Télécharger pour vérifier", "btn btn-outline", () => saveBase64(res.base64, "verification-" + r.file)), save, btn("Annuler", "btn btn-outline", p.close));
      save.focus();
    }

    // Dépôt d'un Word sur cette lettre : lecture, comparaison avec le texte actuel, trois choix
    function replaceWord(r, b, actions) {
      const p = wordPanel(b, actions, "Remplacer par un nouveau Word");
      p.say("");
      const input = el("input"); input.type = "file"; input.accept = ".docx"; input.id = "lt-word-file";
      const lab = el("label", null, "Nouveau Word (.docx, 20 Mo au plus) "); lab.append(input);
      p.body.append(el("p", "muted", "Le texte du nouveau Word est comparé au texte actuel avant tout enregistrement. Le nom de fichier de la lettre ne change pas ; l'ancien état reste dans l'historique."), lab);
      p.bar.append(btn("Annuler", "btn btn-outline", p.close));
      const view = el("div", "lt-word-view");
      p.body.append(view);
      input.addEventListener("change", async () => {
        const file = input.files[0];
        input.value = "";
        if (file) await compareFile(file);
      });
      async function compareFile(file) {
        view.replaceChildren();
        if (!/\.docx$/i.test(file.name)) return p.say("Choisissez un fichier Word (.docx).", "error");
        if (file.size > MAX_DOCX) return p.say("Fichier trop volumineux : 20 Mo au plus.", "error");
        const sig = new Uint8Array(await file.slice(0, 4).arrayBuffer());
        if (sig[0] !== 0x50 || sig[1] !== 0x4b || sig[2] !== 3 || sig[3] !== 4) return p.say("Ce fichier n'est pas un document Word (.docx) valide.", "error");
        p.say("Lecture du Word et comparaison…");
        let parsed, fresh;
        try {
          const deps = await wordDeps();
          parsed = await window.LetterParse.fromDocx(file, deps.mammoth);
          const { data, error } = await sb.from("letters").select("id, title, html, drugs, updated_at").eq("id", r.id).single();
          if (error || !data) throw new Error(error ? error.message : "lettre introuvable");
          fresh = data;
        } catch (e) { return p.say("Lecture impossible : " + (e.message || e), "error"); }
        const res = window.LetterDiff.compare(fresh.html || "", parsed.html);
        const dc = drugsTable(fresh.drugs || [], parsed.drugs);
        const kids = [el("h4", null, `Fichier : ${file.name}`), el("p", null, window.LetterDiff.summary(res))];
        (parsed.warnings || []).forEach((w) => kids.push(el("p", "ug-note ug-attn", "Attention : " + w + ".")));
        const lostTable = (fresh.drugs || []).length > 0 && parsed.drugs.length === 0;
        if (lostTable) kids.push(el("p", "ug-note ug-attn", "Le tableau des médicaments n'est plus reconnu dans ce Word : enregistrer le texte viderait la liste des médicaments indexés."));
        if (parsed.title && parsed.title !== fresh.title) kids.push(el("p", "muted", `Première ligne du nouveau Word : « ${parsed.title} ». Le titre de la lettre n'est pas modifié.`));
        if (!res.tooLong) {
          kids.push(window.LetterDiff.legend(document));
          const cols = el("div", "lt-cmp");
          const left = el("section"), right = el("section");
          left.setAttribute("aria-label", "Texte actuel"); right.setAttribute("aria-label", "Texte du nouveau Word");
          left.append(el("h4", null, "Texte actuel"), window.LetterDiff.render(res, { doc: document, side: "a" }));
          right.append(el("h4", null, "Texte du nouveau Word"), window.LetterDiff.render(res, { doc: document, side: "b" }));
          cols.append(left, right);
          kids.push(cols);
        }
        kids.push(el("h4", null, "Médicaments, avant et après"), dc.changes ? el("p", null, `${plur(dc.changes, "ligne diffère", "lignes diffèrent")}.`) : el("p", "muted", "Aucun écart dans le tableau des médicaments."));
        const wrap = el("div", "lg-wrap"); wrap.append(dc.table); kids.push(wrap);
        const reason = `Word déposé : ${file.name}`.slice(0, 200);
        const save = async (withText, trigger) => {
          if (withText && lostTable && !(await OnconicDialog.confirm("Le tableau des médicaments n'est plus reconnu : la liste des médicaments indexés de la lettre sera vidée. Enregistrer quand même ?", { confirmLabel: "Enregistrer", danger: true, title: "Tableau des médicaments" }))) return;
          trigger.disabled = true; p.say("Enregistrement…");
          // Word seul : le texte reste ; s'il n'y a aucun écart de mots, le texte actuel est renvoyé pour que le Word reste « à jour »
          const keepsCurrent = !withText && !(res.tooLong || res.added || res.removed);
          const args = withText ? { p_html: parsed.html, p_drugs: parsed.drugs } : { p_html: keepsCurrent ? fresh.html : null, p_drugs: null };
          const { error } = await sb.rpc("letters_save_word", Object.assign({ p_id: r.id, p_docx: parsed.docx, p_base: fresh.updated_at, p_reason: reason }, args));
          if (!error) { if (ctx.say) ctx.say(`Word déposé sur « ${r.title} »${withText ? " avec son texte" : keepsCurrent ? " (aucun écart de mots : la lettre reste à jour)" : " (texte inchangé : la lettre est signalée « Word périmé »)"}.`, "ok"); return ctx.refresh(); }
          trigger.disabled = false;
          if (error.code !== "40001" && !/conflit/.test(error.message || "")) return p.say(writeError(error), "error");
          p.say("Enregistrement refusé : la lettre a été modifiée par une autre personne. Rien n'a été écrasé.", "error");
          const c = await choose("Lettre modifiée par une autre personne", "Cette lettre a été modifiée depuis l'ouverture de la comparaison. Relancez la comparaison pour voir le texte à jour.", [["Copier le texte du nouveau Word", "copy"], ["Relancer la comparaison", "again", "btn"], ["Rester ici", "stay"]]);
          if (c === "again") compareFile(file);
          else if (c === "copy") { try { await navigator.clipboard.writeText(window.LetterDiff.text(parsed.html)); p.say("Texte du nouveau Word copié dans le presse-papiers.", "ok"); } catch { p.say("Copie impossible.", "error"); } }
        };
        const both = btn("Enregistrer le Word et le texte", "btn", () => save(true, both));
        const only = btn("Enregistrer le Word seulement", "btn btn-outline", () => save(false, only));
        both.disabled = !parsed.html.trim();
        p.bar.replaceChildren(both, only, btn("Annuler", "btn btn-outline", p.close));
        view.replaceChildren(...kids);
        p.say("Comparaison prête : rien n'est enregistré tant que vous n'avez pas choisi.");
        both.focus();
      }
      input.focus();
    }

    // Sélecteur de clinique du formulaire : seulement les cliniques que l'on administre
    function clinicOptions(sel, current, officialOnly) {   // officialOnly : lots, la destination doit figurer dans la liste officielle
      const known = new Set(BLOCS.flatMap(([, l]) => l).map(norm));
      const others = officialOnly ? [] : [...new Set(ctx.clinics().filter((c) => c && !known.has(norm(c))))].sort();
      const groups = BLOCS.concat(others.length ? [["Autres", others]] : []).map(([bloc, list]) => [bloc, list.filter(ctx.canClinic)]).filter(([, list]) => list.length).map(([bloc, list]) => {
        const g = el("optgroup");
        g.label = bloc;
        g.append(...list.map((c) => { const o = el("option", null, c); o.value = c; return o; }));
        return g;
      });
      const first = el("option", null, "Choisir…");
      first.value = "";
      sel.replaceChildren(first, ...groups);
      sel.value = ([...sel.options].find((o) => norm(o.value) === norm(current)) || first).value;
    }

    // Formulaire d'une lettre : nouvelle (row issu du Word) ou existante (opts.existing)
    function editor(row, opts = {}) {
      const ex = opts.existing;
      const f = el("form", "lt-editor");
      f.noValidate = true;
      const field = (name, label, value, list) => {
        const l = el("label", null, label);
        const i = el("input");
        i.name = name; i.value = value || ""; i.autocomplete = "off";
        if (list) i.setAttribute("list", list);
        l.append(i);
        return l;
      };
      const head = el("div", "lt-editor-head");
      head.append(el("strong", null, row.file));
      head.append(el("span", "ug-badge " + (ex && !opts.fromDrop ? "" : ex ? "ug-warn" : "lt-new"),
        ex && !opts.fromDrop ? "Modification" : ex ? "Remplace la lettre existante" : "Nouvelle lettre"));
      f.append(head);
      if (row.drugs && opts.fromDrop) {
        const d = el("p", "lt-drugs");
        d.append(el("span", "muted", "Lu dans la lettre : "));
        row.drugs.forEach((x, i) => { if (i) d.append(" · "); d.append(el("strong", null, x.substance), ` ${x.brand}${x.code ? " — " + x.code : ""}`); });
        if (!row.drugs.length) d.append("aucun médicament reconnu");
        f.append(d);
      }
      (row.warnings || []).forEach((w) => f.append(el("p", "ug-note ug-attn", "Attention : " + w)));
      const src = ex || row;
      const grid = el("div", "lt-editor-grid");
      grid.append(
        field("title", "Titre", src.title),
        (() => {
          const l = el("label", null, "Clinique");
          const sel = el("select");
          sel.name = "clinic";
          clinicOptions(sel, src.clinic || ctx.lastClinic() || "");
          l.append(sel);
          return l;
        })(),
        field("diagnosis", "Diagnostic", src.diagnosis, "dx-list"),
        field("markers", "Drivers / marqueurs (séparés par « ; »)", src.markers, "mk-list"),
        field("trial", "Étude(s) de référence", src.trial),
        field("keywords", "Mots-clés (séparés par « ; »)", src.keywords),
        field("note", "Remarque interne", src.note)
      );
      f.append(grid);
      const lines = el("fieldset", "lt-editor-lines");
      lines.append(el("legend", null, "Lignes thérapeutiques"));
      for (const [id, label] of LINES) {
        const l = el("label", "lt-check");
        const c = el("input");
        c.type = "checkbox"; c.name = "lines"; c.value = id; c.checked = (src.lines || []).includes(id);
        l.append(c, " " + label);
        lines.append(l);
      }
      f.append(lines);
      const msg = el("p", "form-msg");
      msg.setAttribute("role", "status");
      const bar = el("div", "btn-row");
      const save = el("button", "btn", "Enregistrer");
      save.type = "submit";
      const cancel = el("button", "btn btn-outline", "Annuler");
      cancel.type = "button";
      cancel.addEventListener("click", () => f.remove());
      bar.append(save, cancel);
      f.append(bar, msg);
      f.addEventListener("submit", async (e) => {
        e.preventDefault();
        const fd = new FormData(f);
        const payload = {
          title: (fd.get("title") || "").trim(), clinic: (fd.get("clinic") || "").trim() || null,
          diagnosis: (fd.get("diagnosis") || "").trim() || null, markers: splitList(fd.get("markers")).join(" ; ") || null,
          trial: splitList(fd.get("trial")).join(" ; ") || null, keywords: splitList(fd.get("keywords")).join(" ; ") || null,
          note: (fd.get("note") || "").trim() || null, lines: fd.getAll("lines")
        };
        if (!payload.title) { msg.className = "form-msg error"; msg.textContent = "Le titre est obligatoire."; return; }
        if (!payload.clinic) { msg.className = "form-msg error"; msg.textContent = "Choisissez une clinique."; return; }
        if (!payload.lines.length) { msg.className = "form-msg error"; msg.textContent = "Cochez au moins une ligne thérapeutique."; return; }
        if (ex) payload.id = ex.id;
        if (opts.fromDrop) Object.assign(payload, { file: row.file, html: row.html, drugs: row.drugs, docx: row.docx });
        save.disabled = true;
        msg.className = "form-msg"; msg.textContent = "Enregistrement…";
        const { error } = await sb.rpc("letters_upsert", { p_row: payload });
        save.disabled = false;
        if (error) { msg.className = "form-msg error"; msg.textContent = "Refusé : " + error.message; return; }
        f.remove();
        ctx.afterSave(payload);
        await ctx.refresh();
      });
      return f;
    }

    // ----- Statut et révision (page de gestion) -----
    function statusPanel(r, b) {
      const box = el("section", "lt-status");
      box.setAttribute("aria-label", "Statut et révision");
      const msg = el("p", "form-msg"); msg.setAttribute("role", "status"); msg.setAttribute("aria-live", "polite");
      const say = (t, cls) => { msg.className = "form-msg" + (cls ? " " + cls : ""); msg.textContent = t; };
      const last = el("p", "muted", "");
      box.append(el("h3", null, "Statut et révision"), (() => { const p = el("p", "lt-status-pills"); p.append(statusPill(r.status), " ", reviewPill(r.review_due)); return p; })(), last);
      sb.rpc("letters_review_info", { p_id: r.id }).then(({ data }) => {
        if (!data || !data.reviewed_at) { last.textContent = "Aucune relecture enregistrée."; return; }
        last.textContent = `Dernière relecture le ${LR().fmtDay(new Date(data.reviewed_at).toLocaleDateString("sv-SE", { timeZone: "Europe/Zurich" }))}${data.reviewed_by_name ? " par " + data.reviewed_by_name : ""}.`;
      }, () => { last.textContent = ""; });
      if (!ctx.canManage(r)) { box.append(el("p", "muted", "Vous ne gérez pas la clinique de cette lettre : statut et relecture en lecture seule.")); return box; }
      const fail = async (error) => {
        if (error.code === "40001" || /conflit/.test(error.message || "")) {
          // le panneau est reconstruit par le rechargement : le message vit aussi hors de lui
          const t = "La lettre a été modifiée par une autre personne : elle est rechargée, recommencez.";
          say(t, "error"); if (ctx.say) ctx.say(t, "error");
          await ctx.refresh();
          return;
        }
        say(error.code === "42501" ? "Droit refusé : vous n'administrez pas la clinique de cette lettre." : "Enregistrement impossible : " + (error.message || "erreur réseau") + ".", "error");
      };
      // Statut : liste et bouton (aucun changement à la simple navigation au clavier dans la liste)
      const sel = el("select");
      sel.id = "lt-status-sel"; sel.setAttribute("aria-label", "Nouveau statut");
      LR().STATUS.forEach(([v, l]) => sel.append(new Option(l, v)));
      sel.value = r.status || "active";
      const lab = el("label", null, "Statut "); lab.append(sel);
      const go = btn("Enregistrer le statut", "btn btn-outline", async () => {
        if (sel.value === (r.status || "active")) return say("Le statut est déjà celui-ci.");
        if (sel.value === "archived" && !(await OnconicDialog.confirm(`Archiver la lettre « ${r.title} » ? Elle disparaît de la consultation des médecins ; vous pourrez la réactiver depuis cette fiche.`, { confirmLabel: "Archiver", danger: true, title: "Archiver la lettre" }))) return;
        go.disabled = true; say("Enregistrement…");
        const { data, error } = await sb.rpc("letters_set_status", { p_ids: [r.id], p_status: sel.value, p_reason: null });
        go.disabled = false;
        if (error) return fail(error);
        if (!data.applied) return say("Aucun changement : " + (data.skipped[0] && data.skipped[0].reason === "droit" ? "clinique non gérée." : "la lettre a déjà ce statut."), "error");
        if (ctx.say) ctx.say(`Statut de « ${r.title} » : ${(LR().STATUS_LABEL[sel.value] || sel.value).toLowerCase()}.`, "ok");
        await ctx.refresh();
      });
      const row1 = el("div", "btn-row lt-status-row"); row1.append(lab, go);
      // Relecture : durée proposée, note facultative
      const note = el("input"); note.maxLength = 200; note.autocomplete = "off"; note.setAttribute("aria-label", "Note de relecture (facultatif)"); note.placeholder = "ex. limitation LS vérifiée";
      const nl = el("label", null, "Note de relecture (facultatif) "); nl.append(note);
      const grp = el("div", "btn-row lt-status-row"); grp.setAttribute("role", "group"); grp.setAttribute("aria-label", "Marquer comme relue, prochaine révision dans");
      const review = async (months, label, trigger) => {
        grp.querySelectorAll("button").forEach((x) => { x.disabled = true; });
        say("Enregistrement…");
        const { error } = await sb.rpc("letters_mark_reviewed", { p_id: r.id, p_months: months, p_base: r.updated_at, p_note: note.value.trim() || null });
        grp.querySelectorAll("button").forEach((x) => { x.disabled = false; });
        if (error) return fail(error);
        if (ctx.say) ctx.say(`« ${r.title} » marquée comme relue (${label}).`, "ok");
        await ctx.refresh();
      };
      for (const [m, label] of [[6, "6 mois"], [12, "12 mois"], [24, "24 mois"], [null, "Sans échéance"]]) {
        const x = btn(label, "btn btn-outline", () => review(m, label === "Sans échéance" ? "sans échéance" : "prochaine révision dans " + label, x));
        x.setAttribute("aria-label", `Marquer comme relue, prochaine révision : ${label === "Sans échéance" ? "sans échéance" : "dans " + label}`);
        grp.append(x);
      }
      box.append(row1, el("p", "muted", "Les médecins ne voient que les lettres actives. Une échéance dépassée n'empêche pas d'utiliser la lettre."), nl, el("p", "lt-status-h", "Marquer comme relue, prochaine révision dans :"), grp, msg);
      return box;
    }

    // Fiche d'une lettre avec ses actions (r : id, file, title, clinic, note, html, ...)
    function detail(r) {
      const b = el("div", "ug-body");
      if (ctx.usage) ctx.usage.touch(r);   // lettre ouverte (6b, appel silencieux)
      if (r.note) b.append(el("p", "ug-note ug-attn", r.note));
      // Texte modifié depuis le dépôt du Word : le Word reste disponible, mais ne reflète plus le texte
      const stale = r.docx_current === false;
      if (stale) b.append(el("p", "ug-note ug-attn", "Le Word enregistré ne correspond plus au texte modifié."));
      const actions = el("div", "btn-row lt-actions");
      const copyBtn = el("button", "btn btn-navy ug-copy", "Copier la lettre");
      copyBtn.type = "button";
      copyBtn.addEventListener("click", () => copy(r, copyBtn));
      const dl = el("button", "btn btn-outline ug-copy", "Télécharger le Word");
      dl.type = "button";
      if (stale) dl.title = "Word d'origine, avant les dernières modifications du texte";
      dl.addEventListener("click", () => download(r, dl));
      const starBtn = ctx.usage && ctx.usage.star(r);
      if (starBtn) actions.append(starBtn);
      actions.append(copyBtn);
      // Zones « [...] » à compléter dans le navigateur (6a) ; rien n'est enregistré ni envoyé
      if (window.LettersCompleter && window.LetterParse.textZones(r.html).length) {
        const fill = el("button", "btn btn-outline ug-copy", "Compléter");
        fill.type = "button";
        fill.addEventListener("click", () => window.LettersCompleter.open({ html: r.html, copy: copyHtml, word: window.LetterDocx ? (h) => filledWord(r, h) : null }));
        actions.append(fill);
      }
      actions.append(dl);
      if (ctx.canManage(r)) {
        if (ctx.editText) {
          const text = el("button", "btn btn-outline ug-copy", "Modifier le texte");
          text.type = "button";
          text.addEventListener("click", () => ctx.editText(r));
          actions.append(text);
        }
        const edit = el("button", "btn btn-outline ug-copy", "Modifier");
        edit.type = "button";
        edit.addEventListener("click", () => { if (!b.querySelector(".lt-editor")) b.insertBefore(editor(r, { existing: r }), actions.nextSibling); });
        const del = el("button", "btn btn-outline ug-copy lt-danger", "Supprimer");
        del.type = "button";
        del.addEventListener("click", () => remove(r));
        const hist = el("button", "btn btn-outline ug-copy", "Historique");
        hist.type = "button";
        hist.addEventListener("click", () => history(r, b, actions));
        actions.append(edit, del, hist);
        if (ctx.word && window.LetterDocx && window.LetterDiff) {
          const regenBtn = el("button", "btn " + (stale ? "" : "btn-outline ") + "ug-copy", "Régénérer le Word");
          regenBtn.type = "button";
          regenBtn.addEventListener("click", () => regen(r, b, actions));
          const replBtn = el("button", "btn btn-outline ug-copy", "Remplacer par un nouveau Word");
          replBtn.type = "button";
          replBtn.addEventListener("click", () => replaceWord(r, b, actions));
          actions.append(regenBtn, replBtn);
        }
      }
      if (ctx.status && r.status && window.LetterReview) b.append(statusPanel(r, b));
      const letter = el("article", "lt-letter");
      // HTML déjà nettoyé à l'import ; nettoyé encore ici par sécurité
      letter.innerHTML = window.LetterParse.sanitize(r.html);
      const report = ctx.usage && ctx.usage.reportBox(r);
      b.append(actions, ...(report ? [report] : []), letter);
      return b;
    }

    return { detail, editor, restore, clinicOptions };
  }

  // Listes de suggestions des champs Diagnostic et Marqueurs (datalist dx-list et mk-list), lues par pages de 1000
  async function loadSuggestions(sb) {
    const dx = [], mk = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await sb.from("letters").select("diagnosis, markers").order("position").order("id").range(from, from + 999);
      if (error) return;
      (data || []).forEach((r) => { if (r.diagnosis) dx.push(r.diagnosis); (r.markers || "").split(";").forEach((m) => { if (m.trim()) mk.push(m.trim()); }); });
      if (!data || data.length < 1000) break;
    }
    const fill = (id, values) => { const box = document.getElementById(id); if (box) box.replaceChildren(...[...new Set(values)].sort().map((v) => { const o = el("option"); o.value = v; return o; })); };
    fill("dx-list", dx); fill("mk-list", mk);
  }

  window.LettersActions = { create, statusPill, reviewPill, loadSuggestions, exportRows, loadScript, art71Of, art71Badges, BLOCS, norm, el, badge, plur, splitList, LINES, LINE_LABEL };
})();
