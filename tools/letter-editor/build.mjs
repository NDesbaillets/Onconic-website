// Compile l'éditeur de lettres : node build.mjs (après npm ci). Sortie : ../../assets/vendor/letter-editor.js
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(here, "../../assets/vendor/letter-editor.js");
mkdirSync(dirname(out), { recursive: true });
await build({
  entryPoints: [resolve(here, "src/entry.js")], outfile: out, bundle: true, minify: true, format: "iife",
  target: ["es2020", "chrome100", "firefox100", "safari15"], legalComments: "none", logLevel: "info"
});
const sum = (f) => createHash("sha256").update(readFileSync(f)).digest("hex") + "  " + f.split("/").slice(-2).join("/");
writeFileSync(resolve(here, "../../assets/vendor/SHA256SUMS"), sum(out) + "\n");
