/* Экран практики (телефон). Все тексты вставляются через textContent — разметки из данных не бывает. */
(function () {
  "use strict";
  const S = window.S, A = LingoCore.answers, SM = LingoCore.sm2, api = window.api;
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
    const email = el("input", { type: "email", placeholder: S.login.email, autocomplete: "email", value: localStorage.getItem("lingo.email") || "" });
    const msg = el("div", {});
    const codeBox = el("div", {});
    const send = el("button", { class: "btn", onclick: async () => {
      try {
        send.disabled = true; msg.replaceChildren();
        await api.sendCode(email.value.trim());
        localStorage.setItem("lingo.email", email.value.trim());
        msg.replaceChildren(el("div", { class: "msg ok" }, S.login.sent));
        const code = el("input", { inputmode: "numeric", autocomplete: "one-time-code", placeholder: S.login.code });
        const go = el("button", { class: "btn", onclick: async () => {
          try { await api.verifyCode(email.value.trim(), code.value.trim()); boot(); }
          catch (e) { msg.replaceChildren(el("div", { class: "msg bad" }, S.login.fail + e.message)); }
        } }, S.login.verify);
        codeBox.replaceChildren(el("div", { class: "row" }, code, go));
      } catch (e) { msg.replaceChildren(el("div", { class: "msg bad" }, S.login.fail + e.message)); }
      finally { send.disabled = false; }
    } }, S.login.send);
    mount(el("h1", {}, S.appName), error && el("div", { class: "msg bad" }, error),
      el("div", { class: "row" }, email, send), msg, codeBox);
  }

  /* ---------------------------------------------------------------- сессия практики */
  const st = { lang: null, queue: [], pool: [], turn: 0, cur: null, t0: 0, loaded: false };

  async function load() {
    mount(el("div", { class: "center" }, S.session.loading));
    try {
      await api.flush();
      if (!st.pool.length) st.pool = await api.pool();
      st.queue = await api.queue(st.lang);
      next();
    } catch (e) { mount(el("div", { class: "msg bad" }, e.message)); }
  }

  function header() {
    const seg = el("div", { class: "seg" }, [[null, S.nav.all], ["en", S.nav.en], ["lt", S.nav.lt]].map(([v, t]) =>
      el("button", { class: st.lang === v ? "on" : "", onclick: () => { st.lang = v; load(); } }, t)));
    const pend = api.pending().length;
    return el("div", { class: "bar" }, seg,
      el("span", { class: "counter" }, `${S.session.left}: ${st.queue.length + (st.cur ? 1 : 0)}`),
      pend ? el("span", { class: "counter" }, S.session.pending + pend) : null);
  }
  function footer() {
    return el("div", { class: "bar", style: "margin-top:16px" },
      el("a", { href: "/admin.html" }, S.nav.admin),
      el("a", { href: "#", onclick: async e => { e.preventDefault(); await api.signOut(); boot(); } }, S.nav.logout));
  }

  function next() {
    st.cur = st.queue.shift() || null;
    if (!st.cur) return mount(header(), el("div", { class: "center" }, el("h1", {}, S.session.done), el("div", { class: "note" }, S.session.doneSub)), footer());
    st.t0 = Date.now();
    renderCard();
  }

  function sides(c) {
    const rec = c.direction === "recognize";
    return { prompt: rec ? c.text : c.translation, answer: rec ? c.translation : c.text };
  }

  function exerciseFor(c) {
    let choice = null;
    if (c.lang === "en") choice = A.buildChoice(c, c.direction, st.pool);
    const ex = A.pickExercise(c, c.direction, { turn: st.turn++, canChoice: !!choice });
    return { ex, choice };
  }

  function details(c, full) {
    return [
      c.mnemonic && (full || c.is_new) && el("div", { class: "mn" }, `${S.session.mnemonic}: ${c.mnemonic}`),
      full && (c.examples || []).map(x => el("div", { class: "ex" }, x.replace(/\[\[([^\]]+?)\]\]/g, "$1"))),
      full && c.note && el("div", { class: "note" }, c.note)
    ];
  }

  function tagline(c) {
    return el("div", { class: "tag" }, `${c.lang.toUpperCase()} · ${c.direction === "recognize" ? S.session.dirRec : S.session.dirProd}${c.kind === "expression" ? " · " + c.subtype : ""}`);
  }

  function renderCard() {
    const c = st.cur, { ex, choice } = exerciseFor(c), { prompt, answer } = sides(c);
    const box = el("div", { class: "card" });
    const actions = el("div", { class: "row" });
    const show = () => mount(header(), box, actions, footer());

    const rateRow = (allowEasy, answerText) => {
      actions.className = allowEasy ? "row four" : "row";
      actions.replaceChildren(...(allowEasy
        ? [["again", 1, S.session.again], ["hard", 2, S.session.hard], ["good", 3, S.session.good], ["easy", 4, S.session.easy]]
        : [["again", 1, S.session.next]]).map(([cls, r, t]) => el("button", { class: "btn " + cls, onclick: () => finish(ex, r, answerText) }, t)));
    };
    const verdict = (ok, text, input) => {
      box.append(el("div", { class: "msg " + (ok ? "ok" : "bad") }, ok ? S.session.correct : S.session.wrong + answer),
        ...details(c, true));
      actions.className = "row";
      actions.replaceChildren(...(ok
        ? [el("button", { class: "btn good", onclick: () => finish(ex, 3, text) }, S.session.good),
           el("button", { class: "btn easy", onclick: () => finish(ex, 4, text) }, S.session.easy)]
        : [el("button", { class: "btn again", onclick: () => finish(ex, 1, text) }, S.session.next)]));
      if (input) input.disabled = true;
    };

    if (ex === "flip") {
      box.append(tagline(c), el("div", { class: "prompt" }, prompt), ...details(c, false));
      actions.replaceChildren(el("button", { class: "btn sec", onclick: () => {
        box.append(el("hr", { style: "width:100%;border:0;border-top:1px solid var(--line)" }), el("div", { class: "answer" }, answer), ...details(c, true));
        rateRow(true, null);
      } }, S.session.show));
    } else if (ex === "typed") {
      const input = el("input", { autocomplete: "off", autocapitalize: "off", autocorrect: "off", spellcheck: "false", placeholder: S.session.yourAnswer });
      const targets = c.direction === "produce" ? [c.text, ...(c.accepted_answers || [])] : [c.translation];
      const check = () => verdict(A.checkAnswer(input.value, targets), input.value, input);
      input.addEventListener("keydown", e => { if (e.key === "Enter") check(); });
      box.append(tagline(c), el("div", { class: "prompt" }, prompt), input, ...details(c, false));
      actions.replaceChildren(el("button", { class: "btn", onclick: check }, S.session.check),
        el("button", { class: "btn sec", onclick: () => verdict(false, "", input) }, S.session.show));
      setTimeout(() => input.focus(), 50);
    } else if (ex === "choice") {
      box.append(tagline(c), el("div", { class: "prompt" }, choice.prompt), ...details(c, false));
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
      box.append(tagline(c),
        el("div", { class: "prompt", style: "font-size:22px" }, p.before, el("span", { class: "gap" }, " "), p.after),
        el("div", { class: "note" }, c.translation), input, ...details(c, false));
      actions.replaceChildren(el("button", { class: "btn", onclick: check }, S.session.check),
        el("button", { class: "btn sec", onclick: () => verdict(false, "", input) }, S.session.show));
      setTimeout(() => input.focus(), 50);
      c._clozeAnswer = p.target;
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

  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
  boot();
})();
