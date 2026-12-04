// Congrès et formations : liste, calendrier, fiches modifiables par tous les membres, participation.
// Les coordonnées des participants viennent de event_attendees(), qui applique les consentements côté base.
(function () {
  const cfg = window.ONCONIC_CONFIG || {};
  const sb = window.supabase && cfg.supabaseUrl ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey) : null;

  const BLOCS = [
    ["Bloc 1", ["Sénologie", "Gynécologie", "Urologie"]],
    ["Bloc 2", ["Thoracique", "Neuro-oncologie", "Mélanome"]],
    ["Bloc 3", ["GI tube", "GI solide", "ORL", "Sarcomes", "Rad-Inter"]],
    ["ION", ["ION"]],
    ["UTOH", ["UTOH"]],
    ["Hématologie", ["Hématologie"]],
    ["Tournus / Autre", ["Tournus / Autre"]]
  ];
  const ALL = "Transversal"; // concerne toutes les cliniques
  const KINDS = [["congrès", "Congrès"], ["formation", "Formations"], ["symposium", "Symposiums"], ["webinaire", "Webinaires"]];
  const STATUS = [["going", "J'y vais"], ["maybe", "Peut-être"], ["presenting", "Je présente"]];
  const STATUS_LABEL = { going: "y va", maybe: "peut-être", presenting: "présente" };
  const MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
  const DAYS = ["lun", "mar", "mer", "jeu", "ven", "sam", "dim"];

  const $ = (id) => document.getElementById(id);
  const state = {
    events: [], att: new Map(), talks: new Map(), notes: new Map(), trials: [], me: null, role: "", q: "", clinic: "", kind: "", mine: false, past: false,
    view: "calendar", month: null, day: null, detail: null, editing: null
  };

  const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  function el(tag, cls, txt) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  }
  const badge = (txt, cls) => el("span", "ug-badge " + (cls || ""), txt);
  function button(label, cls, onClick) {
    const b = el("button", cls, label);
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
  }

  // ----- Dates (chaînes AAAA-MM-JJ, sans fuseau horaire) -----
  const pd = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
  const iso = (d) => d.toISOString().slice(0, 10);
  const todayIso = () => { const t = new Date(); return iso(new Date(Date.UTC(t.getFullYear(), t.getMonth(), t.getDate()))); };
  const addDays = (s, n) => { const d = pd(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
  const fmtShort = (s) => { const d = pd(s); const m = MONTHS[d.getUTCMonth()]; return `${d.getUTCDate()} ${m.length > 4 ? m.slice(0, 4) + "." : m}`; };
  const fmtFull = (s) => { const d = pd(s); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
  const fmtCH = (s) => s.split("-").reverse().join(".");
  function range(e) {
    const a = pd(e.start_date), b = pd(e.end_date);
    if (e.start_date === e.end_date) return fmtFull(e.start_date);
    if (a.getUTCFullYear() === b.getUTCFullYear() && a.getUTCMonth() === b.getUTCMonth())
      return `${a.getUTCDate()}–${b.getUTCDate()} ${MONTHS[b.getUTCMonth()]} ${b.getUTCFullYear()}`;
    if (a.getUTCFullYear() === b.getUTCFullYear()) return `${fmtShort(e.start_date)} – ${fmtFull(e.end_date)}`;
    return `${fmtFull(e.start_date)} – ${fmtFull(e.end_date)}`;
  }

  // ----- Données -----
  async function load() {
    const { data: events, error } = await sb.from("events").select("*").order("start_date").order("title").range(0, 1999);
    if (error) throw error;
    state.events = events || [];
    state.att = new Map();
    if (state.events.length) {
      const { data: rows } = await sb.rpc("event_attendees", { p_event_ids: state.events.map((e) => e.id) });
      for (const r of rows || []) {
        if (!state.att.has(r.event_id)) state.att.set(r.event_id, []);
        state.att.get(r.event_id).push(r);
      }
      // Présentations et retours : une erreur (fonctions absentes) n'empêche pas d'afficher le reste
      const ids = state.events.map((e) => e.id);
      const [talks, notes] = await Promise.all([sb.rpc("event_talks", { p_event_ids: ids }), sb.rpc("event_takeaways_list", { p_event_ids: ids })]);
      state.talks = group(talks.data); state.notes = group(notes.data);
    } else { state.talks = new Map(); state.notes = new Map(); }
    for (const e of state.events) e._hay = norm([e.title, e.description, e.city, e.country, e.venue, e.kind, (e.clinics || []).join(" ")].join(" "));
  }
  // Listes de personnes : nom de famille (OnconicSort) après réception ; sans le module, l'ordre reçu
  const sortByFamily = (list) => (window.OnconicSort ? window.OnconicSort.sortPeople(list, { mode: "family" }) : Array.from(list));
  const mine = (e) => (state.att.get(e.id) || []).find((a) => a.is_me);
  const group = (rows) => { const m = new Map(); for (const r of rows || []) { if (!m.has(r.event_id)) m.set(r.event_id, []); m.get(r.event_id).push(r); } return m; };

  // ----- Filtres -----
  function matches(e, ignorePast) {
    if (!ignorePast && !state.past && e.end_date < todayIso()) return false;
    if (state.clinic && !(e.clinics || []).some((c) => norm(c) === state.clinic || c === ALL)) return false;
    if (state.kind && e.kind !== state.kind) return false;
    if (state.mine && !mine(e)) return false;
    const tokens = norm(state.q).split(" ").filter(Boolean);
    return tokens.every((t) => e._hay.includes(t));
  }

  function fillClinics() {
    const sel = $("f-clinic");
    const upcoming = state.events.filter((e) => e.end_date >= todayIso());
    const count = (c) => upcoming.filter((e) => (e.clinics || []).some((x) => norm(x) === norm(c) || x === ALL)).length;
    const opt = (c) => { const o = el("option", null, `${c} (${count(c)})`); o.value = norm(c); return o; };
    const first = el("option", null, `Toutes les cliniques (${upcoming.length})`);
    first.value = "";
    sel.replaceChildren(first, ...BLOCS.map(([bloc, list]) => { const g = el("optgroup"); g.label = bloc; g.append(...list.map(opt)); return g; }));
    sel.value = state.clinic;
  }

  function kindChips() {
    const box = $("cg-kinds");
    const make = (v, label) => {
      const b = button(label, "ug-chip", () => { state.kind = state.kind === v ? "" : v; kindChips(); render(); });
      b.setAttribute("aria-pressed", String(state.kind === v));
      return b;
    };
    box.replaceChildren(make("", "Tous"), ...KINDS.map(([v, l]) => make(v, l)));
  }

  // ----- Affichage : calendrier par défaut ; liste seulement sur recherche ou si demandée -----
  const listMode = () => state.view === "list" || state.q.trim() !== "";

  function filterCount() {
    const n = (state.clinic ? 1 : 0) + (state.kind ? 1 : 0) + (state.mine ? 1 : 0) + (state.past ? 1 : 0);
    $("cg-fcount").textContent = n ? `(${n})` : "";
  }

  function render() {
    filterCount();
    const list = state.events.filter((e) => matches(e));
    $("ug-count").textContent = `${list.length} événement${list.length > 1 ? "s" : ""}` + (state.past ? "" : " à venir");
    renderPrivacyHint();
    const lm = listMode();
    $("v-list").setAttribute("aria-pressed", String(lm));
    $("v-cal").setAttribute("aria-pressed", String(!lm));
    $("cg-list").hidden = !lm;
    $("cg-cal").hidden = lm;
    $("cg-detail").hidden = lm;
    if (!lm) { renderCalendar(); renderDetail(); return; }
    const out = $("cg-list");
    out.replaceChildren();
    if (!list.length) {
      const p = el("div", "cg-empty");
      p.append(el("p", null, state.q ? `Aucun événement ne correspond à « ${state.q} ».` : "Aucun événement pour ces filtres."));
      p.append(button(state.q ? `Créer « ${state.q} »` : "Ajouter un événement", "btn", () => openForm(null, { title: state.q })));
      out.append(p);
      return;
    }
    let month = "";
    for (const e of list) {
      const m = e.start_date.slice(0, 7);
      if (m !== month) {
        month = m;
        const d = pd(e.start_date);
        out.append(el("h2", "cg-month", `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`));
      }
      out.append(card(e));
    }
  }

  function renderDetail() {
    const box = $("cg-detail");
    const e = state.detail && state.events.find((x) => x.id === state.detail);
    if (!e) { box.replaceChildren(); return; }
    const d = card(e);
    box.replaceChildren(d, button("Fermer la fiche", "btn btn-outline ug-copy cg-close", () => { state.detail = null; renderDetail(); }));
    d.open = true;
  }

  function renderPrivacyHint() {
    const going = state.events.some((e) => mine(e));
    const hint = $("cg-privacy");
    hint.hidden = !(going && state.me && !state.me.show_in_events);
    if (!hint.hidden && !hint.firstChild) {
      hint.append("Votre participation n'est visible que par vous : les autres membres voient seulement « un autre membre ». Pour afficher votre nom, ");
      const a = el("a", null, "activez-le dans Mon compte");
      a.href = "/fr/app/compte.html#ruche";
      hint.append(a, ".");
    }
  }

  function card(e) {
    const d = el("details", "ug-card cg-card");
    d.id = "ev-" + e.id;
    const s = el("summary");
    const date = el("div", "cg-date");
    const sd = pd(e.start_date);
    date.append(el("strong", null, String(sd.getUTCDate())), el("span", null, MONTHS[sd.getUTCMonth()].slice(0, 3)));
    const head = el("div", "ug-head");
    head.append(el("span", "ug-name", e.title));
    const meta = el("div", "ug-meta");
    meta.append(badge(e.kind));
    if (e.format !== "présentiel") meta.append(badge(e.format));
    if (e.to_confirm) meta.append(badge("Dates à confirmer", "ug-warn"));
    if (e.in_absence_calendar) meta.append(badge("Agenda des absences", "cg-abs-badge"));
    (e.clinics || []).forEach((c) => meta.append(badge(c === ALL ? "Toutes cliniques" : c, "cg-clinic-badge")));
    head.append(meta);
    head.append(el("p", "cg-when", [range(e), [e.city, e.country].filter(Boolean).join(", ")].filter(Boolean).join(" · ")));
    const att = state.att.get(e.id) || [];
    const me = mine(e);
    const line = el("p", "cg-who");
    if (me) line.append(badge("Vous : " + STATUS[STATUS.findIndex(([k]) => k === me.status)][1], "cg-me"), " ");
    const others = att.filter((a) => !a.is_me);
    if (others.length) line.append(`${others.length} autre${others.length > 1 ? "s" : ""} membre${others.length > 1 ? "s" : ""} de The Hive`);
    if (me || others.length) head.append(line);
    s.append(date, head);
    d.append(s);
    d.addEventListener("toggle", () => { if (d.open && !d.dataset.ready) body(d, e); });
    return d;
  }

  function body(d, e) {
    d.dataset.ready = "1";
    const b = el("div", "ug-body cg-body");
    if (e.description) b.append(el("p", "cg-desc", e.description));
    const facts = el("dl", "ug-dl");
    const fact = (k, v) => { if (v) facts.append(el("dt", null, k), el("dd", null, v)); };
    fact("Dates", range(e));
    fact("Lieu", [e.venue, e.city, e.country].filter(Boolean).join(", "));
    fact("Abstracts", e.abstract_deadline && "jusqu'au " + fmtCH(e.abstract_deadline));
    fact("Tarif réduit", e.early_deadline && "jusqu'au " + fmtCH(e.early_deadline));
    b.append(facts);
    const links = el("div", "btn-row cg-links");
    if (e.url) { const a = el("a", "btn btn-outline ug-copy", "Site officiel"); a.href = e.url; a.target = "_blank"; a.rel = "noopener noreferrer"; links.append(a); }
    links.append(button("Ajouter à mon agenda", "btn btn-outline ug-copy", () => ics(e)));
    b.append(links);

    // Participation
    const part = el("div", "cg-part");
    part.append(el("h3", null, "Qui d'autre butine ?"));
    const me = mine(e);
    const choice = el("div", "cg-status", null);
    choice.setAttribute("role", "group");
    choice.setAttribute("aria-label", "Ma participation");
    for (const [k, label] of STATUS) {
      const c = button(label, "ug-chip", () => setStatus(e, me && me.status === k ? null : k));
      c.setAttribute("aria-pressed", String(!!me && me.status === k));
      choice.append(c);
    }
    part.append(choice);
    const att = (state.att.get(e.id) || []).filter((a) => !a.is_me);
    const named = att.filter((a) => a.name), anon = att.length - named.length;
    if (!att.length) part.append(el("p", "muted", "Aucun autre membre inscrit pour l'instant."));
    const ul = el("ul", "cg-people");
    // Intervenants d'abord (ordre du serveur), puis nom de famille par défaut ou au choix (OnconicSort, après réception)
    const drawPeople = () => {
      ul.replaceChildren();
      const sortedNamed = window.OnconicSort
        ? [true, false].flatMap((pres) => window.OnconicSort.sortPeople(named.filter((a) => (a.status === "presenting") === pres), { mode: window.OnconicSort.getMode("congres-participants", ["family", "first"]) }))
        : named;
      for (const a of sortedNamed) {
        const li = el("li");
        li.append(el("strong", null, a.name), el("span", "muted", " " + STATUS_LABEL[a.status]));
        const contact = el("span", "cg-contact");
        if (a.email) { const m = el("a", null, "E-mail"); m.href = `mailto:${a.email}?subject=${encodeURIComponent(e.title)}`; contact.append(m); }
        const wa = waLink(a.phone, e.title);
        if (wa) { const w = el("a", null, "WhatsApp"); w.href = wa; w.target = "_blank"; w.rel = "noopener noreferrer"; contact.append(w); }
        li.append(contact);
        ul.append(li);
      }
    };
    drawPeople();
    if (window.OnconicSort && named.length > 1) part.append(window.OnconicSort.control("congres-participants", { modes: ["family", "first"], onChange: drawPeople }));
    if (named.length) part.append(ul);
    if (anon) part.append(el("p", "muted", `${named.length ? "Et " : ""}${anon} membre${anon > 1 ? "s" : ""} qui préfère${anon > 1 ? "nt" : ""} rester discret${anon > 1 ? "s" : ""}.`));
    const talks = state.talks.get(e.id) || [];
    if (me && me.status === "presenting") part.append(talkForm(e, talks.find((t) => t.is_me)));
    if (talks.length) part.append(talkList(talks));
    part.append(whatsapp(e, !!me));
    b.append(part);
    b.append(notesBlock(e, !!me));

    // Gestion
    const tools = el("div", "btn-row cg-tools");
    tools.append(button("Modifier", "btn btn-outline ug-copy", () => openForm(e)));
    tools.append(button("Dupliquer pour une autre édition", "btn btn-outline ug-copy", () => openForm(null, duplicate(e))));
    if (state.role === "admin" || e.created_by === state.me.id) tools.append(button("Supprimer", "btn btn-outline ug-copy lt-danger", () => remove(e)));
    b.append(tools);
    b.append(el("p", "muted cg-stamp", `Dernière modification le ${new Date(e.updated_at).toLocaleDateString("fr-CH")}${e.source ? " · source : " + e.source : ""}`));
    d.append(b);
  }

  // ----- Détail de la présentation (statut « Je présente ») -----
  const TALK_TYPES = [["oral", "Communication orale"], ["poster", "Poster"], ["invité", "Orateur invité"], ["table ronde", "Table ronde"]];
  const TALK_LABEL = Object.fromEntries(TALK_TYPES);

  function field(label, input) { const l = el("label", null, label); l.append(input); return l; }
  function say(msg, text, ok) { msg.className = "form-msg" + (text ? (ok ? " ok" : " error") : ""); msg.textContent = text || ""; }

  function talkForm(e, t) {
    const f = el("form", "cg-talk");
    f.noValidate = true;
    f.append(el("h4", null, "Ma présentation"));
    const title = el("input");
    title.maxLength = 200; title.value = t ? t.talk_title : ""; title.placeholder = "Titre de la communication";
    const type = el("select");
    type.append(new Option("Choisir", ""));
    TALK_TYPES.forEach(([v, l]) => type.append(new Option(l, v)));
    type.value = (t && t.talk_type) || "";
    const date = el("input");
    date.type = "date"; date.min = e.start_date; date.max = e.end_date; date.value = (t && t.talk_date) || "";
    const time = el("input");
    time.type = "time"; time.value = t && t.talk_time ? t.talk_time.slice(0, 5) : "";
    const msg = el("p", "form-msg");
    msg.setAttribute("role", "status");
    const save = el("button", "btn ug-copy", "Enregistrer");
    save.type = "submit";
    const grid = el("div", "cg-talk-grid");
    grid.append(field("Titre", title), field("Type", type), field("Date", date), field("Heure", time));
    f.append(grid, save, msg);
    f.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const v = title.value.trim();
      if (v && v.length < 3) return say(msg, "Titre : 3 caractères au moins.");
      if (time.value && !date.value) return say(msg, "Indiquez aussi la date.");
      const values = v ? { talk_title: v, talk_type: type.value || null, talk_date: date.value || null, talk_time: time.value || null }
        : { talk_title: null, talk_type: null, talk_date: null, talk_time: null };
      const { error } = await sb.from("event_participants").update(values).eq("event_id", e.id).eq("user_id", state.me.id);
      if (error) return say(msg, "Enregistrement impossible : " + error.message);
      await refresh(e.id);
    });
    return f;
  }

  function talkList(talks) {
    const box = el("div", "cg-talks");
    box.append(el("h4", null, "Présentations"));
    const ul = el("ul", "cg-people");
    for (const t of talks) {
      const li = el("li");
      li.append(el("strong", null, t.talk_title));
      const when = t.talk_date ? fmtCH(t.talk_date) + (t.talk_time ? " à " + t.talk_time.slice(0, 5) : "") : "";
      li.append(el("span", "muted", " " + [t.is_me ? "Vous" : t.name, TALK_LABEL[t.talk_type], when].filter(Boolean).join(" · ")));
      ul.append(li);
    }
    box.append(ul);
    return box;
  }

  // ----- Retours de congrès : « ce que j'en retiens » -----
  function notesBlock(e, going) {
    const box = el("div", "cg-notes");
    box.append(el("h3", null, "Retours de congrès"));
    const notes = state.notes.get(e.id) || [];
    const started = e.start_date <= todayIso();
    if (!notes.length) box.append(el("p", "muted", started ? "Aucun retour pour l'instant." : "Les retours s'ouvrent le premier jour de l'événement."));
    for (const n of notes) box.append(noteCard(e, n));
    if (started && going) box.append(noteForm(e, notes.find((n) => n.is_me)));
    else if (started) box.append(el("p", "muted", "Seuls les membres qui participent à l'événement peuvent publier un retour : indiquez votre participation ci-dessus."));
    return box;
  }

  function noteCard(e, n) {
    const c = el("article", "cg-note");
    const head = el("p", "cg-note-head");
    head.append(el("strong", null, n.is_me ? "Vous" : n.author || "Un membre"), el("span", "muted", " · " + new Date(n.updated_at).toLocaleDateString("fr-CH")));
    c.append(head, el("p", "cg-note-body", n.body));
    if (n.trial_slug) {
      const t = state.trials.find((x) => x.slug === n.trial_slug);
      const a = el("a", null, "Fiche Key trials : " + (t ? t.acronym : n.trial_slug));
      a.href = "/app/trials.html?t=" + encodeURIComponent(n.trial_slug);
      const p = el("p", "cg-note-link");
      p.append(a);
      c.append(p);
    }
    if (state.role === "admin" && !n.is_me) {
      c.append(button("Supprimer ce retour", "btn btn-outline ug-copy lt-danger", async () => {
        if (!(await OnconicDialog.confirm("Supprimer ce retour ?", { confirmLabel: "Supprimer", danger: true }))) return;
        const { error } = await sb.from("event_takeaways").delete().eq("id", n.id);
        if (error) return OnconicDialog.alert("Suppression refusée : " + error.message, { title: "Action impossible" });
        await refresh(e.id);
      }));
    }
    return c;
  }

  function noteForm(e, existing) {
    const f = el("form", "cg-note-form");
    f.noValidate = true;
    f.append(el("h4", null, existing ? "Modifier mon retour" : "Mon retour"));
    const ta = el("textarea");
    ta.rows = 4; ta.maxLength = 1200; ta.value = existing ? existing.body : "";
    ta.placeholder = "3 à 5 lignes : ce que vous retenez, ce qui change votre pratique. Aucune donnée de patient.";
    ta.setAttribute("aria-label", "Mon retour de congrès");
    f.append(ta);
    const sel = el("select");
    sel.setAttribute("aria-label", "Fiche Key trials liée");
    sel.append(new Option("Lier une fiche Key trials (facultatif)", ""));
    state.trials.forEach((t) => sel.append(new Option(t.acronym, t.slug)));
    sel.value = (existing && existing.trial_slug) || "";
    if (state.trials.length) f.append(sel);
    const msg = el("p", "form-msg");
    msg.setAttribute("role", "status");
    const row = el("div", "btn-row");
    const save = el("button", "btn ug-copy", existing ? "Enregistrer" : "Publier");
    save.type = "submit";
    row.append(save);
    if (existing) row.append(button("Supprimer", "btn btn-outline ug-copy lt-danger", async () => {
      if (!(await OnconicDialog.confirm("Supprimer votre retour ?", { confirmLabel: "Supprimer", danger: true }))) return;
      const { error } = await sb.from("event_takeaways").delete().eq("id", existing.id);
      if (error) return say(msg, "Suppression impossible : " + error.message);
      await refresh(e.id);
    }));
    f.append(row, msg);
    f.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const body = ta.value.trim();
      if (body.length < 10) return say(msg, "Écrivez au moins quelques mots (10 caractères).");
      const trial_slug = sel.value || null;
      const { error } = existing
        ? await sb.from("event_takeaways").update({ body, trial_slug }).eq("id", existing.id)
        : await sb.from("event_takeaways").insert({ event_id: e.id, body, trial_slug });
      if (error) return say(msg, "Publication impossible : " + error.message);
      await refresh(e.id);
    });
    return f;
  }

  // ----- Abonnement à l'agenda personnel (flux iCal) -----
  async function subscribeBody(box) {
    const get = async (reset) => {
      const { data, error } = await sb.rpc("calendar_token", { p_reset: !!reset });
      if (error || !data) throw error || new Error("jeton");
      return data;
    };
    const feed = (t) => `${cfg.supabaseUrl}/functions/v1/calendar-feed?t=${t}`;
    box.replaceChildren(el("p", "muted", "Chargement…"));
    let token;
    try { token = await get(false); } catch (err) { box.replaceChildren(el("p", "form-msg error", "Abonnement indisponible pour l'instant.")); return; }
    const render = () => {
      const url = feed(token);
      box.replaceChildren();
      box.append(el("p", null, "Un lien privé garde votre agenda à jour : les événements où vous participez, leurs échéances (abstracts, tarif réduit, avec rappel) et vos présentations. Ne le partagez pas."));
      box.append(el("p", "cg-note", "Ce lien privé sert aussi à votre agenda des absences et à l'agenda combiné : générer un nouveau lien les coupe tous, il faudra vous réabonner partout."));
      const row = el("div", "cg-wa-row");
      const input = el("input");
      input.readOnly = true; input.value = url; input.setAttribute("aria-label", "Lien d'abonnement à votre agenda");
      input.addEventListener("focus", () => input.select());
      const copy = button("Copier le lien", "btn btn-outline ug-copy", async () => {
        try { await navigator.clipboard.writeText(url); copy.textContent = "Copié"; } catch (x) { input.select(); copy.textContent = "Sélectionné : copiez"; }
        setTimeout(() => (copy.textContent = "Copier le lien"), 1800);
      });
      row.append(input, copy);
      box.append(row);
      const open = el("a", "btn ug-copy", "Ouvrir dans mon agenda");
      open.href = url.replace(/^https:/, "webcal:");
      const actions = el("div", "btn-row");
      actions.append(open, button("Générer un nouveau lien", "btn btn-outline ug-copy", async () => {
        if (!(await OnconicDialog.confirm("Générer un nouveau lien ? Les anciens liens cesseront de fonctionner dans vos agendas (congrès, absences et agenda combiné).", { confirmLabel: "Générer" }))) return;
        try { token = await get(true); render(); } catch (x) { OnconicDialog.alert("Impossible de renouveler le lien.", { title: "Action impossible" }); }
      }));
      box.append(actions);
      const ol = el("ol", "cg-steps");
      ["iPhone, iPad, Mac : touchez « Ouvrir dans mon agenda » puis « S'abonner ».",
        "Google Agenda : Autres agendas › À partir de l'URL, collez le lien (Google actualise jusqu'à une fois par jour).",
        "Outlook : Ajouter un calendrier › S'abonner à partir du web, collez le lien."].forEach((t) => ol.append(el("li", null, t)));
      box.append(ol);
      // Lien combiné : congrès et absences dans un seul agenda (même jeton)
      const both = `${cfg.supabaseUrl}/functions/v1/agenda-feed?t=${token}`;
      const comb = el("div", "cg-combined");
      comb.append(el("h4", null, "Tout dans un seul agenda"),
        el("p", "muted", "Ce lien réunit vos congrès et vos absences dans un même agenda. Abonnez-vous à celui-ci ou aux liens séparés, pas aux deux, pour éviter les doublons."));
      const crow = el("div", "cg-wa-row");
      const cin = el("input");
      cin.readOnly = true; cin.value = both; cin.setAttribute("aria-label", "Lien d'abonnement à votre agenda combiné (congrès et absences)");
      cin.addEventListener("focus", () => cin.select());
      const ccopy = button("Copier le lien", "btn btn-outline ug-copy", async () => {
        try { await navigator.clipboard.writeText(both); ccopy.textContent = "Copié"; } catch (x) { cin.select(); ccopy.textContent = "Sélectionné : copiez"; }
        setTimeout(() => (ccopy.textContent = "Copier le lien"), 1800);
      });
      crow.append(cin, ccopy);
      const copen = el("a", "btn ug-copy", "Ouvrir dans mon agenda");
      copen.href = both.replace(/^https:/, "webcal:");
      const cact = el("div", "btn-row");
      cact.append(copen);
      comb.append(crow, cact);
      box.append(comb);
    };
    render();
  }

  // WhatsApp ne permet pas de créer un groupe depuis un site : un participant le crée dans l'app,
  // colle ici le lien d'invitation, et chaque participant le rejoint en un clic.
  function whatsapp(e, going) {
    const box = el("div", "cg-wa");
    const share = el("a", "btn btn-outline ug-copy", "Partager sur WhatsApp");
    share.href = `https://wa.me/?text=${encodeURIComponent(`${e.title} (${range(e)}) : qui y va ? https://onconic.ch/app/congres.html?e=${e.id}`)}`;
    share.target = "_blank"; share.rel = "noopener noreferrer";
    if (e.whatsapp_url) {
      const join = el("a", "btn ug-copy", "Rejoindre le groupe WhatsApp");
      join.href = e.whatsapp_url; join.target = "_blank"; join.rel = "noopener noreferrer";
      box.append(el("div", "btn-row", null));
      box.lastChild.append(join, share);
      return box;
    }
    box.append(share);
    if (!going) return box;
    const help = el("details", "cg-wa-help");
    help.append(el("summary", null, "Créer le groupe WhatsApp des participants"));
    const ol = el("ol");
    ["Dans WhatsApp, créez un groupe (« Nouveau groupe ») avec un premier participant.",
      "Ouvrez les infos du groupe › « Inviter via un lien » › « Copier le lien ».",
      "Collez le lien ci-dessous : tous les membres inscrits pourront rejoindre le groupe en un clic."].forEach((t) => ol.append(el("li", null, t)));
    const row = el("div", "cg-wa-row");
    const input = el("input");
    input.type = "url"; input.placeholder = "https://chat.whatsapp.com/…"; input.setAttribute("aria-label", "Lien d'invitation du groupe");
    const save = button("Enregistrer le lien", "btn ug-copy", async () => {
      const v = input.value.trim();
      if (!/^https:\/\/chat\.whatsapp\.com\/\S+$/.test(v)) { input.setCustomValidity("Lien attendu : https://chat.whatsapp.com/…"); input.reportValidity(); return; }
      const { error } = await sb.from("events").update({ whatsapp_url: v }).eq("id", e.id);
      if (error) return OnconicDialog.alert("Enregistrement impossible : " + error.message, { title: "Action impossible" });
      await refresh(e.id);
    });
    input.addEventListener("input", () => input.setCustomValidity(""));
    row.append(input, save);
    help.append(ol, row);
    box.append(help);
    return box;
  }

  // Numéro suisse ou international → lien wa.me (chiffres seulement, indicatif sans « + »)
  function waLink(phone, title) {
    if (!phone) return null;
    let p = phone.trim().replace(/[^\d+]/g, "");
    if (p.startsWith("+")) p = p.slice(1);
    else if (p.startsWith("00")) p = p.slice(2);
    else if (p.startsWith("0")) p = "41" + p.slice(1);
    if (!/^\d{8,15}$/.test(p)) return null;
    return `https://wa.me/${p}?text=${encodeURIComponent(`Bonjour, je vois sur Onconic que tu vas aussi à ${title}.`)}`;
  }

  async function setStatus(e, status) {
    const before = (mine(e) || {}).status;
    const q = status
      ? sb.from("event_participants").upsert({ event_id: e.id, user_id: state.me.id, status }, { onConflict: "event_id,user_id" })
      : sb.from("event_participants").delete().eq("event_id", e.id).eq("user_id", state.me.id);
    const { error } = await q;
    if (error) return OnconicDialog.alert("Impossible d'enregistrer : " + error.message, { title: "Action impossible" });
    // Prévient (une seule fois par événement) les autres membres qui ont accepté les notifications ; sans effet sur la page
    if (status === "going" || status === "presenting") sb.functions.invoke("notify-event-join", { body: { event_id: e.id } }).catch(() => {});
    await refresh(e.id);
    // Nouvelle participation ferme : propose de déclarer l'absence correspondante (outil Absences)
    if ((status === "going" || status === "presenting") && before !== "going" && before !== "presenting") proposeAbsence(e);
  }

  // ----- Proposition de demande d'absence après « J'y vais » ou « Je présente » -----
  const absState = { event: null, done: false };
  const periodCH = (a, b) => (a === b ? fmtCH(a) : `${fmtCH(a)} – ${fmtCH(b)}`);
  async function proposeAbsence(e) {
    const start = e.start_date, end = e.end_date || e.start_date;
    if (end < todayIso()) return;
    let existing = [], drafts = [], validators = { validators: [], fallback: false };
    try {
      const ctx = await sb.rpc("absence_context");
      if (ctx.error || !ctx.data) return; // pas d'accès à l'outil Absences : rien à proposer
      const res = await sb.rpc("absence_list", { p_user: null });
      if (res.error) return;
      const mine = res.data || [];
      existing = mine.filter((a) => (a.status === "draft" || a.status === "requested" || a.status === "approved")
        && String(a.start_date).slice(0, 10) <= end && String(a.end_date).slice(0, 10) >= start);
      drafts = mine.filter((a) => a.status === "draft");
      const v = await sb.rpc("absence_my_validators");
      if (v.data) validators = v.data;
    } catch (err) { return; }
    absState.event = e; absState.done = false; absState.validators = validators;
    $("cg-abs-warn").replaceChildren();
    $("cg-abs-msg").textContent = ""; $("cg-abs-msg").className = "form-msg";
    $("cg-abs-fields").hidden = false;
    $("cg-abs-send").hidden = false;
    $("cg-abs-link").hidden = true;
    $("cg-abs-close").textContent = "Non merci";
    $("cg-abs-title").textContent = "Demander une absence ?";
    $("cg-abs-start").value = start; $("cg-abs-end").value = end; $("cg-abs-note").value = e.title.slice(0, 200);
    $("cg-abs-hint").textContent = e.to_confirm
      ? "Les dates de cet événement sont à confirmer : vérifiez-les avant d'envoyer. Chaque validateur concerné doit valider ; vous êtes prévenu·e par e-mail."
      : "Vous pouvez élargir les dates (voyage, récupération). Chaque validateur concerné doit valider ; vous êtes prévenu·e par e-mail.";
    if (existing.length) {
      // Déjà couvert : on le dit, sans proposer de doublon
      $("cg-abs-title").textContent = "Absence déjà déclarée";
      $("cg-abs-intro").textContent = `Vous avez déjà une absence demandée ou validée qui touche ces dates (${existing.map((a) => periodCH(String(a.start_date).slice(0, 10), String(a.end_date).slice(0, 10))).join(", ")}).`;
      $("cg-abs-fields").hidden = true; $("cg-abs-send").hidden = true;
      $("cg-abs-link").hidden = false; $("cg-abs-close").textContent = "Fermer";
    } else {
      const vnames = sortByFamily(validators.validators || []).map((x) => x.name).join(", ");
      $("cg-abs-intro").textContent = `Vous participez à « ${e.title} » (${periodCH(start, end)}). Voulez-vous demander l'absence correspondante, avec le motif « congrès » ? `
        + (vnames ? (validators.fallback ? `Aucun validateur n'est désigné pour vos cliniques : la demande sera envoyée par e-mail à l'administration (${vnames}).` : `Une demande de validation sera envoyée par e-mail à : ${vnames}. Chaque validateur doit valider.`) : "Une demande de validation sera envoyée par e-mail à l'administration.")
        + (drafts.length ? ` Vos ${drafts.length} autre${drafts.length > 1 ? "s" : ""} demande${drafts.length > 1 ? "s" : ""} en brouillon (${drafts.map((a) => periodCH(String(a.start_date).slice(0, 10), String(a.end_date).slice(0, 10))).join(" ; ")}) partira${drafts.length > 1 ? "ont" : ""} en même temps.` : "");
      $("cg-abs-send").textContent = "Envoyer la demande de validation";
    }
    $("cg-abs").showModal();
  }
  async function sendAbsence(ev) {
    ev.preventDefault();
    if (absState.done) return;
    const msg = $("cg-abs-msg"), btn = $("cg-abs-send");
    const start = $("cg-abs-start").value, end = $("cg-abs-end").value;
    if (!start || !end || end < start) { msg.className = "form-msg error"; msg.textContent = "Vérifiez les dates."; return; }
    btn.disabled = true;
    msg.className = "form-msg"; msg.textContent = "Envoi en cours…";
    try {
      const { data, error } = await sb.rpc("absence_request", { p_kind: "congres", p_note: $("cg-abs-note").value.trim(), p_start: start, p_end: end });
      if (error) { msg.className = "form-msg error"; msg.textContent = error.message; return; }
      // Cliquer sur « Envoyer » vaut confirmation : les validateurs nommés dans le popup reçoivent un e-mail
      const sent = await sb.rpc("absence_submit");
      if (sent.error) { msg.className = "form-msg error"; msg.textContent = "Brouillon enregistré, mais l'envoi a échoué : " + sent.error.message + " Ouvrez Absences pour l'envoyer."; $("cg-abs-fields").hidden = true; btn.hidden = true; $("cg-abs-link").hidden = false; $("cg-abs-close").textContent = "Fermer"; return; }
      absState.done = true;
      try { sb.functions.invoke("notify-absence", { body: {} }).catch(() => {}); } catch (err) { /* facultatif */ }
      const who = sortByFamily((sent.data && sent.data.validators) || []).map((x) => x.name).join(", ") || "l'administration";
      $("cg-abs-title").textContent = "Demande envoyée";
      $("cg-abs-intro").textContent = `Absence « congrès » demandée du ${periodCH(start, end)}. ${who} ${(((sent.data && sent.data.validators) || []).length > 1) ? "ont été prévenus" : "a été prévenu·e"} par e-mail ; vous serez prévenu·e dès que tout est validé, ou dès qu'un validateur refuse. Elle apparaît en hachuré dans le planning jusqu'à sa validation.`;
      $("cg-abs-fields").hidden = true; btn.hidden = true;
      msg.textContent = ""; msg.className = "form-msg";
      const warn = $("cg-abs-warn");
      warn.replaceChildren();
      if ((data.conflicts || []).length) {
        const box = el("div", "ab-warn");
        box.append(el("strong", null, "Attention : trop d'absences en même temps"));
        const ul = el("ul");
        data.conflicts.forEach((c) => ul.append(el("li", null, `Du ${periodCH(String(c.first_day).slice(0, 10), String(c.last_day).slice(0, 10))} : ${c.peak} membres de la clinique ${c.clinic} seraient absents en même temps (maximum prévu : ${c.max_absent})${(c.others || []).length ? ". Déjà absent·e·s ou en demande : " + c.others.join(", ") + "." : "."}`)));
        box.append(ul, el("p", "muted", "La demande est quand même transmise ; le valideur voit le même avertissement."));
        warn.append(box);
      }
      $("cg-abs-link").hidden = false;
      $("cg-abs-close").textContent = "Fermer";
    } finally { btn.disabled = false; }
  }

  async function remove(e) {
    if (!(await OnconicDialog.confirm(`Supprimer « ${e.title} » pour tous les membres ?`, { confirmLabel: "Supprimer", danger: true }))) return;
    const { error } = await sb.from("events").delete().eq("id", e.id);
    if (error) return OnconicDialog.alert("Suppression refusée : " + error.message, { title: "Action impossible" });
    await refresh();
  }

  async function refresh(openId) {
    await load();
    fillClinics();
    render();
    if (openId) reveal(openId);
  }

  function reveal(id) {
    const e = state.events.find((x) => x.id === id);
    if (!e) return;
    if (e.end_date < todayIso() && !state.past) { state.past = true; $("f-past").checked = true; }
    if (listMode()) {
      if (!matches(e)) { state.q = ""; $("q").value = ""; state.clinic = ""; $("f-clinic").value = ""; state.kind = ""; state.mine = false; $("f-mine").checked = false; kindChips(); }
      render();
      if (listMode()) {
        const d = document.getElementById("ev-" + id);
        if (d) { d.open = true; d.scrollIntoView({ behavior: "smooth", block: "start" }); }
        return;
      }
    }
    // Calendrier : on se place sur le mois de l'événement et sa fiche s'ouvre sous la grille
    state.month = e.start_date.slice(0, 7) + "-01";
    state.detail = id;
    render();
    $("cg-detail").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // ----- Export agenda (.ics, journées entières) -----
  function ics(e) {
    const esc = (s) => String(s || "").replace(/\\/g, "\\\\").replace(/([,;])/g, "\\$1").replace(/\n/g, "\\n");
    const day = (s) => s.replace(/-/g, "");
    const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Onconic//Congres//FR", "CALSCALE:GREGORIAN", "BEGIN:VEVENT",
      `UID:event-${e.id}@onconic.ch`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`,
      `DTSTART;VALUE=DATE:${day(e.start_date)}`, `DTEND;VALUE=DATE:${day(addDays(e.end_date, 1))}`,
      `SUMMARY:${esc(e.title)}`, `LOCATION:${esc([e.venue, e.city, e.country].filter(Boolean).join(", "))}`,
      `DESCRIPTION:${esc([e.description, e.url].filter(Boolean).join("\n"))}`];
    if (e.url) lines.push(`URL:${e.url}`);
    lines.push("END:VEVENT", "END:VCALENDAR");
    const url = URL.createObjectURL(new Blob([lines.join("\r\n")], { type: "text/calendar" }));
    const a = el("a");
    a.href = url; a.download = norm(e.title).replace(/ /g, "-").slice(0, 60) + ".ics";
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  // ----- Calendrier -----
  function setView(v) {
    state.view = v;
    if (v === "calendar" && state.q) { state.q = ""; $("q").value = ""; }
    render();
  }

  function renderCalendar() {
    const box = $("cg-cal");
    if (!state.month) state.month = todayIso().slice(0, 7) + "-01";
    const first = pd(state.month);
    const y = first.getUTCFullYear(), m = first.getUTCMonth();
    const nav = el("div", "cg-cal-nav");
    const shift = (n) => { const d = new Date(Date.UTC(y, m + n, 1)); state.month = iso(d); state.day = null; renderCalendar(); };
    const title = el("h2", "cg-month");
    const monthBtn = el("button", "cg-month-btn", `${MONTHS[m]} ${y}`);
    monthBtn.type = "button";
    title.append(monthBtn);
    if (window.monthPicker) window.monthPicker(monthBtn, { get: () => ({ y, m }), onPick: (yy, mm) => { state.month = iso(new Date(Date.UTC(yy, mm, 1))); state.day = null; renderCalendar(); } });
    nav.append(button("‹", "btn btn-outline ug-copy", () => shift(-1)), title,
      button("›", "btn btn-outline ug-copy", () => shift(1)),
      button("Aujourd'hui", "btn btn-outline ug-copy", () => { state.month = todayIso().slice(0, 7) + "-01"; state.day = todayIso(); renderCalendar(); }));
    const grid = el("div", "cg-grid-cal");
    grid.setAttribute("role", "grid");
    DAYS.forEach((d) => grid.append(el("div", "cg-dow", d)));
    const lead = (first.getUTCDay() + 6) % 7; // lundi en premier
    const start = addDays(state.month, -lead);
    const events = state.events.filter((e) => matches(e, true));
    for (let i = 0; i < 42; i++) {
      const day = addDays(start, i);
      if (i >= 35 && pd(day).getUTCMonth() !== m) break;
      const cell = el("div", "cg-day" + (pd(day).getUTCMonth() !== m ? " out" : "") + (day === todayIso() ? " today" : "") + (day === state.day ? " sel" : ""));
      cell.tabIndex = 0;
      cell.setAttribute("role", "gridcell");
      cell.append(el("span", "cg-num", String(pd(day).getUTCDate())));
      const todays = events.filter((e) => e.start_date <= day && e.end_date >= day);
      cell.setAttribute("aria-label", `${fmtFull(day)} : ${todays.length} événement${todays.length > 1 ? "s" : ""}`);
      for (const e of todays.slice(0, 3)) {
        const chip = button(e.title, "cg-chip k-" + norm(e.kind) + (mine(e) ? " mine" : ""), (ev) => { ev.stopPropagation(); reveal(e.id); });
        chip.title = `${e.title} · ${range(e)}`;
        cell.append(chip);
      }
      if (todays.length > 3) cell.append(el("span", "cg-more", `+${todays.length - 3}`));
      const pick = () => { state.day = day; renderCalendar(); };
      cell.addEventListener("click", pick);
      cell.addEventListener("keydown", (k) => { if (k.key === "Enter" || k.key === " ") { k.preventDefault(); pick(); } });
      grid.append(cell);
    }
    const dayList = el("div", "cg-daylist");
    if (state.day) {
      const todays = events.filter((e) => e.start_date <= state.day && e.end_date >= state.day);
      dayList.append(el("h3", null, fmtFull(state.day)));
      if (!todays.length) dayList.append(el("p", "muted", "Aucun événement ce jour-là."));
      for (const e of todays) {
        const row = button(`${e.title} · ${range(e)}${e.city ? " · " + e.city : ""}`, "cg-dayitem", () => reveal(e.id));
        dayList.append(row);
      }
    }
    box.replaceChildren(nav, grid, dayList);
  }

  // ----- Formulaire -----
  function duplicate(e) {
    const bump = (s) => s && (() => { const d = pd(s); d.setUTCFullYear(d.getUTCFullYear() + 1); return iso(d); })();
    const c = Object.assign({}, e);
    delete c.id;
    c.title = e.title.replace(/\b(20\d\d)\b/, (y) => String(+y + 1));
    if (c.title === e.title) c.title = e.title + " (nouvelle édition)";
    c.start_date = bump(e.start_date); c.end_date = bump(e.end_date);
    c.abstract_deadline = null; c.early_deadline = null; c.whatsapp_url = null;
    c.to_confirm = true;
    c.in_absence_calendar = false;
    return c;
  }

  function openForm(e, preset) {
    state.editing = e;
    const f = $("cg-form");
    f.reset();
    $("cg-form-msg").textContent = "";
    $("cg-form-title").textContent = e ? "Modifier l'événement" : preset && preset.start_date ? "Nouvelle édition" : "Nouvel événement";
    const src = e || preset || {};
    for (const k of ["title", "kind", "format", "start_date", "end_date", "city", "country", "venue", "url", "description", "abstract_deadline", "early_deadline", "whatsapp_url"]) {
      if (f.elements[k] && src[k] != null) f.elements[k].value = src[k];
    }
    f.elements.to_confirm.checked = !!src.to_confirm;
    // Congrès important : réservé à l'admin (une nouvelle édition ne reprend pas le signalement)
    $("cg-abs-flag").hidden = state.role !== "admin" && state.role !== "direction";
    f.elements.in_absence_calendar.checked = !!(e && e.in_absence_calendar);
    const box = $("cg-clinics");
    box.querySelectorAll("label").forEach((l) => l.remove());
    for (const c of [ALL].concat(BLOCS.flatMap(([, l]) => l))) {
      const l = el("label", "cg-check");
      const i = el("input");
      i.type = "checkbox"; i.name = "clinics"; i.value = c;
      // Nouvelle fiche : la clinique filtrée est cochée d'office
      i.checked = src.clinics ? src.clinics.includes(c) : !!state.clinic && norm(c) === state.clinic;
      l.append(i, " " + (c === ALL ? "Toutes (transversal)" : c));
      box.append(l);
    }
    similar();
    $("cg-dialog").showModal();
    f.elements.title.focus();
  }

  // Doublons probables : mêmes mots significatifs dans le titre (années et mots courants ignorés)
  const STOP = new Set(["congress", "congres", "annual", "meeting", "the", "of", "on", "and", "for", "de", "du", "la", "le", "des", "et", "international", "european", "world", "swiss", "symposium", "conference", "workshop"]);
  const words = (t) => new Set(norm(t).split(" ").filter((w) => w.length > 2 && !/^\d+$/.test(w) && !STOP.has(w)));
  function similar() {
    const box = $("cg-similar");
    const t = $("cg-form").elements.title.value;
    const w = words(t);
    box.replaceChildren();
    if (w.size === 0) { box.hidden = true; return; }
    // Score : mots communs, pénalisé par les mots en trop ; puis l'édition la plus récente
    const score = (e) => { const x = words(e.title); const common = [...x].filter((k) => w.has(k)).length; return common ? common * 2 - (x.size - common) : -99; };
    const hits = state.events.filter((e) => (!state.editing || e.id !== state.editing.id) && [...words(e.title)].filter((x) => w.has(x)).length >= Math.min(2, w.size))
      .sort((a, b) => score(b) - score(a) || b.start_date.localeCompare(a.start_date)).slice(0, 4);
    box.hidden = !hits.length;
    if (!hits.length) return;
    box.append(el("p", null, "Existe peut-être déjà :"));
    for (const e of hits) {
      const row = el("div", "cg-sim-row");
      row.append(el("span", null, `${e.title} · ${range(e)}`),
        button("Ouvrir", "btn btn-outline ug-copy", () => { $("cg-dialog").close(); reveal(e.id); }),
        button("Dupliquer", "btn btn-outline ug-copy", () => openForm(null, duplicate(e))));
      box.append(row);
    }
  }

  async function save(ev) {
    ev.preventDefault();
    const f = $("cg-form"), msg = $("cg-form-msg");
    const v = (k) => (f.elements[k].value || "").trim() || null;
    const row = {
      title: v("title"), kind: v("kind"), format: v("format"), start_date: v("start_date"), end_date: v("end_date") || v("start_date"),
      city: v("city"), country: v("country"), venue: v("venue"), url: v("url"), description: v("description"),
      abstract_deadline: v("abstract_deadline"), early_deadline: v("early_deadline"), whatsapp_url: v("whatsapp_url"),
      to_confirm: f.elements.to_confirm.checked, clinics: [...f.querySelectorAll('input[name="clinics"]:checked')].map((i) => i.value)
    };
    if (state.role === "admin" || state.role === "direction") row.in_absence_calendar = f.elements.in_absence_calendar.checked;
    const err = (t) => { msg.className = "form-msg error"; msg.textContent = t; };
    if (!row.title || row.title.length < 3) return err("Le titre est obligatoire.");
    if (!row.start_date) return err("La date de début est obligatoire.");
    if (row.end_date < row.start_date) return err("La date de fin précède la date de début.");
    if (!row.clinics.length) return err("Cochez au moins une clinique.");
    if (row.url && !/^https?:\/\//.test(row.url)) return err("Le site officiel doit commencer par https://");
    if (row.whatsapp_url && !/^https:\/\/chat\.whatsapp\.com\//.test(row.whatsapp_url)) return err("Le lien WhatsApp doit commencer par https://chat.whatsapp.com/");
    msg.className = "form-msg"; msg.textContent = "Enregistrement…";
    const q = state.editing
      ? sb.from("events").update(row).eq("id", state.editing.id).select("id").single()
      : sb.from("events").insert(Object.assign(row, { created_by: state.me.id, source: "membre" })).select("id").single();
    const { data, error } = await q;
    if (error) return err(error.code === "23505" ? "Cet événement existe déjà à cette date." : "Refusé : " + error.message);
    $("cg-dialog").close();
    await refresh(data.id);
  }

  // ----- Démarrage -----
  (async () => {
    if (!sb) return ($("ug-status").textContent = "Service indisponible.");
    const { data } = await sb.auth.getSession();
    if (!data.session) return (location.href = "/fr/the-hive.html");
    $("logout").addEventListener("click", async () => { await sb.auth.signOut(); location.href = "/fr/"; });
    const { data: profile } = await sb.from("profiles").select("role, show_in_events, contactable").eq("id", data.session.user.id).single();
    state.role = profile ? profile.role : "member";
    state.me = Object.assign({ id: data.session.user.id }, profile || {});
    const { data: canUse } = await sb.rpc("has_tool", { p_tool: "congres" });
    if (state.role !== "admin" && canUse !== true) {
      $("ug-status").textContent = "Cet espace est réservé aux membres validés de The Hive.";
      return;
    }
    // Fiches Key trials que ce membre peut lier à un retour (vide s'il n'a pas accès à l'outil)
    try { const { data: tr } = await sb.from("key_trials").select("slug, acronym").order("acronym"); state.trials = tr || []; } catch (e) { /* facultatif */ }
    try { await load(); } catch (e) { $("ug-status").textContent = "Chargement impossible : " + e.message; return; }
    $("ug-status").hidden = true;
    $("cg-tool").hidden = false;
    fillClinics();
    kindChips();
    $("q").addEventListener("input", (e) => { state.q = e.target.value; render(); });
    $("cg-filter-toggle").addEventListener("click", (e) => {
      const open = $("cg-tool").classList.toggle("filters-open");
      e.currentTarget.setAttribute("aria-expanded", String(open));
    });
    $("f-clinic").addEventListener("change", (e) => { state.clinic = e.target.value; render(); });
    $("f-mine").addEventListener("change", (e) => { state.mine = e.target.checked; render(); });
    $("f-past").addEventListener("change", (e) => { state.past = e.target.checked; render(); });
    $("v-list").addEventListener("click", () => setView("list"));
    $("v-cal").addEventListener("click", () => setView("calendar"));
    $("cg-new").addEventListener("click", () => openForm(null, { title: state.q }));
    $("cg-form").addEventListener("submit", save);
    $("cg-form").elements.title.addEventListener("input", similar);
    $("cg-form").elements.start_date.addEventListener("change", (e) => {
      const end = $("cg-form").elements.end_date;
      if (!end.value || end.value < e.target.value) end.value = e.target.value;
    });
    $("cg-cancel").addEventListener("click", () => $("cg-dialog").close());
    $("cg-abs-form").addEventListener("submit", sendAbsence);
    $("cg-abs-close").addEventListener("click", () => $("cg-abs").close());
    $("cg-abs-start").addEventListener("change", () => { if (!$("cg-abs-end").value || $("cg-abs-end").value < $("cg-abs-start").value) $("cg-abs-end").value = $("cg-abs-start").value; });
    // « S'abonner à l'agenda » : le panneau (lien, copie, instructions) n'apparaît qu'au clic sur le bouton
    const subBtn = $("cg-sub-btn"), subBox = $("cg-subscribe");
    const subToggle = (open) => {
      subBox.hidden = !open;
      subBtn.setAttribute("aria-expanded", String(open));
      if (open && !subBox.dataset.ready) { subBox.dataset.ready = "1"; subscribeBody($("cg-subscribe-body")); }
    };
    subBtn.addEventListener("click", () => subToggle(subBox.hidden));
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && !subBox.hidden) { subToggle(false); subBtn.focus(); }
    });
    render();
    const id = +new URLSearchParams(location.search).get("e");
    if (id) reveal(id);
  })();
})();
