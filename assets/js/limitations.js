// Limitations LS : recherche des limitations en vigueur et des codes d'indication, textes d'ordonnance per os validés.
// La LS est chargée une fois (oncologie et traitements associés), puis tout se passe dans le navigateur.
(function () {
  const cfg = window.ONCONIC_CONFIG || {};
  const sb = window.supabase && cfg.supabaseUrl ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey) : null;
  const EXCELJS = "https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js";
  const $ = (id) => document.getElementById(id);

  // Types de cancer par clinique ; l'expression repère le cancer dans le texte de la limitation
  const CANCERS = {
    "Thoracique": [["CBNPC", /non[- ]a petites cellules|cbnpc|cpnpc|nsclc/], ["CPPC", /(?<!non[- ])a petites cellules|cppc|sclc/],
      ["Mésothéliome", /mesotheliome/], ["Thymome / carcinome thymique", /thym/]],
    "Sénologie": [["Cancer du sein", /sein|mammaire/]],
    "Gynécologie": [["Ovaire, trompe, péritoine", /ovair|trompe|peritoine/], ["Endomètre", /endometr|uterus|uterin/],
      ["Col de l'utérus", /col de l.uterus|col uterin|cervical/], ["Vulve", /vulv/]],
    "Urologie": [["Prostate", /prostat/], ["Rein", /renal|cellules renales|rein/], ["Urothélial / vessie", /urothel|vessie/],
      ["Tumeur germinale", /germinal|testicul/]],
    "Neuro-oncologie": [["Gliome", /gliom|glioblastome|astrocytome|oligodendro/], ["Métastases cérébrales", /cerebral|snc|systeme nerveux central/]],
    "Mélanome": [["Mélanome", /melanome/], ["Carcinome de Merkel", /merkel/], ["Carcinome épidermoïde cutané", /epidermoide cutane|cutane.{0,40}epidermoide/],
      ["Carcinome basocellulaire", /basocellulaire/]],
    "GI tube": [["Œsophage", /oesophag/], ["Estomac / jonction œsogastrique", /gastri|estomac|jonction/], ["Colorectal", /colorectal|colon|rectum|rectal/],
      ["Canal anal", /canal anal|\banal\b/], ["GIST", /stromal|gist/], ["Tumeur neuroendocrine (hors pancréas)", /^(?!.*pancrea).*neuroendocrine/]],
    "GI solide": [["Pancréas", /pancrea/], ["Voies biliaires", /biliaire|cholangio/], ["Carcinome hépatocellulaire", /hepatocellulaire|chc\b/],
      ["Tumeur neuroendocrine pancréatique", /neuroendocrine.*pancrea|pancrea.*neuroendocrine/]],
    "ORL": [["Carcinome épidermoïde tête et cou", /tete et (du )?cou|orl|oropharyn|hypopharyn|larynx|cavite buccale/], ["Nasopharynx", /nasopharyn/],
      ["Thyroïde", /thyroid/], ["Glandes salivaires", /salivaire/]],
    "Sarcomes": [["Sarcome des tissus mous", /sarcome|liposarcome|leiomyosarcome/], ["GIST", /stromal|gist/], ["Ostéosarcome", /osteosarcome/],
      ["Tumeur desmoïde", /desmoide/]],
    "Rad-Inter": [["Carcinome hépatocellulaire", /hepatocellulaire|chc\b/]]
  };
  const CLINICS = Object.keys(CANCERS);
  const GUARANTEE = /garantie|accord prealable|autorisation prealable|consultation prealable du medecin[- ]conseil/;

  const state = { products: [], limits: [], rx: [], changes: [], meta: null, admin: false, uid: null, pick: {}, rxPick: {}, sitPick: {}, pres: {}, cart: [] };

  const norm = (s) => String(s || "").replace(/œ/g, "oe").replace(/Œ/g, "OE").replace(/æ/g, "ae").replace(/Æ/g, "AE").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  function el(tag, cls, txt) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  }
  const button = (label, cls, fn) => { const b = el("button", cls, label); b.type = "button"; b.addEventListener("click", fn); return b; };
  function loadScript(src, global) {
    return new Promise((ok, ko) => {
      if (window[global]) return ok();
      const s = document.createElement("script");
      s.src = src; s.onload = ok; s.onerror = () => ko(new Error("chargement de " + global + " impossible"));
      document.head.append(s);
    });
  }
  async function copy(btn, text, label) {
    try { await navigator.clipboard.writeText(text); btn.textContent = "Copié"; } catch (x) { btn.textContent = "Copie impossible"; }
    setTimeout(() => (btn.textContent = label), 1500);
  }
  const fmtDate = (s) => (s ? String(s).replace(/^(\d{4})-(\d{2})-(\d{2}).*$/, "$3.$2.$1") : "");

  // ----- Chargement -----
  async function all(table, cols) {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await sb.from(table).select(cols).range(from, from + 999);
      if (error) throw error;
      out.push(...data);
      if (data.length < 1000) return out;
    }
  }
  // Textes d'ordonnance ; « strengths » (dosages du Compendium) peut manquer tant que supabase/sl_rx_auto.sql n'est pas exécuté
  const RX_COLS = "id, substance, product_line, indication, indication_match, sig, dose_levels, dose_note, source, status, position, updated_at, validated_at";
  const loadRx = () => all("sl_rx", RX_COLS + ", strengths").catch(() => all("sl_rx", RX_COLS));
  async function load() {
    const [products, limits, rx, changes, meta] = await Promise.all([
      all("sl_products", "specialty, galenic, substance, atc, limited, peros"),
      all("sl_limitations", "specialty, substance, atc, galenics, lim_code, ind_code, valid_from, valid_to, body"),
      loadRx(),
      all("sl_changes", "kind, specialty, substance, lim_code, ind_code"),
      sb.from("sl_meta").select("source_file, imported_at, product_count, limitation_count").maybeSingle()
    ]);
    // Textes cherchables : produit (marque, forme, substance, ATC) et limitation (codes, texte), évalués séparément
    const bySpec = new Map();
    for (const l of limits) {
      l._s = norm(l.substance); l._body = norm(l.body); l._forms = formsOf(l);
      l._t = norm([l.lim_code, l.ind_code, l.body].join(" "));
      if (!bySpec.has(l.specialty)) bySpec.set(l.specialty, []);
      bySpec.get(l.specialty).push(l);
    }
    for (const p of products) {
      p._s = norm(p.substance); p._b = norm(p.specialty); p._g = norm(p.galenic);
      p._n = norm([p.specialty, p.substance].join(" "));
      p._t = norm([p.specialty, p.galenic, p.substance, p.atc].join(" "));
    }
    state.bySpec = bySpec;
    // Voie des présentations injectables : mention explicite (SC, sous-cutané) ; une « sol inj » d'une spécialité qui a aussi
    // un concentré pour perfusion est la forme sous-cutanée (Keytruda, Opdivo, Tecentriq…)
    const perfSpecs = new Set(products.filter((p) => /^(conc perf|sol perf|subst seche)/.test(p._g)).map((p) => p.specialty));
    for (const p of products) {
      p._sc = !p.peros && (SC_RE.test(p._t) || (/^sol inj/.test(p._g) && perfSpecs.has(p.specialty)));
      p._iv = !p.peros && !p._sc && IV_P.test(p._t);
    }
    for (const r of rx) r._k = stem(norm(r.substance));
    state.products = products; state.limits = limits; state.changes = changes; state.meta = meta.data;
    state.rx = rx.sort((a, b) => a.position - b.position || a.product_line.localeCompare(b.product_line));
  }

  function renderMeta() {
    const m = state.meta;
    $("ls-source").textContent = m
      ? `Liste des spécialités : ${m.source_file}, importée le ${new Date(m.imported_at).toLocaleDateString("fr-CH")} (${plur(m.product_count, "produit", "produits")}, ${plur(m.limitation_count, "limitation", "limitations")}, oncologie et traitements associés).`
      : "Liste des spécialités pas encore importée.";
    const box = $("ls-changes");
    if (!state.changes.length) { box.hidden = true; return; }
    const n = (k) => state.changes.filter((c) => c.kind === k).length;
    box.querySelector("summary").textContent = `Changements de la dernière mise à jour des limitations : ${n("new")} nouvelle(s), ${n("changed")} modifiée(s), ${n("removed")} supprimée(s)`;
    const LBL = { new: "Nouvelle", changed: "Modifiée", removed: "Supprimée" };
    $("ls-changes-list").replaceChildren(...state.changes.slice().sort((a, b) => a.kind.localeCompare(b.kind) || a.specialty.localeCompare(b.specialty)).map((c) => {
      const li = el("li");
      li.append(el("span", "ug-badge ls-ch-" + c.kind, LBL[c.kind]), ` ${c.specialty} (${c.substance || ""}) · ${c.ind_code || c.lim_code}`);
      return li;
    }));
    box.hidden = false;
  }

  function fillDatalist() {
    const names = new Set();
    for (const p of state.products) { names.add(p.specialty); names.add(shortSubstance(p.substance)); }
    $("ls-list").replaceChildren(...[...names].filter(Boolean).sort((a, b) => a.localeCompare(b)).map((v) => { const o = el("option"); o.value = v; return o; }));
  }
  // « Osimertinibum (mésilate) » → « osimertinibum »
  const shortSubstance = (s) => String(s || "").split(/[,(]/)[0].trim();

  // ----- Recherche libre -----
  // Chaque mot doit figurer dans le produit (marque, forme, substance, ATC) ou dans la limitation elle-même.
  // Un mot correspond au début d'un mot du texte (« oesophag » trouve « oesophagien », « iv » ne trouve pas « nivolumab »).
  const freeTokens = () => norm($("ls-free").value).split(" ").map((t) => t.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "")).filter((t) => t.length >= 2);
  const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const wordStem = (t) => (/\d/.test(t) || t.length <= 5 ? t : t.replace(/(es|e|s)$/, ""));
  const NSCLC = ["cbnpc", "cpnpc", "nsclc", "non a petites cellules", "non-a petites cellules"];
  const SYN = {
    cbnpc: NSCLC, cpnpc: NSCLC, nsclc: NSCLC,
    cppc: ["cppc", "sclc"], sclc: ["cppc", "sclc"],
    her2: ["her2", "her-2", "erbb2"],
    orl: ["orl", "tete et cou", "hnscc", "scchn", "voies aerodigestives"],
    chc: ["chc", "hcc", "hepatocellulaire"], hcc: ["chc", "hcc", "hepatocellulaire"],
    crc: ["crc", "colorectal"], colorectal: ["crc", "colorectal"],
    rcc: ["rcc", "cellules renales", "renal"],
    crpc: ["crpc", "mcrpc", "resistant a la castration"], mcrpc: ["crpc", "mcrpc", "resistant a la castration"],
    sein: ["sein", "mammaire"], mammaire: ["sein", "mammaire"],
    neoadjuvant: ["neoadjuvant", "neo-adjuvant", "preoperatoire", "pre-operatoire"],
    adjuvant: ["adjuvant", "postoperatoire", "post-operatoire"]
  };
  const pre = (a) => "(?:^|[^a-z0-9])" + esc(wordStem(a));
  // Voie : déduite de la forme galénique et des mentions explicites, jamais du « IV » d'un stade
  const IV_P = /(?:^|[^a-z0-9])(?:conc perf|sol perf|perf|conc inj|subst seche|iv|i\.v\.)(?![a-z])/, IV_L = /intraveineu|(?:^|[^a-z])i\.v\./;
  const SC_RE = /(?:^|[^a-z0-9])(?:(?:sc|s\.c\.)(?![a-z])|sous-cutan|sous cutan|subcutan)/;
  function matcher(t) {
    if (/^(iv|i\.v|intraveineu\w*|perfusion)$/.test(t)) return { route: "_iv", l: (s) => IV_L.test(s) };
    if (/^(sc|s\.c|sous-cutane\w*|souscutane\w*|subcutane\w*)$/.test(t)) return { route: "_sc", l: (s) => SC_RE.test(s) };
    const re = new RegExp((SYN[t] || [t]).map(pre).join("|"));
    return { p: (p) => re.test(p._t), name: (p) => re.test(p._n), l: (s) => re.test(s) };
  }
  const appliesTo = (l, p) => !l._forms.length || l._forms.includes(p._g);
  // Filtre un groupe (une substance) : garde les présentations concernées et note les limitations qui correspondent
  function freeMatch(g, ms) {
    const products = [], hits = new Set(), seen = new Set();
    let name = false;
    for (const p of g.products) {
      // Une voie (iv, sc) ne s'applique qu'aux présentations injectables
      if (ms.some((m) => m.route) && p.peros) continue;
      const pm = ms.map((m) => (m.route ? p[m.route] : m.p(p)));
      const whole = pm.every(Boolean);
      let any = whole;
      for (const l of state.bySpec.get(p.specialty) || []) {
        if (!appliesTo(l, p)) continue;
        seen.add(limKey(l));
        if (whole || ms.every((m, i) => pm[i] || m.l(l._t))) { hits.add(limKey(l)); any = true; }
      }
      if (any) { products.push(p); if (ms.some((m) => m.name && m.name(p))) name = true; }
    }
    if (!products.length) return null;
    // Pertinence : nom du médicament trouvé, puis part des limitations du médicament qui correspondent
    const share = seen.size ? hits.size / seen.size : 1;
    return Object.assign({}, g, { products, hits, score: (name ? 10 : 0) + share });
  }
  function applyFree(groups, toks) {
    if (!toks.length) return groups;
    const ms = toks.map(matcher);
    return groups.map((g) => freeMatch(g, ms)).filter(Boolean)
      .sort((a, b) => b.score - a.score || a.substance.localeCompare(b.substance, "fr"));
  }

  // ----- Recherche -----
  function terms() {
    return $("ls-q").value.split(/[,;+\n]|\bet\b/).map((t) => norm(t)).filter((t) => t.length >= 3);
  }

  // Racine commune français/latin : « capécitabine » ↔ « Capecitabinum », « témozolomide » ↔ « Temozolomidum »
  const stem = (t) => (t.length > 5 ? t.replace(/e$/, "") : t);

  function search(term) {
    const st = term === null ? "" : stem(term);
    const hits = state.products.filter((p) => term === null || p._s.includes(st) || p._b.includes(term));
    // Regroupement par substance (première DCI), toutes spécialités confondues (originaux et génériques)
    const groups = new Map();
    for (const p of hits) {
      const k = norm(shortSubstance(p.substance));
      if (!groups.has(k)) groups.set(k, { key: k, substance: shortSubstance(p.substance), products: [] });
      groups.get(k).products.push(p);
    }
    return [...groups.values()];
  }

  // Conditionnement choisi dans la liste de la carte : « spécialité|forme », vide = tous
  const presKey = (p) => p.specialty + "|" + (p.galenic || "");
  const formsOf = (l) => String(l.galenics || "").split(";").map((f) => norm(f)).filter(Boolean);
  const limKey = (l) => (l.ind_code || l.lim_code) + "|" + l._body;
  function limitsOf(group, pres) {
    let specs = new Set(group.products.map((p) => p.specialty));
    let form = null;
    if (pres) { const [sp, gal] = pres.split("|"); specs = new Set([sp]); form = norm(gal); }
    const seen = new Map();
    for (const l of state.limits) {
      if (!specs.has(l.specialty)) continue;
      // La LS indique les formes concernées par chaque limitation ; sans indication, la limitation vaut pour toutes
      if (form) { const fs = l._forms; if (fs.length && !fs.includes(form)) continue; }
      // Recherche libre limitée à certaines présentations (ex. « keytruda sc ») : seules leurs limitations comptent
      else if (group.hits && !group.products.some((p) => p.specialty === l.specialty && appliesTo(l, p))) continue;
      const k = limKey(l);
      if (!seen.has(k)) seen.set(k, Object.assign({}, l, { specialties: [l.specialty] }));
      else if (!seen.get(k).specialties.includes(l.specialty)) seen.get(k).specialties.push(l.specialty);
    }
    return [...seen.values()].sort((a, b) => String(a.ind_code || a.lim_code).localeCompare(String(b.ind_code || b.lim_code)));
  }

  const MAX_GROUPS = 40;
  function render() {
    const box = $("ls-results");
    const ts = terms(), toks = freeTokens();
    const filtering = toks.length > 0;
    if (!ts.length && !toks.length) { box.replaceChildren(); return; }
    const cancer = cancerRegex();
    const out = [];
    if (ts.length) {
      for (const t of ts) {
        const found = search(t), groups = applyFree(found, toks);
        if (!groups.length) { out.push(filtering && found.length ? noneForFilter(t) : notFound(t)); continue; }
        for (const g of groups) out.push(card(g, cancer));
      }
    } else {
      const groups = applyFree(search(null), toks);
      if (!groups.length) out.push(el("p", "ls-none", "Aucun produit de la LS ne correspond à cette recherche."));
      else {
        out.push(el("p", "muted ls-cap", groups.length > MAX_GROUPS ? `${groups.length} substances correspondent ; les ${MAX_GROUPS} premières sont affichées. Précisez la recherche.` : `${plur(groups.length, "substance correspond", "substances correspondent")} à la recherche.`));
        groups.slice(0, MAX_GROUPS).forEach((g) => out.push(card(g, cancer)));
      }
    }
    box.replaceChildren(...out);
  }
  function noneForFilter(t) {
    const c = el("article", "card ls-card");
    c.append(el("h3", null, t), el("p", "ls-none", "Présent dans la LS, mais aucune présentation ne correspond à la recherche libre."));
    return c;
  }

  function cancerRegex() {
    const list = CANCERS[$("ls-clinic").value] || [];
    const c = list.find(([n]) => n === $("ls-cancer").value);
    return c ? { name: c[0], re: c[1] } : null;
  }

  function notFound(t) {
    const c = el("article", "card ls-card");
    c.append(el("h3", null, t));
    const p = el("p", "ls-none");
    p.append("Introuvable dans la LS (oncologie et traitements associés). S'il s'agit d'un médicament hors liste ou d'une indication hors limitation, une demande de garantie de prise en charge (art. 71a-d OAMal) est nécessaire : ");
    const a = el("a", null, "Lettres d'assurance");
    a.href = "/app/lettres.html?q=" + encodeURIComponent(t);
    p.append(a, ".");
    c.append(p);
    return c;
  }

  function card(g, cancer) {
    const c = el("article", "card ls-card");
    c.append(el("h3", null, g.substance));
    const specs = [...new Set(g.products.map((p) => p.specialty))];
    c.append(el("p", "muted ls-specs", specs.join(", ")));
    // Liste des conditionnements : chacun peut avoir ses propres limitations et codes d'indication (ex. Keytruda IV et SC)
    const pres = [...new Map(g.products.map((p) => [presKey(p), p])).values()]
      .sort((a, b) => a.specialty.localeCompare(b.specialty, "fr") || String(a.galenic).localeCompare(String(b.galenic), "fr", { numeric: true }));
    if (state.pres[g.key] && !pres.some((p) => presKey(p) === state.pres[g.key])) delete state.pres[g.key];
    if (pres.length > 1) {
      const lab = el("label", "ls-pres");
      const sel = el("select");
      const all0 = el("option", null, `Tous les conditionnements (${pres.length})`); all0.value = ""; sel.append(all0);
      for (const p of pres) { const o = el("option", null, specs.length > 1 ? `${p.specialty} · ${p.galenic}` : p.galenic); o.value = presKey(p); sel.append(o); }
      sel.value = state.pres[g.key] || "";
      sel.addEventListener("change", () => { state.pres[g.key] = sel.value; render(); });
      lab.append(el("span", null, "Conditionnement"), sel);
      c.append(lab);
    } else if (pres.length === 1) c.append(el("p", "muted ls-specs", "Conditionnement : " + pres[0].galenic));
    const all = limitsOf(g, state.pres[g.key] || null);
    // Recherche libre : les limitations qui correspondent d'abord, les autres repliées
    const hit = g.hits ? all.filter((l) => g.hits.has(limKey(l))) : all;
    const limits = hit.length ? hit : all;
    const off = limits === all ? [] : all.filter((l) => !g.hits.has(limKey(l)));
    const limited = g.products.some((p) => p.limited) || all.length > 0;

    if (!limited) {
      c.append(el("p", "ls-free", "Aucune limitation en cours : prise en charge dans le cadre de l'autorisation Swissmedic."));
    } else if (!limits.length) {
      c.append(el("p", "ls-none", "Limitation signalée dans les données de base, mais texte introuvable dans l'onglet Limitations : vérifiez sur la LS en ligne."));
    } else {
      const match = cancer ? limits.filter((l) => cancer.re.test(l._body)) : limits;
      const rest = cancer ? limits.filter((l) => !match.includes(l)) : [];
      if (cancer && !match.length) {
        c.append(el("p", "ls-none", `Aucune limitation de ce médicament ne mentionne « ${cancer.name} » : indication probablement hors limitation (garantie de prise en charge nécessaire). Limitations en vigueur ci-dessous.`));
      }
      const shown = match.length ? match : limits;
      const hidden = (match.length ? rest : []).concat(off);
      if (!state.pick[g.key] || !limits.some((l) => key(l) === state.pick[g.key])) state.pick[g.key] = shown.length === 1 ? key(shown[0]) : null;
      const list = el("div", "ls-lims");
      shown.forEach((l) => list.append(limitBox(g, l)));
      c.append(list);
      if (hidden.length) {
        const d = el("details", "ls-more");
        d.append(el("summary", null, `Autres limitations de ce médicament (${hidden.length})`));
        hidden.forEach((l) => d.append(limitBox(g, l)));
        c.append(d);
      }
    }
    const peros = g.products.some((p) => p.peros);
    if (peros) c.append(rxBlock(g, limits, cancer));
    return c;
  }

  const key = (l) => l.specialty + "|" + l.lim_code;

  function limitBox(g, l) {
    const box = el("div", "ls-lim");
    const head = el("div", "ls-lim-head");
    const radio = el("input");
    radio.type = "radio"; radio.name = "pick-" + g.key; radio.checked = state.pick[g.key] === key(l);
    radio.setAttribute("aria-label", "Utiliser ce code pour l'ordonnance");
    radio.addEventListener("change", () => { state.pick[g.key] = key(l); render(); });
    const code = el("strong", "ls-code", l.ind_code || "sans code d'indication");
    head.append(radio, code);
    if (l.ind_code) head.append(button("Copier le code", "btn btn-outline ug-copy ls-copy", (e) => copy(e.target, l.ind_code, "Copier le code")));
    head.append(el("span", "ug-badge", "Limitation " + l.lim_code));
    if (GUARANTEE.test(l._body)) head.append(el("span", "ug-badge ls-guar", "Garantie préalable de l'assureur"));
    if (l.valid_to) head.append(el("span", "ug-badge ls-until", "Limité au " + fmtDate(l.valid_to)));
    box.append(head);
    const meta = [l.specialties.length > 1 ? "Spécialités : " + l.specialties.join(", ") : "Spécialité : " + l.specialty,
      l.galenics ? "Formes : " + l.galenics : "", l.valid_from ? "Valable dès le " + fmtDate(l.valid_from) : ""].filter(Boolean).join(" · ");
    box.append(el("p", "muted ls-lim-meta", meta));
    const body = el("p", "ls-body", l.body || "");
    box.append(body);
    return box;
  }

  // ----- Ordonnance per os (textes validés uniquement côté médecins) -----
  // Indication d'une posologie : présélection par mots-clés (texte de la limitation choisie, type de cancer), sinon choix manuel
  const keywords = (v) => norm(v.indication_match).split(";").map((k) => k.trim()).filter(Boolean);
  function matchesIndication(v, lim, cancer) {
    const hay = (lim ? lim._body : "") + " " + (cancer ? norm(cancer.name) : "");
    return keywords(v).some((k) => hay.includes(k));
  }

  function rxBlock(g, limits, cancer) {
    const wrap = el("div", "ls-rx");
    // Textes validés et brouillons : tous visibles des utilisateurs de l'outil ; un brouillon porte un avertissement
    const tpls = state.rx.filter((r) => g.key.includes(r._k));
    wrap.append(el("h4", null, "Ordonnance (per os)"));
    if (!tpls.length) {
      wrap.append(el("p", "muted", "Aucun texte d'ordonnance pour cette substance."));
      return wrap;
    }
    // Avertissement affiché avant la génération, sans validation à cocher ; hors du texte copié (copie et panier) : seul `text` est copié
    wrap.append(el("p", "ls-disclaimer", "Suggestion de dosage fondée sur l'information professionnelle du Compendium. Le médecin reste responsable de la prescription : il tient compte de la situation clinique et du patient, et prescrit sous sa propre responsabilité."));
    // La dose dépend de la situation clinique (monothérapie, association, stade...) : on la choisit d'abord ;
    // la présentation (dosage du comprimé, forme galénique) n'est demandée que s'il en reste plusieurs pour cette situation
    const lim = limits.find((l) => key(l) === state.pick[g.key]);
    const sits = [...new Set(tpls.map((x) => x.indication || ""))];
    const doseOf = (v) => {
      const lv = Array.isArray(v.dose_levels) && v.dose_levels[0] && v.dose_levels[0][1];
      const m = /^S\.\s*(\d[\d.,]*\s*(?:mg|µg|g)(?:\/m²)?)/.exec(v.sig || "");
      return lv || (m ? m[1] : "");
    };
    let sit = sits[0], choose = false;
    if (sits.length > 1) {
      // Jamais de choix par défaut silencieux : présélection seulement si un seul libellé correspond à la limitation ou au cancer
      sit = state.sitPick[g.key];
      if (!sits.includes(sit)) {
        const m = sits.filter((s) => tpls.some((v) => (v.indication || "") === s && matchesIndication(v, lim, cancer)));
        sit = m.length === 1 ? m[0] : null;
      }
      choose = sit === null;
      const sel = el("select", "ls-rx-sel");
      sel.append(new Option("Choisir la situation clinique", ""));
      sits.forEach((s) => {
        const d = doseOf(tpls.find((v) => (v.indication || "") === s));
        const o = new Option((s || "Posologie standard") + (d ? " · " + d : ""), s || "__standard");
        sel.append(o);
      });
      sel.value = choose ? "" : sit || "__standard";
      sel.addEventListener("change", () => { state.sitPick[g.key] = sel.value === "__standard" ? "" : sel.value || null; render(); });
      const lab = el("label", "ls-rx-label", "Situation clinique"); lab.append(sel); wrap.append(lab);
      wrap.append(el("p", "ls-note ls-variant-note", "La posologie de cette substance dépend de la situation clinique : choisissez-la d'abord, la présentation en découle."));
    } else if (sit) {
      wrap.append(el("p", "ls-note ls-variant-note", "Situation : " + sit));
    }
    const cands = choose ? [] : tpls.filter((x) => (x.indication || "") === sit);
    const lines = [...new Set(cands.map((x) => x.product_line))];
    const pk = g.key + "|" + sit;
    const line = choose ? "" : lines.includes(state.rxPick[pk]) ? state.rxPick[pk] : lines[0];
    if (lines.length > 1) {
      const sel = el("select", "ls-rx-sel");
      lines.forEach((l) => { const o = el("option", null, l); o.value = l; sel.append(o); });
      sel.value = line;
      sel.addEventListener("change", () => { state.rxPick[pk] = sel.value; render(); });
      const lab = el("label", "ls-rx-label", "Présentation"); lab.append(sel); wrap.append(lab);
    }
    const t = choose ? null : cands.find((x) => x.product_line === line);
    if (!choose && sits.length > 1 && lim && keywords(t).length && !matchesIndication(t, lim, null)) {
      wrap.append(el("p", "ls-note ls-warn", "La situation choisie ne correspond pas au texte de la limitation sélectionnée : vérifiez la dose."));
    }
    const text = choose
      ? "[choisir la situation clinique pour afficher la posologie]"
      : [line, t.sig].concat(lim ? [lim.ind_code ? `Code d'indication : ${lim.ind_code}` : `Limitation : ${lim.lim_code}`]
        : limits.length ? ["Code d'indication : [choisir la limitation ci-dessus]"] : []).join("\n");
    if (t && t.status !== "validated") wrap.append(el("p", "ls-unvalidated", "Ordonnance pas encore validée par le/la pharmacien.ne : vérifiez la posologie avant de prescrire."));
    wrap.append(el("pre", "ls-rx-text", text));
    const row = el("div", "btn-row");
    const copyBtn = button("Copier l'ordonnance", "btn ug-copy", (e) => copy(e.target, text, "Copier l'ordonnance"));
    copyBtn.disabled = choose;
    row.append(copyBtn);
    const missingCode = !lim && limits.length > 0;
    const inCart = !choose && state.cart.some((c) => c.id === t.id && c.text === text);
    const add = button(inCart ? "Dans le panier" : "Ajouter au panier", "btn btn-outline ug-copy", () => {
      addToCart({ id: t.id, grp: g.key, label: line, indication: t.indication || "", unvalidated: t.status !== "validated", text });
      add.textContent = "Dans le panier"; add.disabled = true;
    });
    add.disabled = missingCode || choose || inCart;
    if (choose) add.title = "Choisissez d'abord la situation clinique";
    else if (missingCode) add.title = "Choisissez d'abord la limitation";
    row.append(add);
    wrap.append(row);
    if (choose) { wrap.append(el("p", "muted ls-note", "Choisissez la situation clinique pour copier l'ordonnance ou l'ajouter au panier.")); return wrap; }
    if (missingCode) wrap.append(el("p", "muted ls-note", "Choisissez la limitation pour ajouter l'ordonnance au panier."));
    const levels = Array.isArray(t.dose_levels) ? t.dose_levels : [];
    if (levels.length) {
      const tbl = el("table", "ls-levels");
      const thead = el("thead"); const hr = el("tr");
      hr.append(el("th", null, "Palier"), el("th", null, "Dose"));
      thead.append(hr); tbl.append(thead);
      const tb = el("tbody");
      levels.forEach(([a, b]) => { const tr = el("tr"); tr.append(el("td", null, a), el("td", null, b)); tb.append(tr); });
      tbl.append(tb);
      const tw = el("div", "ls-levels-wrap"); tw.append(el("p", "ls-levels-title", "Paliers de dose"), tbl);
      wrap.append(tw);
    }
    const avail = strengthsOf(t, tpls);
    if (avail.length) {
      const tbl = el("table", "ls-levels ls-strengths");
      const thead = el("thead"); const hr = el("tr");
      hr.append(el("th", null, "Forme"), el("th", null, "Dosages disponibles"));
      thead.append(hr); tbl.append(thead);
      const tb = el("tbody");
      for (const [form, doses] of avail) { const tr = el("tr"); tr.append(el("td", null, form), el("td", null, doses.join(", "))); tb.append(tr); }
      tbl.append(tb);
      const tw = el("div", "ls-levels-wrap"); tw.append(el("p", "ls-levels-title", "Dosages disponibles (Compendium)"), tbl);
      wrap.append(tw);
    }
    if (t.dose_note) wrap.append(el("p", "ls-note", t.dose_note));
    wrap.append(el("p", "muted ls-src", [t.source, t.validated_at ? "validé le " + new Date(t.validated_at).toLocaleDateString("fr-CH") : ""].filter(Boolean).join(" · ")));
    return wrap;
  }

  // Dosages du Compendium regroupés par forme : [[« comprimé pelliculé », [« 40 mg », « 80 mg »]], …]
  function strengthsOf(t, tpls) {
    const src = (Array.isArray(t.strengths) && t.strengths.length ? t.strengths : (tpls.find((x) => Array.isArray(x.strengths) && x.strengths.length) || {}).strengths) || [];
    const by = new Map();
    for (const s of src) { if (!by.has(s.form)) by.set(s.form, []); by.get(s.form).push(s.dose); }
    return [...by.entries()];
  }

  // ----- Panier d'ordonnance : plusieurs textes per os copiés en un bloc (conservé pendant la session de l'onglet) -----
  const CART_KEY = "onconic-ls-cart";
  function loadCart() {
    try { state.cart = JSON.parse(sessionStorage.getItem(CART_KEY) || "[]"); } catch (x) { state.cart = []; }
  }
  function saveCart() {
    try { sessionStorage.setItem(CART_KEY, JSON.stringify(state.cart)); } catch (x) { /* navigation privée */ }
  }
  function addToCart(item) {
    // Une seule ligne par présentation : un nouvel ajout remplace la précédente (autre code d'indication ou autre posologie)
    state.cart = state.cart.filter((c) => (c.grp ? c.grp !== item.grp : c.id !== item.id)).concat(item);
    saveCart(); renderCart();
  }
  const cartText = () => state.cart.map((c) => c.text).join("\n\n");
  function renderCart() {
    const box = $("ls-cart"), fl = $("ls-cart-float");
    box.hidden = !state.cart.length;
    fl.hidden = !state.cart.length;
    fl.textContent = `Panier (${state.cart.length})`;
    $("ls-cart-list").replaceChildren(...state.cart.map((c, i) => {
      const li = el("li");
      if (c.indication) li.append(el("p", "muted ls-note", "Indication : " + c.indication));
      if (c.unvalidated) li.append(el("p", "ls-unvalidated", "Pas encore validée par le/la pharmacien.ne"));
      li.append(el("pre", "ls-rx-text", c.text));
      const row = el("div", "btn-row");
      if (i > 0) row.append(button("Monter", "btn btn-outline ug-copy", () => { const [x] = state.cart.splice(i, 1); state.cart.splice(i - 1, 0, x); saveCart(); renderCart(); }));
      row.append(button("Retirer", "btn btn-outline ug-copy", () => { state.cart.splice(i, 1); saveCart(); renderCart(); render(); }));
      li.append(row);
      return li;
    }));
  }
  function setupCart() {
    loadCart(); renderCart();
    $("ls-cart-copy").addEventListener("click", (e) => copy(e.target, cartText(), "Copier tout"));
    $("ls-cart-clear").addEventListener("click", async () => {
      if (!(await OnconicDialog.confirm("Vider le panier d'ordonnance ?", { confirmLabel: "Vider", danger: true }))) return;
      state.cart = []; saveCart(); renderCart(); render();
    });
  }

  // ----- Filtres -----
  function fillClinics() {
    const sel = $("ls-clinic");
    sel.append(el("option", null, ""), ...CLINICS.map((c) => el("option", null, c)));
    sel.addEventListener("change", () => { fillCancers(); render(); });
    $("ls-cancer").addEventListener("change", render);
  }
  function fillCancers() {
    const sel = $("ls-cancer");
    const list = CANCERS[$("ls-clinic").value] || [];
    sel.replaceChildren(el("option", null, "Tous"), ...list.map(([n]) => el("option", null, n)));
    sel.options[0].value = "";
    sel.disabled = !list.length;
  }

  // ----- Administration : import de la LS -----
  function setupImport() {
    let file = null;
    $("ls-file").addEventListener("change", (e) => { file = e.target.files[0] || null; $("ls-import").disabled = !file; $("ls-import-msg").textContent = ""; });
    $("ls-import").addEventListener("click", async () => {
      const msg = $("ls-import-msg");
      const btn = $("ls-import");
      btn.disabled = true; msg.className = "form-msg"; msg.textContent = "Lecture du fichier…";
      try {
        await loadScript(EXCELJS, "ExcelJS");
        const wb = new window.ExcelJS.Workbook();
        await wb.xlsx.load(await file.arrayBuffer());
        const res = window.SLParse.parseWorkbook(wb);
        if (!res.products.length) throw new Error("aucun produit oncologique trouvé (codes ATC L01, L02…)");
        msg.textContent = `${plur(res.products.length, "produit lu", "produits lus")} et ${plur(res.limits.length, "limitation lue", "limitations lues")}. Enregistrement…`;
        const { data, error } = await sb.rpc("sl_replace", { p_products: res.products, p_limits: res.limits, p_source: file.name });
        if (error) throw error;
        msg.className = "form-msg ok";
        msg.textContent = `Import terminé : ${plur(data.products, "produit", "produits")}, ${plur(data.limitations, "limitation", "limitations")}` + (data.first_import ? "." : `, ${plur(data.changes, "changement", "changements")} par rapport à la liste précédente.`);
        await load(); renderMeta(); fillDatalist(); renderRxAdmin(); render();
      } catch (e) {
        msg.className = "form-msg error"; msg.textContent = "Import impossible : " + (e.message || e);
      } finally { btn.disabled = false; }
    });
  }

  // ----- Administration : textes d'ordonnance -----
  function renderRxAdmin() {
    const box = $("ls-rx-admin");
    const ul = el("ul", "ls-rx-list");
    for (const r of state.rx) {
      const li = el("li");
      const head = el("div", "ls-rx-head");
      head.append(el("span", "ug-badge " + (r.status === "validated" ? "ls-ok" : "ls-draft"), r.status === "validated" ? "Validé" : "Brouillon"),
        el("strong", null, r.product_line));
      if (r.indication) head.append(el("span", "ug-badge", r.indication));
      if (/extraction automatique/.test(r.source || "")) head.append(el("span", "ug-badge", "Extrait du Compendium"));
      const row = el("div", "btn-row");
      row.append(button("Voir / modifier", "btn btn-outline ug-copy", () => openEditor(r)));
      if (r.status !== "validated") row.append(button("Valider", "btn ug-copy", () => save(r.id, { status: "validated", validated_by: state.uid, validated_at: new Date().toISOString() })));
      li.append(head, el("p", "ls-rx-sig", r.sig), row);
      ul.append(li);
    }
    const n = state.rx.filter((r) => r.status !== "validated").length;
    box.replaceChildren(el("p", "muted", `${plur(state.rx.length, "texte", "textes")}, dont ${n} à valider.`), ul);
    // Substances per os présentes dans la LS sans aucun texte
    const subs = new Set(state.products.filter((p) => p.peros && /^L0[12]/.test(p.atc)).map((p) => norm(shortSubstance(p.substance))));
    const missing = [...subs].filter((s) => !state.rx.some((r) => s.includes(r._k))).sort();
    $("ls-rx-missing").textContent = missing.length ? missing.join(", ") : state.products.length ? "Aucune." : "Importez d'abord la LS.";
  }

  function openEditor(r, prefill) {
    const b0 = r || prefill || null; // prefill : copie d'un texte existant pour une autre indication
    const box = $("ls-rx-editor");
    const f = el("div", "ls-editor");
    const field = (label, value, area, rows) => {
      const l = el("label", null, label);
      const i = el(area ? "textarea" : "input");
      i.value = value || ""; if (area) i.rows = rows || 3;
      l.append(i); f.append(l); return i;
    };
    f.append(el("h3", null, r ? "Modifier le texte d'ordonnance" : "Nouveau texte d'ordonnance"));
    const sub = field("Clé de substance (DCI sans accent, ex. osimertinib)", b0 && b0.substance);
    const line = field("Ligne produit (ex. osimertinib, comprimé 80 mg)", b0 && b0.product_line);
    const ind = field("Indication, si la posologie varie selon l'indication (ex. Cancer colorectal, avec oxaliplatine) ; sinon laisser vide", b0 && b0.indication);
    const imatch = field("Mots-clés pour présélectionner cette indication, séparés par « ; » (ex. colorect;rectum)", b0 && b0.indication_match);
    const sig = field("Posologie (ex. S. 80 mg = 1 cp à prendre une fois par jour)", b0 && b0.sig, true, 2);
    const lev = field("Paliers de dose, un par ligne : palier | dose", b0 ? (b0.dose_levels || []).map((x) => x.join(" | ")).join("\n") : "Dose initiale | \n1re réduction | ", true, 5);
    const note = field("Remarque", b0 && b0.dose_note, true, 2);
    const src = field("Source", b0 ? b0.source : "RCP Swissmedic (Compendium)");
    const msg = el("p", "form-msg");
    const preview = el("pre", "ls-rx-text");
    const upd = () => (preview.textContent = [line.value, sig.value, "Code d'indication : XXXXX.XX"].join("\n"));
    [line, sig].forEach((i) => i.addEventListener("input", upd)); upd();
    f.append(el("p", "ls-levels-title", "Aperçu"), preview);
    const values = () => ({
      substance: norm(sub.value), product_line: line.value.trim(), indication: ind.value.trim() || null, indication_match: imatch.value.trim() || null, sig: sig.value.trim(),
      dose_levels: lev.value.split("\n").map((x) => x.split("|").map((y) => y.trim())).filter((x) => x[0] && x[1]).map((x) => [x[0], x.slice(1).join(" | ")]),
      dose_note: note.value.trim() || null, source: src.value.trim() || null, updated_by: state.uid, updated_at: new Date().toISOString()
    });
    const row = el("div", "btn-row");
    const check = (v) => {
      if (!v.substance || !v.product_line || !v.sig) { msg.className = "form-msg error"; msg.textContent = "Clé, ligne produit et posologie sont nécessaires."; return false; }
      if (state.rx.some((x) => x.id !== (r && r.id) && x.substance === v.substance && x.product_line === v.product_line && (x.indication || "") === (v.indication || ""))) {
        msg.className = "form-msg error";
        msg.textContent = v.indication ? "Ce texte existe déjà pour cette indication." : "Un texte sans indication existe déjà pour cette ligne produit : précisez l'indication de l'un des deux.";
        return false;
      }
      return true;
    };
    row.append(button(r && r.status === "validated" ? "Enregistrer (reste validé)" : "Enregistrer en brouillon", "btn btn-outline", async () => {
      const v = values(); if (!check(v)) return;
      await save(r && r.id, v, msg);
    }));
    row.append(button("Enregistrer et valider", "btn", async () => {
      const v = values(); if (!check(v)) return;
      await save(r && r.id, Object.assign(v, { status: "validated", validated_by: state.uid, validated_at: new Date().toISOString() }), msg);
    }));
    if (r && r.status === "validated") row.append(button("Repasser en brouillon", "btn btn-outline", () => save(r.id, { status: "draft", validated_at: null, validated_by: null }, msg)));
    if (r) row.append(button("Dupliquer pour une autre indication", "btn btn-outline", () => openEditor(null, Object.assign({}, r, { indication: "", indication_match: "", status: "draft" }))));
    if (r) row.append(button("Supprimer", "btn btn-outline lt-danger", async () => {
      if (!(await OnconicDialog.confirm("Supprimer ce texte d'ordonnance ?", { confirmLabel: "Supprimer", danger: true }))) return;
      const { error } = await sb.from("sl_rx").delete().eq("id", r.id);
      if (error) { msg.className = "form-msg error"; msg.textContent = error.message; return; }
      box.replaceChildren(); await reloadRx();
    }));
    row.append(button("Fermer", "btn btn-outline", () => box.replaceChildren()));
    f.append(row, msg);
    box.replaceChildren(f);
    f.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function save(id, values, msg) {
    const q = id ? sb.from("sl_rx").update(values).eq("id", id) : sb.from("sl_rx").insert(values);
    const { error } = await q;
    if (error) {
      if (msg) { msg.className = "form-msg error"; msg.textContent = "Enregistrement refusé : " + error.message; } else OnconicDialog.alert(error.message, { title: "Action impossible" });
      return;
    }
    if (msg) { msg.className = "form-msg ok"; msg.textContent = "Enregistré."; }
    await reloadRx();
  }
  async function reloadRx() {
    const rx = await loadRx();
    for (const r of rx) r._k = stem(norm(r.substance));
    state.rx = rx.sort((a, b) => a.position - b.position || a.product_line.localeCompare(b.product_line));
    renderRxAdmin(); render();
  }

  // ----- Démarrage -----
  (async () => {
    if (!sb) return ($("ug-status").textContent = "Service indisponible.");
    const { data } = await sb.auth.getSession();
    if (!data.session) return (location.href = "/fr/the-hive.html");
    $("logout").addEventListener("click", async () => { await sb.auth.signOut(); location.href = "/fr/"; });
    state.uid = data.session.user.id;
    const { data: role } = await sb.rpc("current_role_name");
    const { data: canUse } = await sb.rpc("has_tool", { p_tool: "limitations" });
    if (role !== "admin" && canUse !== true) return ($("ug-status").textContent = "Cet outil ne fait pas partie de vos accès. Contactez l'administrateur si besoin.");
    state.admin = role === "admin" || role === "pharmacist"; // administration de la LS et des textes d'ordonnance
    try { await load(); } catch (e) { return ($("ug-status").textContent = "Chargement impossible : " + e.message); }
    $("ug-status").hidden = true;
    $("ls-tool").hidden = false;
    fillClinics(); fillCancers(); renderMeta(); fillDatalist(); setupCart();
    let t;
    for (const id of ["ls-q", "ls-free"]) $(id).addEventListener("input", () => { clearTimeout(t); t = setTimeout(render, 200); });
    const q = new URLSearchParams(location.search).get("q");
    if (q) { $("ls-q").value = q; render(); }
    if (state.admin) {
      $("ls-admin").hidden = false;
      setupImport(); renderRxAdmin();
      $("ls-rx-new").addEventListener("click", () => openEditor(null));
    }
  })();
})();
