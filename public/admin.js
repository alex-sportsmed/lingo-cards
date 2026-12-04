/* Админка на Mac: единицы (список, фильтры, правка), импорт, экспорт, настройки. */
(function () {
  "use strict";
  const C = LingoCore, api = window.api, app = document.getElementById("app");

  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === "class") n.className = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else if (k === "value") n.value = v ?? "";
      else if (v !== false && v != null) n.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid.nodeType ? kid : document.createTextNode(kid));
    return n;
  }
  const msg = (cls, text) => el("div", { class: "msg " + cls }, text);
  const DAY = 86400000;

  const state = { tab: "items", items: [], settings: null, filters: { lang: "en", status: "", kind: "", tag: "", q: "", hard: false, nomn: false }, selected: new Set() };

  async function reload() {
    [state.items, state.settings] = await Promise.all([api.items(), api.settings()]);
  }
  const hardThreshold = () => (state.settings && state.settings.hard_threshold) || 3;
  const isHard = it => (it.cards || []).some(c => c.lapses >= hardThreshold());

  /* ------------------------------------------------------------ каркас */
  function shell(content) {
    const last = state.settings && state.settings.last_export_at;
    const stale = !last || Date.now() - new Date(last).getTime() > 30 * DAY;
    const tabs = [["items", "Единицы"], ["import", "Импорт"], ["export", "Экспорт"], ["settings", "Настройки"]];
    app.replaceChildren(
      el("div", { class: "bar" },
        el("div", { class: "seg" }, tabs.map(([k, t]) => el("button", { class: state.tab === k ? "on" : "", onclick: () => { state.tab = k; render(); } }, t))),
        el("span", {}, el("a", { href: "/" }, "Практика"), " · ", el("a", { href: "#", onclick: async e => { e.preventDefault(); await api.signOut(); location.href = "/"; } }, "Выйти"))),
      stale && el("div", { class: "msg warn" }, last ? "Последний экспорт был больше 30 дней назад." : "Экспорт ещё ни разу не делался.", " Сделайте резервную копию во вкладке «Экспорт»."),
      content);
  }
  function render() {
    if (state.tab === "items") return shell(itemsView());
    if (state.tab === "import") return shell(importView());
    if (state.tab === "export") return shell(exportView());
    return shell(settingsView());
  }

  /* ------------------------------------------------------------ единицы */
  function filtered() {
    const f = state.filters, q = C.normalize.norm(f.q);
    return state.items.filter(it =>
      (!f.lang || it.lang === f.lang) && (!f.tag || (it.tags || []).includes(f.tag)) && (!f.status || it.status === f.status) && (!f.kind || it.kind === f.kind) &&
      (!f.hard || isHard(it)) && (!f.nomn || !it.mnemonic) &&
      (!q || it.text_norm.includes(q) || it.translation_norm.includes(q)));
  }
  const allTags = () => [...new Set(state.items.flatMap(i => i.tags || []))].sort((a, b) => a.localeCompare(b, "ru"));
  function sel(options, value, onchange) {
    return el("select", { onchange: e => onchange(e.target.value) }, options.map(([v, t]) => el("option", { value: v, selected: v === value }, t)));
  }
  function itemsView() {
    const f = state.filters, rows = filtered();
    const box = (key, label) => el("label", { style: "display:inline-flex;gap:6px;align-items:center;margin:0" },
      el("input", { type: "checkbox", style: "width:auto", checked: f[key], onchange: e => { f[key] = e.target.checked; render(); } }), label);
    const search = el("input", { placeholder: "Поиск", value: f.q, style: "width:200px", oninput: e => { f.q = e.target.value; clearTimeout(search._t); search._t = setTimeout(() => { render(); document.querySelector("input[placeholder=Поиск]").focus(); }, 250); } });
    const drafts = rows.filter(r => r.status === "draft");
    const selIds = [...state.selected].filter(id => state.items.some(i => i.id === id));
    return el("div", {},
      el("div", { class: "filters" },
        sel([["en", "English"], ["lt", "Lietuvių"]], f.lang, v => { f.lang = v; render(); }),
        sel([["", "Любой статус"], ["active", "Активные"], ["draft", "Черновики"], ["archived", "Архив"]], f.status, v => { f.status = v; render(); }),
        sel([["", "Любой вид"], ["word", "Слова"], ["phrase", "Фразы"], ["expression", "Выражения"]], f.kind, v => { f.kind = v; render(); }),
        sel([["", "Любой тег"], ...allTags().map(t => [t, t])], f.tag, v => { f.tag = v; render(); }),
        box("hard", "Трудные"), box("nomn", "Без мнемоники"), search,
        el("button", { class: "btn", onclick: () => editDialog(null) }, "+ Новая")),
      el("div", { class: "filters" },
        el("span", { class: "counter" }, `Показано ${rows.length} из ${state.items.length}. Выбрано: ${selIds.length}.`),
        el("button", { class: "btn sec", disabled: !drafts.length, onclick: () => { state.selected = new Set(drafts.map(r => r.id)); render(); } }, `Выбрать черновики (${drafts.length})`),
        el("button", { class: "btn sec", onclick: () => { rows.forEach(r => state.selected.add(r.id)); render(); } }, "Выбрать все показанные"),
        el("button", { class: "btn sec", onclick: () => { state.selected.clear(); render(); } }, "Снять выбор"),
        el("button", { class: "btn", disabled: !selIds.length, onclick: () => bulk(selIds, { status: "active" }) }, "Активировать выбранные"),
        el("button", { class: "btn sec", disabled: !selIds.length, onclick: () => bulk(selIds, { status: "archived" }) }, "В архив"),
        el("button", { class: "btn sec", disabled: !selIds.length, onclick: () => removeItems(selIds) }, "Удалить выбранные…"),
        el("button", { class: "btn sec", disabled: !rows.length && !selIds.length, onclick: () => exportSet(selIds.length ? state.items.filter(i => selIds.includes(i.id)) : rows) },
          selIds.length ? `Экспорт выбранных (${selIds.length})` : `Экспорт показанных (${rows.length})`)),
      el("table", {},
        el("thead", {}, el("tr", {}, ["", "Текст", "Перевод", "Яз.", "Вид", "Статус", "Мн.", "Карточки"].map(h => el("th", {}, h)))),
        el("tbody", {}, rows.slice(0, 500).map(it => el("tr", { class: "click", onclick: e => { if (e.target.type !== "checkbox") editDialog(it); } },
          el("td", {}, el("input", { type: "checkbox", style: "width:auto", checked: state.selected.has(it.id), onchange: e => { e.target.checked ? state.selected.add(it.id) : state.selected.delete(it.id); render(); } })),
          el("td", {}, listText(it.text)), el("td", {}, listText(it.translation)), el("td", {}, it.lang),
          el("td", {}, it.kind + (it.subtype ? " / " + it.subtype : "")),
          el("td", {}, el("span", { class: "pill " + it.status }, it.status)),
          el("td", {}, it.mnemonic ? "✓" : ""),
          el("td", {}, (it.cards || []).map(c => `${c.direction === "recognize" ? "→" : "←"}${c.state === "new" ? "нов" : c.interval_days + "д"}`).join(" ") + (isHard(it) ? " ⚠" : "")))))),
      rows.length > 500 && el("div", { class: "note" }, "Показаны первые 500: уточните фильтр."),
      drafts.length ? el("div", { class: "note" }, `Черновиков в выборке: ${drafts.length}.`) : null);
  }

  /* Многострочный текст в списке: «строка1 / строка2 …», без разметки, с обрезкой. */
  function listText(s, max = 80) {
    const t = C.markup.strip(s).split(/\s*\n\s*/).filter(Boolean).join(" / ");
    return t.length > max ? t.slice(0, max - 1) + "…" : t;
  }

  /* Удаление навсегда: единица, её карточки и вся история повторов. Подтверждение обязательно. */
  async function removeItems(ids) {
    const one = ids.length === 1 ? state.items.find(i => i.id === ids[0]) : null;
    const what = one ? `«${listText(one.text, 40)}»` : `${ids.length} ед.`;
    if (!confirm(`Удалить ${what} навсегда?\nВместе с карточками и историей повторений. Отменить нельзя (поможет только резервная копия из вкладки «Экспорт»). Если нужно просто убрать из практики — используйте «В архив».`)) return false;
    try {
      await api.deleteItems(ids);
      ids.forEach(id => state.selected.delete(id));
      await reload(); render(); return true;
    } catch (e) { alert(/permission|denied|42501/i.test(e.message) ? "Нет права на удаление: запустите миграцию 003_delete_items.sql в SQL Editor. (" + e.message + ")" : e.message); return false; }
  }

  async function bulk(ids, patch) {
    try {
      const r = await api.sb.from("items").update(patch).in("id", ids);
      if (r.error) throw new Error(r.error.message);
      state.selected.clear(); await reload(); render();
    } catch (e) { alert(e.message); }
  }

  const lines = v => String(v || "").split("\n").map(s => s.trim()).filter(Boolean);

  function editDialog(it) {
    const isNew = !it;
    const v = it || { lang: "en", kind: "word", subtype: null, text: "", translation: "", examples: [], accepted_answers: [], tags: [], status: "active" };
    const f = {};
    const field = (key, label, node) => { f[key] = node; return el("div", {}, el("label", {}, label), node); };
    const out = el("div", {});
    const preview = el("div", { class: "preview prompt multi" });   // живой предпросмотр лицевой стороны
    const dlg = el("dialog", {},
      el("h1", {}, isNew ? "Новая единица" : "Правка"),
      el("div", { class: "grid2" },
        field("lang", "Язык", sel([["en", "English"], ["lt", "Lietuvių"]], v.lang, () => {})),
        field("kind", "Вид", sel([["word", "слово"], ["phrase", "фраза"], ["expression", "выражение (только en)"]], v.kind, () => {})),
        field("subtype", "Подвид выражения", sel([["", "—"], ["phrasal_verb", "фразовый глагол"], ["collocation", "коллокация"], ["idiom", "идиома"], ["pattern", "конструкция"]], v.subtype || "", () => {})),
        field("status", "Статус", sel([["active", "активна"], ["draft", "черновик"], ["archived", "архив"]], v.status, () => {})),
        el("div", {}, field("text", "Текст (подсветка: {{1:k}} — цвет 1, {{2:…}}, {{3:…}}; только здесь)", el("textarea", { rows: 4, value: v.text })), preview),
        field("translation", "Перевод (разметка не отображается)", el("textarea", { rows: 4, value: v.translation })),
        field("lemma", "Лемма (необязательно)", el("input", { value: v.lemma || "" })),
        field("tags", "Теги через запятую", el("input", { value: (v.tags || []).join(", ") }))),
      el("label", { style: "display:flex;gap:8px;align-items:center;font-size:15px;color:var(--fg)" },
        f.one_way = el("input", { type: "checkbox", style: "width:auto", checked: !!v.one_way }), "Только в одну сторону (одна карточка)"),
      field("examples", "Примеры (по одному в строке; пропуск отметьте [[так]])", el("textarea", { rows: 3, value: (v.examples || []).join("\n") })),
      field("accepted_answers", "Допустимые ответы при вводе (по одному в строке)", el("textarea", { rows: 2, value: (v.accepted_answers || []).join("\n") })),
      field("mnemonic", "Мнемоника", el("textarea", { rows: 2, value: v.mnemonic || "" })),
      field("note", "Заметка", el("textarea", { rows: 2, value: v.note || "" })),
      out,
      el("div", { class: "bar", style: "margin-top:12px" },
        el("button", { class: "btn sec", onclick: () => dlg.close() }, "Отмена"),
        !isNew && el("button", { class: "btn sec", style: "color:var(--bad)", onclick: async () => { if (await removeItems([it.id])) dlg.close(); } }, "Удалить…"),
        el("button", { class: "btn", onclick: save }, "Сохранить")));
    const redraw = () => {
      const bad = C.markup.validate(f.text.value);
      preview.replaceChildren(...C.markup.nodes(f.text.value), ...(bad ? [el("div", { class: "note" }, "⚠ " + bad)] : []));
    };
    f.text.addEventListener("input", redraw); redraw();
    document.body.append(dlg);
    dlg.addEventListener("close", () => dlg.remove());
    dlg.showModal();

    async function save() {
      const row = {
        lang: f.lang.value, kind: f.kind.value, subtype: f.subtype.value || null,
        text: f.text.value.trim(), translation: C.markup.strip(f.translation.value.trim()),
        lemma: f.lemma.value.trim() || null, status: f.status.value,
        examples: lines(f.examples.value), accepted_answers: lines(f.accepted_answers.value),
        mnemonic: f.mnemonic.value.trim() || null, note: f.note.value.trim() || null,
        tags: f.tags.value.split(",").map(s => s.trim()).filter(Boolean)
      };
      // one_way в базу только когда true (приложение работает и до миграции 002); снять флажок можно у уже one_way-единицы
      if (f.one_way.checked || (it && it.one_way)) row.one_way = f.one_way.checked;
      const check = C.importer.validateRow(Object.assign({}, row, { examples: row.examples, accepted_answers: row.accepted_answers, tags: row.tags }));
      if (check.error) { out.replaceChildren(msg("bad", check.error)); return; }
      const warn = C.answers.expressionWarnings(row);
      try {
        if (isNew) await api.insertItems([row]); else await api.updateItem(it.id, row);
        await reload(); dlg.close(); render();
        if (warn.length) alert(warn.join("\n"));
      } catch (e) {
        out.replaceChildren(msg("bad", /duplicate|unique|23505|items_no_dupes/i.test(e.message) ? "Такая единица (тот же текст и перевод) уже есть." : e.message));
      }
    }
  }

  /* ------------------------------------------------------------ импорт */
  const TEMPLATE = `lang,kind,subtype,lemma,text,translation,examples,accepted_answers,mnemonic,note,tags,one_way
en,word,,,constellation,созвездие,The Plough is a well-known [[constellation]].,,конь с телегой,,чтение,
en,expression,phrasal_verb,give up,give up,бросить (привычку),He decided to [[give up]] smoking.,give up|gave up|given up|giving up,,,,
lt,word,,,kava,кофе,,,,,занятие 1,
lt,phrase,,važiuoti,"važiuoti\\nvažiuo{{1:k}}\\nvažiuo{{1:kime}}\\nvažiuo{{1:kite}}","ехать\\nезжай\\nедемте\\nезжайте",,,,повелительное,глаголы,yes
`;
  const CHAT_PROMPT = `Преврати материал ниже в CSV для импорта. Столбцы строго в таком порядке и с такой шапкой:
lang,kind,subtype,lemma,text,translation,examples,accepted_answers,mnemonic,note,tags,one_way
Правила: lang — en или lt; kind — word, phrase или expression (expression только для en; тогда subtype: phrasal_verb, collocation, idiom или pattern); translation — по-русски; списки внутри ячейки разделяй символом |; в examples выделяй пропускаемую часть двойными квадратными скобками [[вот так]]; mnemonic — короткая ассоциация по звучанию (необязательно); значения с запятыми бери в двойные кавычки. Для парадигмы (литовский глагол: все формы одной карточкой) пиши в text и translation формы через последовательность \\n (обратная косая и n), в text выделяй меняющиеся окончания разметкой {{1:окончание}} (номер цвета 1–3, только в text), а в one_way ставь yes; для обычных единиц one_way оставляй пустым. Верни только CSV в одном блоке кода, без пояснений.

Материал:
`;
  function copy(text, btn) { navigator.clipboard.writeText(text).then(() => { const t = btn.textContent; btn.textContent = "Скопировано"; setTimeout(() => (btn.textContent = t), 1200); }); }

  function importView() {
    const ta = el("textarea", { rows: 10, placeholder: "Вставьте CSV или JSON (можно вместе с блоком ```csv)" });
    const file = el("input", { type: "file", accept: ".csv,.json,.txt", style: "width:auto", onchange: async e => { if (e.target.files[0]) ta.value = await e.target.files[0].text(); } });
    const drafts = el("input", { type: "checkbox", checked: true, style: "width:auto" });
    const out = el("div", {});
    let plan = null;
    // группа = тег, который получат все импортируемые строки (в практике выбирается в меню ⚙); по умолчанию — дата и время импорта
    const nowTag = () => { const d = new Date(), p = n => String(n).padStart(2, "0"); return `импорт ${p(d.getDate())}.${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`; };
    const group = el("input", { value: nowTag(), placeholder: "Название группы", list: "groups-list", style: "max-width:280px" });
    const groupsList = el("datalist", { id: "groups-list" }, allTags().map(t => el("option", { value: t })));

    function keysOf() {
      return { keys: state.items.map(i => C.normalize.dupeKey(i.lang, i.text, i.translation)), texts: state.items.map(i => i.lang + "\u0001" + C.normalize.norm(i.text)) };
    }
    function check() {
      plan = null;
      try {
        const rows = C.importer.parseInput(ta.value);
        if (!rows.length) { out.replaceChildren(msg("warn", "Нечего импортировать.")); return; }
        plan = C.importer.planImport(rows, keysOf(), { asDrafts: drafts.checked });
      } catch (e) { out.replaceChildren(msg("bad", "Не удалось разобрать: " + e.message)); return; }
      const list = (title, arr, fmt) => arr.length ? el("details", {}, el("summary", {}, `${title}: ${arr.length}`), el("ul", {}, arr.slice(0, 200).map(x => el("li", {}, fmt(x))))) : null;
      out.replaceChildren(
        msg(plan.errors.length ? "warn" : "ok", C.importer.summarize(plan)),
        list("Ошибки", plan.errors, e => `строка ${e.line}: ${e.message}`),
        list("Пропущены (дубли)", plan.skipped, s => `строка ${s.line}: ${s.text} — ${s.reason}`),
        list("Новое значение уже существующего текста", plan.newMeanings, n => `строка ${n.line}: ${n.text} → ${n.translation}`),
        list("Предупреждения", plan.warnings, w => `строка ${w.line}: ${w.message}`),
        plan.toInsert.length ? el("button", { class: "btn", onclick: run }, `Импортировать ${plan.toInsert.length}`) : null);
    }
    async function run() {
      const gname = group.value.replace(/[,\s]+/g, " ").trim();
      const rows = plan.toInsert.map(r => gname ? { ...r, tags: [...new Set([...(r.tags || []), gname])] } : r); let ok = 0; const fails = [];
      out.replaceChildren(msg("warn", "Идёт запись…"));
      try { await api.insertItems(rows); ok = rows.length; }
      catch {
        for (const r of rows) { try { await api.insertItems([r]); ok++; } catch (e) { fails.push(`${r.text}: ${e.message}`); } }
      }
      await reload(); plan = null;
      out.replaceChildren(msg(fails.length ? "warn" : "ok", `Записано: ${ok}` + (fails.length ? `, не записано: ${fails.length}` : "") + (gname ? `. Группа «${gname}»: в «Единицах» — фильтр «Тег», в практике — меню ⚙.` : "") + (drafts.checked ? " Черновики активируйте во вкладке «Единицы» (фильтр «Черновики»)." : "")),
        fails.length ? el("pre", {}, fails.join("\n")) : null);
    }
    const tbtn = el("button", { class: "btn sec", onclick: () => copy(TEMPLATE, tbtn) }, "Скопировать пример CSV");
    const pbtn = el("button", { class: "btn sec", onclick: () => copy(CHAT_PROMPT, pbtn) }, "Скопировать запрос для чата");
    return el("div", {},
      el("div", { class: "note" }, "Запрос для чата: вставьте его в Claude, ниже добавьте материал (конспект, «Змейку», текст), ответ вставьте сюда."),
      el("div", { class: "filters", style: "margin:8px 0" }, pbtn, tbtn, file),
      ta,
      el("div", { class: "filters", style: "margin-top:8px" },
        el("label", { style: "display:inline-flex;gap:6px;align-items:center;margin:0" }, drafts, "Импортировать как черновики"),
        el("label", { style: "display:inline-flex;gap:6px;align-items:center;margin:0" }, "Группа:", group), groupsList,
        el("button", { class: "btn", onclick: check }, "Проверить")),
      out);
  }

  /* ------------------------------------------------------------ экспорт */
  function csvCell(v) { const s = Array.isArray(v) ? v.join("|") : String(v == null ? "" : v); return /[",\n\r;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
  // Папка экспорта (по умолчанию — папка проекта): выбирается один раз, handle хранится в IndexedDB.
  // Нужен File System Access API (Chrome/Edge на Mac); иначе — обычное скачивание.
  const dirDb = () => new Promise((res, rej) => { const r = indexedDB.open("lingo-admin", 1); r.onupgradeneeded = () => r.result.createObjectStore("kv"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  async function dirGet() { const db = await dirDb(); return new Promise(res => { const r = db.transaction("kv").objectStore("kv").get("exportDir"); r.onsuccess = () => res(r.result || null); r.onerror = () => res(null); }); }
  async function dirSet(h) { const db = await dirDb(); return new Promise(res => { const t = db.transaction("kv", "readwrite"); h ? t.objectStore("kv").put(h, "exportDir") : t.objectStore("kv").delete("exportDir"); t.oncomplete = () => res(); t.onerror = () => res(); }); }
  async function pickDir() { const h = await window.showDirectoryPicker({ id: "lingo-export", mode: "readwrite" }); await dirSet(h); return h; }
  function browserDownload(name, mime, text) {
    const a = el("a", { href: URL.createObjectURL(new Blob([text], { type: mime })), download: name });
    document.body.append(a); a.click(); a.remove();
  }
  // Возвращает имя места, куда сохранено: "папка/файл" или "Загрузки".
  async function download(name, mime, text) {
    if (!window.showDirectoryPicker) { browserDownload(name, mime, text); return "загрузки браузера"; }
    try {
      let h = await dirGet();
      if (h && (await h.requestPermission({ mode: "readwrite" })) !== "granted") h = null;
      if (!h) h = await pickDir();
      const f = await (await h.getFileHandle(name, { create: true })).createWritable();
      await f.write(text); await f.close();
      return "папка «" + h.name + "»";
    } catch (e) {
      if (e && e.name === "AbortError") throw new Error("Папка не выбрана — файл не сохранён.");
      browserDownload(name, mime, text); return "загрузки браузера";
    }
  }
  const stamp = () => new Date().toISOString().slice(0, 10);
  function itemsCsv(items) {
    const cols = C.importer.COLUMNS;
    const cell = (i, c) => csvCell(c === "one_way" ? (i.one_way ? "yes" : "") : i[c]);
    return [cols.join(","), ...items.map(i => cols.map(c => cell(i, c)).join(","))].join("\n") + "\n";
  }
  // Набор — текущая выборка во вкладке «Единицы» в формате импорта; резервной копией не считается.
  function exportSet(items) {
    const f = state.filters;
    const name = [f.tag, f.lang, f.kind, f.status].filter(Boolean).join("-").replace(/[^\p{L}\p{N}-]+/gu, "_") || "set";
    download(`lingo-${name}-${stamp()}.csv`, "text/csv", itemsCsv(items)).catch(e => alert(e.message));
  }
  function exportView() {
    const out = el("div", {});
    const done = async () => { try { state.settings = await api.saveSettings({ last_export_at: new Date().toISOString() }); } catch {} render(); };
    return el("div", {},
      el("p", {}, "Полная копия (единицы, карточки, журнал повторений) в JSON — для резервной копии. CSV содержит только единицы в формате импорта. Отдельный набор (по тегу, языку, виду или выбранные строки) выгружается кнопкой «Экспорт…» во вкладке «Единицы»."),
      el("div", { class: "filters" },
        el("button", { class: "btn", onclick: async () => {
          try { const data = await api.exportAll(); const where = await download(`lingo-backup-${stamp()}.json`, "application/json", JSON.stringify(data, null, 1)); await done(); out.replaceChildren(msg("ok", "Сохранено: " + where)); }
          catch (e) { out.replaceChildren(msg("bad", e.message)); }
        } }, "Скачать JSON (полная копия)"),
        el("button", { class: "btn sec", onclick: async () => {
          try {
            await reload();
            const where = await download(`lingo-items-${stamp()}.csv`, "text/csv", itemsCsv(state.items)); await done(); out.replaceChildren(msg("ok", "Сохранено: " + where));
          } catch (e) { out.replaceChildren(msg("bad", e.message)); }
        } }, "Скачать CSV (единицы)")),
      window.showDirectoryPicker ? el("div", { class: "filters" },
        el("button", { class: "btn sec", onclick: async () => { try { const h = await pickDir(); out.replaceChildren(msg("ok", "Папка экспорта: «" + h.name + "»")); } catch {} } }, "Выбрать папку экспорта"),
        el("span", { class: "note" }, "Выбери папку проекта один раз — дальше файлы пишутся туда сами.")) : null,
      el("p", { class: "note" }, state.settings && state.settings.last_export_at ? "Последний экспорт: " + new Date(state.settings.last_export_at).toLocaleString("ru") : "Экспорт ещё не делался."),
      out);
  }

  /* ------------------------------------------------------------ настройки */
  function settingsView() {
    const s = state.settings || {};
    const num = (key, label, def) => { const i = el("input", { type: "number", min: "0", value: s[key] ?? def }); i.dataset.key = key; return el("div", {}, el("label", {}, label), i); };
    const tz = el("input", { value: s.timezone || "Europe/Vilnius" });
    const out = el("div", {});
    const grid = el("div", { class: "grid2" },
      num("new_per_day_en", "Новых в день, English", 10), num("new_per_day_lt", "Новых в день, Lietuvių", 10),
      num("max_reviews_per_day", "Потолок повторов в день", 200), num("hard_threshold", "Порог «трудной» (число «снова»)", 3),
      num("day_start_hour", "Начало учебного дня (час, 0–23)", 4), el("div", {}, el("label", {}, "Часовой пояс"), tz));
    return el("div", {}, grid, out, el("div", { class: "row", style: "max-width:240px" }, el("button", { class: "btn", onclick: async () => {
      const patch = { timezone: tz.value.trim() };
      grid.querySelectorAll("input[data-key]").forEach(i => { patch[i.dataset.key] = Number(i.value); });
      try { state.settings = await api.saveSettings(patch); out.replaceChildren(msg("ok", "Сохранено.")); }
      catch (e) { out.replaceChildren(msg("bad", e.message)); }
    } }, "Сохранить")), ttsBlock());
  }

  /* ------------------------------------------------------------ озвучка английского (Azure через Worker /api/tts → Storage) */
  function ttsBlock() {
    const A = LingoCore.audio, base = window.LINGO_CONFIG.supabaseUrl;
    const out = el("div", {}), prog = el("div", { class: "note" });
    const wanted = () => {
      const m = new Map();
      for (const it of state.items) {
        if (it.lang !== "en" || it.status === "archived") continue;
        for (const t of [it.text, ...(it.examples || [])]) { const text = A.plain(t); if (text) m.set(A.path(it.id, t), { id: it.id, text }); }
      }
      return m;
    };
    const exists = async p => { try { return (await fetch(`${base}/storage/v1/object/public/audio/${p}`, { method: "HEAD" })).ok; } catch { return false; } };
    const pool = async (list, n, fn) => { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < list.length) await fn(list[i++]); })); };
    const btn = el("button", { class: "btn", onclick: async () => {
      btn.disabled = true; out.replaceChildren(); prog.textContent = "Проверяю, чего не хватает…";
      try {
        const todo = [];
        await pool([...wanted()], 8, async ([p, v]) => { if (!(await exists(p))) todo.push(v); });
        if (!todo.length) { prog.textContent = ""; out.replaceChildren(msg("ok", "Всё озвучено: недостающих файлов нет.")); return; }
        let done = 0; const bad = []; let stop = null;
        const chars = todo.reduce((a, v) => a + v.text.length, 0);
        prog.textContent = `К озвучке: ${todo.length} (${chars} знаков)…`;
        await pool(todo, 2, async v => {
          if (stop) return;
          try {
            const r = await fetch("/api/tts", { method: "POST", headers: { authorization: "Bearer " + await api.token(), "content-type": "application/json" }, body: JSON.stringify({ item_id: v.id, text: v.text }) });
            const j = await r.json().catch(() => ({}));
            if (r.ok && j.ok) { done++; prog.textContent = `Озвучено ${done} из ${todo.length}…`; return; }
            if (j.error === "not_configured") stop = "На сервере не задан ключ Azure (secret AZURE_SPEECH_KEY в Cloudflare).";
            else if (r.status === 401 || r.status === 403) stop = "Нет доступа: войдите заново.";
            else bad.push(`${v.text}: ${j.error || r.status}`);
          } catch (e) { bad.push(`${v.text}: ${e.message}`); }
        });
        prog.textContent = "";
        out.replaceChildren(...[stop && msg("bad", stop), msg(bad.length || stop ? "bad" : "ok", `Готово: ${done} из ${todo.length}.${bad.length ? " Ошибок: " + bad.length + "." : ""}`),
          ...bad.slice(0, 5).map(b => el("div", { class: "note" }, b))].filter(Boolean));
      } catch (e) { prog.textContent = ""; out.replaceChildren(msg("bad", e.message)); }
      finally { btn.disabled = false; }
    } }, "Озвучить недостающее");
    return el("div", { style: "margin-top:28px;max-width:560px" }, el("h3", {}, "Озвучка английского"),
      el("div", { class: "note" }, "Голос Azure (en-GB-SoniaNeural). Озвучиваются слова и примеры неархивных английских единиц, для которых ещё нет файла."),
      el("div", { class: "row", style: "max-width:260px;margin-top:8px" }, btn), prog, out);
  }

  /* ------------------------------------------------------------ запуск */
  async function boot() {
    try {
      const s = await api.session();
      if (!s || !(await api.isOwner())) { location.href = "/"; return; }
      app.replaceChildren(el("div", { class: "center" }, "Загрузка…"));
      await reload(); render();
    } catch (e) { app.replaceChildren(msg("bad", e.message)); }
  }
  boot();
})();
