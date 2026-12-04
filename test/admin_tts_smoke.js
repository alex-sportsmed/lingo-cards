// Кнопка «Озвучить недостающее» в админке (вкладка «Настройки»): jsdom, подмена fetch. Запуск: node test/admin_tts_smoke.js
const { JSDOM } = require("jsdom");
const fs = require("fs");
const P = require("path").join(__dirname, "..", "public") + "/";
const read = f => fs.readFileSync(P + f, "utf8");
const tick = (ms = 20) => new Promise(r => setTimeout(r, ms));
const A = require(P + "core/audio.js");
const base = { subtype: null, lemma: null, accepted_answers: [], mnemonic: null, note: null, status: "active", cards: [], tags: [], translation: "x", examples: [] };
const items = [
  { ...base, id: "a", lang: "en", kind: "word", text: "cat", examples: ["The [[cat]] sleeps."] },
  { ...base, id: "b", lang: "en", kind: "word", text: "dog" },
  { ...base, id: "c", lang: "lt", kind: "word", text: "kava" },
  { ...base, id: "d", lang: "en", kind: "word", text: "old", status: "archived" }
];
let failed = false;
const ok = (c, l) => { console.log((c ? "OK   " : "FAIL ") + l); if (!c) failed = true; };
(async () => {
  const dom = new JSDOM(`<body class="admin"><main id="app"></main></body>`, { runScripts: "outside-only", url: "https://x.test/admin.html" });
  const w = dom.window;
  w.alert = () => {};
  const have = new Set([A.path("b", "dog")]);   // dog уже озвучен
  const posts = []; let mode = "ok";
  w.fetch = async (url, init = {}) => {
    url = String(url);
    if (init.method === "HEAD") return { ok: have.has(url.split("/audio/")[1]) };
    if (url === "/api/tts") {
      const b = JSON.parse(init.body); posts.push({ b, auth: init.headers.authorization });
      if (mode === "nokey") return { ok: false, status: 503, json: async () => ({ ok: false, error: "not_configured" }) };
      have.add(A.path(b.item_id, b.text)); return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    throw new Error("неожиданный запрос " + url);
  };
  w.LINGO_CONFIG = { supabaseUrl: "https://x.supabase.co", supabaseKey: "k" };
  w.api = { session: async () => ({}), isOwner: async () => true, items: async () => items, settings: async () => ({}), token: async () => "TOK" };
  for (const s of ["strings.js", "core/audio.js", "core/markup.js", "core/normalize.js", "core/answers.js", "core/import.js"]) w.eval(read(s));
  w.eval(read("admin.js"));
  await tick(); await tick();
  const $ = q => [...w.document.querySelectorAll(q)];
  const btn = t => $("button").find(b => b.textContent.startsWith(t));
  const txt = () => w.document.body.textContent;
  btn("Настройки").click(); await tick(300);
  ok(!!btn("Озвучить недостающее"), "во вкладке «Настройки» есть кнопка «Озвучить недостающее»");
  ok(btn("Озвучить недостающее").textContent === "Озвучить недостающее (2 · ~18 символов)" && btn("Озвучить недостающее").classList.contains("sec"), "подпись: число единиц без аудио и символы, вторичная кнопка (" + btn("Озвучить недостающее").textContent + ")");
  // сначала сервер без ключа: понятное сообщение, недостающее остаётся
  mode = "nokey";
  btn("Озвучить недостающее").click(); await tick(300);
  ok(/не задан ключ Azure/.test(txt()), "ключ не задан на сервере: понятное сообщение");
  mode = "ok"; posts.length = 0;
  btn("Озвучить недостающее").click(); await tick(300);
  const got = posts.map(p => p.b.item_id + ":" + p.b.text).sort().join("|");
  ok(got === "a:The cat sleeps.|a:cat", "озвучиваются только недостающие английские неархивные (cat и его пример), без dog, kava, old (" + got + ")");
  ok(posts.every(p => p.auth === "Bearer TOK"), "запросы идут с токеном владельца");
  ok(/Готово: озвучено 2 из 2/.test(txt()), "итог: озвучено 2 из 2");
  await tick(200);
  ok(btn("Озвучить недостающее").disabled && /всё озвучено/.test(btn("Озвучить недостающее").textContent), "после озвучки: «всё озвучено», кнопка неактивна");
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error("ОШИБКА", e); process.exit(1); });
