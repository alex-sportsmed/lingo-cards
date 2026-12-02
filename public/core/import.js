/* Пакетный импорт CSV/JSON (требования 4 и 5). Формат — см. спецификацию, раздел 8.
   Требует core/normalize.js и core/markup.js (в браузере — раньше этого файла).
   Чистые функции: разбор → проверка строк → план (что добавить, что пропустить, что с ошибкой).
   Запись в базу делает приложение по плану. */
(function (root) {
  "use strict";
  const L = (root.LingoCore = root.LingoCore || {});
  if (!L.markup && typeof require !== "undefined") require("./markup.js");
  if (!L.normalize && typeof require !== "undefined") require("./normalize.js");

  const COLUMNS = ["lang", "kind", "subtype", "lemma", "text", "translation",
                   "examples", "accepted_answers", "mnemonic", "note", "tags", "one_way"];
  const LIST_FIELDS = ["examples", "accepted_answers", "tags"];
  const KINDS = ["word", "phrase", "expression"];
  const SUBTYPES = ["phrasal_verb", "collocation", "idiom", "pattern"];
  const LANGS = ["en", "lt"];

  /* Ответ чата часто приходит в блоке ```csv … ``` — снимаем ограду. */
  function stripFence(text) {
    const m = /```[a-zA-Z]*\r?\n([\s\S]*?)\r?\n?```/.exec(text);
    return m ? m[1] : text;
  }

  function detectDelimiter(headerLine) {
    const counts = { ",": 0, ";": 0, "\t": 0 };
    let q = false;
    for (const ch of headerLine) {
      if (ch === '"') q = !q;
      else if (!q && ch in counts) counts[ch]++;
    }
    return Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
  }

  /* CSV по RFC 4180: кавычки, запятые и переводы строк внутри кавычек, BOM, CRLF.
     Возвращает массив объектов; у каждого поле __line — номер строки файла, где запись началась. */
  function parseCSV(text) {
    let s = String(text).replace(/^﻿/, "");
    const firstNl = s.search(/\r?\n/);
    const delim = detectDelimiter(firstNl < 0 ? s : s.slice(0, firstNl));
    const rows = [];
    let row = [], field = "", inQ = false, line = 1, startLine = 1;
    const endField = () => { row.push(field); field = ""; };
    const endRow = () => {
      endField();
      if (!(row.length === 1 && row[0].trim() === "")) rows.push({ cells: row, line: startLine });
      row = [];
    };
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (inQ) {
        if (ch === '"') {
          if (s[i + 1] === '"') { field += '"'; i++; } else inQ = false;
        } else { if (ch === "\n") line++; field += ch; }
      } else if (ch === '"' && field === "") {
        inQ = true;
      } else if (ch === delim) {
        endField();
      } else if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && s[i + 1] === "\n") i++;
        endRow(); line++; startLine = line;
      } else {
        field += ch;
      }
    }
    if (field !== "" || row.length) endRow();
    if (!rows.length) return [];
    const header = rows[0].cells.map(h => h.trim().toLowerCase());
    return rows.slice(1).map(r => {
      const o = { __line: r.line };
      header.forEach((h, i) => { o[h] = r.cells[i] == null ? "" : r.cells[i]; });
      return o;
    });
  }

  function parseJSON(text) {
    const data = JSON.parse(text);
    const arr = Array.isArray(data) ? data : (data && Array.isArray(data.items) ? data.items : null);
    if (!arr) throw new Error("JSON: ожидается массив единиц или объект с полем items");
    return arr.map((o, i) => Object.assign({}, o, { __line: i + 1 }));
  }

  /* Вставленный текст → строки. Определяет JSON или CSV сам. */
  function parseInput(text) {
    const s = stripFence(String(text)).trim();
    if (!s) return [];
    return /^[\[{]/.test(s) ? parseJSON(s) : parseCSV(s);
  }

  function toList(v) {
    if (Array.isArray(v)) return v.map(x => String(x).trim()).filter(Boolean);
    return String(v == null ? "" : v).split("|").map(x => x.trim()).filter(Boolean);
  }

  const str = v => (v == null ? "" : String(v).trim());
  /* В ячейках text/translation/note последовательность \n (обратная косая + n) — настоящий перенос строки. */
  const multi = v => str(String(v == null ? "" : v).replace(/\r\n?/g, "\n").replace(/\\n/g, "\n"));

  const YES = ["yes", "true", "1", "да"], NO = ["no", "false", "0", "нет", "n"];
  /* one_way: yes/true/1/да → true; пусто/no/false/0/нет → false; прочее → false с предупреждением. */
  function parseFlag(v) {
    if (v === true) return { value: true };
    if (v === false || v == null) return { value: false };
    const t = String(v).trim().toLowerCase();
    if (!t || NO.includes(t)) return { value: false };
    if (YES.includes(t)) return { value: true };
    return { value: false, warning: `one_way: непонятное значение «${String(v).trim()}», считается «нет»` };
  }

  /* Проверка одной строки. Возвращает { item, warnings } или { error }. */
  function validateRow(row, opts) {
    const o = opts || {};
    const lang = str(row.lang).toLowerCase();
    const text = multi(row.text);
    let translation = multi(row.translation);
    if (!LANGS.includes(lang)) return { error: `lang должен быть en или lt (получено: «${str(row.lang)}»)` };
    if (!text) return { error: "пустой text" };
    if (!translation) return { error: "пустой translation" };
    if (text.length > 300 || translation.length > 300) return { error: "text или translation длиннее 300 символов" };
    const markupError = L.markup.validate(text);
    if (markupError) return { error: "text: " + markupError };
    const warnings = [];
    if (L.markup.strip(translation) !== translation) {
      translation = L.markup.strip(translation);
      warnings.push("в translation разметка подсветки не поддерживается — удалена");
      if (!translation) return { error: "пустой translation (после удаления разметки)" };
    }
    const flag = parseFlag(row.one_way);
    if (flag.warning) warnings.push(flag.warning);

    let kind = str(row.kind).toLowerCase();
    if (!kind) kind = /\s/.test(text) ? "phrase" : "word";
    if (!KINDS.includes(kind)) return { error: `kind должен быть word, phrase или expression (получено: «${kind}»)` };

    let subtype = str(row.subtype).toLowerCase() || null;
    if (kind === "expression") {
      if (lang !== "en") return { error: "выражения (expression) бывают только для en" };
      if (!subtype) return { error: "у expression нужен subtype: " + SUBTYPES.join(", ") };
      if (!SUBTYPES.includes(subtype)) return { error: `неизвестный subtype «${subtype}»` };
    } else if (subtype) {
      return { error: "subtype допустим только у expression" };
    }

    const item = {
      lang, kind, subtype,
      lemma: str(row.lemma) || null,
      text, translation,
      examples: toList(row.examples),
      accepted_answers: toList(row.accepted_answers),
      mnemonic: str(row.mnemonic) || null,
      note: multi(row.note) || null,
      tags: toList(row.tags),
      one_way: flag.value,
      status: o.asDrafts ? "draft" : "active"
    };
    return { item, warnings: warnings.concat(L.answers ? L.answers.expressionWarnings(item) : []) };
  }

  /* План импорта.
     existingKeys: Set ключей дублей уже лежащих единиц (dupeKey);
     existingTexts: Set ключей «язык + текст» — чтобы отметить «новое значение» (тот же текст, другой перевод).
     Возвращает отчёт: добавить / пропустить / ошибки / предупреждения / новые значения. */
  function planImport(rows, existing, opts) {
    const ex = existing || {};
    const keys = new Set(ex.keys || []);
    const texts = new Set(ex.texts || []);
    const report = { toInsert: [], skipped: [], errors: [], warnings: [], newMeanings: [] };
    for (const row of rows) {
      const line = row.__line;
      const v = validateRow(row, opts);
      if (v.error) { report.errors.push({ line, message: v.error }); continue; }
      const it = v.item;
      const key = L.normalize.dupeKey(it.lang, it.text, it.translation);
      if (keys.has(key)) { report.skipped.push({ line, text: it.text, reason: "уже есть (тот же текст и перевод)" }); continue; }
      const textKey = it.lang + "\u0001" + L.normalize.norm(it.text);
      if (texts.has(textKey)) report.newMeanings.push({ line, text: it.text, translation: it.translation });
      keys.add(key); texts.add(textKey);
      report.toInsert.push(it);
      for (const w of v.warnings) report.warnings.push({ line, message: w });
    }
    return report;
  }

  function summarize(report) {
    return `добавлено: ${report.toInsert.length}, пропущено: ${report.skipped.length}, ошибок: ${report.errors.length}`;
  }

  L.importer = { COLUMNS, parseCSV, parseJSON, parseInput, validateRow, planImport, summarize, stripFence };
  if (typeof module !== "undefined" && module.exports) module.exports = L.importer;
})(typeof window !== "undefined" ? window : globalThis);
