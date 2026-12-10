// Lettres types de demande de garantie : recherche dans les lettres importées (table letters).
// Tout se passe dans le navigateur : les lettres sont chargées une fois, puis filtrées localement.
(function () {
  const cfg = window.ONCONIC_CONFIG || {};
  const sb = window.supabase && cfg.supabaseUrl ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey) : null;
  const LINES = window.LetterParse.LINES;
  const LINE_LABEL = Object.fromEntries(LINES);

  const A = window.LettersActions;
  const { BLOCS, el, badge, plur } = A;

  const $ = (id) => document.getElementById(id);
  const state = { rows: [], clinic: "", route: "", line: "", sel: null, fav: false };
  let sv = null; // panneau de droite (ordinateur)
  let U = null; // favoris, récentes, signalement (6b) : null tant que la migration n'est pas appliquée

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

  // Consultation seule : aucune action de gestion ici (elles sont dans lettres-gestion.html)
  // usage (6b) : relais vers U, qui n'existe qu'après la lecture des favoris ; sans lui, aucun élément supplémentaire
  const usage = { star: (r) => U && U.star(r), touch: (r) => U && U.touch(r), reportBox: (r) => U && U.reportBox(r) };
  const actions = A.create({ sb, usage, canManage: () => false, canClinic: () => false, refresh: async () => {}, clinics: () => [], lastClinic: () => "", afterSave: () => {} });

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
      if (state.fav && !(U && U.favs().has(r.id))) continue;
      if (!tokens.every((t) => r._hay.includes(t))) continue;
      if (!dx.every((t) => r._dx.includes(t))) continue;
      if (mk.length && !markerHit(r, mk)) continue;
      let score = 0;
      for (const t of tokens) score += r._title.split(" ").includes(t) ? 3 : r._title.includes(t) ? 2 : 1;
      hits.push([score, r]);
    }
    hits.sort((a, b) => b[0] - a[0] || a[1].position - b[1].position);
    render(hits.map((h) => h[1]), tokens.length + dx.length + mk.length > 0 || !!(state.clinic || state.route || state.line || state.fav));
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
    const star = U && U.star(r);
    s.append(head, ...(star ? [star] : []));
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
    fill("mk-list", state.rows.flatMap((r) => (r.markers || "").split(";").map((m) => m.trim())).filter(Boolean));
    setupUsage();
    search();
  }

  // ----- Favoris et lettres récentes (6b) : filtre « Mes favoris », section « Mes lettres » ; tout reste masqué sans la migration -----
  function setupUsage() {
    const on = !!(U && U.on());
    $("ug-fav").hidden = !on;
    $("lt-mine").hidden = !on;
    if (!on) { state.fav = false; return; }
    const b = el("button", "ug-chip", "\u2605 Mes favoris");
    b.type = "button";
    b.setAttribute("aria-pressed", String(state.fav));
    b.addEventListener("click", () => { state.fav = !state.fav; b.setAttribute("aria-pressed", String(state.fav)); search(); });
    $("ug-fav").replaceChildren(b);
    renderMine();
  }
  // Ouvre une lettre depuis « Mes lettres » : panneau de droite sur ordinateur, sous la section sinon (la liste filtrée n'est pas modifiée)
  function openMine(r) {
    if (sv && sv.desktop()) return select(r, true);
    const box = $("lt-mine-view");
    const close = el("button", "btn btn-outline", "Fermer \u2715");
    close.type = "button";
    close.addEventListener("click", () => box.replaceChildren());
    box.replaceChildren(close, el("h2", "sv-title", r.title), actions.detail(r));
    box.scrollIntoView({ block: "nearest" });
  }
  function renderMine() {
    if (!U || !U.on()) return;
    const byId = new Map(state.rows.map((r) => [r.id, r]));   // une lettre devenue invisible (archivée, brouillon) est simplement absente
    const favs = [...U.favs()].map((id) => byId.get(id)).filter(Boolean).sort((a, b) => a.title.localeCompare(b.title, "fr"));
    const recents = U.recents().map((id) => byId.get(id)).filter(Boolean);
    $("lt-mine-count").textContent = ` (${favs.length + recents.length})`;
    const block = (title, list, none) => {
      const h = el("h2", "lt-mine-h", title);
      if (!list.length) return [h, el("p", "muted", none)];
      const ul = el("ul", "lt-mine-list");
      list.forEach((r) => {
        const b = el("button", "lt-mine-item", r.title);
        b.type = "button";
        b.addEventListener("click", () => openMine(r));
        const li = el("li"); li.append(b, el("span", "muted", r.clinic ? ` ${r.clinic}` : ""));
        ul.append(li);
      });
      return [h, ul];
    };
    $("lt-mine-body").replaceChildren(...block("Favoris", favs, "Aucun favori : cliquez sur l'étoile d'une lettre."), ...block("Dernières lettres ouvertes ou copiées", recents, "Aucune lettre récente."));
  }
  function usageChanged() { renderMine(); if (state.fav) search(); }

  // ----- Chargement -----
  // Lecture par pages de 1000 (limite de l'API) jusqu'à épuisement : aucune lettre ne disparaît au-delà de 1000
  async function loadRows() {
    const cols = "id, position, file, title, clinic, diagnosis, markers, lines, trial, keywords, note, drugs, html, docx_current, status";
    const rows = [];
    for (let from = 0; ; from += 1000) {
      const q = (c) => sb.from("letters").select(c).order("position").order("id").range(from, from + 999);
      let { data, error } = await q(cols);
      // Avant les migrations docx_current et statuts : colonnes absentes (42703), on relit sans elles et le Word est tenu pour à jour
      if (error && error.code === "42703") { ({ data, error } = await q(cols.replace(", docx_current, status", ""))); (data || []).forEach((r) => { r.docx_current = true; }); }
      if (error) return null;
      // La consultation ne montre que les lettres actives, aussi pour un administrateur (le serveur ne cache déjà rien aux médecins) ; brouillons et archivées : page de gestion
      rows.push(...(data || []).filter((r) => !r.status || r.status === "active"));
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
    const myClinics = mineErr ? (role === "admin" || (role === "pharmacist" && canUse === true) ? null : []) : mine;
    const appAdmin = myClinics === null || myClinics.length > 0;
    for (const id of ["q", "f-dx", "f-mk"]) $(id).addEventListener("input", search);
    $("f-clinic").addEventListener("change", (e) => { state.clinic = e.target.value; search(); });
    if (appAdmin) $("lt-manage").hidden = false;

    const rows = await loadRows();
    if (!rows || !rows.length) {
      $("ug-status").textContent = appAdmin
        ? "Aucune lettre. Ajoutez-les depuis « Gérer les lettres »."
        : "Cet outil est réservé aux membres du CHUV. Contactez l'administrateur si vous pensez y avoir droit.";
      return;
    }
    $("ug-status").hidden = true;
    $("ug-tool").hidden = false;
    initSv();
    if (window.LettersUsage) { U = window.LettersUsage.create({ sb, uid: data.session.user.id, changed: usageChanged, say: (t) => { $("lt-usage-msg").textContent = t; setTimeout(() => { $("lt-usage-msg").textContent = ""; }, 4000); } }); await U.load(); }
    prepare(rows);
    setupFilters();
    // Recherche transmise par un autre outil (ex. Limitations LS : médicament hors liste)
    const q = new URLSearchParams(location.search).get("q");
    if (q) { $("q").value = q; search(); }
    $("q").focus();
  })();
})();
