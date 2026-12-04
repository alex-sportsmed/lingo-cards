const { JSDOM } = require("jsdom");
const fs = require("fs");
const P = require("path").join(__dirname, "..", "public") + "/";
const read = f => fs.readFileSync(P + f, "utf8");
function mk(html, scripts, api) {
  const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://x.test/" });
  const w = dom.window;
  w.crypto.randomUUID = () => require("crypto").randomUUID();
  w.alert = () => {}; w.scrollTo = () => {};
  w.eval(read("strings.js"));
  for (const s of scripts) w.eval(read(s));
  w.api = api;
  return w;
}
// Смахивание карточки: dir = left|down|right|up (оценка 1|2|3|4)
function swipe(win, dir) {
  const card = win.document.querySelector(".card.swipe");
  if (!card) throw new Error("карточка не в режиме смахивания");
  const d = { left: [-500, 0], right: [500, 0], up: [0, -200], down: [0, 200] }[dir];
  const ev = (t, x, y) => { const e = new win.Event(t, { bubbles: true }); e.clientX = x; e.clientY = y; card.dispatchEvent(e); };
  ev("pointerdown", 100, 100); ev("pointermove", 100 + d[0] / 2, 100 + d[1] / 2); ev("pointerup", 100 + d[0], 100 + d[1]);
}
const flushHold = w => w.dispatchEvent(new w.Event("pagehide"));   // оценка пишется через 3 с или при уходе из приложения
const tick = () => new Promise(r => setTimeout(r, 20));
const items = [
  { card_id: "c1", item_id: "i1", direction: "recognize", state: "new", interval_days: 0, ease: 2.5, reps: 0, lapses: 0, is_new: true, lang: "en", kind: "word", subtype: null, text: "cat", translation: "кошка", examples: ["The [[cat]] sleeps."], accepted_answers: [], mnemonic: "кот", note: null },
  { card_id: "c2", item_id: "i2", direction: "produce", state: "review", interval_days: 6, ease: 2.5, reps: 3, lapses: 0, is_new: false, lang: "en", kind: "word", subtype: null, text: "dog", translation: "собака", examples: [], accepted_answers: [], mnemonic: null, note: null },
  { card_id: "c3", item_id: "i3", direction: "recognize", state: "new", interval_days: 0, ease: 2.5, reps: 0, lapses: 0, is_new: true, lang: "lt", kind: "word", subtype: null, text: "kava", translation: "кофе", examples: [], accepted_answers: [], mnemonic: null, note: null },
  { card_id: "c4", item_id: "i4", direction: "recognize", state: "review", interval_days: 3, ease: 2.5, reps: 2, lapses: 0, is_new: false, lang: "en", kind: "expression", subtype: "phrasal_verb", text: "give up", translation: "бросить", examples: ["He will [[give up]] smoking."], accepted_answers: ["gave up"], mnemonic: null, note: null }
];
const pool = ["cat:кошка", "dog:собака", "horse:лошадь", "cow:корова", "give up:бросить"].map((s, i) => ({ id: "i" + i, lang: "en", kind: "word", text: s.split(":")[0], translation: s.split(":")[1] }));
const sent = [];
const api = {
  session: async () => ({}), isOwner: async () => true, flush: async () => 0, pending: () => [], pool: async () => pool, groups: async () => ({ en: [], lt: [] }),
  queue: async () => [...items,...items,...items,...items].map(x => ({ ...x })), signOut: async () => {},
  review: async r => { sent.push(r); return { sent: true }; }
};
function chk(){ const t=W.document.getElementById('app').textContent; if (/null|false|undefined|\[object/.test(t)) { console.log('МУСОР ПОСЛЕ ОТВЕТА:', t); process.exit(1);} }
(async () => {
  const w = globalThis.W = mk(`<main id="app"></main>`, ["core/markup.js", "core/normalize.js", "core/sm2.js", "core/answers.js"], api);
  w.eval(read("app.js").replace('navigator.serviceWorker', 'undefined&&navigator.serviceWorker'));
  await tick(); await tick();
  const seen = new Set(); let guard = 0;
  while (guard++ < 30) {
    const app = w.document.getElementById("app");
    if (app.textContent.includes("На сегодня всё")) break;
    const text = app.textContent; if (/null|false|undefined|\[object/.test(text)) { console.log("МУСОР В ТЕКСТЕ:", text); process.exit(1); }
    const btns = [...app.querySelectorAll("button")].map(b => b.textContent);
    const input = app.querySelector("input");
    const opts = app.querySelectorAll("button.opt");
    let kind = "flip";
    if (opts.length) kind = "choice"; else if (input) kind = app.querySelector(".gap") ? "cloze" : "typed";
    seen.add(kind);
    const click = t => [...app.querySelectorAll("button")].find(b => b.textContent === t).click();
    if (kind === "flip") { app.querySelector(".card").click(); await tick(); chk(); swipe(w, "right"); }
    else if (kind === "choice") { opts[0].click(); await tick(); chk(); swipe(w, "right"); }
    else { const ru = {"собака":"dog","бросить":"give up","кошка":"cat"}; const key = app.querySelector(".note") ? app.querySelector(".note").textContent : app.querySelector(".prompt").textContent; input.value = ru[key] || "zzz"; click("Проверить"); await tick(); chk(); swipe(w, w.document.querySelector(".msg.ok") ? "right" : "left"); }
    await tick(); const t2 = w.document.getElementById('app').textContent; await tick();
  }
  console.log("упражнения увидены:", [...seen].join(","));
  console.log("отметок отправлено:", sent.length, "оценки:", sent.map(r => r.exercise + ":" + r.rating).join(" "));
  console.log("конец очереди:", w.document.getElementById("app").textContent.includes("На сегодня всё"));
  console.log("lt только флип:", sent.filter(r => r.card_id === "c3").every(r => r.exercise === "flip"));
  const bad = sent.filter(r => !r.id || !r.reviewed_at || ![1,2,3,4].includes(r.rating) || typeof r.interval_days !== "number");
  console.log("битых записей:", bad.length);

  // Язык запоминается: восстановление при загрузке, сохранение при выборе, «Все» очищает.
  const langs = [];
  const api2 = { ...api, queue: async l => { langs.push(l); return items.map(x => ({ ...x })); } };
  const w2 = mk(`<main id="app"></main>`, ["core/markup.js", "core/normalize.js", "core/sm2.js", "core/answers.js"], api2);
  w2.localStorage.setItem("lingo.lang", "lt");
  w2.eval(read("app.js").replace('navigator.serviceWorker', 'undefined&&navigator.serviceWorker'));
  await tick(); await tick();
  const seg = t => [...w2.document.querySelectorAll(".seg button")].find(b => b.textContent.startsWith(t));
  console.log("язык восстановлен (lt):", langs[0] === "lt" && seg("Lietuvių").className === "on");
  seg("English").click(); await tick(); await tick();
  console.log("выбор English сохранён:", w2.localStorage.getItem("lingo.lang") === "en" && langs.at(-2) === "en");   // последняя загрузка: сначала выбранный язык, затем соседний (для счётчика)
  console.log("кнопки языков: только English и Lietuvių:", [...w2.document.querySelectorAll(".seg button")].map(b => b.textContent.replace(/ \d+$/, "")).join() === "English,Lietuvių");
  const w5 = mk(`<main id="app"></main>`, ["core/markup.js", "core/normalize.js", "core/sm2.js", "core/answers.js"], { ...api, queue: async l => { langs.push(l); return items.map(x => ({ ...x })); } });
  w5.localStorage.setItem("lingo.lang", "xx");
  w5.eval(read("app.js").replace('navigator.serviceWorker', 'undefined&&navigator.serviceWorker'));
  await tick(); await tick();
  console.log("по умолчанию English (и старое значение сбрасывается):", langs.at(-2) === "en" && [...w5.document.querySelectorAll(".seg button.on")].map(b => b.textContent.replace(/ \d+$/, "")).join() === "English");

  // Парадигма: one_way-карточка с подсветкой, переносами строк и разметкой в translation.
  const paradigm = { card_id: "p1", item_id: "ip1", direction: "recognize", state: "new", interval_days: 0, ease: 2.5, reps: 0, lapses: 0, is_new: true, lang: "lt", kind: "phrase", subtype: null, text: "važiuoti\nvažiuo{{1:k}}\nvažiuo{{1:kime}}\nvažiuo{{2:kite}}", translation: "ехать\nезжай{{3:!}}\nедемте\nезжайте", examples: [], accepted_answers: [], mnemonic: "вожу-ок", note: "повелительное\nнаклонение", one_way: true };
  const plainEn = { ...items[0], card_id: "p2", text: "{{1:big}} <b>cat</b>", one_way: false };   // en с разметкой в text: тоже только флип
  const sent3 = [];
  const api3 = { ...api, queue: async () => [{ ...paradigm }, { ...plainEn }], review: async r => { sent3.push(r); return { sent: true }; } };
  const w3 = mk(`<main id="app"></main>`, ["core/markup.js", "core/normalize.js", "core/sm2.js", "core/answers.js"], api3);
  w3.eval(read("app.js").replace('navigator.serviceWorker', 'undefined&&navigator.serviceWorker'));
  await tick(); await tick();
  const A3 = () => w3.document.getElementById("app");
  const junk = () => /null|false|undefined|\[object/.test(A3().textContent);
  const ok = (c, label) => { console.log((c ? "OK   " : "FAIL ") + label); if (!c) process.exitCode = 1; };
  ok(!seen.has("typed") && !seen.has("cloze"), "ввод и cloze выключены (TYPING=false)");
  let prompt = A3().querySelector(".prompt");
  const spans = [...prompt.querySelectorAll("span")];
  ok(spans.map(x => x.className + ":" + x.textContent).join("|") === "hl1:k|hl1:kime|hl2:kite", "лицевая сторона: цветные спаны hl1/hl2");
  ok(prompt.textContent === "važiuoti\nvažiuok\nvažiuokime\nvažiuokite", "лицевая сторона: переносы сохранены, разметки {{ }} нет");
  ok(/multi/.test(prompt.className), "многострочная карточка получила класс multi");
  ok(!junk() && !/\{\{|\}\}/.test(A3().textContent), "лицевая сторона без null/false/undefined/[object и без {{ }}");
  ok(!A3().querySelector("input") && !A3().querySelector("button.opt"), "флип: ни ввода, ни выбора");
  ok(!!A3().querySelector(".card.tap"), "карточка ждёт касания");
  const before = A3().querySelectorAll(".prompt").length;
  A3().querySelector(".card").click(); await tick();
  const pls = [...A3().querySelectorAll(".prompt .pl")];
  ok(pls.length === 4 && pls.map(x => x.querySelector(".lt").textContent + "/" + x.querySelector(".tr").textContent).join("|") === "važiuoti/ехать|važiuok/езжай!|važiuokime/едемте|važiuokite/езжайте", "оборот: под каждой литовской формой её перевод");
  ok(!pls[1].querySelector(".tr span") && !!pls[2].querySelector(".lt span.hl1"), "подсветка только в литовской строке, в переводе её нет");
  ok(A3().querySelectorAll(".answer").length === 0 && A3().querySelectorAll(".prompt").length === before, "отдельного блока ответа нет, обратной карточки нет");
  const order = [...A3().querySelector(".card").children].map(x => x.className.split(" ")[0]).filter(c => ["note", "mn"].includes(c));
  ok(order.join(",").endsWith("note,mn"), "порядок после форм: заметка, мнемоника (" + order.join(",") + ")");
  ok(!junk(), "оборот без мусора");
  swipe(w3, "right"); await tick(); await tick();
  ok(sent3.length === 0, "оценка уходит в базу не сразу (3 с на «Отменить»)");
  flushHold(w3); await tick();
  ok(sent3.length === 1 && sent3[0].card_id === "p1" && sent3[0].exercise === "flip" && sent3[0].rating === 3, "отметка flip:3 отправлена");
  // вторая — en с разметкой и HTML-подобным текстом: флип, никаких тегов в DOM
  prompt = A3().querySelector(".prompt");
  ok(prompt && prompt.querySelector("span.hl1") && !A3().querySelector("b") && prompt.textContent === "big <b>cat</b>", "HTML из данных не интерпретируется (textContent)");
  ok(!A3().querySelector("input") && !A3().querySelector("button.opt"), "en-карточка с разметкой — только флип");
  A3().querySelector(".card").click(); await tick();
  swipe(w3, "right"); await tick(); await tick(); flushHold(w3); await tick();
  ok(A3().textContent.includes("На сегодня всё") && sent3.length === 2, "очередь закончилась, обратных карточек не появилось");

  // Старый ответ базы (до миграции, без поля one_way): многострочный текст всё равно идёт как парадигма.
  const legacy = { ...paradigm, card_id: "p3" }; delete legacy.one_way;
  const w4 = mk(`<main id="app"></main>`, ["core/markup.js", "core/normalize.js", "core/sm2.js", "core/answers.js"], { ...api, queue: async () => [legacy] });
  w4.eval(read("app.js").replace('navigator.serviceWorker', 'undefined&&navigator.serviceWorker'));
  await tick(); await tick();
  ok(w4.document.querySelectorAll(".prompt span.hl1").length === 2 && !w4.document.querySelector("input"), "без поля one_way (до миграции): многострочный текст — флип с подсветкой");

  // Озвучка только из файлов: Audio с адресом бакета. Нет файла (404) → тишина, кнопка тускнеет; повторно адрес не пробуется.
  const urls = [];
  const mkAud = (queue, failUrls, store) => {
    const w = mk(`<main id="app"></main>`, ["core/audio.js", "core/markup.js", "core/normalize.js", "core/sm2.js", "core/answers.js"], { ...api, queue: async () => queue });
    w.LINGO_CONFIG = { supabaseUrl: "https://x.supabase.co", supabaseKey: "k" };
    w.Audio = function (u) { this.u = u; this.l = {}; urls.push(u); this.addEventListener = (e, f) => { this.l[e] = f; }; this.pause = () => {};
      this.play = () => failUrls ? (setTimeout(() => this.l.error && this.l.error(), 0), Promise.reject(Object.assign(new Error("x"), { name: "NotSupportedError" }))) : Promise.resolve(); };
    w.speechSynthesis = { speak() { throw new Error("синтез iPhone не должен вызываться"); }, cancel() {}, getVoices: () => [] };
    w.SpeechSynthesisUtterance = function () {};
    for (const [k, v] of Object.entries(store || {})) w.localStorage.setItem(k, v);
    w.eval(read("app.js").replace('navigator.serviceWorker', 'undefined&&navigator.serviceWorker'));
    return w;
  };
  const AUc = require(P + "core/audio.js");
  const wa1 = mkAud([{ ...items[1], direction: "recognize", text: "dog", item_id: "i2" }], false);
  await tick(); await tick();
  wa1.document.querySelector(".spk").click();
  ok(urls.length === 1 && urls[0] === AUc.url("https://x.supabase.co", "i2", "dog"), "recognize-en: 🔊 сразу, играется файл из Storage (" + urls[0] + ")");
  urls.length = 0;
  const wa2 = mkAud([{ ...items[1], direction: "recognize", text: "dog", item_id: "i2" }], true);
  await tick(); await tick();
  wa2.document.querySelector(".spk").click(); await tick(); await tick();
  ok(urls.length === 1 && wa2.document.querySelector(".spk.nofile"), "файла нет (404): тишина, кнопка помечена «нет файла», синтез не вызывался");
  wa2.document.querySelector(".spk").click(); await tick();
  ok(urls.length === 1, "после неудачи адрес не запрашивается заново в течение 2 минут");
  urls.length = 0;
  const wa3 = mkAud([{ ...items[1], item_id: "i2" }], false);   // produce dog
  await tick(); await tick();
  ok(!wa3.document.querySelector(".spk"), "produce: до ответа кнопки 🔊 нет");
  const d3 = wa3.document;
  if (d3.querySelector(".card.tap")) d3.querySelector(".card").click(); else { d3.querySelector("input").value = "dog"; [...d3.querySelectorAll("button")].find(b => b.textContent === "Проверить").click(); }
  await tick();
  ok(!!d3.querySelector(".spk") && urls.length === 1 && urls[0].endsWith(AUc.path("i2", "dog")), "produce: после ответа кнопка 🔊 и автозвук файла");
  urls.length = 0;
  const wa4 = mkAud([{ ...items[1], item_id: "i2" }], false, { "lingo.auto": "0" });
  await tick(); await tick();
  const d4 = wa4.document;
  if (d4.querySelector(".card.tap")) d4.querySelector(".card").click(); else { d4.querySelector("input").value = "dog"; [...d4.querySelectorAll("button")].find(b => b.textContent === "Проверить").click(); }
  await tick();
  ok(urls.length === 0, "автозвук выключен: после ответа не играет");
  ok(!d4.querySelector(".foot") && !d4.querySelector("main>a"), "нижней строки ссылок нет");
  d4.querySelector(".gear").click();
  const mb = [...d4.querySelectorAll(".sheet .panel > *")].map(x => x.textContent);
  ok(mb.includes("Админка") && mb.includes("Автозвук: выкл") && mb.includes("Выйти") && !mb.some(x => /Акцент/.test(x)), "⚙-меню: Админка, Автозвук: выкл, Выйти (" + mb.join("|") + ")");
  const wa5 = mkAud([items[2]], false);   // lt
  await tick(); await tick();
  ok(!wa5.document.querySelector(".spk"), "литовский: кнопки 🔊 нет");

  // Повторное нажатие во время автозвука прерывает прошлый play() (AbortError) — это не «нет файла»
  urls.length = 0;
  const wa6 = mkAud([{ ...items[1], direction: "recognize", text: "dog", item_id: "i2" }], false);
  wa6.Audio = function (u) { this.l = {}; urls.push(u); this.addEventListener = (e, f) => { this.l[e] = f; }; this.pause = () => {}; this.play = () => Promise.reject(Object.assign(new Error("interrupted"), { name: "AbortError" })); };
  await tick(); await tick();
  wa6.document.querySelector(".spk").click(); await tick(); await tick();
  wa6.document.querySelector(".spk").click(); await tick(); await tick();
  ok(urls.length === 2 && !wa6.document.querySelector(".spk.nofile"), "AbortError не считается отсутствием файла: кнопка не гаснет, адрес запрашивается снова");
  // «Сброс дня»: пустая очередь → кнопка → запрос очереди со сдвигом на сутки
  const calls = [];
  let empty = true;
  const wt8 = mk(`<main id="app"></main>`, ["core/markup.js", "core/normalize.js", "core/sm2.js", "core/answers.js"], { ...api, queue: async (lang, shift) => { calls.push(shift || 0); return empty ? [] : [{ ...items[1] }]; } });
  wt8.eval(read("app.js").replace('navigator.serviceWorker', 'undefined&&navigator.serviceWorker'));
  await tick(); await tick();
  const rb = [...wt8.document.querySelectorAll("button")].find(b => b.textContent === "Повторить ещё");
  ok(!!rb && rb.className === "btn" && /На сегодня всё/.test(wt8.document.body.textContent), "пустая очередь: основная кнопка «Повторить ещё»");
  ok(![...wt8.document.querySelectorAll("a,button")].some(b => b.textContent === "Сброс дня"), "«Сброс дня» нигде не осталось");
  empty = false; rb.click(); await tick(); await tick();
  ok(calls.join(",") === "0,0,1,1" && !!wt8.document.querySelector(".card"), "сброс дня: повторный запрос очереди со сдвигом 1 сутки, карточки появились (" + calls.join(",") + ")");

  // ---- Новый экран повторения: интервалы на плашке = записанному, отмена, подсказки, диагональ, прогресс, счётчики, мнемоника
  const SMc = require(P + "core/sm2.js");
  const mkq = (queue, qo, store) => {
    const rev = [];
    const w = mk(`<main id="app"></main>`, ["core/audio.js", "core/markup.js", "core/normalize.js", "core/sm2.js", "core/answers.js"],
      { ...api, pool: async () => [], queue: async l => l === "lt" ? (qo || []) : queue.map(x => ({ ...x })), review: async r => { rev.push(r); return { sent: true }; } });
    w.LINGO_CONFIG = { supabaseUrl: "https://x.supabase.co", supabaseKey: "k" };
    w.Audio = function () { this.addEventListener = () => {}; this.pause = () => {}; this.play = () => Promise.resolve(); };
    for (const [k, v] of Object.entries(store || {})) w.localStorage.setItem(k, v);
    w.eval(read("app.js").replace('navigator.serviceWorker', 'undefined&&navigator.serviceWorker'));
    return { w, rev, doc: w.document };
  };
  const card = (o = {}) => ({ ...items[1], direction: "recognize", ...o });
  const rv = card({ card_id: "r1", text: "bird", translation: "птица", mnemonic: "берд-берёт", lang: "en", state: "review", interval_days: 6, ease: 2.5, reps: 4 });
  const r2 = card({ card_id: "r2", text: "fish", translation: "рыба", lang: "en" });
  const nw = card({ card_id: "n1", text: "owl", translation: "сова", state: "new", interval_days: 0, reps: 0, is_new: true });
  const mv = (w, dx, dy, up = true) => {
    const c = w.document.querySelector(".card.swipe");
    const ev = (t, x, y) => { const e = new w.Event(t, { bubbles: true }); e.clientX = x; e.clientY = y; c.dispatchEvent(e); };
    ev("pointerdown", 100, 100); ev("pointermove", 100 + dx, 100 + dy); if (up) ev("pointerup", 100 + dx, 100 + dy);
    return c;
  };

  // интервалы: подсказки и плашка совпадают с SM.next и с записанным
  const q1 = mkq([rv, r2], [nw, nw]);
  await tick(); await tick();
  const d = q1.doc;
  ok(!d.querySelector(".foot") && ![...d.querySelectorAll("button")].some(b => /Хорошо|Легко|Трудно/.test(b.textContent)), "кнопок оценки нет");
  ok(!/осталось/.test(d.body.textContent), "текста «осталось» нет");
  ok([...d.querySelectorAll(".seg button")].map(b => b.textContent).join() === "English 2,Lietuvių 2", "счётчики языков в переключателе (" + [...d.querySelectorAll(".seg button")].map(b => b.textContent).join() + ")");
  ok(!!d.querySelector(".prog i") && d.querySelector(".prog i").style.width === "0%", "полоса прогресса сессии: 0%");
  ok(!!d.querySelector(".swipe-hint") && /Коснись карточки/.test(d.body.textContent), "до переворота: «Коснись карточки…» (сессия 1)");
  ok(!d.querySelector(".card.swipe"), "до переворота свайпа нет");
  d.querySelector(".card").click(); await tick();
  const exp = { left: SMc.next(rv, 1).interval_days, down: SMc.next(rv, 2).interval_days, right: SMc.next(rv, 3).interval_days, up: SMc.next(rv, 4).interval_days };
  ok(!d.querySelector(".hint"), "подсказок по краям карточки нет: интервалы видны только на плашке при перетаскивании");
  ok(!!d.querySelector(".mn") && d.querySelector(".mn").textContent === "берд-берёт", "мнемоника на обороте");
  ok(d.querySelector(".prompt").classList.contains("q-dim") && !!d.querySelector(".answer") && !!d.querySelector(".sep") && !d.querySelector("hr"), "оборот: вопрос приглушён, ответ крупный, разделитель .sep");
  ok(!!d.querySelector(".spk svg") && !/🔊|🔇/.test(d.querySelector(".spk").textContent), "иконка звука — SVG-динамик");
  // диагональ ниже порога и недолёт — ничего не оценивают
  mv(q1.w, 200, 190); await tick();
  ok(q1.rev.length === 0 && !!d.querySelector(".card.swipe") && !d.querySelector(".card.swipe").dataset.dir, "диагональ: нет оценки, нет направления");
  mv(q1.w, 100, 0); await tick();
  ok(q1.rev.length === 0 && !d.querySelector(".card.swipe").dataset.dir, "горизонталь ниже порога (30% ширины): отмена");
  mv(q1.w, 0, 40); await tick();
  ok(q1.rev.length === 0, "вниз ниже порога: «Трудно» не срабатывает");
  // плашка во время перетаскивания: проявляется, у парадигмы прижата к верху (класс para)
  const cc = mv(q1.w, 400, 5, false);
  const bdg = d.querySelector(".sw-badge");
  ok(bdg.textContent === `Хорошо · ${exp.right} д` && bdg.style.opacity === "1" && cc.dataset.dir === "right" && /rotate/.test(cc.style.transform), "за порогом плашка «Хорошо · N д» непрозрачна, карточка наклонена");
  mv(q1.w, 100, 5, false);
  ok(Number(bdg.style.opacity) < 1 && Number(bdg.style.opacity) > 0, "до порога плашка полупрозрачна");
  cc.dispatchEvent(new q1.w.Event("pointercancel", { bubbles: true }));
  // оценка вправо → в базу ровно то, что показано
  mv(q1.w, 500, 0); await tick();
  ok(q1.rev.length === 0 && d.querySelector(".toast.on") && /Отменить/.test(d.querySelector(".toast").textContent), "после оценки тост «Отменить», запись ещё не ушла");
  ok(d.querySelector(".prog i").style.width === "50%" && /English 1/.test(d.querySelector(".seg button.on").textContent), "прогресс 1 из 2, счётчик English 1 обновился");
  // отмена: карточка возвращается, ничего не записано
  [...d.querySelectorAll(".toast button")].find(b => b.textContent === "Отменить").click(); await tick();
  ok(d.querySelector(".prompt").textContent === "bird" && !d.querySelector(".card.swipe") && d.querySelector(".prog i").style.width === "0%" && !d.querySelector(".toast.on"), "«Отменить»: вернулась та же карточка (не перевёрнутая), прогресс откатился");
  d.querySelector(".card").click(); await tick();
  mv(q1.w, 0, -200); await tick();                          // ↑ Легко
  ok(d.querySelector(".prompt").textContent === "fish", "следующая карточка показана сразу");
  flushHold(q1.w); await tick();
  ok(q1.rev.length === 1 && q1.rev[0].rating === 4 && q1.rev[0].interval_days === exp.up && q1.rev[0].card_id === "r1", "закрытие приложения (pagehide) сразу пишет оценку: ↑ = 4, интервал = показанному");
  // вниз за порогом = «Трудно»
  d.querySelector(".card").click(); await tick();
  mv(q1.w, 0, 200); await tick(); flushHold(q1.w); await tick();
  ok(q1.rev.length === 2 && q1.rev[1].rating === 2, "↓ = «Трудно»");

  // «Снова»: отмена убирает копию из очереди
  const q2 = mkq([rv], []);
  await tick(); await tick();
  q2.doc.querySelector(".card").click(); await tick();
  mv(q2.w, -500, 0); await tick();
  ok(q2.doc.querySelector(".prompt").textContent === "bird" && q2.doc.querySelector(".card.tap"), "«Снова»: карточка вернулась в этой же сессии");
  [...q2.doc.querySelectorAll(".toast button")].find(b => b.textContent === "Отменить").click(); await tick();
  q2.doc.querySelector(".card").click(); await tick(); mv(q2.w, 500, 0); await tick(); flushHold(q2.w); await tick();
  ok(q2.rev.length === 1 && q2.rev[0].rating === 3 && /На сегодня всё/.test(q2.doc.body.textContent), "после отмены «Снова» дубликата в очереди нет, записана только итоговая оценка");

  // подсказки: первые 3 сессии, затем скрыты
  const q3 = mkq([rv], [], { "lingo.sessions": "3" });
  await tick(); await tick();
  q3.doc.querySelector(".card").click(); await tick();
  ok(!/Коснись карточки/.test(q3.doc.body.textContent) && q3.w.localStorage.getItem("lingo.sessions") === "4", "4-я сессия: подсказок и «Коснись карточки…» нет");
  const q4 = mkq([rv], [], { "lingo.sessions": "2" });
  await tick(); await tick();
  q4.doc.querySelector(".card").click(); await tick();
  ok(!q4.doc.querySelector(".hint") && q4.w.localStorage.getItem("lingo.sessions") === "3", "3-я сессия: счётчик сессий 3, краевых подсказок нет");
  // парадигма: плашка у верхнего края (класс para), формы не ломаются
  const q5 = mkq([{ ...paradigm }], []);
  await tick(); await tick();
  ok(q5.doc.querySelector(".card.para") && q5.doc.querySelector(".card .sw-badge") === null, "парадигма: класс para, плашки до переворота нет");
  q5.doc.querySelector(".card").click(); await tick();
  ok(q5.doc.querySelector(".card.para .sw-badge") && q5.doc.querySelectorAll(".pl").length === 4, "парадигма после переворота: плашка в карточке, формы на месте");
  // тап по иконке звука не оценивает и не переворачивает
  const q6 = mkq([card({ card_id: "a1", text: "dog", item_id: "i2" })], []);
  await tick(); await tick();
  { let prop = false; q6.doc.querySelector(".card").addEventListener("click", () => { prop = true; }); q6.doc.querySelector(".spk").click(); ok(!prop && !!q6.doc.querySelector(".card.tap"), "клик по иконке звука не всплывает и не переворачивает"); }
  // большие интервалы — в месяцах с запятой
  const q7 = mkq([{ ...rv, interval_days: 20 }], []);
  await tick(); await tick(); q7.doc.querySelector(".card").click(); await tick();
  mv(q7.w, 400, 5, false);
  ok(/^Хорошо · 1,7 мес$/.test(q7.doc.querySelector(".sw-badge").textContent), "формат интервала на плашке: 1,7 мес");

  // ---- Группы: выбор в меню ⚙, запрос очереди с тегом, плашка-чип со сбросом, исчезнувшая группа сбрасывается
  {
    const tags = [];
    const mkg = store => {
      const w = mk(`<main id="app"></main>`, ["core/audio.js", "core/markup.js", "core/normalize.js", "core/sm2.js", "core/answers.js"],
        { ...api, pool: async () => [], groups: async () => ({ en: [["правило А", 3], ["урок 2", 5]], lt: [["lt-тема", 2]] }),
          queue: async (l, sh, tag) => { tags.push(l + ":" + (tag || "")); return [card({ card_id: "g" + tags.length })]; } });
      w.LINGO_CONFIG = { supabaseUrl: "https://x.supabase.co", supabaseKey: "k" };
      w.Audio = function () { this.addEventListener = () => {}; this.pause = () => {}; this.play = () => Promise.resolve(); };
      for (const [k, v] of Object.entries(store || {})) w.localStorage.setItem(k, v);
      w.eval(read("app.js").replace('navigator.serviceWorker', 'undefined&&navigator.serviceWorker'));
      return w;
    };
    const g1 = mkg({}); await tick(); await tick();
    ok(tags.join() === "en:,lt:" && !g1.document.querySelector(".chip"), "без группы: очередь без тега, чипа нет (" + tags.join() + ")");
    g1.document.querySelector(".gear").click();
    const gs = g1.document.querySelector(".sheet select");
    ok(!!gs && [...gs.options].map(o => o.textContent).join("|") === "Все (обычная очередь)|правило А (3)|урок 2 (5)", "меню: группы текущего языка со счётчиками");
    tags.length = 0; gs.value = "урок 2"; gs.dispatchEvent(new g1.Event("change")); await tick(); await tick(); await tick();
    ok(tags.join() === "en:урок 2,lt:урок 2" && g1.localStorage.getItem("lingo.group") === "урок 2", "выбор группы: очередь с тегом, группа запомнена (" + tags.join() + ")");
    const chip = g1.document.querySelector(".chip");
    ok(!!chip && /урок 2/.test(chip.textContent), "в шапке чип с названием группы");
    tags.length = 0; chip.click(); await tick(); await tick(); await tick();
    ok(tags.join() === "en:,lt:" && !g1.document.querySelector(".chip") && !g1.localStorage.getItem("lingo.group"), "чип снимает группу: обычная очередь");
    tags.length = 0;
    const g2 = mkg({ "lingo.group": "удалена" }); await tick(); await tick();
    ok(tags.join() === "en:,lt:" && !g2.localStorage.getItem("lingo.group"), "группа, которой больше нет, сбрасывается");
  }
})().catch(e => { console.error("ОШИБКА", e); process.exit(1); });
