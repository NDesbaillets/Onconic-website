// Garde-fou : aucun texte sous 12 px (0.75rem) dans les feuilles de style.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const dir = new URL("../../assets/css/", import.meta.url);

test("aucune font-size inférieure à 12 px", () => {
  const trop = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".css"))) {
    const css = readFileSync(new URL(f, dir), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const m of css.matchAll(/font-size\s*:\s*([\d.]+)(px|rem|em)\b/g)) {
      const v = parseFloat(m[1]);
      if (v === 0) continue; // font-size: 0 masque volontairement du texte brut
      const px = m[2] === "px" ? v : v * 16;
      if (px < 12) trop.push(`${f}: ${m[0]}`);
    }
  }
  assert.deepEqual(trop, []);
});
