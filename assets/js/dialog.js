// Dialogues de confirmation et d'information communs (remplacent confirm() et alert() natifs).
// Usage : if (!(await OnconicDialog.confirm("Supprimer ?", { confirmLabel: "Supprimer", danger: true }))) return;
(function () {
  let queue = Promise.resolve();
  let seq = 0;

  function show(kind, message, opts) {
    opts = opts || {};
    // Repli : Safari avant 15.4 n'a pas <dialog>. Seul endroit du dépôt où confirm/alert natifs subsistent.
    if (typeof window.HTMLDialogElement === "undefined") {
      if (kind === "confirm") return Promise.resolve(window.confirm(message));
      window.alert(message);
      return Promise.resolve();
    }
    const run = () => new Promise((resolve) => {
      const id = "oc-dialog-" + (++seq);
      const opener = document.activeElement;
      const d = document.createElement("dialog");
      d.className = "oc-dialog";
      d.setAttribute("aria-labelledby", id + "-t");
      d.setAttribute("aria-describedby", id + "-m");
      const box = document.createElement("div");
      box.className = "oc-dialog-box";
      const h = document.createElement("h2");
      h.id = id + "-t";
      h.textContent = opts.title || (kind === "confirm" ? "Confirmer" : "Information");
      const p = document.createElement("p");
      p.id = id + "-m";
      p.textContent = String(message);
      const row = document.createElement("div");
      row.className = "oc-dialog-actions";
      const mk = (label, cls, value) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = cls;
        b.textContent = label;
        b.addEventListener("click", () => d.close(value));
        return b;
      };
      let first;
      if (kind === "confirm") {
        const cancel = mk(opts.cancelLabel || "Annuler", "btn btn-outline", "cancel");
        const ok = mk(opts.confirmLabel || "Confirmer", "btn" + (opts.danger ? " lt-danger" : ""), "ok");
        row.append(cancel, ok);
        first = opts.danger ? cancel : ok;
      } else {
        first = mk("OK", "btn", "ok");
        row.append(first);
      }
      box.append(h, p, row);
      d.append(box);
      // Clic sur le fond : la cible est le dialogue lui-même (le contenu est dans .oc-dialog-box).
      // Fermeture seulement si l'appui et le relâchement ont eu lieu sur le fond (pas après une sélection de texte).
      let downOnBackdrop = false;
      d.addEventListener("mousedown", (e) => { downOnBackdrop = e.target === d; });
      d.addEventListener("click", (e) => { if (e.target === d && downOnBackdrop) d.close("cancel"); downOnBackdrop = false; });
      // Piège à focus : le dialogue modal laisse sinon Tab sortir vers l'interface du navigateur.
      d.addEventListener("keydown", (e) => {
        // Échap ferme le dialogue (comportement natif) sans atteindre les écouteurs de la page (panneaux, menus).
        if (e.key === "Escape") { e.stopPropagation(); return; }
        if (e.key !== "Tab") return;
        const bs = d.querySelectorAll("button");
        const edge = e.shiftKey ? bs[0] : bs[bs.length - 1];
        if (document.activeElement === edge) { e.preventDefault(); (e.shiftKey ? bs[bs.length - 1] : bs[0]).focus(); }
      });
      d.addEventListener("close", () => {
        const ok = d.returnValue === "ok";
        d.remove();
        if (opener && opener.isConnected && typeof opener.focus === "function") opener.focus();
        resolve(kind === "confirm" ? ok : undefined);
      });
      document.body.append(d);
      d.showModal();
      first.focus();
    });
    const r = queue.then(run);
    queue = r.catch(() => {});
    return r;
  }

  window.OnconicDialog = {
    confirm: (message, opts) => show("confirm", message, opts),
    alert: (message, opts) => show("alert", message, opts),
  };
})();
