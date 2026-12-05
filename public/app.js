/* Экран практики (телефон). Все тексты вставляются через textContent — разметки из данных не бывает. */
(function () {
  "use strict";
  const S = window.S, A = LingoCore.answers, SM = LingoCore.sm2, M = LingoCore.markup, api = window.api;
  const app = document.getElementById("app");

  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === "class") n.className = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) n.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid.nodeType ? kid : document.createTextNode(kid));
    return n;
  }
  const mount = (...kids) => { app.replaceChildren(...kids.flat().filter(Boolean)); window.scrollTo(0, 0); };

  /* ---------------------------------------------------------------- вход */
  function loginView(error) {
    const email = el("input", { type: "email", placeholder: S.login.email, autocomplete: "username", value: localStorage.getItem("lingo.email") || "" });
    const pass = el("input", { type: "password", placeholder: S.login.password, autocomplete: "current-password" });
    const msg = el("div", {});
    const go = el("button", { class: "btn", onclick: async () => {
      try {
        go.disabled = true; msg.replaceChildren();
        await api.signInPassword(email.value.trim(), pass.value);
        localStorage.setItem("lingo.email", email.value.trim());
        boot();
      } catch (e) { msg.replaceChildren(el("div", { class: "msg bad" }, S.login.fail + e.message)); }
      finally { go.disabled = false; }
    } }, S.login.signin);
    pass.addEventListener("keydown", e => { if (e.key === "Enter") go.click(); });
    mount(el("h1", {}, S.appName), error && el("div", { class: "msg bad" }, error),
      el("div", { class: "row" }, email, pass, go), msg);
  }


  /* ---------------------------------------------------------------- произношение (только English, только озвученные файлы) */
  const ls = { get(k, d) { try { return localStorage.getItem(k) || d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} } };
  const hasAudio = () => typeof window.Audio !== "undefined" && !!(window.LINGO_CONFIG && window.LINGO_CONFIG.supabaseUrl) && !!(window.LingoCore && LingoCore.audio);
  const canSpeak = c => c.lang === "en" && hasAudio();
  /* Файл Azure → Supabase Storage (scripts/tts_sync.mjs). Встроенный синтез iPhone не используется: нет файла — тишина, кнопка тускнеет. */
  const missing = new Map();   // адрес → когда не нашли; через 2 минуты пробуем снова (файл мог появиться после запуска скрипта)
  const isMissing = u => { const t = missing.get(u); if (t && Date.now() - t < 120000) return true; missing.delete(u); return false; };
  let playing = null;
  function speak(text, c, btn) {
    const t = (text || "").replace(/\s+/g, " ").trim();
    if (!t || !c || !c.item_id || !hasAudio()) return;
    if (playing) { try { playing.pause(); } catch {} playing = null; }
    const url = LingoCore.audio.url(window.LINGO_CONFIG.supabaseUrl, c.item_id, t);
    const on = v => { if (btn) btn.classList.toggle("playing", v); };
    if (btn) btn.classList.remove("nofile");
    if (isMissing(url)) { if (btn) btn.classList.add("nofile"); return; }
    let done = false;
    const fail = () => { on(false); if (done) return; done = true; missing.set(url, Date.now()); if (btn) btn.classList.add("nofile"); };
    const a = new Audio(url);
    playing = a;
    a.addEventListener("error", fail, { once: true });
    a.addEventListener("playing", () => on(true));
    a.addEventListener("ended", () => on(false));
    a.addEventListener("pause", () => on(false));
    on(true);
    const pr = a.play();
    if (pr && pr.catch) pr.catch(e => { if (!e || (e.name !== "NotAllowedError" && e.name !== "AbortError")) fail(); else on(false); });   // AbortError — мы сами прервали (повторное нажатие/автозвук), это не «нет файла»
  }
  /* Обычный динамик (с волнами, без перечёркивания); состояние «играет» — класс .playing; зона касания 44×44 */
  function speakerIcon() {
    const NS = "http://www.w3.org/2000/svg";
    const mk = (tag, a) => { const n = document.createElementNS(NS, tag); for (const k in a) n.setAttribute(k, a[k]); return n; };
    const svg = mk("svg", { viewBox: "0 0 24 24", width: "22", height: "22", "aria-hidden": "true", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round" });
    svg.append(mk("path", { d: "M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4z", fill: "currentColor" }), mk("path", { class: "w1", d: "M15.5 9a4 4 0 0 1 0 6" }), mk("path", { class: "w2", d: "M18.2 6.2a8 8 0 0 1 0 11.6" }));
    return svg;
  }
  const spkBtn = (text, c) => el("button", { class: "spk", type: "button", "aria-label": S.sound.play,
    onpointerdown: e => e.stopPropagation(), onclick: e => { e.stopPropagation(); speak(text, c, e.currentTarget); } }, speakerIcon());
  const autoOn = () => ls.get("lingo.auto", "1") === "1";
  const autoText = () => `${S.sound.auto}: ${autoOn() ? S.sound.on : S.sound.off}`;

  /* ---------------------------------------------------------------- сессия практики */
  // Последний выбранный язык запоминается на устройстве; по умолчанию (и если там старое «Все») — English.
  const savedLang = (() => { try { const v = localStorage.getItem("lingo.lang"); return v === "lt" ? "lt" : "en"; } catch { return "en"; } })();
  const savedGroup = (() => { try { return localStorage.getItem("lingo.group") || ""; } catch { return ""; } })();
  const st = { group: savedGroup, groups: {}, lang: savedLang, queue: [], pool: [], turn: 0, cur: null, t0: 0, loaded: false, shift: 0, total: 0, done: 0, counts: {} };

  /* Подсказки направлений и «Коснись карточки…» — только первые 3 сессии (запуск приложения = сессия). */
  let sessionNo = 0, sessionCounted = false;
  function countSession() {
    if (sessionCounted) return;
    sessionCounted = true;
    sessionNo = (parseInt(ls.get("lingo.sessions", "0"), 10) || 0) + 1;
    ls.set("lingo.sessions", String(sessionNo));
  }
  const showHints = () => sessionNo <= 3;

  function setGroup(g) { st.group = g; try { g ? localStorage.setItem("lingo.group", g) : localStorage.removeItem("lingo.group"); } catch {} }

  async function load() {
    mount(el("div", { class: "center" }, S.session.loading));
    try {
      await commitHold();
      await api.flush();
      // многострочные и размеченные единицы в варианты «выбора из 4» не годятся
      if (!st.pool.length) st.pool = (await api.pool()).filter(p => !isRich(p));
      const other = st.lang === "en" ? "lt" : "en";
      st.groups = await api.groups().catch(() => st.groups);
      // группа, которой нет у активных единиц этого языка (удалена, архив, смена языка), сбрасывается
      if (st.group && !(st.groups[st.lang] || []).some(g => g[0] === st.group)) setGroup("");
      const [q, qo] = await Promise.all([api.queue(st.lang, st.shift, st.group), api.queue(other, st.shift, st.group).catch(() => null)]);
      st.queue = q; st.total = q.length; st.done = 0;
      st.counts = { [st.lang]: q.length, [other]: qo ? qo.length : null };
      countSession();
      next();
    } catch (e) { mount(el("div", { class: "msg bad" }, e.message)); }
  }

  /* Интервал для плашки: 1 д, 3 д, 1,5 мес, 1,2 г */
  function fmtInterval(days) {
    const num = x => String(Math.round(x * 10) / 10).replace(".", ",");
    if (days < 30) return `${days} ${S.unit.d}`;
    if (days < 365) return `${num(days / 30)} ${S.unit.mon}`;
    return `${num(days / 365)} ${S.unit.y}`;
  }

  /* Шапка: переключатель языков со счётчиками, ⚙, тонкая полоса прогресса сессии. */
  function header() {
    const remaining = st.queue.length + (st.cur ? 1 : 0);
    const seg = el("div", { class: "seg" }, [["en", S.nav.en], ["lt", S.nav.lt]].map(([v, t]) => {
      const n = v === st.lang ? remaining : st.counts[v];
      return el("button", { class: st.lang === v ? "on" : "", onclick: () => { st.lang = v; try { localStorage.setItem("lingo.lang", v); } catch {} load(); } }, n == null ? t : `${t} ${n}`);
    }));
    const pct = st.total ? Math.min(100, Math.round(st.done / st.total * 100)) : 100;
    const prog = el("div", { class: "prog", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": String(st.total), "aria-valuenow": String(st.done) }, el("i", { style: `width:${pct}%` }));
    const chip = st.group ? el("button", { class: "chip", type: "button", onclick: async () => { setGroup(""); await commitHold(); load(); } }, `${S.group.chip}: ${st.group} ✕`) : null;
    return [el("div", { class: "bar" }, seg, el("button", { class: "gear", type: "button", "aria-label": S.menu.title, onclick: openMenu }, "⚙︎")), chip, prog];
  }

  /* Выбор группы (тега) для тренировки: «Все» — обычная очередь с лимитами. */
  function groupPicker(close) {
    const list = st.groups[st.lang] || [];
    if (!list.length) return null;
    const s = el("select", { "aria-label": S.group.title, onchange: async () => { setGroup(s.value); close(); await commitHold(); load(); } },
      el("option", { value: "" }, S.group.all),
      list.map(([t, n]) => el("option", { value: t, selected: t === st.group }, `${t} (${n})`)));
    return el("label", { class: "note" }, S.group.title, s);
  }

  /* Меню ⚙: админка, автозвук, выход (с подтверждением). */
  function openMenu() {
    if (document.querySelector(".sheet")) return;
    const close = () => sheet.remove();
    const auto = el("button", { class: "btn sec", type: "button", onclick: () => { ls.set("lingo.auto", autoOn() ? "0" : "1"); auto.textContent = autoText(); } }, autoText());
    const pend = api.pending().length;
    const sheet = el("div", { class: "sheet", onclick: e => { if (e.target === sheet) close(); } },
      el("div", { class: "panel" },
        groupPicker(close),
        el("a", { class: "btn sec", href: "/admin.html" }, S.nav.admin),
        hasAudio() && auto,
        el("button", { class: "btn sec", type: "button", onclick: async () => {
          if (!window.confirm(S.menu.confirmLogout)) return;
          close(); await commitHold(); await api.signOut(); boot();
        } }, S.nav.logout),
        pend ? el("div", { class: "note" }, S.session.pending + pend) : null,
        el("button", { class: "btn sec", type: "button", onclick: close }, S.menu.close)));
    document.body.append(sheet);
  }

  function next() {
    st.cur = st.queue.shift() || null;
    if (!st.cur) return mount(header(), el("div", { class: "center" }, el("h1", {}, S.session.done), el("div", { class: "note" }, S.session.doneSub),
      el("button", { class: "btn", style: "margin-top:16px", onclick: () => { st.shift += 1; load(); } }, S.session.resetDay),
      el("div", { class: "note", style: "margin-top:6px" }, S.session.resetDayHint)));
    st.t0 = Date.now();
    renderCard();
  }

  /* «Богатый» текст: перенос строки или подсветка {{N:…}}. */
  const isRich = c => /\n/.test(c.text) || /\n/.test(c.translation) || M.strip(c.text) !== c.text;
  /* Парадигма: единица «в одну сторону» или многострочная/размеченная — только флип, лицевая сторона с подсветкой. */
  const isMulti = c => c.one_way === true || isRich(c);

  /* Подсветка только в text; в translation разметка вырезается. Узлы строятся через DOM (без innerHTML). */
  function sides(c) {
    const rec = c.direction === "recognize";
    const txt = () => M.nodes(c.text), tr = () => M.strip(c.translation);
    return { prompt: rec ? txt() : tr(), answer: rec ? tr() : txt(), answerPlain: rec ? M.strip(c.translation) : M.strip(c.text) };
  }

  /* Упражнения с вводом текста (typed, cloze) пока отключены (03.12.2026); true — вернуть. */
  const TYPING = false;

  function exerciseFor(c) {
    if (c._ex) return c._ex;                          // перерисовка той же карточки не должна менять упражнение и сдвигать счётчик
    if (isMulti(c)) return (c._ex = { ex: "flip", choice: null });
    let choice = null;
    if (c.lang === "en" && c.direction === "recognize") choice = A.buildChoice(c, c.direction, st.pool);   // выбор есть только у recognize
    const ex = A.pickExercise(c, c.direction, { turn: st.turn++, canChoice: !!choice, typing: TYPING });
    return (c._ex = { ex, choice });
  }

  /* Лицевая сторона: без мнемоники. Оборот: ответ, затем (мелким курсивом) мнемоника, примеры, заметка. */
  function details(c, full) {
    if (!full) return [];
    const mn = c.mnemonic && el("div", { class: "mn" }, c.mnemonic);
    const ex = (c.examples || []).map(x => el("div", { class: "ex" }, x.replace(/\[\[([^\]]+?)\]\]/g, "$1")));
    const note = c.note && el("div", { class: "note" }, c.note);
    // у парадигмы на обороте: перевод, затем заметка, затем мнемоника
    return (isMulti(c) ? [note, mn, ex] : [mn, ex, note]).flat().filter(Boolean);   // без null/false: native append превращает их в текст
  }

  /* ---------------------------------------------------------------- оценка смахиванием и отмена */
  /* ← снова, ↓ трудно, → хорошо, ↑ легко. Интервалы на плашке и подсказках считает та же SM.next, что пишет оценку. */
  const DIRS = [["left", SM.AGAIN, () => S.session.again], ["down", SM.HARD, () => S.session.hard], ["right", SM.GOOD, () => S.session.good], ["up", SM.EASY, () => S.session.easy]];
  function ratingOpts(c, allowed) {
    const out = {};
    for (const [dir, rating, label] of DIRS) if (allowed.includes(rating)) out[dir] = { dir, rating, text: `${label()} · ${fmtInterval(SM.next(c, rating).interval_days)}` };
    return out;
  }
  const H_FRAC = 0.30, V_FRAC = 0.38;   // порог: 30% ширины экрана по горизонтали, 38% высоты карточки по вертикали (вниз «Трудно» случайно не срабатывает)
  function enableSwipe(box, opts, pick) {
    let p0 = null, moved = false, armed = false, dir = null;
    const badge = el("div", { class: "sw-badge" }), edge = el("div", { class: "sw-edge" });
    box.append(edge, badge);
    box.classList.add("swipe");
    const thr = d => d === "left" || d === "right" ? Math.max(40, Math.round(window.innerWidth * H_FRAC)) : Math.max(60, Math.round(box.offsetHeight * V_FRAC));
    // направление — по преобладающей оси; близкая к диагонали траектория направления не имеет
    const dirOf = (dx, dy) => {
      const ax = Math.abs(dx), ay = Math.abs(dy);
      if (Math.max(ax, ay) < 8) return null;
      if (ax >= ay * 1.3) return dx < 0 ? "left" : "right";
      if (ay >= ax * 1.3) return dy < 0 ? "up" : "down";
      return null;
    };
    const clear = () => { armed = false; dir = null; box.classList.remove("dragging"); box.removeAttribute("data-dir"); badge.style.opacity = "0"; edge.style.opacity = "0"; };
    const paint = (dx, dy) => {
      box.style.transform = `translate(${dx}px,${dy}px) rotate(${Math.max(-12, Math.min(12, dx / 22))}deg)`;
      dir = dirOf(dx, dy);
      const o = dir && opts[dir];
      if (!o) return clear();
      const prog = Math.min(1, Math.abs(dir === "left" || dir === "right" ? dx : dy) / thr(dir));
      armed = prog >= 1;
      box.classList.add("dragging"); box.dataset.dir = o.dir;   // цвет по оценке, а не по стороне
      badge.textContent = o.text;
      badge.style.opacity = armed ? "1" : String(0.15 + 0.45 * prog);   // до порога полупрозрачная, после — непрозрачная
      edge.style.opacity = String(0.25 + 0.75 * prog);
    };
    const reset = () => { box.style.transition = "transform .18s"; box.style.transform = ""; clear(); };
    box.addEventListener("pointerdown", e => {
      if (e.button > 0 || (e.target.closest && e.target.closest(".spk"))) return;
      p0 = { x: e.clientX, y: e.clientY }; moved = false;
      box.style.transition = "none";
      try { box.setPointerCapture(e.pointerId); } catch {}
    });
    box.addEventListener("pointermove", e => {
      if (!p0) return;
      const dx = e.clientX - p0.x, dy = e.clientY - p0.y;
      if (!moved && Math.hypot(dx, dy) < 6) return;
      moved = true; paint(dx, dy);
    });
    box.addEventListener("pointerup", e => {
      if (!p0) return;
      const dx = e.clientX - p0.x, dy = e.clientY - p0.y, was = moved;
      p0 = null;
      try { box.releasePointerCapture(e.pointerId); } catch {}   // до pick(): карточка тут же заменяется, а захват за удалённым узлом на iOS «съедает» первое касание следующей
      if (was) paint(dx, dy);
      if (was && armed && dir && opts[dir]) pick(dir); else reset();   // за порогом — оценка, вернул к центру — отмена
    });
    box.addEventListener("pointercancel", e => { p0 = null; try { box.releasePointerCapture(e.pointerId); } catch {} reset(); });
  }

  /* Касание по pointerup, а не по click: на iOS после смахивания первый click по следующей карточке терялся.
     click остаётся запасным путём (клавиатура, мышь без pointer-событий); повтор после pointerup гасится. */
  function onTap(node, fn) {
    let p = null, fired = 0;
    node.addEventListener("pointerdown", e => { p = { x: e.clientX, y: e.clientY }; });
    node.addEventListener("pointercancel", () => { p = null; });
    node.addEventListener("pointerup", e => {
      const q = p; p = null;
      if (q && Math.hypot(e.clientX - q.x, e.clientY - q.y) < 10) { fired = Date.now(); fn(e); }
    });
    node.addEventListener("click", e => { if (Date.now() - fired > 700) fn(e); });
  }

  /* ВРЕМЕННО: диагностика потерянного касания (убрать после разбора). Журнал событий в углу экрана. */
  (() => {
    const box = document.createElement("pre");
    box.style.cssText = "position:fixed;bottom:0;left:0;right:0;z-index:99;margin:0;padding:2px 6px 24px;font:10px/1.25 monospace;color:#9f9;background:rgba(0,0,0,.75);pointer-events:none;white-space:pre-wrap";
    document.body.append(box);
    const log = [], t0 = Date.now();
    const d = n => n ? (n.tagName || "?").toLowerCase() + (n.className && n.className.baseVal === undefined ? "." + String(n.className).split(" ").join(".") : "") : "-";
    for (const t of ["pointerdown", "pointerup", "pointercancel", "lostpointercapture", "click", "touchstart", "touchend", "touchcancel"])
      document.addEventListener(t, e => {
        log.push(`${((Date.now() - t0) / 1000).toFixed(1)} ${t} ${d(e.target)}`);
        if (log.length > 14) log.shift();
        box.textContent = log.join("\n");
      }, true);
  })();

  /* Тост «Отменить»: оценка применяется на экране сразу, а запись в базу — через 3 с (или сразу при уходе из приложения). */
  const UNDO_MS = 3000;
  let hold = null;                                  // { rec, card, requeued, timer }
  let toastEl = null, toastTimer = null;
  function showToast(text, onUndo) {
    if (!toastEl) { toastEl = el("div", { class: "toast", role: "status" }); document.body.append(toastEl); }
    clearTimeout(toastTimer);
    toastEl.replaceChildren(el("span", onUndo ? { class: "nw" } : {}, text), ...(onUndo ? [el("button", { type: "button", onclick: onUndo }, S.undo.undo)] : []));
    toastEl.classList.add("on");
    if (!onUndo) toastTimer = setTimeout(hideToast, 4000);
  }
  function hideToast() { clearTimeout(toastTimer); if (toastEl) toastEl.classList.remove("on"); }

  function commitHold() {
    const h = hold;
    if (!h) return Promise.resolve();
    hold = null; clearTimeout(h.timer); hideToast();
    return api.review(h.rec).catch(e => showToast(S.undo.failed + e.message));   // review() сохраняет отметку в localStorage синхронно, до сети
  }
  function undo() {
    const h = hold;
    if (!h) return;
    hold = null; clearTimeout(h.timer); hideToast();
    if (h.requeued) {                                // «снова» ставила копию в конец очереди — убрать
      const i = st.queue.indexOf(h.requeued);
      if (i >= 0) st.queue.splice(i, 1); else if (st.cur === h.requeued) st.cur = null;
    } else st.done = Math.max(0, st.done - 1);
    if (st.cur) st.queue.unshift(st.cur);
    st.cur = h.card; st.t0 = Date.now();
    renderCard();
  }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") commitHold(); });
  window.addEventListener("pagehide", () => { commitHold(); });

  function renderCard() {
    const c = st.cur, { ex, choice } = exerciseFor(c), { prompt, answer, answerPlain } = sides(c);
    const multi = isMulti(c) ? " multi" : "";
    const box = el("div", { class: "card" + (multi ? " para" : "") });
    let clozeP = null, spk = null;
    // 🔊 в углу карточки: у recognize английское видно сразу; у produce и cloze кнопка появляется вместе с ответом
    const addSpk = text => { if (spk) spk.remove(); spk = spkBtn(text, c); box.classList.add("has-spk"); box.append(spk); };
    const afterAnswer = () => {
      if (!canSpeak(c)) return;
      const t = ex === "cloze" && clozeP ? clozeP.before + clozeP.target + clozeP.after : M.strip(c.text);
      if (c.direction === "produce" || ex === "cloze") addSpk(t);
      if (autoOn()) speak(t, c, spk);
    };
    if (canSpeak(c) && c.direction === "recognize" && ex !== "cloze") addSpk(M.strip(c.text));
    const actions = el("div", { class: "row" });
    const show = () => mount(header(), box, actions);

    // Включает оценку смахиванием: подсказки по сторонам (первые 3 сессии) и плашка при перетаскивании.
    const arm = (allowed, answerText) => {
      const opts = ratingOpts(c, allowed);
      // после неверного ответа оценка одна — «снова»; смахнуть можно в любую сторону, подсказка и цвет — у левой
      if (allowed.length === 1) for (const [d] of DIRS) if (!opts[d]) opts[d] = opts.left;
      enableSwipe(box, opts, d => finish(ex, opts[d].rating, answerText));
    };
    const verdict = (ok, text, input) => {
      box.append(el("div", { class: "msg " + (ok ? "ok" : "bad") }, ok ? S.session.correct : S.session.wrong + answerPlain),
        ...details(c, true));
      actions.replaceChildren();
      arm(ok ? [SM.GOOD, SM.EASY] : [SM.AGAIN], text);
      if (input) input.disabled = true;
      afterAnswer();
    };

    if (ex === "flip") {
      // Флип: касание карточки показывает ответ, отдельной кнопки нет.
      box.classList.add("tap");
      actions.replaceChildren(...[showHints() && el("div", { class: "swipe-hint dim" }, S.session.tapHint)].filter(Boolean));
      const prompt_el = el("div", { class: "prompt" + multi }, prompt);
      box.append(prompt_el, ...details(c, false));
      onTap(box, () => {
        if (!box.classList.contains("tap")) return;
        box.classList.remove("tap");
        box.classList.add("flipped");
        actions.replaceChildren();
        const ltLines = c.text.split("\n"), ruLines = M.strip(c.translation).split("\n");
        if (multi && c.direction === "recognize" && ltLines.length === ruLines.length) {
          // парадигма: под каждой литовской формой — её перевод (мельче, другим цветом)
          const pairs = ltLines.map((l, i) => el("div", { class: "pl" }, el("div", { class: "lt" }, M.nodes(l)), el("div", { class: "tr" }, ruLines[i])));
          prompt_el.replaceChildren(...pairs);
          box.append(...details(c, true));
        } else {
          prompt_el.classList.add("q-dim");          // вопрос уходит на второй план, ответ крупный
          box.append(el("div", { class: "sep" }), el("div", { class: "answer" + multi }, answer), ...details(c, true));
        }
        arm([SM.AGAIN, SM.HARD, SM.GOOD, SM.EASY], null);
        afterAnswer();
      });
    } else if (ex === "typed") {
      const input = el("input", { autocomplete: "off", autocapitalize: "off", autocorrect: "off", spellcheck: "false", placeholder: S.session.yourAnswer });
      const targets = c.direction === "produce" ? [c.text, ...(c.accepted_answers || [])] : [c.translation];
      const check = () => verdict(A.checkAnswer(input.value, targets), input.value, input);
      input.addEventListener("keydown", e => { if (e.key === "Enter") check(); });
      box.append(el("div", { class: "prompt" }, prompt), input, ...details(c, false));
      actions.replaceChildren(el("button", { class: "btn", onclick: check }, S.session.check),
        el("button", { class: "btn sec", onclick: () => verdict(false, "", input) }, S.session.show));
      setTimeout(() => input.focus(), 50);
    } else if (ex === "choice") {
      box.append(el("div", { class: "prompt" }, choice.prompt), ...details(c, false));
      const opts = choice.options.map((o, i) => el("button", { class: "opt" }, o));
      opts.forEach((btn, i) => onTap(btn, () => {
        if (btn.disabled) return;
        const o = choice.options[i];
        opts.forEach((b, j) => { b.disabled = true; if (j === choice.correctIndex) b.classList.add("right"); });
        const ok = i === choice.correctIndex;
        if (!ok) opts[i].classList.add("wrong");
        verdict(ok, o, null);
      }));
      box.append(el("div", { class: "row" }, opts));
      actions.replaceChildren();
    } else {                                                        // cloze
      const p = A.parseCloze(A.pickClozeExample(c));
      const input = el("input", { autocomplete: "off", autocapitalize: "off", autocorrect: "off", spellcheck: "false", placeholder: S.session.gap });
      const targets = A.clozeAnswers(c, p);
      const check = () => verdict(A.checkAnswer(input.value, targets), input.value, input);
      input.addEventListener("keydown", e => { if (e.key === "Enter") check(); });
      box.append(
        el("div", { class: "prompt", style: "font-size:22px" }, p.before, el("span", { class: "gap" }, " "), p.after),
        el("div", { class: "note" }, c.translation), input, ...details(c, false));
      actions.replaceChildren(el("button", { class: "btn", onclick: check }, S.session.check),
        el("button", { class: "btn sec", onclick: () => verdict(false, "", input) }, S.session.show));
      setTimeout(() => input.focus(), 50);
      c._clozeAnswer = p.target; clozeP = p;
    }
    show();
  }

  /* Оценка применяется локально сразу (следующая карточка), запись — по таймеру/уходу из приложения; «Отменить» возвращает карточку.
     Выбран отложенный коммит, а не откат на сервере: журнал reviews «только insert», а apply_review двигает состояние карточки —
     откатывать пришлось бы через новую функцию в базе; отложенная запись ничего в базе не меняет. */
  function finish(exercise, rating, answerText) {
    const c = st.cur, n = SM.next(c, rating);
    const rec = {
      id: crypto.randomUUID(), card_id: c.card_id, reviewed_at: new Date().toISOString(), exercise, rating,
      answer: answerText || null, duration_ms: Date.now() - st.t0, ...n
    };
    commitHold();                                                   // предыдущая оценка записывается сразу, тост относится только к последней
    let requeued = null;
    if (rating === SM.AGAIN) { requeued = { ...c, ...n, is_new: false, _ex: null }; st.queue.push(requeued); }   // повтор в этой же сессии (в памяти)
    else st.done += 1;
    hold = { rec, card: c, requeued, timer: setTimeout(commitHold, UNDO_MS) };
    const label = DIRS.find(d => d[1] === rating)[2]();
    showToast(`${S.undo.saved}${label} · ${fmtInterval(n.interval_days)}`, undo);
    st.cur = null;
    next();
  }

  /* ---------------------------------------------------------------- запуск */
  async function boot() {
    try {
      const s = await api.session();
      if (!s) return loginView();
      if (!(await api.isOwner())) { await api.signOut(); return loginView(S.login.notOwner); }
      load();
    } catch (e) { loginView(e.message); }
  }

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
    // Вышла новая версия оболочки: открытая вкладка/PWA перезагружается один раз, чтобы не жить на старом коде.
    if (navigator.serviceWorker.controller) {
      let reloaded = false;
      navigator.serviceWorker.addEventListener("controllerchange", () => { if (!reloaded) { reloaded = true; location.reload(); } });
    }
  }
  boot();
})();
