/* Проверка ответов и построение упражнений (требования 6 и 8).
   Только английский: ввод ответа, выбор из 4, пропуск в предложении (cloze).
   Для литовского приложение показывает одну флип-карточку. */
(function (root) {
  "use strict";
  const L = (root.LingoCore = root.LingoCore || {});

  /* Для сравнения ввода: регистр, пунктуация и вид апострофа не важны. */
  function normAnswer(s) {
    return String(s == null ? "" : s)
      .replace(/[’‘`´]/g, "'")
      .toLowerCase()
      .replace(/[.,!?;:…"“”()]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function checkAnswer(input, targets) {
    const a = normAnswer(input);
    if (!a) return false;
    return targets.some(t => normAnswer(t) === a);
  }

  /* ---- cloze: пример с разметкой [[…]] ---- */
  const MARK = /\[\[([^\]]+?)\]\]/;

  function hasMarkup(example) { return MARK.test(String(example || "")); }

  /* Один пропуск на карточку: первый размеченный фрагмент; остальные [[…]] остаются обычным текстом. */
  function parseCloze(example) {
    const s = String(example || "");
    const m = MARK.exec(s);
    if (!m) return null;
    const plain = t => t.replace(/\[\[([^\]]+?)\]\]/g, "$1");
    return {
      before: plain(s.slice(0, m.index)),
      target: m[1].trim(),
      after: plain(s.slice(m.index + m[0].length))
    };
  }

  /* Пример для пропуска: первый пример с разметкой, иначе null. */
  function pickClozeExample(item) {
    for (const ex of item.examples || []) if (hasMarkup(ex)) return ex;
    return null;
  }

  function clozeAnswers(item, parsed) {
    return [parsed.target, ...(item.accepted_answers || [])];
  }

  /* Предупреждение при сохранении (требование 6): выражение без разметки ни в одном примере. */
  function expressionWarnings(item) {
    const w = [];
    if (item.kind === "expression" && !(item.examples || []).some(hasMarkup)) {
      w.push("У выражения нет примера с разметкой [[…]]: пропуск (cloze) построить не из чего.");
    }
    return w;
  }

  /* ---- выбор из 4 ---- */
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* item: что спрашиваем; pool: активные английские единицы (включая item);
     direction: recognize — выбрать перевод, produce — выбрать английский текст.
     Если отвлекающих меньше 3 — вернёт null (упражнение пропускается). */
  function buildChoice(item, direction, pool, rng) {
    const rand = rng || Math.random;
    const field = direction === "recognize" ? "translation" : "text";
    const correct = item[field];
    const seen = new Set([L.normalize.norm(correct)]);
    const candidates = [];
    for (const o of pool) {
      if (o.id === item.id || o.lang !== item.lang) continue;
      const v = o[field], k = L.normalize.norm(v);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      candidates.push({ v, same: o.kind === item.kind });
    }
    if (candidates.length < 3) return null;
    // сначала того же вида (слово к слову, выражение к выражению), затем остальные
    const shuffled = candidates.map(c => ({ c, r: rand() })).sort((x, y) => x.r - y.r).map(x => x.c);
    const chosen = [...shuffled.filter(c => c.same), ...shuffled.filter(c => !c.same)].slice(0, 3).map(c => c.v);
    const options = [correct, ...chosen].map(v => ({ v, r: rand() })).sort((x, y) => x.r - y.r).map(x => x.v);
    return {
      prompt: direction === "recognize" ? item.text : item.translation,
      options,
      correctIndex: options.indexOf(correct)
    };
  }

  /* Какое упражнение показать. Литовский — всегда флип. Английский: recognize → флип или выбор,
     produce → ввод; cloze — если у единицы есть пример с разметкой. Выбор возвращается через
     round-robin по счётчику показа, чтобы не зависеть от случайности (проверяемо тестом).
     opts.typing === false выключает упражнения с вводом (typed, cloze): produce → флип,
     у recognize меню сжимается до flip/choice. */
  function pickExercise(item, direction, opts) {
    const o = opts || {};
    if (item.lang !== "en") return "flip";
    const typing = o.typing !== false;                 // ввод ответа (typed, cloze) можно отключить: opts.typing = false
    const canCloze = typing && !!pickClozeExample(item);
    const turn = o.turn | 0;
    if (!typing && direction === "produce") return "flip";
    if (direction === "produce") return canCloze && turn % 2 === 1 ? "cloze" : "typed";
    const menu = ["flip", "choice"].concat(canCloze ? ["cloze"] : []);
    const ex = menu[turn % menu.length];
    if (ex === "choice" && !o.canChoice) return "flip";
    return ex;
  }

  L.answers = {
    normAnswer, checkAnswer, hasMarkup, parseCloze, pickClozeExample, clozeAnswers,
    expressionWarnings, buildChoice, pickExercise, mulberry32
  };
  if (typeof module !== "undefined" && module.exports) module.exports = L.answers;
})(typeof window !== "undefined" ? window : globalThis);
