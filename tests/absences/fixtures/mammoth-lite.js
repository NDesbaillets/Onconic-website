// Remplaçant de test de mammoth (non disponible hors réseau) : relit un .docx avec JSZip (global) et en tire un HTML simple.
// Reprend les règles de mammoth utiles ici : style « heading N » -> hN, paragraphes numérotés -> ul ou ol selon numFmt, passages gras,
// italique, souligné, exposant, indice, sauts de ligne, tableaux (ligne tblHeader -> th), paragraphes vides ignorés, en-têtes et pieds de page ignorés.
// Ne prouve PAS l'ouverture dans Microsoft Word ni dans le vrai mammoth : il vérifie la cohérence du XML produit.
(function (g) {
  const unesc = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
  const html = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  function parse(xml) {
    const root = { name: "#", attrs: {}, kids: [] }, st = [root];
    xml = xml.replace(/<\?[\s\S]*?\?>/g, "");
    const re = /<(\/?)([\w:.-]+)((?:\s+[\w:.-]+="[^"]*")*)\s*(\/?)>|([^<]+)/g;
    for (let m; (m = re.exec(xml));) {
      if (m[5] !== undefined) { st[st.length - 1].kids.push(unesc(m[5])); continue; }
      if (m[1]) { st.pop(); continue; }
      const attrs = {};
      for (const a of m[3].matchAll(/([\w:.-]+)="([^"]*)"/g)) attrs[a[1]] = unesc(a[2]);
      const n = { name: m[2], attrs, kids: [] };
      st[st.length - 1].kids.push(n);
      if (!m[4]) st.push(n);
    }
    return root;
  }
  const kids = (n, name) => n.kids.filter((k) => typeof k !== "string" && k.name === name);
  const first = (n, name) => kids(n, name)[0];
  const deep = (n, name, out = []) => { for (const k of n.kids) if (typeof k !== "string") { if (k.name === name) out.push(k); deep(k, name, out); } return out; };
  async function convert(buf) {
    const zip = await g.JSZip.loadAsync(buf);
    const read = async (p) => (zip.file(p) ? parse(await zip.file(p).async("string")) : null);
    const doc = await read("word/document.xml"), styles = await read("word/styles.xml"), numbering = await read("word/numbering.xml");
    if (!doc) throw new Error("document.xml introuvable");
    const styleName = {};
    if (styles) for (const s of deep(styles, "w:style")) { const n = first(s, "w:name"); if (n) styleName[s.attrs["w:styleId"]] = n.attrs["w:val"].toLowerCase(); }
    const fmtOf = (numId, lvl) => {
      if (!numbering) return "decimal";
      const num = deep(numbering, "w:num").find((n) => n.attrs["w:numId"] === numId);
      const abs = num && deep(numbering, "w:abstractNum").find((a) => a.attrs["w:abstractNumId"] === first(num, "w:abstractNumId").attrs["w:val"]);
      const l = abs && kids(abs, "w:lvl").find((x) => x.attrs["w:ilvl"] === String(lvl));
      return l ? first(l, "w:numFmt").attrs["w:val"] : "decimal";
    };
    const runs = (p, bold) => {
      let out = "";
      for (const r of kids(p, "w:r")) {
        const pr = first(r, "w:rPr") || { kids: [] };
        let t = "";
        for (const c of r.kids) { if (typeof c === "string") continue; if (c.name === "w:t") t += html(c.kids.join("")); else if (c.name === "w:br") t += "<br />"; else if (c.name === "w:tab") t += "\t"; }
        if (!t) continue;
        if (first(pr, "w:b") || bold) t = `<strong>${t}</strong>`;
        if (first(pr, "w:i")) t = `<em>${t}</em>`;
        if (first(pr, "w:u")) t = `<u>${t}</u>`;
        const va = first(pr, "w:vertAlign");
        if (va) t = va.attrs["w:val"] === "superscript" ? `<sup>${t}</sup>` : `<sub>${t}</sub>`;
        out += t;
      }
      return out;
    };
    const para = (p, bold) => {
      const inner = runs(p, bold);
      if (!inner.replace(/<[^>]+>/g, "").trim()) return null;
      const ppr = first(p, "w:pPr") || { kids: [] }, ps = first(ppr, "w:pStyle"), np = first(ppr, "w:numPr");
      const name = ps ? styleName[ps.attrs["w:val"]] : "";
      const h = /^heading (\d)$/.exec(name || "");
      if (np) return { li: inner, fmt: fmtOf(first(np, "w:numId").attrs["w:val"], first(np, "w:ilvl").attrs["w:val"]) };
      return { html: h ? `<h${h[1]}>${inner}</h${h[1]}>` : `<p>${inner}</p>` };
    };
    const blocks = (container, bold) => {
      let out = "", list = null;
      const close = () => { if (list) { out += `<${list.tag}>${list.items.join("")}</${list.tag}>`; list = null; } };
      for (const n of container.kids) {
        if (typeof n === "string") continue;
        if (n.name === "w:p") {
          const r = para(n, bold);
          if (!r) continue;
          if (r.li !== undefined) { const tag = r.fmt === "bullet" ? "ul" : "ol"; if (list && list.tag !== tag) close(); list = list || { tag, items: [] }; list.items.push(`<li>${r.li}</li>`); }
          else { close(); out += r.html; }
        } else if (n.name === "w:tbl") {
          close();
          out += "<table>" + kids(n, "w:tr").map((tr) => {
            const head = !!first(first(tr, "w:trPr") || { kids: [] }, "w:tblHeader");
            return "<tr>" + kids(tr, "w:tc").map((tc) => `<${head ? "th" : "td"}>${blocks(tc, head)}</${head ? "th" : "td"}>`).join("") + "</tr>";
          }).join("") + "</table>";
        }
      }
      close();
      return out;
    };
    return blocks(first(doc.kids.find((k) => typeof k !== "string"), "w:body"), false);
  }
  g.mammoth = { async convertToHtml(o) { return { value: await convert(o.arrayBuffer), messages: [] }; } };
})(typeof window !== "undefined" ? window : globalThis);
