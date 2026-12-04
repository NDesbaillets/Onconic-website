// Administration du calendrier des fériés et événements (agenda commun du planning des absences).
// Réservé à l'administration et à la direction (contrôlé aussi en base, is_direction_admin()). Rendu par createElement/textContent.
(function () {
  const cfg = window.ONCONIC_CONFIG || {};
  const sb = window.supabase && cfg.supabaseUrl ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey) : null;
  const VD = window.OnconicHolidays;
  const $ = (id) => document.getElementById(id);
  const state = { loaded: false, org: null, entries: [], year: new Date().getFullYear(), editing: null, pending: null, view: "list", anchor: null, winLen: 42, sel: null };
  const VIEWS = ["list", "week", "month", "window"];
  const LET = { ferie: "F", presence_obligatoire: "P", evenement: "E", vacances_scolaires: "V", calc: "c" };

  const KIND = { ferie: "Férié ajouté", presence_obligatoire: "Présence obligatoire", evenement: "Événement", vacances_scolaires: "Vacances scolaires", calc: "Férié vaudois (calculé)" };
  const HELP = {
    ferie: "Férié : déduit des jours ouvrables de tout le monde, y compris des absences déjà déposées (1 à 31 jours).",
    presence_obligatoire: "Présence obligatoire : avertissement non bloquant à la demande d'absence.",
    evenement: "Événement important : affiché dans le planning, sans effet sur les jours ouvrables.",
    vacances_scolaires: "Vacances scolaires : affichées dans le planning, sans effet sur les jours ouvrables."
  };
  const ACTION = { create: "Ajout", update: "Modification", delete: "Suppression", confirm: "Confirmation" };

  function el(tag, cls, txt) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  }
  function button(label, cls, onClick) {
    const b = el("button", cls, label);
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
  }
  const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const day = (d) => String(d).slice(0, 10);
  const fmtCH = (d) => day(d).split("-").reverse().join(".");
  const period = (a, b) => (day(a) === day(b) ? fmtCH(a) : `${fmtCH(a)} – ${fmtCH(b)}`);
  function say(text, kind) { const m = $("ac-msg"); m.className = "form-msg" + (kind ? " " + kind : ""); m.textContent = text; }
  const errText = (e) => (e && e.message ? e.message : "erreur inconnue");

  // ----- Liste de l'année : entrées manuelles et importées, plus fériés vaudois calculés (lecture seule) -----
  function matcher() {
    const kind = $("ac-filter-kind").value, q = norm($("ac-q").value.trim());
    return (k, label) => (!kind || k === kind) && (!q || norm(label + " " + KIND[k]).includes(q));
  }
  function visibleRows() {
    const y = state.year, ys = `${y}-01-01`, ye = `${y}-12-31`, hit = matcher();
    const rows = state.entries.filter((c) => day(c.start_date) <= ye && day(c.end_date) >= ys).map((c) => ({ calc: false, c, start: day(c.start_date), label: c.label, kind: c.kind }));
    VD.list(y).forEach((h) => rows.push({ calc: true, start: h.date, end: h.date, label: h.label, kind: "calc" }));
    return rows
      .filter((r) => hit(r.kind, r.label))
      .sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.calc === b.calc ? 0 : a.calc ? 1 : -1));
  }
  function drawList() {
    const list = $("ac-list");
    list.replaceChildren();
    $("ac-year").value = state.year;
    $("ac-list-title").textContent = `Entrées de ${state.year}`;
    const rows = visibleRows();
    if (!rows.length) list.append(el("p", "muted", "Aucune entrée pour ces critères."));
    for (const r of rows) {
      const item = el("div", "ac-item" + (r.calc ? " ac-calc" : "") + (!r.calc && state.editing === r.c.id ? " ac-editing" : ""));
      if (r.calc) {
        item.dataset.calc = r.start;
        item.append(el("span", "ac-when", fmtCH(r.start)), el("span", "ug-badge", KIND.calc), el("span", "ac-label", r.label));
        list.append(item);
        continue;
      }
      const c = r.c;
      item.dataset.id = c.id;
      item.append(el("span", "ac-when", period(c.start_date, c.end_date)), el("span", "ug-badge", KIND[c.kind] || c.kind), el("span", "ac-label", c.label));
      if (c.source === "openholidays") item.append(el("span", "ug-badge" + (c.to_confirm ? " ug-warn" : ""), c.to_confirm ? "Importé, à confirmer" : "Importé, confirmé"));
      item.append(button("Modifier", "btn btn-outline ac-edit", () => startEdit(c)));
      if (c.to_confirm) item.append(button("Confirmer", "btn ac-confirm-btn", () => confirmEntry(c)));
      item.append(button("Supprimer", "btn btn-outline lt-danger ac-del", () => askDelete(c)));
      const by = [];
      if (c.created_by_name) by.push(`Ajouté par ${c.created_by_name}`);
      if (c.updated_by_name && c.updated_at) by.push(`modifié par ${c.updated_by_name} le ${fmtCH(c.updated_at)}`);
      if (by.length) item.append(el("p", "muted ac-by", by.join(", ")));
      list.append(item);
    }
  }

  // ----- Vues calendrier (semaine, mois, fenêtre glissante) : lecture de state.entries, tout le calendrier est déjà chargé -----
  const pd = (d) => new Date(d + "T00:00:00Z");
  const iso = (d) => d.toISOString().slice(0, 10);
  const addDays = (d, n) => { const x = pd(d); x.setUTCDate(x.getUTCDate() + n); return iso(x); };
  const addMonths = (d, n) => { const x = pd(d), t = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + n, 1)); t.setUTCDate(Math.min(x.getUTCDate(), new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate())); return iso(t); };
  const monday = (d) => addDays(d, -((pd(d).getUTCDay() + 6) % 7));
  const todayIso = () => { const n = new Date(); return iso(new Date(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()))); };
  const WD = ["lun.", "mar.", "mer.", "jeu.", "ven.", "sam.", "dim."];
  const mobile = window.matchMedia("(max-width: 520px)");
  const monthName = (d, o) => pd(d).toLocaleDateString("fr-CH", Object.assign({ timeZone: "UTC" }, o));

  // Période affichée : [from, to] selon la vue
  function range() {
    const a = state.anchor;
    if (state.view === "week") { const f = monday(a); return [f, addDays(f, 6)]; }
    if (state.view === "month") { const f = a.slice(0, 8) + "01"; return [f, addDays(addMonths(f, 1), -1)]; }
    return [a, addDays(a, state.winLen - 1)];
  }
  // Entrées de chaque jour de la période (filtres Type et Recherche appliqués) : { c, calc, kind, label }
  function itemsByDay(from, to) {
    const hit = matcher(), by = new Map();
    const put = (d, it) => { if (!by.has(d)) by.set(d, []); by.get(d).push(it); };
    for (const c of state.entries) {
      if (day(c.start_date) > to || day(c.end_date) < from || !hit(c.kind, c.label)) continue;
      for (let d = day(c.start_date) < from ? from : day(c.start_date); d <= day(c.end_date) && d <= to; d = addDays(d, 1)) put(d, { c, kind: c.kind, label: c.label });
    }
    for (let d = from; d <= to; d = addDays(d, 1)) { const h = VD.holidayOf(d); if (h && hit("calc", h)) put(d, { calc: true, kind: "calc", label: h }); }
    return by;
  }
  const letterOf = (it) => (LET[it.kind] || "?") + (it.c && it.c.to_confirm ? "?" : "");
  const describe = (it, d) => `${it.label}, ${KIND[it.kind] || it.kind}${it.c && it.c.to_confirm ? ", à confirmer" : ""}, ${it.c ? period(it.c.start_date, it.c.end_date) : fmtCH(d)}`;
  function prefill(d) {
    if (state.editing) resetForm();
    $("ac-start").value = d; $("ac-end").value = d;
    $("ac-form").scrollIntoView({ block: "center" });
    $("ac-label").focus({ preventScroll: true });
  }
  function showDay(d, items) {
    state.sel = d;
    const box = $("ac-day");
    box.replaceChildren(el("h3", null, fmtCH(d)));
    if (!items.length) box.append(el("p", "muted", "Aucune entrée ce jour."));
    for (const it of items) {
      const row = el("div", "ac-dayrow");
      row.append(el("span", "ac-ev ac-k-" + it.kind, letterOf(it)), el("span", "ac-label", describe(it, d)));
      if (it.c) row.append(button("Modifier", "btn btn-outline", () => startEdit(it.c)));
      box.append(row);
    }
    box.append(button("Ajouter une entrée ce jour", "btn", () => prefill(d)));
    box.hidden = false;
  }
  function drawCal() {
    const [from, to] = range(), by = itemsByDay(from, to), today = todayIso(), small = mobile.matches;
    const g = el("div", "ac-grid" + (small ? " ac-small" : ""));
    WD.forEach((w) => g.append(el("div", "ac-wd", w)));
    let shown = null;
    for (let d = monday(from); d <= addDays(monday(to), 6); d = addDays(d, 1)) {
      const out = d < from || d > to, num = pd(d).getUTCDate();
      const cell = el(small && !out ? "button" : "div", "ac-cell" + (out ? " ac-out" : "") + (d === today ? " ac-today" : "") + (state.sel === d ? " ac-sel" : ""));
      const head = (num === 1 || d === from ? monthName(d, { month: "short" }) + " " : "") + num;
      const items = out ? [] : by.get(d) || [];
      if (out) { cell.append(el("span", "ac-num", String(num))); g.append(cell); continue; }
      cell.dataset.day = d;
      if (small) {
        cell.type = "button";
        cell.setAttribute("aria-label", `${fmtCH(d)}${d === today ? ", aujourd'hui" : ""} : ${items.length ? items.map((it) => describe(it, d)).join(" ; ") : "aucune entrée"}`);
        cell.append(el("span", "ac-num", head));
        const pills = el("span", "ac-pills");
        items.forEach((it) => pills.append(el("span", "ac-ev ac-k-" + it.kind, letterOf(it))));
        cell.append(pills);
        cell.addEventListener("click", () => { showDay(d, items); renderGridMarks(); const box = $("ac-day"); box.scrollIntoView({ block: "nearest" }); box.focus({ preventScroll: true }); });
        if (state.sel === d) shown = [d, items];
      } else {
        const num2 = button(head, "ac-num", () => prefill(d));
        num2.setAttribute("aria-label", `Ajouter une entrée le ${fmtCH(d)}`);
        cell.append(num2);
        for (const it of items) {
          const txt = `${letterOf(it)} ${it.label}${it.c && it.c.to_confirm ? " (à confirmer)" : ""}`;
          const ev = it.c ? button(txt, "ac-ev ac-k-" + it.kind + (state.editing === it.c.id ? " ac-editing" : ""), () => startEdit(it.c)) : el("span", "ac-ev ac-k-calc", txt);
          if (!it.c) ev.setAttribute("aria-label", `${it.label}, férié vaudois`);
          ev.title = describe(it, d);
          if (it.c) ev.setAttribute("aria-label", describe(it, d));
          cell.append(ev);
        }
        cell.addEventListener("click", (e) => { if (e.target === cell) prefill(d); });
      }
      g.append(cell);
    }
    $("ac-cal").replaceChildren(g);
    if (!by.size && ($("ac-filter-kind").value || $("ac-q").value.trim())) $("ac-cal").append(el("p", "muted", "Aucune entrée pour ces critères."));
    const t = state.view === "week" ? `Semaine du ${fmtCH(from)} au ${fmtCH(to)}` : state.view === "month" ? monthName(from, { month: "long", year: "numeric" }) : `Du ${fmtCH(from)} au ${fmtCH(to)}`;
    if ($("ac-ctitle").textContent !== t) $("ac-ctitle").textContent = t;
    if (shown) showDay(shown[0], shown[1]); else $("ac-day").hidden = true;
  }
  const renderGridMarks = () => $("ac-cal").querySelectorAll(".ac-cell[data-day]").forEach((c) => c.classList.toggle("ac-sel", c.dataset.day === state.sel));
  function shift(dir) {
    state.sel = null;
    const a = state.anchor, w = state.view === "week" ? 7 : state.view === "window" && state.winLen < 91 ? 7 : 0;
    if (w) state.anchor = addDays(a, dir * w);
    else if (state.view === "month") state.anchor = addMonths(a.slice(0, 8) + "01", dir);
    else {
      // Glissante 3 ou 6 mois : décalage depuis un point d'origine fixe (pas de dérive 31 -> 28), recalé sur le lundi
      if (!state.org || state.org.cur !== a) state.org = { base: a, off: 0, cur: a };
      state.org.off += dir;
      state.anchor = state.org.cur = monday(addMonths(state.org.base, state.org.off));
    }
    renderList();
  }
  function setView(v) {
    if (!VIEWS.includes(v)) v = "list";
    state.view = v; state.sel = null;
    if (!state.anchor) state.anchor = todayIso();
    if (v === "window") state.anchor = monday(state.anchor);
    try { localStorage.setItem("onconic-ac-view", v); } catch (x) { /* stockage indisponible */ }
    renderList();
  }
  function renderList() {
    if (!state.loaded) return; // pas d'affichage avant l'arrivée des données
    const cal = state.view !== "list";
    document.querySelectorAll("#ac-views button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === state.view)));
    $("ac-year-group").hidden = cal;
    $("ac-list-title").hidden = cal; $("ac-list").hidden = cal;
    $("ac-nav").hidden = !cal; $("ac-cal").hidden = !cal; $("ac-legend").hidden = !cal;
    $("ac-winlen-wrap").hidden = state.view !== "window";
    if (cal) { $("ac-list").replaceChildren(); drawCal(); } else { $("ac-day").hidden = true; drawList(); }
  }

  // ----- Chargement -----
  async function loadEntries() {
    const { data, error } = await sb.rpc("admin_calendar_list");
    if (error) { say("Chargement impossible : " + errText(error), "error"); return; }
    state.entries = data || [];
    state.loaded = true;
    renderList();
  }
  async function loadLog() {
    const box = $("ac-log");
    const { data, error } = await sb.rpc("admin_calendar_log_list", { p_limit: 30 });
    box.replaceChildren();
    if (error) { box.append(el("p", "muted", "Journal indisponible.")); return; }
    if (!(data || []).length) box.append(el("p", "muted", "Aucune modification enregistrée."));
    for (const l of data || []) {
      box.append(el("p", "ac-log-item", `${new Date(l.at).toLocaleString("fr-CH")} · ${l.actor_name || "compte supprimé"} · ${ACTION[l.action] || l.action} · ${KIND[l.kind] || l.kind} « ${l.label} » · ${period(l.start_date, l.end_date)}`));
    }
  }
  async function reload() { await Promise.all([loadEntries(), loadLog(), loadSync()]); }

  // Import des vacances scolaires (OpenHolidays) : état du dernier import, écarts à vérifier, import à la demande
  async function loadSync() {
    const box = $("ac-sync");
    const { data } = await sb.rpc("admin_calendar_sync_status");
    box.replaceChildren();
    const r = data && data.result;
    box.append(el("p", null, data && data.last_run
      ? `Dernier import des vacances scolaires : ${new Date(data.last_run).toLocaleString("fr-CH")} · ${r.ajoutees} ajoutée(s), ${r.mises_a_jour} mise(s) à jour, ${r.identiques} identique(s).`
      : "Aucun import des vacances scolaires pour l'instant."));
    for (const g of (r && r.ecarts) || []) {
      box.append(el("p", "form-msg error", `Écart à vérifier : « ${g.label} » saisi du ${fmtCH(g.saisi[0])} au ${fmtCH(g.saisi[1])}, OpenHolidays indique du ${fmtCH(g.source[0])} au ${fmtCH(g.source[1])}.`));
    }
    const go = button("Importer maintenant", "btn btn-outline", async () => {
      go.disabled = true; say("Import en cours…");
      const { error } = await sb.functions.invoke("holidays-sync", { body: {} });
      go.disabled = false;
      if (error) {
        let m = error.message;
        try { const b = await error.context.json(); if (b && b.error) m = b.error; } catch (x) { /* message générique */ }
        say("Import impossible : " + m, "error");
      } else say("Import terminé.", "ok");
      await reload();
    });
    box.append(go);
  }

  // ----- Confirmation avant une modification qui change des jours ouvrables -----
  function closeConfirm() { const b = $("ac-confirm"); b.hidden = true; b.replaceChildren(); state.pending = null; }
  function ask(lines, okLabel, onOk) {
    const b = $("ac-confirm");
    b.replaceChildren(...lines.map((t) => el("p", null, t)));
    const row = el("div", "btn-row");
    const ok = button(okLabel, "btn", async () => { ok.disabled = true; try { await onOk(); } finally { closeConfirm(); } });
    row.append(ok, button("Annuler", "btn btn-outline", () => { closeConfirm(); say(""); }));
    b.append(row);
    b.hidden = false;
    ok.focus();
  }
  async function impact(start, end, excludeId) {
    const { data, error } = await sb.rpc("admin_calendar_impact", { p_start: start, p_end: end, p_exclude_id: excludeId || null });
    if (error) throw error;
    return Number(data) || 0;
  }
  const impactText = (n) => `Cette modification change le nombre de jours ouvrables de ${n} absence(s) déjà déposée(s).`;

  // ----- Formulaire : ajout et modification -----
  function help() { $("ac-help").textContent = HELP[$("ac-kind").value] || ""; }
  function resetForm() {
    state.editing = null;
    $("ac-form").reset();
    $("ac-form-title").textContent = "Ajouter une entrée";
    $("ac-save").textContent = "Ajouter";
    $("ac-cancel").hidden = true;
    help();
    renderList();
  }
  function startEdit(c) {
    closeConfirm();
    state.editing = c.id;
    $("ac-kind").value = c.kind;
    $("ac-label").value = c.label;
    $("ac-start").value = day(c.start_date);
    $("ac-end").value = day(c.end_date);
    $("ac-form-title").textContent = "Modifier l'entrée";
    $("ac-save").textContent = "Enregistrer la modification";
    $("ac-cancel").hidden = false;
    help();
    say("");
    renderList();
    $("ac-form").scrollIntoView({ block: "center" });
    $("ac-label").focus({ preventScroll: true });
  }
  async function doSave(p) {
    const { error } = await sb.rpc("admin_calendar_save", { p_id: p.id, p_kind: p.kind, p_label: p.label, p_start: p.start, p_end: p.end });
    if (error) return say("Refusé : " + errText(error), "error");
    say(p.id ? "Entrée modifiée." : "Entrée ajoutée.", "ok");
    state.year = Number(p.start.slice(0, 4)) || state.year;
    if (state.view !== "list") {
      const [from, to] = range();
      if (p.start < from || p.start > to) { state.anchor = state.view === "window" ? monday(p.start) : p.start; state.sel = null; }
    }
    resetForm();
    await reload();
  }
  async function submit(ev) {
    ev.preventDefault();
    closeConfirm();
    const p = { id: state.editing, kind: $("ac-kind").value, label: $("ac-label").value.trim(), start: $("ac-start").value, end: $("ac-end").value };
    if (p.label.length < 2 || p.label.length > 120) return say("L'intitulé compte de 2 à 120 caractères.", "error");
    if (!p.start || !p.end || p.end < p.start) return say("Vérifiez les dates : la fin doit être le même jour ou après le début.", "error");
    // Les jours ouvrables ne changent que si un férié est ajouté, retiré, déplacé ou si son type change : un simple changement d'intitulé
    // n'appelle aucune confirmation. L'entrée modifiée est ignorée par le contrôle (p_exclude_id) pour simuler son retrait.
    const old = state.editing ? state.entries.find((c) => c.id === state.editing) : null;
    const wasFerie = !!old && old.kind === "ferie", isFerie = p.kind === "ferie";
    const sameDays = wasFerie && isFerie && day(old.start_date) === p.start && day(old.end_date) === p.end;
    const ranges = [];
    if (isFerie && !sameDays) ranges.push([p.start, p.end]);
    if (wasFerie && !sameDays) ranges.push([day(old.start_date), day(old.end_date)]);
    if (!ranges.length) return doSave(p);
    const from = ranges.map((r) => r[0]).sort()[0], to = ranges.map((r) => r[1]).sort().reverse()[0];
    let n;
    try { n = await impact(from, to, state.editing); } catch (e) { return say("Contrôle d'impact impossible : " + errText(e), "error"); }
    if (!n) return doSave(p);
    say("");
    ask([impactText(n), "Les jours ouvrables des absences concernées sont recalculés pour tout le monde. Enregistrer quand même ?"], "Enregistrer", () => doSave(p));
  }

  // ----- Confirmation d'une période importée, suppression -----
  async function confirmEntry(c) {
    const { error } = await sb.rpc("admin_calendar_confirm", { p_id: c.id });
    if (error) return say("Refusé : " + errText(error), "error");
    say("Période confirmée.", "ok");
    await reload();
  }
  async function askDelete(c) {
    closeConfirm();
    const lines = [`Supprimer « ${c.label} » (${period(c.start_date, c.end_date)}) ?`];
    if (c.kind === "ferie") {
      let n;
      try { n = await impact(day(c.start_date), day(c.end_date), c.id); } catch (e) { return say("Contrôle d'impact impossible : " + errText(e), "error"); }
      if (n) lines.unshift(impactText(n));
    }
    say("");
    ask(lines, "Supprimer", async () => {
      const { error } = await sb.rpc("admin_calendar_delete", { p_id: c.id });
      if (error) return say("Refusé : " + errText(error), "error");
      if (state.editing === c.id) resetForm();
      say("Entrée supprimée.", "ok");
      await reload();
    });
  }

  function init() {
    $("ac-form").addEventListener("submit", submit);
    $("ac-cancel").addEventListener("click", () => { closeConfirm(); say(""); resetForm(); });
    $("ac-kind").addEventListener("change", help);
    $("ac-start").addEventListener("change", () => { if (!$("ac-end").value || $("ac-end").value < $("ac-start").value) $("ac-end").value = $("ac-start").value; });
    const setYear = (y) => { if (y >= 2000 && y <= 2100) { state.year = y; renderList(); } };
    $("ac-prev").addEventListener("click", () => setYear(state.year - 1));
    $("ac-next").addEventListener("click", () => setYear(state.year + 1));
    $("ac-year").addEventListener("change", () => { const y = Number($("ac-year").value); if (y >= 2000 && y <= 2100) setYear(y); else $("ac-year").value = state.year; });
    $("ac-filter-kind").addEventListener("change", renderList);
    $("ac-q").addEventListener("input", renderList);
    let v = "list";
    try { v = localStorage.getItem("onconic-ac-view"); } catch (x) { /* stockage indisponible */ }
    document.querySelectorAll("#ac-views button").forEach((b) => b.addEventListener("click", () => setView(b.dataset.view)));
    $("ac-cprev").addEventListener("click", () => shift(-1));
    $("ac-cnext").addEventListener("click", () => shift(1));
    $("ac-ctoday").addEventListener("click", () => { state.sel = null; state.anchor = state.view === "window" ? monday(todayIso()) : todayIso(); renderList(); });
    $("ac-winlen").addEventListener("change", () => { state.winLen = Number($("ac-winlen").value); state.sel = null; state.anchor = monday(state.anchor); renderList(); });
    const onMobile = () => { if (state.view !== "list") renderList(); };
    try { if (mobile.addEventListener) mobile.addEventListener("change", onMobile); else mobile.addListener(onMobile); } catch (x) { /* navigateur ancien */ }
    setView(VIEWS.includes(v) ? v : "list");
    help();
    return reload();
  }

  (async () => {
    if (!sb) return ($("ug-status").textContent = "Service indisponible.");
    const { data } = await sb.auth.getSession();
    if (!data.session) return (location.href = "/fr/the-hive.html");
    $("logout").addEventListener("click", async () => { await sb.auth.signOut(); location.href = "/fr/"; });
    const { data: role } = await sb.rpc("current_role_name");
    if (role !== "admin" && role !== "direction") return ($("ug-status").textContent = "Page réservée à l'administration.");
    $("ug-status").hidden = true;
    $("ac-tool").hidden = false;
    await init();
  })();
})();
