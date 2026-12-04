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
  { ...base, id: "d", lang: "lt", kind: "phrase", text: "važiuoti\nvažiuo{{1:k}}\nvažiuo{{1:kime}}\nvažiuo{{1:kite}}", translation: "ехать\nезжай\nедемте\nезжайте", tags: ["глаголы"], one_way: true, note: "повелит.\nнаклонение" },
].map(i => ({ ...i, text_norm: i.text.toLowerCase(), translation_norm: i.translation.toLowerCase() }));
const patches = [];
const files = [];
(async () => {
  const dom = new JSDOM(`<body class="admin"><main id="app"></main></body>`, { runScripts: "outside-only", url: "https://x.test/admin.html" });
  const w = dom.window;
  w.alert = () => {};
  w.HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  w.HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); this.dispatchEvent(new w.Event("close")); };
  w.URL.createObjectURL = b => { const id = "blob:" + files.length; files.push({ blob: b }); return id; };
  w.HTMLAnchorElement.prototype.click = function () { files.find((f, i) => "blob:" + i === this.getAttribute("href")).name = this.getAttribute("download"); };
  w.api = { session: async () => ({}), isOwner: async () => true, items: async () => items, updateItem: async (id, patch) => { patches.push({ id, patch }); return {}; }, insertItems: async rows => { patches.push({ insert: rows }); return []; }, settings: async () => ({ last_export_at: new Date().toISOString() }) };
  w.LINGO_CONFIG = { supabaseUrl: "https://x.test" };
  const headCalls = []; w.fetch = async (u, o) => { headCalls.push(u); return { ok: false }; };   // файлов нет ни у одной → всё «недостающее»
  for (const s of ["strings.js", "core/audio.js", "core/markup.js", "core/normalize.js", "core/answers.js", "core/import.js"]) w.eval(read(s));
  w.eval(read("admin.js"));
  await tick(); await tick();
  const $ = q => [...w.document.querySelectorAll(q)];
  const btn = t => $("button").find(b => b.textContent.startsWith(t));
  const ok = (cond, label) => { console.log((cond ? "OK   " : "FAIL ") + label); if (!cond) process.exitCode = 1; };
  const text = async () => { const f = files[files.length - 1]; return { name: f.name, csv: await f.blob.text() }; };

  const tagSel = $("select").find(s => [...s.options].some(o => o.textContent === "Любой тег"));
  ok(tagSel && [...tagSel.options].map(o => o.value).join(",") === ",глаголы,занятие 1,занятие 2", "список тегов собран и отсортирован");
  tagSel.value = "занятие 1"; tagSel.dispatchEvent(new w.Event("change")); await tick();
  ok(/Показано 2 · всего 4 во всех языках/.test(w.document.body.textContent), "фильтр по тегу: «Показано 2 · всего 4 во всех языках»");
  ok(!btn("Экспорт выбранных") && !btn("Удалить"), "массовые действия скрыты, пока ничего не выбрано");
  const head = () => $("thead input[type=checkbox]")[0];
  head().checked = true; head().dispatchEvent(new w.Event("change")); await tick();
  ok(/Выбрано: 2/.test(w.document.body.textContent) && head().checked && !head().indeterminate, "чекбокс в заголовке выбирает все показанные");
  btn("Экспорт выбранных").click(); await tick();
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
  const langSel = $("select").find(s => [...s.options].some(o => o.textContent === "Lietuvių"));
  ok([...langSel.options].map(o => o.value).join(",") === ",en,lt", "язык: «Все языки», en, lt");
  ok(!$("thead th").some(t => t.textContent === "Яз."), "колонка «Яз.» скрыта при выбранном языке");
  langSel.value = "lt"; langSel.dispatchEvent(new w.Event("change")); await tick();
  const boxes = $("tbody input[type=checkbox]");
  boxes[0].checked = true; boxes[0].dispatchEvent(new w.Event("change")); await tick();
  ok(/Выбрано: 1/.test(w.document.body.textContent) && !!btn("Экспорт выбранных") && head().indeterminate === true, "выбор строки открывает панель «Выбрано: 1»; чекбокс заголовка в промежуточном состоянии");
  btn("Экспорт выбранных").click(); await tick();
  f = await text();
  const r2 = parse(f.csv);
  ok(r2.length === 1 && r2[0].text === "Labas rytas" && r2[0].note === 'говорят "до обеда"', "выгружена только выбранная строка, кавычки целы");
  ok(f.name.startsWith("lingo-lt-"), "имя по языку: " + f.name);

  // список: многострочный text → «строка1 / строка2 …» без разметки
  const cells = $("tbody tr").map(tr => tr.children[1].textContent);
  ok(cells[1] === "važiuoti / važiuok / važiuokime / važiuokite", "список: многострочный text в одну строку без разметки: " + cells[1]);
  ok($("tbody tr")[1].children[2].textContent === "ехать / езжай / едемте / езжайте", "список: перевод тоже в одну строку");

  // выгрузка парадигмы читается импортом обратно с one_way, переносами и разметкой
  const dsel = $("tbody input[type=checkbox]"); dsel.forEach(b => { b.checked = false; b.dispatchEvent(new w.Event("change")); });
  await tick();
  const b4 = $("tbody input[type=checkbox]")[1]; b4.checked = true; b4.dispatchEvent(new w.Event("change")); await tick();
  btn("Экспорт выбранных").click(); await tick();
  f = await text();
  ok(/^lang,.*,tags,one_way\n/.test(f.csv) && /,yes\n$/.test(f.csv), "CSV: столбец one_way, yes у парадигмы");
  const [it4] = parse(f.csv);
  ok(it4.one_way === true && it4.text === items[3].text && it4.translation === items[3].translation && it4.note === "повелит.\nнаклонение", "парадигма: one_way, переносы и разметка переживают экспорт → импорт");

  // диалог правки: textarea, флажок, живой предпросмотр с цветами
  $("tbody tr")[1].click(); await tick();
  const dlg = w.document.querySelector("dialog");
  const tas = [...dlg.querySelectorAll("textarea")];
  ok(tas[0].rows === 4 && tas[1].rows === 4 && tas[0].value === items[3].text && tas[1].value === items[3].translation, "text и translation — textarea rows=4 с переносами");
  const cb = [...dlg.querySelectorAll("input[type=checkbox]")][0];
  ok(cb && cb.checked && /Только в одну сторону/.test(cb.parentNode.textContent), "флажок «Только в одну сторону» отмечен");
  const pv = dlg.querySelector(".preview");
  ok([...pv.querySelectorAll("span")].map(x => x.className).join() === "hl1,hl1,hl1", "предпросмотр: цветные спаны");
  ok(/\{\{1:k\}\}/.test(dlg.textContent), "подсказка про разметку {{1:k}}");
  tas[0].value = "x{{2:y}}z{{9:w}}"; tas[0].dispatchEvent(new w.Event("input"));
  ok(pv.querySelector("span.hl2") && pv.textContent.includes("{{9:w}}") && /от 1 до 3/.test(pv.textContent), "предпросмотр обновляется при вводе; N вне 1..3 — текст и предупреждение");
  tas[0].value = "važiuoti\nvažiuo{{1:k}}"; tas[0].dispatchEvent(new w.Event("input"));
  tas[1].value = "ехать\nезжай{{2:!}}"; 
  [...dlg.querySelectorAll("button")].find(b => b.textContent === "Сохранить").click(); await tick(); await tick();
  const sv = patches.find(p => p.id === "d");
  ok(sv && sv.patch.one_way === true && sv.patch.translation === "ехать\nезжай!" && sv.patch.text === "važiuoti\nvažiuo{{1:k}}", "сохранение: one_way=true, разметка вырезана из перевода");

  // обычная единица: one_way в запрос не попадает вовсе
  langSel.value = "en"; langSel.dispatchEvent(new w.Event("change")); await tick();
  $("tbody tr")[0].click(); await tick();
  const dlg2 = w.document.querySelector("dialog");
  [...dlg2.querySelectorAll("button")].find(b => b.textContent === "Сохранить").click(); await tick(); await tick();
  const sv2 = patches.find(p => p.id === "a");
  ok(sv2 && !("one_way" in sv2.patch), "обычная единица: one_way в update не отправляется");

  // удаление: из диалога, только после подтверждения
  const deleted = []; let answer = false, asked = "";
  w.api.deleteItems = async ids => { deleted.push(...ids); };
  w.confirm = m => { asked = m; return answer; };
  langSel.value = "lt"; langSel.dispatchEvent(new w.Event("change")); await tick();
  $("tbody tr")[0].click(); await tick();
  const del = () => [...w.document.querySelectorAll("dialog button")].find(b => b.textContent.startsWith("Удалить"));
  del().click(); await tick();
  ok(deleted.length === 0 && /навсегда/.test(asked) && /Labas rytas/.test(asked) && w.document.querySelector("dialog"), "отказ в подтверждении: ничего не удалено, диалог открыт");
  answer = true; del().click(); await tick(); await tick();
  ok(deleted.join() === "c" && !w.document.querySelector("dialog"), "подтверждение: удалена нужная единица, диалог закрыт");
  // массовое удаление выбранных
  $("tbody input[type=checkbox]").forEach(b => { b.checked = false; b.dispatchEvent(new w.Event("change")); }); await tick();
  ok(!btn("Удалить"), "«Удалить…» скрыта без выбора");
  langSel.value = "en"; langSel.dispatchEvent(new w.Event("change")); await tick();
  const bx = $("tbody input[type=checkbox]"); bx[0].checked = true; bx[0].dispatchEvent(new w.Event("change")); await tick();
  btn("Удалить…").click(); await tick(); await tick();
  ok(deleted.join() === "c,a", "массовое удаление выбранных после подтверждения");
  // импорт с группой: название уходит тегом во все строки (и сливается с тегами из CSV без дублей)
  $("nav button, .tabs button, button").find(b => b.textContent === "Импорт").click(); await tick();
  const grp = $("input").find(i => i.placeholder === "Тег");
  ok(!!grp && /^импорт \d\d\.\d\d \d\d:\d\d$/.test(grp.value), "поле «Тег»: по умолчанию дата и время (" + (grp && grp.value) + ")");
  grp.value = "правило, A"; patches.length = 0;
  $("textarea")[0].value = "lang,kind,text,translation,tags\nen,word,owl,сова,занятие 9\nen,word,fox,лиса,";
  btn("Проверить").click(); await tick(); btn("Импортировать").click(); await tick(); await tick();
  const ins = patches.find(x => x.insert);
  ok(ins && ins.insert.length === 2 && ins.insert.every(r => r.tags.includes("правило A")) && ins.insert[0].tags.includes("занятие 9"), "импорт: тег добавлен ко всем строкам, запятая заменена, свой тег сохранён");

  // ---- UX-ревью: «false», кнопки, чипы, сортировка, drag-and-drop, настройки
  const txt = () => w.document.body.textContent;
  const tabBtn = t => $(".seg button").find(b => b.textContent.startsWith(t));
  const primaries = () => $("button.btn").filter(b => !b.classList.contains("sec") && !b.classList.contains("danger") && !b.closest("dialog"));
  for (const t of ["Единицы", "Импорт", "Экспорт", "Настройки"]) {
    tabBtn(t).click(); await tick(); await tick();
    ok(!/(^|\s)(false|null|undefined)(\s|$)/.test([...w.document.querySelectorAll("main > *")].map(n => n.textContent).join(" ")) && w.document.querySelector("main").firstElementChild.className === "bar", `«${t}»: строки «false» нет`);
    ok(primaries().length <= 1, `«${t}»: основных кнопок ${primaries().length} (≤1)`);
  }
  tabBtn("Экспорт").click(); await tick();
  ok(!!tabBtn("Экспорт").querySelector(".dot") === false, "экспорт сегодня: точки на вкладке нет");
  tabBtn("Единицы").click(); await tick();
  const sel2 = $("select").find(s => [...s.options].some(o => o.textContent === "Все языки"));
  sel2.value = ""; sel2.dispatchEvent(new w.Event("change")); await tick();
  ok($("thead th").some(t => t.textContent === "Яз."), "«Все языки»: колонка «Яз.» показана");
  const chipHard = $("button.chip").find(b => b.textContent === "Трудные");
  ok(chipHard && chipHard.getAttribute("aria-pressed") === "false", "«Трудные» — чип");
  $("button.chip").find(b => b.textContent === "Без мнемоники").click(); await tick();
  ok(/Показано 3 · всего 4/.test(txt()) && $("button.chip").find(b => b.textContent === "Без мнемоники").classList.contains("on"), "чип «Без мнемоники» переключается и фильтрует");
  $("button.chip").find(b => b.textContent === "Без мнемоники").click(); await tick();
  const first = () => $("tbody tr").map(tr => tr.children[1].textContent);
  const th = t => $("thead th").find(x => x.textContent.startsWith(t));
  th("Текст").click(); await tick();
  const asc = first(); th("Текст").click(); await tick(); const desc = first();
  ok(asc.length > 1 && asc.join() === desc.slice().reverse().join() && asc.join() !== desc.join(), "сортировка по тексту меняет направление");
  ok(/(слово|фраза|выражение)/.test(txt()) && !/\bactive\b|\bdraft\b|\barchived\b|\bword\b/.test($("tbody").map(t => t.textContent).join(" ")), "виды и статусы по-русски");
  // drag-and-drop файла на textarea
  tabBtn("Импорт").click(); await tick();
  const zone = w.document.querySelector(".dropzone");
  const mkDrop = type => { const e = new w.Event(type, { bubbles: true, cancelable: true }); e.dataTransfer = { types: ["Files"], files: [{ name: "x.csv", text: async () => "lang,kind,text,translation\nen,word,owl,сова" }] }; return e; };
  zone.dispatchEvent(mkDrop("dragenter")); ok(zone.classList.contains("over"), "файл над зоной: подсветка");
  zone.dispatchEvent(mkDrop("drop")); await tick(); await tick();
  ok(!zone.classList.contains("over") && w.document.querySelector("textarea").value.includes("owl") && /x\.csv/.test(txt()), "drop: файл прочитан в textarea, имя показано");
  ok(!btn("Скопировать запрос для чата") && !!btn("Скопировать пример CSV") && !!btn("Выбрать файл") && !$("input[type=file]").some(i => !i.hidden), "кнопки импорта: запроса для чата нет, «Выбрать файл» вместо нативного");
  btn("Проверить").click(); await tick();
  ok(/Новых: 1 · дубликатов \(уже есть, пропущены\): 0 · ошибок: 0/.test(txt()), "предпросмотр: новые, дубликаты, ошибки");
  $("textarea")[0].value = "lang,kind,text,translation\nen,word,cat,кошка\nxx,word,bad,плохо"; $("textarea")[0].dispatchEvent(new w.Event("input"));
  btn("Проверить").click(); await tick();
  ok(/дубликатов \(уже есть, пропущены\): 1 · ошибок: 1/.test(txt()) && /строка 3/.test(txt()) || /строка \d/.test(txt()), "предпросмотр: дубликат существующей единицы и ошибка с номером строки");
  // настройки: сохранить неактивна, предупреждение при уходе, тост
  tabBtn("Настройки").click(); await tick();
  const saves = () => btn("Сохранить");
  ok(saves().disabled, "«Сохранить» неактивна без изменений");
  await tick(); await tick();
  const ttsB = $("button").find(b => b.textContent.startsWith("Озвучить недостающее"));
  ok(ttsB && ttsB.classList.contains("sec") && /\(3 · ~\d+ символов\)/.test(ttsB.textContent), "«Озвучить недостающее» — вторичная, с числом единиц и символов: " + (ttsB && ttsB.textContent));
  const nums = $("input[type=number]");
  ok(nums.length === 5 && nums.every(n => n.style.width === "120px") && /в день/.test(txt()) && /карточек/.test(txt()), "числовые поля 120px с подписью единиц");
  ok($("select").some(s => s.options.length > 1 && [...s.options].some(o => o.value === "Europe/Vilnius")), "часовой пояс — select с зонами");
  ok(/Не давать новые, если к повторению больше/.test(txt()) && /провалов выученной карточки/.test(txt()) && !/Потолок повторов/.test(txt()), "подписи полей нагрузки и «трудной»");
  nums[0].value = "4"; nums[0].dispatchEvent(new w.Event("input", { bubbles: true })); await tick();
  ok(!saves().disabled, "после правки «Сохранить» активна");
  let asked2 = 0; w.confirm = () => { asked2++; return false; };
  tabBtn("Импорт").click(); await tick();
  ok(asked2 === 1 && tabBtn("Настройки").classList.contains("on"), "уход с несохранённых настроек: предупреждение, остаёмся");
  w.api.saveSettings = async p => { savedPatch = p; return { ...p }; }; var savedPatch;
  saves().click(); await tick(); await tick();
  ok(savedPatch && savedPatch.new_per_day_en === 4 && savedPatch.new_block_threshold === 70 && !("max_reviews_per_day" in savedPatch) && saves().disabled && /Сохранено/.test(txt()), "сохранение: тост «Сохранено», кнопка снова неактивна");
})().catch(e => { console.error("ОШИБКА", e); process.exit(1); });
