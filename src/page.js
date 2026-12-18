/*!
 * Copilot Chat Exporter — page.js
 * Runs in the page's MAIN world (document_start). It never touches page content
 * except for observing network calls to the Copilot API and serving commands
 * from the extension's UI panel via window.postMessage.
 *
 * All data stays in this browser tab: nothing is uploaded anywhere.
 * License: MIT
 */
(function () {
  "use strict";

  var CORE = typeof globalThis !== "undefined" ? globalThis.CCE_CORE : null;
  if (!CORE) { try { console.warn("[Copilot 导出器] core.js 未加载"); } catch (e) {} return; }
  var W = typeof window !== "undefined" ? window : globalThis;
  if (W.__CCE_PAGE_LOADED__) return;
  W.__CCE_PAGE_LOADED__ = true;

  var VERSION = CORE.VERSION;
  var SUBSTRATE_BASE = "https://substrate.office.com/m365Copilot";
  var SUBSTRATE_HOST = "substrate.office.com";
  var SCOPE = "https://substrate.office.com/sydney/.default";
  var MSAL_CLIENT_ID = "c0ab8ce9-e9a0-42e7-b064-33d422df41f1";
  var DEFAULT_DELAY = 320;
  var MAX_PAGES = 200;
  var MAX_CHATS = 5000;
  var VARIANTS_A = "feature.EnableLastMessageForGetChats,feature.EnableMRUAgents,feature.EnableHasLoopPages,feature.EnableIsInputControlInGptItem";
  var VARIANTS_B = "feature.EnableLastMessageForGetChats,feature.EnableMRUAgents,feature.EnableHasLoopPages";

  // ───────────────────────── state ─────────────────────────

  var state = {
    auth: null,
    authError: "",
    anchor: { oid: "", tid: "" }, // x-anchormailbox identity observed on real API requests
    conversations: new Map(), // id -> {id, title, chatName, createdMs, updatedMs, messages[], partial, lastMessage, fetchedAt, error}
    rawChatList: new Map(),   // id -> raw overview chat object from GetChats
    rawResponses: new Map(),  // id -> raw GetConversation response
    totalCount: null,
    listLoaded: false,
    listPages: 0,
    failed: new Map(),        // id -> last error message
    busy: { fetching: false, phase: null, done: 0, total: 0, currentTitle: "", startedAt: 0 },
    cancelRequested: false,
    logs: [],
    lastExport: null,
    templates: { GetChats: null, GetConversation: null },
    // Latest observed /m365Copilot/* request (any endpoint). Its headers carry the account's
    // real x-scenario / x-variants (e.g. OfficeWebPremiumConsumerCopilot for personal accounts)
    // which the API enforces, so we reuse them when calling GetChats / GetConversation.
    lastCopilotReq: null,
    requestLog: []
  };

  // ───────────────────────── messaging ─────────────────────────

  function post(msg, transfer) {
    try {
      msg.source = "CCE_PAGE";
      if (transfer && transfer.length) W.postMessage(msg, "*", transfer);
      else W.postMessage(msg, "*");
    } catch (e) { /* ignore */ }
  }

  function log(msg, level) {
    var entry = { t: Date.now(), level: level || "info", msg: String(msg) };
    state.logs.push(entry);
    if (state.logs.length > 150) state.logs.shift();
    post({ type: "CCE_LOG", entry: entry });
  }

  function shortTitle(t) {
    t = String(t || "");
    return t.length > 24 ? t.slice(0, 24) + "…" : t;
  }

  function fmtBytes(n) {
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    return (n / 1024 / 1024).toFixed(2) + " MB";
  }

  function countFetched(partialOnly) {
    var n = 0;
    state.conversations.forEach(function (c) {
      if (c.messages && c.messages.length) {
        if (partialOnly ? c.partial : !c.partial) n++;
      }
    });
    return n;
  }

  function snapshot() {
    var fetched = 0, partial = 0, msgCount = 0;
    state.conversations.forEach(function (c) {
      if (c.messages && c.messages.length) {
        fetched++;
        if (c.partial) partial++;
        msgCount += c.messages.length;
      }
    });
    var auth = state.auth;
    return {
      version: VERSION,
      href: safeUrlForLog(location.href),
      auth: auth
        ? { ok: true, name: auth.name || "", upn: auth.upn || "", oid: auth.oid || "", exp: auth.exp || 0, source: auth.source || "" }
        : { ok: false, error: state.authError || "", hasCaptured: capturedTokens.length > 0 },
      list: { known: state.conversations.size, total: state.totalCount, loaded: state.listLoaded, pages: state.listPages },
      content: { fetched: fetched, partial: partial, messages: msgCount, failed: state.failed.size },
      busy: {
        fetching: !!state.busy.fetching, phase: state.busy.phase || null,
        done: state.busy.done || 0, total: state.busy.total || 0,
        currentTitle: state.busy.currentTitle || ""
      },
      failures: Array.from(state.failed.keys()).slice(0, 30).map(function (id) {
        var c = state.conversations.get(id);
        return { id: id, title: (c && (c.title || c.chatName)) || id, error: state.failed.get(id) || "" };
      }),
      lastExport: state.lastExport,
      logs: state.logs.slice(-80)
    };
  }

  var _stateTimer = null;
  function sendState(force) {
    if (force) {
      if (_stateTimer) { clearTimeout(_stateTimer); _stateTimer = null; }
      post({ type: "CCE_STATE", state: snapshot() });
      return;
    }
    if (_stateTimer) return;
    _stateTimer = setTimeout(function () {
      _stateTimer = null;
      post({ type: "CCE_STATE", state: snapshot() });
    }, 150);
  }

  // ───────────────────────── token acquisition ─────────────────────────

  var capturedTokens = [];

  function noteToken(token, source, kind) {
    if (!CORE.looksLikeJwt(token)) return;
    var claims = CORE.decodeJwt(token) || {}; // empty for Microsoft MSA multi-segment tokens
    var exp = typeof claims.exp === "number" ? claims.exp : 0;
    if (exp && exp * 1000 < Date.now() - 60000) return;
    for (var i = 0; i < capturedTokens.length; i++) {
      if (capturedTokens[i].token === token) {
        if (kind === "copilot") capturedTokens[i].kind = "copilot";
        return;
      }
    }
    capturedTokens.unshift({ token: token, exp: exp, source: source || "captured", kind: kind || "other", at: Date.now() });
    if (capturedTokens.length > 8) capturedTokens.length = 8;
    // A fresh token appeared → try to build auth state. A /m365Copilot/* token supersedes
    // whatever scope was captured first (e.g. the search token): switch to it immediately.
    if (kind === "copilot") {
      if (!state.auth || state.auth.token !== token) {
        state.auth = null;
        state.authError = "";
        probeAuth();
      }
    } else if (!state.auth || !state.auth.token) {
      probeAuth();
    }
  }

  /** Prefer a token captured from a real /m365Copilot/* call; other substrate scopes (search, graph…) are fallbacks only. */
  function pickCapturedToken(excludeToken) {
    var other = null;
    for (var i = 0; i < capturedTokens.length; i++) {
      var r = capturedTokens[i];
      if (!tokenStillValid(r)) continue;
      if (excludeToken && r.token === excludeToken) continue;
      if (r.kind === "copilot") return r;
      if (!other) other = r;
    }
    return other;
  }

  function hasCopilotToken() {
    for (var i = 0; i < capturedTokens.length; i++) {
      if (capturedTokens[i].kind === "copilot" && tokenStillValid(capturedTokens[i])) return true;
    }
    return false;
  }

  /**
   * The Copilot SPA fires some /m365Copilot/* requests a little after load; their token and
   * headers (x-scenario etc.) are what GetChats/GetConversation require. Give them a moment.
   */
  async function waitForCopilotContext(maxMs) {
    if (state.lastCopilotReq && hasCopilotToken()) return true;
    if (!capturedTokens.length) return false; // MSAL-only flow: nothing to wait for
    var t0 = Date.now();
    while (Date.now() - t0 < maxMs) {
      if (state.lastCopilotReq && hasCopilotToken()) return true;
      await sleep(200);
    }
    return false;
  }

  function tokenStillValid(rec) {
    if (!rec || !rec.token) return false;
    if (!rec.exp) return true;
    return rec.exp * 1000 > Date.now() + 20000;
  }

  function parseAnchorValue(v) {
    var m = /^(?:oid|puid):\s*([^@\s]+)@([^\s;]+)/i.exec(String(v || "").trim());
    return m ? { oid: m[1].trim(), tid: m[2].trim() } : null;
  }

  /** Learn oid/tid from the page's own API headers (MSA access tokens are encrypted and carry no readable claims). */
  function noteAnchorFromHeaders(headers) {
    try {
      if (!headers) return;
      var g = parseAnchorValue(headers["x-anchormailbox"] || headers["x-anchor-mailbox"] || "");
      if (g) {
        if (g.oid) state.anchor.oid = g.oid;
        if (g.tid) state.anchor.tid = g.tid;
      }
      var sk = String(headers["x-routingparameter-sessionkey"] || "").trim();
      if (sk && !state.anchor.oid && /^[0-9a-f-]{36}$/i.test(sk)) state.anchor.oid = sk;
    } catch (e) { /* ignore */ }
  }

  function readMsalIds() {
    var out = { localAccountId: "", tenantId: "" };
    try {
      var el = document.getElementById && document.getElementById("identity");
      if (el && el.textContent) {
        var obj = JSON.parse(el.textContent);
        if (obj && obj.objectId) out.localAccountId = String(obj.objectId);
        if (obj && obj.tenantId) out.tenantId = String(obj.tenantId);
      }
    } catch (e) { /* ignore */ }
    if (!out.localAccountId || !out.tenantId) {
      // MSAL key maps hold "<uid>.<utid>" (v2: array of "uid.utid|env|...", v3: "msal.3|uid.utid|env|...")
      try {
        for (var i = 0; i < localStorage.length; i++) {
          var k = localStorage.key(i) || "";
          if (!/^msal\.\d+\.(account|token)\.keys/i.test(k)) continue;
          var raw = localStorage.getItem(k) || "";
          var m = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(raw);
          if (m) {
            if (!out.localAccountId) out.localAccountId = m[1];
            if (!out.tenantId) out.tenantId = m[2];
          }
          if (out.localAccountId && out.tenantId) break;
        }
      } catch (e) { /* ignore */ }
    }
    return out;
  }

  function readCookieValue(name) {
    try {
      var re = new RegExp("(?:^|;)\\s*" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*=\\s*([^;]+)");
      var m = document.cookie.match(re);
      return m ? m[1] : "";
    } catch (e) { return ""; }
  }

  async function importHkdfKey(base64Key) {
    var raw = CORE.b64UrlDecode(base64Key);
    return crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveKey"]);
  }

  async function aesGcmDecrypt(baseKey, nonceB64, context, dataB64) {
    var nonce = CORE.b64UrlDecode(nonceB64);
    var derived = await crypto.subtle.deriveKey(
      { name: "HKDF", salt: nonce, hash: "SHA-256", info: new TextEncoder().encode(context) },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["decrypt"]
    );
    var data = CORE.b64UrlDecode(dataB64);
    var plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(12) }, derived, data);
    return new TextDecoder().decode(plain);
  }

  /**
   * Fallback token source: decrypt the MSAL access token cached in localStorage
   * with the key stored in the `msal.cache.encryption` cookie (same mechanism the
   * Copilot web app itself uses; adapted from the MSAL browser cache format).
   */
  async function tokenFromMsalStorage() {
    var cookieRaw = readCookieValue("msal.cache.encryption");
    if (!cookieRaw) return null;
    var parsed;
    try { parsed = JSON.parse(decodeURIComponent(cookieRaw)); } catch (e) { return null; }
    if (!parsed || !parsed.key) return null;
    var baseKey;
    try { baseKey = await importHkdfKey(parsed.key); } catch (e) { return null; }

    var keys = [];
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (!k) continue;
        var decoded = k;
        try { decoded = decodeURIComponent(k); } catch (e2) { /* keep raw */ }
        var isSubstrateScope = decoded.indexOf("substrate.office.com/sydney") !== -1 || decoded.indexOf(SCOPE) !== -1;
        if (/(?:^|[|\-])accesstoken(?:[|\-])/i.test(decoded) && isSubstrateScope) keys.push(k);
        if (/token\.keys/i.test(decoded)) {
          try {
            var map = JSON.parse(localStorage.getItem(k) || "null");
            var list = (map && (map.accessToken || map.access_token)) || [];
            for (var j = 0; j < list.length; j++) {
              var lk = String(list[j]);
              if (lk.indexOf("substrate.office.com/sydney") !== -1 || lk.indexOf(SCOPE) !== -1) keys.push(lk);
            }
          } catch (e3) { /* ignore */ }
        }
      }
    } catch (e) { /* ignore */ }

    var seen = {};
    keys = keys.filter(function (k) { if (seen[k]) return false; seen[k] = true; return true; });

    for (var n = 0; n < keys.length; n++) {
      var keyName = keys[n];
      var rawVal = null;
      try { rawVal = localStorage.getItem(keyName); } catch (e) { continue; }
      if (!rawVal) continue;
      var payload;
      try { payload = JSON.parse(rawVal); } catch (e) { continue; }
      if (!payload || typeof payload !== "object") continue;
      // older MSAL cache shape stores the JWT in plain text
      if (typeof payload.secret === "string" && CORE.looksLikeJwt(payload.secret)) return payload.secret;
      if (payload.data && payload.nonce) {
        var contexts = [MSAL_CLIENT_ID];
        var m = /(?:accesstoken)[|\-]([0-9a-fA-F-]{36})[|\-]/i.exec(decodeURIComponent(keyName));
        if (m && contexts.indexOf(m[1]) === -1) contexts.push(m[1]);
        if (typeof payload.clientId === "string" && payload.clientId && contexts.indexOf(payload.clientId) === -1) contexts.push(payload.clientId);
        for (var c = 0; c < contexts.length; c++) {
          try {
            var dec = await aesGcmDecrypt(baseKey, payload.nonce, contexts[c], payload.data);
            var obj = JSON.parse(dec);
            if (obj && typeof obj.secret === "string" && CORE.looksLikeJwt(obj.secret)) return obj.secret;
          } catch (e4) { /* wrong context → try next */ }
        }
      }
    }
    return null;
  }

  /**
   * Display name / sign-in name from the MSAL id token cache (same encryption as access tokens).
   * Needed for Microsoft personal (MSA) accounts whose access tokens carry encrypted claims.
   */
  async function profileFromMsalStorage() {
    try {
      var cookieRaw = readCookieValue("msal.cache.encryption");
      if (!cookieRaw) return null;
      var parsed = JSON.parse(decodeURIComponent(cookieRaw));
      if (!parsed || !parsed.key) return null;
      var baseKey = await importHkdfKey(parsed.key);
      var keys = [];
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (!k) continue;
        var decoded = k;
        try { decoded = decodeURIComponent(k); } catch (e) {}
        if (/(?:^|[|\-])idtoken(?:[|\-])/i.test(decoded) && decoded.indexOf(MSAL_CLIENT_ID) !== -1) keys.push(k);
      }
      for (var n = 0; n < keys.length; n++) {
        var payload = null;
        try { payload = JSON.parse(localStorage.getItem(keys[n]) || "null"); } catch (e) { continue; }
        if (!payload) continue;
        var secret = typeof payload.secret === "string" ? payload.secret : null;
        if (!secret && payload.data && payload.nonce) {
          try {
            var dec = await aesGcmDecrypt(baseKey, payload.nonce, MSAL_CLIENT_ID, payload.data);
            var obj = JSON.parse(dec);
            if (obj && typeof obj.secret === "string") secret = obj.secret;
          } catch (e2) { /* try next */ }
        }
        if (!secret) continue;
        var claims = CORE.decodeJwt(secret) || {};
        var name = claims.name || claims.given_name || "";
        var upn = claims.upn || claims.preferred_username || claims.email || claims.unique_name || "";
        if (name || upn) return { name: String(name), upn: String(upn) };
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  function authFromToken(token, source, kind) {
    var claims = CORE.decodeJwt(token) || {};
    var oid = claims.oid || claims.sub || "";
    var tid = claims.tid || "";
    if ((!oid || !tid) && state.anchor) {
      if (!oid) oid = state.anchor.oid || "";
      if (!tid) tid = state.anchor.tid || "";
    }
    if (!oid || !tid) {
      var ids = readMsalIds();
      if (!oid) oid = ids.localAccountId;
      if (!tid) tid = ids.tenantId;
    }
    if (!oid || !tid) return null;
    return {
      token: token,
      oid: String(oid),
      tid: String(tid),
      name: claims.name || claims.given_name || "",
      upn: claims.upn || claims.unique_name || claims.preferred_username || claims.email || "",
      exp: typeof claims.exp === "number" ? claims.exp : 0,
      source: source,
      kind: kind || "msal"
    };
  }

  async function ensureAuth(opts) {
    opts = opts || {};
    var cur = state.auth;
    if (!opts.force && cur && cur.token && (!cur.exp || cur.exp * 1000 > Date.now() + 20000)) {
      // Keep using the current token unless it is not the Copilot-scoped one and a better one exists.
      if (cur.kind === "copilot" || cur.kind === "msal" || !hasCopilotToken()) return cur;
    }

    var chosen = null;
    if (opts.force) {
      try {
        var mt = await tokenFromMsalStorage();
        if (mt && mt !== (cur && cur.token)) chosen = { token: mt, source: "msal", kind: "msal" };
      } catch (e) { /* ignore */ }
    }
    if (!chosen) {
      var rec = pickCapturedToken(opts.force && cur ? cur.token : null);
      if (rec) chosen = { token: rec.token, source: "captured", kind: rec.kind };
    }
    if (!chosen && !opts.force) {
      try {
        var t = await tokenFromMsalStorage();
        if (t) chosen = { token: t, source: "msal", kind: "msal" };
      } catch (e) { /* ignore */ }
    }
    if (!chosen && opts.force) {
      var rec2 = pickCapturedToken(null);
      if (rec2) chosen = { token: rec2.token, source: "captured", kind: rec2.kind };
    }
    if (!chosen) {
      state.authError = "未获取到 Copilot 访问令牌：请确认已登录 copilot.cloud.microsoft 并至少打开过一个会话，然后刷新页面重试。";
      state.auth = null;
      throw new Error(state.authError);
    }
    var auth = authFromToken(chosen.token, chosen.source, chosen.kind);
    if (auth && !auth.name && !auth.upn) {
      try {
        var prof = await profileFromMsalStorage();
        if (prof) { auth.name = prof.name || ""; auth.upn = prof.upn || ""; }
      } catch (e) { /* ignore */ }
    }
    if (!auth) {
      state.authError = "访问令牌中缺少 oid/tid 声明，无法构造 Copilot API 请求头。请刷新页面后重试。";
      state.auth = null;
      throw new Error(state.authError);
    }
    state.auth = auth;
    state.authError = "";
    return auth;
  }

  var _authProbe = null;
  function probeAuth() {
    if (state.auth && state.auth.token) return Promise.resolve(state.auth);
    if (_authProbe) return _authProbe;
    _authProbe = ensureAuth().then(function (a) {
      _authProbe = null;
      sendState(true);
      return a;
    }, function (e) {
      _authProbe = null;
      state.authError = e && e.message ? e.message : String(e);
      sendState(true);
      return null;
    });
    return _authProbe;
  }

  // ───────────────────────── network observation ─────────────────────────

  function safeUrlForLog(url) {
    try {
      var u = new URL(url, location.href);
      return u.origin + u.pathname;
    } catch (e) {
      return String(url || "").split("?")[0].slice(0, 160);
    }
  }

  function isCopilotApiUrl(url) {
    if (!url) return false;
    try {
      var u = new URL(url, location.href);
      if (u.hostname === SUBSTRATE_HOST) return true;
      if (/\/m365copilot(\/|$)/i.test(u.pathname)) return true;
      return false;
    } catch (e) {
      return /substrate\.office\.com|m365copilot/i.test(String(url));
    }
  }

  function endpointOf(url) {
    var s = String(url || "");
    if (/\/GetChats(\?|\/|$)/i.test(s)) return "GetChats";
    if (/\/GetConversation(\?|\/|$)/i.test(s)) return "GetConversation";
    return "";
  }

  function headersToObject(h) {
    var out = {};
    try {
      if (!h) return out;
      if (typeof Headers !== "undefined" && h instanceof Headers) {
        h.forEach(function (v, k) { out[String(k).toLowerCase()] = v; });
      } else if (Array.isArray(h)) {
        h.forEach(function (p) { if (p && p.length >= 2) out[String(p[0]).toLowerCase()] = String(p[1]); });
      } else if (typeof h === "object") {
        Object.keys(h).forEach(function (k) { out[String(k).toLowerCase()] = String(h[k]); });
      }
    } catch (e) { /* ignore */ }
    return out;
  }

  function pickTemplateHeaders(headers) {
    var out = {};
    Object.keys(headers || {}).forEach(function (k) {
      var lk = k.toLowerCase();
      if (lk === "authorization" || lk === "cookie" || lk === "content-length" || lk === "host") return;
      if (lk.indexOf("x-") === 0 || lk === "content-type" || lk === "accept") out[lk] = headers[k];
    });
    return out;
  }

  function inspectFetchArgs(input, init) {
    var info = { url: "", method: "GET", headers: {}, body: null };
    try {
      if (typeof input === "string") info.url = input;
      else if (input && typeof input.url === "string") { info.url = input.url; info.method = String(input.method || "GET").toUpperCase(); info.headers = headersToObject(input.headers); }
      else if (input && typeof input.href === "string") info.url = input.href;
      else info.url = String(input == null ? "" : input);
      if (init && typeof init === "object") {
        if (init.method) info.method = String(init.method).toUpperCase();
        if (init.headers) {
          var hi = headersToObject(init.headers);
          Object.keys(hi).forEach(function (k) { info.headers[k] = hi[k]; });
        }
        if (typeof init.body === "string") info.body = init.body;
      }
    } catch (e) { /* ignore */ }
    return info;
  }

  function handleObservedRequest(info) {
    var ep = endpointOf(info.url);
    noteAnchorFromHeaders(info.headers);
    var authHeader = info.headers["authorization"] || "";
    var isCopilotPath = /\/m365copilot(\/|$)/i.test(String(info.url));
    var m = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (m) noteToken(m[1].trim(), "captured", isCopilotPath ? "copilot" : "other");
    if (isCopilotPath && info.url) {
      state.lastCopilotReq = { url: safeUrlForLog(info.url), method: info.method || "GET", headers: pickTemplateHeaders(info.headers), at: Date.now() };
    }
    if (ep) {
      state.templates[ep] = {
        url: String(info.url),
        method: info.method || "GET",
        headers: pickTemplateHeaders(info.headers),
        body: info.body || null,
        at: Date.now()
      };
    }
    var entry = { at: Date.now(), method: info.method || "GET", url: safeUrlForLog(info.url), endpoint: ep, status: null };
    info._cceLog = entry;
    state.requestLog.push(entry);
    if (state.requestLog.length > 40) state.requestLog.shift();
  }

  function handleObservedResponse(info, status, json) {
    try {
      if (info && info._cceLog) info._cceLog.status = status;
      var ep = endpointOf(info ? info.url : "");
      if (!json || !ep) return;
      if (ep === "GetChats") ingestChatListResponse(json);
      else if (ep === "GetConversation") ingestConversationResponse(json);
      sendState();
    } catch (e) { /* never break the page */ }
  }

  // ───────────────────────── data ingestion ─────────────────────────

  function extractChats(data) {
    if (!data) return [];
    if (Array.isArray(data)) return data;
    if (Array.isArray(data.chats)) return data.chats;
    if (Array.isArray(data.value)) return data.value;
    if (data.result && Array.isArray(data.result.value)) return data.result.value;
    if (data.result && Array.isArray(data.result.chats)) return data.result.chats;
    return [];
  }

  function upsertChat(chat) {
    if (!chat || typeof chat !== "object") return;
    var id = chat.conversationId || chat.id;
    if (!id) return;
    id = String(id);
    var c = state.conversations.get(id);
    if (!c) {
      c = { id: id, title: "", chatName: "", createdMs: null, updatedMs: null, messages: [], partial: false, lastMessage: null, fetchedAt: 0, error: "" };
      state.conversations.set(id, c);
    }
    if (chat.chatName) {
      c.chatName = CORE.cleanTitle(chat.chatName);
      c.title = c.chatName;
    }
    var cm = CORE.toMs(chat.createTimeUtc);
    if (cm != null) c.createdMs = cm;
    var um = CORE.toMs(chat.updateTimeUtc);
    if (um != null) c.updatedMs = um;
    if (chat.lastMessage) c.lastMessage = chat.lastMessage;
    var prevRaw = state.rawChatList.get(id) || {};
    var merged = {};
    Object.keys(prevRaw).forEach(function (k) { merged[k] = prevRaw[k]; });
    Object.keys(chat).forEach(function (k) { if (chat[k] !== undefined) merged[k] = chat[k]; });
    state.rawChatList.set(id, merged);
  }

  function ingestChatListResponse(data) {
    var chats = extractChats(data);
    if (!chats.length) return;
    var total = data && data.totalCountOfSavedChats != null ? data.totalCountOfSavedChats : (data && data.totalCount);
    if (typeof total === "number") state.totalCount = total;
    for (var i = 0; i < chats.length; i++) upsertChat(chats[i]);
    state.listLoaded = true;
  }

  function ingestConversationResponse(raw) {
    if (!raw || typeof raw !== "object") return;
    var id = String(raw.conversationId || raw.id || "");
    if (!id) return;
    var existing = state.conversations.get(id);
    var conv = CORE.normalizeConversation(raw, existing
      ? { id: id, chatName: existing.chatName, createdMs: existing.createdMs, updatedMs: existing.updatedMs }
      : { id: id });
    if (!conv.messages.length && existing && existing.messages && existing.messages.length) return;
    // passive capture must not mark a conversation as failed/partial
    if (!conv.messages.length) return;
    applyConversation(conv, null);
  }

  function applyConversation(conv, rawResponse) {
    var id = conv.id;
    var existing = state.conversations.get(id);
    if (!existing) {
      existing = { id: id, title: "", chatName: "", createdMs: null, updatedMs: null, messages: [], partial: false, lastMessage: null, fetchedAt: 0, error: "" };
      state.conversations.set(id, existing);
    }
    existing.messages = conv.messages || [];
    existing.partial = !!conv.partial;
    if (conv.chatName) existing.chatName = conv.chatName;
    if (conv.title) existing.title = conv.title;
    if (!existing.title) existing.title = conv.title || existing.chatName || CORE.deriveTitle(existing.messages) || "未命名会话";
    if (conv.createdMs != null) existing.createdMs = conv.createdMs;
    if (conv.updatedMs != null) existing.updatedMs = conv.updatedMs;
    existing.fetchedAt = Date.now();
    existing.error = "";
    if (rawResponse && !rawResponse.__partial) state.rawResponses.set(id, rawResponse);
  }

  // ───────────────────────── hooks (fetch / XHR) ─────────────────────────

  var nativeFetch = typeof W.fetch === "function" ? W.fetch.bind(W) : null;

  if (nativeFetch) {
    W.fetch = function (input, init) {
      var info = null;
      var isApi = false;
      try {
        info = inspectFetchArgs(input, init);
        isApi = isCopilotApiUrl(info.url);
        if (isApi) handleObservedRequest(info);
      } catch (e) { /* ignore */ }
      var p = nativeFetch(input, init);
      if (isApi && p && typeof p.then === "function") {
        try {
          p.then(function (res) {
            try {
              if (!res) return;
              var ct = "";
              try { ct = (res.headers && res.headers.get && res.headers.get("content-type")) || ""; } catch (e) {}
              if (ct && ct.toLowerCase().indexOf("json") === -1) { if (info._cceLog) info._cceLog.status = res.status; return; }
              res.clone().json().then(function (json) {
                handleObservedResponse(info, res.status, json);
              }, function () {
                if (info._cceLog) info._cceLog.status = res.status;
              });
            } catch (e) { /* ignore */ }
          }, function () { /* network error: ignore */ });
        } catch (e) { /* ignore */ }
      }
      return p;
    };
  }

  if (typeof XMLHttpRequest !== "undefined" && XMLHttpRequest.prototype) {
    var XHR = XMLHttpRequest.prototype;
    var origOpen = XHR.open;
    var origSend = XHR.send;
    var origSetHeader = XHR.setRequestHeader;
    XHR.open = function (method, url) {
      try { this.__cce = { method: String(method || "GET").toUpperCase(), url: String(url || ""), headers: {}, body: null }; } catch (e) {}
      return origOpen.apply(this, arguments);
    };
    XHR.setRequestHeader = function (k, v) {
      try { if (this.__cce) this.__cce.headers[String(k).toLowerCase()] = String(v); } catch (e) {}
      return origSetHeader.apply(this, arguments);
    };
    XHR.send = function (body) {
      var self = this;
      try {
        var info = self.__cce;
        if (info) {
          if (typeof body === "string") info.body = body;
          if (isCopilotApiUrl(info.url)) {
            handleObservedRequest(info);
            self.addEventListener("load", function () {
              try {
                if (self.status < 200 || self.status >= 300) { if (info._cceLog) info._cceLog.status = self.status; return; }
                var ct = self.getResponseHeader ? (self.getResponseHeader("content-type") || "") : "";
                if (ct && ct.toLowerCase().indexOf("json") === -1) { if (info._cceLog) info._cceLog.status = self.status; return; }
                var json = JSON.parse(self.responseText);
                handleObservedResponse(info, self.status, json);
              } catch (e) { /* ignore */ }
            });
          }
        }
      } catch (e) { /* ignore */ }
      return origSend.apply(this, arguments);
    };
  }

  // ───────────────────────── API client ─────────────────────────

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function parseTemplateRequest(tpl) {
    if (!tpl) return null;
    try {
      if (tpl.url) {
        var u = new URL(tpl.url, location.href);
        var raw = u.searchParams.get("request");
        if (raw) return JSON.parse(raw);
      }
    } catch (e) { /* ignore */ }
    if (tpl.body) {
      try {
        var b = JSON.parse(tpl.body);
        if (b && typeof b === "object") return b;
      } catch (e) { /* ignore */ }
    }
    return null;
  }

  function templateVariants(tpl) {
    if (!tpl || !tpl.url) return "";
    try {
      var u = new URL(tpl.url, location.href);
      return u.searchParams.get("variants") || "";
    } catch (e) { return ""; }
  }

  function buildEndpointUrl(endpoint, params, variants) {
    var tpl = state.templates[endpoint];
    if (tpl && tpl.url) {
      try {
        var u = new URL(tpl.url, location.href);
        if (u.searchParams.has("request")) {
          u.searchParams.set("request", JSON.stringify(params));
          return u.href;
        }
        if ((tpl.method || "GET").toUpperCase() === "GET") {
          u.searchParams.set("request", JSON.stringify(params));
          return u.href;
        }
      } catch (e) { /* fall through to default */ }
    }
    var url = SUBSTRATE_BASE + "/" + endpoint + "?request=" + encodeURIComponent(JSON.stringify(params));
    if (variants) url += "&variants=" + encodeURIComponent(variants);
    return url;
  }

  function buildHeaders(auth, endpoint) {
    // Headers the app actually sends (per-endpoint template if seen, else any /m365Copilot/* call).
    // Personal (MSA) accounts are rejected with HTTP 403 unless x-scenario matches what the
    // real app uses (e.g. OfficeWebPremiumConsumerCopilot), so these must win over defaults.
    var tpl = state.templates[endpoint] || state.lastCopilotReq;
    var h = {};
    if (tpl && tpl.headers) {
      Object.keys(tpl.headers).forEach(function (k) {
        var lk = k.toLowerCase();
        if (lk === "authorization" || lk === "x-clientrequestid" || lk === "cookie" || lk === "content-length" || lk === "host") return;
        h[lk] = tpl.headers[k];
      });
    }
    h["authorization"] = "Bearer " + auth.token;
    if (!h["content-type"]) h["content-type"] = "application/json";
    if (!h["x-anchormailbox"]) h["x-anchormailbox"] = "Oid:" + auth.oid + "@" + auth.tid;
    h["x-clientrequestid"] = CORE.uuidNoDash();
    if (!h["x-routingparameter-sessionkey"]) h["x-routingparameter-sessionkey"] = auth.oid;
    if (!h["x-scenario"]) h["x-scenario"] = "OfficeWebIncludedCopilot";
    return h;
  }

  /** Merge non-identifying fields from the captured request template (e.g. extra flags the app sends). */
  function mergeTemplateParams(endpoint, params) {
    var base = parseTemplateRequest(state.templates[endpoint]);
    if (!base || typeof base !== "object" || Array.isArray(base)) return params;
    var skip = { conversationId: 1, traceId: 1, syncState: 1, continuationToken: 1, MaxReturnedChatsCount: 1 };
    var out = {};
    Object.keys(base).forEach(function (k) { if (!skip[k]) out[k] = base[k]; });
    Object.keys(params).forEach(function (k) { if (params[k] !== undefined) out[k] = params[k]; });
    return out;
  }

  async function rawRequest(endpoint, params, auth, variants) {
    params = mergeTemplateParams(endpoint, params);
    var url = buildEndpointUrl(endpoint, params, variants);
    var headers = buildHeaders(auth, endpoint);
    var tpl = state.templates[endpoint];
    var method = (tpl && tpl.method) || "GET";
    var body;
    if (method !== "GET") {
      if (tpl && tpl.body) {
        try {
          var parsed = JSON.parse(tpl.body);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            Object.keys(params).forEach(function (k) { if (params[k] !== undefined) parsed[k] = params[k]; });
            body = JSON.stringify(parsed);
          } else body = tpl.body;
        } catch (e) { body = tpl.body; }
      } else body = JSON.stringify(params);
    }
    var res = await nativeFetch(url, { method: method, headers: headers, body: body });
    var text = "";
    try { text = await res.text(); } catch (e) { /* ignore */ }
    var json = null;
    if (text) { try { json = JSON.parse(text); } catch (e) { /* not json */ } }
    return { status: res.status, ok: !!res.ok, json: json, text: text };
  }

  async function apiCall(endpoint, params, opts) {
    opts = opts || {};
    var attempt = 0;
    var refreshed = false;
    while (true) {
      attempt++;
      var auth = await ensureAuth();
      var r;
      try {
        r = await rawRequest(endpoint, params, auth, opts.variants);
      } catch (e) {
        if (attempt <= 2) { await sleep(700 * attempt); continue; }
        throw new Error(endpoint + " 网络错误：" + (e && e.message ? e.message : String(e)));
      }
      if (r.ok && r.json) return r.json;
      if ((r.status === 401 || r.status === 403) && !refreshed) {
        refreshed = true;
        if (!(state.lastCopilotReq && hasCopilotToken())) await waitForCopilotContext(6000);
        await sleep(400);
        var fresh = null;
        try { fresh = await ensureAuth({ force: true }); } catch (e2) { fresh = null; }
        if (fresh && fresh.token && fresh.token !== auth.token) continue;
        throw new Error(endpoint + " 鉴权失败（HTTP " + r.status + "）。请刷新页面后重试。");
      }
      if (r.status === 429 || r.status === 500 || r.status === 502 || r.status === 503 || r.status === 504) {
        if (attempt <= 3) {
          var wait = 1400 * attempt + Math.floor(Math.random() * 400);
          log(endpoint + " 返回 HTTP " + r.status + "，" + wait + "ms 后重试（第 " + attempt + " 次）…", "warn");
          await sleep(wait);
          continue;
        }
      }
      var snippet = String(r.text || "").replace(/\s+/g, " ").slice(0, 160);
      throw new Error(endpoint + " 返回 HTTP " + r.status + (snippet ? "：" + snippet : ""));
    }
  }

  // ───────────────────────── chat list ─────────────────────────

  async function runListStrategy(st, auth) {
    var kind = st.kind;
    var baseParams = null;
    var variants = "";
    if (kind === "template") {
      var parsed = parseTemplateRequest(state.templates.GetChats);
      if (parsed && typeof parsed === "object") {
        baseParams = parsed;
        variants = templateVariants(state.templates.GetChats);
      } else {
        kind = "bizchat";
      }
    }
    if (kind === "bizchat") {
      baseParams = {
        source: "officeweb",
        traceId: CORE.uuid(),
        threadType: "bizchat",
        MaxReturnedChatsCount: 50,
        mergeWorkWebChats: true,
        includeChatsWithHarmfulContentProtectionDisabled: true
      };
      variants = VARIANTS_A;
    } else if (kind === "webchat") {
      baseParams = {
        source: "officeweb",
        traceId: CORE.uuid(),
        threadType: "webchat",
        MaxReturnedChatsCount: 500
      };
      variants = VARIANTS_B;
    }
    if (!baseParams) return { chats: [] };

    var all = [];
    var seen = {};
    var syncState = null;
    var lastSyncUsed = null;
    var zeroStreak = 0;
    var pages = 0;

    while (pages < MAX_PAGES) {
      pages++;
      var params = {};
      Object.keys(baseParams).forEach(function (k) { if (k !== "syncState" && k !== "continuationToken") params[k] = baseParams[k]; });
      params.source = params.source || "officeweb";
      params.traceId = CORE.uuidNoDash();
      if (syncState) params.syncState = syncState;
      if (kind !== "webchat") {
        if (typeof params.MaxReturnedChatsCount !== "number" || params.MaxReturnedChatsCount < 50) params.MaxReturnedChatsCount = 50;
      } else {
        params.MaxReturnedChatsCount = Math.max(500, Number(params.MaxReturnedChatsCount) || 0);
      }

      var data = await apiCall("GetChats", params, { variants: variants });
      var chats = extractChats(data);
      var total = data && (data.totalCountOfSavedChats != null ? data.totalCountOfSavedChats : data.totalCount);
      if (typeof total === "number") state.totalCount = total;
      state.listPages = pages;

      var newCount = 0;
      for (var i = 0; i < chats.length; i++) {
        var ch = chats[i];
        var cid = ch && (ch.conversationId || ch.id);
        if (!cid) continue;
        upsertChat(ch);
        if (!seen[cid]) { seen[cid] = true; all.push(ch); newCount++; }
      }
      if (newCount > 0) zeroStreak = 0; else zeroStreak++;
      state.listLoaded = true;
      log("会话列表第 " + pages + " 页：本页 " + chats.length + " 条，新增 " + newCount + " 条（累计 " + all.length + " 条）");
      sendState();

      var nextSync = data && (data.syncState || data.nextSyncState || data.continuationToken) || null;
      if (!nextSync || nextSync === lastSyncUsed || chats.length === 0 || zeroStreak >= 2) break;
      if (all.length >= MAX_CHATS) break;
      lastSyncUsed = nextSync;
      syncState = nextSync;
      await sleep(220);
    }
    return { chats: all };
  }

  async function fetchChatList() {
    var auth = await ensureAuth();
    var strategies = [];
    if (state.templates.GetChats) strategies.push({ name: "页面模板", kind: "template" });
    strategies.push({ name: "bizchat", kind: "bizchat" });
    strategies.push({ name: "webchat", kind: "webchat" });

    var errors = [];
    for (var s = 0; s < strategies.length; s++) {
      var st = strategies[s];
      try {
        var res = await runListStrategy(st, auth);
        if (res.chats.length) {
          if (st.kind !== "template") log("会话列表获取成功（策略：" + st.name + "），共 " + res.chats.length + " 条", "info");
          return res;
        }
        log("列表策略「" + st.name + "」返回 0 个会话" + (s < strategies.length - 1 ? "，尝试下一种…" : ""), "warn");
      } catch (e) {
        var msg = e && e.message ? e.message : String(e);
        errors.push(st.name + "：" + msg);
        log("列表策略「" + st.name + "」失败：" + msg, "warn");
      }
    }
    if (errors.length) throw new Error("获取会话列表失败。" + errors[errors.length - 1]);
    return { chats: [] };
  }

  // ───────────────────────── content fetching ─────────────────────────

  function filterByRange(list, rangeDays) {
    if (!rangeDays || !(rangeDays > 0)) return list.slice();
    var cutoff = Date.now() - rangeDays * 86400000;
    return list.filter(function (c) {
      var ts = c.createdMs != null ? c.createdMs : c.updatedMs;
      if (ts == null) return true;
      return ts >= cutoff;
    });
  }

  function sortConversations(list) {
    return list.sort(function (a, b) {
      return (b.updatedMs || b.createdMs || 0) - (a.updatedMs || a.createdMs || 0);
    });
  }

  async function fetchContents(ids, opts) {
    opts = opts || {};
    var delay = opts.delay != null ? opts.delay : DEFAULT_DELAY;
    var okCount = 0, failCount = 0;
    for (var i = 0; i < ids.length; i++) {
      if (state.cancelRequested) { log("已取消抓取（已完成 " + i + "/" + ids.length + "）", "warn"); break; }
      var id = ids[i];
      var c = state.conversations.get(id);
      if (!c) continue;
      state.busy.phase = "content";
      state.busy.currentTitle = c.title || c.chatName || id;
      state.busy.currentId = id;
      sendState();
      try {
        var raw = await apiCall("GetConversation", { conversationId: id, source: "officeweb", traceId: CORE.uuidNoDash() }, {});
        if (!raw || typeof raw !== "object") throw new Error("响应为空");
        var conv = CORE.normalizeConversation(raw, { id: id, chatName: c.chatName, createdMs: c.createdMs, updatedMs: c.updatedMs });
        applyConversation(conv, raw);
        state.failed.delete(id);
        if (!conv.messages.length) log("会话「" + shortTitle(c.title) + "」没有可导出的消息", "warn");
        okCount++;
      } catch (e) {
        var msg = e && e.message ? e.message : String(e);
        var partial = null;
        try {
          if (c.lastMessage) {
            partial = CORE.partialConversationFromOverview({
              conversationId: id, chatName: c.chatName, createTimeUtc: c.createdMs,
              updateTimeUtc: c.updatedMs, lastMessage: c.lastMessage
            });
          }
        } catch (e2) { partial = null; }
        if (partial && partial.messages.length) {
          partial.createdMs = c.createdMs; partial.updatedMs = c.updatedMs;
          applyConversation(partial, { __partial: true });
          state.failed.set(id, msg);
          failCount++;
          log("会话「" + shortTitle(c.title) + "」详情抓取失败，已用列表中的最后一条消息兜底：" + msg, "warn");
        } else {
          state.failed.set(id, msg);
          failCount++;
          log("会话「" + shortTitle(c.title) + "」抓取失败：" + msg, "error");
        }
      }
      state.busy.done++;
      sendState();
      if (i < ids.length - 1 && !state.cancelRequested) await sleep(delay);
    }
    return { okCount: okCount, failCount: failCount };
  }

  async function fetchAll(opts) {
    opts = opts || {};
    if (state.busy.fetching) throw new Error("正在抓取中，请稍候或先取消。");
    state.cancelRequested = false;
    state.busy = { fetching: true, phase: "list", done: 0, total: 0, currentTitle: "正在获取会话列表…", startedAt: Date.now() };
    sendState(true);
    try {
      await ensureAuth();
      await waitForCopilotContext(Number(opts.waitContextMs != null ? opts.waitContextMs : 9000));
      log("开始抓取：先获取会话列表…");
      await fetchChatList();
      var candidates = filterByRange(Array.from(state.conversations.values()), opts.rangeDays || 0);
      sortConversations(candidates);
      var toFetch = candidates.filter(function (c) {
        if (opts.force) return true;
        if (!(c.messages && c.messages.length > 0)) return true;
        if (c.partial) return true;
        if (state.failed.has(c.id)) return true;
        return false;
      });
      var already = candidates.length - toFetch.length;
      state.busy.phase = "content";
      state.busy.total = candidates.length;
      state.busy.done = already;
      sendState(true);
      log("范围内共 " + candidates.length + " 个会话" + (already ? "（已有内容 " + already + " 个）" : "") + "，本次需抓取 " + toFetch.length + " 个");
      if (toFetch.length) {
        await fetchContents(toFetch.map(function (c) { return c.id; }), { delay: opts.delay });
      }
      var full = countFetched(false), part = countFetched(true);
      var doneMsg = "抓取完成：完整 " + full + " 个" + (part ? "，兜底 " + part + " 个" : "") + (state.failed.size ? "，失败 " + state.failed.size + " 个" : "");
      log(doneMsg, state.failed.size ? "warn" : "info");
      return { total: candidates.length, fetched: full + part, partial: part, failed: state.failed.size };
    } finally {
      state.busy = { fetching: false, phase: null, done: 0, total: 0, currentTitle: "", startedAt: 0 };
      state.cancelRequested = false;
      sendState(true);
    }
  }

  async function retryFailed(opts) {
    opts = opts || {};
    if (state.busy.fetching) throw new Error("正在抓取中，请稍候或先取消。");
    var ids = Array.from(state.failed.keys());
    if (!ids.length) return { total: 0, okCount: 0, failCount: 0 };
    state.cancelRequested = false;
    state.busy = { fetching: true, phase: "content", done: 0, total: ids.length, currentTitle: "", startedAt: Date.now() };
    sendState(true);
    try {
      log("重试 " + ids.length + " 个失败会话…");
      var res = await fetchContents(ids, { delay: opts.delay });
      log("重试结束：成功 " + res.okCount + " 个，仍失败 " + res.failCount + " 个", res.failCount ? "warn" : "info");
      return { total: ids.length, okCount: res.okCount, failCount: res.failCount };
    } finally {
      state.busy = { fetching: false, phase: null, done: 0, total: 0, currentTitle: "", startedAt: 0 };
      state.cancelRequested = false;
      sendState(true);
    }
  }

  // ───────────────────────── export ─────────────────────────

  function exportableConvs(opts) {
    opts = opts || {};
    var list = filterByRange(Array.from(state.conversations.values()), opts.rangeDays || 0);
    list = list.filter(function (c) { return c.messages && c.messages.length > 0; });
    list.forEach(function (c) {
      if (!c.title) c.title = c.chatName || CORE.deriveTitle(c.messages) || "未命名会话";
    });
    list.sort(function (a, b) { return (a.createdMs || 0) - (b.createdMs || 0); });
    return list;
  }

  function buildRawExport(list) {
    var auth = state.auth || {};
    var chats = [];
    state.rawChatList.forEach(function (v) { chats.push(v); });
    var conversations = [];
    list.forEach(function (c) {
      var raw = state.rawResponses.get(c.id);
      if (raw) {
        conversations.push(raw);
      } else {
        conversations.push({
          conversationId: c.id, chatName: c.title, __partial: true,
          note: "GetConversation failed; only overview data is available",
          lastMessage: c.lastMessage || null
        });
      }
    });
    return {
      exportedAt: new Date().toISOString(),
      source: "copilot.cloud.microsoft / m365.cloud.microsoft (Substrate m365Copilot API)",
      account: { oid: auth.oid || "", tid: auth.tid || "", name: auth.name || "", upn: auth.upn || "" },
      chatList: chats,
      conversations: conversations
    };
  }

  async function runExport(format, opts) {
    opts = opts || {};
    var list = exportableConvs(opts);
    if (!list.length) {
      throw new Error("没有可导出的会话内容：请先点击「抓取全部会话」，等进度完成后再导出。");
    }
    var auth = state.auth || {};
    var account = { oid: auth.oid || "", name: auth.name || "", upn: auth.upn || "" };
    var now = Date.now();
    var out = null;
    if (format === "claude") {
      out = await CORE.buildClaudeZip(list, account, { now: now, rawExport: opts.includeRaw === false ? null : buildRawExport(list) });
      out.mime = "application/zip";
    } else if (format === "markdown-zip") {
      out = await CORE.buildMarkdownZip(list, account, { now: now });
      out.mime = "application/zip";
    } else if (format === "markdown-single") {
      out = CORE.buildSingleMarkdown(list, account, { now: now });
    } else if (format === "raw") {
      out = CORE.buildRawJson(buildRawExport(list), { now: now });
    } else {
      throw new Error("未知导出格式：" + format);
    }
    var bytes = out.bytes instanceof Uint8Array ? out.bytes : new TextEncoder().encode(out.text);
    var buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    post({
      type: "CCE_FILE", id: CORE.uuid(), filename: out.name,
      mime: out.mime || "application/octet-stream", size: bytes.byteLength, count: list.length,
      buffer: buffer
    }, [buffer]);
    state.lastExport = { at: now, format: format, name: out.name, size: bytes.byteLength, count: list.length };
    log("已生成导出文件：" + out.name + "（" + list.length + " 个会话，" + fmtBytes(bytes.byteLength) + "）");
    sendState(true);
    return { name: out.name, size: bytes.byteLength, count: list.length, format: format };
  }

  // ───────────────────────── commands ─────────────────────────

  var handlers = {
    ping: function () { return { pong: true, version: VERSION }; },
    getState: function () { probeAuth(); return snapshot(); },
    refreshAuth: async function () {
      var a = await ensureAuth({ force: true });
      sendState(true);
      return { ok: true, name: a.name, upn: a.upn };
    },
    fetchList: async function () {
      if (state.busy.fetching) throw new Error("正在抓取中，请稍候或先取消。");
      await ensureAuth();
      return await fetchChatList();
    },
    fetchAll: async function (p) {
      return await fetchAll({ force: !!p.force, rangeDays: p.rangeDays || 0, delay: p.delay });
    },
    retryFailed: async function (p) { return await retryFailed({ delay: p && p.delay }); },
    cancel: function () {
      if (!state.busy.fetching) return { cancelling: false };
      state.cancelRequested = true;
      log("收到取消请求，将在当前请求结束后停止…", "warn");
      return { cancelling: true };
    },
    exportFile: async function (p) {
      return await runExport(p.format, { rangeDays: p.rangeDays || 0, includeRaw: p.includeRaw !== false });
    },
    diagnose: function () {
      var templates = {};
      Object.keys(state.templates).forEach(function (k) {
        var t = state.templates[k];
        templates[k] = t ? { url: safeUrlForLog(t.url), method: t.method, at: t.at } : null;
      });
      if (state.lastCopilotReq) templates._lastCopilot = { url: state.lastCopilotReq.url, scenario: (state.lastCopilotReq.headers || {})["x-scenario"] || "" };
      return {
        version: VERSION,
        capturedTokens: capturedTokens.length,
        anchor: !!state.anchor.oid,
        href: safeUrlForLog(location.href),
        templates: templates,
        auth: state.auth ? { source: state.auth.source, exp: state.auth.exp, oid: (state.auth.oid || "").slice(0, 8) + "…", tid: (state.auth.tid || "").slice(0, 8) + "…" } : null,
        authError: state.authError || "",
        requestLog: state.requestLog.slice(-15)
      };
    }
  };

  W.addEventListener("message", function (ev) {
    try {
      if (ev.source !== W) return;
      var d = ev.data;
      if (!d || d.source !== "CCE_UI" || d.type !== "CCE_CMD") return;
      var id = d.id;
      var fn = handlers[d.cmd];
      if (!fn) { post({ type: "CCE_REPLY", id: id, ok: false, error: "未知命令：" + d.cmd }); return; }
      Promise.resolve().then(function () { return fn(d.payload || {}); }).then(function (data) {
        post({ type: "CCE_REPLY", id: id, ok: true, data: data });
      }, function (err) {
        post({ type: "CCE_REPLY", id: id, ok: false, error: err && err.message ? err.message : String(err) });
      });
    } catch (e) { /* ignore */ }
  });

  // ───────────────────────── init ─────────────────────────

  try { probeAuth(); } catch (e) { /* ignore */ }
  // Late probe: the page app may finish bootstrapping MSAL / calling GetChats after load.
  try {
    setTimeout(function () { if (!state.auth) probeAuth(); }, 2500);
    setTimeout(function () { if (!state.auth) probeAuth(); }, 7000);
  } catch (e) { /* ignore */ }

  // Expose a tiny debug/diagnostic handle (no secrets)
  try {
    W.__CCE_DIAG__ = function () { return handlers.diagnose(); };
  } catch (e) { /* ignore */ }
})();
