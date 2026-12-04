"use strict";
// Тесты ядра логики без интерфейса. Запуск: node --test test/core.test.js
const test = require("node:test");
const assert = require("node:assert/strict");

const { norm, dupeKey } = require("../public/core/normalize.js");
const sm2 = require("../public/core/sm2.js");
const A = require("../public/core/answers.js");
const M = require("../public/core/markup.js");
const I = require("../public/core/import.js");

// ---------------------------------------------------------------- нормализация (4)

test("norm: регистр, пробелы, ’, точка в конце", () => {
  assert.equal(norm("  I’m  USED to Waking up. "), "i'm used to waking up");
  assert.equal(norm("Я  привык  "), "я привык");
  assert.equal(norm("Give  up."), "give up");
  assert.equal(norm("Really?!"), "really");
});

test("norm: литовские буквы сохраняются", () => {
  assert.equal(norm("Ąžuolas Šiauliai!"), "ąžuolas šiauliai");
  assert.equal(norm("ĖŲŪŽ"), "ėųūž");
});

test("dupeKey: тот же текст с другим переводом — другой ключ", () => {
  assert.equal(dupeKey("en", "Give up.", "Бросить"), dupeKey("en", "give  up", "бросить"));
  assert.notEqual(dupeKey("en", "give up", "бросить"), dupeKey("en", "give up", "сдаться"));
  assert.notEqual(dupeKey("en", "kava", "кофе"), dupeKey("lt", "kava", "кофе"));
});

// ---------------------------------------------------------------- SM-2 (9)

const rev = (interval, ease = 2.5, reps = 3, lapses = 0) =>
  ({ state: "review", interval_days: interval, ease, reps, lapses });
const fresh = { state: "new", interval_days: 0, ease: 2.5, reps: 0, lapses: 0 };

test("SM-2: новая карточка, все четыре оценки", () => {
  assert.deepEqual(sm2.next(fresh, 3), { state: "review", interval_days: 1, ease: 2.5, reps: 1, lapses: 0 });
  assert.deepEqual(sm2.next(fresh, 4), { state: "review", interval_days: 4, ease: 2.65, reps: 1, lapses: 0 });
  assert.deepEqual(sm2.next(fresh, 2), { state: "review", interval_days: 1, ease: 2.35, reps: 1, lapses: 0 });
  assert.deepEqual(sm2.next(fresh, 1), { state: "learning", interval_days: 1, ease: 2.3, reps: 0, lapses: 0 });   // «снова» на новой — не провал
});

test("SM-2: карточка на повторе (интервал 6, ease 2.5), все четыре оценки", () => {
  assert.deepEqual(sm2.next(rev(6), 3), { state: "review", interval_days: 15, ease: 2.5, reps: 4, lapses: 0 });
  assert.deepEqual(sm2.next(rev(6), 4), { state: "review", interval_days: 20, ease: 2.65, reps: 4, lapses: 0 });
  assert.deepEqual(sm2.next(rev(6), 2), { state: "review", interval_days: 7, ease: 2.35, reps: 4, lapses: 0 });
  assert.deepEqual(sm2.next(rev(6), 1), { state: "learning", interval_days: 1, ease: 2.3, reps: 0, lapses: 1 });
});

test("SM-2: «хорошо» всегда растит интервал минимум на день", () => {
  assert.equal(sm2.next(rev(1), 3).interval_days, 3);          // 1 × 2.5 = 2.5 → 3
  assert.equal(sm2.next(rev(1, 1.3), 3).interval_days, 2);     // 1 × 1.3 = 1.3 → 1, но минимум prev + 1
  assert.equal(sm2.next(rev(2, 1.3), 4).interval_days, 4);     // 2 × 1.3 × 1.3 = 3.38 → 3, но «легко» строго дольше «хорошо» (3)
  assert.deepEqual([2, 3, 4].map(r => sm2.next(rev(1, 1.3), r).interval_days), [1, 2, 3], "малый интервал, низкий ease: трудно < хорошо < легко");
  for (const prev of [1, 2, 3, 5, 10, 40]) for (const e of [1.3, 1.5, 2, 2.5, 3]) { const [h, g, ea] = [2, 3, 4].map(r => sm2.next(rev(prev, e), r).interval_days); assert.ok(h < g && g < ea, `prev=${prev} ease=${e}: ${h}<${g}<${ea}`); }
});

