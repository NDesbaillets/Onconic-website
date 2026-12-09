// Lettres d'assurance : historique des lots et annulation d'un lot (page de gestion, étape 4).
// Lecture par letters_batch_list, détail et annulation par letters_batch_undo_preview et letters_batch_undo ; le serveur contrôle les droits
// par clinique, l'interface ne masque que ce qui est inutile. Tout est construit avec createElement et textContent.
(function () {
  const A = window.LettersActions;
  const { el, norm } = A;
  const PAGE = 20;
  const STATUS = { open: "en cours", closed: "terminé", undone: "annulé", partly_undone: "annulé en partie" };
  const STATE = { restorable: "annulable", modified_since: "modifiée depuis, non touchée", already: "déjà annulée" };
  const plur = (n, one, many) => `${n} ${n > 1 ? many : one}`;
  const fmt = (d) => { const x = new Date(d); return `${x.toLocaleDateString("fr-CH")} ${x.toLocaleTimeString("fr-CH", { hour: "2-digit", minute: "2-digit" })}`; };

  // ctx : { sb, my() (null = toutes les cliniques, sinon liste), refresh() (relit la liste des lettres) }
  function create(ctx) {
    const { sb } = ctx;
    const host = document.getElementById("lg-batches-body");
    let page = 0, total = 0;
    const say = el("p", "form-msg"); say.setAttribute("role", "status"); say.setAttribute("aria-live", "polite");
    const wrap = el("div", "lg-wrap lg-batches"); wrap.setAttribute("tabindex", "0"); wrap.setAttribute("role", "region"); wrap.setAttribute("aria-label", "Historique des lots");
    const pager = el("div", "btn-row lg-pager");
    const prev = el("button", "btn btn-outline", "← Précédents"), next = el("button", "btn btn-outline", "Suivants →");
    const info = el("span"); info.setAttribute("role", "status"); info.setAttribute("aria-live", "polite");
    prev.type = next.type = "button";
    prev.addEventListener("click", () => { page = Math.max(0, page - 1); load(); });
    next.addEventListener("click", () => { page += 1; load(); });
    pager.append(prev, info, next);
    host.append(say, wrap, pager);

    // Un administrateur par clinique ne voit le bouton que sur les lots qui touchent ses cliniques ; le serveur contrôle de toute façon
    const mine = (b) => { const my = ctx.my(); return my === null || (b.clinics || []).some((k) => my.some((m) => norm(m) === norm(k))); };
    const setSay = (t, cls) => { say.className = "form-msg" + (cls ? " " + cls : ""); say.textContent = t; };

    async function detail(b, tr) {
      const next = tr.nextElementSibling;
      if (next && next.classList.contains("lg-batch-detail")) return next.remove();
      const row = el("tr", "lg-batch-detail"), td = el("td"), cols = tr.children.length;
      td.colSpan = cols; td.textContent = "Chargement…"; row.append(td);
      tr.after(row);
      const { data, error } = await sb.rpc("letters_batch_undo_preview", { p_batch: b.id });
      if (error) { td.textContent = "Détail indisponible : " + error.message; return; }
      const ul = el("ul", "lt-issues");
      (data.items || []).forEach((x) => ul.append(el("li", null, `${x.title}${x.clinic ? " (" + x.clinic + ")" : ""} : ${STATE[x.state] || x.state}`)));
      const kids = [el("p", null, `${plur(data.restorable, "lettre annulable", "lettres annulables")}, ${plur(data.modified_since, "modifiée depuis", "modifiées depuis")}, ${plur(data.already, "déjà annulée", "déjà annulées")}${data.forbidden ? `, ${plur(data.forbidden, "hors de vos cliniques", "hors de vos cliniques")}` : ""}.`)];
      if ((data.items || []).length) kids.push(ul);
      td.replaceChildren(...kids);
    }

    // Aperçu, confirmation, annulation, rapport
    async function undo(id) {
      const { data: pv, error } = await sb.rpc("letters_batch_undo_preview", { p_batch: id });
      if (error) return OnconicDialog.alert("Annulation impossible : " + error.message, { title: "Action impossible" });
      if (!pv.restorable) return OnconicDialog.alert(`Aucune lettre du lot n° ${id} ne peut être remise dans son état d'avant (${plur(pv.modified_since, "modifiée depuis", "modifiées depuis")}, ${plur(pv.already, "déjà annulée", "déjà annulées")}${pv.forbidden ? `, ${pv.forbidden} hors de vos cliniques` : ""}).`, { title: "Rien à annuler" });
      const n = pv.restorable, m = pv.modified_since;
      const text = `${n === 1 ? "1 lettre sera remise dans son état d'avant" : n + " lettres seront remises dans leur état d'avant"} ; ${m === 1 ? "1 lettre modifiée depuis ne sera pas touchée" : m + " lettres modifiées depuis ne seront pas touchées"}${pv.forbidden ? " ; " + pv.forbidden + " hors de vos cliniques" : ""}. L'historique n'est pas réécrit : l'annulation crée de nouvelles versions.`;
      if (!(await OnconicDialog.confirm(`Annuler le lot n° ${id} (${pv.label}) ? ${text}`, { confirmLabel: "Annuler le lot", danger: true }))) return;
      const { data, error: err } = await sb.rpc("letters_batch_undo", { p_batch: id });
      if (err) return OnconicDialog.alert("Annulation refusée : " + err.message, { title: "Action impossible" });
      const titles = new Map((pv.items || []).map((x) => [x.id, x.title]));
      const parts = [`Lot n° ${id} : ${plur(data.restored, "lettre remise", "lettres remises")} dans leur état d'avant.`];
      if (data.modified_since.length) parts.push(`Non touchées, modifiées depuis : ${data.modified_since.map((x) => titles.get(x) || "lettre " + x).join(" ; ")}.`);
      if (data.failed.length) parts.push(`Non restaurées : ${data.failed.map((x) => titles.get(x) || "lettre " + x).join(" ; ")} (un fichier de même nom existe peut-être déjà).`);
      if (data.forbidden) parts.push(`${plur(data.forbidden, "lettre hors de vos cliniques", "lettres hors de vos cliniques")} non touchée${data.forbidden > 1 ? "s" : ""}.`);
      await ctx.refresh();
      await load();
      setSay(parts.join(" "), data.failed.length ? "error" : "ok");
      await OnconicDialog.alert(parts.join(" "), { title: `Lot n° ${id} annulé` });   // visible même si la section de l'historique est repliée
    }

    function render(rows) {
      const table = el("table", "lg-table");
      table.append(el("caption", "visually-hidden", "Historique des lots : numéro, date, auteur, opération, cliniques, lettres modifiées et ignorées, état"));
      const tr0 = el("tr");
      for (const t of ["N°", "Date", "Auteur", "Opération", "Cliniques", "Modifiées / ignorées", "État", "Actions"]) { const th = el("th", null, t); th.scope = "col"; tr0.append(th); }
      const thead = el("thead"); thead.append(tr0);
      const tbody = el("tbody");
      for (const b of rows) {
        const tr = el("tr");
        tr.dataset.batch = String(b.id);
        const row = th0(b);
        tr.append(row, el("td", null, fmt(b.created_at)), el("td", null, b.author || "système"), el("td", null, b.label),
          el("td", null, (b.clinics || []).join(", ")), el("td", null, `${b.letters_done} / ${b.letters_skipped}`), el("td", null, STATUS[b.status] || b.status));
        const act = el("td", "lg-batch-actions");
        const d = el("button", "btn btn-outline", "Détail");
        d.type = "button"; d.setAttribute("aria-label", `Détail du lot n° ${b.id}`);
        d.addEventListener("click", () => detail(b, tr));
        act.append(d);
        if (b.status !== "undone" && b.letters_done > 0 && mine(b)) {
          const u = el("button", "btn btn-outline lt-danger", "Annuler ce lot");
          u.type = "button"; u.setAttribute("aria-label", `Annuler le lot n° ${b.id}`);
          u.addEventListener("click", async () => { u.disabled = true; try { await undo(b.id); } finally { u.disabled = false; } });
          act.append(u);
        }
        tr.append(act);
        tbody.append(tr);
      }
      table.append(thead, tbody);
      wrap.replaceChildren(table);
    }
    const th0 = (b) => { const th = el("th", null, String(b.id)); th.scope = "row"; return th; };

    async function load() {
      setSay("Chargement…");
      const { data, error } = await sb.rpc("letters_batch_list", { p_limit: PAGE, p_offset: page * PAGE });
      if (error) {
        wrap.replaceChildren(); pager.hidden = true;
        setSay("Historique des lots indisponible : " + (error.code === "PGRST202" || error.message.includes("schema cache") || error.message.includes("does not exist") ? "la migration des lots n'est pas encore appliquée." : error.message), "error");
        return false;
      }
      if (!data.length && page > 0) { page = 0; return load(); }
      total = data.length ? Number(data[0].total) : 0;
      setSay(total ? "" : "Aucun lot pour le moment.");
      render(data);
      wrap.hidden = !total;
      const pages = Math.max(1, Math.ceil(total / PAGE));
      info.textContent = `Page ${page + 1} sur ${pages}`;
      prev.disabled = page === 0; next.disabled = page + 1 >= pages;
      pager.hidden = total <= PAGE;
      return true;
    }
    return { load, undo, reload: load };
  }

  window.LettersLots = { create };
})();
