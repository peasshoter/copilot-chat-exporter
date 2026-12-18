# Copilot Chat Exporter

**English** · [简体中文](README.md)

A Chrome / Edge browser extension (Manifest V3) that exports your conversation history from **https://copilot.cloud.microsoft/** (Microsoft 365 Copilot Chat, including same-origin apps such as `m365.cloud.microsoft` and `microsoft365.com/chat`) to your local machine.

- Fetches **all** conversations in one click — no need to open them one by one
- Exports to **Claude data viewer ZIP** (drag straight into the `claude_viewer_v5.6.html` single-file page of the [Claude data viewer](https://github.com/crownleo/ClaudeViewer) to browse, search and view stats)
- Also supports **Markdown (one file per conversation / merged single file)** and **raw JSON**
- Runs entirely locally in your browser — **no data is uploaded**

![Export panel](docs/screenshots/ui-panel.png)

---

## Features

| Capability | Details |
| --- | --- |
| Fetch all conversations | Uses the same Substrate API as the Copilot web app: `GetChats` (paginated) for the conversation list, `GetConversation` for each conversation's content |
| Automatic token acquisition | Reuses the `Authorization: Bearer` token and headers such as `x-scenario` and `x-anchormailbox` from the page's own `/m365Copilot/*` requests; when those are unavailable, decrypts the MSAL login cache in the page's localStorage (supports Microsoft MSA segmented encrypted tokens and 3-part JWTs) |
| Claude viewer compatible | Drag the generated ZIP straight into the Claude data viewer to see the conversation list, messages, source citation links, code blocks and tables |
| 4 export formats | Claude viewer ZIP (recommended) / Markdown ZIP (one `.md` per conversation) / merged Markdown / raw JSON |
| Fault tolerance | Automatic retry on 429/5xx; refreshes the token and retries once on auth failure; if a single conversation fails, falls back to `lastMessage` from the list API and offers "Retry failed" |
| Range filter | All / last 30 / 90 / 365 days; "Force refetch" ignores existing content and refetches everything |
| Progress & logs | Live progress bar, current conversation title and run log in the panel for troubleshooting |
| Data safety | No persistent site permissions (only `activeTab` + `scripting`), no remote code, no analytics, no backend server |

---

## Installation

The extension is plain static files — no build step required.

### Option A: Prebuilt ZIP (recommended)

1. Download `copilot-chat-exporter-v1.0.0.zip` from [Releases](https://github.com/peasshoter/copilot-chat-exporter/releases/latest) and unzip it into any folder (e.g. `D:\Tools\copilot-chat-exporter\`); make sure `manifest.json` is directly visible inside that folder.
2. Open the extensions page:
   - Chrome: `chrome://extensions/`
   - Edge: `edge://extensions/`
3. Turn on **Developer mode** (top-right corner in Chrome, left sidebar in Edge).
4. Click **Load unpacked** and select the folder from step 1.
5. Optionally pin the extension to the toolbar (puzzle icon → Pin).

> Requires Chromium 111+ (for the `world: "MAIN"` `content_scripts` feature). Latest Edge or Chrome recommended.

### Option B: Install from source

```bash
git clone https://github.com/peasshoter/copilot-chat-exporter.git
```

On the extensions page click **Load unpacked** and select the cloned `copilot-chat-exporter` folder (the repository root is the extension folder and contains `manifest.json`).

---

## Usage

1. Open **https://copilot.cloud.microsoft/** in your browser and sign in (works with both personal Microsoft accounts and Microsoft 365 work/school accounts).
   Open any existing conversation first so the page finishes initialising (this lets the extension capture the token and request format directly).
2. Open the panel (either way):
   - Click the extension icon in the toolbar → click **「打开导出面板」** (Open export panel);
   - Or click the floating **「⤓ 导出会话」** (Export conversations) button at the bottom-right of the page.
3. Once the panel header shows **「已就绪：姓名（邮箱）」** (Ready: name (email)), click **「抓取全部会话」** (Fetch all conversations).
   - It first fetches the conversation list (paginated automatically), then fetches each conversation's content; roughly 0.3 s per conversation, so 300 conversations take about 1.5 minutes.
   - You can click **「取消」** (Cancel) at any time; content fetched so far is kept.
4. When fetching completes, click the export button you want — the file downloads to your browser's default download folder.

> Clicking "Fetch all conversations" a second time only fetches conversations that were not fetched yet or failed; tick **「强制重抓」** (Force refetch) to ignore existing content and fetch everything again.
> Fetched content is kept only in the current tab's memory — **after reloading or closing the page you need to fetch again**.

---

## Export formats

| Button | Output file | Contents & when to use |
| --- | --- | --- |
| 📦 **Claude viewer ZIP** (recommended) | `copilot_claude_export_YYYY-MM-DD_HHmm.zip` | Built for the [Claude data viewer](https://github.com/crownleo/ClaudeViewer) (compatible with the v5.6 export schema): `conversations.json` + `users.json` + `markdown/` + `copilot_raw.json` + `README.txt` |
| 🗂 Markdown bundle | `copilot_markdown_YYYY-MM-DD_HHmm.zip` | `index.md` table of contents + `conversations/001_Title.md`, **one file per conversation** — good for Obsidian / note apps / Git archiving |
| 📄 Merged Markdown | `copilot_conversations_YYYY-MM-DD_HHmm.md` | All conversations merged into a single `.md` file |
| 🧾 Raw JSON | `copilot_raw_YYYY-MM-DD_HHmm.json` | `GetChats` list + raw `GetConversation` responses (including filtered-out internal messages), for troubleshooting or further processing |

### Viewing in the Claude data viewer

> Viewer project: <https://github.com/crownleo/ClaudeViewer> (this project was verified against v5.6 `claude_viewer_v5.6.html`; the repository has since moved to v6.0, so please confirm compatibility with this export ZIP on newer versions).

1. Open the Claude data viewer in your browser (e.g. the `claude_viewer_v5.6.html` single-file page, or the online demo provided by the project).
2. Drag `copilot_claude_export_*.zip` into the page (or click "选择文件" / Choose file).
3. The left sidebar lists all Copilot conversations (sorted by last activity); reading, full-text search, statistics, favorites, tags, Markdown export and the viewer's other built-in features all work as usual.

**ZIP structure of the Claude viewer export:**

```
conversations.json     Conversations and messages (Claude export schema; the file the viewer actually reads)
users.json             Account info (name, email, object ID)
copilot_raw.json       Raw fetched data (ignored by the viewer; for further processing)
markdown/001_Title.md  One Markdown copy per conversation (ignored by the viewer)
README.txt             Package notes
```

Field mapping (Copilot → Claude export schema):

| Claude field | Source |
| --- | --- |
| `uuid` / `conversations[].uuid` | `conversationId` |
| `name` | `chatName`; when empty, the first line of the first user question |
| `created_at` / `updated_at` | `createTimeUtc` / `updateTimeUtc` (ISO 8601 UTC) |
| `chat_messages[].sender` | `user` → `human`, `bot` → `assistant` |
| `chat_messages[].text` / `content[0].text` | Message body (citation markers converted to `[1]` with a `**Sources:**` link list appended; `adaptiveCards` text used as fallback) |
| `chat_messages[].created_at` | Message `createdAt` |
| `users.json` | Standard JWT: `name` / `upn` from token claims, `uuid` = `oid`; Microsoft MSA encrypted token: identity from header `x-anchormailbox`, name/email decrypted from the MSAL id token cache |

> Notes:
> - In the Claude viewer the assistant sender is hard-coded as **Claude**; the actual content comes from Microsoft Copilot.
> - The viewer's "Memories" page being empty is expected (that is a Claude-only concept).
> - Internal messages that Copilot marks as `system` or types such as `Internal*` / `Suggestion` / `CrossPluginGroundingData` are not exported (they remain in the raw JSON).

### Markdown format example

```markdown
---
title: "Q4 Market Analysis Report"
conversationId: "11111111-..."
createdAt: "2026-12-01T02:00:00.000Z"
updatedAt: "2026-12-01T04:00:00.000Z"
messages: 4
source: "https://copilot.cloud.microsoft/"
---

# Q4 Market Analysis Report

## You · 2026-12-01 10:00

Please summarise the 2026 Q4 global semiconductor equipment market and give three recommendations.

## Copilot · 2026-12-01 10:00

(Answer body, citations as [1], with a **Sources:** list at the end)
```

---

## How it works

```
copilot.cloud.microsoft page
 ├─ page.js (MAIN world, document_start)
 │    ├─ observes fetch / XHR: captures Bearer tokens, GetChats / GetConversation request templates and responses
 │    │    └─ also records headers of the latest real /m365Copilot/* request (x-scenario, x-anchormailbox, …)
 │    ├─ fallback: decrypts the MSAL access token / id token in localStorage using the msal.cache.encryption cookie
 │    ├─ calls https://substrate.office.com/m365Copilot/GetChats (syncState pagination) for the conversation list
 │    ├─ calls https://substrate.office.com/m365Copilot/GetConversation for each conversation's messages
 │    └─ converts and packs to ZIP / Markdown / JSON, hands over to the UI via postMessage(transfer)
 ├─ ui.js (ISOLATED world): Shadow DOM floating panel for interaction, progress and saving files
 └─ popup/: toolbar popup that detects the page, injects scripts and toggles the panel
```

**Token acquisition priority**

1. The `Authorization: Bearer ...` carried by the page's own requests to `substrate.office.com` (most common and most reliable); tokens from `/m365Copilot/*` take priority over tokens from search and other scopes; when you click Fetch and the page has not issued such requests yet, the extension waits up to 9 seconds for them;
2. Reads the MSAL localStorage cache and decrypts it with the key in the `msal.cache.encryption` cookie using MSAL's HKDF + AES-GCM scheme (matching the page's login state), and also extracts name / email from the id token.

**Identity & header adaptation**

- Standard 3-part JWT: `oid`, `tid`, `name`, `upn` are read from the payload.
- Microsoft personal accounts (MSA) use 5-part encrypted access tokens (the 2nd segment is empty and claims are unreadable): `oid`/`tid` come from the page request header `x-anchormailbox: Oid:{oid}@{tid}` (or `x-routingparameter-sessionkey`, MSAL account keys), and name/email are decrypted from the MSAL id token cache.
- Headers such as `x-scenario`, `x-anchormailbox`, `x-variants` are reused verbatim from the page's latest real `/m365Copilot/*` request: personal accounts require `OfficeWebPremiumConsumerCopilot` (the older `OfficeWebIncludedCopilot` gets a 403 from the service), so template headers take precedence over built-in defaults.

**Conversation list strategies (tried in order until one succeeds)**

1. **Page template**: reuse the `GetChats` URL / parameters / `variants` captured from the page's actual request, only raising the page size to 50 and paginating;
2. **bizchat**: `threadType: "bizchat"`, `MaxReturnedChatsCount: 50`, `mergeWorkWebChats: true`, paginated by `syncState` (same as m365.cloud.microsoft/chat);
3. **webchat**: `threadType: "webchat"`, `MaxReturnedChatsCount: 500`.

**Fault tolerance**

- HTTP 429 / 5xx: back off 1.4 s then 2.8 s, up to 3 retries;
- HTTP 401 / 403: re-acquire the token (prefer decrypting the MSAL cache for a fresh one) and retry once;
- A single `GetConversation` failure: if the list API returned `lastMessage`, a "fallback conversation" is built from it (marked `partial: true` with a ⚠️ in Markdown) and counted as failed; click "Retry failed" to fetch it again.

---

## Permissions & privacy

| Permission | Purpose |
| --- | --- |
| `activeTab` | Read the current tab's URL and message the current page when you click the extension icon |
| `scripting` | Inject scripts into Copilot tabs that were already open before the extension was installed |

- **No** `host_permissions` are requested; the extension sends no requests to third parties — the only network calls are the page script calling Microsoft's own `https://substrate.office.com/m365Copilot/*` endpoints with your current login.
- Exported files are generated in the browser and saved locally; status / logs / files emitted by the panel **never contain tokens**.
- The extension has no backend server, no telemetry, and loads no remote code.
- Please follow your organization's data compliance rules and only export conversations you are authorised to access and keep.

---

## FAQ

**Q1: The panel keeps showing "未获取到 Copilot 访问令牌" (no Copilot access token acquired)?**
Make sure you are signed in to `copilot.cloud.microsoft`. Open any existing conversation first, or reload the page and try again; if it still fails, click `⟳` at the top-right of the panel to re-detect. If the page signs in through a different identity or third-party cookie interception, the extension may be unable to capture the request or decrypt the cache.

**Q2: Fetching reports "获取会话列表失败" (failed to get conversation list) or the list is empty?**
Check the "运行日志" (run log) for what each strategy returned (HTTP status codes and error snippets). Common causes: expired login (reload the page and sign in again), a network/proxy blocking `substrate.office.com`, or an organizational policy disabling the API. You can copy the log for further troubleshooting (the log contains no tokens).

**Q3: Some conversations show "失败" (failed) or have incomplete content?**
By default failed conversations fall back to the last message from the list API. Wait a moment and click **「↻ 重试失败会话」** (Retry failed conversations) to fetch them again; if they still fail, the conversation was probably deleted, you lack permission, or the API is temporarily erroring. The "失败" counter in the panel shows how many there are before you export.

**Q4: Why can I only get the most recent 500 conversations?**
That is a built-in limit of the `GetChats` API. The extension pushes it as far as possible with the "page template" and `bizchat` `syncState` pagination; if the API only returns the latest 500 for an account, older conversations require cleaning up newer conversations in Copilot first and fetching again, or asking your administrator to use Microsoft 365's compliance export capability (Graph AI interaction history export API).

**Q5: Is fetched content kept after reloading the page?**
No. Data is kept only in the current tab's memory and cleared on reload (so no sensitive data is left in the page's localStorage). Just click "Fetch all conversations" again — about 0.3 s per unchanged conversation.

**Q6: Why does the sender show as Claude in the Claude viewer?**
The viewer hard-codes the assistant side as Claude; the extension cannot change that. Message content, timestamps, counts, search and statistics all come from the exported Copilot data.

**Q7: Are attachments, images and Copilot Pages exported?**
Only the text content returned by the Substrate conversation API is exported (Markdown body, tables, code blocks, source citation links). Uploaded files themselves, binary generated images and Copilot Pages documents are not part of that API's text response and are therefore not included. The raw JSON keeps fields such as `adaptiveCards` and `references` for further processing.

**Q8: How do I delete already fetched data?**
Reload or close the tab to clear the in-memory content; exported files are ordinary downloads you manage yourself.

**Q9: What if the extension stops working after an extension update or page redesign?**
The extension adapts as much as possible: templates reuse the page's real requests, with two default parameter sets (`bizchat` / `webchat`) as fallback. If a change to Microsoft's API structure breaks it, inspect the "run log" and raw JSON first; you can also adjust the parameters in `src/page.js` yourself following the development notes below.

---

## Project layout

```
copilot-chat-exporter/            ← the repository root is the extension folder
├── manifest.json          MV3 manifest (content_scripts: MAIN world + ISOLATED world)
├── src/
│   ├── core.js            Pure-function core: message/citation parsing, Claude/Markdown conversion, ZIP packing, JWT parsing
│   ├── page.js            MAIN world: token acquisition, request capture, API fetching, export pipeline
│   └── ui.js              ISOLATED world: Shadow DOM floating panel, progress, saving files
├── popup/
│   ├── popup.html / popup.css / popup.js   Toolbar popup
├── icons/                 16/32/48/128 PNG + logo.svg
├── docs/screenshots/      UI screenshots
├── LICENSE                MIT
├── README.md              简体中文说明
└── README.en.md           English documentation
```

---

## Development notes

The extension is plain static files with no build step: edit files under `src/` and click "Reload" on the extensions page to apply.

- `src/core.js` is the pure-function layer (message and citation parsing, Claude / Markdown conversion, pure-JS ZIP packing, JWT parsing, string sanitising); it depends on neither the DOM nor browser extension APIs, so it can be loaded directly in Node for unit tests;
- `src/page.js` runs in the page's MAIN world and captures tokens and request templates, calls the Substrate API and builds the export files;
- `src/ui.js` runs in the ISOLATED world and provides the Shadow DOM panel, progress display and file saving;
- When debugging a real page, run `__CCE_DIAG__()` in the Copilot page console to inspect captured request templates, token sources and recent requests (no token contents are included).

> ⚠️ If you write browser automation tests based on `--load-extension` / `--disable-extensions-except`, **never point them at your daily browser profile**:
> Edge will clear all other installed extensions in that profile. Always use a fresh, throwaway `--user-data-dir`.

---

## Known limitations

- Supported pages: `copilot.cloud.microsoft`, `m365.cloud.microsoft`, `microsoft365.com`, `www.microsoft365.com` only; the consumer `copilot.microsoft.com` uses different APIs and is not supported.
- Attachment binaries, generated images, Copilot Pages and other non-text content are not exported (metadata is kept in the raw JSON).
- Fetched content is kept only in tab memory; reload the page and you need to fetch again.
- Relies on undocumented Microsoft internal APIs (Substrate); API changes may temporarily break it.
- Verified on 2026-12-18 with a real personal Microsoft account (100 conversations / 3,770 messages / 0 failures); the work/school account path (`OfficeWebIncludedCopilot` scenario) keeps the original implementation but has not been re-tested on a real enterprise tenant.

## Disclaimer & license

This is an independent open-source tool, not affiliated with or endorsed by Microsoft. Microsoft, Microsoft 365 and Copilot are trademarks of Microsoft Corporation. You are responsible for the data you export with this tool.

License: [MIT](LICENSE)
