/*!
 * Copilot Chat Exporter — ui.js
 * Runs in the ISOLATED content-script world. Draws the floating panel inside a
 * Shadow DOM, talks to page.js over window.postMessage, and saves exported
 * files through a temporary object URL. No network requests are made here.
 * License: MIT
 */
(function () {
  "use strict";
  if (window.__CCE_UI_LOADED__) return;
  window.__CCE_UI_LOADED__ = true;

  var VERSION = "1.0.0";
  var isTop = true;
  try { isTop = window.top === window; } catch (e) { isTop = false; }
  if (!isTop) return; // never draw inside iframes

  var state = null;
  var pageAlive = false;
  var panelOpen = false;
  var pending = new Map();
  var localLogs = [];
  var toastTimer = null;
  var cmdSeq = 0;

  // ───────────────────────── shadow root ─────────────────────────

  var host = document.createElement("div");
  host.id = "cce-host";
  host.style.cssText = "all:initial;position:fixed;z-index:2147483646;right:0;bottom:0;width:0;height:0;";
  var shadow = host.attachShadow({ mode: "open" });

  var CSS = `
:host, * { box-sizing: border-box; }
.cce-root { font-family: "Segoe UI", "Microsoft YaHei", "PingFang SC", system-ui, -apple-system, sans-serif; font-size: 13px; color: #1b1f27; line-height: 1.45; }
button { font-family: inherit; }
.cce-fab {
  position: fixed; right: 18px; bottom: 18px; display: inline-flex; align-items: center; gap: 7px;
  padding: 9px 15px 9px 12px; border: 0; border-radius: 999px; cursor: pointer;
  background: linear-gradient(135deg, #0f6cbd 0%, #5b5fc7 100%); color: #fff;
  font-size: 13px; font-weight: 600; letter-spacing: .01em;
  box-shadow: 0 6px 20px rgba(15, 108, 189, .38), 0 1px 3px rgba(0,0,0,.18);
  transition: transform .15s ease, box-shadow .15s ease;
}
.cce-fab:hover { transform: translateY(-1px); box-shadow: 0 9px 24px rgba(15, 108, 189, .45), 0 2px 5px rgba(0,0,0,.2); }
.cce-fab:active { transform: translateY(0); }
.cce-fab-ico { font-size: 15px; line-height: 1; }
.cce-fab[hidden] { display: none; }

.cce-panel {
  position: fixed; right: 18px; bottom: 18px; width: 372px; max-width: calc(100vw - 24px);
  max-height: min(680px, calc(100vh - 36px)); display: flex; flex-direction: column;
  background: #ffffff; color: #1b1f27; border: 1px solid rgba(15, 23, 42, .1);
  border-radius: 14px; overflow: hidden;
  box-shadow: 0 18px 48px rgba(15, 23, 42, .22), 0 2px 8px rgba(15, 23, 42, .1);
}
.cce-panel[hidden] { display: none; }

.cce-head { display: flex; align-items: center; justify-content: space-between; padding: 12px 12px 10px 14px;
  background: linear-gradient(135deg, #0f6cbd 0%, #5b5fc7 100%); color: #fff; flex-shrink: 0; }
.cce-brand { display: flex; align-items: center; gap: 9px; min-width: 0; }
.cce-logo { width: 28px; height: 28px; border-radius: 8px; background: rgba(255,255,255,.18); display: inline-flex; align-items: center; justify-content: center; font-size: 15px; }
.cce-title { font-size: 14px; font-weight: 700; line-height: 1.2; }
.cce-ver { font-size: 11px; opacity: .82; margin-top: 1px; }
.cce-head-actions { display: flex; gap: 4px; }
.cce-iconbtn { width: 26px; height: 26px; border: 0; border-radius: 7px; background: rgba(255,255,255,.14); color: #fff; cursor: pointer; font-size: 14px; line-height: 1; display: inline-flex; align-items: center; justify-content: center; }
.cce-iconbtn:hover { background: rgba(255,255,255,.28); }

.cce-body { padding: 11px 14px 10px; overflow-y: auto; flex: 1 1 auto; }
.cce-auth { display: flex; align-items: flex-start; gap: 7px; padding: 7px 9px; border-radius: 9px; background: #f4f6fa; margin-bottom: 10px; font-size: 12px; }
.cce-dot { width: 8px; height: 8px; border-radius: 50%; background: #9aa4b2; margin-top: 4px; flex-shrink: 0; }
.cce-dot.ok { background: #16a34a; }
.cce-dot.err { background: #dc2626; }
.cce-dot.wait { background: #d97706; }
.cce-auth-txt { color: #3b4453; word-break: break-word; }

.cce-stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin-bottom: 10px; }
.cce-stat { background: #f7f9fc; border: 1px solid #e6eaf1; border-radius: 9px; padding: 6px 4px 5px; text-align: center; }
.cce-stat b { display: block; font-size: 16px; font-weight: 700; color: #12233d; line-height: 1.15; }
.cce-stat span { font-size: 11px; color: #667085; }

.cce-row { display: flex; align-items: center; gap: 8px; margin-bottom: 9px; }
.cce-label { font-size: 12px; color: #475467; }
.cce-select { flex: 1 1 auto; height: 28px; border: 1px solid #cfd6e2; border-radius: 7px; background: #fff; color: #1b1f27; font-size: 12px; padding: 0 6px; font-family: inherit; }
.cce-check { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; color: #475467; cursor: pointer; white-space: nowrap; }
.cce-check input { margin: 0; }

.cce-actions { display: flex; gap: 8px; margin-bottom: 9px; }
.cce-btn {
  border: 1px solid #cfd6e2; background: #fff; color: #1b1f27; border-radius: 9px; padding: 7px 11px;
  font-size: 12.5px; font-weight: 600; cursor: pointer; transition: background .12s ease, border-color .12s ease, opacity .12s ease;
}
.cce-btn:hover:not(:disabled) { background: #f2f5fa; border-color: #b7c1d2; }
.cce-btn:disabled { opacity: .5; cursor: not-allowed; }
.cce-primary { flex: 1 1 auto; background: #0f6cbd; border-color: #0f6cbd; color: #fff; }
.cce-primary:hover:not(:disabled) { background: #0d5ea6; border-color: #0d5ea6; }
.cce-btn.cce-cancel { color: #b42318; border-color: #f1b5ae; }
.cce-btn.cce-cancel:hover:not(:disabled) { background: #fef3f2; border-color: #e58b81; }

.cce-progress { margin: 0 0 10px; }
.cce-bar { height: 6px; background: #e8edf4; border-radius: 99px; overflow: hidden; }
.cce-bar i { display: block; height: 100%; width: 0%; background: linear-gradient(90deg, #0f6cbd, #5b5fc7); border-radius: 99px; transition: width .25s ease; }
.cce-bar.indet i { width: 35%; animation: cce-indet 1.2s ease-in-out infinite; }
@keyframes cce-indet { 0% { margin-left: -35%; } 100% { margin-left: 100%; } }
.cce-progress-txt { margin-top: 5px; font-size: 11.5px; color: #475467; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.cce-sec-title { font-size: 12px; font-weight: 700; color: #344054; margin: 4px 0 6px; }
.cce-sec-hint { font-weight: 400; color: #98a2b3; }
.cce-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 7px; }
.cce-grid .cce-btn { display: flex; flex-direction: column; align-items: flex-start; gap: 1px; text-align: left; padding: 8px 10px; line-height: 1.3; }
.cce-grid .cce-btn span { font-size: 10.5px; font-weight: 500; color: #98a2b3; }
.cce-export-main { grid-column: 1 / -1; flex-direction: row !important; align-items: center !important; justify-content: center; gap: 6px !important; background: #eff6ff; border-color: #b6d3f7; color: #0b4f8a; padding: 9px 10px !important; }
.cce-export-main:hover:not(:disabled) { background: #e0efff; border-color: #8ab9ef; }
.cce-export-main span { color: #0f6cbd !important; background: #dbeafe; padding: 1px 6px; border-radius: 99px; font-weight: 600 !important; }

.cce-failrow { margin-top: 8px; }
.cce-link { border: 0; background: none; padding: 0; color: #b42318; font-size: 12px; font-weight: 600; cursor: pointer; text-decoration: underline; }
.cce-link:hover { color: #912018; }

.cce-toast { margin-top: 9px; padding: 7px 9px; border-radius: 8px; font-size: 12px; background: #ecfdf3; color: #05603a; border: 1px solid #abefc6; word-break: break-word; }
.cce-toast.err { background: #fef3f2; color: #b42318; border-color: #fecdca; }

.cce-logs { margin-top: 10px; border-top: 1px solid #eef1f5; padding-top: 7px; }
.cce-logs summary { cursor: pointer; font-size: 12px; color: #667085; user-select: none; }
.cce-logcount { color: #98a2b3; }
.cce-logbody { margin: 6px 0 0; max-height: 118px; overflow: auto; background: #0f172a; color: #d6e2f5; border-radius: 8px; padding: 7px 8px; font: 11px/1.5 Consolas, "Cascadia Mono", ui-monospace, monospace; white-space: pre-wrap; word-break: break-all; }
.cce-logbody:empty::before { content: "暂无日志"; color: #7d8ba3; }
.cce-foot { padding: 7px 14px 9px; font-size: 11px; color: #98a2b3; border-top: 1px solid #eef1f5; text-align: center; flex-shrink: 0; }
`;

var MARKUP = `
<button class="cce-fab" data-act="open" title="导出 Copilot 会话（Claude / Markdown / JSON）">
  <span class="cce-fab-ico">⤓</span><span>导出会话</span>
</button>
<section class="cce-panel" hidden aria-label="Copilot 会话导出面板">
  <header class="cce-head">
    <div class="cce-brand">
      <span class="cce-logo">⤓</span>
      <div><div class="cce-title">Copilot 会话导出</div><div class="cce-ver">v${VERSION} · 数据仅在本机处理</div></div>
    </div>
    <div class="cce-head-actions">
      <button class="cce-iconbtn" data-act="refresh" title="重新检测登录状态">⟳</button>
      <button class="cce-iconbtn" data-act="min" title="收起面板">—</button>
    </div>
  </header>
  <div class="cce-body">
    <div class="cce-auth"><span class="cce-dot wait" data-el="dot"></span><span class="cce-auth-txt" data-el="authTxt">正在检测登录令牌…</span></div>
    <div class="cce-stats">
      <div class="cce-stat"><b data-el="known">0</b><span>已知会话</span></div>
      <div class="cce-stat"><b data-el="fetched">0</b><span>已抓内容</span></div>
      <div class="cce-stat"><b data-el="messages">0</b><span>消息数</span></div>
      <div class="cce-stat"><b data-el="failed">0</b><span>失败</span></div>
    </div>
    <div class="cce-row">
      <label class="cce-label" for="cce-range">范围</label>
      <select class="cce-select" id="cce-range" data-el="range">
        <option value="0">全部会话</option>
        <option value="30">最近 30 天</option>
        <option value="90">最近 90 天</option>
        <option value="365">最近 1 年</option>
      </select>
      <label class="cce-check" title="忽略已抓取内容，重新拉取范围内全部会话"><input type="checkbox" data-el="force"><span>强制重抓</span></label>
    </div>
    <div class="cce-actions">
      <button class="cce-btn cce-primary" data-act="fetchAll" data-el="fetchBtn">抓取全部会话</button>
      <button class="cce-btn cce-cancel" data-act="cancel" data-el="cancelBtn" hidden>取消</button>
    </div>
    <div class="cce-progress" data-el="progress" hidden>
      <div class="cce-bar" data-el="bar"><i></i></div>
      <div class="cce-progress-txt" data-el="progressTxt"></div>
    </div>
    <div class="cce-sec-title">导出 <span class="cce-sec-hint">（导出前请先抓取会话内容）</span></div>
    <div class="cce-grid">
      <button class="cce-btn cce-export-main" data-export="claude" title="生成可被 Claude 数据查看器直接导入的 ZIP（conversations.json + users.json + markdown/）">📦 Claude 查看器 ZIP<span>推荐</span></button>
      <button class="cce-btn" data-export="markdown-zip" title="每个会话一个 .md 文件，加 index.md 目录，打包为 ZIP">🗂 Markdown 打包<span>每会话一个文件</span></button>
      <button class="cce-btn" data-export="markdown-single" title="所有会话合并为一个 Markdown 文件">📄 合并 Markdown<span>单文件</span></button>
      <button class="cce-btn" data-export="raw" title="原始 GetChats / GetConversation 响应，便于排查或二次处理">🧾 原始 JSON<span>Raw API</span></button>
    </div>
    <div class="cce-failrow" data-el="failRow" hidden><button class="cce-link" data-act="retry">↻ 重试失败会话</button></div>
    <div class="cce-toast" data-el="toast" hidden></div>
    <details class="cce-logs">
      <summary>运行日志 <span class="cce-logcount" data-el="logCount"></span></summary>
      <pre class="cce-logbody" data-el="logBody"></pre>
    </details>
  </div>
  <footer class="cce-foot">🔒 全部在浏览器本机处理，不上传任何数据</footer>
</section>
`;

// Stylesheets: constructable stylesheet avoids any page CSP style-src issues.
try {
  if (typeof CSSStyleSheet === "function" && "adoptedStyleSheets" in shadow) {
    var sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
    shadow.adoptedStyleSheets = [sheet];
    shadow.innerHTML = MARKUP;
  } else {
    throw new Error("no constructable stylesheet");
  }
} catch (e) {
  var styleEl = document.createElement("style");
  styleEl.textContent = CSS;
  shadow.appendChild(styleEl);
  var wrap = document.createElement("div");
  wrap.innerHTML = MARKUP;
  shadow.appendChild(wrap);
}

function $(sel) { return shadow.querySelector(sel); }
var els = {
  fab: $(".cce-fab"), panel: $(".cce-panel"),
  dot: $('[data-el="dot"]'), authTxt: $('[data-el="authTxt"]'),
  known: $('[data-el="known"]'), fetched: $('[data-el="fetched"]'), messages: $('[data-el="messages"]'), failed: $('[data-el="failed"]'),
  range: $('[data-el="range"]'), force: $('[data-el="force"]'),
  fetchBtn: $('[data-el="fetchBtn"]'), cancelBtn: $('[data-el="cancelBtn"]'),
  progress: $('[data-el="progress"]'), bar: $('[data-el="bar"]'), progressTxt: $('[data-el="progressTxt"]'),
  failRow: $('[data-el="failRow"]'), toast: $('[data-el="toast"]'),
  logBody: $('[data-el="logBody"]'), logCount: $('[data-el="logCount"]')
};

function mount() {
  var parent = document.documentElement || document.body;
  if (parent && !host.isConnected) parent.appendChild(host);
}
mount();
if (!host.isConnected) {
  // document_start edge case: retry once DOM is ready
  try { document.addEventListener("DOMContentLoaded", mount, { once: true }); } catch (e) {}
}

// ───────────────────────── helpers ─────────────────────────

function fmtBytes(n) {
  if (!(n >= 0)) return "";
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / 1024 / 1024).toFixed(2) + " MB";
}

function fmtTime(ts) {
  try {
    var d = new Date(ts);
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    return p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
  } catch (e) { return ""; }
}

function toast(msg, isErr, sticky) {
  if (!els.toast) return;
  els.toast.hidden = false;
  els.toast.className = "cce-toast" + (isErr ? " err" : "");
  els.toast.textContent = msg;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(function () {
    if (els.toast) els.toast.hidden = true;
  }, sticky ? 9000 : 4200);
}

function setPanel(open) {
  panelOpen = !!open;
  if (els.panel) els.panel.hidden = !panelOpen;
  if (els.fab) els.fab.hidden = panelOpen;
  try { sessionStorage.setItem("cce_panel_open", panelOpen ? "1" : "0"); } catch (e) {}
  if (panelOpen) {
    // pull fresh state whenever the panel is opened
    sendCmd("getState").then(function (s) { if (s) { state = s; render(); } }).catch(function () {});
    if (els.logBody) els.logBody.scrollTop = els.logBody.scrollHeight;
  }
}
function togglePanel(force) {
  if (typeof force === "boolean") setPanel(force);
  else setPanel(!panelOpen);
}

// ───────────────────────── page bridge ─────────────────────────

function sendCmd(cmd, payload, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var id = "c" + (++cmdSeq) + "_" + Date.now();
    var timer = null;
    if (timeoutMs !== 0) {
      timer = setTimeout(function () {
        if (!pending.has(id)) return;
        pending.delete(id);
        reject(new Error("页面脚本无响应（请刷新页面后重试）"));
      }, timeoutMs || 20000);
    }
    pending.set(id, { resolve: resolve, reject: reject, timer: timer });
    try {
      window.postMessage({ source: "CCE_UI", type: "CCE_CMD", id: id, cmd: cmd, payload: payload || {} }, "*");
    } catch (e) {
      if (timer) clearTimeout(timer);
      pending.delete(id);
      reject(e);
    }
  });
}