test("SM-2: ease не падает ниже 1,3; lapses копятся", () => {
  assert.equal(sm2.next(rev(10, 1.3), 1).ease, 1.3);
  assert.equal(sm2.next(rev(10, 1.35), 2).ease, 1.3);
  assert.equal(sm2.next(rev(10, 2.5, 3, 2), 1).lapses, 3);
});

test("SM-2: провал считает только «снова» на выученной карточке (review), не на new/learning", () => {
  const learning = { state: "learning", interval_days: 1, ease: 2.3, reps: 0, lapses: 2 };
  assert.equal(sm2.next(fresh, 1).lapses, 0);
  assert.equal(sm2.next(learning, 1).lapses, 2);
  assert.equal(sm2.next(rev(10, 2.5, 3, 2), 1).lapses, 3);
});

test("SM-2: недопустимая оценка — ошибка", () => {
  assert.throws(() => sm2.next(fresh, 0));
  assert.throws(() => sm2.next(fresh, 5));
});

// ---------------------------------------------------------------- ответы и cloze (6)

test("checkAnswer: регистр, пунктуация и апострофы не влияют", () => {
  assert.ok(A.checkAnswer("Used to waking!", ["used to waking"]));
  assert.ok(A.checkAnswer("I’m used to it", ["I'm used to it"]));
  assert.ok(A.checkAnswer("  gave   UP ", ["give up", "gave up"]));
  assert.ok(!A.checkAnswer("give in", ["give up", "gave up"]));
  assert.ok(!A.checkAnswer("", ["give up"]));
});

test("parseCloze: один пропуск из первого размеченного фрагмента", () => {
  const c = A.parseCloze("I'm [[used to waking]] up early.");
  assert.deepEqual(c, { before: "I'm ", target: "used to waking", after: " up early." });
  const two = A.parseCloze("He [[gave up]] and [[quit]] smoking.");
  assert.equal(two.target, "gave up");
  assert.equal(two.after, " and quit smoking.");       // второй фрагмент стал обычным текстом
  assert.equal(A.parseCloze("без разметки"), null);
});

test("cloze: цель + accepted_answers принимаются, чужое — нет", () => {
  const item = { examples: ["He decided to [[give up]] smoking."], accepted_answers: ["gave up", "giving up"] };
  const c = A.parseCloze(A.pickClozeExample(item));
  const targets = A.clozeAnswers(item, c);
  assert.ok(A.checkAnswer("Give up", targets));
  assert.ok(A.checkAnswer("giving up", targets));
  assert.ok(!A.checkAnswer("give in", targets));
});

test("expressionWarnings: выражение без разметки — предупреждение", () => {
  assert.equal(A.expressionWarnings({ kind: "expression", examples: ["no markup here"] }).length, 1);
  assert.equal(A.expressionWarnings({ kind: "expression", examples: [] }).length, 1);
  assert.equal(A.expressionWarnings({ kind: "expression", examples: ["a [[b]] c"] }).length, 0);
  assert.equal(A.expressionWarnings({ kind: "word", examples: [] }).length, 0);
});

// ---------------------------------------------------------------- упражнения (8)

const pool = [
  { id: 1, lang: "en", kind: "word", text: "cat", translation: "кошка" },
  { id: 2, lang: "en", kind: "word", text: "dog", translation: "собака" },
  { id: 3, lang: "en", kind: "word", text: "horse", translation: "лошадь" },
  { id: 4, lang: "en", kind: "word", text: "cow", translation: "корова" },
  { id: 5, lang: "en", kind: "word", text: "feline", translation: "кошка" },   // тот же перевод, что у cat
  { id: 6, lang: "lt", kind: "word", text: "arklys", translation: "лошадь" }   // другой язык
];

test("buildChoice: 4 варианта, правильный среди них, без повторов и чужого языка", () => {
  const r = A.buildChoice(pool[0], "recognize", pool, A.mulberry32(7));
  assert.equal(r.options.length, 4);
  assert.equal(r.options[r.correctIndex], "кошка");
  assert.equal(new Set(r.options).size, 4);
  assert.equal(r.prompt, "cat");
  const back = A.buildChoice(pool[0], "produce", pool, A.mulberry32(7));
  assert.equal(back.options[back.correctIndex], "cat");
  assert.equal(back.prompt, "кошка");
});

