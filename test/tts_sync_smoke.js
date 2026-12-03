// Проверка scripts/tts_sync.mjs на локальном mock-сервере (Supabase + Azure). Запуск: node test/tts_sync_smoke.js
const http = require("http");
const { spawn } = require("child_process");
const runNode = (args, env) => new Promise(res => { const c = spawn("node", args, { env }); let stdout = "", stderr = ""; c.stdout.on("data", d => stdout += d); c.stderr.on("data", d => stderr += d); c.on("close", status => res({ status, stdout, stderr })); });
const path = require("path");
const A = require("../public/core/audio.js");
const fs = require("fs"), os = require("os");
let failed = false;
const ok = (c, l) => { console.log((c ? "OK   " : "FAIL ") + l); if (!c) failed = true; };

const items = [
  { id: "a1", text: "give up", examples: ["He will [[give up]] smoking.", ""] },
  { id: "a2", text: "cat <&> dog", examples: [] }
];
const store = new Set(), ssml = [], seen = { token: 0, auth: [] };
const srv = http.createServer((req, res) => {
  const chunks = []; req.on("data", d => chunks.push(d)); req.on("end", () => {
    const body = Buffer.concat(chunks), u = req.url;
    if (u.startsWith("/auth/v1/token")) { seen.token++; return res.end(JSON.stringify({ access_token: "JWT" })); }
    if (u.startsWith("/rest/v1/items")) { seen.auth.push(req.headers.authorization); res.setHeader("content-type", "application/json"); return res.end(JSON.stringify(items)); }
    if (u.startsWith("/storage/v1/object/public/audio/")) { res.statusCode = store.has(u.split("/audio/")[1]) ? 200 : 400; return res.end(); }
    if (u.startsWith("/storage/v1/object/audio/")) { seen.auth.push(req.headers.authorization); store.add(u.split("/audio/")[1]); return res.end("{}"); }
    if (u.startsWith("/cognitiveservices/v1")) { ssml.push(body.toString()); return res.end(Buffer.from("ID3fake")); }
    res.statusCode = 404; res.end();
  });
});
srv.listen(0, async () => {
  const port = srv.address().port, base = "http://127.0.0.1:" + port;
  const env = { ...process.env, SUPABASE_URL: base, AZURE_ENDPOINT: base, LINGO_EMAIL: "a@b.c", LINGO_PASSWORD: "pw", AZURE_SPEECH_KEY: "k", AZURE_SPEECH_REGION: "westeurope" };
  const run = args => runNode([path.join(__dirname, "..", "scripts", "tts_sync.mjs"), ...args], env);
  let r = await run(["--dry"]);
  ok(r.status === 0 && /к озвучке: 3/.test(r.stdout) && store.size === 0 && ssml.length === 0, "--dry: 3 фразы к озвучке, ничего не загружено (" + r.stdout.trim() + r.stderr + ")");
  r = await run([]);
  ok(r.status === 0 && store.size === 3 && ssml.length === 3, "запуск: озвучено и загружено 3 файла");
  ok(store.has(A.path("a1", "give up")) && store.has(A.path("a1", "He will give up smoking.")) && store.has(A.path("a2", "cat <&> dog")), "имена файлов = audio.path (id + хэш текста), пример без [[ ]]");
  ok(ssml.some(s => s.includes("cat &lt;&amp;&gt; dog") && s.includes("en-GB-SoniaNeural")), "SSML экранирован, голос en-GB-SoniaNeural");
  ok(seen.auth.every(a => a === "Bearer JWT"), "запросы к базе и Storage идут с токеном владельца");
  const before = ssml.length;
  r = await run([]);
  ok(r.status === 0 && ssml.length === before && /к озвучке: 0/.test(r.stdout), "повторный запуск ничего не озвучивает");
  items[0].text = "give in";
  r = await run([]);
  ok(r.status === 0 && ssml.length === before + 1, "изменили текст → озвучен только новый (" + r.stdout.trim().split("\n")[0] + ")");
  r = await runNode([path.join(__dirname, "..", "scripts", "tts_sync.mjs")], { ...process.env, SUPABASE_URL: base, LINGO_ENV: "/nonexistent/env", LINGO_EMAIL: "", LINGO_PASSWORD: "", AZURE_SPEECH_KEY: "", AZURE_SPEECH_REGION: "" });
  ok(r.status === 1 && /Не заданы/.test(r.stderr), "без ключей: понятная ошибка");
  // ключи из файла, а не из окружения
  const ef = path.join(os.tmpdir(), "lingo-env-" + process.pid);
  fs.writeFileSync(ef, "LINGO_EMAIL=a@b.c\nLINGO_PASSWORD=p=w#$x\nAZURE_SPEECH_REGION=westeurope\nAZURE_SPEECH_KEY=k\n", { mode: 0o600 });
  items[1].text = "bird";
  const n0 = ssml.length;
  r = await runNode([path.join(__dirname, "..", "scripts", "tts_sync.mjs")], { PATH: process.env.PATH, HOME: process.env.HOME, SUPABASE_URL: base, AZURE_ENDPOINT: base, LINGO_ENV: ef });
  fs.unlinkSync(ef);
  ok(r.status === 0 && ssml.length === n0 + 1, "ключи читаются из файла env (в том числе пароль со спецсимволами), окружение пустое");
  srv.close(); process.exit(failed ? 1 : 0);
});
