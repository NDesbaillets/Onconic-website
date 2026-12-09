// Lettres types de demande de garantie : recherche dans les lettres importées (table letters).
// Tout se passe dans le navigateur : les lettres sont chargées une fois, puis filtrées localement.
(function () {
  const cfg = window.ONCONIC_CONFIG || {};
  const sb = window.supabase && cfg.supabaseUrl ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey) : null;
  const EXCELJS = "https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js";
  const MAMMOTH = "https://cdn.jsdelivr.net/npm/mammoth@1.8.0/mammoth.browser.min.js";
  const LINES = window.LetterParse.LINES;
  const LINE_LABEL = Object.fromEntries(LINES);

  const A = window.LettersActions;
  const { BLOCS, el, badge, loadScript } = A;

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

  // Le serveur refuse de toute façon : ces fonctions ne servent qu'à n'afficher que les boutons utiles
  const canClinic = (c) => state.myClinics === null || (!!c && state.myClinics.some((m) => norm(m) === norm(c)));
  const canManage = (r) => canClinic(r.clinic);
  // Actions sur une lettre (module partagé avec la page de gestion)
  const actions = A.create({
    sb, canManage, canClinic, refresh: () => refresh(),
    clinics: () => state.rows.map((r) => r.clinic),
    lastClinic: () => state.lastClinic,
    afterSave: (payload) => {
      state.lastClinic = payload.clinic;
      $("lt-drop-msg").className = "form-msg ok";
      $("lt-drop-msg").textContent = `« ${payload.title} » enregistrée.`;
    }
  });

  function prepare(rows) {
    rows.forEach((r) => {
      const drugs = r.drugs.map((d) => [d.substance, d.brand, d.company, d.code].join(" ")).join(" ");
      r._title = norm(r.title);
      r._hay = expand([r.title, r.file, r.diagnosis, r.markers, r.trial, r.keywords, drugs].join(" "));
      r._dx = expand([r.diagnosis, r.title].join(" "));
      // Marqueurs positifs seulement : « EGFR/ALK négatif » ne répond pas à la recherche « EGFR »
      r._mk = (r.markers || "").split(";").map((m) => expand(m));
      r._routes = [...new Set(r.drugs.map((d) => d.route))];
      r._art71 = A.art71Of(r.drugs);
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
    r._art71.forEach((a) => meta.append(badge(`Art. 71${a} OAMal`, "ug-warn")));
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
    d.append(actions.detail(r));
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

  // Sélecteur de clinique du filtre (avec « Toutes » et le nombre de lettres) ; celui du formulaire est dans lettres-actions.js
  function fillClinics(sel) {
    const count = (c) => state.rows.filter((r) => norm(r.clinic) === norm(c)).length;
    const known = new Set(BLOCS.flatMap(([, l]) => l).map(norm));
    const others = [...new Set(state.rows.map((r) => r.clinic).filter((c) => c && !known.has(norm(c))))].sort();
    const opt = (c) => {
      const o = el("option", null, `${c} (${count(c)})`);
      o.value = norm(c);
      if (!count(c)) o.disabled = true;
      return o;
    };
    const groups = BLOCS.concat(others.length ? [["Autres", others]] : []).filter(([, list]) => list.length).map(([bloc, list]) => {
      const g = el("optgroup");
      g.label = bloc;
      g.append(...list.map(opt));
      return g;
    });
    const first = el("option", null, `Toutes les cliniques (${state.rows.length})`);
    first.value = "";
    sel.replaceChildren(first, ...groups);
    sel.value = state.clinic;
  }

  function setupFilters() {
    chips("ug-lines", LINES, "line", "Toutes lignes");
    const clinics = [...new Set(state.rows.map((r) => r.clinic).filter(Boolean))].sort();
    fillClinics($("f-clinic"));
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
  // Lecture par pages de 1000 (limite de l'API) jusqu'à épuisement : aucune lettre ne disparaît au-delà de 1000
  async function loadRows() {
    const cols = "id, position, file, title, clinic, diagnosis, markers, lines, trial, keywords, note, drugs, html";
    const rows = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await sb.from("letters").select(cols).order("position").order("id").range(from, from + 999);
      if (error) return null;
      rows.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
    const { data: meta } = await sb.from("letters_meta").select("source_file, imported_at, row_count").maybeSingle();
    if (meta) {
      const d = new Date(meta.imported_at);
      $("ug-source").textContent = `Source : ${meta.source_file}, mis à jour le ${d.toLocaleDateString("fr-CH")} (${plur(meta.row_count, "lettre", "lettres")}).`;
    }
    return rows;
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
      btn.addEventListener("click", async () => { if (await actions.restore(v.version_id, v.title, "la dernière version")) loadTrash(); });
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
        $("lt-editors").prepend(actions.editor(row, { existing, fromDrop: true }));
        ok++;
      }
      msg.className = refused.length ? "form-msg error" : "form-msg";
      msg.textContent = (ok ? `${plur(ok, "lettre", "lettres")} à vérifier puis enregistrer. ` : "")
        + (refused.length ? `Refusé : ${refused.map((x) => `« ${x} »`).join(", ")} existe déjà dans une clinique que vous n'administrez pas.` : "");
    } catch (err) { msg.className = "form-msg error"; msg.textContent = "Lecture impossible : " + err.message; }
  }

  const exportIndex = () => A.exportRows(state.rows);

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
    if (appAdmin) { setupAdmin(); $("lt-manage").hidden = false; }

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
