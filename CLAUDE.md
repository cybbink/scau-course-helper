# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目概述

一个 Chrome / Edge MV3 浏览器扩展（"网课视频学习助手"），用于自动化处理华南农业大学继续教育的超星网课站点 `hnnydx.jxjy.chaoxing.com`：
- 自动检测视频播放结束并切换到下一节
- 检测答题界面，调用火山方舟（Volcengine Ark）大模型 API（OpenAI 兼容协议）作答
- 登录过期时自动恢复登录（账号密码以 AES-GCM 加密保存在 `chrome.storage.local`）

本仓库**没有构建系统、没有 package.json、没有测试、没有 linter** —— 扩展为纯原生 JS，由 Chrome 直接加载。

## 构建 / 运行 / 调试

加载扩展：
1. 打开 `chrome://extensions`（或 `edge://extensions`），开启「开发者模式」。
2. 点击「加载已解压的扩展程序」，选择本仓库根目录（包含 `manifest.json` 的目录）。
3. 修改代码后，在 `chrome://extensions` 页面点击本扩展的 ↻ 重新加载图标。内容脚本会在下次页面刷新时生效；Service Worker（`background.js`）会自动重载。

调试入口：
- **Service Worker**（`background.js`）：在 `chrome://extensions` 中点击本扩展的 "service worker" 链接，打开其 DevTools。
- **内容脚本**（`content/*.js`）：使用超星页面所在 Tab 的 DevTools。所有日志通过 `lib/logger.js` 以 `[CourseHelper]` 为前缀输出。
- **Popup**（`popup/`）：右键工具栏图标 → 「检查弹出内容」。
- **设置页**（`options/`）：在页面上右键 → 检查；通过 `chrome.runtime.openOptionsPage()` 或从 popup 打开。

仓库内无任何测试可运行。手工验证需在 `hnnydx.jxjy.chaoxing.com` 的真实课程页上进行。

## 架构

### 三类执行上下文，通过 `chrome.runtime.sendMessage` 进行消息通信

1. **Service Worker** —— `background.js`（通过 `importScripts` 加载 `lib/logger.js`、`lib/crypto.js`、`lib/ark-client.js`、`lib/prompt-builder.js`）。
   - 中央消息路由（`chrome.runtime.onMessage`），固定的 `msg.type` 取值集合：`VIDEO_ENDED`、`LLM_ANSWER`、`GET_CREDENTIALS`、`SAVE_CREDENTIALS`、`TEST_ARK`、`STAT_INC`、`ANSWER_LOG`、`NOTIFY`、`RESET_STATS`、`OPEN_COURSE`；此外 Worker 会向 Tab 发送 `GO_NEXT`。
   - 独占所有对方舟 API 的网络调用以及所有凭据的加解密 —— 内容脚本**永远不接触** API Key 和明文密码。
   - 通过 `STORE_KEYS` 映射统一管理存储（`enabled`、`arkConfig`、`credentials`、`stats`、`autoSubmit`、`answerHistory`、`lastCourseTab`）；这些 Key 是单一真值来源，由 `popup/`、`options/` 和内容脚本共享。
   - 通过 `chrome.webNavigation.onCommitted` 监听登录页跳转，并通过 `chrome.alarms` 每 5 分钟跑一次 "session-check" 心跳，检查 `chaoxing.com` 域下的 cookie。

2. **内容脚本** —— 在 `manifest.json` 中声明，匹配 `*://*.chaoxing.com/*`，`all_frames: true`、`run_at: "document_idle"`。**加载顺序很重要**，它们通过挂载到 `window` 上的全局变量互相共享：
   - `lib/logger.js` → `window.CHLogger`
   - `content/adapter-chaoxing.js` → `window.CHAdapter`（必须紧跟 logger 之后，其他所有脚本都依赖它）
   - `content/video-monitor.js` —— 监听 `video` 元素，发送 `VIDEO_ENDED`。通过覆盖 `document.hidden` / `visibilityState` 并吞掉 `visibilitychange` 事件，防止 Tab 切到后台时被暂停。
   - `content/auto-next.js` —— 接收 Worker 发来的 `GO_NEXT` 并点击下一章节。
   - `content/auto-answer.js` —— 轮询查找题目容器，用 `qKey` 去重，发送 `LLM_ANSWER`，通过 `CHAdapter` 应用答案，可选地点击提交（由 `autoSubmit` 控制）。
   - `content/login-handler.js` —— 仅在超星 `passport2` 登录页激活；通过 `GET_CREDENTIALS` 从 Worker 拿凭据并自动填表。
   - 五个脚本**全部**通过 `chrome.storage.local.get("enabled")` 控制行为，并实时响应 `chrome.storage.onChanged`，使得 popup 上的「开始 / 暂停托管」开关能够无需刷新页面就生效。

