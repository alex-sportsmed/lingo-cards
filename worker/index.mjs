// 1) keepalive: раз в сутки дёргает public.ping() в Supabase, чтобы бесплатный проект не засыпал.
// 2) POST /api/tts {item_id, text}: озвучка из админки. Ключ Azure лежит только здесь (secret AZURE_SPEECH_KEY);
//    запрос принимается только от владельца (проверка am_i_owner по его токену), файл кладётся в бакет audio его же токеном.
import audio from "../public/core/audio.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const jsonRes = (obj, status = 200) => Response.json(obj, { status });
const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
// publishable-ключ не JWT: только в apikey; Authorization — токен вошедшего владельца
const sbHeaders = (env, auth) => ({ apikey: env.SUPABASE_KEY, authorization: auth });

async function tts(request, env) {
  if (request.method !== "POST") return jsonRes({ ok: false, error: "method" }, 405);
  if (!env.AZURE_SPEECH_KEY || !env.AZURE_SPEECH_REGION) return jsonRes({ ok: false, error: "not_configured" }, 503);
  const auth = request.headers.get("authorization") || "";
  if (!/^Bearer \S+$/.test(auth)) return jsonRes({ ok: false, error: "auth" }, 401);
  const own = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/am_i_owner`, { method: "POST", headers: { ...sbHeaders(env, auth), "content-type": "application/json" }, body: "{}" });
  if (!own.ok || (await own.json().catch(() => null)) !== true) return jsonRes({ ok: false, error: "forbidden" }, 403);
  const body = await request.json().catch(() => null);
  const text = body && audio.plain(body.text);
  if (!body || !UUID.test(body.item_id || "") || !text || text.length > 600) return jsonRes({ ok: false, error: "bad_request" }, 400);
  const voice = env.AZURE_VOICE || "en-GB-SoniaNeural";
  const lang = voice.split("-").slice(0, 2).join("-");
  const ssml = `<speak version="1.0" xml:lang="${lang}"><voice name="${voice}"><prosody rate="-5%">${esc(text)}</prosody></voice></speak>`;
  const az = await fetch(`https://${env.AZURE_SPEECH_REGION}.tts.speech.microsoft.com/cognitiveservices/v1`, {
    method: "POST",
    headers: { "Ocp-Apim-Subscription-Key": env.AZURE_SPEECH_KEY, "Content-Type": "application/ssml+xml", "X-Microsoft-OutputFormat": "audio-24khz-48kbitrate-mono-mp3", "User-Agent": "lingo-cards-tts" },
    body: ssml
  });
  if (!az.ok) return jsonRes({ ok: false, error: "azure_" + az.status }, 502);
  const p = audio.path(body.item_id, text);
  const up = await fetch(`${env.SUPABASE_URL}/storage/v1/object/audio/${p}`, { method: "POST", headers: { ...sbHeaders(env, auth), "content-type": "audio/mpeg", "x-upsert": "true" }, body: await az.arrayBuffer() });
  if (!up.ok) return jsonRes({ ok: false, error: "storage_" + up.status }, 502);
  return jsonRes({ ok: true, path: p });
}
async function ping(env) {
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/ping`, {
    method: "POST",
    // Ключи sb_publishable_… не JWT: в Authorization их слать нельзя (будет 401), только в apikey.
    // Старый формат (eyJ…, legacy anon) требует и Authorization.
    headers: {
      apikey: env.SUPABASE_KEY,
      ...(env.SUPABASE_KEY.startsWith("sb_") ? {} : { authorization: `Bearer ${env.SUPABASE_KEY}` }),
      "content-type": "application/json"
    },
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
    if (url.pathname === "/api/tts") return tts(request, env);
    return env.ASSETS.fetch(request);
  }
};