test("buildChoice: меньше 3 отвлекающих — null (упражнение пропускается)", () => {
  assert.equal(A.buildChoice(pool[0], "recognize", pool.slice(0, 3), A.mulberry32(1)), null);
});

test("buildChoice: отвлекающие того же вида (kind) предпочтительнее", () => {
  const mixed = [
    { id: 1, lang: "en", kind: "expression", text: "give up", translation: "бросить" },
    { id: 2, lang: "en", kind: "expression", text: "give in", translation: "уступить" },
    { id: 3, lang: "en", kind: "expression", text: "give out", translation: "раздавать" },
    { id: 4, lang: "en", kind: "expression", text: "give away", translation: "отдавать" },
    { id: 5, lang: "en", kind: "word", text: "cat", translation: "кошка" }
  ];
  const r = A.buildChoice(mixed[0], "recognize", mixed, A.mulberry32(3));
  assert.ok(!r.options.includes("кошка"));
});

test("pickExercise: литовский — всегда флип; английский — по направлению и разметке", () => {
  const lt = { lang: "lt", kind: "word", examples: ["a [[b]]"] };
  for (const turn of [0, 1, 2, 3]) {
    assert.equal(A.pickExercise(lt, "recognize", { turn, canChoice: true }), "flip");
    assert.equal(A.pickExercise(lt, "produce", { turn, canChoice: true }), "flip");
  }
  const plain = { lang: "en", kind: "word", examples: [] };
  assert.equal(A.pickExercise(plain, "produce", { turn: 0 }), "typed");
  assert.equal(A.pickExercise(plain, "recognize", { turn: 1, canChoice: true }), "choice");
  assert.equal(A.pickExercise(plain, "recognize", { turn: 1, canChoice: false }), "flip");
  const withCloze = { lang: "en", kind: "expression", examples: ["He [[gave up]]."] };
  assert.equal(A.pickExercise(withCloze, "recognize", { turn: 2, canChoice: true }), "cloze");
  assert.equal(A.pickExercise(withCloze, "produce", { turn: 1 }), "cloze");
});

test("pickExercise: typing:false — ни ввода, ни cloze, только флип и выбор", () => {
  const withCloze = { lang: "en", kind: "expression", examples: ["He [[gave up]]."] };
  const plain = { lang: "en", kind: "word", examples: [] };
  for (const item of [withCloze, plain]) for (const turn of [0, 1, 2, 3, 4, 5]) {
    for (const canChoice of [true, false]) {
      assert.equal(A.pickExercise(item, "produce", { turn, canChoice, typing: false }), "flip");
      const ex = A.pickExercise(item, "recognize", { turn, canChoice, typing: false });
      assert.ok(ex === "flip" || ex === "choice", "recognize: " + ex);
    }
  }
  assert.equal(A.pickExercise(plain, "recognize", { turn: 1, canChoice: true, typing: false }), "choice");
});

// ---------------------------------------------------------------- импорт (4, 5)

const SAMPLE = `lang,kind,subtype,lemma,text,translation,examples,accepted_answers,mnemonic,note,tags
en,word,,,constellation,созвездие,The Plough is a well-known [[constellation]].,,конь с телегой,,чтение
en,expression,pattern,be used to,be used to + V-ing,привыкнуть делать / привычно,I'm [[used to waking]] up early.,used to waking|used to getting up,,,конструкция
en,expression,phrasal_verb,give up,give up,бросить (привычку),He decided to [[give up]] smoking.,give up|gave up|given up|giving up,,,
lt,word,,,kava,кофе,,,,,занятие 1
lt,phrase,,,Kaip sekasi?,Как дела?,,,,,занятие 1
`;

test("импорт: пример из спецификации разбирается целиком, номера строк верны", () => {
  const rows = I.parseInput(SAMPLE);
  assert.equal(rows.length, 5);
  assert.deepEqual(rows.map(r => r.__line), [2, 3, 4, 5, 6]);
  const plan = I.planImport(rows, {});
  assert.equal(plan.errors.length, 0);
  assert.equal(plan.toInsert.length, 5);
  assert.deepEqual(plan.toInsert[1].accepted_answers, ["used to waking", "used to getting up"]);
  assert.equal(plan.toInsert[0].mnemonic, "конь с телегой");
});

