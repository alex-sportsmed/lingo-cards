// Только keepalive: раз в сутки дёргает public.ping() в Supabase, чтобы бесплатный проект не засыпал.
async function ping(env) {
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/ping`, {
    method: "POST",
    headers: { apikey: env.SUPABASE_KEY, authorization: `Bearer ${env.SUPABASE_KEY}`, "content-type": "application/json" },
    body: "{}"
  });
  if (!r.ok) throw new Error(`ping: HTTP ${r.status}`);
  return r.status;
}

export default {
  async scheduled(_event, env, ctx) { ctx.waitUntil(ping(env)); },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/health") {
      try { return Response.json({ ok: true, supabase: await ping(env) }); }
      catch (e) { return Response.json({ ok: false, error: String(e.message || e) }, { status: 502 }); }
    }
    return env.ASSETS.fetch(request);
  }
};
