# Copilot 会话导出器（Copilot Chat Exporter）

**简体中文** · [English](README.en.md)

一个 Chrome / Edge 浏览器扩展（Manifest V3），用于把 **https://copilot.cloud.microsoft/**（Microsoft 365 Copilot Chat，含 `m365.cloud.microsoft`、`microsoft365.com/chat` 等同源应用）里的历史会话导出到本地。

- 一键抓取**全部**历史会话，不需要逐个点开页面
- 支持导出为 **Claude 数据查看器 ZIP**（可直接拖进 [Claude 数据查看器](https://github.com/crownleo/ClaudeViewer) 的 `claude_viewer_v5.6.html` 单文件页面浏览、搜索、统计）
- 也支持 **Markdown（每会话一个文件 / 合并单文件）** 与 **原始 JSON**
- 全程在浏览器本机处理，**不上传任何数据**

![导出面板](docs/screenshots/ui-panel.png)

---

## 功能特性

| 能力 | 说明 |
| --- | --- |
| 抓取全部会话 | 调用 Copilot 网页端同款 Substrate API：`GetChats` 分页拿列表，`GetConversation` 逐个拿内容 |
| 令牌自动获取 | 优先复用页面 `/m365Copilot/*` 真实请求携带的 `Authorization: Bearer` 令牌、`x-scenario`、`x-anchormailbox` 等请求头；捕获不到时自动解密页面 localStorage 中的 MSAL 登录缓存（支持微软 MSA 分段加密令牌与 3 段 JWT） |
| Claude 查看器兼容 | 生成的 ZIP 直接拖入 Claude 数据查看器即可看到会话列表、消息、引用来源链接、代码块、表格 |
| 4 种导出格式 | Claude 查看器 ZIP（推荐）/ Markdown ZIP（每会话一个 `.md`）/ 合并 Markdown / 原始 JSON |
| 容错 | 429/5xx 自动重试；鉴权失败自动换新令牌重试一次；单个会话失败时用列表接口的 `lastMessage` 兜底，并支持「重试失败会话」 |
| 范围筛选 | 全部 / 最近 30 / 90 / 365 天；「强制重抓」可忽略已抓内容重新拉取 |
| 进度与日志 | 面板实时显示进度条、当前会话标题、运行日志，便于排查问题 |
| 数据安全 | 不申请任何站点常驻权限（仅 `activeTab` + `scripting`），无远程代码、无统计上报、无后端服务器 |

---

## 安装

扩展是纯静态文件，无需构建。

### 方式 A：使用打包好的 ZIP（推荐）

1. 从 [Releases](https://github.com/peasshoter/copilot-chat-exporter/releases/latest) 下载 `copilot-chat-exporter-v1.0.0.zip` 并解压到任意文件夹（例如 `D:\Tools\copilot-chat-exporter\`），确保文件夹里直接能看到 `manifest.json`。
2. 打开扩展管理页：
   - Chrome：`chrome://extensions/`
   - Edge：`edge://extensions/`
3. 打开右上角（Edge 在左侧栏）的 **开发者模式**。
4. 点击 **加载已解压的扩展程序**，选择第 1 步解压出来的文件夹。
5. 建议把扩展固定到工具栏（拼图图标 → 固定）。

> 需要 Chromium 111 及以上版本（`content_scripts` 的 `world: "MAIN"` 特性）。推荐使用最新版 Edge 或 Chrome。

### 方式 B：直接从源码安装

```bash
git clone https://github.com/peasshoter/copilot-chat-exporter.git
```

在扩展管理页点击「加载已解压的扩展程序」，选择克隆下来的 `copilot-chat-exporter` 文件夹即可（仓库根目录就是扩展目录，包含 `manifest.json`）。

---

## 使用步骤

1. 在浏览器中打开 **https://copilot.cloud.microsoft/** 并完成登录（个人微软账号或 Microsoft 365 企业/学校账号均可）。
   建议先打开任意一个历史会话，让页面完成初始化（这样扩展能直接捕获到令牌与请求格式）。
2. 打开面板（两种方式任选其一）：
   - 点击浏览器工具栏的扩展图标 → 点击 **「打开导出面板」**；
   - 或直接点击页面右下角的悬浮按钮 **「⤓ 导出会话」**。
3. 面板顶部出现 **「已就绪：姓名（邮箱）」** 后，点击 **「抓取全部会话」**。
   - 先拉取会话列表（自动分页），再逐个拉取会话内容；每个会话间隔约 0.3 秒，300 个会话约需 1.5 分钟。
   - 抓取过程中可随时点击「取消」，已抓到的内容会保留。
4. 抓取完成后点击对应导出按钮，文件会直接下载到浏览器默认下载目录。

> 第二次点击「抓取全部会话」时默认只补抓尚未获取/失败的会话；勾选「强制重抓」则忽略已有内容全部重新拉取。
> 抓取的内容只保存在当前标签页内存中，**刷新或关闭页面后需要重新抓取**。

---

## 导出格式

| 按钮 | 产出文件 | 内容与适用场景 |
| --- | --- | --- |
| 📦 **Claude 查看器 ZIP**（推荐） | `copilot_claude_export_YYYY-MM-DD_HHmm.zip` | 专为 [Claude 数据查看器](https://github.com/crownleo/ClaudeViewer)（兼容 v5.6 导出结构）准备：`conversations.json` + `users.json` + `markdown/` + `copilot_raw.json` + `README.txt` |
| 🗂 Markdown 打包 | `copilot_markdown_YYYY-MM-DD_HHmm.zip` | `index.md` 目录 + `conversations/001_标题.md`，**每个会话一个文件**，适合 Obsidian / 笔记软件 / Git 归档 |
| 📄 合并 Markdown | `copilot_conversations_YYYY-MM-DD_HHmm.md` | 所有会话合并成一个 `.md` 文件 |
| 🧾 原始 JSON | `copilot_raw_YYYY-MM-DD_HHmm.json` | `GetChats` 列表 + `GetConversation` 原始响应（含被过滤的内部消息），便于排查或二次处理 |

### 在 Claude 数据查看器中查看

> 查看器项目地址：<https://github.com/crownleo/ClaudeViewer>（本项目按 v5.6 的 `claude_viewer_v5.6.html` 验证；仓库现已更新到 v6.0，新版本请自行确认对本导出 ZIP 的兼容性）。

1. 在浏览器中打开 Claude 数据查看器（如 `claude_viewer_v5.6.html` 单文件页面，或项目提供的在线体验版）。
2. 把 `copilot_claude_export_*.zip` 直接拖进页面（或点「选择文件」）。
3. 左侧会列出全部 Copilot 会话（按最后活跃时间排序），支持阅读、全文搜索、统计、收藏、标签、导出 MD 等原有功能。

**Claude 查看器 ZIP 内部结构：**

```
conversations.json     会话与消息（Claude 导出结构，查看器实际读取的文件）
users.json             账户信息（姓名、邮箱、对象 ID）
copilot_raw.json       原始抓取数据（查看器会忽略，供再次加工）
markdown/001_标题.md   每个会话一份 Markdown 副本（查看器会忽略）
README.txt             包说明
```

字段映射（Copilot → Claude 导出结构）：

| Claude 字段 | 来源 |
| --- | --- |
| `uuid` / `conversations[].uuid` | `conversationId` |
| `name` | `chatName`；为空时取首条用户提问的首行 |
| `created_at` / `updated_at` | `createTimeUtc` / `updateTimeUtc`（ISO 8601 UTC） |
| `chat_messages[].sender` | `user` → `human`，`bot` → `assistant` |
| `chat_messages[].text` / `content[0].text` | 消息正文（引用标记已转成 `[1]` 并在文末附 `**Sources:**` 链接；`adaptiveCards` 文本作为兜底） |
| `chat_messages[].created_at` | 消息 `createdAt` |
| `users.json` | 标准 JWT：取令牌 claims 里的 `name` / `upn`，`uuid` 为 `oid`；微软 MSA 加密令牌：身份取自请求头 `x-anchormailbox`，姓名/邮箱解密自 MSAL id token 缓存 |

> 说明：
> - Claude 查看器中助手消息的发件人固定显示为 **Claude**（查看器写死），实际内容来自 Microsoft Copilot。
> - 查看器的「记忆」页没有数据属于正常现象（那是 Claude 专属概念）。
> - 被 Copilot 标记为 `system` 或 `Internal*` / `Suggestion` / `CrossPluginGroundingData` 等类型的内部消息不会导出（原始 JSON 中仍保留）。

### Markdown 格式示例

```markdown
---
title: "季度市场分析报告"
conversationId: "11111111-..."
createdAt: "2026-12-01T02:00:00.000Z"
updatedAt: "2026-12-01T04:00:00.000Z"
messages: 4
source: "https://copilot.cloud.microsoft/"
---

# 季度市场分析报告

## You · 2026-12-01 10:00

请总结 2026 年 Q4 全球半导体设备市场，并给出三点建议。

## Copilot · 2026-12-01 10:00

（回答正文，引用标记为 [1]，文末附 **Sources:** 列表）
```

---

## 工作原理

```
copilot.cloud.microsoft 页面
 ├─ page.js（MAIN world，document_start）
 │    ├─ 观察 fetch / XHR：捕获 Bearer 令牌、GetChats / GetConversation 请求模板与响应
 │    │    └─ 同时记录最近一次 /m365Copilot/* 真实请求的请求头（x-scenario、x-anchormailbox 等）
 │    ├─ 兜底：用 msal.cache.encryption cookie 解密 localStorage 里的 MSAL 访问令牌 / id token
 │    ├─ 调用 https://substrate.office.com/m365Copilot/GetChats（支持 syncState 分页）获取会话列表
 │    ├─ 调用 https://substrate.office.com/m365Copilot/GetConversation 逐会话获取消息
 │    └─ 转换并打包为 ZIP / Markdown / JSON，通过 postMessage(transfer) 交给界面
 ├─ ui.js（ISOLATED world）：Shadow DOM 浮动面板，负责交互、进度与保存文件
 └─ popup/：工具栏弹窗，负责检测页面、注入脚本、开关面板
```

**令牌获取优先级**

1. 页面自身请求 `substrate.office.com` 时携带的 `Authorization: Bearer ...`（最常见，最可靠）；其中来自 `/m365Copilot/*` 的令牌优先于搜索等其他作用域的令牌；点击抓取时若页面还没发出这类请求，会先等待最多 9 秒；
2. 读取 MSAL localStorage 缓存并用 `msal.cache.encryption` cookie 中的密钥按 MSAL 的 HKDF + AES-GCM 方案解密（与页面登录状态一致），同时解出 id token 里的姓名/邮箱。

**身份与请求头适配**

- 标准 3 段 JWT：从载荷解出 `oid`、`tid`、`name`、`upn`。
- 微软个人账号（MSA）的访问令牌是 5 段加密令牌（第 2 段为空、claims 不可读）：`oid`/`tid` 取自页面请求头 `x-anchormailbox: Oid:{oid}@{tid}`（或 `x-routingparameter-sessionkey`、MSAL account keys），姓名/邮箱解密自 MSAL id token 缓存。
- `x-scenario`、`x-anchormailbox`、`x-variants` 等请求头直接复用页面最近一次 `/m365Copilot/*` 真实请求的值：个人账号需要 `OfficeWebPremiumConsumerCopilot`（旧的 `OfficeWebIncludedCopilot` 会被服务端 403），所以模板头优先于内置默认值。

**会话列表策略（按顺序尝试，直到成功）**

1. **页面模板**：复用从页面实际请求中捕获到的 `GetChats` URL / 参数 / `variants`，仅把每页条数提升到 50 并翻页；
2. **bizchat**：`threadType: "bizchat"`、`MaxReturnedChatsCount: 50`、`mergeWorkWebChats: true`，按 `syncState` 翻页（与 m365.cloud.microsoft/chat 一致）；
3. **webchat**：`threadType: "webchat"`、`MaxReturnedChatsCount: 500`。

**容错**

- HTTP 429 / 5xx：按 1.4s、2.8s 退避重试，最多 3 次；
- HTTP 401 / 403：重新获取令牌（优先解密 MSAL 缓存换新令牌）后重试一次；
- 单个会话 `GetConversation` 失败：若列表接口返回过 `lastMessage`，则用它生成「兜底会话」（Markdown 中带 `partial: true` 与 ⚠️ 标注），并计入「失败」，可点击「重试失败会话」再次抓取。

---

## 权限与隐私

| 权限 | 用途 |
| --- | --- |
| `activeTab` | 点击扩展图标时读取当前标签页地址、向当前页面发消息 |
| `scripting` | 对安装扩展前就已打开的 Copilot 标签页补注入脚本 |

- **没有**申请任何 `host_permissions`；扩展不向第三方发请求，唯一网络请求是页面脚本以当前登录身份调用微软自己的 `https://substrate.office.com/m365Copilot/*` 接口。
- 导出的文件由浏览器在本机生成并保存；面板发出的状态/日志/文件中**不包含令牌**。
- 扩展没有后台服务器、没有埋点统计、不加载任何远程代码。
- 请遵守所在组织的数据合规要求，仅导出你有权访问和保存的会话内容。

---

## 常见问题

**Q1：面板一直显示「未获取到 Copilot 访问令牌」？**
确认已登录 `copilot.cloud.microsoft`。先点击打开任意一个历史会话，或刷新页面后再试；仍然不行时点面板右上角 `⟳` 重新检测。若页面是通过其他身份/第三方 cookie 拦截方式登录，可能既捕获不到请求也无法解密缓存。

**Q2：抓取时报「获取会话列表失败」/ 列表为空？**
查看「运行日志」里各策略的返回（HTTP 状态码与错误片段）。常见原因：登录已过期（刷新页面重新登录）、网络/代理拦截了 `substrate.office.com`、组织策略禁用了该接口。可把日志内容复制出来进一步排查（日志不含令牌）。

**Q3：部分会话显示「失败」或内容不全？**
失败会话默认会用列表接口里的最后一条消息兜底。稍等片刻点击「↻ 重试失败会话」即可补抓；仍失败通常是该会话已被删除、无权限或接口临时异常。导出前面板「失败」数字会提示数量。

**Q4：为什么只能拿到最近 500 条会话？**
`GetChats` 接口本身的设计上限。扩展已通过「页面模板」与 `bizchat` 的 `syncState` 分页尽量突破；若接口对单账号只返回最近 500 条，更早的会话需要先在 Copilot 里清理较新的会话后重新抓取，或联系管理员通过 Microsoft 365 的合规导出能力（Graph AI 交互历史导出 API）获取。

**Q5：刷新页面后抓好的内容还在吗？**
不在。数据只保存在当前标签页内存，刷新会清空（这是为了不在页面 localStorage 里留下敏感数据）。重新点击「抓取全部会话」即可，未变化的会话约 0.3 秒/个。

**Q6：Claude 查看器里为什么发件人写着 Claude？**
查看器把助手方硬编码显示为 Claude，扩展无法修改。消息内容、时间、数量、搜索与统计都来自 Copilot 导出数据。

**Q7：附件、图片、Copilot Pages 能导出吗？**
当前导出的是 Substrate 会话接口返回的文本内容（Markdown 正文、表格、代码块、引用来源链接）。上传的文件本身、生成图片的二进制、Copilot Pages 文档不在该接口的文本返回里，因此不包含。原始 JSON 中保留了 `adaptiveCards`、`references` 等字段供二次处理。

**Q8：如何删掉已经抓取的数据？**
刷新或关闭标签页即可清除内存中的内容；导出的文件按普通下载文件自行管理。

**Q9：扩展更新或页面改版后失效怎么办？**
扩展已尽量自适应：模板直接复用页面真实请求，并有 `bizchat` / `webchat` 两套默认参数兜底。如果微软更改接口结构导致失败，可先打开「运行日志」与原始 JSON 排查；也欢迎按下方开发说明自行调整 `src/page.js` 中的参数。

---

## 目录结构

```
copilot-chat-exporter/            ← 仓库根目录即扩展目录
├── manifest.json          MV3 清单（content_scripts: MAIN world + ISOLATED world）
├── src/
│   ├── core.js            纯函数核心：消息/引用解析、Claude/Markdown 转换、ZIP 打包、JWT 解析
│   ├── page.js            MAIN world：令牌获取、请求捕获、API 抓取、导出管线
│   └── ui.js              ISOLATED world：Shadow DOM 浮动面板、进度、保存文件
├── popup/
│   ├── popup.html / popup.css / popup.js   工具栏弹窗
├── icons/                 16/32/48/128 PNG + logo.svg
├── docs/screenshots/      界面截图
├── LICENSE                MIT
├── README.md              简体中文说明
└── README.en.md           English documentation
```

---

## 开发说明

扩展是纯静态文件，没有构建步骤：修改 `src/` 下的文件后，在扩展管理页点「刷新」即可生效。

- `src/core.js` 是纯函数层（消息与引用解析、Claude / Markdown 转换、纯 JS ZIP 打包、JWT 解析、字符串清理），不依赖 DOM 与浏览器扩展 API，可直接用 Node 加载做单元测试；
- `src/page.js` 运行在页面 MAIN world，负责捕获令牌与请求模板、调用 Substrate API 并生成导出文件；
- `src/ui.js` 运行在 ISOLATED world，负责 Shadow DOM 面板、进度展示与保存文件；
- 调试真实页面时，可在 Copilot 页面控制台执行 `__CCE_DIAG__()` 查看捕获到的请求模板、令牌来源与最近请求列表（均不含令牌内容）。

> ⚠️ 如果自行编写基于 `--load-extension` / `--disable-extensions-except` 的浏览器自动化测试，**不要指向日常使用的浏览器配置**：
> Edge 会清空该配置下其他已安装的扩展，请始终使用全新的一次性 `--user-data-dir`。

---

## 已知限制

- 仅支持 `copilot.cloud.microsoft`、`m365.cloud.microsoft`、`microsoft365.com`、`www.microsoft365.com` 页面；消费者版 `copilot.microsoft.com` 使用不同接口，不在支持范围。
- 不导出附件二进制、生成图片、Copilot Pages 等非文本内容（原始 JSON 保留元数据）。
- 抓取内容仅保存在标签页内存中，刷新页面需重抓。
- 依赖微软未公开的内部接口（Substrate），接口变更可能导致暂时失效。
- 2026-12-18 已用真实个人微软账号实测通过（100 个会话 / 3770 条消息 / 0 失败）；企业/学校账号（`OfficeWebIncludedCopilot` 场景）保持原有实现但未在真实企业租户上复测。

## 免责声明与许可

本项目为独立开源工具，与 Microsoft 无关联，也未获得 Microsoft 认可；Microsoft、Microsoft 365、Copilot 是 Microsoft Corporation 的商标。使用本工具产生的数据由使用者自行负责。

License: [MIT](LICENSE)