test("импорт: ограда ```csv из ответа чата, BOM, ; и CRLF", () => {
  assert.equal(I.parseInput("```csv\n" + SAMPLE + "```").length, 5);
  assert.equal(I.parseInput("﻿" + SAMPLE.replace(/\n/g, "\r\n")).length, 5);
  const semi = "lang;text;translation\nen;cat;кошка\nlt;kava;кофе\n";
  assert.equal(I.parseInput(semi).length, 2);
});

test("импорт: запятая и перевод строки внутри кавычек, удвоенные кавычки", () => {
  const csv = 'lang,text,translation,note\nen,"hello, world",привет мир,"строка 1\nстрока 2"\nen,say,сказать,"он сказал ""да"""\n';
  const rows = I.parseCSV(csv);
  assert.equal(rows[0].text, "hello, world");
  assert.equal(rows[0].note, "строка 1\nстрока 2");
  assert.equal(rows[1].note, 'он сказал "да"');
  assert.deepEqual(rows.map(r => r.__line), [2, 4]);
});

test("импорт: JSON-массив и объект с items", () => {
  const arr = '[{"lang":"en","text":"cat","translation":"кошка","examples":["a [[cat]]","b"]}]';
  const plan = I.planImport(I.parseInput(arr), {});
  assert.equal(plan.toInsert[0].examples.length, 2);
  assert.equal(I.parseInput('{"items":[{"lang":"lt","text":"kava","translation":"кофе"}]}').length, 1);
});

test("импорт (5): 100 строк, одна битая — остальные 99 принимаются, ошибка с номером строки", () => {
  const lines = ["lang,text,translation"];
  for (let i = 1; i <= 100; i++) lines.push(i === 50 ? `fr,word${i},слово${i}` : `en,word${i},слово${i}`);
  const plan = I.planImport(I.parseInput(lines.join("\n")), {});
  assert.equal(plan.toInsert.length, 99);
  assert.equal(plan.errors.length, 1);
  assert.equal(plan.errors[0].line, 51);             // заголовок — строка 1, запись № 50 — строка 51
  assert.match(plan.errors[0].message, /lang/);
});

test("импорт (4): полный дубль пропускается, другое значение — добавляется с пометкой", () => {
  const existing = {
    keys: [dupeKey("en", "give up", "бросить")],
    texts: ["en\u0001give up"]
  };
  const csv = [
    "lang,kind,subtype,text,translation,examples",
    "en,expression,phrasal_verb,Give up.,Бросить,He [[gave up]].",       // полный дубль существующего
    "en,expression,phrasal_verb,give up,сдаться,He [[gave up]].",        // новое значение
    "en,word,,cat,кошка,",
    "en,word,,Cat,кошка,"                                                 // дубль внутри файла
  ].join("\n");
  const plan = I.planImport(I.parseInput(csv), existing);
  assert.deepEqual(plan.skipped.map(s => s.line), [2, 5]);
  assert.equal(plan.toInsert.length, 2);
  assert.deepEqual(plan.newMeanings.map(n => n.line), [3]);
});

test("импорт: правила kind/subtype/lang и значения по умолчанию", () => {
  const v = r => I.validateRow(r);
  assert.match(v({ lang: "lt", kind: "expression", subtype: "idiom", text: "x", translation: "икс" }).error, /только для en/);
  assert.match(v({ lang: "en", kind: "expression", text: "x", translation: "икс" }).error, /subtype/);
  assert.match(v({ lang: "en", kind: "word", subtype: "idiom", text: "x", translation: "икс" }).error, /только у expression/);
  assert.match(v({ lang: "en", kind: "noun", text: "x", translation: "икс" }).error, /kind/);
  assert.equal(v({ lang: "en", text: "cat", translation: "кошка" }).item.kind, "word");
  assert.equal(v({ lang: "lt", text: "Kaip sekasi?", translation: "Как дела?" }).item.kind, "phrase");
  assert.equal(v({ lang: "EN", text: "cat", translation: "кошка" }).item.lang, "en");
  assert.match(v({ lang: "en", text: "", translation: "x" }).error, /text/);
});

