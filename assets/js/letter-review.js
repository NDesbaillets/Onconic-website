// Lettres d'assurance : statuts et dates de révision (étape 5b). Fonctions pures, sans DOM : libellés des statuts, date du jour à Zurich,
// ajout de mois en fin de mois (31.08 + 6 mois = 28.02), date JJ.MM.AAAA, état d'une échéance. Utilisées par la page de gestion,
// le panneau d'une lettre et les lots. Les dates sont des chaînes AAAA-MM-JJ (jamais de fuseau).
(function (root) {
  // [code, libellé, icône] : l'icône accompagne toujours le texte (la couleur seule ne porte pas l'information)
  const STATUS = [["active", "Active", "●"], ["draft", "Brouillon", "✎"], ["archived", "Archivée", "▣"]];
  const STATUS_LABEL = Object.fromEntries(STATUS.map(([v, l]) => [v, l]));
  const REVIEW = [["overdue", "Échue"], ["d30", "Dans 30 jours"], ["d60", "Dans 60 jours"], ["none", "Sans échéance"]];
  const pad = (n) => String(n).padStart(2, "0");

  // Date du jour à Zurich (comme letters_today() côté serveur)
  function todayIso(now) {
    const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Zurich", year: "numeric", month: "2-digit", day: "2-digit" }).format(now || new Date());
    return p;
  }
  const daysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();   // m : 1 à 12
  // iso + n mois, jour ramené à la fin du mois si besoin (même règle que PostgreSQL)
  function addMonths(iso, n) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
    if (!m) return null;
    const total = Number(m[1]) * 12 + (Number(m[2]) - 1) + Number(n);
    const y = Math.floor(total / 12), mo = (total % 12) + 1;
    return `${y}-${pad(mo)}-${pad(Math.min(Number(m[3]), daysIn(y, mo)))}`;
  }
  function addDays(iso, n) {
    const d = new Date(iso + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  const fmtDay = (iso) => (iso ? String(iso).slice(0, 10).split("-").reverse().join(".") : "");
  // overdue : échéance dépassée ; soon : dans 60 jours ou moins ; ok : plus tard ; none : sans échéance
  function reviewState(due, today) {
    if (!due) return "none";
    const t = today || todayIso();
    if (due < t) return "overdue";
    return due <= addDays(t, 60) ? "soon" : "ok";
  }
  // Texte d'une échéance, dit en toutes lettres
  function reviewText(due, today) {
    const s = reviewState(due, today);
    return s === "none" ? "Sans échéance de révision" : s === "overdue" ? `Révision échue depuis le ${fmtDay(due)}` : s === "soon" ? `À réviser avant le ${fmtDay(due)}` : `Révision prévue le ${fmtDay(due)}`;
  }

  root.LetterReview = { STATUS, STATUS_LABEL, REVIEW, todayIso, addMonths, addDays, fmtDay, reviewState, reviewText };
})(this);
