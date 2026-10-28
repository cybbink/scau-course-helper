# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目概述

一个 Chrome / Edge MV3 浏览器扩展（"网课视频学习助手"），用于自动化处理华南农业大学继续教育的超星网课站点 `hnnydx.jxjy.chaoxing.com`：
- 自动检测视频播放结束并切换到下一节
- 检测答题界面，调用火山方舟（Volcengine Ark）大模型 API（OpenAI 兼容协议）作答
- 登录过期时自动恢复登录（账号密码以 AES-GCM 加密保存在 `chrome.storage.local`）

本仓库**没有构建系统、没有打包器、没有 linter** —— 扩展为纯原生 JS，由 Chrome 直接加载。`tests/` 下有一组轻量 Node 回归测试（jsdom + chrome API stub，共 80+ 断言）：改选择器、翻页/换课流程或健康检查逻辑后，先 `cd tests && npm install && node bg.test.js && node dom.test.js` 跑一遍。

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
   - 中央消息路由（`chrome.runtime.onMessage`），固定的 `msg.type` 取值集合：`VIDEO_ENDED`、`LLM_ANSWER`、`GET_CREDENTIALS`、`SAVE_CREDENTIALS`、`TEST_ARK`、`STAT_INC`、`ANSWER_LOG`、`NOTIFY`、`RESET_STATS`、`OPEN_COURSE`、`COURSE_FINISHED`、`COURSE_LIST_READY`、`COURSE_PAGE_READY`、`HEALTH_REPORT`、`AUTO_LOGIN_SUBMITTED`；此外 Worker 会向 Tab 发送 `GO_NEXT`、`PICK_CHAPTER`、`NEXT_LOADED`、`HEALTH_CHECK_REQ`、`RETRY_AUTO_LOGIN`。
   - 独占所有对方舟 API 的网络调用以及所有凭据的加解密 —— 内容脚本**永远不接触** API Key 和明文密码。
   - 通过 `STORE_KEYS` 映射统一管理存储（`enabled`、`arkConfig`、`credentials`、`stats`、`autoSubmit`、`answerHistory`、`lastCourseTab`、`autoNextCourse`、`courseListUrl`、`courseSpaceUrl`）；这些 Key 是单一真值来源，由 `popup/`、`options/` 和内容脚本共享。
   - **MV3 SW 会被随时回收**：短周期去重用内存 Map（`_courseFinishedAt`、`_pickCoursePending`、`_pickChapterPending`、`_healthReports`）；凡是需要跨 SW 重启存活的状态（换课配额、上次视频进度、连续无视频/登录页次数、最近课程列表与章节、自动登录标记）一律放 `chrome.storage.session`（`loadCrossState`/`saveCrossState`，键 `chCrossState`）。
   - 通过 `chrome.webNavigation.onCommitted` 监听登录页跳转（`isLoginUrl` 与 `adapter.isLoginPage` 两处必须同步），并有两个 `chrome.alarms` 心跳：每 5 分钟 "session-check"（查 cookie）、每 10 分钟 "health-check"（见下）。