window.addEventListener("message", function (ev) {
  try {
    if (ev.source !== window) return;
    var d = ev.data;
    if (!d || d.source !== "CCE_PAGE") return;
    if (d.type === "CCE_STATE") {
      pageAlive = true;
      state = d.state;
      render();
    } else if (d.type === "CCE_LOG") {
      if (d.entry) {
        localLogs.push(formatLogEntry(d.entry));
        if (localLogs.length > 150) localLogs.shift();
        renderLogs();
      }
    } else if (d.type === "CCE_FILE") {
      handleFile(d);
    } else if (d.type === "CCE_REPLY") {
      var p = pending.get(d.id);
      if (!p) return;
      pending.delete(d.id);
      if (p.timer) clearTimeout(p.timer);
      if (d.ok) p.resolve(d.data);
      else p.reject(new Error(d.error || "操作失败"));
    }
  } catch (e) { /* ignore */ }
});

function formatLogEntry(e) {
  return "[" + fmtTime(e.t) + "] " + (e.level === "warn" ? "⚠ " : e.level === "error" ? "✖ " : "") + e.msg;
}

function handleFile(msg) {
  try {
    var blob = new Blob([msg.buffer], { type: msg.mime || "application/octet-stream" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = msg.filename || "export.bin";
    a.rel = "noopener";
    a.style.display = "none";
    (document.body || document.documentElement).appendChild(a);
    a.click();
    setTimeout(function () {
      try { a.remove(); } catch (e) {}
      try { URL.revokeObjectURL(url); } catch (e) {}
    }, 30000);
    pageAlive = true;
    toast("已保存：" + msg.filename + (msg.size ? "（" + fmtBytes(msg.size) + "）" : ""));
  } catch (e) {
    toast("保存文件失败：" + (e && e.message ? e.message : e), true, true);
  }
}

// ───────────────────────── rendering ─────────────────────────

function renderLogs() {
  if (!els.logBody) return;
  var lines = localLogs;
  els.logBody.textContent = lines.join("\n");
  els.logBody.scrollTop = els.logBody.scrollHeight;
  if (els.logCount) els.logCount.textContent = lines.length ? "（" + lines.length + "）" : "";
}

function render() {
  if (!state) return;
  var s = state;
  // auth line
  if (els.dot && els.authTxt) {
    if (s.auth && s.auth.ok) {
      els.dot.className = "cce-dot ok";
      var who = s.auth.name || s.auth.upn || "已登录";
      els.authTxt.textContent = "已就绪：" + who + (s.auth.upn && s.auth.name ? "（" + s.auth.upn + "）" : "") + " · 令牌来源：" + (s.auth.source === "msal" ? "本地登录缓存" : "页面请求");
    } else {
      els.dot.className = "cce-dot " + (s.auth && s.auth.error ? "err" : "wait");
      els.authTxt.textContent = (s.auth && s.auth.error) || "正在检测登录令牌…（若长时间无反应，请打开任意会话或刷新页面）";
    }
  }
  // stats
  if (els.known) els.known.textContent = s.list ? s.list.known : 0;
  if (els.fetched) els.fetched.textContent = s.content ? s.content.fetched : 0;
  if (els.messages) els.messages.textContent = s.content ? s.content.messages : 0;
  if (els.failed) els.failed.textContent = s.content ? s.content.failed : 0;

  var busy = !!(s.busy && s.busy.fetching);
  if (els.fetchBtn) {
    els.fetchBtn.disabled = busy;
    els.fetchBtn.textContent = busy ? "抓取中…" : "抓取全部会话";
  }
  if (els.cancelBtn) els.cancelBtn.hidden = !busy;
  if (els.progress) {
    els.progress.hidden = !busy;
    if (busy) {
      var b = s.busy;
      if (b.phase === "list" || !b.total) {
        els.bar.classList.add("indet");
        els.bar.firstElementChild && els.bar.firstElementChild.style && (els.bar.firstElementChild.style.width = "");
        els.progressTxt.textContent = "正在获取会话列表…";
      } else {
        els.bar.classList.remove("indet");
        var pct = Math.max(0, Math.min(100, Math.round((b.done / b.total) * 100)));
        if (els.bar.firstElementChild) els.bar.firstElementChild.style.width = pct + "%";
        els.progressTxt.textContent = "抓取内容 " + b.done + "/" + b.total + "（" + pct + "%）" + (b.currentTitle ? " · " + b.currentTitle : "");
      }
    }
  }
  // export buttons disabled while busy or when nothing to export
  var hasContent = !!(s.content && s.content.fetched > 0);
  shadow.querySelectorAll("[data-export]").forEach(function (btn) {
    if (!btn.hasAttribute("data-tip")) btn.setAttribute("data-tip", btn.title || "");
    btn.disabled = busy || !hasContent;
    btn.title = hasContent ? btn.getAttribute("data-tip") : "请先点击「抓取全部会话」";
  });
  // failures row
  if (els.failRow) els.failRow.hidden = !(s.content && s.content.failed > 0) || busy;

  // logs (state snapshot is authoritative)
  if (Array.isArray(s.logs)) {
    localLogs = s.logs.map(formatLogEntry);
    renderLogs();
  }
}

// ───────────────────────── actions ─────────────────────────

async function doFetchAll() {
  if (!state) return;
  var rangeDays = Number(els.range ? els.range.value : 0) || 0;
  var force = !!(els.force && els.force.checked);
  hideToast();
  try {
    // 0 = no timeout: fetching hundreds of chats legitimately takes minutes
    var res = await sendCmd("fetchAll", { rangeDays: rangeDays, force: force }, 0);
    if (res) {
      var msg = "抓取完成：共 " + res.total + " 个会话，已获取内容 " + res.fetched + " 个" + (res.partial ? "（其中兜底 " + res.partial + " 个）" : "") + (res.failed ? "，失败 " + res.failed + " 个" : "");
      toast(msg, res.failed > 0);
    }
  } catch (e) {
    toast(e.message || String(e), true, true);
  }
}

async function doRetry() {
  hideToast();
  try {
    var res = await sendCmd("retryFailed", {}, 0);
    if (res) toast("重试完成：成功 " + res.okCount + " 个，仍失败 " + res.failCount + " 个", res.failCount > 0);
  } catch (e) {
    toast(e.message || String(e), true, true);
  }
}

async function doExport(format) {
  if (!state || !state.content || !state.content.fetched) {
    toast("还没有可导出的内容：请先点击「抓取全部会话」", true);
    return;
  }
  var rangeDays = Number(els.range ? els.range.value : 0) || 0;
  hideToast();
  var btns = shadow.querySelectorAll("[data-export]");
  btns.forEach(function (b) { b.disabled = true; });
  try {
    // zipping large archives can take a while: no timeout
    await sendCmd("exportFile", { format: format, rangeDays: rangeDays, includeRaw: true }, 0);
  } catch (e) {
    toast(e.message || String(e), true, true);
  } finally {
    render();
  }
}

async function doRefresh() {
  hideToast();
  try {
    var r = await sendCmd("refreshAuth", {}, 12000);
    toast("登录状态已刷新：" + ((r && (r.name || r.upn)) || "已获取令牌"));
  } catch (e) {
    toast(e.message || String(e), true, true);
  }
}

function hideToast() {
  if (els.toast) els.toast.hidden = true;
  if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
}

shadow.addEventListener("click", function (ev) {
  var t = ev.target;
  var actEl = t && t.closest ? t.closest("[data-act]") : null;
  if (actEl) {
    var act = actEl.getAttribute("data-act");
    if (act === "open") { setPanel(true); }
    else if (act === "min") { setPanel(false); }
    else if (act === "refresh") { doRefresh(); }
    else if (act === "fetchAll") { doFetchAll(); }
    else if (act === "cancel") { sendCmd("cancel", {}, 5000).then(function (r) { if (r && r.cancelling) toast("正在取消…"); }).catch(function () {}); }
    else if (act === "retry") { doRetry(); }
    return;
  }
  var expEl = t && t.closest ? t.closest("[data-export]") : null;
  if (expEl && !expEl.disabled) {
    doExport(expEl.getAttribute("data-export"));
  }
});

// ───────────────────────── popup / extension messaging ─────────────────────────

try {
  if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "CCE_TOGGLE") {
        togglePanel();
        sendResponse({ ok: true, open: panelOpen });
      } else if (msg.type === "CCE_PING") {
        sendResponse({ ok: true, open: panelOpen, version: VERSION });
      }
    });
  }
} catch (e) { /* ignore */ }

// ───────────────────────── init ─────────────────────────

(function init() {
  var open = false;
  try { open = sessionStorage.getItem("cce_panel_open") === "1"; } catch (e) {}
  setPanel(open);
  sendCmd("getState", {}, 4000).then(function (s) {
    pageAlive = true;
    if (s) { state = s; render(); }
  }).catch(function () {
    // page.js not answering yet (SPA still booting or blocked): retry a few times
    var tries = 0;
    var iv = setInterval(function () {
      tries++;
      sendCmd("getState", {}, 3000).then(function (s) {
        clearInterval(iv);
        pageAlive = true;
        if (s) { state = s; render(); }
      }).catch(function () {
        if (tries >= 4) {
          clearInterval(iv);
          if (els.dot && els.authTxt) {
            els.dot.className = "cce-dot err";
            els.authTxt.textContent = "页面脚本尚未就绪：请刷新当前页面，或重新点击扩展图标。";
          }
        }
      });
    }, 1500);
  });
})();

})();
