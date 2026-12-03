// Проверка Worker /api/tts (озвучка из админки) с подменой fetch. Запуск: node test/tts_worker_smoke.js
const A = require("../public/core/audio.js");
let failed = false;
const ok = (c, l) => { console.log((c ? "OK   " : "FAIL ") + l); if (!c) failed = true; };
(async () => {
  const worker = (await import("../worker/index.mjs")).default;
  const env = { SUPABASE_URL: "https://s.test", SUPABASE_KEY: "sb_publishable_x", AZURE_SPEECH_KEY: "AZK", AZURE_SPEECH_REGION: "northeurope", ASSETS: { fetch: async () => new Response("asset") } };
  const calls = []; let owner = true, azureOk = true;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).includes("/rest/v1/rpc/am_i_owner")) return Response.json(owner);
    if (String(url).includes(".tts.speech.microsoft.com")) return azureOk ? new Response(new Uint8Array([1, 2, 3])) : new Response("no", { status: 401 });
    if (String(url).includes("/storage/v1/object/audio/")) return Response.json({});
    return new Response("?", { status: 404 });
  };
  const id = "11111111-2222-3333-4444-555555555555";
  const req = (body, auth = "Bearer USER", method = "POST") => new Request("https://app.test/api/tts", { method, headers: { ...(auth ? { authorization: auth } : {}), "content-type": "application/json" }, body: method === "POST" ? JSON.stringify(body) : undefined });

  let r = await worker.fetch(req({ item_id: id, text: "He will [[give  up]] smoking." }), env);
  let j = await r.json();
  ok(r.status === 200 && j.ok && j.path === A.path(id, "He will give up smoking."), "владелец: файл озвучен и загружен по пути audio.path (" + j.path + ")");
  const az = calls.find(c => c.url.includes("microsoft.com")), up = calls.find(c => c.url.includes("/storage/"));
  ok(az.url.startsWith("https://northeurope.") && az.init.headers["Ocp-Apim-Subscription-Key"] === "AZK" && /en-GB-SoniaNeural/.test(az.init.body) && /give up smoking/.test(az.init.body), "Azure: регион, ключ из secret, голос Sonia, текст без разметки");
  ok(up.init.headers.authorization === "Bearer USER" && up.init.headers.apikey === "sb_publishable_x" && up.init.headers["x-upsert"] === "true", "в Storage — токеном владельца; publishable-ключ только в apikey");

  calls.length = 0; owner = false;
  r = await worker.fetch(req({ item_id: id, text: "cat" }), env);
  ok(r.status === 403 && !calls.some(c => c.url.includes("microsoft.com")), "не владелец: 403, Azure не вызывался");
  owner = true;
  r = await worker.fetch(req({ item_id: id, text: "cat" }, null), env);
  ok(r.status === 401, "без токена: 401");
  r = await worker.fetch(req({ item_id: "не-uuid", text: "cat" }), env);
  ok(r.status === 400, "плохой item_id: 400");
  r = await worker.fetch(req({ item_id: id, text: "x".repeat(601) }), env);
  ok(r.status === 400, "слишком длинный текст: 400");
  r = await worker.fetch(req({}, "Bearer USER", "GET"), env);
  ok(r.status === 405, "GET: 405");
  r = await worker.fetch(req({ item_id: id, text: "cat" }), { ...env, AZURE_SPEECH_KEY: undefined });
  ok(r.status === 503 && (await r.json()).error === "not_configured", "ключа Azure нет: 503 not_configured");
  azureOk = false;
  r = await worker.fetch(req({ item_id: id, text: "cat" }), env);
  ok(r.status === 502 && (await r.json()).error === "azure_401", "ошибка Azure отдаётся как 502 azure_401");
  r = await worker.fetch(new Request("https://app.test/index.html"), env);
  ok(await r.text() === "asset", "остальные адреса по-прежнему отдают статику");
  process.exit(failed ? 1 : 0);
})();
