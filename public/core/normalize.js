/* Нормализация текста для поиска дублей. Должна давать то же, что private.norm() в базе
   (проверяется тестом test/test_norm_equiv.py): разметка подсветки {{N:…}} вырезана, нижний регистр,
   прямые апострофы, любые пробельные символы (в т.ч. переносы строк) = одиночный пробел,
   без точки / ! / ? / … в конце. Диакритика сохраняется (ą č ę ė į š ų ū ž).
   Порядок шагов такой же, как в private.norm. Требует core/markup.js (в браузере — раньше этого файла). */
(function (root) {
  "use strict";
  const L = (root.LingoCore = root.LingoCore || {});

  const M = L.markup || (typeof require !== "undefined" ? require("./markup.js") : null);

  function norm(t) {
    return M.strip(t)
      .replace(/[’‘`´]/g, "'")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim()
      .replace(/[.!?…]+$/, "")
      .trim();
  }

  /* Ключ дубля: язык + текст + перевод (требование 4). */
  function dupeKey(lang, text, translation) {
    return [lang, norm(text), norm(translation)].join("\u0001");
  }

  L.normalize = { norm, dupeKey };
  if (typeof module !== "undefined" && module.exports) module.exports = L.normalize;
})(typeof window !== "undefined" ? window : globalThis);
