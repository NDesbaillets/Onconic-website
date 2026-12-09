// Lettres types de demande de garantie : recherche dans les lettres importées (table letters).
// Tout se passe dans le navigateur : les lettres sont chargées une fois, puis filtrées localement.
(function () {
  const cfg = window.ONCONIC_CONFIG || {};
  const sb = window.supabase && cfg.supabaseUrl ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey) : null;
  const EXCELJS = "https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js";
  const MAMMOTH = "https://cdn.jsdelivr.net/npm/mammoth@1.8.0/mammoth.browser.min.js";
  const LINES = window.LetterParse.LINES;
  const LINE_LABEL = Object.fromEntries(LINES);

  // Cliniques du CHUV, par bloc ; une clinique présente en base mais absente d'ici apparaît sous « Autres »
  const BLOCS = [
    ["Bloc 1", ["Sénologie", "Gynécologie", "Urologie"]],
    ["Bloc 2", ["Thoracique", "Neuro-oncologie", "Mélanome"]],
    ["Bloc 3", ["GI tube", "GI solide", "ORL", "Sarcomes", "Rad-Inter"]]
  ];

  const $ = (id) => document.getElementById(id);
  // myClinics : null = administrateur de toutes les cliniques ; liste = administrateur de ces cliniques ; vide = lecture seule
  const state = { rows: [], clinic: "", route: "", line: "", sel: null, myClinics: [] };
  let sv = null; // panneau de droite (ordinateur)

  const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9+<>≥≤%]+/g, " ").trim();
  // Synonymes usuels : la recherche « NSCLC » trouve « CBNPC », etc.
  const SYN = [["cbnpc", "nsclc", "cpnpc"], ["cppc", "sclc"], ["her2", "erbb2"], ["epidermoide", "squameux", "squamous"]];
  // Synonymes par mot entier (« nsclc » ne doit pas déclencher « sclc »)
  const expand = (s) => {
    let t = norm(s);
    const words = new Set(t.split(" "));
    for (const g of SYN) if (g.some((w) => words.has(w))) t += " " + g.join(" ");
    return t;
  };

  function el(tag, cls, txt) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  }
  const badge = (txt, cls) => el("span", "ug-badge " + (cls || ""), txt);
  // Le serveur refuse de toute façon : ces fonctions ne servent qu'à n'afficher que les boutons utiles
  const canClinic = (c) => state.myClinics === null || (!!c && state.myClinics.some((m) => norm(m) === norm(c)));
  const canManage = (r) => canClinic(r.clinic);

  function prepare(rows) {
    rows.forEach((r) => {
      const drugs = r.drugs.map((d) => [d.substance, d.brand, d.company, d.code].join(" ")).join(" ");
      r._title = norm(r.title);
      r._hay = expand([r.title, r.file, r.diagnosis, r.markers, r.trial, r.keywords, drugs].join(" "));
      r._dx = expand([r.diagnosis, r.title].join(" "));
      // Marqueurs positifs seulement : « EGFR/ALK négatif » ne répond pas à la recherche « EGFR »
      r._mk = (r.markers || "").split(";").map((m) => expand(m));
      r._routes = [...new Set(r.drugs.map((d) => d.route))];
      r._offLabel = r.drugs.some((d) => d.offLabel);
    });
    state.rows = rows;
  }

  function markerHit(r, tokens) {
    const wantNeg = tokens.some((t) => t.startsWith("neg"));
    return tokens.every((t) => r._mk.some((m) => m.includes(t) && (wantNeg || !/negati/.test(m)))
      || (!wantNeg && r._title.includes(t)));
  }

  function search() {
    const tokens = norm($("q").value).split(" ").filter(Boolean);
    const dx = norm($("f-dx").value).split(" ").filter(Boolean);
    const mk = norm($("f-mk").value).split(" ").filter(Boolean);
    const hits = [];
    for (const r of state.rows) {
      if (state.clinic && norm(r.clinic) !== state.clinic) continue;
      if (state.route && !r._routes.includes(state.route)) continue;
      if (state.line && !r.lines.includes(state.line)) continue;
      if (!tokens.every((t) => r._hay.includes(t))) continue;
      if (!dx.every((t) => r._dx.includes(t))) continue;
      if (mk.length && !markerHit(r, mk)) continue;
      let score = 0;
      for (const t of tokens) score += r._title.split(" ").includes(t) ? 3 : r._title.includes(t) ? 2 : 1;
      hits.push([score, r]);
    }
    hits.sort((a, b) => b[0] - a[0] || a[1].position - b[1].position);
    render(hits.map((h) => h[1]), tokens.length + dx.length + mk.length > 0 || !!(state.clinic || state.route || state.line));
  }

  function card(r) {
    const d = el("details", "ug-card lt-card");
    const s = el("summary");
    const head = el("div", "ug-head");
    head.append(el("span", "ug-name", r.title));
    const meta = el("div", "ug-meta");
    r.lines.forEach((l) => meta.append(badge(LINE_LABEL[l] || l)));
    if (r.diagnosis) meta.append(badge(r.diagnosis));
    if (r.markers) r.markers.split(";").map((m) => m.trim()).filter(Boolean).forEach((m) => meta.append(badge(m, "lt-marker")));
    if (r._offLabel) meta.append(badge("Art. 71a OAMal", "ug-warn"));
    head.append(meta);
    const drugs = el("p", "lt-drugs");
    r.drugs.forEach((x, i) => {
      if (i) drugs.append(" · ");
      drugs.append(el("strong", null, x.substance), ` ${x.brand}${x.code ? " — " + x.code : ""}`);
    });
    head.append(drugs);
    if (r.trial) head.append(el("p", "lt-trial", "Étude : " + r.trial));
    s.append(head);
    d.append(s);
    d.addEventListener("toggle", () => { if (d.open && !d.dataset.ready) body(d, r); });
    // Ordinateur : un clic sur le résumé ouvre la lettre dans le panneau de droite, la liste reste en place
    s.addEventListener("click", (e) => { if (sv && sv.desktop()) { e.preventDefault(); select(r); } });
    d.dataset.id = String(r.id);
    if (sv && sv.desktop() && state.sel === r.id) { d.classList.add("is-active"); s.setAttribute("aria-current", "true"); }
    return d;
  }

  // Panneau de détail (ordinateur) : la lettre choisie ; la carte active est marquée dans la liste
  function select(r, scroll) {
    state.sel = r.id;
    sv.open(r.title, (holder) => body(holder, r));
    document.querySelectorAll("#ug-results .lt-card").forEach((d) => {
      const on = d.dataset.id === String(r.id);
      d.classList.toggle("is-active", on);
      const sm = d.querySelector("summary");
      if (on) sm.setAttribute("aria-current", "true"); else sm.removeAttribute("aria-current");
      if (on && scroll) d.scrollIntoView({ block: "nearest" });
    });
  }
  function unselect() {
    state.sel = null;
    document.querySelectorAll("#ug-results .lt-card.is-active").forEach((d) => { d.classList.remove("is-active"); d.querySelector("summary").removeAttribute("aria-current"); });
  }

  function body(d, r) {
    d.dataset.ready = "1";
    const b = el("div", "ug-body");
    if (r.note) b.append(el("p", "ug-note ug-attn", r.note));
    const actions = el("div", "btn-row lt-actions");
    const copyBtn = el("button", "btn btn-navy ug-copy", "Copier la lettre");
    copyBtn.type = "button";
    copyBtn.addEventListener("click", () => copy(r, copyBtn));
    const dl = el("button", "btn btn-outline ug-copy", "Télécharger le Word");
    dl.type = "button";
    dl.addEventListener("click", () => download(r, dl));
    actions.append(copyBtn, dl);
    if (canManage(r)) {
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
    d.append(b);
  }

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

  function render(list, filtered) {
    const out = $("ug-results");
    out.replaceChildren(...list.map(card));
    $("ug-count").textContent = filtered
      ? `${plur(list.length, "lettre", "lettres")} sur ${state.rows.length}`
      : plur(state.rows.length, "lettre", "lettres");
    if (list.length === 1) {
      if (sv && sv.desktop()) { if (state.sel !== list[0].id) select(list[0]); } else out.firstChild.open = true;
    }
  }

  function chips(id, values, key, all) {
    const box = $(id);
    const make = (value, label) => {
      const b = el("button", "ug-chip", label);
      b.type = "button";
      b.setAttribute("aria-pressed", String(state[key] === value));
      b.addEventListener("click", () => {
        state[key] = state[key] === value ? "" : value;
        [...box.children].forEach((c, i) => c.setAttribute("aria-pressed", String(state[key] === (i ? values[i - 1][0] : ""))));
        search();
      });
      return b;
    };
    box.replaceChildren(make("", all), ...values.map(([v, l]) => make(v, l)));
  }

  // Sélecteur de clinique : filtre (avec « Toutes » et le nombre de lettres) ou champ du formulaire admin
  function fillClinics(sel, filter, current) {
    const count = (c) => state.rows.filter((r) => norm(r.clinic) === norm(c)).length;
    const known = new Set(BLOCS.flatMap(([, l]) => l).map(norm));
    const others = [...new Set(state.rows.map((r) => r.clinic).filter((c) => c && !known.has(norm(c))))].sort();
    const opt = (c) => {
      const o = el("option", null, filter ? `${c} (${count(c)})` : c);
      o.value = filter ? norm(c) : c;
      if (filter && !count(c)) o.disabled = true;
      return o;
    };
    // Formulaire : seulement les cliniques que l'on administre
    const groups = BLOCS.concat(others.length ? [["Autres", others]] : []).map(([bloc, list]) => [bloc, filter ? list : list.filter(canClinic)]).filter(([, list]) => list.length).map(([bloc, list]) => {
      const g = el("optgroup");
      g.label = bloc;
      g.append(...list.map(opt));
      return g;
    });
    const first = el("option", null, filter ? `Toutes les cliniques (${state.rows.length})` : "Choisir…");
    first.value = "";
    sel.replaceChildren(first, ...groups);
    sel.value = filter ? state.clinic : ([...sel.options].find((o) => norm(o.value) === norm(current)) || first).value;
  }

  function setupFilters() {
    chips("ug-lines", LINES, "line", "Toutes lignes");
    const clinics = [...new Set(state.rows.map((r) => r.clinic).filter(Boolean))].sort();
    fillClinics($("f-clinic"), true);
    chips("ug-routes", [["IV", "IV"], ["SC", "SC"], ["PO", "Oral"]], "route", "Toutes voies");
    const fill = (id, values) => $(id).replaceChildren(...[...new Set(values)].sort().map((v) => { const o = el("option"); o.value = v; return o; }));
    fill("dx-list", state.rows.map((r) => r.diagnosis).filter(Boolean));
    const mineClinics = clinics.filter(canClinic);
    if (!state.lastClinic && mineClinics.length) {
      const count = (c) => state.rows.filter((r) => r.clinic === c).length;
      state.lastClinic = mineClinics.reduce((a, b) => (count(b) > count(a) ? b : a));
    }
    if (!state.lastClinic && state.myClinics && state.myClinics.length) state.lastClinic = state.myClinics[0];
    fill("mk-list", state.rows.flatMap((r) => (r.markers || "").split(";").map((m) => m.trim())).filter(Boolean));
    search();
  }

  // ----- Administration -----
  function loadScript(src, global) {
    return new Promise((ok, ko) => {
      if (window[global]) return ok();
      const s = document.createElement("script");
      s.src = src; s.onload = ok; s.onerror = () => ko(new Error("chargement de " + global + " impossible"));
      document.head.append(s);
    });
  }

  async function loadRows() {
    const [{ data: rows, error }, { data: meta }] = await Promise.all([
      sb.from("letters").select("id, position, file, title, clinic, diagnosis, markers, lines, trial, keywords, note, drugs, html").order("position").range(0, 999),
      sb.from("letters_meta").select("source_file, imported_at, row_count").maybeSingle()
    ]);
    if (meta) {
      const d = new Date(meta.imported_at);
      $("ug-source").textContent = `Source : ${meta.source_file}, mis à jour le ${d.toLocaleDateString("fr-CH")} (${plur(meta.row_count, "lettre", "lettres")}).`;
    }
    return error ? null : rows || [];
  }

  function initSv() {
    if (sv || !window.SplitView) return;
    sv = window.SplitView.create({ split: $("sv-split"), panel: $("sv-detail"), host: $("sv-body"), empty: $("sv-empty-tpl").content.firstElementChild.cloneNode(true), onClose: unselect });
  }

  async function refresh() {
    const rows = await loadRows();
    if (!rows) return;
    if (rows.length) initSv();
    prepare(rows);
    $("ug-status").hidden = rows.length > 0;
    $("ug-tool").hidden = rows.length === 0;
    setupFilters();
    // Après une modification ou une suppression, la lettre ouverte est relue (ou le panneau vidé si elle n'existe plus)
    if (sv && state.sel != null) {
      const r = state.rows.find((x) => x.id === state.sel);
      if (r) select(r); else { sv.clear(); unselect(); }
    }
  }

  const splitList = (v) => String(v || "").split(";").map((x) => x.trim()).filter(Boolean);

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
        fillClinics(sel, false, src.clinic || state.lastClinic || "");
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
      state.lastClinic = payload.clinic;
      f.remove();
      $("lt-drop-msg").className = "form-msg ok";
      $("lt-drop-msg").textContent = `« ${payload.title} » enregistrée.`;
      await refresh();
    });
    return f;
  }

  async function remove(r) {
    if (!(await OnconicDialog.confirm(`Supprimer définitivement la lettre « ${r.title} » ?`, { confirmLabel: "Supprimer", danger: true }))) return;
    const { error } = await sb.rpc("letters_delete", { p_id: r.id });
    if (error) return OnconicDialog.alert("Suppression refusée : " + error.message, { title: "Action impossible" });
    await refresh();
  }

  // Restauration d'une version (lettre existante ou supprimée) ; true si faite
  async function restore(versionId, title, what) {
    if (!(await OnconicDialog.confirm(`Restaurer ${what} de la lettre « ${title} » ?`, { confirmLabel: "Restaurer" }))) return false;
    const { error } = await sb.rpc("letters_restore", { p_version_id: versionId });
    if (error) { await OnconicDialog.alert("Restauration refusée : " + error.message, { title: "Action impossible" }); return false; }
    await refresh();
    return true;
  }

  // Historique des versions d'une lettre, sous les boutons (admin)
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
      const li = el("li", null, `Version ${v.n} : ${d.toLocaleDateString("fr-CH")} ${d.toLocaleTimeString("fr-CH", { hour: "2-digit", minute: "2-digit" })}, ${v.author || "système"}, ${v.reason || "modification"} `);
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

  // Lettres supprimées (admin) : liste chargée à l'ouverture
  async function loadTrash() {
    const box = $("lt-trash-body");
    box.textContent = "Chargement…";
    const { data, error } = await sb.rpc("letters_trash");
    if (error) { box.className = "form-msg error"; box.textContent = "Lecture impossible : " + error.message; return; }
    box.className = "";
    if (!data.length) { box.textContent = "Aucune lettre supprimée."; return; }
    const ul = el("ul", "lt-issues");
    data.forEach((v) => {
      const li = el("li", null, `${v.title}${v.clinic ? " (" + v.clinic + ")" : ""}, supprimée le ${new Date(v.created_at).toLocaleDateString("fr-CH")} par ${v.author || "système"} `);
      const btn = el("button", "btn btn-outline", "Restaurer");
      btn.type = "button";
      btn.addEventListener("click", async () => { if (await restore(v.version_id, v.title, "la dernière version")) loadTrash(); });
      li.append(btn);
      ul.append(li);
    });
    box.replaceChildren(ul);
  }

  async function dropped(files) {
    const docs = [...files].filter((f) => /\.docx$/i.test(f.name));
    const msg = $("lt-drop-msg");
    if (!docs.length) { msg.className = "form-msg error"; msg.textContent = "Déposez des fichiers Word (.docx)."; return; }
    msg.className = "form-msg"; msg.textContent = "Lecture…";
    try {
      await loadScript(MAMMOTH, "mammoth");
      const refused = [];
      let ok = 0;
      for (const file of docs) {
        const row = await window.LetterParse.fromDocx(file, window.mammoth);
        const existing = state.rows.find((r) => r.file === row.file);
        if (existing && !canManage(existing)) { refused.push(row.file); continue; }
        $("lt-editors").prepend(editor(row, { existing, fromDrop: true }));
        ok++;
      }
      msg.className = refused.length ? "form-msg error" : "form-msg";
      msg.textContent = (ok ? `${plur(ok, "lettre", "lettres")} à vérifier puis enregistrer. ` : "")
        + (refused.length ? `Refusé : ${refused.map((x) => `« ${x} »`).join(", ")} existe déjà dans une clinique que vous n'administrez pas.` : "");
    } catch (err) { msg.className = "form-msg error"; msg.textContent = "Lecture impossible : " + err.message; }
  }

  async function exportIndex() {
    await loadScript(EXCELJS, "ExcelJS");
    const wb = new window.ExcelJS.Workbook();
    const ws = wb.addWorksheet("Lettres");
    ws.columns = [["Fichier", 52], ["Titre", 44], ["Clinique", 14], ["Diagnostic", 28], ["Drivers / marqueurs", 32],
      ["Lignes", 36], ["Étude de référence", 24], ["Mots-clés", 36], ["Remarque", 50]].map(([header, width]) => ({ header, width }));
    ws.getRow(1).font = { bold: true };
    for (const r of state.rows) ws.addRow([r.file, r.title, r.clinic, r.diagnosis, r.markers,
      r.lines.map((l) => LINE_LABEL[l]).join(" ; "), r.trial, r.keywords, r.note]);
    const url = URL.createObjectURL(new Blob([await wb.xlsx.writeBuffer()], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    const a = el("a");
    a.href = url; a.download = `index-lettres-${new Date().toISOString().slice(0, 10)}.xlsx`;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function setupAdmin() {
    $("ug-admin").hidden = false;
    if (state.myClinics) { $("lt-scope").hidden = false; $("lt-scope").textContent = `Vous administrez les lettres de : ${state.myClinics.join(", ")}. Vous lisez toutes les lettres.`; }
    const zone = $("lt-drop"), input = $("lt-drop-input");
    zone.addEventListener("click", () => input.click());
    zone.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } });
    input.addEventListener("change", () => { dropped(input.files); input.value = ""; });
    zone.addEventListener("dragover", (e) => { e.preventDefault(); zone.classList.add("over"); });
    zone.addEventListener("dragleave", () => zone.classList.remove("over"));
    zone.addEventListener("drop", (e) => { e.preventDefault(); zone.classList.remove("over"); dropped(e.dataTransfer.files); });
    $("lt-export").addEventListener("click", exportIndex);
    $("lt-trash").addEventListener("toggle", () => { if ($("lt-trash").open) loadTrash(); });
    // Changement en bloc du nom commercial ou de la firme d'une substance
    if (window.LettersBulk) window.LettersBulk.init({ sb, getRows: () => state.rows.filter(canManage), refresh, sanitize: (h) => window.LetterParse.sanitize(h) });

    // Import complet
    const out = $("ug-import-msg");
    const issues = $("lt-issues");
    let parsed = null;
    const read = async () => {
      parsed = null;
      $("ug-import").disabled = true;
      issues.replaceChildren();
      const index = $("lt-index").files[0], docs = $("lt-docx").files;
      if (!docs.length) return;
      out.className = "form-msg";
      out.textContent = "Lecture des fichiers…";
      try {
        await Promise.all([loadScript(EXCELJS, "ExcelJS"), loadScript(MAMMOTH, "mammoth")]);
        let res;
        if (index) {
          const wb = new window.ExcelJS.Workbook();
          await wb.xlsx.load(await index.arrayBuffer());
          res = await window.LetterParse.build(wb, docs, window.mammoth);
        } else {
          res = { rows: [], errors: [], warnings: [] };
          for (const f of [...docs].filter((x) => /\.docx$/i.test(x.name))) {
            const r = await window.LetterParse.fromDocx(f, window.mammoth);
            r.warnings.forEach((w) => res.warnings.push(`${r.file} : ${w}`));
            delete r.warnings;
            res.rows.push(Object.assign(r, { position: res.rows.length + 1, clinic: state.lastClinic || null, keywords: null, note: null }));
          }
        }
        issues.replaceChildren(...res.errors.map((e) => el("li", "error", e)), ...res.warnings.map((w) => el("li", null, w)));
        if (res.errors.length) throw new Error(`${res.errors.length} erreur(s) à corriger dans le tableur`);
        if (!res.rows.length) throw new Error("aucune lettre");
        parsed = { rows: res.rows, name: index ? index.name : "détection automatique", hasIndex: !!index };
        out.textContent = `${plur(res.rows.length, "lettre prête", "lettres prêtes")} à importer.` + (res.warnings.length ? ` ${plur(res.warnings.length, "remarque", "remarques")} ci-dessous.` : "");
        $("ug-import").disabled = false;
      } catch (err) {
        out.className = "form-msg error";
        out.textContent = "Import impossible : " + err.message;
      }
    };
    $("lt-index").addEventListener("change", read);
    $("lt-docx").addEventListener("change", read);
    $("ug-import").addEventListener("click", async () => {
      if (!parsed || !(await OnconicDialog.confirm(`Importer ${plur(parsed.rows.length, "lettre", "lettres")} ? Les lettres au même nom de fichier seront mises à jour, les autres ajoutées, rien ne sera supprimé.`, { confirmLabel: "Importer" }))) return;
      $("ug-import").disabled = true;
      out.className = "form-msg";
      out.textContent = "Import en cours…";
      const { data, error } = await sb.rpc("letters_sync", { p_rows: parsed.rows, p_source: parsed.name, p_keep_meta: !parsed.hasIndex });
      if (error) {
        out.className = "form-msg error";
        out.textContent = "Import refusé : " + error.message;
        $("ug-import").disabled = false;
        return;
      }
      out.className = "form-msg ok";
      out.textContent = `${plur(data.inserted, "ajoutée", "ajoutées")}, ${plur(data.updated, "mise à jour", "mises à jour")}, ${plur(data.unchanged, "inchangée", "inchangées")}.` + (data.absent ? ` ${plur(data.absent, "lettre en ligne ne figure", "lettres en ligne ne figurent")} pas dans cet import (conservée${data.absent > 1 ? "s" : ""}).` : "");
      await refresh();
    });
  }

  // ----- Démarrage -----
  (async () => {
    if (!sb) return ($("ug-status").textContent = "Service indisponible.");
    const { data } = await sb.auth.getSession();
    if (!data.session) return (location.href = "/fr/the-hive.html");
    $("logout").addEventListener("click", async () => { await sb.auth.signOut(); location.href = "/fr/"; });

    const { data: profile } = await sb.from("profiles").select("role").eq("id", data.session.user.id).single();
    const role = profile ? profile.role : "member";
    const { data: canUse } = await sb.rpc("has_tool", { p_tool: "lettres" });
    // Cliniques gérées : null = toutes (admin, pharmacien autorisé), liste (CDC ou cadre désigné), vide ; repli sur le rôle si la fonction manque
    const { data: mine, error: mineErr } = await sb.rpc("letters_my_clinics");
    state.myClinics = mineErr ? (role === "admin" || (role === "pharmacist" && canUse === true) ? null : []) : mine;
    const appAdmin = state.myClinics === null || state.myClinics.length > 0;
    for (const id of ["q", "f-dx", "f-mk"]) $(id).addEventListener("input", search);
    $("f-clinic").addEventListener("change", (e) => { state.clinic = e.target.value; search(); });
    if (appAdmin) setupAdmin();

    const rows = await loadRows();
    if (!rows || !rows.length) {
      $("ug-status").textContent = appAdmin
        ? "Aucune lettre. Déposez vos lettres Word ci-dessous."
        : "Cet outil est réservé aux membres du CHUV. Contactez l'administrateur si vous pensez y avoir droit.";
      return;
    }
    $("ug-status").hidden = true;
    $("ug-tool").hidden = false;
    initSv();
    prepare(rows);
    setupFilters();
    // Recherche transmise par un autre outil (ex. Limitations LS : médicament hors liste)
    const q = new URLSearchParams(location.search).get("q");
    if (q) { $("q").value = q; search(); }
    $("q").focus();
  })();
})();
