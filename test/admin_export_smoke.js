// Экспорт набора из админки: фильтр по тегу, выбранные строки, CSV читается импортом обратно.
const { JSDOM } = require("jsdom");
const fs = require("fs");
const P = require("path").join(__dirname, "..", "public") + "/";
const read = f => fs.readFileSync(P + f, "utf8");
const tick = () => new Promise(r => setTimeout(r, 20));
const base = { subtype: null, lemma: null, examples: [], accepted_answers: [], mnemonic: null, note: null, status: "active", cards: [] };
const items = [
  { ...base, id: "a", lang: "en", kind: "word", text: "cat", translation: "кошка", tags: ["занятие 1"], examples: ["The [[cat]] sleeps, quietly."], mnemonic: "кот" },
  { ...base, id: "b", lang: "en", kind: "expression", subtype: "phrasal_verb", lemma: "give up", text: "give up", translation: "бросить", tags: ["занятие 1", "глаголы"], accepted_answers: ["gave up", "given up"] },
  { ...base, id: "c", lang: "lt", kind: "phrase", text: "Labas rytas", translation: "доброе утро", tags: ["занятие 2"], note: 'говорят "до обеда"' },
].map(i => ({ ...i, text_norm: i.text.toLowerCase(), translation_norm: i.translation.toLowerCase() }));
const files = [];
(async () => {
  const dom = new JSDOM(`<body class="admin"><main id="app"></main></body>`, { runScripts: "outside-only", url: "https://x.test/admin.html" });
  const w = dom.window;
  w.alert = () => {};
  w.URL.createObjectURL = b => { const id = "blob:" + files.length; files.push({ blob: b }); return id; };
  w.HTMLAnchorElement.prototype.click = function () { files.find((f, i) => "blob:" + i === this.getAttribute("href")).name = this.getAttribute("download"); };
  w.api = { session: async () => ({}), isOwner: async () => true, items: async () => items, settings: async () => ({ last_export_at: new Date().toISOString() }) };
  for (const s of ["strings.js", "core/normalize.js", "core/import.js"]) w.eval(read(s));
  w.eval(read("admin.js"));
  await tick(); await tick();
  const $ = q => [...w.document.querySelectorAll(q)];
  const btn = t => $("button").find(b => b.textContent.startsWith(t));
  const ok = (cond, label) => { console.log((cond ? "OK   " : "FAIL ") + label); if (!cond) process.exitCode = 1; };
  const text = async () => { const f = files[files.length - 1]; return { name: f.name, csv: await f.blob.text() }; };

  const tagSel = $("select").find(s => [...s.options].some(o => o.textContent === "Любой тег"));
  ok(tagSel && [...tagSel.options].map(o => o.value).join(",") === ",глаголы,занятие 1,занятие 2", "список тегов собран и отсортирован");
  tagSel.value = "занятие 1"; tagSel.dispatchEvent(new w.Event("change")); await tick();
  ok(btn("Экспорт показанных").textContent === "Экспорт показанных (2)", "фильтр по тегу: показано 2");
  btn("Экспорт показанных").click(); await tick();
  let f = await text();
  ok(f.name.startsWith("lingo-занятие_1-") && f.name.endsWith(".csv"), "имя файла по тегу: " + f.name);
  const parse = csv => w.LingoCore.importer.parseInput(csv).map(r => w.LingoCore.importer.validateRow(r).item);
  const rows = parse(f.csv);
  ok(rows.length === 2 && rows[0].text === "cat" && rows[1].text === "give up", "CSV читается импортом обратно");
  ok(rows[0].examples[0] === "The [[cat]] sleeps, quietly." && rows[0].mnemonic === "кот", "запятые и мнемоника сохранены");
  ok(rows[1].accepted_answers.join("|") === "gave up|given up" && rows[1].tags.join("|") === "занятие 1|глаголы", "списки через | сохранены");
  const plan = w.LingoCore.importer.planImport(w.LingoCore.importer.parseInput(f.csv), { keys: [], texts: [] }, { asDrafts: true });
  ok(plan.errors.length === 0 && plan.toInsert.length === 2, "повторный импорт в пустую базу без ошибок");

  tagSel.value = ""; tagSel.dispatchEvent(new w.Event("change")); await tick();
  const boxes = $("tbody input[type=checkbox]");
  boxes[2].checked = true; boxes[2].dispatchEvent(new w.Event("change")); await tick();
  ok(btn("Экспорт выбранных").textContent === "Экспорт выбранных (1)", "выбор строки меняет кнопку");
  btn("Экспорт выбранных").click(); await tick();
  f = await text();
  const r2 = parse(f.csv);
  ok(r2.length === 1 && r2[0].text === "Labas rytas" && r2[0].note === 'говорят "до обеда"', "выгружена только выбранная строка, кавычки целы");
  ok(f.name.startsWith("lingo-set-"), "имя без фильтров: " + f.name);
})().catch(e => { console.error("ОШИБКА", e); process.exit(1); });
