// Озвучка английских единиц и примеров через Azure Speech → Supabase Storage (бакет audio, миграция 004).
// Запуск на Mac; ключи — из файла ~/.config/lingo-cards/env (один раз создаётся командой из чата) или из переменных окружения:
//   LINGO_EMAIL, LINGO_PASSWORD  — вход владельца в Lingo Cards
//   AZURE_SPEECH_KEY, AZURE_SPEECH_REGION (напр. westeurope); AZURE_VOICE (по умолчанию en-GB-SoniaNeural)
//   --dry — только посчитать, ничего не озвучивать и не загружать
// Озвучивает только то, чего ещё нет в бакете (по имени файла = id + хэш текста), поэтому безопасно запускать повторно.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

// Ключи можно один раз положить в файл вне репозитория (по умолчанию ~/.config/lingo-cards/env, права 600), строки KEY=значение.
// Уже заданные в окружении переменные файл не перебивает.
const envFile = process.env.LINGO_ENV || path.join(process.env.HOME || "", ".config/lingo-cards/env");
try {
  for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
} catch { /* файла нет — берём из окружения */ }
const audio = createRequire(import.meta.url)(path.join(root, "public/core/audio.js"));
const cfgText = fs.readFileSync(path.join(root, "public/config.js"), "utf8");
const cfg = k => (cfgText.match(new RegExp(k + '\\s*:\\s*"([^"]+)"')) || [])[1];
const SB = (process.env.SUPABASE_URL || cfg("supabaseUrl") || "").replace(/\/+$/, "");
const KEY = process.env.SUPABASE_KEY || cfg("supabaseKey");
const AZ_BASE = process.env.AZURE_ENDPOINT || `https://${process.env.AZURE_SPEECH_REGION}.tts.speech.microsoft.com`;
const VOICE = process.env.AZURE_VOICE || "en-GB-SoniaNeural";
const DRY = process.argv.includes("--dry");
const need = DRY ? ["LINGO_EMAIL", "LINGO_PASSWORD"] : ["LINGO_EMAIL", "LINGO_PASSWORD", "AZURE_SPEECH_KEY", "AZURE_SPEECH_REGION"];
const miss = need.filter(k => !process.env[k]);
if (miss.length || !SB || !KEY) { console.error("Не заданы: " + [...miss, !SB && "supabaseUrl", !KEY && "supabaseKey"].filter(Boolean).join(", ")); process.exit(1); }

const sbHeaders = tok => ({ apikey: KEY, ...(KEY.startsWith("sb_") ? {} : { authorization: "Bearer " + KEY }), ...(tok ? { authorization: "Bearer " + tok } : {}) });

async function login() {
  const r = await fetch(`${SB}/auth/v1/token?grant_type=password`, {
    method: "POST", headers: { ...sbHeaders(), "content-type": "application/json" },
    body: JSON.stringify({ email: process.env.LINGO_EMAIL, password: process.env.LINGO_PASSWORD })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error("вход не удался: " + (j.msg || j.error_description || r.status));
  return j.access_token;
}

async function loadItems(tok) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const r = await fetch(`${SB}/rest/v1/items?select=id,text,examples&lang=eq.en&status=neq.archived&order=created_at`, {
      headers: { ...sbHeaders(tok), range: `${from}-${from + 999}`, "range-unit": "items" }
    });
    if (!r.ok) throw new Error("чтение items: " + r.status + " " + await r.text());
    const rows = await r.json();
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

async function synth(text) {
  const lang = VOICE.split("-").slice(0, 2).join("-");
  const ssml = `<speak version="1.0" xml:lang="${lang}"><voice name="${VOICE}"><prosody rate="-5%">${esc(text)}</prosody></voice></speak>`;
  const r = await fetch(`${AZ_BASE}/cognitiveservices/v1`, {
    method: "POST",
    headers: { "Ocp-Apim-Subscription-Key": process.env.AZURE_SPEECH_KEY, "Content-Type": "application/ssml+xml",
      "X-Microsoft-OutputFormat": "audio-24khz-48kbitrate-mono-mp3", "User-Agent": "lingo-cards-tts" },
    body: ssml
  });
  if (!r.ok) throw new Error("Azure " + r.status + ": " + (await r.text()).slice(0, 200));
  return Buffer.from(await r.arrayBuffer());
}

async function upload(tok, p, buf) {
  const r = await fetch(`${SB}/storage/v1/object/audio/${p}`, {
    method: "POST", headers: { ...sbHeaders(tok), "content-type": "audio/mpeg", "x-upsert": "true" }, body: buf
  });
  if (!r.ok) throw new Error("загрузка " + r.status + ": " + (await r.text()).slice(0, 200));
}

const exists = async p => (await fetch(`${SB}/storage/v1/object/public/audio/${p}`, { method: "HEAD" })).ok;

async function pool(list, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < list.length) { const x = list[i++]; await fn(x); } }));
}

const tok = await login();
const items = await loadItems(tok);
const wanted = new Map();   // path → text
for (const it of items) {
  for (const t of [it.text, ...(it.examples || [])]) {
    const text = audio.plain(t);
    if (text) wanted.set(audio.path(it.id, t), text);
  }
}
const todo = [];
await pool([...wanted], 8, async ([p, text]) => { if (!(await exists(p))) todo.push([p, text]); });
const chars = todo.reduce((s, [, t]) => s + t.length, 0);
console.log(`Единиц: ${items.length}. Фраз всего: ${wanted.size}, уже озвучено: ${wanted.size - todo.length}, к озвучке: ${todo.length} (${chars} знаков, бесплатно 500 000 в месяц).`);
if (DRY || !todo.length) process.exit(0);

let ok = 0; const bad = [];
await pool(todo, 3, async ([p, text]) => {
  try { await upload(tok, p, await synth(text)); ok++; process.stdout.write("."); }
  catch (e) { bad.push(`${text}: ${e.message}`); }
});
console.log(`\nГотово: ${ok}, ошибок: ${bad.length}`);
for (const b of bad.slice(0, 10)) console.log("  " + b);
process.exit(bad.length ? 2 : 0);