2. **内容脚本** —— 在 `manifest.json` 中声明，匹配 `*://*.chaoxing.com/*`，`all_frames: true`、`run_at: "document_idle"`。**加载顺序很重要**，它们通过挂载到 `window` 上的全局变量互相共享：
   - `lib/logger.js` → `window.CHLogger`
   - `content/adapter-chaoxing.js` → `window.CHAdapter`（必须紧跟 logger 之后，其他所有脚本都依赖它）
   - `content/video-monitor.js` —— 监听 `video` 元素，发送 `VIDEO_ENDED`。通过覆盖 `document.hidden` / `visibilityState` 并吞掉 `visibilitychange` 事件，防止 Tab 切到后台时被暂停。
   - `content/auto-next.js` —— 接收 Worker 发来的 `GO_NEXT` 并点击下一章节；v0.3 起还负责判定"整门课已学完"并发送 `COURSE_FINISHED`。
   - `content/course-flow.js` —— v0.3 新增，衔接"课程列表 → 课程目录 → 学习页"的链路：课程列表 frame 上报 `COURSE_LIST_READY`，课程目录 frame 上报 `COURSE_PAGE_READY` 并响应 `PICK_CHAPTER`。
   - `content/auto-answer.js` —— 轮询查找题目容器，用 `qKey` 去重，发送 `LLM_ANSWER`，通过 `CHAdapter` 应用答案，可选地点击提交（由 `autoSubmit` 控制）。
   - `content/login-handler.js` —— 仅在超星 `passport2` 登录页激活；通过 `GET_CREDENTIALS` 从 Worker 拿凭据并自动填表。
   - 所有脚本**全部**通过 `chrome.storage.local.get("enabled")` 控制行为，并实时响应 `chrome.storage.onChanged`，使得 popup 上的「开始 / 暂停托管」开关能够无需刷新页面就生效。

3. **UI 页面**
   - `popup/` —— 工具栏 UI：托管开关、实时统计、脱敏账号、登录状态（依据 `_uid` / `UID` cookie 推导）、跳转设置页链接。
   - `options/` —— 完整配置：账号凭据、方舟设置（含 `TEST_ARK` 联通性测试）、行为开关、答题历史查看。

### 超星 DOM 适配器模式

因为超星的 DOM 和类名经常变动，**所有选择器集中在 `content/adapter-chaoxing.js`** 的 `CHAdapter` 对象内。当某个选择器失效时，**只在这里**修复 —— 其他所有内容脚本通过适配器的高层 API（`findVideo`、`findNextChapterEl`、`clickCatalogItem`、`findExplicitNextButton`、`findQuestionContainers`、`parseQuestion`、`selectOption`、`selectJudge`、`fillBlanks`、`findSubmitButton`、`isLoginPage`、`findLoginForm`，以及 v0.3 的页面角色/课程流程 API：`isCourseListPage`、`isCourseCatalogPage`、`isStudyPage`、`getCourseListItems`、`getEnterCourseUrl`、`getChapterItems`、`clickChapter`、`getStudyChapterId`、`findCardJobIcons`）访问 DOM，禁止直接查询 DOM。

`parseQuestion` 返回 `{ type: "single"|"multi"|"judge"|"fill", stem, options: [{label,text,el}], container }`。`lib/prompt-builder.js` 中的方舟 Prompt 构造和答案解析就是按这个 shape 写的；这四个 type 字符串端到端贯穿 `buildAnswerPrompt` 和 `parseAnswer`。**新增题型需要同时修改两个文件**，并在适配器中加入新的选择器路径。

### 继续教育门户真实页面链路（2026-10 实测，改版时按此排查）

