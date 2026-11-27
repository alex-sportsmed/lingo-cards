"use strict";
// Тесты ядра логики без интерфейса. Запуск: node --test test/core.test.js
const test = require("node:test");
const assert = require("node:assert/strict");

const { norm, dupeKey } = require("../public/core/normalize.js");
const sm2 = require("../public/core/sm2.js");
const A = require("../public/core/answers.js");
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
  assert.deepEqual(sm2.next(fresh, 1), { state: "learning", interval_days: 1, ease: 2.3, reps: 0, lapses: 1 });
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
  assert.equal(sm2.next(rev(2, 1.3), 4).interval_days, 3);     // 2 × 1.3 × 1.3 = 3.38 → 3
});

test("SM-2: ease не падает ниже 1,3; lapses копятся", () => {
  assert.equal(sm2.next(rev(10, 1.3), 1).ease, 1.3);
  assert.equal(sm2.next(rev(10, 1.35), 2).ease, 1.3);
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
