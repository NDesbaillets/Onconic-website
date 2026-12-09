// Lettres d'assurance : génération du Word (.docx) d'une lettre à partir de son texte HTML nettoyé (étape 5a).
// Principe : remplacer le CORPS du Word d'origine (word/document.xml entre <w:body> et le dernier <w:sectPr>) ; en-têtes, pieds de page,
// styles, images, relations et mise en page (sectPr) sont conservés. Sans Word d'origine, un paquet minimal est construit en code (A4,
// marges 2,5 cm, Calibri 11), sans fichier binaire. Le contrôle d'aller-retour (verify) relit le Word produit avec mammoth et compare le
// texte brut à celui du HTML : un écart bloque l'enregistrement. JSZip et mammoth sont ceux de la page (injectés, aucun CDN ajouté).
// Dépendance : letter-diff.js (analyseur HTML sans DOM, comparaison). Aucun DOM n'est nécessaire pour générer.
(function (root) {
  const NS_W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
  const CT_MAIN = "application/vnd.openxmlformats-officedocument.wordprocessingml.";
  const MIME = CT_MAIN + "document";
  const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const PAGE_DXA = 9070;   // largeur utile A4 avec marges de 2,5 cm
  const D = () => root.LetterDiff;

  // ----- XML -----
  // Caractères interdits en XML 1.0 supprimés (contrôles, U+FFFE/FFFF, demi-paires isolées) ; le reste est échappé
  const esc = (s) => String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿\uD800-\uDFFF]/gu, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  // Contrôle de forme sans DOM : balises équilibrées, une seule racine
  function wellFormed(xml) {
    const re = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<[^>]*>|[^<]+/g;
    const stack = [];
    let roots = 0;
    for (let m; (m = re.exec(xml));) {
      if (m[2] !== undefined) {
        if (m[1]) { if (stack.pop() !== m[2]) return false; }
        else { if (!stack.length && ++roots > 1) return false; if (!m[4]) stack.push(m[2]); }
      } else if (m[0][0] === "<" && !/^<(\?|!--|!\[CDATA\[)/.test(m[0])) return false;
    }
    return !stack.length && roots === 1;
  }

  // ----- Texte courant : suites de passages (runs) -----
  const INLINE_FMT = { strong: "b", b: "b", em: "i", i: "i", u: "u", sup: "sup", sub: "sub" };
  const BLOCKS = new Set(["p", "div", "blockquote", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "table", "thead", "tbody", "tfoot", "tr", "td", "th", "hr"]);
  function collect(nodes, fmt, out) {
    for (const n of nodes) {
      if (typeof n === "string") out.push(Object.assign({ text: n.replace(/[ \t\r\n\f]+/g, " ") }, fmt));
      else if (n.tag === "br") out.push({ br: true });
      else if (INLINE_FMT[n.tag]) collect(n.kids, Object.assign({}, fmt, { [INLINE_FMT[n.tag]]: true }), out);
      else collect(n.kids, fmt, out);
    }
    return out;
  }
  // Espaces de bord retirés (comme l'affichage HTML), doubles espaces entre passages évités, passages voisins de même mise en forme réunis
  function tidy(runs) {
    const flat = [];
    let space = true;                                   // début de paragraphe : pas d'espace en tête
    for (const r of runs) {
      if (r.br) { if (flat.length && flat[flat.length - 1].text) flat[flat.length - 1].text = flat[flat.length - 1].text.replace(/ $/, ""); flat.push(r); space = true; continue; }
      let t = r.text;
      if (space && t.startsWith(" ")) t = t.slice(1);
      if (!t) continue;
      space = t.endsWith(" ");
      const last = flat[flat.length - 1];
      if (last && !last.br && ["b", "i", "u", "sup", "sub"].every((k) => !!last[k] === !!r[k])) last.text += t;
      else flat.push(Object.assign({}, r, { text: t }));
    }
    const end = flat[flat.length - 1];
    if (end && !end.br) end.text = end.text.replace(/ $/, "");
    return flat.filter((r) => r.br || r.text);
  }
  function runXml(r, base) {
    if (r.br) return "<w:r><w:br/></w:r>";
    const f = Object.assign({}, base, r);
    const rpr = (f.b ? "<w:b/>" : "") + (f.i ? "<w:i/>" : "") + (f.u ? '<w:u w:val="single"/>' : "")
      + (f.sup ? '<w:vertAlign w:val="superscript"/>' : f.sub ? '<w:vertAlign w:val="subscript"/>' : "");
    return `<w:r>${rpr ? `<w:rPr>${rpr}</w:rPr>` : ""}<w:t xml:space="preserve">${esc(r.text)}</w:t></w:r>`;
  }

  // ----- Corps du document -----
  // ctx : { styles: { h1..h4 }, bullet(), decimal(), ... } ; opts : { bold (cellule d'en-tête), num: { id, lvl, used } (liste en cours) }
  function para(inl, ctx, opts, force) {
    const runs = tidy(collect(inl, {}, []));
    if (!runs.length && !force) return "";
    const ppr = (opts.style ? `<w:pStyle w:val="${opts.style}"/>` : "")
      + (opts.num && !opts.num.used ? `<w:numPr><w:ilvl w:val="${opts.num.lvl}"/><w:numId w:val="${opts.num.id}"/></w:numPr>` : "")
      + (opts.num && opts.num.used ? `<w:ind w:left="${720 + 360 * opts.num.lvl}"/>` : "");
    if (opts.num) opts.num.used = true;
    return `<w:p>${ppr ? `<w:pPr>${ppr}</w:pPr>` : ""}${runs.map((r) => runXml(r, opts.bold ? { b: true } : {})).join("")}</w:p>`;
  }
  const isInline = (n) => typeof n === "string" || !BLOCKS.has(n.tag);
  const hasBlock = (nodes) => nodes.some((n) => typeof n !== "string" && (BLOCKS.has(n.tag) || hasBlock(n.kids)));

  function blocks(nodes, ctx, opts, out) {
    let inl = [];
    const flush = () => { if (inl.length) { const p = para(inl, ctx, opts, false); if (p) out.push(p); inl = []; } };
    for (const n of nodes) {
      if (isInline(n)) { inl.push(n); continue; }
      flush();
      const tag = n.tag;
      if (tag === "p") {
        if (hasBlock(n.kids)) blocks(n.kids, ctx, opts, out);
        else out.push(para(n.kids, ctx, opts, true));
      } else if (/^h[1-6]$/.test(tag)) out.push(para(n.kids, ctx, Object.assign({}, opts, { style: ctx.styles["h" + Math.min(+tag[1], 4)], num: null }), true));
      else if (tag === "ul" || tag === "ol") list(n, ctx, opts, out, opts.depth || 0, null);
      else if (tag === "table") out.push(table(n, ctx, opts));
      else if (tag === "hr" || tag === "li" || tag === "tr" || tag === "td" || tag === "th") { if (tag === "li" || tag === "td" || tag === "th") blocks(n.kids, ctx, opts, out); }
      else blocks(n.kids, ctx, opts, out);                 // div, blockquote, thead, tbody... : contenu conservé
    }
    flush();
    return out;
  }

  // Liste : un paragraphe numéroté par élément ; la numérotation d'une liste ordonnée repart de 1 (numId propre), les puces partagent un numId
  function list(node, ctx, opts, out, depth, numId) {
    const id = numId || (node.tag === "ul" ? ctx.bullet() : ctx.decimal());
    const lvl = Math.min(depth, 2);
    for (const li of node.kids) {
      if (typeof li === "string" || (li.tag !== "li" && li.tag !== "ul" && li.tag !== "ol")) continue;
      if (li.tag !== "li") { list(li, ctx, opts, out, depth + 1, li.tag === node.tag ? id : null); continue; }
      const num = { id, lvl, used: false };
      const o = Object.assign({}, opts, { num, style: null, depth: depth + 1 });
      let inl = [];
      const flush = () => { if (inl.length) { const p = para(inl, ctx, o, false); if (p) out.push(p); inl = []; } };
      for (const k of li.kids) {
        if (isInline(k)) inl.push(k);
        else if (k.tag === "ul" || k.tag === "ol") { flush(); list(k, ctx, opts, out, depth + 1, k.tag === node.tag ? id : null); }
        else if (k.tag === "p" || k.tag === "div") { flush(); const p = para(k.kids, ctx, o, true); if (p) out.push(p); }
        else if (k.tag === "table") { flush(); out.push(table(k, ctx, opts)); }
        else inl.push(k);
      }
      flush();
      if (!num.used) out.push(para([], ctx, o, true));    // élément vide : le numéro est conservé
    }
  }

  function table(node, ctx, opts) {
    const rows = [];
    (function find(nodes, head) {
      for (const n of nodes) {
        if (typeof n === "string") continue;
        if (n.tag === "tr") rows.push({ cells: n.kids.filter((c) => typeof c !== "string" && (c.tag === "td" || c.tag === "th")), head });
        else if (n.tag === "thead") find(n.kids, true);
        else if (n.tag === "tbody" || n.tag === "tfoot") find(n.kids, head);
      }
    })(node.kids, false);
    if (!rows.length) return "";
    const cols = Math.max(1, ...rows.map((r) => r.cells.length)), w = Math.floor(PAGE_DXA / cols);
    const line = (n) => `<w:${n} w:val="single" w:sz="4" w:space="0" w:color="808080"/>`;
    let xml = `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map(line).join("")}</w:tblBorders><w:tblLayout w:type="autofit"/><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr>`;
    xml += `<w:tblGrid>${Array.from({ length: cols }, () => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>`;
    for (const r of rows) {
      const header = r.head || (r.cells.length > 0 && r.cells.every((c) => c.tag === "th"));
      xml += `<w:tr>${header ? "<w:trPr><w:tblHeader/></w:trPr>" : ""}`;
      for (let i = 0; i < cols; i++) {
        const c = r.cells[i];
        const inner = c ? finish(blocks(c.kids, ctx, { bold: header || c.tag === "th", depth: 0 }, [])) : "";
        xml += `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/></w:tcPr>${inner || "<w:p/>"}</w:tc>`;
      }
      xml += "</w:tr>";
    }
    return xml + "</w:tbl>";
  }

  // Un paragraphe sépare deux tableaux et termine le corps ou une cellule (Word l'exige)
  function finish(parts) {
    const out = [];
    for (const p of parts) {
      if (!p) continue;
      if (p.startsWith("<w:tbl>") && out.length && out[out.length - 1].startsWith("<w:tbl>")) out.push("<w:p/>");
      out.push(p);
    }
    if (out.length && out[out.length - 1].startsWith("<w:tbl>")) out.push("<w:p/>");
    return out.join("");
  }

  // ----- Paquet : styles, numérotation, relations -----
  const STYLES = XML_HEAD + `<w:styles xmlns:w="${NS_W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="fr-CH"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style></w:styles>`;

  function findStyle(xml, name) {
    const re = /<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g;
    for (let m; (m = re.exec(xml));) {
      if (!/w:type="paragraph"/.test(m[1])) continue;
      const nm = /<w:name\s+w:val="([^"]*)"/.exec(m[2]);
      const id = /w:styleId="([^"]*)"/.exec(m[1]);
      if (nm && id && nm[1].toLowerCase() === name) return id[1];
    }
    return null;
  }
  function headingStyle(id, lvl, normal) {
    return `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="heading ${lvl}"/>${normal ? `<w:basedOn w:val="${normal}"/><w:next w:val="${normal}"/>` : ""}<w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="${lvl - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${[32, 28, 24, 22][lvl - 1]}"/></w:rPr></w:style>`;
  }

  async function addPart(zip, path, contentType, relType, xml) {
    zip.file(path, xml);
    let ct = await zip.file("[Content_Types].xml").async("string");
    if (!ct.includes(`PartName="/${path}"`)) {
      ct = ct.replace("</Types>", `<Override PartName="/${path}" ContentType="${contentType}"/></Types>`);
      zip.file("[Content_Types].xml", ct);
    }
    const relPath = "word/_rels/document.xml.rels";
    let rels = zip.file(relPath) ? await zip.file(relPath).async("string") : XML_HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
    if (!rels.includes(`Target="${path.slice(5)}"`)) {
      let n = 1;
      while (rels.includes(`Id="rIdOnc${n}"`)) n++;
      rels = rels.replace("</Relationships>", `<Relationship Id="rIdOnc${n}" Type="${REL}${relType}" Target="${path.slice(5)}"/></Relationships>`);
      zip.file(relPath, rels);
    }
  }

  async function prepareStyles(zip, ctx) {
    let xml = zip.file("word/styles.xml") ? await zip.file("word/styles.xml").async("string") : null;
    const created = xml === null;
    if (created) xml = STYLES;
    const normal = findStyle(xml, "normal");
    let add = "";
    ctx.styles = {};
    for (let lvl = 1; lvl <= 4; lvl++) {
      let id = findStyle(xml, "heading " + lvl);
      if (!id) {
        id = xml.includes(`w:styleId="Heading${lvl}"`) ? "OncHeading" + lvl : "Heading" + lvl;
        add += headingStyle(id, lvl, normal);
      }
      ctx.styles["h" + lvl] = id;
    }
    if (add) xml = xml.replace(/<\/w:styles>\s*$/, add + "</w:styles>");
    if (created) await addPart(zip, "word/styles.xml", CT_MAIN + "styles+xml", "styles", xml);
    else if (add) zip.file("word/styles.xml", xml);
  }

  // Définitions de liste ajoutées (jamais réutilisées) : 3 niveaux de puces et de chiffres, numéros au-delà des existants
  const lvlXml = (fmt, i) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${fmt === "bullet" ? "•" : "%" + (i + 1) + "."}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 + 360 * i}" w:hanging="360"/></w:pPr></w:lvl>`;
  const abstractXml = (id, fmt) => `<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="hybridMultilevel"/><w:name w:val="${fmt === "bullet" ? "OnconicBullet" : "OnconicDecimal"}"/>${[0, 1, 2].map((i) => lvlXml(fmt, i)).join("")}</w:abstractNum>`;
  async function writeNumbering(zip, ctx) {
    if (!ctx.nums.length) return;
    let xml = zip.file("word/numbering.xml") ? await zip.file("word/numbering.xml").async("string") : null;
    const created = xml === null;
    if (created) xml = XML_HEAD + `<w:numbering xmlns:w="${NS_W}"></w:numbering>`;
    if (!/<\/w:numbering>/.test(xml)) xml = xml.replace(/\/>\s*$/, "></w:numbering>");
    const abs = ctx.abstracts.map((a) => abstractXml(a.id, a.fmt)).join("");
    const nums = ctx.nums.map((n) => `<w:num w:numId="${n.id}"><w:abstractNumId w:val="${n.abs}"/>${n.fmt === "decimal" ? '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride>' : ""}</w:num>`).join("");
    // ordre du schéma : abstractNum, puis num, puis numIdMacAtCleanup
    const firstNum = xml.search(/<w:num\s/), cleanup = xml.search(/<w:numIdMacAtCleanup/);
    const absAt = firstNum >= 0 ? firstNum : cleanup;
    if (absAt >= 0) xml = xml.slice(0, absAt) + abs + xml.slice(absAt);
    else xml = xml.replace("</w:numbering>", abs + "</w:numbering>");
    const tail = xml.search(/<w:numIdMacAtCleanup/);
    xml = tail >= 0 ? xml.slice(0, tail) + nums + xml.slice(tail) : xml.replace("</w:numbering>", nums + "</w:numbering>");
    if (created) await addPart(zip, "word/numbering.xml", CT_MAIN + "numbering+xml", "numbering", xml);
    else zip.file("word/numbering.xml", xml);
  }
  const maxOf = (xml, attr) => Math.max(0, ...[...(xml || "").matchAll(new RegExp(attr + '="(\\d+)"', "g"))].map((m) => +m[1]));

  // Paquet minimal sans Word d'origine
  async function skeleton(JSZip) {
    const zip = new JSZip();
    zip.file("[Content_Types].xml", XML_HEAD + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${CT_MAIN}document.main+xml"/></Types>`);
    zip.file("_rels/.rels", XML_HEAD + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}officeDocument" Target="word/document.xml"/></Relationships>`);
    zip.file("word/_rels/document.xml.rels", XML_HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>');
    zip.file("word/document.xml", XML_HEAD + `<w:document xmlns:w="${NS_W}" xmlns:r="${NS_R}"><w:body><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1418" w:right="1418" w:bottom="1418" w:left="1418" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr></w:body></w:document>`);
    return zip;
  }

  // Début et fin du corps, et sectPr final (celui du corps, pas celui d'un saut de section dans un paragraphe)
  function locateBody(xml) {
    const open = /<w:body(\s[^>]*)?>/.exec(xml);
    const end = xml.lastIndexOf("</w:body>");
    if (!open || end < open.index) throw new Error("Word d'origine illisible : corps du document introuvable");
    const start = open.index + open[0].length;
    // sectPr de niveau corps : dernier élément sectPr de niveau 0 (profondeur comptée : un sectPr imbriqué dans sectPrChange n'est pas le bon),
    // suivi de rien d'autre que des espaces avant </w:body> ; un sectPr de saut de section (dans w:pPr) est suivi de </w:pPr>
    let depth = 0, from = -1, last = null;
    for (const m of xml.slice(start, end).matchAll(/<w:sectPr(?=[\s>/])[^>]*?(\/?)>|<\/w:sectPr>/g)) {
      const close = m[0].startsWith("</"), self = m[1] === "/";
      if (!close && !self) { if (!depth++) from = start + m.index; }
      else if (close) { if (!--depth) last = { s: from, e: start + m.index + m[0].length }; }
      else if (!depth) last = { s: start + m.index, e: start + m.index + m[0].length };
    }
    const sect = last && !xml.slice(last.e, end).trim() ? xml.slice(last.s, end) : "";
    return { start, end, sect };
  }
  // Ce que le Word d'origine contenait dans son corps et que le texte ne reproduit pas
  function lost(body) {
    const w = [];
    if (/<w:drawing|<w:pict|<mc:AlternateContent|<w:object/.test(body)) w.push("images, formes ou zones de texte dans le corps");
    if (/<w:fldChar|<w:fldSimple|<w:sdt>/.test(body)) w.push("champs ou contrôles de contenu");
    if (/<w:cols\b[^>]*w:num="[2-9]"/.test(body)) w.push("colonnes");
    if (/<w:footnoteReference|<w:endnoteReference/.test(body)) w.push("notes de bas de page");
    return w;
  }

  // html : texte nettoyé. opts : { base64 (Word d'origine ou null), JSZip }. Retourne { base64, warnings }.
  async function generate(html, opts) {
    opts = opts || {};
    const JSZip = opts.JSZip || root.JSZip;
    if (!JSZip) throw new Error("JSZip n'est pas chargé");
    let zip;
    if (opts.base64) {
      try { zip = await JSZip.loadAsync(opts.base64, { base64: true }); }
      catch (e) { throw new Error("Word d'origine illisible : " + (e && e.message ? e.message : e)); }
      if (!zip.file("word/document.xml") || !zip.file("[Content_Types].xml")) throw new Error("Word d'origine illisible : document.xml ou [Content_Types].xml absent");
    } else zip = await skeleton(JSZip);
    const xml = await zip.file("word/document.xml").async("string");
    const loc = locateBody(xml);
    const numXml = zip.file("word/numbering.xml") ? await zip.file("word/numbering.xml").async("string") : "";
    let nextNum = maxOf(numXml, "w:numId") + 1, nextAbs = maxOf(numXml, "w:abstractNumId") + 1, bullet = null, absBullet, absDec;
    const absOf = (name) => {
      const m = new RegExp(`<w:abstractNum\\b[^>]*w:abstractNumId="(\\d+)"[^>]*>(?:(?!</w:abstractNum>)[\\s\\S])*?<w:name w:val="${name}"/>`).exec(numXml);
      return m ? +m[1] : null;
    };
    const ctx = {
      nums: [], abstracts: [],
      // Définitions déjà ajoutées par une régénération précédente (nom OnconicBullet ou OnconicDecimal) : réutilisées
      bullet() {
        if (!bullet) {
          let a = absOf("OnconicBullet");
          if (a === null) { a = nextAbs++; ctx.abstracts.push({ id: a, fmt: "bullet" }); absBullet = a; }
          const ex = new RegExp(`<w:num w:numId="(\\d+)"[^>]*><w:abstractNumId w:val="${a}"/>`).exec(numXml);
          if (ex && absBullet === undefined) bullet = +ex[1];
          else { bullet = nextNum++; ctx.nums.push({ id: bullet, abs: a, fmt: "bullet" }); }
        }
        return bullet;
      },
      decimal() {
        if (absDec === undefined) { absDec = absOf("OnconicDecimal"); if (absDec === null) { absDec = nextAbs++; ctx.abstracts.push({ id: absDec, fmt: "decimal" }); } }
        const n = nextNum++; ctx.nums.push({ id: n, abs: absDec, fmt: "decimal" }); return n;
      }
    };
    await prepareStyles(zip, ctx);
    const body = finish(blocks(D().parse(html).kids, ctx, { depth: 0 }, [])) || "<w:p/>";
    await writeNumbering(zip, ctx);
    zip.file("word/document.xml", xml.slice(0, loc.start) + body + loc.sect + xml.slice(loc.end));
    const warnings = opts.base64 ? lost(xml.slice(loc.start, loc.end)) : [];
    return { base64: await zip.generateAsync({ type: "base64", compression: "DEFLATE", compressionOptions: { level: 6 } }), warnings };
  }

  // Cohérence du paquet : types de contenu, relations, XML bien formé. Liste de textes (comparables entre deux paquets).
  async function packageProblems(zip) {
    const problems = [];
    // Types de contenu et relations
    const ctFile = zip.file("[Content_Types].xml");
    if (!ctFile) problems.push("[Content_Types].xml absent");
    else {
      const ct = await ctFile.async("string");
      if (!wellFormed(ct)) problems.push("[Content_Types].xml mal formé");
      const defaults = new Set([...ct.matchAll(/<Default\b[^>]*Extension="([^"]+)"/g)].map((m) => m[1].toLowerCase()));
      const over = new Set([...ct.matchAll(/<Override\b[^>]*PartName="([^"]+)"/g)].map((m) => m[1]));
      if (!over.has("/word/document.xml")) problems.push("le document principal n'est pas déclaré dans [Content_Types].xml");
      for (const name of Object.keys(zip.files)) {
        if (zip.files[name].dir || name === "[Content_Types].xml") continue;
        if (!defaults.has(name.split(".").pop().toLowerCase()) && !over.has("/" + name)) problems.push("partie sans type de contenu : " + name);
      }
    }
    for (const name of Object.keys(zip.files)) {
      if (!name.endsWith(".rels") || zip.files[name].dir) continue;
      const rels = await zip.file(name).async("string");
      if (!wellFormed(rels)) { problems.push(name + " mal formé"); continue; }
      const dir = name.replace(/(^|\/)_rels\/[^/]*$/, "$1");
      for (const m of rels.matchAll(/<Relationship\b([^>]*)>/g)) {
        if (/TargetMode="External"/i.test(m[1])) continue;
        const t = /Target="([^"]*)"/.exec(m[1]);
        if (!t) continue;
        let target = t[1]; try { target = decodeURIComponent(target); } catch (e) { /* cible telle quelle */ }
        const parts = (target.startsWith("/") ? target.slice(1) : dir + target).split("/"), path = [];
        for (const p of parts) { if (p === "..") path.pop(); else if (p && p !== ".") path.push(p); }
        if (!zip.file(path.join("/"))) problems.push(`relation vers une partie absente : ${path.join("/")} (${name})`);
      }
    }
    for (const part of ["word/document.xml", "word/styles.xml", "word/numbering.xml"]) {
      const f = zip.file(part);
      if (f && !wellFormed(await f.async("string"))) problems.push(part + " mal formé");
    }
    return problems;
  }

  // ----- Contrôle du Word produit -----
  // deps : { JSZip, mammoth, sanitize }. Retourne { ok, problems, preview, words }.
  async function verify(base64, html, deps) {
    deps = deps || {};
    const JSZip = deps.JSZip || root.JSZip, mammoth = deps.mammoth || root.mammoth;
    const sanitize = deps.sanitize || (root.LetterParse && root.LetterParse.sanitize) || ((h) => h);
    const problems = [];
    const ignore = new Set(deps.ignore || []);   // défauts déjà présents dans le Word d'origine : non introduits par la génération
    let zip;
    try { zip = await JSZip.loadAsync(base64, { base64: true }); }
    catch (e) { return { ok: false, problems: ["le fichier produit n'est pas un paquet valide : " + (e.message || e)], preview: "", words: 0 }; }
    for (const x of await packageProblems(zip)) if (!ignore.has(x)) problems.push(x);
    // Relecture par mammoth : le texte brut doit être celui du HTML
    let preview = "", words = 0;
    try {
      const { value } = await mammoth.convertToHtml({ arrayBuffer: await zip.generateAsync({ type: "arraybuffer" }) });
      const back = sanitize(value);
      preview = D().text(back).slice(0, 4000);
      words = D().words(back).length;
      if (D().plain(back) !== D().plain(html)) {
        const r = D().compare(html, back);
        const sample = (op) => r.ops.filter((o) => o.op === op && o.t === "w").slice(0, 4).map((o) => "« " + o.v + " »").join(" ");
        problems.push(`écart de texte après relecture du Word : ${r.removed} mot${r.removed > 1 ? "s" : ""} absent${r.removed > 1 ? "s" : ""} du Word${sample("-") ? " (" + sample("-") + ")" : ""}, ${r.added} mot${r.added > 1 ? "s" : ""} en plus${sample("+") ? " (" + sample("+") + ")" : ""}`);
      }
    } catch (e) { problems.push("le Word produit ne s'ouvre pas : " + (e.message || e)); }
    return { ok: !problems.length, problems, preview, words };
  }

  // Génération puis contrôle. kind : "ok", "ecart" (le texte relu diffère ou le paquet est incohérent) ou "illisible" (Word d'origine inutilisable)
  async function regenerate(html, base64, deps) {
    deps = deps || {};
    let g;
    try { g = await generate(html, { base64, JSZip: deps.JSZip }); }
    catch (e) { return { ok: false, kind: /illisible/.test(e.message) ? "illisible" : "ecart", problems: [e.message || String(e)], warnings: [], base64: null, preview: "" }; }
    let ignore = [];
    if (base64) { try { ignore = await packageProblems(await (deps.JSZip || root.JSZip).loadAsync(base64, { base64: true })); } catch (e) { /* illisible : déjà signalé par generate */ } }
    const v = await verify(g.base64, html, Object.assign({}, deps, { ignore }));
    return { ok: v.ok, kind: v.ok ? "ok" : "ecart", problems: v.problems, warnings: g.warnings, base64: g.base64, preview: v.preview };
  }

  root.LetterDocx = { generate, verify, regenerate, wellFormed, esc, MIME };
})(this);
