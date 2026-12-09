// Lettres d'assurance : comparaison de deux textes (étape 5a). Sans dépendance ni DOM pour le calcul : le HTML nettoyé (aucun attribut)
// est lu par un petit analyseur, le texte devient une suite de mots et de marques de structure (paragraphe, titre, ligne de liste, tableau,
// ligne, cellule), puis une plus longue sous-séquence commune (algorithme de Myers) donne les ajouts et les suppressions. Les tableaux
// se comparent donc cellule par cellule : une cellule modifiée ne touche que ses mots. Le rendu (render) construit des éléments avec
// createElement et textContent, jamais de HTML brut. Utilisée aussi par le dépôt d'un Word et, plus tard, par la propagation des blocs.
(function (root) {
  const MAX_WORDS = 20000;     // par texte ; au-delà : « texte trop long pour la comparaison »
  const MAX_EDITS = 2500;      // écart maximal calculé ; au-delà, la partie centrale est traitée comme remplacée en bloc
  const VOID = new Set(["br", "hr", "img", "input", "meta", "link", "wbr"]);
  const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

  const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return Object.prototype.hasOwnProperty.call(NAMED, e.toLowerCase()) ? NAMED[e.toLowerCase()] : m;
  });

  // Arbre minimal : { tag, kids } ; les textes sont des chaînes. Balises fermées de travers : tolérées.
  function parse(html) {
    const top = { tag: "#root", kids: [] };
    const stack = [top];
    const src = String(html == null ? "" : html);
    const re = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^>]*?(\/?)>|([^<]+|<)/g;
    for (let m; (m = re.exec(src));) {
      if (m[4] !== undefined) { stack[stack.length - 1].kids.push(decode(m[4])); continue; }
      if (!m[2]) continue;                      // commentaire
      const name = m[2].toLowerCase();
      if (m[1]) {                               // balise fermante : on remonte jusqu'à la balise ouverte correspondante, sinon on l'ignore
        for (let i = stack.length - 1; i > 0; i--) if (stack[i].tag === name) { stack.length = i; break; }
        continue;
      }
      if (name === "script" || name === "style") {
        const end = src.toLowerCase().indexOf("</" + name, re.lastIndex);
        re.lastIndex = end < 0 ? src.length : end;
        continue;
      }
      const node = { tag: name, kids: [] };
      stack[stack.length - 1].kids.push(node);
      if (!VOID.has(name) && !m[3]) stack.push(node);
    }
    return top;
  }

  // Suite de marques { t } et de mots { t: "w", v }. Marques : p, h1 à h6, li, br, tb (début de tableau), te (fin), tr, td.
  function tokens(html) {
    const out = [];
    let buf = "";
    const flush = () => { if (buf) { for (const w of buf.split(/\s+/)) if (w) out.push({ t: "w", v: w }); buf = ""; } };
    const mark = (t) => { flush(); out.push({ t }); };
    (function walk(nodes) {
      for (const n of nodes) {
        if (typeof n === "string") { buf += n; continue; }
        const tag = n.tag;
        if (tag === "br") mark("br");
        else if (tag === "p" || tag === "div" || tag === "blockquote") { mark("p"); walk(n.kids); flush(); }
        else if (/^h[1-6]$/.test(tag)) { mark(tag); walk(n.kids); flush(); }
        else if (tag === "li") { mark("li"); walk(n.kids); flush(); }
        else if (tag === "table") { mark("tb"); walk(n.kids); flush(); out.push({ t: "te" }); }
        else if (tag === "tr") { mark("tr"); walk(n.kids); flush(); }
        else if (tag === "td" || tag === "th") { mark("td"); walk(n.kids); flush(); }
        else walk(n.kids);                      // ul, ol, thead, tbody, strong, em, u, sup, sub et balises inconnues : transparentes
      }
    })(parse(html).kids);
    flush();
    return out;
  }

  // Mots seuls, séparés par une espace : base du contrôle d'aller-retour du Word et de la comparaison
  const words = (html) => tokens(html).filter((x) => x.t === "w").map((x) => x.v);
  const plain = (html) => words(html).join(" ");
  // Texte lisible : un retour à la ligne par bloc, une tabulation par cellule (aperçu du Word produit)
  function text(html) {
    let s = "", word = false;
    for (const x of tokens(html)) {
      if (x.t === "w") { s += (word ? " " : "") + x.v; word = true; continue; }
      word = false;
      if (x.t === "td") { if (s && !/[\n\t]$/.test(s)) s += "\t"; } else if (s && !s.endsWith("\n")) s += "\n";
    }
    return s.trim();
  }

  // ----- Plus longue sous-séquence commune (Myers) : opérations "=", "-", "+" sur des clés -----
  function myers(A, B) {
    const N = A.length, M = B.length;
    if (!N) return B.map(() => "+");
    if (!M) return A.map(() => "-");
    const max = Math.min(N + M, MAX_EDITS), off = max + 1;
    const V = new Int32Array(2 * max + 3);
    const trace = [];
    let found = -1;
    for (let d = 0; d <= max && found < 0; d++) {
      trace.push(V.slice(off - d - 1, off + d + 2));   // état avant la ronde d, pour k de -d-1 à d+1
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && V[off + k - 1] < V[off + k + 1]) ? V[off + k + 1] : V[off + k - 1] + 1;
        let y = x - k;
        while (x < N && y < M && A[x] === B[y]) { x++; y++; }
        V[off + k] = x;
        if (x >= N && y >= M) { found = d; break; }
      }
    }
    if (found < 0) return null;
    const ops = [];
    let x = N, y = M;
    for (let d = found; d >= 0; d--) {
      const v = trace[d], at = (k) => v[k + d + 1];
      const k = x - y;
      const pk = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
      const px = d ? at(pk) : 0, py = d ? px - pk : 0;
      while (x > px && y > py) { ops.push("="); x--; y--; }
      if (d) { ops.push(x === px ? "+" : "-"); x = px; y = py; }
    }
    return ops.reverse();
  }

  // shortcut : au-delà de MAX_EDITS écarts, la partie centrale est donnée comme entièrement remplacée (affichage correct, moins fin) ;
  // à relever si des lettres de plus de 10 000 mots devaient être comparées.
  function diffKeys(A, B) {
    let s = 0;
    while (s < A.length && s < B.length && A[s] === B[s]) s++;
    let ea = A.length, eb = B.length;
    while (ea > s && eb > s && A[ea - 1] === B[eb - 1]) { ea--; eb--; }
    const mid = myers(A.slice(s, ea), B.slice(s, eb)) || [...A.slice(s, ea).map(() => "-"), ...B.slice(s, eb).map(() => "+")];
    return [...A.slice(0, s).map(() => "="), ...mid, ...A.slice(ea).map(() => "=")];
  }

  const key = (x) => (x.t === "w" ? "w" + x.v : x.t);

  // Résultat : { tooLong, changed, wordsA, wordsB, added, removed, ops: [{ op: "=" | "+" | "-", t, v? }] }
  function compare(htmlA, htmlB) {
    const a = tokens(htmlA), b = tokens(htmlB);
    const wa = a.filter((x) => x.t === "w").length, wb = b.filter((x) => x.t === "w").length;
    const res = { tooLong: false, changed: false, wordsA: wa, wordsB: wb, added: 0, removed: 0, ops: [] };
    if (wa > MAX_WORDS || wb > MAX_WORDS) { res.tooLong = true; return res; }
    let i = 0, j = 0;
    for (const op of diffKeys(a.map(key), b.map(key))) {
      const tok = op === "+" ? b[j++] : (op === "-" ? a[i++] : (i++, b[j++]));
      res.ops.push({ op, t: tok.t, v: tok.v });
      if (op !== "=") { res.changed = true; if (tok.t === "w") op === "+" ? res.added++ : res.removed++; }
    }
    return res;
  }

  // ----- Rendu -----
  const TOO_LONG = "Texte trop long pour la comparaison (20 000 mots au plus par texte).";
  function el(doc, tag, cls, txt) {
    const e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  }
  // side : "merged" (ajouts et suppressions), "a" (texte de départ : suppressions marquées), "b" (texte d'arrivée : ajouts marqués)
  function render(res, opts) {
    opts = opts || {};
    const doc = opts.doc || root.document, side = opts.side || "merged";
    const box = el(doc, "div", "ld-diff");
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", side === "a" ? "Texte de départ, suppressions barrées" : side === "b" ? "Texte d'arrivée, ajouts soulignés" : "Comparaison : ajouts soulignés, suppressions barrées");
    if (res.tooLong) { box.append(el(doc, "p", "form-msg error", TOO_LONG)); return box; }
    let table = null, row = null, cell = null, cur = null, run = null;
    const host = () => cell || box;
    const open = (tag, cls) => { cur = el(doc, tag, cls); host().append(cur); run = null; return cur; };
    const block = () => cur || open("p");
    for (const o of res.ops) {
      const show = side === "merged" || o.op === "=" || (side === "a" ? o.op === "-" : o.op === "+");
      if (!show) continue;
      if (o.t === "w") {
        const target = block();
        if (target.childNodes.length) target.append(" ");
        if (o.op === "=") { target.append(o.v); run = null; continue; }
        if (run && run.op === o.op && run.node.parentNode === target) { run.node.lastChild.textContent += " " + o.v; continue; }
        const n = el(doc, o.op === "+" ? "ins" : "del");
        n.append(el(doc, "span", "visually-hidden", o.op === "+" ? "ajout : " : "suppression : "), o.v);
        target.append(n);
        run = { op: o.op, node: n };
        continue;
      }
      if (o.t === "tb") { table = el(doc, "table", "ld-table"); table.append(el(doc, "tbody")); box.append(table); row = cell = cur = null; run = null; }
      else if (o.t === "te") { table = row = cell = cur = null; run = null; }
      else if (o.t === "tr") {
        if (!table) { table = el(doc, "table", "ld-table"); table.append(el(doc, "tbody")); box.append(table); }
        row = el(doc, "tr"); table.firstChild.append(row); cell = cur = null; run = null;
      } else if (o.t === "td") {
        if (!table) { table = el(doc, "table", "ld-table"); table.append(el(doc, "tbody")); box.append(table); }
        if (!row) { row = el(doc, "tr"); table.firstChild.append(row); }
        cell = el(doc, "td"); row.append(cell); cur = null; run = null;
      } else if (o.t === "br") {
        if (cur) cur.append(el(doc, "br"));
      } else {
        // paragraphe, titre, ligne de liste : dans une cellule, un nouveau paragraphe reste dans la cellule
        open("p", o.t === "li" ? "ld-li" : /^h/.test(o.t) ? "ld-h" : "");
      }
    }
    if (!box.childNodes.length) box.append(el(doc, "p", "muted", "Texte vide."));
    return box;
  }
  function legend(doc) {
    doc = doc || root.document;
    const p = el(doc, "p", "ld-legend muted");
    p.append("Légende : ", el(doc, "ins", null, "texte ajouté (souligné)"), " ; ", el(doc, "del", null, "texte supprimé (barré)"), ".");
    return p;
  }
  // Phrase de synthèse
  function summary(res) {
    if (res.tooLong) return TOO_LONG;
    if (!res.changed) return "Les deux textes sont identiques.";
    const n = (k, one, many) => `${k} ${k > 1 ? many : one}`;
    if (!res.added && !res.removed) return "Les mots sont identiques : seule la mise en page (paragraphes, tableaux) diffère.";
    return `${n(res.added, "mot ajouté", "mots ajoutés")}, ${n(res.removed, "mot supprimé", "mots supprimés")}.`;
  }

  root.LetterDiff = { compare, render, legend, summary, parse, tokens, words, plain, text, decode, MAX_WORDS };
})(this);
