// Lettres d'assurance : page de gestion (administrateurs globaux ou par clinique).
// Filtres et tableau paginé via les RPC letters_list, letters_facets et letters_ids (la RLS de lecture s'applique) ;
// sélection persistante, Word d'une lettre (régénération, dépôt, comparaison de versions : lettres-actions.js), opérations en lot sur la sélection (lettres-bulk.js) et historique des lots avec annulation (lettres-lots.js), export, rapport d'intégrité, outils d'import (tableur et Word, dépôt, export complet, corbeille).
// Statuts (brouillon, active, archivée) et dates de révision : colonnes, filtres, bandeau d'alerte (letters_review_overview), panneau de la lettre.
// Le serveur contrôle tous les droits : l'interface ne limite que ce qui est affiché ou proposé.
(function () {
  const cfg = window.ONCONIC_CONFIG || {};
  const sb = window.supabase && cfg.supabaseUrl ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey) : null;
  const A = window.LettersActions;
  const { el, badge, norm, plur } = A;
  const LR = window.LetterReview;
  const $ = (id) => document.getElementById(id);
  const PAGE = 50;
  const EXCELJS = "https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js";
  const MAMMOTH = "https://cdn.jsdelivr.net/npm/mammoth@1.8.0/mammoth.browser.min.js";
  const ROW_COLS = "id, position, file, title, clinic, diagnosis, markers, lines, trial, keywords, note, drugs, html";
  const COVER = [["ls_code", "Code LS"], ["ls_sans_lim", "LS sans limitation"], ["ls_sans_code", "LS sans code"], ["art71a", "Art. 71a OAMal"],
    ["art71b", "Art. 71b OAMal"], ["art71c", "Art. 71c OAMal"], ["art71d", "Art. 71d OAMal"], ["autre", "Autre"]];
  const COVER_LABEL = Object.fromEntries(COVER);
  const ROUTES = [["IV", "IV"], ["SC", "SC"], ["PO", "Oral"]];
  const INTEGRITY = [["no_drugs", "Sans médicament reconnu"], ["no_clinic", "Sans clinique"], ["no_line", "Sans ligne thérapeutique"],
    ["coverage_autre", "Base de prise en charge « autre »"], ["dup_file", "Noms de fichier en double"],
    ["dup_title", "Titres identiques dans une même clinique"], ["dup_position", "Positions en double"],
    ["word_stale", "Word d'origine périmé (texte modifié depuis)"], ["review_overdue", "Révision échue (lettres actives)"],
    ["batch_open", "Lots interrompus (ouverts depuis plus d'une heure)"]];
  // Filtre -> paramètre d'adresse ; les listes sont séparées par des virgules
  const PARAMS = { q: "q", clinics: "clinic", coverage: "cov", lines: "line", routes: "route", substance: "sub", co_substance: "co",
    brand: "brand", company: "company", diagnosis: "dx", marker: "mk",
    substance_exact: "sub_x", brand_exact: "brand_x", company_exact: "company_x", status: "status", review: "review" };
  // Zone de saisie -> [filtre « contient », filtre exact] ; une valeur choisie dans la liste des décomptes applique le filtre exact
  const SUGGEST = { "lg-sub": ["substance", "substance_exact", "substances"], "lg-brand": ["brand", "brand_exact", "brands"], "lg-company": ["company", "company_exact", "companies"] };
  const LISTS = new Set(["clinics", "coverage", "lines", "routes", "status"]);
  const empty = () => ({ q: "", clinics: [], coverage: [], lines: [], routes: [], substance: "", co_substance: "", brand: "", company: "", diagnosis: "", marker: "", substance_exact: "", brand_exact: "", company_exact: "", status: [], review: "" });

  // my : null = toutes les cliniques ; liste = cliniques gérées
  const state = { f: empty(), sort: "title", page: 0, sel: new Set(), my: [], total: 0, rows: [], open: null, known: new Set(), seq: 0, lastClinic: "", facets: null };
  let sv = null, bulkApi = null, bulkRows = [], actions = null, selSig = "", textEditor = null, lots = null;
  const BULK_COLS = "id, title, clinic, drugs, html, updated_at, lines, trial, keywords, note, diagnosis, markers, docx_current, status, review_due, reviewed_at";

  const canClinic = (c) => state.my === null || (!!c && state.my.some((m) => norm(m) === norm(c)));
  const canManage = (r) => canClinic(r.clinic);
  const setMsg = (id, text, cls) => { const p = $(id); p.className = "form-msg" + (cls ? " " + cls : ""); p.textContent = text; };

  // ----- Adresse -----
  function readUrl() {
    const u = new URLSearchParams(location.search);
    for (const [k, p] of Object.entries(PARAMS)) {
      if (!u.has(p)) continue;
      const v = u.get(p);
      state.f[k] = LISTS.has(k) ? v.split(",").map((x) => x.trim()).filter(Boolean) : v;
    }
    // Administrateur par clinique : ses cliniques par défaut, sauf choix explicite dans l'adresse
    if (!u.has("clinic") && state.my && state.my.length) state.f.clinics = [...state.my];
    if (/^-?(title|clinic|updated_at|position|review_due)$/.test(u.get("sort") || "")) state.sort = u.get("sort");
    state.page = Math.max(0, (parseInt(u.get("page"), 10) || 1) - 1);
  }
  function writeUrl() {
    const u = new URLSearchParams();
    for (const [k, p] of Object.entries(PARAMS)) {
      const v = state.f[k];
      if (LISTS.has(k)) { if (v.length || (k === "clinics" && state.my && state.my.length)) u.set(p, v.join(",")); } else if (v) u.set(p, v);
    }
    if (state.sort !== "title") u.set("sort", state.sort);
    if (state.page) u.set("page", String(state.page + 1));
    const qs = u.toString();
    history.replaceState(null, "", location.pathname + (qs ? "?" + qs : ""));
  }
  function serverFilters(managed) {
    const o = {};
    for (const [k, v] of Object.entries(state.f)) if (LISTS.has(k) ? v.length : v.trim()) o[k] = LISTS.has(k) ? v : v.trim();
    if (managed) o.managed = true;
    return o;
  }

  // ----- Filtres -----
  function group(box, options, key) {
    // options : [[valeur, libellé, n]] ; les cases se mettent à jour sur place tant que la liste des valeurs ne change pas
    const sig = options.map((o) => o[0]).join("\u0001");
    if (box.dataset.sig !== sig) {
      box.dataset.sig = sig;
      box.replaceChildren(...options.map(([v, label]) => {
        const l = el("label", "lg-check");
        const c = el("input");
        c.type = "checkbox"; c.value = v; c.dataset.key = key;
        const t = el("span", "lg-check-label", label);
        const n = el("span", "muted lg-n");
        l.append(c, t, n);
        return l;
      }));
    }
    [...box.children].forEach((l, i) => {
      const c = l.querySelector("input"), [, , n] = options[i];
      c.checked = state.f[key].some((x) => key === "clinics" ? norm(x) === norm(c.value) : x === c.value);
      c.disabled = n === 0 && !c.checked;
      l.querySelector(".lg-n").textContent = ` (${n})`;
    });
  }
  const countOf = (arr, v, same) => { const x = (arr || []).find((o) => same(o.v, v)); return x ? x.n : 0; };

  function renderFacets(fc) {
    state.facets = fc;
    (fc.clinics || []).forEach((c) => state.known.add(c.v));
    const clinicNames = [...new Set([...(fc.clinics || []).map((c) => c.v), ...state.f.clinics])].sort((a, b) => a.localeCompare(b, "fr"));
    group($("lg-f-clinics"), clinicNames.map((c) => [c, c, countOf(fc.clinics, c, (a, b) => norm(a) === norm(b))]), "clinics");
    group($("lg-f-coverage"), COVER.map(([v, l]) => [v, l, countOf(fc.coverage, v, (a, b) => a === b)]), "coverage");
    group($("lg-f-lines"), A.LINES.map(([v, l]) => [v, l, countOf(fc.lines, v, (a, b) => a === b)]), "lines");
    group($("lg-f-routes"), ROUTES.map(([v, l]) => [v, l, countOf(fc.routes, v, (a, b) => a === b)]), "routes");
    group($("lg-f-status"), LR.STATUS.map(([v, l]) => [v, l, countOf(fc.statuses, v, (a, b) => a === b)]), "status");
    renderReview(fc.review);
    const fill = (id, list) => $(id).replaceChildren(...(list || []).map((x) => { const o = el("option", null, `${x.n} lettre${x.n > 1 ? "s" : ""}`); o.value = x.v; return o; }));
    fill("lg-dl-substances", fc.substances); fill("lg-dl-brands", fc.brands); fill("lg-dl-companies", fc.companies);
  }

  // Révision : un seul choix (boutons radio) ; les décomptes viennent de letters_facets (absents avant la migration : pas de décompte)
  function renderReview(counts) {
    const box = $("lg-f-review"), opts = [["", "Toutes"], ...LR.REVIEW];
    if (box.dataset.built !== "1") {
      box.dataset.built = "1";
      box.replaceChildren(...opts.map(([v, label]) => {
        const l = el("label", "lg-check"), c = el("input");
        c.type = "radio"; c.name = "lg-review"; c.value = v; c.dataset.key = "review";
        l.append(c, el("span", "lg-check-label", label), el("span", "muted lg-n"));
        return l;
      }));
    }
    [...box.children].forEach((l, i) => {
      const c = l.querySelector("input"), v = opts[i][0], n = counts && v ? counts[v] : null;
      c.checked = state.f.review === v;
      c.disabled = n === 0 && !c.checked;
      l.querySelector(".lg-n").textContent = n == null ? "" : ` (${n})`;
    });
  }

  function syncControls() {
    $("lg-q").value = state.f.q;
    for (const [k, id] of [["substance", "lg-sub"], ["co_substance", "lg-co"], ["brand", "lg-brand"], ["company", "lg-company"], ["diagnosis", "lg-dx"], ["marker", "lg-mk"]]) $(id).value = state.f[k + "_exact"] || state.f[k];
    if (state.facets) renderFacets(state.facets);
  }

  // Un changement de filtre vide la sélection : confirmation si elle n'est pas vide
  async function change(mut) {
    const next = JSON.parse(JSON.stringify(state.f));
    mut(next);
    if (JSON.stringify(next) === JSON.stringify(state.f)) return;
    if (state.sel.size && !(await OnconicDialog.confirm(`Changer les filtres vide la sélection (${plur(state.sel.size, "lettre", "lettres")}). Continuer ?`, { confirmLabel: "Continuer" }))) { syncControls(); return; }
    state.sel.clear();
    state.f = next;
    state.page = 0;
    syncControls();
    renderSel();
    await load(true);
  }

  // ----- Liste -----
  async function load(withFacets) {
    const seq = ++state.seq;
    writeUrl();
    $("lg-count").textContent = "Chargement…";
    const calls = [sb.rpc("letters_list", { p_filters: serverFilters(), p_sort: state.sort, p_limit: PAGE, p_offset: state.page * PAGE })];
    if (withFacets) calls.push(sb.rpc("letters_facets", { p_filters: serverFilters() }));
    const [l, fc] = await Promise.all(calls);
    if (seq !== state.seq) return;
    if (l.error || (fc && fc.error)) { $("lg-count").textContent = ""; setMsg("lg-status", "Lecture impossible : " + (l.error || fc.error).message, "error"); $("lg-status").hidden = false; return; }
    if (!l.data.length && state.page > 0) { state.page = 0; return load(withFacets); }
    $("lg-status").hidden = true;
    state.rows = l.data;
    state.total = l.data.length ? Number(l.data[0].total) : 0;
    l.data.forEach((r) => r.clinic && state.known.add(r.clinic));
    if (fc) renderFacets(fc.data);
    renderTable();
    renderPager();
    renderSel();
    $("lg-count").textContent = state.total ? `${plur(state.total, "lettre correspond", "lettres correspondent")} aux filtres.` : "Aucune lettre ne correspond aux filtres.";
  }

  function renderTable() {
    const body = $("lg-body");
    body.replaceChildren(...state.rows.map((r) => {
      const tr = el("tr");
      tr.dataset.id = String(r.id);
      const td = (cls) => { const c = el("td", cls); tr.append(c); return c; };
      const ok = canManage(r);
      const box = el("input");
      box.type = "checkbox"; box.checked = state.sel.has(r.id); box.disabled = !ok;
      box.setAttribute("aria-label", ok ? `Sélectionner « ${r.title} »` : `« ${r.title} » : clinique que vous n'administrez pas`);
      box.addEventListener("change", () => { if (box.checked) state.sel.add(r.id); else state.sel.delete(r.id); renderSel(); });
      const lab = el("label", "lg-pick"); lab.append(box);
      td("lg-c-sel").append(lab);
      td("lg-c-pos muted").textContent = String(r.position);
      const open = el("button", "lg-open", r.title);
      open.type = "button";
      open.addEventListener("click", () => openLetter(r.id));
      td("lg-c-title").append(open);
      td("lg-c-clinic").textContent = r.clinic || "Sans clinique";
      const dr = td("lg-c-drugs");
      (r.drugs || []).forEach((d, i) => { if (i) dr.append(" · "); dr.append(el("strong", null, d.substance), d.company ? ` (${d.company})` : ""); });
      const cv = td("lg-c-cover");
      (r.coverage || []).forEach((c) => cv.append(badge(COVER_LABEL[c] || c, c.startsWith("art71") ? "ug-warn" : "")));
      td("lg-c-lines").textContent = (r.lines || []).map((x) => A.LINE_LABEL[x] || x).join(", ");
      const stc = td("lg-c-status"); if (r.status) stc.append(A.statusPill(r.status));
      const rvc = td("lg-c-review"); if (r.status) rvc.append(A.reviewPill(r.review_due));
      td("lg-c-date").textContent = r.updated_at ? new Date(r.updated_at).toLocaleDateString("fr-CH") : "";
      if (state.open === r.id) { tr.classList.add("is-active"); open.setAttribute("aria-current", "true"); }
      return tr;
    }));
    document.querySelectorAll("#lg-head th[data-sort]").forEach((th) => {
      const key = th.dataset.sort;
      th.setAttribute("aria-sort", state.sort === key ? "ascending" : state.sort === "-" + key ? "descending" : "none");
    });
    $("lg-table-wrap").hidden = false;
  }

  function renderPager() {
    const pages = Math.max(1, Math.ceil(state.total / PAGE));
    $("lg-page-info").textContent = `Page ${state.page + 1} sur ${pages}`;
    $("lg-prev").disabled = state.page === 0;
    $("lg-next").disabled = state.page + 1 >= pages;
    $("lg-pager").hidden = state.total <= PAGE;
  }

  // ----- Sélection -----
  // Le lot ne porte que sur la sélection actuelle : dès qu'elle change, le panneau est refermé et ses lettres oubliées
  function resetBulk() {
    bulkRows = [];
    if (bulkApi) bulkApi.reset();
    $("lg-bulk").hidden = true;
  }
  const selSigOf = () => [...state.sel].sort((a, b) => a - b).join(",");
  function renderSel() {
    const sig = selSigOf();
    if (sig !== selSig) { selSig = sig; resetBulk(); }
    const n = state.sel.size;
    $("lg-selcount").textContent = n ? `${plur(n, "lettre sélectionnée", "lettres sélectionnées")}` : "Aucune lettre sélectionnée";
    $("lg-selall").textContent = state.total === 1 ? "Sélectionner le résultat" : `Sélectionner les ${state.total} résultats`;
    $("lg-selall").disabled = !state.total;
    for (const id of ["lg-selnone", "lg-bulk-open", "lg-export"]) $(id).disabled = !n;
    const pageIds = state.rows.filter(canManage).map((r) => r.id);
    const all = $("lg-pickpage");
    const inPage = pageIds.filter((id) => state.sel.has(id)).length;
    all.checked = pageIds.length > 0 && inPage === pageIds.length;
    all.indeterminate = inPage > 0 && inPage < pageIds.length;
    all.disabled = !pageIds.length;
    document.querySelectorAll("#lg-body tr").forEach((tr) => { const c = tr.querySelector("input"); const on = state.sel.has(Number(tr.dataset.id)); if (c) c.checked = on; tr.classList.toggle("is-picked", on); });
  }

  async function selectAll() {
    const btn = $("lg-selall");
    btn.disabled = true;
    const { data, error } = await sb.rpc("letters_ids", { p_filters: serverFilters(true) });
    btn.disabled = false;
    if (error) return OnconicDialog.alert("Sélection impossible : " + error.message, { title: "Action impossible" });
    state.sel = new Set(data.map(Number));
    renderSel();
    const lost = state.total - data.length;
    setMsg("lg-selmsg", lost > 0
      ? (state.total > 2000 && data.length === 2000 ? "Plafond atteint : 2000 lettres au maximum sont sélectionnées. Affinez les filtres." : `${plur(data.length, "lettre sélectionnée", "lettres sélectionnées")} sur ${state.total} : les autres ne sont pas dans vos cliniques.`)
      : "");
  }

  // ----- Lettre ouverte (panneau de droite sur ordinateur, sous le tableau sinon) -----
  async function openLetter(id, keepScroll) {
    const cols = "id, position, file, title, clinic, diagnosis, markers, lines, trial, keywords, note, drugs, html, updated_at, docx_current, status, review_due, reviewed_at";
    const q = (c) => sb.from("letters").select(c).eq("id", id).single();
    let { data, error } = await q(cols);
    // Avant les migrations Word et statuts : colonnes absentes (42703), on relit sans elles (Word tenu pour à jour, pas de section statut)
    if (error && error.code === "42703") { ({ data, error } = await q(cols.replace(", docx_current, status, review_due, reviewed_at", ""))); if (data) data.docx_current = true; }
    if (error || !data) return closeLetter(true);
    state.open = id;
    if (sv && sv.desktop()) {
      $("lg-inline").hidden = true;
      sv.open(data.title, (holder) => holder.append(actions.detail(data)));
    } else {
      const box = $("lg-inline");
      const close = el("button", "btn btn-outline", "Fermer ✕");
      close.type = "button";
      close.addEventListener("click", () => closeLetter());
      box.replaceChildren(close, el("h2", "sv-title", data.title), actions.detail(data));
      box.hidden = false;
      if (!keepScroll) box.scrollIntoView({ block: "nearest" });
    }
    markOpen();
  }
  function markOpen() {
    document.querySelectorAll("#lg-body tr").forEach((tr) => {
      const on = state.open != null && Number(tr.dataset.id) === state.open;
      tr.classList.toggle("is-active", on);
      const b = tr.querySelector(".lg-open");
      if (on) b.setAttribute("aria-current", "true"); else b.removeAttribute("aria-current");
    });
  }
  function closeLetter(clearPanel) {
    state.open = null;
    $("lg-inline").hidden = true;
    if (clearPanel && sv) sv.clear();
    markOpen();
  }

  // Après une action (modification, suppression, restauration, lot) : liste relue, lettre ouverte relue ou fermée
  async function refresh() {
    loadAlert();
    loadReports();
    await load(true);
    if (state.open != null) {
      const { data } = await sb.from("letters").select("id").eq("id", state.open).maybeSingle();
      if (data) await openLetter(state.open, true);
      else { state.sel.delete(state.open); closeLetter(true); renderSel(); }
    }
  }

  // ----- Lot, export : lignes de la sélection lues par groupes -----
  async function fetchSelection(cols, onProgress) {
    const ids = [...state.sel];
    const out = [];
    const size = cols.includes("html") ? 50 : 200;
    for (let i = 0; i < ids.length; i += size) {
      const { data, error } = await sb.from("letters").select(cols).in("id", ids.slice(i, i + size));
      if (error && error.code === "42703") throw new Error("la migration des statuts n'est pas encore appliquée (colonnes de statut absentes)");
      if (error) throw error;
      out.push(...data);
      if (onProgress) onProgress(Math.min(i + size, ids.length), ids.length);
    }
    return out.filter(canManage);
  }

  async function openBulk() {
    const box = $("lg-bulk");
    box.hidden = false; box.open = true;
    box.scrollIntoView({ block: "nearest" });
    if (state.sel.size > 500) { $("lg-bulk-info").textContent = `Un lot porte sur 500 lettres au plus : ${plur(state.sel.size, "lettre sélectionnée", "lettres sélectionnées")}. Réduisez la sélection.`; return; }
    $("lg-bulk-info").textContent = "Chargement des lettres sélectionnées…";
    const sig = selSig;
    try {
      const rows = await fetchSelection(BULK_COLS, (i, n) => { $("lg-bulk-info").textContent = `Chargement des lettres sélectionnées : ${i} sur ${n}…`; });
      if (sig !== selSig) return;   // la sélection a changé pendant la lecture
      bulkRows = rows;
    } catch (e) { $("lg-bulk-info").textContent = "Lecture impossible : " + e.message; return; }
    $("lg-bulk-info").textContent = `Le changement porte sur ${plur(bulkRows.length, "lettre sélectionnée", "lettres sélectionnées")}.`;
    if (!window.LettersBulk) return;
    if (!bulkApi) {
      bulkApi = window.LettersBulk.init({
        sb, getRows: () => bulkRows, sanitize: (h) => window.LetterParse.sanitize(h),
        clinicOptions: (sel, current, officialOnly) => actions.clinicOptions(sel, current, officialOnly),
        undoBatch: (id) => (lots ? lots.undo(id) : Promise.resolve()),
        onBatch: () => { if (lots && $("lg-t-batches").open) lots.reload(); },
        // Après un lot : liste relue ; la sélection ne garde que les lettres qui existent encore, sans refermer le rapport
        refresh: async () => {
          await refresh();
          bulkRows = await fetchSelection(BULK_COLS);
          if (bulkRows.length !== state.sel.size) { state.sel = new Set(bulkRows.map((r) => r.id)); selSig = selSigOf(); renderSel(); }
          $("lg-bulk-info").textContent = `Le changement porte sur ${plur(bulkRows.length, "lettre sélectionnée", "lettres sélectionnées")}.`;
        }
      });
    } else bulkApi.reset();
  }

  async function exportSelection() {
    const btn = $("lg-export");
    btn.disabled = true;
    try {
      const rows = (await fetchSelection("id, file, title, clinic, diagnosis, markers, lines, trial, keywords, note")).sort((a, b) => a.title.localeCompare(b.title, "fr"));
      await A.exportRows(rows);
      setMsg("lg-selmsg", `${plur(rows.length, "lettre exportée", "lettres exportées")}.`, "ok");
    } catch (e) { setMsg("lg-selmsg", "Export impossible : " + e.message, "error"); }
    btn.disabled = !state.sel.size;
  }

  // ----- Bandeau d'alerte : révisions échues ou proches (cliniques gérées de l'appelant) -----
  async function loadAlert() {
    const box = $("lg-alert");
    const { data, error } = await sb.rpc("letters_review_overview", { p_within_days: 60 });
    if (error || !data) { box.hidden = true; return; }   // avant la migration des statuts : pas de bandeau
    const soon = data.soon.n, late = data.overdue.n;
    if (!soon && !late) { box.hidden = true; box.replaceChildren(); return; }
    const go = (label, review) => {
      const b = el("button", "lg-alert-link", label);
      b.type = "button";
      b.addEventListener("click", () => change((f) => { f.status = ["active"]; f.review = review; }));
      return b;
    };
    const parts = [];
    if (soon) parts.push(go(`${plur(soon, "lettre à réviser", "lettres à réviser")} dans les 60 jours`, "d60"));
    if (late) parts.push(go(`${late} échue${late > 1 ? "s" : ""}`, "overdue"));
    box.replaceChildren(el("span", "lg-alert-icon", "\u26A0 "), parts[0], ...(parts[1] ? [", ", parts[1]] : []));
    box.hidden = false;
  }

  // ----- Signalements (6b) : problèmes signalés par les médecins sur les lettres des cliniques gérées ; masqué sans la migration -----
  let showDoneReports = false, reportsSeq = 0;
  async function loadReports() {
    const box = $("lg-reports"), seq = ++reportsSeq;
    let list, count;
    try {
      [list, count] = await Promise.all([sb.rpc("letters_report_list", { p_only_open: !showDoneReports, p_limit: 200 }), sb.rpc("letters_reports_count")]);
    } catch { box.hidden = true; return; }
    if (seq !== reportsSeq) return;   // une lecture plus récente est en cours
    if (list.error || !Array.isArray(list.data)) { box.hidden = true; return; }
    const first = box.hidden;
    const open = count && !count.error && count.data != null ? Number(count.data) : list.data.filter((x) => !x.handled_at).length;
    const sw = el("label", "lg-reports-switch");
    const cb = el("input"); cb.type = "checkbox"; cb.checked = showDoneReports;
    cb.addEventListener("change", () => { showDoneReports = cb.checked; loadReports(); });
    sw.append(cb, "Voir aussi les traités");
    const ul = el("ul");
    list.data.forEach((x) => {
      const li = el("li", "lg-report");
      const head = el("p", "lg-report-head"); head.append(el("strong", null, x.title), ` · ${x.clinic || "sans clinique"}`);
      li.append(head, el("p", "lg-report-reason", x.reason),
        el("p", "muted", `Signalé par ${x.reporter_name || "un membre"} le ${new Date(x.created_at).toLocaleDateString("fr-CH")}`));
      if (x.handled_at) li.append(el("p", "muted", `Traité le ${new Date(x.handled_at).toLocaleDateString("fr-CH")} par ${x.handled_by_name || "un administrateur"}${x.handled_note ? " : " + x.handled_note : ""}`));
      const row = el("div", "btn-row");
      const view = el("button", "btn btn-outline", "Ouvrir la lettre"); view.type = "button";
      view.setAttribute("aria-label", `Ouvrir la lettre « ${x.title} »`);
      view.addEventListener("click", () => openLetter(x.letter_id));
      row.append(view);
      if (!x.handled_at) {
        const done = el("button", "btn", "Traité"); done.type = "button";
        done.setAttribute("aria-label", `Marquer comme traité le signalement sur « ${x.title} »`);
        done.addEventListener("click", async () => {
          const ok = await window.LettersUsage.noteDialog({
            title: "Signalement traité", label: "Note pour le déclarant (facultative)", warn: "Ne saisissez aucune donnée patient.", required: false, submitLabel: "Marquer comme traité",
            submit: async (note) => { const { error } = await sb.rpc("letters_report_handle", { p_id: x.id, p_note: note || null }); return error ? (error.code === "22023" ? error.message : "Enregistrement refusé : " + error.message) : null; }
          });
          if (ok) loadReports();
        });
        row.append(done);
      }
      li.append(row);
      ul.append(li);
    });
    box.replaceChildren(el("summary", null, `Signalements (${open})`), (() => { const d = el("div"); d.append(sw, list.data.length ? ul : el("p", "muted", showDoneReports ? "Aucun signalement." : "Aucun signalement ouvert.")); return d; })());
    box.children[0].id = "lg-reports-sum";
    box.hidden = false;
    if (first && open > 0) box.open = true;
  }

  // ----- Rapport d'intégrité -----
  async function integrity() {
    const out = $("lg-integrity-out");
    out.hidden = false;
    out.replaceChildren(el("p", "muted", "Chargement…"));
    const { data, error } = await sb.rpc("letters_integrity");
    if (error) { out.replaceChildren(el("p", "form-msg error", "Rapport indisponible : " + error.message)); return; }
    const close = el("button", "btn btn-outline", "Fermer le rapport");
    close.type = "button";
    close.addEventListener("click", () => { out.hidden = true; });
    out.replaceChildren(el("h2", null, "Rapport d'intégrité"), close);
    for (const [key, label] of INTEGRITY) {
      if (key === "batch_open" && !data[key]) continue;   // avant la migration des lots : catégorie absente
      const c = data[key] || { n: 0, items: [] };
      const d = el("details", "lt-bulk");
      if (c.n) d.open = true;
      d.append(el("summary", null, `${label} : ${c.n}`));
      if (c.n) {
        const ul = el("ul", "lt-issues");
        c.items.forEach((x) => {
          const li = el("li");
          if (key === "batch_open") {
            li.append(`Lot n° ${x.id} : ${x.title}, ${x.clinic || "sans clinique"}, ouvert le ${(() => { const d = new Date(x.file); return isNaN(d) ? "date inconnue" : d.toLocaleDateString("fr-CH"); })()} `);
            if (state.my === null) {
              const cl = el("button", "btn btn-outline", "Clôturer");
              cl.type = "button";
              cl.setAttribute("aria-label", `Clôturer le lot n° ${x.id}`);
              cl.addEventListener("click", async () => {
                cl.disabled = true;
                const { error: e } = await sb.rpc("letters_batch_close", { p_batch: x.id });
                if (e) { cl.disabled = false; return OnconicDialog.alert("Clôture refusée : " + e.message, { title: "Action impossible" }); }
                await integrity();
              });
              li.append(cl);
            }
            ul.append(li);
            return;
          }
          const b = el("button", "lg-open", x.title);
          b.type = "button";
          b.addEventListener("click", () => openLetter(x.id));
          li.append(b, key === "review_overdue" ? ` ${x.clinic || "sans clinique"}, échéance du ${LR.fmtDay(x.due)}` : ` ${x.clinic || "sans clinique"}, ${x.file}`);
          ul.append(li);
        });
        d.append(ul);
        if (c.n > c.items.length) d.append(el("p", "muted", `${c.items.length} premières lettres affichées sur ${c.n}.`));
      }
      out.append(d);
    }
  }

  // ----- Outils d'import (déplacés depuis la page de consultation) -----
  // Clinique proposée par défaut à une lettre sans tableur d'index : la dernière utilisée, sinon la plus fournie parmi les cliniques gérées
  function defaultClinic() {
    if (state.lastClinic) return state.lastClinic;
    const mine = ((state.facets && state.facets.clinics) || []).filter((c) => canClinic(c.v)).sort((a, b) => b.n - a.n);
    return (mine[0] && mine[0].v) || (state.my && state.my[0]) || null;
  }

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
      await A.loadScript(MAMMOTH, "mammoth");
      const refused = [];
      let ok = 0;
      for (const file of docs) {
        const row = await window.LetterParse.fromDocx(file, window.mammoth);
        // Lettre existante de même nom de fichier (la page ne charge plus toutes les lettres : lecture ciblée)
        const { data, error } = await sb.from("letters").select(ROW_COLS).eq("file", row.file).order("id").limit(1);
        if (error) throw error;
        const existing = (data || [])[0];
        if (existing && !canManage(existing)) { refused.push(row.file); continue; }
        $("lt-editors").prepend(actions.editor(row, { existing, fromDrop: true }));
        ok++;
      }
      msg.className = refused.length ? "form-msg error" : "form-msg";
      msg.textContent = (ok ? `${plur(ok, "lettre", "lettres")} à vérifier puis enregistrer. ` : "")
        + (refused.length ? `Refusé : ${refused.map((x) => `« ${x} »`).join(", ")} existe déjà dans une clinique que vous n'administrez pas.` : "");
    } catch (err) { msg.className = "form-msg error"; msg.textContent = "Lecture impossible : " + err.message; }
  }

  async function exportAll() {
    const btn = $("lt-export");
    btn.disabled = true;
    setMsg("lt-export-msg", "Lecture des lettres…");
    try {
      const cols = "id, position, file, title, clinic, diagnosis, markers, lines, trial, keywords, note";
      const rows = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await sb.from("letters").select(cols).order("position").order("id").range(from, from + 999);
        if (error) throw error;
        rows.push(...(data || []));
        if (!data || data.length < 1000) break;
      }
      await A.exportRows(rows);
      setMsg("lt-export-msg", `${plur(rows.length, "lettre exportée", "lettres exportées")}.`, "ok");
    } catch (e) { setMsg("lt-export-msg", "Export impossible : " + e.message, "error"); }
    btn.disabled = false;
  }

  function setupTools() {
    const zone = $("lt-drop"), input = $("lt-drop-input");
    zone.addEventListener("click", () => input.click());
    zone.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } });
    input.addEventListener("change", () => { dropped(input.files); input.value = ""; });
    zone.addEventListener("dragover", (e) => { e.preventDefault(); zone.classList.add("over"); });
    zone.addEventListener("dragleave", () => zone.classList.remove("over"));
    zone.addEventListener("drop", (e) => { e.preventDefault(); zone.classList.remove("over"); dropped(e.dataTransfer.files); });
    $("lt-export").addEventListener("click", exportAll);
    $("lt-trash").addEventListener("toggle", () => { if ($("lt-trash").open) loadTrash(); });
    $("lg-t-batches").addEventListener("toggle", () => { if ($("lg-t-batches").open && lots) lots.load(); });

    // Import par nom de fichier (letters_sync), tableur d'index optionnel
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
        await Promise.all([A.loadScript(EXCELJS, "ExcelJS"), A.loadScript(MAMMOTH, "mammoth")]);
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
            res.rows.push(Object.assign(r, { position: res.rows.length + 1, clinic: defaultClinic(), keywords: null, note: null }));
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
  function wire() {
    const text = (id, key) => {
      let timer = null;   // un délai par champ
      $(id).addEventListener("input", (e) => {
        const v = $(id).value, s = SUGGEST[id];
        // Valeur choisie dans la liste (pas de frappe) et présente dans les décomptes : filtre exact ; sinon saisie libre, « contient »
        const picked = !!s && (!e.inputType || e.inputType === "insertReplacementText") && !!state.facets && (state.facets[s[2]] || []).some((x) => x.v === v);
        clearTimeout(timer);
        timer = setTimeout(() => change((f) => { if (s) f[s[1]] = picked ? v : ""; f[key] = picked ? "" : v; }), 300);
      });
    };
    text("lg-q", "q"); text("lg-sub", "substance"); text("lg-co", "co_substance"); text("lg-brand", "brand"); text("lg-company", "company"); text("lg-dx", "diagnosis"); text("lg-mk", "marker");
    $("lg-filters").addEventListener("change", (e) => {
      const c = e.target;
      if (!c.dataset || !c.dataset.key) return;
      if (c.type === "radio") return change((f) => { f.review = c.value; });
      change((f) => {
        const list = f[c.dataset.key].filter((x) => norm(x) !== norm(c.value));
        if (c.checked) list.push(c.value);
        f[c.dataset.key] = list;
      });
    });
    $("lg-filters").addEventListener("submit", (e) => e.preventDefault());
    $("lg-reset").addEventListener("click", () => change((f) => { Object.assign(f, empty()); if (state.my && state.my.length) f.clinics = [...state.my]; }));
    document.querySelectorAll("#lg-head th[data-sort]").forEach((th) => {
      const b = th.querySelector("button");
      b.addEventListener("click", () => {
        const k = th.dataset.sort;
        state.sort = state.sort === k ? "-" + k : state.sort === "-" + k ? k : k === "updated_at" ? "-" + k : k;
        state.page = 0;
        load(false);
      });
    });
    $("lg-prev").addEventListener("click", () => { state.page = Math.max(0, state.page - 1); load(false); });
    $("lg-next").addEventListener("click", () => { state.page += 1; load(false); });
    $("lg-pickpage").addEventListener("change", (e) => {
      state.rows.filter(canManage).forEach((r) => { if (e.target.checked) state.sel.add(r.id); else state.sel.delete(r.id); });
      renderSel();
    });
    $("lg-selall").addEventListener("click", selectAll);
    $("lg-selnone").addEventListener("click", () => { state.sel.clear(); setMsg("lg-selmsg", ""); renderSel(); });
    $("lg-bulk-open").addEventListener("click", openBulk);
    $("lg-export").addEventListener("click", exportSelection);
    $("lg-integrity").addEventListener("click", integrity);
    // Flèches haut et bas : d'une ligne à l'autre
    $("lg-body").addEventListener("keydown", (e) => {
      if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || !e.target.classList.contains("lg-open")) return;
      const tr = e.target.closest("tr"), next = e.key === "ArrowDown" ? tr.nextElementSibling : tr.previousElementSibling;
      if (next) { e.preventDefault(); next.querySelector(".lg-open").focus(); }
    });
  }

  (async () => {
    if (!sb) return setMsg("lg-status", "Service indisponible.", "error");
    const { data } = await sb.auth.getSession();
    if (!data.session) return (location.href = "/fr/the-hive.html");
    $("logout").addEventListener("click", async () => { await sb.auth.signOut(); location.href = "/fr/"; });
    const { data: admin } = await sb.rpc("letters_is_admin_any");
    if (admin !== true) return location.replace("/app/lettres.html");
    const { data: mine, error } = await sb.rpc("letters_my_clinics");
    if (error) return location.replace("/app/lettres.html");
    state.my = mine;
    if (state.my) state.my.forEach((c) => state.known.add(c));
    if (state.my) { $("lg-scope").hidden = false; $("lg-scope").textContent = `Vous administrez les lettres de : ${state.my.join(", ")}. Vous lisez toutes les lettres : la liste est filtrée sur vos cliniques par défaut, mais la sélection, le changement en bloc et l'export ne portent que sur vos cliniques.`; }
    actions = A.create({
      sb, canManage, canClinic, refresh, word: true, status: true,
      say: (text, cls) => setMsg("lg-selmsg", text, cls),   // le panneau de la lettre est reconstruit après un enregistrement : le message vit hors de lui
      clinics: () => [...state.known],
      lastClinic: () => defaultClinic() || "",
      editText: (r) => textEditor && textEditor.open(r.id),
      afterSave: (payload) => {
        state.lastClinic = payload.clinic;
        setMsg("lt-drop-msg", `« ${payload.title} » enregistrée.`, "ok");
      }
    });
    if (window.LettersEditor) textEditor = window.LettersEditor.create({ sb, refresh, onClose: () => { const b = document.querySelector("#lg-body .lg-open[aria-current]") || document.querySelector("#lg-body .lg-open"); if (b) b.focus(); } });
    if (window.LettersLots) lots = window.LettersLots.create({ sb, my: () => state.my, refresh });
    if (window.SplitView) sv = window.SplitView.create({ split: $("sv-split"), panel: $("sv-detail"), host: $("sv-body"), empty: $("sv-empty-tpl").content.firstElementChild.cloneNode(true), onClose: () => closeLetter() });
    readUrl();
    wire();
    setupTools();
    $("lg-tool").hidden = false;
    $("lg-status").hidden = true;
    syncControls();
    A.loadSuggestions(sb);
    loadAlert();
    loadReports();
    await load(true);
  })();
})();
