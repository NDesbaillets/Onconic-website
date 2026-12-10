// Lettres d'assurance : opérations en lot sur la sélection de la page de gestion (étape 4) : nom commercial ou firme d'une substance,
// code d'indication, rechercher et remplacer dans le texte, champs de la fiche, régénération du Word (étape 5a), statut et révision (étape 5b), suppression. Parcours : paramètres, aperçu, application
// par paquets de 25 (letters_batch_begin, letters_batch_apply, letters_batch_close), rapport, annulation du lot. Le calcul se fait ici
// (texte, tableau, Word) ; le serveur applique, contrôle les droits par clinique et la concurrence (base = updated_at lu à l'aperçu).
(function (root) {
  const JSZIP = "https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js";
  const MAMMOTH = "https://cdn.jsdelivr.net/npm/mammoth@1.8.0/mammoth.browser.min.js";
  const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const XMLNS = "http://www.w3.org/XML/1998/namespace";
  const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  const isDrugTable = (t) => root.LetterParse.isDrugTable(t); // détection partagée (letter-parse.js, chargé avant)

  // ----- Remplacement dans une suite de nœuds de texte (un paragraphe) -----
  // Gère un texte coupé en plusieurs morceaux (changement de mise en forme au milieu du nom) ; garde la mise en forme du premier morceau.
  // nodes : [{ get(), set(v) }]. Renvoie le nombre d'occurrences. Texte exact, sans expression régulière.
  // opts : { matchCase (défaut non), wholeWord (défaut non), excerpts (tableau où ajouter { before, found, after }) }
  const isWordChar = (c) => !!c && (c.toLowerCase() !== c.toUpperCase() || (c >= "0" && c <= "9"));
  function findHits(full, find, opts) {
    opts = opts || {};
    if (!find) return { hits: [], len: 0 };
    let hay = opts.matchCase ? full : full.toLowerCase(), needle = opts.matchCase ? find : find.toLowerCase();
    if (hay.length !== full.length || needle.length !== find.length) { hay = full; needle = find; }   // minuscules de longueur différente : comparaison exacte
    const edgeL = isWordChar(needle[0]), edgeR = isWordChar(needle[needle.length - 1]);
    const hits = [];
    for (let i = hay.indexOf(needle); i >= 0;) {
      const e = i + needle.length;
      if (opts.wholeWord && ((edgeL && isWordChar(full[i - 1])) || (edgeR && isWordChar(full[e])))) { i = hay.indexOf(needle, i + 1); continue; }
      hits.push(i);
      i = hay.indexOf(needle, e);
    }
    return { hits, len: needle.length };
  }
  function replaceInNodes(nodes, find, repl, opts) {
    if (!find) return 0;
    const texts = nodes.map((n) => n.get());
    const full = texts.join("");
    const { hits, len } = findHits(full, find, opts);
    const lens = texts.map((t) => t.length);
    const starts = [];
    let p = 0;
    for (const l of lens) { starts.push(p); p += l; }
    if (opts && opts.excerpts) for (const s of hits) opts.excerpts.push({ before: full.slice(Math.max(0, s - 40), s), found: full.slice(s, s + len), after: full.slice(s + len, s + len + 40) });
    const nodeAt = (pos) => { for (let i = 0; i < lens.length; i++) if (pos < starts[i] + lens[i]) return i; return lens.length - 1; };
    for (let h = hits.length - 1; h >= 0; h--) {
      const s = hits[h], e = s + len;
      const i0 = nodeAt(s), i1 = nodeAt(e - 1);
      if (i0 === i1) texts[i0] = texts[i0].slice(0, s - starts[i0]) + repl + texts[i0].slice(e - starts[i0]);
      else {
        texts[i0] = texts[i0].slice(0, s - starts[i0]) + repl;
        for (let k = i0 + 1; k < i1; k++) texts[k] = "";
        texts[i1] = texts[i1].slice(e - starts[i1]);
      }
    }
    nodes.forEach((n, i) => { if (hits.length && texts[i] !== n.get()) { n.set(texts[i]); if (opts) opts.changed = true; } });
    return hits.length;
  }

  // ----- HTML (texte affiché) -----
  const BLOCK = "p, td, th, li, h1, h2, h3, h4, h5, h6";
  const leafBlocks = (scope) => [...scope.querySelectorAll(BLOCK)].filter((b) => !b.querySelector(BLOCK));
  function htmlNodes(el) {
    const out = [];
    const w = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) { const n = w.currentNode; out.push({ get: () => n.nodeValue, set: (v) => { n.nodeValue = v; } }); }
    return out;
  }
  const firstLine = (cell) => [...cell.querySelectorAll("p")].map((p) => p.textContent.trim()).find(Boolean) || cell.textContent.trim();
  const cellLines = (cell) => { const ps = [...cell.querySelectorAll("p")].map((p) => p.textContent.trim()).filter(Boolean); return (ps.length ? ps : [cell.textContent.trim()]).join(" / "); };

  // spec : { substance (normalisée ou absente), col (colonne de la ligne de la substance : 1 nom commercial et firme, 2 code d'indication),
  //          changes: [{find, repl}], body: bool (avec substance : aussi hors tableau), scope: "table" | "body" | "all" (défaut : table, ou all si body),
  //          matchCase, wholeWord, excerpts: bool }
  // Le « tableau » est celui des médicaments (isDrugTable) ; « hors tableau » est tout le reste. Sans effet réel (texte identique après
  // remplacement), les comptes sont remis à zéro.
  const scopeOf = (spec) => spec.scope || (spec.body ? "all" : "table");
  function patchHtml(html, spec) {
    const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
    const table = [...doc.querySelectorAll("table")].find(isDrugTable);
    const out = { html, tableCount: 0, bodyCount: 0, rows: [], excerpts: [], changed: false };
    const baseline = doc.body.innerHTML;
    const opts = { matchCase: !!spec.matchCase, wholeWord: !!spec.wholeWord, excerpts: spec.excerpts ? out.excerpts : null };
    const scope = scopeOf(spec);
    const run = (b, key) => { for (const c of spec.changes) out[key] += replaceInNodes(htmlNodes(b), c.find, c.repl, opts); };
    if (table && scope !== "body") {
      if (spec.substance) {
        for (const tr of table.querySelectorAll("tr")) {
          const cells = [...tr.children], col = spec.col || 1;
          if (cells.length <= col || !norm(firstLine(cells[0])).includes(spec.substance)) continue;
          const before = cellLines(cells[col]);
          const blocks = leafBlocks(cells[col]);
          for (const b of blocks.length ? blocks : [cells[col]]) run(b, "tableCount");
          out.rows.push({ before, after: cellLines(cells[col]) });
        }
      } else for (const b of leafBlocks(table)) run(b, "tableCount");
    }
    if (scope !== "table") {
      for (const b of leafBlocks(doc.body)) {
        if (table && table.contains(b)) continue;
        run(b, "bodyCount");
      }
    }
    out.html = doc.body.innerHTML;
    out.changed = out.html !== baseline;
    if (!out.changed) { out.tableCount = 0; out.bodyCount = 0; out.rows = []; out.excerpts = []; }
    return out;
  }

  // ----- Word (.docx) -----
  function loadScript(src, global) {
    return new Promise((ok, ko) => {
      if (root[global]) return ok();
      const s = document.createElement("script");
      s.src = src; s.onload = ok; s.onerror = () => ko(new Error("chargement de " + global + " impossible"));
      document.head.append(s);
    });
  }
  const kids = (el, name) => [...el.children].filter((c) => c.localName === name && c.namespaceURI === W);
  const paras = (el) => [...el.getElementsByTagNameNS(W, "p")];
  const runs = (p) => [...p.getElementsByTagNameNS(W, "t")].map((t) => ({
    get: () => t.textContent,
    set: (v) => { t.textContent = v; t.setAttributeNS(XMLNS, "xml:space", "preserve"); }
  }));
  const pText = (p) => [...p.getElementsByTagNameNS(W, "t")].map((t) => t.textContent).join("").trim();

  // Renvoie { changed, tableCount, bodyCount, base64 } ; base64 seulement si le Word a changé (mêmes options que patchHtml)
  async function patchDocx(base64, spec) {
    await loadScript(JSZIP, "JSZip");
    const zip = await root.JSZip.loadAsync(base64, { base64: true });
    const file = zip.file("word/document.xml");
    if (!file) return { changed: false, tableCount: 0, bodyCount: 0, error: "document.xml introuvable" };
    const doc = new DOMParser().parseFromString(await file.async("string"), "application/xml");
    if (doc.getElementsByTagName("parsererror").length) return { changed: false, tableCount: 0, bodyCount: 0, error: "XML illisible" };
    const table = [...doc.getElementsByTagNameNS(W, "tbl")].find(isDrugTable);
    const res = { changed: false, tableCount: 0, bodyCount: 0 };
    const opts = { matchCase: !!spec.matchCase, wholeWord: !!spec.wholeWord };
    const scope = scopeOf(spec);
    const run = (p, key) => { for (const c of spec.changes) res[key] += replaceInNodes(runs(p), c.find, c.repl, opts); };
    if (table && scope !== "body") {
      if (spec.substance) {
        for (const tr of kids(table, "tr")) {
          const cells = kids(tr, "tc"), col = spec.col || 1;
          if (cells.length <= col) continue;
          const first = paras(cells[0]).map(pText).find(Boolean) || "";
          if (!norm(first).includes(spec.substance)) continue;
          for (const p of paras(cells[col])) run(p, "tableCount");
        }
      } else for (const p of paras(table)) run(p, "tableCount");
    }
    if (scope !== "table") {
      for (const p of paras(doc)) {
        if (table && table.contains(p)) continue;
        run(p, "bodyCount");
      }
    }
    if (!opts.changed) return { changed: false, tableCount: 0, bodyCount: 0 };   // remplacement sans effet : le Word n'est pas réécrit
    let xml = new XMLSerializer().serializeToString(doc);
    if (!xml.startsWith("<?xml")) xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + xml;
    zip.file("word/document.xml", xml);
    res.base64 = await zip.generateAsync({ type: "base64", compression: "DEFLATE", compressionOptions: { level: 6 } });
    res.changed = true;
    return res;
  }

  // ----- Interface -----
  function el(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
  const button = (label, cls, fn) => { const b = el("button", cls, label); b.type = "button"; b.addEventListener("click", fn); return b; };
  const plur = (n, one, many) => `${n} ${n > 1 ? many : one}`;
  const MAX_WORD = 8000000, MAX_PREVIEW_BYTES = 200 * 1024 * 1024;
  const MAX_LETTERS = 500, MAX_DELETE = 200, PACKET = 25, PACKET_BYTES = 5 * 1024 * 1024;   // le serveur refuse au-delà de 8 Mo
  // Découpe des éléments en paquets de 25 au plus et de 5 Mo (JSON) au plus ; une lettre plus grosse part seule
  function splitPackets(items, maxN = PACKET, maxBytes = PACKET_BYTES) {
    const out = []; let cur = [], size = 0;
    for (const it of items) {
      const n = JSON.stringify(it).length;
      if (cur.length && (cur.length >= maxN || size + n > maxBytes)) { out.push(cur); cur = []; size = 0; }
      cur.push(it); size += n;
    }
    if (cur.length) out.push(cur);
    return out;
  }
  const REASONS = { conflit: "modifiée par quelqu'un d'autre depuis l'aperçu", droit: "droit refusé (clinique que vous n'administrez pas)", introuvable: "introuvable (supprimée entre-temps)", identique: "identique (rien à changer)" };
  const splitList = (v) => String(v || "").split(";").map((x) => x.trim()).filter(Boolean);
  const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const lab = (t, input) => { const l = el("label", null, t); l.append(input); return l; };
  const field = (aria, ph, max) => { const i = el("input"); i.setAttribute("aria-label", aria); if (ph) i.placeholder = ph; i.autocomplete = "off"; if (max) i.maxLength = max; return i; };
  const select = (aria, options) => { const s = el("select"); s.setAttribute("aria-label", aria); options.forEach(([v, t]) => s.append(new Option(t, v))); return s; };
  const check = (text) => { const i = el("input"); i.type = "checkbox"; const l = el("label", "lt-check", null); l.append(i, " " + text); return [l, i]; };

  // ctx : { sb, getRows() (lettres de la sélection : id, title, clinic, drugs, html, updated_at, lines, trial, keywords, note, diagnosis, markers),
  //         refresh(), sanitize(html), clinicOptions(select, courante), undoBatch(id) (facultatif), onBatch() (facultatif) }
  function init(ctx) {
    const { sb, getRows, sanitize } = ctx;
    const box = document.getElementById("lt-subst-body");
    if (!box) return;
    let preview = null, busy = false, op = null, def = null, planTok = 0;
    const L = () => root.LetterParse;
    const lineLabel = (c) => (L().LINES.find((x) => x[0] === c) || [c, c])[1];

    const opSel = select("Opération en lot", []);
    const params = el("div", "lt-bulk-params");
    const msg = el("p", "form-msg"); msg.setAttribute("role", "status"); msg.setAttribute("aria-live", "polite");
    const out = el("div", "lt-bulk-out");
    const prog = el("div", "lg-progress"); prog.hidden = true;
    const bar = el("progress"); bar.setAttribute("aria-label", "Progression du lot");
    const progText = el("p", null, ""); progText.setAttribute("role", "status"); progText.setAttribute("aria-live", "polite");
    prog.append(bar, progText);
    const report = el("div", "lt-bulk-report"); report.setAttribute("role", "status"); report.setAttribute("aria-live", "polite");
    const previewBtn = button("Aperçu", "btn btn-outline", showPreview);
    box.append(el("p", "muted", "Les modifications portent sur les lettres sélectionnées. Vous vérifiez l'aperçu avant d'appliquer ; chaque lot reçoit un numéro et peut être annulé en un clic depuis l'historique des lots."),
      lab("Opération", opSel), params, previewBtn, msg, out, prog, report);

    const fail = (t) => { msg.className = "form-msg error"; msg.textContent = t; return false; };
    function invalidate() { if (busy) return; planTok++; preview = null; out.replaceChildren(); msg.className = "form-msg"; msg.textContent = ""; }
    params.addEventListener("input", invalidate);
    params.addEventListener("change", invalidate);

    // ----- Choix d'une substance (opérations 1 et 2) -----
    const matches = (d, s) => norm(d.substance).includes(s);
    function substanceBlock() {
      const q = field("Substance", "ex. pemetrexed");
      q.setAttribute("list", "lt-subst-list");
      const list = el("datalist"); list.id = "lt-subst-list";
      const info = el("p", "muted", "");
      const known = new Map();
      for (const r of getRows()) for (const d of r.drugs) { const k = norm(d.substance); if (k && !known.has(k)) known.set(k, d.substance); }
      list.replaceChildren(...[...known.values()].sort((a, b) => a.localeCompare(b)).map((s) => { const o = el("option"); o.value = s; return o; }));
      const api = {
        nodes: [lab("Substance", q), list, info], input: q, onSubstance: () => {},
        key: () => norm(q.value), raw: () => q.value.trim(),
        // nom complet de la substance trouvée dans les lettres (la saisie peut n'être qu'un début de nom)
        name() { const r = api.affected()[0], d = r && r.drugs.find((x) => matches(x, api.key())); return d ? d.substance : q.value.trim(); },
        affected: () => (api.key().length >= 3 ? getRows().filter((r) => r.drugs.some((d) => matches(d, api.key()))) : []),
        tally(field) {
          const m = new Map();
          for (const r of api.affected()) for (const d of r.drugs.filter((x) => matches(x, api.key()))) if (d[field]) m.set(d[field], (m.get(d[field]) || 0) + 1);
          return [...m].sort((a, b) => b[1] - a[1]);
        }
      };
      q.addEventListener("input", () => {
        const n = api.affected().length;
        info.textContent = api.key().length < 3 ? "" : n ? `${plur(n, "lettre contient", "lettres contiennent")} cette substance.` : "Aucune lettre ne contient cette substance.";
        api.onSubstance();
      });
      return api;
    }
    const fill = (sel, tally, first) => { sel.replaceChildren(new Option(first, "")); tally.forEach(([v, n]) => sel.append(new Option(`${v} (${n})`, v))); };

    // ----- Opérations : chacune construit ses paramètres et calcule, par lettre, ce qui change -----
    // build() renvoie { check() : message d'erreur ou null, label, params, plan(row) : { n, lines, patch, docx } }
    // patch : { html?, drugs?, fields?, delete? } ; docx : spec pour patchDocx ou null
    const OPS = {
      brand_company: ["Nom commercial ou firme d'une substance", () => {
        const sub = substanceBlock();
        const oldBrand = select("Ancien nom commercial", []), oldCompany = select("Ancienne firme", []);
        const newBrand = field("Nouveau nom commercial", "Nouveau nom commercial", 200), newCompany = field("Nouvelle firme", "Nouvelle firme", 200);
        const grid = el("div", "lt-bulk-grid");
        grid.append(lab("Ancien nom commercial", oldBrand), lab("Nouveau nom commercial", newBrand), lab("Ancienne firme", oldCompany), lab("Nouvelle firme", newCompany));
        const [bodyLab, bodyOpt] = check("Remplacer aussi dans le texte (hors tableau)");
        sub.onSubstance = () => { fill(oldBrand, sub.tally("brand"), "(inchangé)"); fill(oldCompany, sub.tally("company"), "(inchangé)"); };
        sub.onSubstance();
        const changes = () => {
          const c = [];
          if (oldBrand.value && newBrand.value.trim()) c.push({ find: oldBrand.value, repl: newBrand.value.trim(), field: "brand" });
          if (oldCompany.value && newCompany.value.trim()) c.push({ find: oldCompany.value, repl: newCompany.value.trim(), field: "company" });
          return c;
        };
        const spec = () => ({ substance: sub.key(), changes: changes(), body: bodyOpt.checked });
        return {
          nodes: [...sub.nodes, grid, bodyLab],
          check() {
            if (sub.key().length < 3 || !sub.affected().length) return "Choisissez d'abord une substance présente dans les lettres sélectionnées.";
            if ((oldBrand.value && !newBrand.value.trim()) || (oldCompany.value && !newCompany.value.trim())) return "Indiquez le nouveau texte à côté de chaque ancien texte choisi.";
            if (!changes().length) return "Choisissez un ancien nom commercial ou une ancienne firme, et le nouveau texte.";
            return null;
          },
          rows: () => sub.affected(),
          label() { return `${sub.name()} : ${changes().map((c) => (c.field === "brand" ? "nom commercial" : "firme") + ` « ${c.find} » → « ${c.repl} »`).join(" ; ")}${bodyOpt.checked ? " (texte inclus)" : ""}`; },
          params() { return { substance: sub.name(), changes: changes(), body: bodyOpt.checked }; },
          plan(row) {
            const sp = spec();
            const p = patchHtml(row.html, sp);
            const n = p.tableCount + p.bodyCount;
            const drugs = row.drugs.map((d) => {
              if (!matches(d, sp.substance)) return d;
              const nd = Object.assign({}, d);
              for (const c of sp.changes) if (norm(nd[c.field]) === norm(c.find)) nd[c.field] = c.repl;
              return nd;
            });
            const lines = p.rows.map((x) => `Tableau : ${x.before}  →  ${x.after}`);
            if (p.bodyCount) lines.push(`Texte de la lettre : ${plur(p.bodyCount, "remplacement", "remplacements")}`);
            return { n, lines, patch: n ? { html: p.html, drugs } : {}, docx: n ? sp : null };
          }
        };
      }],
      drug_code: ["Code d'indication d'une substance", () => {
        const sub = substanceBlock();
        const oldCode = select("Ancien code d'indication", []);
        const newCode = field("Nouveau code d'indication", "Nouveau texte du code", 300);
        const grid = el("div", "lt-bulk-grid");
        grid.append(lab("Ancien code d'indication", oldCode), lab("Nouveau code d'indication", newCode));
        sub.onSubstance = () => fill(oldCode, sub.tally("code"), "(choisir)");
        sub.onSubstance();
        const spec = () => ({ substance: sub.key(), col: 2, changes: [{ find: oldCode.value, repl: newCode.value.trim() }], body: false });
        return {
          nodes: [...sub.nodes, grid],
          check() {
            if (sub.key().length < 3 || !sub.affected().length) return "Choisissez d'abord une substance présente dans les lettres sélectionnées.";
            if (!oldCode.value) return "Choisissez le code d'indication à remplacer.";
            if (!newCode.value.trim()) return "Indiquez le nouveau code d'indication.";
            return null;
          },
          rows: () => sub.affected(),
          label() { return `${sub.name()} : code d'indication « ${oldCode.value} » → « ${newCode.value.trim()} »`; },
          params() { return { substance: sub.name(), old: oldCode.value, new: newCode.value.trim() }; },
          plan(row) {
            const sp = spec();
            const p = patchHtml(row.html, sp);
            const n = p.tableCount;
            // Le code indexé suit le texte du tableau (base de prise en charge et filtres) : seulement si le texte a été trouvé
            const drugs = row.drugs.map((d) => {
              if (!matches(d, sp.substance) || norm(d.code) !== norm(oldCode.value)) return d;
              const code = newCode.value.trim();
              return Object.assign({}, d, { code, art71: L().art71(code), offLabel: L().art71(code) === "a" });
            });
            return { n, lines: p.rows.map((x) => `Tableau : ${x.before}  →  ${x.after}`), patch: n ? { html: p.html, drugs } : {}, docx: n ? sp : null };
          }
        };
      }],
      text_replace: ["Rechercher et remplacer dans le texte", () => {
        const find = field("Texte à rechercher", "3 caractères au moins", 300), repl = field("Remplacer par", "Nouveau texte", 300);
        const [caseLab, caseOpt] = check("Respecter la casse");
        const [wordLab, wordOpt] = check("Mot entier");
        const scope = select("Portée", [["all", "Partout"], ["table", "Tableau des médicaments"], ["body", "Hors tableau"]]);
        const grid = el("div", "lt-bulk-grid");
        grid.append(lab("Rechercher (texte exact)", find), lab("Remplacer par", repl), lab("Portée", scope));
        const spec = () => ({ substance: null, changes: [{ find: find.value, repl: repl.value }], scope: scope.value, matchCase: caseOpt.checked, wholeWord: wordOpt.checked, excerpts: true });
        return {
          nodes: [grid, caseLab, wordLab],
          check() { return find.value.length < 3 ? "Saisissez au moins 3 caractères à rechercher." : null; },
          rows: () => getRows(),
          label() { return `Remplacer « ${find.value} » par « ${repl.value} »`; },
          params() { return { find: find.value, repl: repl.value, matchCase: caseOpt.checked, wholeWord: wordOpt.checked, scope: scope.value }; },
          plan(row) {
            const sp = spec();
            const p = patchHtml(row.html, sp);
            const n = p.tableCount + p.bodyCount;
            const lines = [`${plur(n, "occurrence", "occurrences")}${p.tableCount && p.bodyCount ? ` (tableau : ${p.tableCount}, hors tableau : ${p.bodyCount})` : ""}`];
            // Médicaments indexés recalculés quand le tableau change, si leur nombre reste le même (sinon laissés tels quels)
            let drugs = row.drugs;
            if (p.tableCount) { const d = L().drugs(p.html); if (d.length === row.drugs.length) drugs = d; }
            return { n, lines, excerpts: p.excerpts.slice(0, 3), patch: n ? { html: p.html, drugs } : {}, docx: n ? sp : null };
          }
        };
      }],
      fields: ["Champs de la fiche", () => {
        const which = select("Champ à modifier", [["clinic", "Clinique (déplacer)"], ["lines", "Lignes thérapeutiques"], ["trial", "Étude de référence"], ["keywords", "Mots-clés"], ["note", "Remarque interne"], ["diagnosis", "Diagnostic"], ["markers", "Marqueurs"]]);
        const holder = el("div", "lt-bulk-grid");
        const dest = el("select"); dest.setAttribute("aria-label", "Clinique de destination");
        ctx.clinicOptions(dest, "", true);
        const mode = select("Action", [["add", "Ajouter"], ["remove", "Retirer"]]);
        const lineSel = select("Ligne thérapeutique", L().LINES.map(([v, t]) => [v, t]));
        const word = field("Mot-clé", "Mot-clé", 200);
        const val = field("Nouvelle valeur", "Nouvelle valeur", 1000);
        const [clearLab, clearOpt] = check("Effacer la remarque");
        const rebuild = () => {
          const w = which.value;
          holder.replaceChildren(...(w === "clinic" ? [lab("Clinique de destination", dest)] : w === "lines" ? [lab("Action", mode), lab("Ligne", lineSel)]
            : w === "keywords" ? [lab("Action", mode), lab("Mot-clé", word)] : w === "note" ? [lab("Nouvelle remarque", val), clearLab] : [lab("Nouvelle valeur", val)]));
        };
        which.addEventListener("change", rebuild);
        rebuild();
        const NAMES = { clinic: "clinique", lines: "lignes", trial: "étude de référence", keywords: "mots-clés", note: "remarque", diagnosis: "diagnostic", markers: "marqueurs" };
        const show = (w, v) => (w === "lines" ? (v || []).map(lineLabel).join(", ") : v) || "(vide)";
        return {
          nodes: [lab("Champ", which), holder, el("p", "muted", "Le texte de la lettre et le Word ne changent pas.")],
          check() {
            const w = which.value;
            if (w === "clinic" && !dest.value) return "Choisissez la clinique de destination.";
            if (w === "keywords" && !word.value.trim()) return "Saisissez le mot-clé.";
            if (["trial", "diagnosis", "markers"].includes(w) && !val.value.trim()) return "Saisissez la nouvelle valeur.";
            if (w === "note" && !val.value.trim() && !clearOpt.checked) return "Saisissez la remarque ou cochez « Effacer la remarque ».";
            return null;
          },
          table: true,
          rows: () => getRows(),
          label() {
            const w = which.value;
            return `Champ « ${NAMES[w]} » : ${w === "clinic" ? "déplacer vers " + dest.value : w === "lines" || w === "keywords" ? (mode.value === "add" ? "ajouter " : "retirer ") + (w === "lines" ? lineLabel(lineSel.value) : word.value.trim()) : w === "note" && clearOpt.checked ? "effacer" : "remplacer par « " + val.value.trim() + " »"}`;
          },
          params() { return { field: which.value, mode: mode.value, value: which.value === "clinic" ? dest.value : which.value === "lines" ? lineSel.value : which.value === "keywords" ? word.value.trim() : val.value.trim(), clear: clearOpt.checked }; },
          plan(row) {
            const w = which.value;
            let next;
            if (w === "clinic") next = norm(row.clinic) === norm(dest.value) ? row.clinic : dest.value;
            else if (w === "lines") {
              const cur = row.lines || [];
              next = L().LINES.map((x) => x[0]).filter((c) => (c === lineSel.value ? mode.value === "add" : cur.includes(c)));
            } else if (w === "keywords") {
              const cur = splitList(row.keywords), k = norm(word.value.trim());
              const kept = cur.filter((x) => norm(x) !== k);
              next = (mode.value === "add" ? (cur.length === kept.length ? [...cur, word.value.trim()] : cur) : kept).join(" ; ") || null;
            } else if (w === "note") next = clearOpt.checked ? null : val.value.trim();
            else next = val.value.trim();
            const before = row[w];
            const srt = (a) => JSON.stringify([...(a || [])].sort());
            const same = w === "lines" ? srt(next) === srt(before) : (next || null) === (before || null);
            return { n: same ? 0 : 1, cells: [show(w, before), show(w, next)], patch: same ? {} : { fields: { [w]: next } }, docx: null };
          }
        };
      }],
      // Statut et révision : lot de type « fields » (champs status, review_due, reviewed de letters_batch_apply) ; avant et après dans l'aperçu
      status_review: ["Statut et révision", () => {
        const LR = root.LetterReview;
        const act = select("Action", [["status", "Changer le statut"], ["reviewed", "Marquer comme relues"], ["due", "Fixer l'échéance de révision"], ["add", "Ajouter des mois à l'échéance"], ["clear", "Effacer l'échéance"]]);
        const holder = el("div", "lt-bulk-grid");
        const st = select("Nouveau statut", LR.STATUS.map(([v, l]) => [v, l]));
        const months = select("Prochaine révision dans", [["6", "6 mois"], ["12", "12 mois"], ["24", "24 mois"], ["", "Sans échéance"]]);
        months.value = "12";
        const date = el("input"); date.type = "date"; date.setAttribute("aria-label", "Date de l'échéance");
        const add = field("Nombre de mois à ajouter", "1 à 120", 3); add.inputMode = "numeric";
        const rebuild = () => {
          const a = act.value;
          holder.replaceChildren(...(a === "status" ? [lab("Nouveau statut", st)] : a === "reviewed" ? [lab("Prochaine révision dans", months)] : a === "due" ? [lab("Échéance", date)] : a === "add" ? [lab("Mois à ajouter à l'échéance actuelle", add)] : []));
        };
        act.addEventListener("change", rebuild);
        rebuild();
        const today = () => LR.todayIso();
        const describe = (s, due) => `${LR.STATUS_LABEL[s] || s}, ${due ? "révision le " + LR.fmtDay(due) : "sans échéance"}`;
        const nAdd = () => (/^\d{1,3}$/.test(add.value.trim()) ? Number(add.value.trim()) : 0);
        return {
          kind: "fields",
          nodes: [lab("Action", act), holder, el("p", "muted", "Les médecins ne voient que les lettres actives : archiver ou passer en brouillon retire la lettre de leur consultation. Le texte et le Word ne changent pas."), el("p", "muted", "« Marquer comme relues » enregistre la date et votre nom, et fixe la prochaine échéance.")],
          check() {
            if (act.value === "due" && !/^\d{4}-\d{2}-\d{2}$/.test(date.value)) return "Choisissez la date de l'échéance.";
            if (act.value === "add" && (nAdd() < 1 || nAdd() > 120)) return "Indiquez un nombre de mois entre 1 et 120.";
            return null;
          },
          table: true,
          rows: () => getRows(),
          label() {
            const a = act.value;
            return a === "status" ? `Statut : ${LR.STATUS_LABEL[st.value].toLowerCase()}` : a === "reviewed" ? `Marquer comme relues (${months.value ? "prochaine révision dans " + months.value + " mois" : "sans échéance"})`
              : a === "due" ? `Échéance de révision : ${LR.fmtDay(date.value)}` : a === "add" ? `Échéance de révision : ajouter ${plur(nAdd(), "mois", "mois")}` : "Échéance de révision effacée";
          },
          params() { return { op: "status_review", action: act.value, status: st.value, months: months.value || null, due: date.value || null, add: nAdd() || null }; },
          plan(row) {
            const cur = { s: row.status || "active", due: row.review_due || null };
            const next = { s: cur.s, due: cur.due };
            let fields = {};
            if (act.value === "status") { next.s = st.value; fields = { status: next.s }; }
            else if (act.value === "reviewed") { next.due = months.value ? LR.addMonths(today(), Number(months.value)) : null; fields = { reviewed: true, review_due: next.due }; }
            else if (act.value === "due") { next.due = date.value; fields = { review_due: next.due }; }
            else if (act.value === "add") { next.due = cur.due ? LR.addMonths(cur.due, nAdd()) : null; fields = { review_due: next.due }; }
            else { next.due = null; fields = { review_due: null }; }
            const same = act.value !== "reviewed" && next.s === cur.s && next.due === cur.due;
            const after = describe(next.s, next.due) + (act.value === "reviewed" ? `, relue le ${LR.fmtDay(today())}` : "");
            return { n: same ? 0 : 1, cells: [describe(cur.s, cur.due) + (cur.due === null && act.value === "add" ? " (rien à ajouter)" : ""), after], patch: same ? {} : { fields }, docx: null };
          }
        };
      }],
      docx_regen: ["Régénérer le Word", () => {
        const [incLab, inc] = check("Inclure les lettres dont le Word est à jour");
        return {
          nodes: [el("p", "muted", "Le Word de chaque lettre est reconstruit à partir de son texte actuel, avec l'en-tête, le pied de page, les styles et les marges de son Word d'origine (un modèle standard si la lettre n'a pas de Word). Chaque Word produit est relu et contrôlé avant l'aperçu : une lettre dont le texte relu diffère est grisée et ne peut pas être cochée. La mise en page fine (colonnes, zones de texte, champs, images flottantes) n'est pas reproduite ; l'ancien Word reste dans l'historique et le lot s'annule."), incLab],
          check: () => (root.LetterDocx ? null : "Le module de génération du Word n'est pas chargé."),
          rows: () => getRows(),
          emptyMsg: "Aucune lettre sélectionnée n'a un Word périmé ou absent. Cochez « Inclure les lettres dont le Word est à jour » pour les régénérer toutes.",
          label() { return inc.checked ? "Régénérer le Word (y compris les lettres à jour)" : "Régénérer le Word (lettres au Word périmé ou absent)"; },
          params() { return { include: inc.checked }; },
          // Asynchrone : lecture des Word d'origine par groupes de 10, génération puis relecture de chacun
          async planAll(rows, say) {
            await Promise.all([loadScript(JSZIP, "JSZip"), loadScript(MAMMOTH, "mammoth")]);
            const deps = { JSZip: root.JSZip, mammoth: root.mammoth, sanitize };
            const absent = new Set();
            for (let i = 0; i < rows.length; i += 200) {
              const { data, error } = await sb.from("letters").select("id").in("id", rows.slice(i, i + 200).map((r) => r.id)).is("docx", null);
              if (error) throw error;
              data.forEach((d) => absent.add(d.id));
            }
            const cand = rows.filter((r) => inc.checked || r.docx_current === false || absent.has(r.id));
            const out = [];
            let bytes = 0;   // base64 cumulé des Word retenus : l'aperçu les garde en mémoire jusqu'à l'application
            for (let i = 0; i < cand.length; i += 10) {
              const part = cand.slice(i, i + 10), words = new Map(), need = part.filter((r) => !absent.has(r.id));
              if (need.length) {
                const { data, error } = await sb.from("letters").select("id, docx").in("id", need.map((r) => r.id));
                if (error) throw error;
                data.forEach((d) => words.set(d.id, d.docx));
              }
              for (const r of part) {
                const res = await root.LetterDocx.regenerate(r.html, words.get(r.id) || null, deps);
                // un Word seul de plus de 8 Mo ferait refuser le paquet par le serveur : signalé ici plutôt qu'à l'application
                if (res.ok && res.base64.length > MAX_WORD) { res.ok = false; res.kind = "volumineux"; res.problems = [`${(res.base64.length / 1048576).toFixed(1)} Mo de base64, le serveur accepte 8 Mo par paquet`]; }
                if (res.ok) bytes += res.base64.length;
                if (bytes > MAX_PREVIEW_BYTES) throw new Error("trop de Word à garder en mémoire pour l'aperçu : réduisez la sélection");
                const lines = res.ok ? [(absent.has(r.id) ? "Pas de Word : un Word est créé (modèle standard)." : "Contrôle réussi : le texte relu est identique."), ...(res.warnings || []).map((w) => `Non reproduit : ${w}.`)] : [];
                const why = res.ok ? null : (res.kind === "illisible" ? "Word d'origine illisible : " : res.kind === "volumineux" ? "Word trop volumineux : " : "Écart de texte, lettre non régénérée : ") + res.problems[0];
                out.push({ r, n: res.ok ? 1 : 0, lines, why, newDocx: res.ok ? res.base64 : null, patch: {}, docx: null });
              }
              say(`Contrôle des Word : ${Math.min(i + 10, cand.length)} sur ${cand.length}`);
            }
            return out;
          }
        };
      }],
      delete: ["Supprimer les lettres", () => {
        const typed = field("Nombre de lettres à confirmer", "ex. 12", 5);
        typed.inputMode = "numeric";
        for (const ev of ["input", "change"]) typed.addEventListener(ev, (e) => e.stopPropagation());   // saisir le nombre ne doit pas invalider l'aperçu
        return {
          nodes: [el("p", "ug-note ug-attn", "Les lettres cochées sont mises à la corbeille : elles restent restaurables, une par une ou en annulant le lot depuis l'historique des lots."), lab("Pour confirmer, saisissez le nombre de lettres cochées", typed)],
          check() { return getRows().length > MAX_DELETE ? `La suppression en lot porte sur ${MAX_DELETE} lettres au plus : réduisez la sélection.` : null; },
          rows: () => getRows(),
          typed,
          label() { return "Suppression de lettres (corbeille)"; },
          params() { return {}; },
          plan(row) { return { n: 1, lines: [row.clinic || "Sans clinique"], patch: { delete: true }, docx: null }; }
        };
      }]
    };
    for (const [k, [t]] of Object.entries(OPS)) opSel.append(new Option(t, k));

    function setOp() {
      invalidate();
      def = OPS[opSel.value][1]();
      op = def;
      params.replaceChildren(...op.nodes);
    }
    opSel.addEventListener("change", setOp);

    // ----- Aperçu -----
    async function showPreview() {
      invalidate();
      const tok = planTok;
      if (getRows().length > MAX_LETTERS) return fail(`Un lot porte sur ${MAX_LETTERS} lettres au plus : réduisez la sélection.`);
      const err = op.check();
      if (err) return fail(err);
      const rows = op.rows();
      if (op.planAll) {
        previewBtn.disabled = true; msg.className = "form-msg"; msg.textContent = "Calcul de l'aperçu…";
        let plan;
        try { plan = await op.planAll(rows, (t) => { if (tok === planTok) msg.textContent = t; }); }
        catch (e) { previewBtn.disabled = false; return tok === planTok ? fail("Aperçu impossible : " + (e.message || e)) : false; }
        previewBtn.disabled = false;
        if (tok !== planTok) return false;   // un paramètre a changé pendant le calcul : résultat abandonné
        preview = plan;
        if (!preview.length) { msg.textContent = ""; out.append(el("p", null, op.emptyMsg)); return; }
      } else preview = rows.map((r) => Object.assign({ r }, op.plan(r)));
      const changed = preview.filter((p) => p.n > 0).length;
      const picks = [];
      const applyBtn = button("", "btn", apply);
      const sync = () => {
        const n = picks.filter((c) => c.checked).length;
        applyBtn.textContent = `Appliquer à ${plur(n, "lettre cochée", "lettres cochées")}`;
        applyBtn.disabled = busy || !n || (op.typed && op.typed.value.trim() !== String(n));
      };
      const pick = (p, i) => {
        const c = el("input"); c.type = "checkbox"; c.checked = p.n > 0; c.disabled = p.n === 0; c.dataset.i = String(i);
        c.setAttribute("aria-label", "Modifier " + p.r.title);
        c.addEventListener("change", sync);
        picks.push(c);
        return c;
      };
      let list;
      if (op.table) {
        list = el("table", "lg-table lt-bulk-table");
        list.append(el("caption", "visually-hidden", "Aperçu des champs avant et après modification"));
        const head = el("tr");
        for (const t of ["", "Lettre", "Avant", "Après"]) { const th = el("th", null, t); th.scope = "col"; if (!t) th.append(el("span", "visually-hidden", "Modifier")); head.append(th); }
        const thead = el("thead"); thead.append(head);
        const tb = el("tbody");
        preview.forEach((p, i) => {
          const tr = el("tr", p.n ? "" : "is-unchanged");
          const td0 = el("td"); td0.append(pick(p, i));
          tr.append(td0, el("td", null, p.r.title), el("td", null, p.cells[0]), el("td", null, p.n ? p.cells[1] : "Aucun changement"));
          tb.append(tr);
        });
        list.append(thead, tb);
      } else {
        list = el("ul", "lt-bulk-list");
        preview.forEach((p, i) => {
          const li = el("li", p.n ? "" : "is-unchanged");
          const l = el("label", "lt-check", null); l.append(pick(p, i), " ", el("strong", null, p.r.title));
          li.append(l);
          if (!p.n) li.append(el("p", p.why ? "form-msg error" : "muted", p.why || "Aucun changement dans cette lettre."));
          (p.lines || []).forEach((x) => { if (p.n) li.append(el("p", "lt-bulk-diff", x)); });
          (p.excerpts || []).forEach((x) => { const e = el("p", "lt-bulk-diff"); e.append("… " + x.before, el("mark", null, x.found), x.after + " …"); li.append(e); });
          list.append(li);
        });
      }
      const wrap = el("div", "lg-wrap"); wrap.append(list);
      out.append(el("p", null, `${plur(changed, "lettre serait modifiée", "lettres seraient modifiées")} sur ${preview.length}. Décochez celles à laisser telles quelles.`), wrap, applyBtn);
      if (op.typed) op.typed.addEventListener("input", sync);
      sync();
      msg.textContent = "Aperçu calculé : rien n'a été écrit.";
    }

    // ----- Application par paquets -----
    const beforeUnload = (e) => { e.preventDefault(); e.returnValue = ""; };
    // Un paquet en échec réseau (erreur sans code SQL) est retenté deux fois ; le serveur est idempotent par base
    async function sendPacket(batch, items) {
      let last;
      for (let t = 0; t < 3; t++) {
        if (t) await wait(600 * t);
        const { data, error } = await sb.rpc("letters_batch_apply", { p_batch: batch, p_items: items });
        if (!error) return data;
        last = error;
        if (error.code) break;
      }
      if (last.code === "22023" && /volumineux|invalide : 1 à 25/.test(last.message || "")) throw new Error("un paquet de lettres est trop volumineux pour le serveur (" + last.message + ")");
      throw last;
    }
    async function apply() {
      if (busy || !preview) return;
      const chosen = [...out.querySelectorAll("input[type=checkbox]:checked")].map((c) => preview[+c.dataset.i]);
      if (!chosen.length) return fail("Aucune lettre cochée.");
      const label = op.label().slice(0, 200), kind = op.kind || opSel.value;
      const what = kind === "delete" ? "mettre à la corbeille" : "modifier";
      if (!(await OnconicDialog.confirm(`${what[0].toUpperCase() + what.slice(1)} ${plur(chosen.length, "lettre", "lettres")} ? Opération : ${label}. Le lot sera numéroté et pourra être annulé depuis l'historique des lots.`, { confirmLabel: kind === "delete" ? "Supprimer" : "Appliquer", danger: kind === "delete" }))) return;
      busy = true; msg.className = "form-msg"; msg.textContent = "";
      out.querySelectorAll("button, input").forEach((b) => (b.disabled = true));
      opSel.disabled = previewBtn.disabled = true;
      window.addEventListener("beforeunload", beforeUnload);
      prog.hidden = false; report.replaceChildren();
      const packets = Math.ceil(chosen.length / PACKET);
      bar.max = packets; bar.value = 0;
      progText.textContent = "Ouverture du lot…";
      let batch = null, applied = 0, stopped = null;
      const skipped = [], wordMiss = [];
      const sk = new Set();
      const title = new Map(chosen.map((p) => [p.r.id, p.r.title]));
      try {
        const begin = await sb.rpc("letters_batch_begin", { p_kind: kind, p_label: label, p_params: op.params(), p_total: chosen.length });
        if (begin.error) throw new Error(begin.error.message + " (la migration des lots est-elle appliquée ?)");
        batch = begin.data;
        for (let k = 0; k < packets; k++) {
          progText.textContent = `Paquet ${k + 1} sur ${packets}`;
          const part = chosen.slice(k * PACKET, (k + 1) * PACKET);
          const words = new Map();
          if (part.some((p) => p.docx)) {
            const { data, error } = await sb.from("letters").select("id, docx").in("id", part.map((p) => p.r.id));
            if (error) throw error;
            data.forEach((d) => words.set(d.id, d.docx));
          }
          const items = [], miss = [];
          for (const p of part) {
            const it = { id: p.r.id, base: p.r.updated_at };
            if (p.patch.delete) it.delete = true;
            if (p.patch.html != null) { it.html = sanitize(p.patch.html); it.drugs = p.patch.drugs; }
            if (p.patch.fields) it.fields = p.patch.fields;
            if (p.newDocx) it.docx = p.newDocx;   // Word régénéré et contrôlé à l'aperçu
            if (p.docx) {
              const w = words.get(p.r.id) ? await patchDocx(words.get(p.r.id), p.docx).catch(() => ({ changed: false })) : { changed: false };
              if (w.changed) it.docx = w.base64; else if (words.get(p.r.id)) miss.push(p.r);   // sans Word, rien à signaler
            }
            items.push(it);
          }
          for (const sub of splitPackets(items)) {
            const res = await sendPacket(batch, sub);
            applied += res.applied;
            skipped.push(...res.skipped);
            res.skipped.forEach((s) => sk.add(s.id));
          }
          miss.filter((r) => !sk.has(r.id)).forEach((r) => wordMiss.push(r.title));   // lettres ignorées par le serveur : texte inchangé
          bar.value = k + 1;
        }
      } catch (e) { stopped = e.message || String(e); }
      if (batch != null) await sb.rpc("letters_batch_close", { p_batch: batch }).catch(() => {});   // un lot non clos reste annulable et signalé
      window.removeEventListener("beforeunload", beforeUnload);
      busy = false; opSel.disabled = previewBtn.disabled = false; prog.hidden = true;
      preview = null; out.replaceChildren();
      try { await ctx.refresh(); } catch { /* la liste se relira au prochain filtre */ }
      if (ctx.onBatch) ctx.onBatch();
      showReport({ batch, applied, skipped, wordMiss, stopped, title, total: chosen.length, kind });
    }

    function showReport(r) {
      const items = [];
      const head = el("p", r.stopped ? "form-msg error" : "form-msg ok", r.batch != null
        ? `Lot n° ${r.batch} : ${plur(r.applied, "lettre modifiée", "lettres modifiées")}, ${plur(r.skipped.length, "ignorée", "ignorées")}.`
        : "Aucune modification : le lot n'a pas pu être ouvert.");
      items.push(head);
      if (r.stopped) items.push(el("p", "form-msg error", `Application interrompue : ${r.stopped}. Ce qui a été fait reste enregistré dans le lot${r.batch != null ? " n° " + r.batch : ""}, annulable depuis l'historique des lots.`));
      if (r.skipped.length) {
        const ul = el("ul", "lt-issues");
        r.skipped.forEach((s) => ul.append(el("li", null, `${r.title.get(s.id) || "Lettre " + s.id} : ${REASONS[s.reason] || s.reason}`)));
        items.push(el("h3", "lt-bulk-h", "Lettres ignorées"), ul);
      }
      if (r.wordMiss.length) {
        const ul = el("ul", "lt-issues");
        r.wordMiss.forEach((t) => ul.append(el("li", null, t)));
        items.push(el("h3", "lt-bulk-h", "Word non modifié"), el("p", "muted", "Le texte a changé mais pas le fichier Word, qui sera signalé périmé (à vérifier ou à réimporter)."), ul);
      }
      if (r.batch != null && r.applied > 0 && ctx.undoBatch) items.push(button("Annuler ce lot", "btn btn-outline lt-danger lg-undo", async () => { await ctx.undoBatch(r.batch); }));
      report.replaceChildren(...items);
    }

    setOp();
    return { reset: () => { if (!busy) { report.replaceChildren(); setOp(); } } };
  }

  root.LettersBulk = { init, splitPackets, patchHtml, patchDocx, replaceInNodes, findHits, norm };
})(window);