test("импорт: выражение без разметки — предупреждение, не ошибка; «как черновики»", () => {
  const rows = I.parseInput("lang,kind,subtype,text,translation,examples\nen,expression,idiom,break the ice,растопить лёд,Let's break the ice.");
  const plan = I.planImport(rows, {}, { asDrafts: true });
  assert.equal(plan.errors.length, 0);
  assert.equal(plan.warnings.length, 1);
  assert.equal(plan.toInsert[0].status, "draft");
});

test("импорт: пустой ввод и мусор", () => {
  assert.deepEqual(I.parseInput("   "), []);
  assert.throws(() => I.parseInput("[not json"));
});

// ---------------------------------------------------------------- разметка подсветки

test("markup.parse: сегменты и цвета", () => {
  assert.deepEqual(M.parse("važiuo{{1:k}}"), [{ text: "važiuo", hl: 0 }, { text: "k", hl: 1 }]);
  assert.deepEqual(M.parse("{{2:a}}-{{3:b}}-{{1:c}}"), [
    { text: "a", hl: 2 }, { text: "-", hl: 0 }, { text: "b", hl: 3 }, { text: "-", hl: 0 }, { text: "c", hl: 1 }]);
  assert.deepEqual(M.parse("без разметки"), [{ text: "без разметки", hl: 0 }]);
  assert.deepEqual(M.parse("a\nb {{1:c}}\nd"), [{ text: "a\nb ", hl: 0 }, { text: "c", hl: 1 }, { text: "\nd", hl: 0 }]);
  assert.deepEqual(M.parse(""), []);
  assert.deepEqual(M.parse(null), []);
});

test("markup.parse: граничные случаи — пустой фрагмент, вложенность, незакрытая, N вне 1..3", () => {
  assert.deepEqual(M.parse("a{{1:}}b"), [{ text: "a", hl: 0 }, { text: "b", hl: 0 }]);          // пустой фрагмент пропадает
  assert.deepEqual(M.parse("{{1:a{{2:b}}c}}"), [{ text: "{{1:a", hl: 0 }, { text: "b", hl: 2 }, { text: "c}}", hl: 0 }]); // вложенность: внутренний токен, остальное — текст
  assert.deepEqual(M.parse("{{1:abc"), [{ text: "{{1:abc", hl: 0 }]);                            // незакрытая
  assert.deepEqual(M.parse("abc}}"), [{ text: "abc}}", hl: 0 }]);
  assert.deepEqual(M.parse("{{4:x}}"), [{ text: "{{4:x}}", hl: 0 }]);                            // N вне диапазона
  assert.deepEqual(M.parse("{{0:x}}"), [{ text: "{{0:x}}", hl: 0 }]);
  assert.deepEqual(M.parse("{{12:x}}"), [{ text: "{{12:x}}", hl: 0 }]);
  assert.deepEqual(M.parse("{ {1:x} }"), [{ text: "{ {1:x} }", hl: 0 }]);
  assert.equal(M.parse("{{1:abc").map(x => x.text).join(""), "{{1:abc");                          // ничего не теряется
});

test("markup.strip и validate", () => {
  assert.equal(M.strip("važiuo{{1:kime}}\nx{{2:y}}"), "važiuokime\nxy");
  assert.equal(M.strip("{{1:abc"), "{{1:abc");
  assert.equal(M.validate("važiuo{{1:k}}"), null);
  assert.equal(M.validate("без"), null);
  assert.equal(M.validate("{ скобка } и {одна}"), null);
  assert.match(M.validate("{{1:abc"), /несбалансированная/);
  assert.match(M.validate("abc}}"), /несбалансированная/);
  assert.match(M.validate("{{1:a{{2:b}}c}}"), /несбалансированная/);
  assert.match(M.validate("{{4:x}}"), /от 1 до 3/);
  assert.match(M.validate("{{0:x}}"), /от 1 до 3/);
});

test("markup.nodes: спаны hl1..hl3 через DOM, текст не интерпретируется как HTML", () => {
  const made = [];
  const doc = {
    createTextNode: t => { const n = { type: "text", textContent: t }; made.push(n); return n; },
    createElement: tag => { const n = { type: tag, className: "", textContent: "" }; made.push(n); return n; }
  };
  const out = M.nodes("a<b>{{2:<i>x</i>}}", doc);
  assert.deepEqual(out.map(n => [n.type, n.className || "", n.textContent]), [["text", "", "a<b>"], ["span", "hl2", "<i>x</i>"]]);
});