3. **UI 页面**
   - `popup/` —— 工具栏 UI：托管开关、实时统计、脱敏账号、登录状态（依据 `_uid` / `UID` cookie 推导）、跳转设置页链接。
   - `options/` —— 完整配置：账号凭据、方舟设置（含 `TEST_ARK` 联通性测试）、行为开关、答题历史查看。

### 超星 DOM 适配器模式

因为超星的 DOM 和类名经常变动，**所有选择器集中在 `content/adapter-chaoxing.js`** 的 `CHAdapter` 对象内。当某个选择器失效时，**只在这里**修复 —— 其他所有内容脚本通过适配器的高层 API（`findVideo`、`findNextChapterEl`、`findExplicitNextButton`、`findQuestionContainers`、`parseQuestion`、`selectOption`、`selectJudge`、`fillBlanks`、`findSubmitButton`、`isLoginPage`、`findLoginForm`）访问 DOM，禁止直接查询 DOM。

`parseQuestion` 返回 `{ type: "single"|"multi"|"judge"|"fill", stem, options: [{label,text,el}], container }`。`lib/prompt-builder.js` 中的方舟 Prompt 构造和答案解析就是按这个 shape 写的；这四个 type 字符串端到端贯穿 `buildAnswerPrompt` 和 `parseAnswer`。**新增题型需要同时修改两个文件**，并在适配器中加入新的选择器路径。

### 方舟客户端

`lib/ark-client.js` 调用 OpenAI 兼容的 `/chat/completions` 端点，默认 `ARK_DEFAULT_BASE = "https://ark.cn-beijing.volces.com/api/v3"`。`arkChatWithRetry` 做 N 次重试，退避时间随机 0.8–2 秒。`model` 字段既可以是接入点 ID（`ep-xxxxxxxx-xxxxx`），也可以是模型名（如 `doubao-pro-32k`）。

### 凭据加密

`lib/crypto.js` 使用 PBKDF2（10 万轮 SHA-256）从 `chrome.runtime.id + CH_CRYPTO_SALT` 派生 AES-GCM 256 密钥。**盐值是硬编码的 —— 修改它会导致所有已保存的凭据失效**。密文格式：`base64(iv):base64(ciphertext)`。只有 Service Worker 调用 `encryptText` / `decryptText`；内容脚本必须通过 `GET_CREDENTIALS` / `SAVE_CREDENTIALS` 消息进行操作。

## 约定与坑点

- **没有打包器、没有 import** —— 每个共享模块通过赋值给 `self.<Name>`（Worker 上下文）或 `window.<Name>`（页面上下文）来暴露自己。新增 lib 文件时必须在 `manifest.json` 中注册（Worker 用 `importScripts`，页面用 `content_scripts.js` 数组），如果页面需要直接访问，可能还要加入 `web_accessible_resources`。
- **`all_frames: true`** —— 超星把播放器嵌套在多层 iframe 内。内容脚本会在每个 frame 中运行，因此任何涉及全局状态的逻辑都必须做到「每帧幂等」，跨帧协调必须经过 Service Worker。
- **拟人化延时**是有意为之的（`auto-answer.js` 和 `auto-next.js` 中的 `humanDelay`，加上 `switching` 重入锁）。重构自动操作时请保留它们。
- **登录流程**依赖 `passport2?.chaoxing.com/login` URL 模式，且在两处出现：`background.js`（`webNavigation.onCommitted`）和 `adapter-chaoxing.js`（`isLoginPage`）。**必须同步更新**。
- **答题历史**在 `handleAnswerLog` 中被限制为最多 200 条；新条目用 `unshift` 插入（最新在前）。
- 所有面向用户的字符串均为简体中文 —— 新增 UI 文案请保持一致。

## 权限清单（manifest.json）

`storage、tabs、activeTab、scripting、notifications、webRequest、webNavigation、alarms、cookies`，宿主权限为 `*://*.chaoxing.com/*`、`*://hnnydx.jxjy.chaoxing.com/*`、`*://ark.cn-beijing.volces.com/*`。**任何新增的外部域名**（例如换用别的 LLM 提供商）都需要加入 `host_permissions`。
