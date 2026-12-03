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


  /* ---------------------------------------------------------------- произношение (встроенный синтез iPhone, только English) */
  const ls = { get(k, d) { try { return localStorage.getItem(k) || d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} } };
  const hasTTS = () => typeof window.speechSynthesis !== "undefined" && typeof window.SpeechSynthesisUtterance !== "undefined";
  const hasAudio = () => typeof window.Audio !== "undefined" && !!(window.LINGO_CONFIG && window.LINGO_CONFIG.supabaseUrl) && !!(window.LingoCore && LingoCore.audio);
  const canSpeak = c => c.lang === "en" && (hasTTS() || hasAudio());
  function pickVoice(accent) {
    const norm = l => (l || "").replace("_", "-").toLowerCase();
    const vs = (speechSynthesis.getVoices() || []).filter(v => norm(v.lang) === accent.toLowerCase());
    const rank = v => (/premium/i.test(v.name) ? 0 : /enhanced|improved/i.test(v.name) ? 1 : 2) * 2 + (v.localService ? 0 : 1);
    return vs.sort((a, b) => rank(a) - rank(b))[0] || null;
  }
  /* Сначала озвученный файл (Azure → Supabase Storage, scripts/tts_sync.mjs); нет файла — синтез iPhone. */
  const missing = new Map();   // адрес → когда не нашли; через 2 минуты пробуем снова (файл мог появиться после запуска скрипта)
  const isMissing = u => { const t = missing.get(u); if (t && Date.now() - t < 120000) return true; missing.delete(u); return false; };
  let playing = null;
  function speak(text, c) {
    const t = (text || "").replace(/\s+/g, " ").trim();
    if (!t) return;
    if (playing) { try { playing.pause(); } catch {} playing = null; }
    if (hasTTS()) speechSynthesis.cancel();
    if (c && c.item_id && hasAudio()) {
      const url = LingoCore.audio.url(window.LINGO_CONFIG.supabaseUrl, c.item_id, t);
      if (!isMissing(url)) {
        let done = false;
        const fallback = () => { if (done) return; done = true; missing.set(url, Date.now()); synth(t); };
        const a = new Audio(url);
        playing = a;
        a.addEventListener("error", fallback, { once: true });
        const pr = a.play();
        if (pr && pr.catch) pr.catch(e => { if (!e || e.name !== "NotAllowedError") fallback(); });
        return;
      }
    }
    synth(t);
  }
  function synth(t) {
    if (!hasTTS()) return;
    const accent = ls.get("lingo.accent", "en-GB");
    const u = new SpeechSynthesisUtterance(t);
    u.lang = accent; u.rate = 0.9;
    const v = pickVoice(accent); if (v) u.voice = v;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
  }
  const spkBtn = (text, c) => el("button", { class: "spk", type: "button", "aria-label": S.sound.play, onclick: e => { e.stopPropagation(); speak(text, c); } }, "🔊");
  const accText = () => `${S.sound.accent}: ${ls.get("lingo.accent", "en-GB") === "en-GB" ? "GB" : "US"}`;
  const autoText = () => `${S.sound.auto}: ${ls.get("lingo.auto", "1") === "1" ? S.sound.on : S.sound.off}`;

  /* ---------------------------------------------------------------- сессия практики */
  // Последний выбранный язык запоминается на устройстве; по умолчанию (и если там старое «Все») — English.
  const savedLang = (() => { try { const v = localStorage.getItem("lingo.lang"); return v === "lt" ? "lt" : "en"; } catch { return "en"; } })();
  const st = { lang: savedLang, queue: [], pool: [], turn: 0, cur: null, t0: 0, loaded: false, shift: 0 };

  async function load() {
    mount(el("div", { class: "center" }, S.session.loading));
    try {
      await api.flush();
      // многострочные и размеченные единицы в варианты «выбора из 4» не годятся
      if (!st.pool.length) st.pool = (await api.pool()).filter(p => !isRich(p));
      st.queue = await api.queue(st.lang, st.shift);
      next();
    } catch (e) { mount(el("div", { class: "msg bad" }, e.message)); }
  }

  function header() {
    const seg = el("div", { class: "seg" }, [["en", S.nav.en], ["lt", S.nav.lt]].map(([v, t]) =>
      el("button", { class: st.lang === v ? "on" : "", onclick: () => { st.lang = v; try { localStorage.setItem("lingo.lang", v); } catch {} load(); } }, t)));
    const pend = api.pending().length;
    return el("div", { class: "bar" }, seg,
      el("span", { class: "counter" }, `${S.session.left}: ${st.queue.length + (st.cur ? 1 : 0)}`),
      pend ? el("span", { class: "counter" }, S.session.pending + pend) : null);
  }
  function footer() {
    const acc = el("a", { href: "#", onclick: e => { e.preventDefault(); ls.set("lingo.accent", ls.get("lingo.accent", "en-GB") === "en-GB" ? "en-US" : "en-GB"); acc.textContent = accText(); } }, accText());
    const auto = el("a", { href: "#", onclick: e => { e.preventDefault(); ls.set("lingo.auto", ls.get("lingo.auto", "1") === "1" ? "0" : "1"); auto.textContent = autoText(); } }, autoText());
    return el("div", { class: "bar foot" },
      el("a", { href: "/admin.html" }, S.nav.admin),
      hasTTS() && acc, (hasTTS() || hasAudio()) && auto,
      el("a", { href: "#", onclick: e => { e.preventDefault(); st.shift += 1; load(); } }, S.session.resetDay),
      el("a", { href: "#", onclick: async e => { e.preventDefault(); await api.signOut(); boot(); } }, S.nav.logout));
  }

  function next() {
    st.cur = st.queue.shift() || null;
    if (!st.cur) return mount(header(), el("div", { class: "center" }, el("h1", {}, S.session.done), el("div", { class: "note" }, S.session.doneSub),
      el("button", { class: "btn sec", style: "margin-top:16px", onclick: () => { st.shift += 1; load(); } }, S.session.resetDay),
      el("div", { class: "note", style: "margin-top:6px" }, S.session.resetDayHint)), footer());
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

  function exerciseFor(c) {
    if (isMulti(c)) return { ex: "flip", choice: null };
    let choice = null;
    if (c.lang === "en") choice = A.buildChoice(c, c.direction, st.pool);
    const ex = A.pickExercise(c, c.direction, { turn: st.turn++, canChoice: !!choice });
    return { ex, choice };
  }

  function details(c, full) {
    const mn = c.mnemonic && (full || c.is_new) && el("div", { class: "mn" }, `${S.session.mnemonic}: ${c.mnemonic}`);
    const ex = full && (c.examples || []).map(x => el("div", { class: "ex" }, x.replace(/\[\[([^\]]+?)\]\]/g, "$1")));
    const note = full && c.note && el("div", { class: "note" }, c.note);
    // у парадигмы на обороте: перевод, затем заметка, затем мнемоника
    return (isMulti(c) ? [note, mn, ex] : [mn, ex, note]).flat().filter(Boolean);   // без null/false: native append превращает их в текст
  }

  function renderCard() {
    const c = st.cur, { ex, choice } = exerciseFor(c), { prompt, answer, answerPlain } = sides(c);
    const multi = isMulti(c) ? " multi" : "";
    const box = el("div", { class: "card" });
    let clozeP = null, spk = null;
    // 🔊 в углу карточки: у recognize английское видно сразу; у produce и cloze кнопка появляется вместе с ответом
    const addSpk = text => { if (spk) spk.remove(); spk = spkBtn(text, c); box.classList.add("has-spk"); box.append(spk); };
    const afterAnswer = () => {
      if (!canSpeak(c)) return;
      const t = ex === "cloze" && clozeP ? clozeP.before + clozeP.target + clozeP.after : M.strip(c.text);
      if (c.direction === "produce" || ex === "cloze") addSpk(t);
      if (ls.get("lingo.auto", "1") === "1") speak(t, c);
    };
    if (canSpeak(c) && c.direction === "recognize" && ex !== "cloze") addSpk(M.strip(c.text));
    const actions = el("div", { class: "row" });
    const show = () => mount(header(), box, actions, footer());

    const rateRow = (allowEasy, answerText) => {
      actions.className = allowEasy ? "row four" : "row";
      actions.replaceChildren(...(allowEasy
        ? [["again", 1, S.session.again], ["hard", 2, S.session.hard], ["good", 3, S.session.good], ["easy", 4, S.session.easy]]
        : [["again", 1, S.session.next]]).map(([cls, r, t]) => el("button", { class: "btn " + cls, onclick: () => finish(ex, r, answerText) }, t)));
    };
    const verdict = (ok, text, input) => {
      box.append(el("div", { class: "msg " + (ok ? "ok" : "bad") }, ok ? S.session.correct : S.session.wrong + answerPlain),
        ...details(c, true));
      actions.className = "row";
      actions.replaceChildren(...(ok
        ? [el("button", { class: "btn good", onclick: () => finish(ex, 3, text) }, S.session.good),
           el("button", { class: "btn easy", onclick: () => finish(ex, 4, text) }, S.session.easy)]
        : [el("button", { class: "btn again", onclick: () => finish(ex, 1, text) }, S.session.next)]));
      if (input) input.disabled = true;
      afterAnswer();
    };

    if (ex === "flip") {
      // Флип: касание карточки показывает ответ, отдельной кнопки нет.
      box.classList.add("tap");
      const prompt_el = el("div", { class: "prompt" + multi }, prompt);
      box.append(prompt_el, ...details(c, false));
      box.addEventListener("click", () => {
        if (!box.classList.contains("tap")) return;
        box.classList.remove("tap");
        const ltLines = c.text.split("\n"), ruLines = M.strip(c.translation).split("\n");
        if (multi && c.direction === "recognize" && ltLines.length === ruLines.length) {
          // парадигма: под каждой литовской формой — её перевод (мельче, другим цветом)
          const pairs = ltLines.map((l, i) => el("div", { class: "pl" }, el("div", { class: "lt" }, M.nodes(l)), el("div", { class: "tr" }, ruLines[i])));
          prompt_el.replaceChildren(...pairs);
          box.append(...details(c, true));
        } else {
          box.append(el("hr", { style: "width:100%;border:0;border-top:1px solid var(--line)" }), el("div", { class: "answer" + multi }, answer), ...details(c, true));
        }
        rateRow(true, null);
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
      const opts = choice.options.map((o, i) => el("button", { class: "opt", onclick: () => {
        opts.forEach((b, j) => { b.disabled = true; if (j === choice.correctIndex) b.classList.add("right"); });
        const ok = i === choice.correctIndex;
        if (!ok) opts[i].classList.add("wrong");
        verdict(ok, o, null);
      } }, o));
      box.append(el("div", { class: "row" }, opts));
      actions.replaceChildren();
    } else {                                                        // cloze
      const p = A.parseCloze(A.pickClozeExample(c));
      const input = el("input", { autocomplete: "off", autocapitalize: "off", autocorrect: "off", spellcheck: "false", placeholder: S.session.gap });
      const targets = A.clozeAnswers(c, p);
      const check = () => verdict(A.checkAnswer(input.value, targets), input.value, input);
      input.addEventListener("keydown", e => { if (e.key === "Enter") check(); });
      box.append(
        el("div", { class: "prompt", style: "font-size:22px" }, p.before, el("span", { class: "gap" }, " "), p.after),
        el("div", { class: "note" }, c.translation), input, ...details(c, false));
      actions.replaceChildren(el("button", { class: "btn", onclick: check }, S.session.check),
        el("button", { class: "btn sec", onclick: () => verdict(false, "", input) }, S.session.show));
      setTimeout(() => input.focus(), 50);
      c._clozeAnswer = p.target; clozeP = p;
    }
    show();
  }

  async function finish(exercise, rating, answerText) {
    const c = st.cur, n = SM.next(c, rating);
    const rec = {
      id: crypto.randomUUID(), card_id: c.card_id, reviewed_at: new Date().toISOString(), exercise, rating,
      answer: answerText || null, duration_ms: Date.now() - st.t0, ...n
    };
    st.cur = null;
    if (rating === SM.AGAIN) st.queue.push({ ...c, ...n, is_new: false });   // повтор в этой же сессии (в памяти)
    mount(el("div", { class: "center" }, S.session.loading));
    try {
      const r = await api.review(rec);
      if (!r.sent) { /* офлайн: в очереди на телефоне */ }
    } catch (e) {
      mount(el("div", { class: "msg bad" }, e.message), el("button", { class: "btn", onclick: () => next() }, S.session.next));
      return;
    }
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
