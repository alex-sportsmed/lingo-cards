/* Разметка цветной подсветки: {{N:фрагмент}}, N = 1..3. Нужна только в поле text (литовская сторона).
   Токен — {{N:…}} без фигурных скобок внутри; вложенность не поддерживается. Всё, что не разобралось
   в токен (незакрытая скобка, N вне 1..3, вложенный токен), остаётся обычным текстом — без падения.
   То же правило вырезания разметки живёт в базе (private.norm) — менять только вместе (см. CLAUDE.md). */
(function (root) {
  "use strict";
  const L = (root.LingoCore = root.LingoCore || {});

  const TOKEN = /\{\{([1-3]):([^{}]*)\}\}/g;

  /* Текст → сегменты [{text, hl}], hl: 0 = без подсветки, 1..3 = цвет. Пустые фрагменты отбрасываются. */
  function parse(text) {
    const s = String(text == null ? "" : text);
    const out = [];
    let last = 0, m;
    TOKEN.lastIndex = 0;
    while ((m = TOKEN.exec(s))) {
      if (m.index > last) out.push({ text: s.slice(last, m.index), hl: 0 });
      if (m[2]) out.push({ text: m[2], hl: Number(m[1]) });
      last = m.index + m[0].length;
    }
    if (last < s.length) out.push({ text: s.slice(last), hl: 0 });
    return out;
  }

  /* Чистый текст: разметка вырезана (используется для перевода, поиска и нормализации). */
  function strip(text) {
    return String(text == null ? "" : text).replace(TOKEN, "$2");
  }

  /* null, если разметка в порядке, иначе текст ошибки. */
  function validate(text) {
    const rest = strip(text);
    if (!/\{\{|\}\}/.test(rest)) return null;
    const bad = /\{\{(\d+):/.exec(rest);
    if (bad && !/^[1-3]$/.test(bad[1])) return `номер подсветки должен быть от 1 до 3 (получено: ${bad[1]})`;
    return "несбалансированная разметка подсветки: ожидается {{1:фрагмент}} (номер 1–3, без вложенности)";
  }

  /* Узлы DOM для показа: обычный текст — текстовые узлы, подсветка — <span class="hlN">.
     Только createElement/createTextNode: разметка из данных никогда не попадает в innerHTML. */
  function nodes(text, doc) {
    const d = doc || root.document;
    return parse(text).map(seg => {
      if (!seg.hl) return d.createTextNode(seg.text);
      const span = d.createElement("span");
      span.className = "hl" + seg.hl;
      span.textContent = seg.text;
      return span;
    });
  }

  L.markup = { parse, strip, validate, nodes, TOKEN_SOURCE: TOKEN.source };
  if (typeof module !== "undefined" && module.exports) module.exports = L.markup;
})(typeof window !== "undefined" ? window : globalThis);
