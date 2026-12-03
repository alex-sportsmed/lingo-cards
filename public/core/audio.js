/* Озвучка английского: имя файла зависит от id единицы и ТЕКСТА (хэш), поэтому правка текста сама «отвязывает» старый файл
   (приложение не найдёт новый и вернётся к синтезу iPhone, пока скрипт scripts/tts_sync.mjs не озвучит заново).
   Тот же файл (public/core/audio.js) читает и приложение, и скрипт — менять правила здесь, в одном месте. */
(function (root) {
  "use strict";
  const L = (root.LingoCore = root.LingoCore || {});

  /* Что произносится: без разметки {{N:…}} и [[…]], пробелы схлопнуты. */
  function plain(text) {
    return String(text == null ? "" : text)
      .replace(/\{\{[1-3]:([^{}]*)\}\}/g, "$1")
      .replace(/\[\[([^\]]+?)\]\]/g, "$1")
      .replace(/\s+/g, " ").trim();
  }

  /* cyrb53: 53-битный хэш строки → 14 hex-знаков (хватает, чтобы не пересечься на тысячах фраз). */
  function hash(str) {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    const n = 4294967296 * (2097151 & h2) + (h1 >>> 0);
    return n.toString(16).padStart(14, "0");
  }

  const path = (itemId, text) => `${itemId}/${hash(plain(text).toLowerCase())}.mp3`;
  const url = (base, itemId, text) => `${String(base).replace(/\/+$/, "")}/storage/v1/object/public/audio/${path(itemId, text)}`;

  L.audio = { plain, hash, path, url };
  if (typeof module !== "undefined" && module.exports) module.exports = L.audio;
})(typeof window !== "undefined" ? window : globalThis);
