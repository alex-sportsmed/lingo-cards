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
  // Подписи только для отображения; в базе остаются word/phrase/…, active/draft/archived
  const KIND = { word: "слово", phrase: "фраза", expression: "выражение" };
  const SUBTYPE = { phrasal_verb: "фразовый глагол", collocation: "коллокация", idiom: "идиома", pattern: "конструкция" };
  const STATUS = { active: "активна", draft: "черновик", archived: "архив" };
  const PAGE = 100;
  const fmtDate = d => new Date(d).toLocaleDateString("ru", { day: "numeric", month: "short", year: "numeric" });

  const state = { tab: "items", items: [], settings: null, filters: { lang: "en", status: "", kind: "", tag: "", q: "", hard: false, nomn: false }, selected: new Set(), sort: { key: "created", dir: -1 }, page: 0, dirty: false, tts: null };

  async function reload() {
    [state.items, state.settings] = await Promise.all([api.items(), api.settings()]);
    state.tts = null;
  }
  const hardThreshold = () => (state.settings && state.settings.hard_threshold) || 6;
  const isHard = it => (it.cards || []).some(c => c.lapses >= hardThreshold());
  const exportStale = () => { const last = state.settings && state.settings.last_export_at; return !last || Date.now() - new Date(last).getTime() > 7 * DAY; };

  /* тост «Сохранено» и т. п. */
  let toastEl = null, toastT = 0;
  function toast(text) {
    if (!toastEl) { toastEl = el("div", { class: "toast", role: "status" }); document.body.append(toastEl); }
    toastEl.textContent = text; toastEl.classList.add("on");
    clearTimeout(toastT); toastT = setTimeout(() => toastEl.classList.remove("on"), 2500);
  }
  window.addEventListener("beforeunload", e => { if (state.dirty) { e.preventDefault(); e.returnValue = ""; } });

  /* ------------------------------------------------------------ каркас */
  const leaveOk = () => !state.dirty || confirm("Есть несохранённые изменения. Уйти без сохранения?");
  function shell(content) {
    const last = state.settings && state.settings.last_export_at;
    const stale30 = !last || Date.now() - new Date(last).getTime() > 30 * DAY;
    const tabs = [["items", "Единицы"], ["import", "Импорт"], ["export", "Экспорт"], ["settings", "Настройки"]];
    app.replaceChildren(...[
      el("div", { class: "bar" },
        el("div", { class: "seg" }, tabs.map(([k, t]) => el("button", { class: state.tab === k ? "on" : "", onclick: () => { if (k !== state.tab && !leaveOk()) return; state.tab = k; render(); } },
          t, k === "export" && exportStale() ? el("i", { class: "dot", title: "Резервная копия устарела", "aria-label": "Резервная копия устарела" }) : null))),
        el("span", { class: "navbtns" },
          el("a", { class: "btn sec go", href: "/", onclick: e => { if (!leaveOk()) e.preventDefault(); } }, "Практика"),
          el("button", { class: "btn sec", onclick: async () => { if (!leaveOk()) return; state.dirty = false; await api.signOut(); location.href = "/"; } }, "Выйти"))),
      stale30 && el("div", { class: "msg warn" }, last ? "Последний экспорт был больше 30 дней назад." : "Экспорт ещё ни разу не делался.", " Сделайте резервную копию во вкладке «Экспорт»."),
      content].filter(Boolean));   // без filter булево false печаталось бы текстом «false»
  }
  function render() {
    state.dirty = false;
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
  // фильтр меняется — выбор и страница сбрасываются: массовое действие не заденет скрытые строки
  function setFilter(k, v) { state.filters[k] = v; state.selected.clear(); state.page = 0; render(); }

  const nextDue = it => { let m = Infinity; for (const c of it.cards || []) if (c.state !== "new") m = Math.min(m, new Date(c.due_at).getTime()); return m; };
  const SORT = { created: it => new Date(it.created_at).getTime() || 0, due: nextDue, text: it => it.text_norm || "" };
  function sortRows(rows) {
    const { key, dir } = state.sort, f = SORT[key];
    return rows.map((r, i) => [r, i, f(r)]).sort((a, b) => {
      if (a[2] === b[2]) return a[1] - b[1];
      if (a[2] === Infinity) return 1; if (b[2] === Infinity) return -1;   // единицы без назначенного повтора всегда в конце
      return (a[2] < b[2] ? -1 : 1) * dir;
    }).map(a => a[0]);
  }
  function cardLines(it) {
    const L = it.lang.toUpperCase(), th = hardThreshold();
    const cards = (it.cards || []).slice().sort((a, b) => (a.direction === "recognize" ? 0 : 1) - (b.direction === "recognize" ? 0 : 1));
    if (!cards.length) return el("span", { class: "note" }, "—");
    return cards.map(c => {
      const dirLabel = c.direction === "recognize" ? `${L}→RU` : `RU→${L}`;
      const days = Math.ceil((new Date(c.due_at).getTime() - Date.now()) / DAY);
      const when = c.state === "new" ? "новая" : days <= 0 ? "пора повторять" : `через ${days} д`;
      const title = c.state === "new" ? "Ещё не изучалась" : "Следующий повтор: " + fmtDate(c.due_at);
      return el("div", { title }, `${dirLabel} · ${when}`, c.lapses >= th ? el("span", { class: "hardtag", title: `Провалов выученной карточки: ${c.lapses}` }, " · трудная") : null);
    });
  }
  function itemsView() {
    const f = state.filters, rows = sortRows(filtered());
    const pages = Math.max(1, Math.ceil(rows.length / PAGE));
    if (state.page >= pages) state.page = pages - 1;
    const shown = rows.slice(state.page * PAGE, (state.page + 1) * PAGE);
    const selIds = rows.filter(r => state.selected.has(r.id)).map(r => r.id);
    const chip = (key, label) => el("button", { type: "button", class: "chip" + (f[key] ? " on" : ""), "aria-pressed": f[key] ? "true" : "false", onclick: () => setFilter(key, !f[key]) }, label);
    const search = el("input", { placeholder: "Поиск", value: f.q, style: "width:200px", oninput: e => { f.q = e.target.value; clearTimeout(search._t); search._t = setTimeout(() => { state.selected.clear(); state.page = 0; render(); document.querySelector("input[placeholder=Поиск]").focus(); }, 250); } });
    const all = el("input", { type: "checkbox", title: "Выбрать все по фильтру", "aria-label": "Выбрать все строки по фильтру", checked: rows.length > 0 && selIds.length === rows.length,
      onchange: e => { if (e.target.checked) rows.forEach(r => state.selected.add(r.id)); else rows.forEach(r => state.selected.delete(r.id)); render(); } });
    all.indeterminate = selIds.length > 0 && selIds.length < rows.length;
    const th = (label, key) => {
      const on = state.sort.key === key;
      return el("th", { class: "sortable", "aria-sort": on ? (state.sort.dir > 0 ? "ascending" : "descending") : "none", title: "Сортировать",
        onclick: () => { state.sort = { key, dir: on ? -state.sort.dir : (key === "created" ? -1 : 1) }; state.page = 0; render(); } }, label, on ? (state.sort.dir > 0 ? " ▲" : " ▼") : "");
    };
    const showLang = !f.lang;
    const counter = rows.length > PAGE
      ? `Показано ${state.page * PAGE + 1}–${state.page * PAGE + shown.length} из ${rows.length} · всего ${state.items.length} во всех языках`
      : `Показано ${rows.length} · всего ${state.items.length} во всех языках`;
    return el("div", {},
      el("div", { class: "filters" },
        sel([["", "Все языки"], ["en", "English"], ["lt", "Lietuvių"]], f.lang, v => setFilter("lang", v)),
        sel([["", "Любой статус"], ...Object.entries(STATUS)], f.status, v => setFilter("status", v)),
        sel([["", "Любой вид"], ...Object.entries(KIND)], f.kind, v => setFilter("kind", v)),
        sel([["", "Любой тег"], ...allTags().map(t => [t, t])], f.tag, v => setFilter("tag", v)),
        chip("hard", "Трудные"), chip("nomn", "Без мнемоники"), search,
        el("button", { class: "btn", onclick: () => editDialog(null) }, "+ Новая")),
      selIds.length ? el("div", { class: "bulk", role: "toolbar", "aria-label": "Действия с выбранными" },
        el("b", {}, `Выбрано: ${selIds.length}`),
        el("button", { class: "btn sec", onclick: () => bulk(selIds, { status: "active" }) }, "Активировать"),
        el("button", { class: "btn sec", onclick: () => bulk(selIds, { status: "archived" }) }, "В архив"),
        el("button", { class: "btn sec", onclick: () => exportSet(state.items.filter(i => selIds.includes(i.id))) }, "Экспорт выбранных"),
        el("button", { class: "btn danger", onclick: () => removeItems(selIds) }, "Удалить…")) : null,
      el("div", { class: "counter", style: "margin-bottom:8px" }, counter),
      el("table", {},
        el("thead", {}, el("tr", {},
          el("th", { class: "chkcol" }, all), th("Текст", "text"), el("th", {}, "Перевод"), showLang ? el("th", {}, "Яз.") : null, el("th", {}, "Вид"), el("th", {}, "Статус"),
          el("th", { title: "Есть мнемоника" }, "Мн."), th("Карточки", "due"), th("Добавлено", "created"), el("th", {}, ""))),
        el("tbody", {}, shown.map(it => el("tr", { class: "click", onclick: e => { if (!e.target.closest("input")) editDialog(it); } },
          el("td", { class: "chkcol" }, el("input", { type: "checkbox", "aria-label": "Выбрать строку", checked: state.selected.has(it.id), onchange: e => { e.target.checked ? state.selected.add(it.id) : state.selected.delete(it.id); render(); } })),
          el("td", {}, listText(it.text)), el("td", {}, listText(it.translation)), showLang ? el("td", {}, it.lang) : null,
          el("td", {}, (KIND[it.kind] || it.kind) + (it.subtype ? " / " + (SUBTYPE[it.subtype] || it.subtype) : "")),
          el("td", {}, el("span", { class: "pill " + it.status }, STATUS[it.status] || it.status)),
          el("td", { title: it.mnemonic ? "Есть мнемоника" : "" }, it.mnemonic ? "✓" : ""),
          el("td", {}, cardLines(it)),
          el("td", { class: "note", style: "white-space:nowrap" }, it.created_at ? fmtDate(it.created_at) : ""),
          el("td", {}, el("span", { class: "edit", title: "Править", "aria-hidden": "true" }, "✎")))))),
      pages > 1 ? el("div", { class: "filters", style: "margin-top:12px;align-items:center" },
        el("button", { class: "btn sec", disabled: state.page === 0, onclick: () => { state.page--; render(); } }, "← Назад"),
        el("span", { class: "counter" }, `Страница ${state.page + 1} из ${pages}`),
        el("button", { class: "btn sec", disabled: state.page >= pages - 1, onclick: () => { state.page++; render(); } }, "Вперёд →")) : null);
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
      el("label", { class: "chk" },
        f.one_way = el("input", { type: "checkbox", checked: !!v.one_way }), "Только в одну сторону (одна карточка)"),
      field("examples", "Примеры (по одному в строке; пропуск отметьте [[так]])", el("textarea", { rows: 3, value: (v.examples || []).join("\n") })),
      field("accepted_answers", "Допустимые ответы при вводе (по одному в строке)", el("textarea", { rows: 2, value: (v.accepted_answers || []).join("\n") })),
      field("mnemonic", "Мнемоника", el("textarea", { rows: 2, value: v.mnemonic || "" })),
      field("note", "Заметка", el("textarea", { rows: 2, value: v.note || "" })),
      out,
      el("div", { class: "bar", style: "margin-top:12px" },
        el("button", { class: "btn sec", onclick: () => dlg.close() }, "Отмена"),
        !isNew && el("button", { class: "btn danger", onclick: async () => { if (await removeItems([it.id])) dlg.close(); } }, "Удалить…"),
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
  function copy(text, btn) { navigator.clipboard.writeText(text).then(() => { const t = btn.textContent; btn.textContent = "Скопировано"; setTimeout(() => (btn.textContent = t), 1200); }); }

  function importView() {
    const ta = el("textarea", { rows: 10, placeholder: "Вставьте CSV или JSON (можно вместе с блоком ```csv) или перетащите сюда файл" });
    const fileName = el("span", { class: "note" }, "");
    const loadFile = async f => { if (!f) return; ta.value = await f.text(); fileName.textContent = f.name; resetPlan(); };
    const picker = el("input", { type: "file", accept: ".csv,.json,.txt", hidden: true, onchange: async e => { await loadFile(e.target.files[0]); e.target.value = ""; } });
    const fbtn = el("button", { class: "btn sec", type: "button", onclick: () => picker.click() }, "Выбрать файл");
    const zone = el("div", { class: "dropzone" }, ta);
    // подсветка зоны, пока над ней тащат файл
    let depth = 0;
    const isFiles = e => e.dataTransfer && [...(e.dataTransfer.types || [])].includes("Files");
    zone.addEventListener("dragenter", e => { if (isFiles(e)) { e.preventDefault(); depth++; zone.classList.add("over"); } });
    zone.addEventListener("dragover", e => { if (isFiles(e)) e.preventDefault(); });
    zone.addEventListener("dragleave", () => { depth = Math.max(0, depth - 1); if (!depth) zone.classList.remove("over"); });
    zone.addEventListener("drop", async e => { if (!isFiles(e)) return; e.preventDefault(); depth = 0; zone.classList.remove("over"); await loadFile(e.dataTransfer.files[0]); });
    const drafts = el("input", { type: "checkbox", checked: true });
    const out = el("div", {});
    let plan = null;
    // тег, который получат все импортируемые строки (в практике выбирается в меню ⚙); по умолчанию — дата и время импорта
    const nowTag = () => { const d = new Date(), p = n => String(n).padStart(2, "0"); return `импорт ${p(d.getDate())}.${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`; };
    const group = el("input", { value: nowTag(), placeholder: "Тег", list: "groups-list", style: "width:280px" });
    const groupsList = el("datalist", { id: "groups-list" }, allTags().map(t => el("option", { value: t })));
    const checkBtn = el("button", { class: "btn", onclick: () => check() }, "Проверить");
    function resetPlan() { plan = null; out.replaceChildren(); checkBtn.className = "btn"; }
    ta.addEventListener("input", resetPlan);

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
      checkBtn.className = plan.toInsert.length ? "btn sec" : "btn";   // основная кнопка экрана — «Импортировать», пока есть что импортировать
      out.replaceChildren(
        msg(plan.errors.length ? "warn" : "ok", `Новых: ${plan.toInsert.length} · дубликатов (уже есть, пропущены): ${plan.skipped.length} · ошибок: ${plan.errors.length}`),
        list("Ошибки", plan.errors, e => `строка ${e.line}: ${e.message}`),
        list("Дубликаты: тот же текст и перевод уже есть", plan.skipped, s => `строка ${s.line}: ${s.text}`),
        list("Тот же текст, другой перевод (импортируется как новое значение)", plan.newMeanings, n => `строка ${n.line}: ${n.text} → ${n.translation}`),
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
      await reload(); plan = null; checkBtn.className = "btn";
      out.replaceChildren(msg(fails.length ? "warn" : "ok", `Записано: ${ok}` + (fails.length ? `, не записано: ${fails.length}` : "") + (gname ? `. Тег «${gname}»: в «Единицах» — фильтр «Тег», в практике — меню ⚙.` : "") + (drafts.checked ? " Черновики активируйте во вкладке «Единицы» (фильтр «Статус» → «черновик», чекбокс в заголовке таблицы)." : "")),
        fails.length ? el("pre", {}, fails.join("\n")) : null);
    }
    const tbtn = el("button", { class: "btn sec", onclick: () => copy(TEMPLATE, tbtn) }, "Скопировать пример CSV");
    return el("div", {},
      el("div", { class: "filters", style: "margin:0 0 8px;align-items:center" }, fbtn, fileName, picker, tbtn),
      zone,
      el("div", { class: "filters", style: "margin-top:8px;align-items:flex-end" },
        el("label", { class: "chk", style: "min-height:46px" }, drafts, "Импортировать как черновики"),
        el("div", {}, el("label", {}, "Тег"), group), groupsList,
        checkBtn),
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
    const last = state.settings && state.settings.last_export_at;
    return el("div", {},
      el("p", { class: "note" }, "JSON — полная копия (единицы, карточки, журнал повторений); CSV — только единицы в формате импорта."),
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
      window.showDirectoryPicker ? el("div", { class: "filters", style: "align-items:center" },
        el("button", { class: "btn sec", onclick: async () => { try { const h = await pickDir(); out.replaceChildren(msg("ok", "Папка экспорта: «" + h.name + "»")); } catch {} } }, "Выбрать папку экспорта"),
        el("span", { class: "note" }, "Выбери папку проекта один раз — дальше файлы пишутся туда сами.")) : null,
      el("p", { class: "note" }, "Последний экспорт: ",
        last ? el("span", { class: exportStale() ? "stale" : "" }, new Date(last).toLocaleString("ru") + (exportStale() ? " — больше 7 дней назад" : "")) : el("span", { class: "stale" }, "ещё не делался")),
      out);
  }

  /* ------------------------------------------------------------ настройки */
  function settingsView() {
    const s = state.settings || {};
    const inputs = {};
    const num = (key, label, def, min, max, unit) => {
      const i = el("input", { type: "number", min, max, step: "1", value: s[key] ?? def, style: "width:120px" });
      inputs[key] = i;
      return el("div", {}, el("label", {}, label), el("div", { class: "numrow" }, i, el("span", { class: "unit" }, unit)));
    };
    let zones = []; try { zones = Intl.supportedValuesOf("timeZone"); } catch { /* старый браузер */ }
    const curTz = s.timezone || "Europe/Vilnius";
    if (!zones.includes(curTz)) zones = [curTz, ...zones];
    const tz = el("select", { style: "max-width:280px" }, zones.map(z => el("option", { value: z, selected: z === curTz }, z)));
    const out = el("div", {});
    const grid = el("div", { class: "grid2" },
      num("new_per_day_en", "Новых в день, English", 3, 0, 200, "в день"),
      num("new_per_day_lt", "Новых в день, Lietuvių", 3, 0, 200, "в день"),
      num("new_block_threshold", "Не давать новые, если к повторению больше", 70, 0, 10000, "карточек"),
      num("hard_threshold", "Порог «трудной» (провалов выученной карточки)", 6, 1, 20, "раз"),
      num("day_start_hour", "Начало учебного дня", 4, 0, 23, "ч"),
      el("div", {}, el("label", {}, "Часовой пояс"), tz));
    const snap = () => JSON.stringify([...Object.values(inputs).map(i => i.value), tz.value]);
    let base = snap();
    const save = el("button", { class: "btn", disabled: true, onclick: async () => {
      const bad = Object.values(inputs).find(i => !i.validity.valid || i.value === "");
      if (bad) { out.replaceChildren(msg("bad", `Недопустимое значение: допустимо от ${bad.min} до ${bad.max}.`)); bad.focus(); return; }
      const patch = { timezone: tz.value };
      for (const [k, i] of Object.entries(inputs)) patch[k] = Number(i.value);
      save.disabled = true;
      try {
        try { state.settings = await api.saveSettings(patch); }
        catch (e) {
          if (!/new_block_threshold/.test(e.message)) throw e;
          delete patch.new_block_threshold;   // миграция 006 ещё не запущена: остальное сохраняем
          state.settings = await api.saveSettings(patch);
          out.replaceChildren(msg("warn", "Порог «не давать новые» не сохранён: запустите миграцию 006_load_rules.sql."));
          base = snap(); state.dirty = false; toast("Сохранено (без порога)"); return;
        }
        base = snap(); state.dirty = false; out.replaceChildren(); toast("Сохранено");
      } catch (e) { out.replaceChildren(msg("bad", e.message)); sync(); }
    } }, "Сохранить");
    const sync = () => { state.dirty = snap() !== base; save.disabled = !state.dirty; };
    grid.addEventListener("input", sync); grid.addEventListener("change", sync);
    return el("div", {}, grid, el("div", { style: "margin-top:12px" }, save), out, ttsBlock());
  }

  /* ------------------------------------------------------------ озвучка английского (Azure через Worker /api/tts → Storage) */
  function ttsBlock() {
    const A = LingoCore.audio, base = window.LINGO_CONFIG.supabaseUrl;
    const out = el("div", {});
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
    const approx = n => n >= 1000 ? `~${(n / 1000).toFixed(1).replace(".", ",")} тыс. символов` : `~${n} символов`;
    const btn = el("button", { class: "btn sec", disabled: true, onclick: () => run() }, "Озвучить недостающее");
    const label = () => {
      const todo = state.tts || [];
      btn.textContent = todo.length ? `Озвучить недостающее (${todo.length} · ${approx(todo.reduce((a, v) => a + v.text.length, 0))})` : "Озвучить недостающее (всё озвучено)";
      btn.disabled = !todo.length;
    };
    async function scan() {
      btn.disabled = true; btn.textContent = "Озвучить недостающее (считаю…)";
      const todo = [];
      try { await pool([...wanted()], 8, async ([p, v]) => { if (!(await exists(p))) todo.push(v); }); } catch { /* нет связи — считаем нулём */ }
      state.tts = todo; label();
    }
    async function run() {
      const todo = state.tts || []; if (!todo.length) return;
      btn.disabled = true; out.replaceChildren();
      let done = 0, tried = 0; const bad = []; let stop = null;
      btn.textContent = `Озвучиваю 0/${todo.length}…`;
      await pool(todo, 2, async v => {
        if (stop) return;
        try {
          const r = await fetch("/api/tts", { method: "POST", headers: { authorization: "Bearer " + await api.token(), "content-type": "application/json" }, body: JSON.stringify({ item_id: v.id, text: v.text }) });
          const j = await r.json().catch(() => ({}));
          if (r.ok && j.ok) done++;
          else if (j.error === "not_configured") stop = "На сервере не задан ключ Azure (secret AZURE_SPEECH_KEY в Cloudflare).";
          else if (r.status === 401 || r.status === 403) stop = "Нет доступа: войдите заново.";
          else bad.push(`${v.text}: ${j.error || r.status}`);
        } catch (e) { bad.push(`${v.text}: ${e.message}`); }
        tried++; btn.textContent = `Озвучиваю ${tried}/${todo.length}…`;
      });
      out.replaceChildren(...[stop && msg("bad", stop),
        msg(bad.length || stop ? "bad" : "ok", `Готово: озвучено ${done} из ${todo.length}${bad.length ? `, ошибок: ${bad.length}` : ""}.`),
        ...bad.slice(0, 5).map(b => el("div", { class: "note" }, b))].filter(Boolean));
      scan();
    }
    if (state.tts) label(); else scan();
    return el("div", { style: "margin-top:28px;max-width:560px" }, el("h3", {}, "Озвучка английского"),
      el("div", { class: "note" }, "Голос Azure (en-GB-SoniaNeural). Озвучиваются слова и примеры неархивных английских единиц, для которых ещё нет файла."),
      el("div", { style: "margin-top:8px" }, btn), out);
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
