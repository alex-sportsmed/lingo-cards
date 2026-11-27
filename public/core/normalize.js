/* Нормализация текста для поиска дублей. Должна давать то же, что private.norm() в базе
   (проверяется тестом test/test_norm_equiv.py): нижний регистр, прямые апострофы,
   без точки / ! / ? / … в конце, одиночные пробелы. Диакритика сохраняется (ą č ę ė į š ų ū ž). */
(function (root) {
  "use strict";
  const L = (root.LingoCore = root.LingoCore || {});

  function norm(t) {
    return String(t == null ? "" : t)
      .replace(/[’‘`´]/g, "'")
      .toLowerCase()
      .trim()
      .replace(/[.!?…]+$/, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  /* Ключ дубля: язык + текст + перевод (требование 4). */
  function dupeKey(lang, text, translation) {
    return [lang, norm(text), norm(translation)].join("\u0001");
  }

  L.normalize = { norm, dupeKey };
  if (typeof module !== "undefined" && module.exports) module.exports = L.normalize;
})(typeof window !== "undefined" ? window : globalThis);
