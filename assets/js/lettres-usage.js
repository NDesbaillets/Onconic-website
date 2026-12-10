// Lettres d'assurance (étape 6b) : favoris, lettres récentes et signalement d'un problème (page de consultation), boîte de saisie d'une note
// (aussi utilisée par la page de gestion). Aucune donnée saisie n'est gardée dans le navigateur ; tout est construit avec textContent.
// Migration absente ou erreur à la lecture : l'étoile, la section « Mes lettres » et le signalement restent masqués, sans message.
(function () {
  const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
  const MAX = 500;

  // Boîte de saisie d'une note (signalement, note de traitement). o : { title, label, warn, min, required, submitLabel, submit(text) -> message d'erreur ou null }.
  // Résout vrai si le texte a été envoyé. Le texte n'est conservé nulle part (champ vidé à la fermeture).
  function noteDialog(o) {
    return new Promise((resolve) => {
      const opener = document.activeElement;
      const d = el("dialog", "oc-dialog lu-dialog");
      d.setAttribute("aria-labelledby", "lu-title");
      const box = el("div", "oc-dialog-box");
      const h = el("h2", "", o.title); h.id = "lu-title";
      const form = el("form", "lu-form");
      form.setAttribute("autocomplete", "off");
      const lab = el("label", null, o.label);
      const ta = el("textarea"); ta.rows = 5; ta.maxLength = MAX; ta.setAttribute("autocomplete", "off"); ta.setAttribute("autocapitalize", "off");
      lab.append(ta);
      const count = el("p", "lu-count", `0 / ${MAX}`); count.setAttribute("aria-live", "polite");
      const msg = el("p", "form-msg"); msg.setAttribute("role", "status"); msg.setAttribute("aria-live", "polite");
      form.append(lab, count);
      const cancel = el("button", "btn btn-outline", "Annuler"); cancel.type = "button";
      const send = el("button", "btn", o.submitLabel || "Envoyer"); send.type = "button";
      const refresh = () => { count.textContent = `${ta.value.length} / ${MAX}`; send.disabled = o.required && ta.value.trim().length < (o.min || 1); };
      ta.addEventListener("input", refresh);
      cancel.addEventListener("click", () => d.close("cancel"));
      send.addEventListener("click", async () => {
        send.disabled = cancel.disabled = true; msg.className = "form-msg"; msg.textContent = "";
        let err = null;
        try { err = await o.submit(ta.value.trim()); } catch { err = "Envoi impossible."; }
        cancel.disabled = false; refresh();
        if (err) { msg.className = "form-msg error"; msg.textContent = err; ta.focus(); } else d.close("ok");
      });
      const actions = el("div", "oc-dialog-actions"); actions.append(cancel, send);
      box.append(h);
      if (o.warn) box.append(el("p", "lu-warn", o.warn));
      box.append(form, msg, actions);
      d.append(box);
      d.addEventListener("keydown", (e) => {
        if (e.key === "Escape") { e.stopPropagation(); return; }
        if (e.key !== "Tab") return;
        const f = [...d.querySelectorAll("textarea, button")].filter((x) => !x.disabled);
        const edge = e.shiftKey ? f[0] : f[f.length - 1];
        if (document.activeElement === edge) { e.preventDefault(); (e.shiftKey ? f[f.length - 1] : f[0]).focus(); }
      });
      d.addEventListener("close", () => {
        const sent = d.returnValue === "ok";
        ta.value = "";
        d.remove();
        if (opener && opener.isConnected && typeof opener.focus === "function") opener.focus();
        resolve(sent);
      });
      document.body.append(d);
      refresh();
      d.showModal();
      ta.focus();
    });
  }

  // Page de consultation. o : { sb, uid, changed() (favoris ou récentes modifiés), say(texte) (message discret) }
  function create(o) {
    const { sb } = o;
    const u = { on: false, favs: new Set(), recents: [] };
    const lastTouch = new Map();   // anti-rafale : un appel par lettre et par minute

    async function load() {
      try {
        const [f, r] = await Promise.all([
          sb.from("letter_favorites").select("letter_id").order("created_at", { ascending: false }),
          sb.from("letter_recents").select("letter_id").order("last_at", { ascending: false }).order("letter_id").limit(8)]);
        if (f.error || r.error || !f.data || !r.data) return (u.on = false);
        u.favs = new Set(f.data.map((x) => Number(x.letter_id)));
        u.recents = r.data.map((x) => Number(x.letter_id));
        return (u.on = true);
      } catch { return (u.on = false); }
    }

    const paint = (b) => {
      const on = u.favs.has(Number(b.dataset.star));
      b.setAttribute("aria-pressed", String(on));
      b.setAttribute("aria-label", on ? "Retirer des favoris" : "Ajouter aux favoris");
      b.textContent = on ? "★" : "☆";
    };
    const paintAll = () => document.querySelectorAll("[data-star]").forEach(paint);

    async function toggle(r) {
      const was = u.favs.has(r.id);
      if (was) u.favs.delete(r.id); else u.favs.add(r.id);
      paintAll(); o.changed();   // mise à jour optimiste
      let error;
      try {
        ({ error } = was ? await sb.from("letter_favorites").delete().eq("letter_id", r.id) : await sb.from("letter_favorites").insert({ user_id: o.uid, letter_id: r.id }));
      } catch { error = true; }
      if (error) {
        if (was) u.favs.add(r.id); else u.favs.delete(r.id);
        paintAll(); o.changed();
        o.say("Le favori n'a pas pu être enregistré.");
      }
    }

    function star(r) {
      if (!u.on) return null;
      const b = el("button", "lt-star"); b.type = "button"; b.dataset.star = String(r.id);
      paint(b);
      // Dans un résumé de carte : le clic ne doit pas ouvrir ni fermer la carte
      b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); toggle(r); });
      return b;
    }

    // Lettre ouverte, copiée ou téléchargée : appel silencieux, jamais d'erreur visible
    function touch(r) {
      if (!u.on) return;
      const now = Date.now();
      if (now - (lastTouch.get(r.id) || 0) < 60000) return;
      lastTouch.set(r.id, now);
      try {
        Promise.resolve(sb.rpc("letters_touch", { p_letter_id: r.id })).then(({ error }) => {
          if (error) return;
          u.recents = [r.id, ...u.recents.filter((x) => x !== r.id)].slice(0, 8);
          o.changed();
        }).catch(() => {});
      } catch { /* silencieux */ }
    }

    // Signalement d'un problème : bouton et état de ses propres signalements sur cette lettre (masqué tant que la lecture n'a pas réussi)
    function reportBox(r) {
      if (!u.on) return null;
      const box = el("div", "lt-report"); box.hidden = true;
      const btn = el("button", "btn btn-outline ug-copy", "Signaler un problème"); btn.type = "button";
      const state = el("p", "muted lt-report-state"); state.setAttribute("role", "status"); state.setAttribute("aria-live", "polite");
      box.append(btn, state);
      async function mine(thanks) {
        let res;
        try { res = await sb.rpc("letters_report_mine", { p_letter_id: r.id }); } catch { return; }
        if (res.error || !Array.isArray(res.data)) return;
        box.hidden = false;
        const open = res.data.filter((x) => !x.handled_at).length;
        const done = res.data.find((x) => x.handled_at);
        const lines = [];
        if (thanks) lines.push("Merci, l'équipe a été prévenue.");
        if (open) lines.push(`Vous avez ${open} signalement${open > 1 ? "s" : ""} ouvert${open > 1 ? "s" : ""} sur cette lettre.`);
        if (done) lines.push("Signalement traité" + (done.handled_note ? " : " + done.handled_note : "."));
        state.replaceChildren(...lines.flatMap((t, i) => (i ? [document.createElement("br"), t] : [t])));
      }
      btn.addEventListener("click", async () => {
        const sent = await noteDialog({
          title: "Signaler un problème", label: "Décrivez le problème (firme, posologie, texte périmé…)", warn: "Ne saisissez aucune donnée patient.",
          required: true, min: 3,
          submit: async (text) => {
            const { error } = await sb.rpc("letters_report", { p_letter_id: r.id, p_reason: text });
            if (!error) return null;
            return error.code === "54000" || error.code === "22023" ? error.message : "Envoi impossible pour le moment.";
          }
        });
        if (sent) mine(true);
      });
      mine(false);
      return box;
    }

    return { load, star, touch, reportBox, favs: () => u.favs, recents: () => u.recents, on: () => u.on };
  }

  window.LettersUsage = { create, noteDialog, MAX };
})();