```
登录 passport2.chaoxing.com/login（或门户自己的 /login）
  └→ 个人空间  https://i.chaoxing.com/base?ws=1   （校名品牌页，左侧「课程」菜单）
       └ iframe#frame_content → hnnydx.jxjy.chaoxing.com/studyApp/studying?s=..&space_token=..
         （服务端 302 → /course-v2/studyApp/studying?s=..&space_token=..）＝课程列表
          · 每门课一个 .w_cour 卡片；进度在 .w_cour_txtPitem（"章节任务点： 10/10" + canvas.process "100%"）
          · 「进入学习」= a.study，onclick="toMooc(xkid,0)" → window.open('/course-v2/studyApp/setViewTime?xkid=<id>&istextbook=0&mooc_menu=1')
  └→ 课程首页  https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu?courseid=..
       └ iframe#frame_content-zj → /mooc2-ans/mycourse/studentcourse?courseid=..（章节目录在这一层）
          · 目录根 #fanyaChapter；叶子章节 .chapter_item[id^="cur"]（onclick="toOld(..)" → top.location 跳学习页）
          · 已完成标记 .catalog_state.icon_yiwanc；未完成 input.knowledgeJobCount（待完成任务点个数）
  └→ 学习页  https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=..&courseId=..&clazzid=..&cpi=..&enc=..
       · #_studystate（服务端渲染的 {nextChapterId,unfinishCount}，**站内切章后不刷新，会过期**）
       · 右侧目录 #coursetree .posCatalog_select（叶子 id 也是 cur 前缀；完成=.icon_Completed，未完成=input.jobUnfinishCount）
       · 「下一节」#prevNextFocusNext（★ 最后一节时仍然可见可点，但点了无效 —— v0.2 在这里空转的根因）
       · 「返回课程」#contentFocus.subBack（只回课程首页，不回课程列表）
       └ iframe#iframe（与学习页同源，可 contentDocument 直读）→ /mooc-ans/knowledge/cards
            · 任务点状态：.ans-job-icon[aria-label="任务点已完成"]，其父节点带 .ans-job-finished 即完成（实时更新）
            └ iframe → /ananas/modules/video/index.html（<video> 在这里）
```

自动换课循环（v0.3）：学习页 `auto-next.js` 判定整门课完成（本章节任务点实时全完成 + 目录无其他待完成章节）→ `COURSE_FINISHED` → background 用记住的 `courseListUrl` 把**同一个 tab** 导航回课程列表 → 选进度 <100% 的课 → 导航到它的 `setViewTime` 地址 → 课程目录 frame 上报 → `PICK_CHAPTER` 点第一个待完成章节 → 回到学习页。换课限频：60s 去重、10 分钟最多 3 门（防平台风控）。

### 定时健康检查（v0.4，`chrome.alarms` "health-check"，每 10 分钟）

`background.runHealthCheck()` 广播 `HEALTH_CHECK_REQ` → 各 frame 上报 `HEALTH_REPORT`（3 秒收集窗口，存内存 `_healthReports`）→ `evaluateTabHealth` 按 tab 决策：

| 场景（按 tab 顶层 URL + 上报角色） | 动作 |
|---|---|
| 登录页（连续第 1 次） | 给 login-handler 发 `RETRY_AUTO_LOGIN`，日志提示 |
| 登录页（连续第 2 次） | 系统通知人工完成（验证码） |
| 学习页但所有 frame 无响应 | 刷新页面重连（扩展重载后未刷新的场景） |
| 学习页 `courseFinished` | `triggerCourseFinished` → 换下一门课 |
| 学习页本节任务点已完成 / 视频已 ended | 重发 `GO_NEXT`（推一把切换流程） |
| 学习页视频存在但没在播，且 currentTime 与上次检查相同 | 刷新页面（卡住） |
| 学习页连续 2 次找不到任何视频 | 刷新页面（播放器没加载出来） |
| 曾是学习页的 tab 卡在课程列表/目录 | 用 session 里最近一次的课程/章节数据重新选（消耗换课配额） |

上报来源：`video-monitor.js`（ananas frame：`hasVideo/playing/ended/currentTime`）、`auto-next.js`（学习页 frame：`courseFinished/currentChapterDone/unfinishedElsewhere`）、`course-flow.js`（`course-list`/`course-catalog` 角色）。视频/页面卡住的判定依赖"上次检查的 currentTime"存放在 session storage —— **不要**把它改回内存 Map，否则 SW 重启后判定永远失效。

自动重登（v0.4 扩展）：`login-handler.js` 现在覆盖两类登录页 —— passport2 通用登录页 和 继续教育门户自己的 `/login`（`adapter.isPortalLoginPage`，表单在 `#phoneloginForm`/`#loginForm` 两个 tab 里，只填可见的那个）。门户登录大概率带滑块/短信验证码，无法全自动，提交后发 `AUTO_LOGIN_SUBMITTED` 通知人工；background 记录该 tab，重登回跳后 10 秒若仍未回到学习页，则带回到课程列表（`goCourseList` 的 `preferSpace` 优先用个人空间地址拿新会话）继续托管。

