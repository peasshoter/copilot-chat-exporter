/* Copilot 会话导出器 — popup */
(function () {
  "use strict";

  var SUPPORTED_HOSTS = ["copilot.cloud.microsoft", "m365.cloud.microsoft", "microsoft365.com", "www.microsoft365.com"];
  var statusEl = document.getElementById("status");
  var statusText = document.getElementById("statusText");
  var toggleBtn = document.getElementById("toggle");
  var openSite = document.getElementById("openSite");
  var activeTab = null;

  function setStatus(kind, text) {
    statusEl.className = "status " + kind;
    statusText.textContent = text;
  }

  function hostOf(url) {
    try { return new URL(url).hostname.toLowerCase(); } catch (e) { return ""; }
  }

  function ping(tabId) {
    return new Promise(function (resolve) {
      try {
        chrome.tabs.sendMessage(tabId, { type: "CCE_PING" }, function (resp) {
          if (chrome.runtime.lastError) { resolve(null); return; }
          resolve(resp || null);
        });
      } catch (e) { resolve(null); }
    });
  }

  function sendToTab(tabId, msg) {
    return new Promise(function (resolve, reject) {
      try {
        chrome.tabs.sendMessage(tabId, msg, function (resp) {
          if (chrome.runtime.lastError) { reject(new Error(chrome.runtime.lastError.message)); return; }
          resolve(resp || null);
        });
      } catch (e) { reject(e); }
    });
  }

  async function ensureInjected(tabId) {
    var pong = await ping(tabId);
    if (pong && pong.ok) return pong;
    // Content scripts not present yet (e.g. tab was open before install) → inject manually.
    await chrome.scripting.executeScript({ target: { tabId: tabId }, files: ["src/core.js", "src/page.js"], world: "MAIN" });
    await chrome.scripting.executeScript({ target: { tabId: tabId }, files: ["src/ui.js"] });
    // give ui.js a beat to register its message listener
    await new Promise(function (r) { setTimeout(r, 120); });
    return await ping(tabId);
  }

  async function init() {
    try {
      var tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      activeTab = tabs && tabs[0];
    } catch (e) { activeTab = null; }
    if (!activeTab) {
      setStatus("err", "无法读取当前标签页");
      return;
    }
    var host = hostOf(activeTab.url || "");
    if (SUPPORTED_HOSTS.indexOf(host) === -1) {
      setStatus("err", "当前页面（" + (host || "未知") + "）不是 Copilot 页面。请先打开 copilot.cloud.microsoft 并登录。");
      toggleBtn.disabled = true;
      return;
    }
    setStatus("ok", "已检测到 " + host + " 页面，可以打开导出面板");
    toggleBtn.disabled = false;
    var pong = await ping(activeTab.id);
    if (pong && typeof pong.open === "boolean") {
      toggleBtn.textContent = pong.open ? "收起导出面板" : "打开导出面板";
    }
  }

  toggleBtn.addEventListener("click", async function () {
    if (!activeTab) return;
    toggleBtn.disabled = true;
    try {
      setStatus("wait", "正在连接页面…");
      var pong = await ensureInjected(activeTab.id);
      if (!pong || !pong.ok) throw new Error("页面脚本未响应，请刷新 Copilot 页面后重试");
      var res = await sendToTab(activeTab.id, { type: "CCE_TOGGLE" });
      setStatus("ok", res && res.open ? "导出面板已打开（页面右下角）" : "导出面板已收起");
      toggleBtn.textContent = res && res.open ? "收起导出面板" : "打开导出面板";
      setTimeout(function () { try { window.close(); } catch (e) {} }, 320);
    } catch (e) {
      setStatus("err", (e && e.message) || String(e));
      toggleBtn.disabled = false;
    }
  });

  openSite.addEventListener("click", function (e) {
    e.preventDefault();
    try { chrome.tabs.create({ url: "https://copilot.cloud.microsoft/" }); window.close(); } catch (err) {}
  });

  init();
})();
