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
  session: async () => ({}), isOwner: async () => true, flush: async () => 0, pending: () => [], pool: async () => pool,
  queue: async () => [...items,...items,...items,...items].map(x => ({ ...x })), signOut: async () => {},
  review: async r => { sent.push(r); return { sent: true }; }
};
function chk(){ const t=W.document.getElementById('app').textContent; if (/null|false|undefined|\[object/.test(t)) { console.log('МУСОР ПОСЛЕ ОТВЕТА:', t); process.exit(1);} }
(async () => {
  const w = globalThis.W = mk(`<main id="app"></main>`, ["core/normalize.js", "core/sm2.js", "core/answers.js"], api);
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
    if (kind === "flip") { app.querySelector(".card").click(); await tick(); chk(); [...w.document.querySelectorAll("button.good")][0].click(); }
    else if (kind === "choice") { opts[0].click(); await tick(); chk(); const b = w.document.querySelector("button.good, button.again"); b.click(); }
    else { const ru = {"собака":"dog","бросить":"give up","кошка":"cat"}; const key = app.querySelector(".note") ? app.querySelector(".note").textContent : app.querySelector(".prompt").textContent; input.value = ru[key] || "zzz"; click("Проверить"); await tick(); chk(); const g = w.document.querySelector("button.good"); (g || w.document.querySelector("button.again")).click(); }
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
  const w2 = mk(`<main id="app"></main>`, ["core/normalize.js", "core/sm2.js", "core/answers.js"], api2);
  w2.localStorage.setItem("lingo.lang", "lt");
  w2.eval(read("app.js").replace('navigator.serviceWorker', 'undefined&&navigator.serviceWorker'));
  await tick(); await tick();
  const seg = t => [...w2.document.querySelectorAll(".seg button")].find(b => b.textContent === t);
  console.log("язык восстановлен (lt):", langs[0] === "lt" && seg("Lietuvių").className === "on");
  seg("English").click(); await tick(); await tick();
  console.log("выбор English сохранён:", w2.localStorage.getItem("lingo.lang") === "en" && langs.at(-1) === "en");
  seg("Все").click(); await tick(); await tick();
  console.log("«Все» сбрасывает:", w2.localStorage.getItem("lingo.lang") === null && langs.at(-1) === null);
})().catch(e => { console.error("ОШИБКА", e); process.exit(1); });