test("norm: разметка вырезается, переносы строк = пробел, дубли с разметкой и без", () => {
  assert.equal(norm("važiuo{{1:k}}"), "važiuok");
  assert.equal(norm("važiuoti\nvažiuo{{1:k}}\nvažiuo{{1:kime}}"), "važiuoti važiuok važiuokime");
  assert.equal(norm("važiuoti\nvažiuok"), norm("važiuoti važiuok"));
  assert.equal(norm("abc.\n"), "abc");
  assert.equal(norm("{{1:abc"), "{{1:abc");   // неразобранное остаётся как есть
  assert.equal(dupeKey("lt", "važiuo{{1:k}}", "езжай"), dupeKey("lt", "važiuok", "езжай"));
  assert.equal(dupeKey("lt", "a\nb", "x\ny"), dupeKey("lt", "a b", "x y"));
});

// ---------------------------------------------------------------- импорт: переносы, one_way, разметка

const VERB_CSV = [
  "lang,kind,subtype,lemma,text,translation,examples,accepted_answers,mnemonic,note,tags,one_way",
  'lt,,,važiuoti,"važiuoti\\nvažiuo{{1:k}}\\nvažiuo{{1:kime}}\\nvažiuo{{1:kite}}","ехать\\nезжай\\nедемте\\nезжайте",,,,"повелит.\\nнаклонение",глаголы,yes'
].join("\n");

test("импорт: \\n (обратная косая + n) в text, translation и note → перенос строки; one_way=yes", () => {
  const r = I.planImport(I.parseInput(VERB_CSV), {});
  assert.equal(r.errors.length, 0);
  const it = r.toInsert[0];
  assert.equal(it.text, "važiuoti\nvažiuo{{1:k}}\nvažiuo{{1:kime}}\nvažiuo{{1:kite}}");
  assert.equal(it.translation, "ехать\nезжай\nедемте\nезжайте");
  assert.equal(it.note, "повелит.\nнаклонение");
  assert.equal(it.kind, "phrase");           // в тексте есть перенос → phrase
  assert.equal(it.one_way, true);
});

test("импорт: настоящий перенос внутри кавычек CSV и CRLF тоже работают", () => {
  const csv = 'lang,text,translation\r\nlt,"a\r\nb","x\r\ny"\r\n';
  const it = I.planImport(I.parseInput(csv), {}).toInsert[0];
  assert.equal(it.text, "a\nb");
  assert.equal(it.translation, "x\ny");
  assert.equal(it.kind, "phrase");
  assert.equal(it.one_way, false);
});

test("импорт: значения one_way (yes/true/1/да → true; пусто/no/0/нет → false; мусор → false с предупреждением)", () => {
  const val = v => I.validateRow({ lang: "lt", text: "kava", translation: "кофе", one_way: v });
  for (const v of ["yes", "YES", " true ", "1", "да", "Да", true]) assert.equal(val(v).item.one_way, true, String(v));
  for (const v of ["", "no", "false", "0", "нет", false, undefined, null]) assert.equal(val(v).item.one_way, false, String(v));
  const junk = val("maybe");
  assert.equal(junk.item.one_way, false);
  assert.ok(junk.warnings.some(w => /one_way/.test(w)));
  assert.equal(I.COLUMNS.at(-1), "one_way");
});

test("импорт: one_way допустим для любых kind, subtype по-прежнему только у expression", () => {
  const ok = I.validateRow({ lang: "en", kind: "expression", subtype: "idiom", text: "a b", translation: "в", one_way: "yes" });
  assert.equal(ok.item.one_way, true);
  assert.equal(I.validateRow({ lang: "en", kind: "word", text: "cat", translation: "кошка", one_way: "1" }).item.one_way, true);
  assert.equal(I.validateRow({ lang: "lt", kind: "phrase", text: "labas rytas", translation: "доброе утро", one_way: "1" }).item.one_way, true);
});

test("импорт: kind по умолчанию — phrase при любом пробельном символе (в т.ч. переносе)", () => {
  assert.equal(I.validateRow({ lang: "lt", text: "a\nb", translation: "x" }).item.kind, "phrase");
  assert.equal(I.validateRow({ lang: "lt", text: "a b", translation: "x" }).item.kind, "phrase");
  assert.equal(I.validateRow({ lang: "lt", text: "važiuo{{1:k}}", translation: "x" }).item.kind, "word");
});