### 方舟客户端

`lib/ark-client.js` 调用 OpenAI 兼容的 `/chat/completions` 端点，默认 `ARK_DEFAULT_BASE = "https://ark.cn-beijing.volces.com/api/v3"`。`arkChatWithRetry` 做 N 次重试，退避时间随机 0.8–2 秒。`model` 字段既可以是接入点 ID（`ep-xxxxxxxx-xxxxx`），也可以是模型名（如 `doubao-pro-32k`）。

### 凭据加密

`lib/crypto.js` 使用 PBKDF2（10 万轮 SHA-256）从 `chrome.runtime.id + CH_CRYPTO_SALT` 派生 AES-GCM 256 密钥。**盐值是硬编码的 —— 修改它会导致所有已保存的凭据失效**。密文格式：`base64(iv):base64(ciphertext)`。只有 Service Worker 调用 `encryptText` / `decryptText`；内容脚本必须通过 `GET_CREDENTIALS` / `SAVE_CREDENTIALS` 消息进行操作。

## 约定与坑点

- **没有打包器、没有 import** —— 每个共享模块通过赋值给 `self.<Name>`（Worker 上下文）或 `window.<Name>`（页面上下文）来暴露自己。新增 lib 文件时必须在 `manifest.json` 中注册（Worker 用 `importScripts`，页面用 `content_scripts.js` 数组），如果页面需要直接访问，可能还要加入 `web_accessible_resources`。
- **`all_frames: true`** —— 超星把播放器嵌套在多层 iframe 内。内容脚本会在每个 frame 中运行，因此任何涉及全局状态的逻辑都必须做到「每帧幂等」，跨帧协调必须经过 Service Worker。
- **拟人化延时**是有意为之的（`auto-answer.js` 和 `auto-next.js` 中的 `humanDelay`，加上 `switching` 重入锁）。重构自动操作时请保留它们。
- **登录流程**依赖登录页 URL 模式，且在两处出现：`background.js` 的 `isLoginUrl`（`webNavigation.onCommitted`）和 `adapter-chaoxing.js` 的 `isLoginPage`（含 `isPortalLoginPage`：门户自己的 `/login`）。**必须同步更新**。
- **答题历史**在 `handleAnswerLog` 中被限制为最多 200 条；新条目用 `unshift` 插入（最新在前）。
- **平台有风控**：多终端/多窗口反复开关课程视频页、高频换课都会被判定异常学习（实测会跳 `detect.chaoxing.com` 警告页）。因此自动换课必须在**同一个 tab 内导航**（`chrome.tabs.update`），禁止 `window.open` 开新窗口，并保留 60s 去重 + 10 分钟最多 3 门课的限频逻辑。调试时也**不要**反复打开课程视频页。
- **目录完成标记会过期**：学习页目录（`#coursetree`）的 `.icon_Completed` / `.jobUnfinishCount` 是进页面时服务端渲染的，站内切章（`PCount.next`）后不刷新。所以"整门课是否学完"必须结合 cards iframe 的**实时**任务点状态（`findCardJobIcons`）判断，并用 `auto-next.js` 里的 `sessionDoneChapters` 兜底本页面内已完成的章节。
- 所有面向用户的字符串均为简体中文 —— 新增 UI 文案请保持一致。

## 权限清单（manifest.json）

`storage、tabs、activeTab、scripting、notifications、webRequest、webNavigation、alarms、cookies`，宿主权限为 `*://*.chaoxing.com/*`、`*://hnnydx.jxjy.chaoxing.com/*`、`*://ark.cn-beijing.volces.com/*`。**任何新增的外部域名**（例如换用别的 LLM 提供商）都需要加入 `host_permissions`。
