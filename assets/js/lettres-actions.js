// Lettres d'assurance : actions sur une lettre, partagées par la page de consultation (lettres.js) et la page de gestion
// (lettres-gestion.js) : copier, Word, historique, restauration, modification des champs, suppression, export de l'index.
// Tout est construit avec createElement et textContent ; le serveur contrôle les droits, l'interface n'affiche que les boutons utiles.
(function () {
  const EXCELJS = "https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js";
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
  //         afterSave(payload) (après un enregistrement du formulaire), editText(r) (facultatif : ouvre l'éditeur du texte) }
  function create(ctx) {
    const { sb } = ctx;

    async function copy(r, btn) {
      const html = window.LetterParse.sanitize(r.html).replace(/<table>/g, '<table border="1" cellpadding="4" cellspacing="0">');
      const plain = new DOMParser().parseFromString(r.html, "text/html").body.innerText;
      try {
        if (window.ClipboardItem) {
          await navigator.clipboard.write([new ClipboardItem({
            "text/html": new Blob([html], { type: "text/html" }),
            "text/plain": new Blob([plain], { type: "text/plain" })
          })]);
        } else await navigator.clipboard.writeText(plain);
        btn.textContent = "Copiée";
      } catch { btn.textContent = "Copie impossible"; }
      setTimeout(() => (btn.textContent = "Copier la lettre"), 1500);
    }

    async function download(r, btn) {
      btn.disabled = true;
      const { data, error } = await sb.from("letters").select("docx").eq("id", r.id).single();
      btn.disabled = false;
      if (error || !data || !data.docx) { btn.textContent = "Indisponible"; return; }
      const bin = atob(data.docx);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }));
      const a = el("a");
      a.href = url; a.download = r.file;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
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

    // Historique des versions d'une lettre, sous les boutons
    async function history(r, b, actions) {
      const old = b.querySelector(".lt-history");
      if (old) return old.remove();
      const box = el("div", "lt-history", "Chargement…");
      b.insertBefore(box, actions.nextSibling);
      const { data, error } = await sb.rpc("letters_history", { p_letter: r.id });
      if (error) { box.className = "lt-history form-msg error"; box.textContent = "Historique indisponible : " + error.message; return; }
      const ul = el("ul", "lt-issues");
      (data || []).forEach((v, i) => {
        const d = new Date(v.created_at);
        // Version créée par un lot : « lot n° X : description » (le motif la contient déjà ; sinon le numéro est ajouté)
        const reason = v.reason || "modification";
        const lot = v.batch_id && !reason.includes(`lot n° ${v.batch_id}`) ? ` (lot n° ${v.batch_id})` : "";
        const li = el("li", null, `Version ${v.n} : ${d.toLocaleDateString("fr-CH")} ${d.toLocaleTimeString("fr-CH", { hour: "2-digit", minute: "2-digit" })}, ${v.author || "système"}, ${reason}${lot} `);
        if (i) {
          const btn = el("button", "btn btn-outline", "Restaurer");
          btn.type = "button";
          btn.addEventListener("click", () => restore(v.version_id, r.title, `la version ${v.n}`));
          li.append(btn);
        }
        ul.append(li);
      });
      box.replaceChildren(ul);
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

    // Fiche d'une lettre avec ses actions (r : id, file, title, clinic, note, html, ...)
    function detail(r) {
      const b = el("div", "ug-body");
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
      actions.append(copyBtn, dl);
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
      }
      const letter = el("article", "lt-letter");
      // HTML déjà nettoyé à l'import ; nettoyé encore ici par sécurité
      letter.innerHTML = window.LetterParse.sanitize(r.html);
      b.append(actions, letter);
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

  window.LettersActions = { create, loadSuggestions, exportRows, loadScript, art71Of, art71Badges, BLOCS, norm, el, badge, plur, splitList, LINES, LINE_LABEL };
})();
