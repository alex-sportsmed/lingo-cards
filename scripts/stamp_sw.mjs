// Перед каждым деплоем (wrangler build.command): версия кэша оболочки в public/sw.js = хэш содержимого public/.
// Любое изменение файлов даёт новую версию, поднимать вручную не нужно. Никогда не валит деплой.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

try {
  const dir = new URL("../public/", import.meta.url).pathname;
  const files = [];
  (function walk(d) {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      statSync(p).isDirectory() ? walk(p) : files.push(p);
    }
  })(dir);
  const h = createHash("sha256");
  for (const f of files) {
    const rel = relative(dir, f);
    if (rel === "sw.js") continue;               // сам sw.js в хэш не входит
    h.update(rel + "\0").update(readFileSync(f)).update("\0");
  }
  const ver = h.digest("hex").slice(0, 8);
  const swPath = join(dir, "sw.js");
  const src = readFileSync(swPath, "utf8");
  const out = src.replace(/const CACHE = "lingo-shell-[^"]*";/, `const CACHE = "lingo-shell-${ver}";`);
  if (out === src && !src.includes(ver)) console.warn("stamp_sw: строка CACHE не найдена, версия не изменена");
  else writeFileSync(swPath, out);
  console.log("stamp_sw: lingo-shell-" + ver);
} catch (e) {
  console.warn("stamp_sw: пропущено —", e.message);   // деплой важнее штампа
}
