/* Доступ к Supabase. Отметки повторений идут через apply_review (идемпотентно по id);
   если связи нет, отметка остаётся в localStorage и уходит при следующей загрузке. */
(function () {
  const cfg = window.LINGO_CONFIG;
  const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
  });
  const PENDING_KEY = "lingo.pendingReviews";

  const unwrap = r => { if (r.error) throw new Error(r.error.message); return r.data; };

  async function all(build, page = 1000) {
    const out = [];
    for (let from = 0; ; from += page) {
      const rows = unwrap(await build().range(from, from + page - 1));
      out.push(...rows);
      if (rows.length < page) return out;
    }
  }

  const api = {
    sb,
    async session() { return (await sb.auth.getSession()).data.session; },
    async sendCode(email) {
      unwrap(await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: false } }));
    },
    async signInPassword(email, password) {
      return unwrap(await sb.auth.signInWithPassword({ email, password }));
    },
    async verifyCode(email, token) {
      return unwrap(await sb.auth.verifyOtp({ email, token, type: "email" }));
    },
    async signOut() { await sb.auth.signOut(); },
    async isOwner() { return unwrap(await sb.rpc("am_i_owner")) === true; },

    // shiftDays > 0 — «Сброс дня»: очередь считается так, будто уже наступил следующий день (счётчики лимитов с нуля, повторы «на завтра» доступны).
    // tag — «группа»: только единицы с этим тегом, без дневных лимитов (миграция 005; p_tag шлём только когда он задан — до миграции приложение работает)
    queue: async (lang, shiftDays = 0, tag = null) => {
      const args = { p_lang: lang || null };
      if (shiftDays) args.p_now = new Date(Date.now() + shiftDays * 864e5).toISOString();
      if (tag) args.p_tag = tag;
      return unwrap(await sb.rpc("study_queue", args));
    },
    // группы для выбора в практике: теги активных единиц с числом единиц, { lang: [[тег, n], …] }
    async groups() {
      const rows = await all(() => sb.from("items").select("id,lang,tags").eq("status", "active").order("id"));
      const m = { en: new Map(), lt: new Map() };
      for (const r of rows) for (const t of r.tags || []) if (m[r.lang]) m[r.lang].set(t, (m[r.lang].get(t) || 0) + 1);
      const out = {};
      for (const l in m) out[l] = [...m[l]].sort((a, b) => a[0].localeCompare(b[0], "ru"));
      return out;
    },
    token: async () => { const { data } = await sb.auth.getSession(); return data && data.session ? data.session.access_token : null; },
    stats: async () => (unwrap(await sb.rpc("today_stats")))[0],
    settings: async () => unwrap(await sb.from("settings").select("*").maybeSingle()),
    saveSettings: async patch => unwrap(await sb.from("settings").upsert(patch).select().single()),
    pool: () => all(() => sb.from("items").select("id,lang,kind,text,translation").eq("status", "active").order("id")),

    items: () => all(() => sb.from("items").select("*, cards(direction,state,due_at,interval_days,ease,reps,lapses)").order("created_at", { ascending: false }).order("id")),
    /* one_way уходит в базу только когда true: до запуска миграции 002 приложение работает, пока такой нет.
       Единицы с флажком идут отдельными пачками: при разных наборах ключей supabase-js подставил бы null. */
    async insertItems(rows) {
      const out = [];
      const plain = rows.filter(r => !r.one_way).map(({ one_way, ...r }) => r);
      const oneWay = rows.filter(r => r.one_way);
      for (const group of [plain, oneWay])
        for (let i = 0; i < group.length; i += 200) out.push(...unwrap(await sb.from("items").insert(group.slice(i, i + 200)).select("id")));
      return out;
    },
    /* patch.one_way админка кладёт только если он true или его нужно снять у уже one_way-единицы */
    /* удаление единицы навсегда: карточки и история повторов уходят каскадом (нужна миграция 003) */
    async deleteItems(ids) {
      for (let i = 0; i < ids.length; i += 100) unwrap(await sb.from("items").delete().in("id", ids.slice(i, i + 100)));
    },
    updateItem: async (id, patch) => unwrap(await sb.from("items").update(patch).eq("id", id).select().single()),
    async exportAll() {
      const [items, cards, reviews] = await Promise.all([
        all(() => sb.from("items").select("*").order("created_at").order("id")),
        all(() => sb.from("cards").select("*").order("created_at").order("id")),
        all(() => sb.from("reviews").select("*").order("reviewed_at").order("id"))
      ]);
      return { exported_at: new Date().toISOString(), items, cards, reviews };
    },

    /* отметка повторения: сразу в базу, при ошибке сети — в очередь на телефоне */
    pending() { try { return JSON.parse(localStorage.getItem(PENDING_KEY) || "[]"); } catch { return []; } },
    _savePending(list) { try { localStorage.setItem(PENDING_KEY, JSON.stringify(list)); } catch {} },
    _call(r) {
      return sb.rpc("apply_review", {
        p_review_id: r.id, p_card_id: r.card_id, p_reviewed_at: r.reviewed_at, p_exercise: r.exercise,
        p_rating: r.rating, p_answer: r.answer ?? null, p_duration_ms: r.duration_ms ?? null,
        p_state: r.state, p_interval_days: r.interval_days, p_ease: r.ease, p_reps: r.reps, p_lapses: r.lapses
      });
    },
    /* Отметка надёжна при закрытии приложения: сначала синхронно в localStorage, потом в базу; из очереди уходит только после успеха.
       Отправки идут по цепочке, чтобы две отметки одной карточки (повтор «снова») не обогнали друг друга. Повторная отправка безвредна: apply_review идемпотентна. */
    _drop(id) { api._savePending(api.pending().filter(x => x.id !== id)); },
    async _send(r) {
      try {
        const res = await api._call(r);
        if (res.error) throw Object.assign(new Error(res.error.message), { server: true });
        api._drop(r.id);
        return { sent: true };
      } catch (e) {
        if (e.server) { if (/rating|card/.test(e.message)) api._drop(r.id); throw e; }   // битые данные — не копим; прочее (например, истёк вход) остаётся и уйдёт позже
        return { sent: false };                         // нет связи — остаётся в очереди, уйдёт при следующей загрузке
      }
    },
    _chain: Promise.resolve(),
    review(r) {
      api._savePending([...api.pending(), r]);
      const p = api._chain.then(() => api._send(r));
      api._chain = p.catch(() => {});
      return p;
    },
    async flush() {
      for (const r of api.pending()) {
        try { await api._send(r); } catch { /* осталась в очереди или отброшена как битая */ }
      }
      return api.pending().length;
    }
  };
  window.api = api;
})();