test("импорт: ошибки разметки в text — строка с ошибкой и номером", () => {
  const csv = [
    "lang,text,translation",
    "lt,važiuo{{1:k}},езжай",        // 2 — норм
    "lt,važiuo{{1:k,езжай",          // 3 — не закрыта
    "lt,važiuo{{4:k}},езжай",        // 4 — N вне диапазона
    "lt,važiuo{{0:k}},езжай",        // 5
    "lt,{{1:a{{2:b}}c}},езжай",      // 6 — вложенность
    "lt,abc}},езжай"                 // 7
  ].join("\n");
  const r = I.planImport(I.parseInput(csv), {});
  assert.equal(r.toInsert.length, 1);
  assert.deepEqual(r.errors.map(e => e.line), [3, 4, 5, 6, 7]);
  assert.ok(r.errors.every(e => /^text: /.test(e.message)));
  assert.match(r.errors[1].message, /от 1 до 3/);
  assert.match(r.errors[0].message, /несбалансированная/);
  assert.match(I.summarize(r), /ошибок: 5/);
});

test("импорт: разметка в translation удаляется с предупреждением, в text остаётся", () => {
  const r = I.planImport(I.parseInput("lang,text,translation\nlt,važiuo{{1:k}},езжай{{2:те}}"), {});
  assert.equal(r.errors.length, 0);
  assert.equal(r.toInsert[0].text, "važiuo{{1:k}}");
  assert.equal(r.toInsert[0].translation, "езжайте");
  assert.equal(r.warnings.length, 1);
  assert.equal(r.warnings[0].line, 2);
  assert.match(r.warnings[0].message, /translation/);
  const only = I.validateRow({ lang: "lt", text: "x", translation: "{{1:}}" });
  assert.match(only.error, /translation/);   // после вырезания пусто — ошибка
});

test("импорт: дубль находится независимо от разметки и переносов", () => {
  const ex = { keys: [dupeKey("lt", "važiuok", "езжай")], texts: ["lt\u0001važiuok"] };
  const r = I.planImport(I.parseInput("lang,text,translation\nlt,važiuo{{1:k}},езжай\nlt,važiuo{{1:k}},ехать"), ex);
  assert.equal(r.skipped.length, 1);
  assert.equal(r.skipped[0].line, 2);
  assert.equal(r.toInsert.length, 1);
  assert.equal(r.newMeanings.length, 1);       // тот же текст, другой перевод
  // дубль внутри самого файла: с разметкой и без
  const r2 = I.planImport(I.parseInput("lang,text,translation\nlt,a\\nb,x\nlt,a b,x"), {});
  assert.equal(r2.toInsert.length, 1);
  assert.equal(r2.skipped.length, 1);
});

test("импорт: JSON с one_way и \\n", () => {
  const r = I.planImport(I.parseInput(JSON.stringify([{ lang: "lt", text: "a\\nb", translation: "x\\ny", one_way: true }])), {});
  assert.equal(r.toInsert[0].text, "a\nb");
  assert.equal(r.toInsert[0].one_way, true);
});

// ---------------------------------------------------------------- озвучка: имена файлов (3)
const AU = require("../public/core/audio.js");
test("audio.plain: разметка и пробелы убираются", () => {
  assert.equal(AU.plain("  He will [[give  up]]\nsmoking. "), "He will give up smoking.");
  assert.equal(AU.plain("va{{1:k}}"), "vak");
});
test("audio.path: зависит от id и текста, не от регистра/пробелов/разметки", () => {
  const a = AU.path("id1", "Give up"), b = AU.path("id1", "  give   UP ");
  assert.equal(a, b);
  assert.notEqual(a, AU.path("id1", "give in"));
  assert.notEqual(a, AU.path("id2", "give up"));
  assert.match(a, /^id1\/[0-9a-f]{14}\.mp3$/);
});
test("audio.url: публичный адрес бакета", () => {
  assert.equal(AU.url("https://x.supabase.co/", "i", "cat"), "https://x.supabase.co/storage/v1/object/public/audio/" + AU.path("i", "cat"));
});
