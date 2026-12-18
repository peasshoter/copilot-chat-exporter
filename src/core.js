/*!
 * Copilot Chat Exporter — core.js
 * Pure, dependency-free helpers shared by the page script and the Node test-suite.
 * Runs in the browser MAIN world (attaches globalThis.CCE_CORE) and in Node (module.exports).
 * License: MIT
 */
(function (root) {
  "use strict";

  var VERSION = "1.0.0";
  var SOURCE_URL = "https://copilot.cloud.microsoft/";
  var CITATION_MARKER_RE = /【([^【】]{1,64})】/g;

  // messageTypes that never carry user-visible chat content (M365 Copilot / Substrate)
  var SKIP_MESSAGE_TYPES = [
    "crossplugingroundingdata",
    "internal",
    "internalsuggestions",
    "internalloadermessage",
    "internalsearchresult",
    "internalsearchquery",
    "suggestion",
    "rendercardrequest",
    "generatecontentquery",
    "adsquery",
    "executeactionrequest",
    "error"
  ];

  // ───────────────────────── basic helpers ─────────────────────────

  function uuid() {
    try {
      if (root.crypto && typeof root.crypto.randomUUID === "function") return root.crypto.randomUUID();
    } catch (e) { /* ignore */ }
    var s = "";
    for (var i = 0; i < 36; i++) {
      if (i === 8 || i === 13 || i === 18 || i === 23) { s += "-"; continue; }
      if (i === 14) { s += "4"; continue; }
      var r = Math.floor(Math.random() * 16);
      if (i === 19) r = (r & 3) | 8;
      s += r.toString(16);
    }
    return s;
  }

  function uuidNoDash() {
    return uuid().replace(/-/g, "");
  }

  function pad(n, w) {
    var s = String(n);
    while (s.length < (w || 2)) s = "0" + s;
    return s;
  }

  function isFiniteNumber(n) {
    return typeof n === "number" && isFinite(n);
  }

  /** Convert a timestamp (ms number, s number, numeric string, ISO string) to epoch ms. */
  function toMs(ts) {
    if (ts == null || ts === "") return null;
    if (typeof ts === "number") {
      if (!isFinite(ts)) return null;
      if (ts <= 0) return null;
      return ts > 1e12 ? Math.round(ts) : Math.round(ts * 1000);
    }
    if (typeof ts === "string") {
      var t = ts.trim();
      if (!t) return null;
      if (/^\d+(\.\d+)?$/.test(t)) return toMs(Number(t));
      var parsed = Date.parse(t);
      return isFinite(parsed) ? parsed : null;
    }
    return null;
  }

  function toIso(ms) {
    if (ms == null || !isFiniteNumber(ms)) return null;
    try { return new Date(ms).toISOString(); } catch (e) { return null; }
  }

  function msToUnixSec(ms) {
    return isFiniteNumber(ms) ? Math.round(ms / 1000) : null;
  }

  function isoLocal(ms) {
    if (!isFiniteNumber(ms)) return "";
    var d = new Date(ms);
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
  }

  function stampForFile(ms) {
    var d = isFiniteNumber(ms) ? new Date(ms) : new Date();
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "_" + pad(d.getHours()) + pad(d.getMinutes());
  }

  /** Remove control characters that would break JSON/XML; keeps newlines and tabs. */
  function sanitizeText(text) {
    if (text == null) return "";
    var s = String(text);
    s = s.replace(/\r\n?/g, "\n");
    // eslint-disable-next-line no-control-regex
    s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
    s = s.replace(/[\u2028\u2029]/g, "\n");
    return s.replace(/^\s+|\s+$/g, "");
  }

  function sanitizeFilename(name, fallback) {
    // eslint-disable-next-line no-control-regex
    var s = String(name == null ? "" : name).replace(/[\\/:*?"<>|\u0000-\u001F]/g, " ").replace(/\s+/g, " ").trim();
    s = s.replace(/^[.\s]+|[.\s]+$/g, "");
    if (s.length > 80) s = s.slice(0, 80).trim();
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(s)) s = "_" + s;
    return s || (fallback || "untitled");
  }

  /** Single-line, reasonably short chat title. */
  function cleanTitle(name) {
    var s = sanitizeText(name || "").replace(/\s+/g, " ").trim();
    if (s.length > 120) s = s.slice(0, 120).trim() + "…";
    return s;
  }

  function deriveTitle(messages) {
    if (!messages || !messages.length) return "";
    var pick = null;
    for (var i = 0; i < messages.length; i++) {
      if (messages[i].author === "user" && messages[i].text) { pick = messages[i].text; break; }
    }
    if (!pick) pick = messages[0].text || "";
    var line = "";
    var lines = String(pick).split("\n");
    for (var j = 0; j < lines.length; j++) {
      if (lines[j].trim()) { line = lines[j].trim(); break; }
    }
    line = line.replace(/^[#>\-*\s]+/, "").trim();
    if (line.length > 60) line = line.slice(0, 60).trim() + "…";
    return line;
  }

  // ───────────────────────── JWT helpers ─────────────────────────

  function b64UrlDecode(str) {
    var s = String(str || "").replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    var bin = atob(s);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  /** Decode the payload of a JWT without verifying its signature. Returns null when malformed. */
  function decodeJwt(token) {
    if (!token || typeof token !== "string") return null;
    var parts = token.split(".");
    // Only compact 3-part JWTs carry a readable JSON payload. Microsoft MSA access tokens
    // can have 5 segments (JWE-like): their claims are encrypted and cannot be read here.
    if (parts.length !== 3) return null;
    try {
      var json = new TextDecoder("utf-8").decode(b64UrlDecode(parts[1]));
      var obj = JSON.parse(json);
      return obj && typeof obj === "object" ? obj : null;
    } catch (e) {
      return null;
    }
  }

  /**
   * True for anything that looks like an OAuth access token: a compact 3-part JWT or a
   * Microsoft multi-segment (MSA) token — both start with a base64url JSON header "eyJ".
   */
  function looksLikeJwt(token) {
    if (typeof token !== "string" || token.length < 40 || token.length > 65536) return false;
    // [\w-]+ head, then any number of dot-separated (possibly empty) base64url-ish segments:
    // covers 3-part JWTs and Microsoft MSA tokens such as "eyJ…header..seg.sig.sig" (5 parts, empty 2nd).
    return /^eyJ[\w-]+(?:\.[A-Za-z0-9_\-+/=]*)+$/.test(token);
  }

  // ───────────────────────── message parsing ─────────────────────────

  /** Collect visible text blocks from adaptiveCards payloads (never throws). */
  function extractCardText(adaptiveCards) {
    if (!Array.isArray(adaptiveCards) || !adaptiveCards.length) return "";
    var chunks = [];
    function walk(node, depth) {
      if (node == null || depth > 9) return;
      if (Array.isArray(node)) {
        for (var i = 0; i < node.length; i++) walk(node[i], depth + 1);
        return;
      }
      if (typeof node !== "object") return;
      var type = typeof node.type === "string" ? node.type : "";
      if (type === "Image" || type === "ActionSet" || type === "Media" || type === "ImageSet") return;
      if (typeof node.text === "string" && node.text.trim()) chunks.push(node.text);
      var keys = ["body", "items", "columns", "facts"];
      for (var k = 0; k < keys.length; k++) {
        if (node[keys[k]]) walk(node[keys[k]], depth + 1);
      }
    }
    for (var c = 0; c < adaptiveCards.length; c++) {
      var card = adaptiveCards[c];
      if (card && card.body) walk(card.body, 0);
      if (chunks.length) break;
    }
    // drop consecutive duplicates (some cards repeat heading text)
    var out = [];
    for (var i = 0; i < chunks.length; i++) {
      if (i > 0 && chunks[i] === chunks[i - 1]) continue;
      out.push(chunks[i]);
    }
    return out.join("\n\n");
  }

  function parseCitationContent(content) {
    if (!content) return null;
    if (typeof content === "object") return content;
    try {
      var obj = JSON.parse(content);
      return obj && typeof obj === "object" ? obj : null;
    } catch (e) {
      return null;
    }
  }

  function lookupReference(refs, key) {
    if (Object.prototype.hasOwnProperty.call(refs, key) && refs[key]) return refs[key];
    var stripped = String(key).replace(/^[#\s]+|[#\s]+$/g, "");
    if (Object.prototype.hasOwnProperty.call(refs, stripped) && refs[stripped]) return refs[stripped];
    var base = stripped.split(/[:\-†]/)[0];
    if (Object.prototype.hasOwnProperty.call(refs, base) && refs[base]) return refs[base];
    // Last resort: match displayData.label
    var keys = Object.keys(refs);
    for (var i = 0; i < keys.length; i++) {
      var ref = refs[keys[i]];
      var d = ref && parseCitationContent(ref.displayData && ref.displayData.content);
      if (d && String(d.label != null ? d.label : d.Label) === base) return ref;
    }
    return null;
  }

  /**
   * Replace Copilot citation markers (【key】) with readable [n] labels.
   * Returns { text, citations:[{num,title,url}] }.
   */
  function rewriteCitations(text, references) {
    if (!text || text.indexOf("【") === -1) return { text: text || "", citations: [] };
    var refs = references && typeof references === "object" ? references : null;
    var used = new Map();
    var out = text.replace(CITATION_MARKER_RE, function (match, key) {
      var ref = refs ? lookupReference(refs, key) : null;
      if (!ref) return match;
      var display = parseCitationContent(ref.displayData && ref.displayData.content) || {};
      var num = display.label != null ? display.label : (display.Label != null ? display.Label : key);
      var title = display.Title || display.title || display.name || ref.title || "";
      var url = ref.targetLink || ref.url || ref.link || (ref.reference && ref.reference.url) || "";
      if (!used.has(key)) used.set(key, { num: String(num), title: String(title || url || ""), url: String(url || "") });
      return "[" + num + "]";
    });
    var citations = [];
    used.forEach(function (v) { citations.push(v); });
    citations.sort(function (a, b) { return (parseInt(a.num, 10) || 0) - (parseInt(b.num, 10) || 0); });
    return { text: out, citations: citations };
  }

  function formatSources(citations) {
    var list = (citations || []).filter(function (c) { return c && (c.url || c.title); });
    if (!list.length) return "";
    var lines = list.map(function (c) {
      var title = String(c.title || c.url || "").replace(/[[\]]/g, "(");
      var url = String(c.url || "").replace(/\)/g, "%29").replace(/\s/g, "%20");
      return "- [" + c.num + "] " + (url ? "[" + title + "](" + url + ")" : title);
    });
    return "\n\n**Sources:**\n\n" + lines.join("\n");
  }

  /** Resolve the visible markdown body of one Copilot message. */
  function resolveMessageText(msg) {
    var m = msg && typeof msg === "object" ? msg : {};
    var raw = typeof m.text === "string" ? m.text : "";
    var card = extractCardText(m.adaptiveCards);
    var refs = m.references;
    var rawRes = raw ? rewriteCitations(raw, refs) : { text: "", citations: [] };
    var cardRes = card ? rewriteCitations(card, refs) : { text: "", citations: [] };

    var chosen = null;
    if (cardRes.text && cardRes.citations.length && (!rawRes.text || rawRes.citations.length === 0)) {
      // adaptive card carries citation markers we could resolve → richer than raw text
      chosen = cardRes;
    } else if (!rawRes.text && cardRes.text) {
      chosen = cardRes;
    } else if (rawRes.text) {
      chosen = rawRes;
    } else if (cardRes.text) {
      chosen = cardRes;
    }

    if (!chosen) return { text: "", citations: [] };
    var text = sanitizeText(chosen.text);
    var citations = chosen.citations || [];
    // If we chose card text but the raw text has resolved citations that card lacks, merge sources
    if (chosen === cardRes && rawRes.citations && rawRes.citations.length && !citations.length) {
      citations = rawRes.citations;
    }
    var sources = formatSources(citations);
    if (sources && text.indexOf("**Sources:**") === -1) text += sources;
    return { text: text, citations: citations };
  }

  function isSkippedMessage(msg) {
    if (!msg || typeof msg !== "object") return true;
    var author = String(msg.author || "").toLowerCase();
    if (author === "system") return true;
    var mt = String(msg.messageType || "").toLowerCase();
    if (mt) {
      if (SKIP_MESSAGE_TYPES.indexOf(mt) !== -1) return true;
      if (mt.indexOf("internal") === 0 || mt.indexOf("suggestion") !== -1 || mt.indexOf("loader") !== -1) return true;
    }
    return false;
  }

  /**
   * Normalize a GetConversation API response into the internal conversation model.
   * @param {object} raw  GetConversation response
   * @param {object} [fallback] {id, chatName, createdMs, updatedMs}
   */
  function normalizeConversation(raw, fallback) {
    fallback = fallback || {};
    var r = raw && typeof raw === "object" ? raw : {};
    var id = String(r.conversationId || r.id || fallback.id || "");
    var input = Array.isArray(r.messages) ? r.messages : [];
    var messages = [];
    var seen = new Set();
    for (var i = 0; i < input.length; i++) {
      var m = input[i];
      if (isSkippedMessage(m)) continue;
      var resolved = resolveMessageText(m);
      if (!resolved.text) continue;
      var mid = String(m.messageId || m.id || ("m-" + messages.length));
      if (seen.has(mid)) continue;
      seen.add(mid);
      var author = String(m.author || "").toLowerCase() === "user" ? "user" : "bot";
      var entry = {
        id: mid,
        author: author,
        text: resolved.text,
        createdAt: toMs(m.createdAt != null ? m.createdAt : m.timestamp),
        messageType: m.messageType ? String(m.messageType) : ""
      };
      if (resolved.citations && resolved.citations.length) entry.citations = resolved.citations;
      messages.push(entry);
    }

    // Some payloads deliver newest-first; flip when timestamps clearly descend.
    var timed = messages.filter(function (x) { return x.createdAt != null; });
    if (timed.length >= 2 && timed[0].createdAt > timed[timed.length - 1].createdAt) messages.reverse();

    var firstTs = messages.length ? messages[0].createdAt : null;
    var lastTs = messages.length ? messages[messages.length - 1].createdAt : null;
    var createdMs = toMs(r.createTimeUtc);
    if (createdMs == null) createdMs = toMs(fallback.createdMs);
    if (createdMs == null) createdMs = firstTs;
    var updatedMs = toMs(r.updateTimeUtc);
    if (updatedMs == null) updatedMs = toMs(fallback.updatedMs);
    if (updatedMs == null) updatedMs = lastTs;
    if (updatedMs == null) updatedMs = createdMs;
    if (createdMs != null && updatedMs != null && updatedMs < createdMs) updatedMs = createdMs;

    var title = cleanTitle(r.chatName || fallback.chatName || "");
    if (!title) title = deriveTitle(messages);
    if (!title) title = "未命名会话";

    return {
      id: id,
      title: title,
      chatName: cleanTitle(r.chatName || fallback.chatName || ""),
      createdMs: createdMs,
      updatedMs: updatedMs,
      messages: messages,
      partial: !!r.__partial
    };
  }

  /**
   * Fallback when GetConversation fails: build a partial conversation from the
   * `lastMessage` found in the GetChats overview.
   */
  function partialConversationFromOverview(chat) {
    var c = chat && typeof chat === "object" ? chat : {};
    var lm = c.lastMessage || c.lastMessagePreview || null;
    var raw = {
      conversationId: c.conversationId || c.id || "",
      chatName: c.chatName || "",
      createTimeUtc: c.createTimeUtc,
      updateTimeUtc: c.updateTimeUtc,
      messages: lm ? [lm] : [],
      __partial: true
    };
    var conv = normalizeConversation(raw, {
      id: c.conversationId || c.id || "",
      chatName: c.chatName || "",
      createdMs: toMs(c.createTimeUtc),
      updatedMs: toMs(c.updateTimeUtc)
    });
    conv.partial = true;
    return conv;
  }

  // ───────────────────────── Claude export conversion ─────────────────────────

  function claudeUser(account) {
    var a = account || {};
    return {
      uuid: a.oid || a.uuid || "",
      full_name: a.name || a.upn || "Copilot 用户",
      email_address: a.upn || a.email_address || ""
    };
  }

  /** Convert one internal conversation to the Claude export conversation schema. */
  function claudeConversation(conv, accountUuid) {
    var fallbackIso = toIso(conv.createdMs) || new Date(0).toISOString();
    var msgs = conv.messages || [];
    var chatMessages = msgs.map(function (m) {
      var iso = toIso(m.createdAt) || fallbackIso;
      return {
        uuid: m.id || uuid(),
        text: m.text,
        content: [{ type: "text", text: m.text }],
        sender: m.author === "user" ? "human" : "assistant",
        created_at: iso,
        updated_at: iso,
        attachments: [],
        files: []
      };
    });
    var createdIso = toIso(conv.createdMs) || (chatMessages[0] && chatMessages[0].created_at) || null;
    var updatedIso = toIso(conv.updatedMs) || (chatMessages.length ? chatMessages[chatMessages.length - 1].created_at : createdIso) || createdIso;
    return {
      uuid: conv.id || uuid(),
      name: conv.title || "未命名会话",
      summary: "",
      created_at: createdIso,
      updated_at: updatedIso,
      account: { uuid: accountUuid || "" },
      chat_messages: chatMessages
    };
  }

  // ───────────────────────── Markdown conversion ─────────────────────────

  function conversationMarkdown(conv, opts) {
    opts = opts || {};
    var lines = [];
    lines.push("---");
    lines.push("title: " + JSON.stringify(conv.title || "未命名会话"));
    lines.push("conversationId: " + JSON.stringify(conv.id || ""));
    lines.push("createdAt: " + JSON.stringify(toIso(conv.createdMs) || ""));
    lines.push("updatedAt: " + JSON.stringify(toIso(conv.updatedMs) || ""));
    lines.push("messages: " + (conv.messages ? conv.messages.length : 0));
    lines.push("source: " + JSON.stringify(SOURCE_URL));
    if (conv.partial) lines.push("partial: true");
    lines.push("---");
    lines.push("");
    lines.push("# " + (conv.title || "未命名会话"));
    lines.push("");
    (conv.messages || []).forEach(function (m) {
      var who = m.author === "user" ? "You" : "Copilot";
      var time = m.createdAt != null ? " · " + isoLocal(m.createdAt) : "";
      lines.push("## " + who + time);
      lines.push("");
      lines.push(m.text || "");
      lines.push("");
    });
    if (conv.partial) {
      lines.push("> ⚠️ 该会话的详情接口请求失败，仅包含列表接口返回的最后一条消息。");
      lines.push("");
    }
    return lines.join("\n");
  }

  function combinedMarkdown(convs, account, opts) {
    opts = opts || {};
    var now = opts.now || Date.now();
    var head = [
      "# Copilot 会话导出",
      "",
      "- 导出时间：" + isoLocal(now),
      "- 账户：" + ((account && (account.name || account.upn)) || "未知"),
      "- 会话数：" + convs.length,
      "- 消息数：" + convs.reduce(function (s, c) { return s + (c.messages ? c.messages.length : 0); }, 0),
      ""
    ].join("\n");
    var body = convs.map(function (c) { return conversationMarkdown(c, opts); }).join("\n\n---\n\n");
    return head + "\n" + body + "\n";
  }

  // ───────────────────────── ZIP builder (store / deflate-raw) ─────────────────────────

  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function toBytes(data) {
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    return new TextEncoder().encode(String(data == null ? "" : data));
  }

  async function deflateRaw(bytes) {
    try {
      if (typeof CompressionStream === "undefined" || typeof Blob === "undefined" || typeof Response === "undefined") return null;
      var cs = new CompressionStream("deflate-raw");
      var stream = new Blob([bytes]).stream().pipeThrough(cs);
      var buf = await new Response(stream).arrayBuffer();
      return new Uint8Array(buf);
    } catch (e) {
      return null;
    }
  }

  function dosDateTime(date) {
    var d = date instanceof Date && isFinite(date.getTime()) ? date : new Date();
    var year = d.getFullYear();
    if (year < 1980) return { time: 0, date: (1 << 5) | 1 };
    var time = ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((Math.floor(d.getSeconds() / 2)) & 31);
    var day = (((year - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31);
    return { time: time & 0xFFFF, date: day & 0xFFFF };
  }

  /**
   * Build a ZIP archive (PKZIP, UTF-8 names, deflate-raw when it helps).
   * @param {Array<{name:string,data:string|Uint8Array|ArrayBuffer,date?:Date|number}>} entries
   * @param {{compress?:boolean, now?:number}} [options]
   * @returns {Promise<Uint8Array>}
   */
  async function buildZip(entries, options) {
    options = options || {};
    var compress = options.compress !== false;
    var encoder = new TextEncoder();
    var locals = [];
    var centrals = [];
    var offset = 0;
    var now = options.now || Date.now();

    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      if (!e || !e.name) continue;
      var nameBytes = encoder.encode(String(e.name).replace(/\\/g, "/"));
      var raw = toBytes(e.data);
      var crc = crc32(raw);
      var method = 0;
      var stored = raw;
      if (compress && raw.length > 64) {
        var deflated = await deflateRaw(raw);
        if (deflated && deflated.length < raw.length) { method = 8; stored = deflated; }
      }
      var dt = dosDateTime(e.date != null ? new Date(e.date) : new Date(now));
      var flags = 0x0800; // UTF-8 file names

      var lh = new Uint8Array(30 + nameBytes.length);
      var lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, flags, true);
      lv.setUint16(8, method, true);
      lv.setUint16(10, dt.time, true);
      lv.setUint16(12, dt.date, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, stored.length, true);
      lv.setUint32(22, raw.length, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      lh.set(nameBytes, 30);

      var ch = new Uint8Array(46 + nameBytes.length);
      var cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 0x0314, true); // made by: unix, v2.0
      cv.setUint16(6, 20, true);
      cv.setUint16(8, flags, true);
      cv.setUint16(10, method, true);
      cv.setUint16(12, dt.time, true);
      cv.setUint16(14, dt.date, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, stored.length, true);
      cv.setUint32(24, raw.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      ch.set(nameBytes, 46);

      locals.push(lh, stored);
      centrals.push(ch);
      offset += lh.length + stored.length;
    }

    var centralSize = centrals.reduce(function (s, c) { return s + c.length; }, 0);
    var eocd = new Uint8Array(22);
    var ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, centrals.length, true);
    ev.setUint16(10, centrals.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    var total = offset + centralSize + 22;
    var out = new Uint8Array(total);
    var pos = 0;
    locals.forEach(function (chunk) { out.set(chunk, pos); pos += chunk.length; });
    centrals.forEach(function (chunk) { out.set(chunk, pos); pos += chunk.length; });
    out.set(eocd, pos);
    return out;
  }

  // ───────────────────────── export builders ─────────────────────────

  function readmeText(convs, account, now, opts) {
    opts = opts || {};
    var lines = [
      "Copilot 会话导出包（Claude 数据查看器兼容）",
      "==============================================",
      "",
      "生成时间: " + isoLocal(now),
      "账户: " + ((account && (account.name || account.upn)) || "未知"),
      "会话数: " + convs.length,
      "消息数: " + convs.reduce(function (s, c) { return s + (c.messages ? c.messages.length : 0); }, 0),
      "",
      "使用方法:",
      "  1. 打开 claude_viewer（如 claude_viewer_v5.6.html）。",
      "  2. 把本 ZIP 直接拖进页面，或点击「选择文件」选择本 ZIP。",
      "  3. 左侧会列出全部 Copilot 会话，点击即可阅读、搜索、统计。",
      "",
      "包内文件:",
      "  conversations.json  会话与消息（Claude 导出结构，查看器实际读取的文件）",
      "  users.json          账户信息",
      "  markdown/           每个会话一份 Markdown（查看器会忽略，可用任意编辑器打开）",
      "  copilot_raw.json    原始抓取数据（仅在勾选包含原始数据时存在）",
      "",
      "说明:",
      "  - 查看器中助手消息的显示名称固定为 Claude，但内容来自 Microsoft Copilot。",
      "  - 所有数据仅在本机浏览器内抓取与生成，未上传到任何第三方服务器。"
    ];
    if (opts.partialCount) lines.push("  - 有 " + opts.partialCount + " 个会话详情抓取失败，仅包含列表接口返回的最后一条消息（会话末尾有标注）。");
    return lines.join("\n") + "\n";
  }

  /**
   * Build the Claude-viewer-compatible ZIP.
   * @param {Array} convs normalized conversations (already filtered/sorted)
   * @param {object} account {oid,name,upn}
   * @param {{now?:number, rawExport?:object, compress?:boolean}} [opts]
   * @returns {Promise<{name:string, bytes:Uint8Array}>}
   */
  async function buildClaudeZip(convs, account, opts) {
    opts = opts || {};
    var now = opts.now || Date.now();
    var stamp = stampForFile(now);
    var dateObj = new Date(now);
    var list = convs || [];
    var accountUuid = (account && (account.oid || account.uuid)) || "";
    var claudeConvs = list.map(function (c) { return claudeConversation(c, accountUuid); });
    var entries = [];
    entries.push({ name: "conversations.json", data: JSON.stringify(claudeConvs, null, 1), date: dateObj });
    entries.push({ name: "users.json", data: JSON.stringify([claudeUser(account)], null, 2), date: dateObj });
    if (opts.rawExport) entries.push({ name: "copilot_raw.json", data: JSON.stringify(opts.rawExport), date: dateObj });
    var partialCount = 0;
    list.forEach(function (c, i) {
      if (c.partial) partialCount++;
      var fname = "markdown/" + pad(i + 1, 3) + "_" + sanitizeFilename(c.title || c.id, "conversation") + ".md";
      entries.push({ name: fname, data: conversationMarkdown(c, { index: i + 1 }), date: dateObj });
    });
    entries.push({ name: "README.txt", data: readmeText(list, account, now, { partialCount: partialCount }), date: dateObj });
    var bytes = await buildZip(entries, { compress: opts.compress !== false, now: now });
    return { name: "copilot_claude_export_" + stamp + ".zip", bytes: bytes };
  }

  /**
   * Build a Markdown ZIP with one file per conversation + index.md.
   * @returns {Promise<{name:string, bytes:Uint8Array}>}
   */
  async function buildMarkdownZip(convs, account, opts) {
    opts = opts || {};
    var now = opts.now || Date.now();
    var stamp = stampForFile(now);
    var dateObj = new Date(now);
    var list = convs || [];
    var entries = [];
    var index = [
      "# Copilot 会话索引",
      "",
      "- 导出时间：" + isoLocal(now),
      "- 账户：" + ((account && (account.name || account.upn)) || "未知"),
      "- 会话数：" + list.length,
      "",
      "| # | 标题 | 消息数 | 创建时间 | 文件 |",
      "|---|------|--------|----------|------|"
    ];
    list.forEach(function (c, i) {
      var num = pad(i + 1, 3);
      var fname = num + "_" + sanitizeFilename(c.title || c.id, "conversation") + ".md";
      var rel = "conversations/" + fname;
      entries.push({ name: rel, data: conversationMarkdown(c, { index: i + 1 }), date: dateObj });
      index.push("| " + (i + 1) + " | " + String(c.title || "").replace(/\|/g, "\\|") + " | " + (c.messages ? c.messages.length : 0) + " | " + (isoLocal(c.createdMs) || "—") + " | [" + fname + "](" + rel + ") |");
    });
    entries.unshift({ name: "index.md", data: index.join("\n") + "\n", date: dateObj });
    var bytes = await buildZip(entries, { compress: opts.compress !== false, now: now });
    return { name: "copilot_markdown_" + stamp + ".zip", bytes: bytes };
  }

  /** Build single combined markdown file. */
  function buildSingleMarkdown(convs, account, opts) {
    opts = opts || {};
    var now = opts.now || Date.now();
    return { name: "copilot_conversations_" + stampForFile(now) + ".md", mime: "text/markdown;charset=utf-8", text: combinedMarkdown(convs || [], account, { now: now }) };
  }

  /** Build raw JSON export. */
  function buildRawJson(rawData, opts) {
    opts = opts || {};
    var now = opts.now || Date.now();
    return { name: "copilot_raw_" + stampForFile(now) + ".json", mime: "application/json", text: JSON.stringify(rawData, null, 1) };
  }

  // ───────────────────────── exports ─────────────────────────

  var CORE = {
    VERSION: VERSION,
    SOURCE_URL: SOURCE_URL,
    SKIP_MESSAGE_TYPES: SKIP_MESSAGE_TYPES,
    uuid: uuid,
    uuidNoDash: uuidNoDash,
    toMs: toMs,
    toIso: toIso,
    msToUnixSec: msToUnixSec,
    isoLocal: isoLocal,
    stampForFile: stampForFile,
    sanitizeText: sanitizeText,
    sanitizeFilename: sanitizeFilename,
    cleanTitle: cleanTitle,
    deriveTitle: deriveTitle,
    b64UrlDecode: b64UrlDecode,
    decodeJwt: decodeJwt,
    looksLikeJwt: looksLikeJwt,
    extractCardText: extractCardText,
    parseCitationContent: parseCitationContent,
    rewriteCitations: rewriteCitations,
    formatSources: formatSources,
    resolveMessageText: resolveMessageText,
    isSkippedMessage: isSkippedMessage,
    normalizeConversation: normalizeConversation,
    partialConversationFromOverview: partialConversationFromOverview,
    claudeUser: claudeUser,
    claudeConversation: claudeConversation,
    conversationMarkdown: conversationMarkdown,
    combinedMarkdown: combinedMarkdown,
    crc32: crc32,
    toBytes: toBytes,
    deflateRaw: deflateRaw,
    buildZip: buildZip,
    buildClaudeZip: buildClaudeZip,
    buildMarkdownZip: buildMarkdownZip,
    buildSingleMarkdown: buildSingleMarkdown,
    buildRawJson: buildRawJson
  };

  root.CCE_CORE = CORE;
  if (typeof module !== "undefined" && module.exports) module.exports = CORE;
})(typeof globalThis !== "undefined" ? globalThis : this);
