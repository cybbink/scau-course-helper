/* Service Worker
 * - 接收 content script 消息（视频结束、答题请求、统计、登录凭据）
 * - 调用方舟 API
 * - 监听登录过期跳转
 * - 维护全局状态
 */
importScripts("lib/logger.js", "lib/crypto.js", "lib/ark-client.js", "lib/prompt-builder.js");

const STORE_KEYS = {
  enabled: "enabled",
  ark: "arkConfig",           // { apiKey, model, baseURL, temperature, timeoutMs, retry }
  cred: "credentials",        // { username(enc), password(enc), autoRelogin }
  stats: "stats",             // { videosDone, questionsDone }
  autoSubmit: "autoSubmit",
  history: "answerHistory",   // array (capped 200)
  lastCourseTab: "lastCourseTab",
  chatLog: "chatLog",         // 对话流日志 array (capped 500): {ts, kind, text}
  panelHidden: "panelHidden", // 浮窗是否隐藏
  autoNextCourse: "autoNextCourse", // 学完一门课自动回课程列表换下一门
  courseList: "courseListUrl",      // 课程列表页地址（含会话参数，用于自动返回）
  courseSpace: "courseSpaceUrl",    // 个人空间地址（courseList 失效时的兜底）
};

/* ===== 通用读写：优先 local，同时 sync 备份（卸载重装后自动恢复） ===== */
const SYNC_STORE_KEYS = [
  STORE_KEYS.cred,
  STORE_KEYS.ark,
  STORE_KEYS.autoSubmit,
  STORE_KEYS.stats,
  STORE_KEYS.autoNextCourse,
];

async function getStore(keys) {
  const result = await new Promise(res => chrome.storage.local.get(keys, res));
  // 本地为空时尝试从 sync 恢复（首次登录、卸载重装后）
  const keyArr = Array.isArray(keys) ? keys : typeof keys === "string" ? [keys] : Object.keys(keys);
  const needRestore = keyArr.some(k =>
    SYNC_STORE_KEYS.includes(k) && result[k] == null
  );
  if (needRestore) {
    try {
      const fromSync = await new Promise(res => chrome.storage.sync.get(keyArr, res));
      for (const k of keyArr) {
        if (fromSync[k] != null && result[k] == null) {
          result[k] = fromSync[k];
        }
      }
      if (Object.keys(result).length) {
        CHLogger.info("[CH] restored from sync storage", Object.keys(result));
        chrome.storage.local.set(result).catch(() => {});
      }
    } catch (e) {
      CHLogger.warn("[CH] sync restore failed", e);
    }
  }
  return result;
}

async function setStore(obj) {
  // 先写本地
  await new Promise(res => chrome.storage.local.set(obj, res));
  // 同时写 sync 备份（仅白名单 key）
  try {
    const toSync = {};
    for (const [k, v] of Object.entries(obj)) {
      if (SYNC_STORE_KEYS.includes(k)) {
        toSync[k] = v;
      }
    }
    if (Object.keys(toSync).length) {
      await new Promise(res => chrome.storage.sync.set(toSync, res));
    }
  } catch (e) {
    CHLogger.warn("[CH] sync backup failed", e);
  }
}

/* ===== 消息路由 ===== */
chrome.runtime.onMessage.addListener((msg, sender, sendResp) => {
  (async () => {
    try {
      switch (msg?.type) {
        case "VIDEO_ENDED":
          await handleVideoEnded(sender, msg.reason);
          sendResp({ ok: true });
          break;
        case "LLM_ANSWER":
          sendResp(await handleLLMAnswer(msg.question));
          break;
        case "GET_CREDENTIALS":
          sendResp(await handleGetCredentials());
          break;
        case "SAVE_CREDENTIALS":
          sendResp(await handleSaveCredentials(msg.payload));
          break;
        case "TEST_ARK":
          sendResp(await handleTestArk(msg.payload));
          break;
        case "STAT_INC":
          await handleStatInc(msg.key);
          sendResp({ ok: true });
          break;
        case "ANSWER_LOG":
          await handleAnswerLog(msg.record);
          sendResp({ ok: true });
          break;
        case "CHAT_LOG":
          await handleChatLog(msg.entry);
          sendResp({ ok: true });
          break;
        case "CLEAR_CHAT":
          await setStore({ [STORE_KEYS.chatLog]: [] });
          broadcastChatUpdate();
          sendResp({ ok: true });
          break;
        case "GET_CHAT":
          sendResp(await handleGetChat());
          break;
        case "NOTIFY":
          notify(msg.title || "网课助手", msg.message || "");
          await handleChatLog({ kind: "event", text: "🔔 " + (msg.message || msg.title || "") });
          sendResp({ ok: true });
          break;
        case "RESET_STATS":
          await setStore({ [STORE_KEYS.stats]: { videosDone: 0, questionsDone: 0 } });
          sendResp({ ok: true });
          break;
        case "OPEN_COURSE":
          sendResp(await handleOpenLastCourse());
          break;
        case "COURSE_FINISHED":
          sendResp(await handleCourseFinished(sender, msg));
          break;
        case "COURSE_LIST_READY":
          sendResp(await handleCourseListReady(sender, msg));
          break;
        case "COURSE_PAGE_READY":
          sendResp(await handleCoursePageReady(sender, msg));
          break;
        case "HEALTH_REPORT": {
          const hTabId = sender?.tab?.id;
          if (hTabId != null) {
            if (!_healthReports.has(hTabId)) _healthReports.set(hTabId, new Map());
            _healthReports.get(hTabId).set(sender?.frameId ?? 0, msg);
          }
          sendResp({ ok: true });
          break;
        }
        case "AUTO_LOGIN_SUBMITTED": {
          const aTabId = sender?.tab?.id;
          if (aTabId != null) {
            const st = await loadCrossState();
            st.autoLogin = st.autoLogin || {};
            st.autoLogin[aTabId] = Date.now();
            await saveCrossState(st);
          }
          await handleChatLog({ kind: "event", text: "🔑 已自动填写并提交登录，等待跳转…" });
          sendResp({ ok: true });
          break;
        }
        case "BROADCAST_NEXT_LOADED": {
          const tabId = sender?.tab?.id;
          if (tabId) {
            // 已成功翻到下一节：清除该 tab 的防抖时间戳。
            // 这样如果新一节的视频"已看过"（一进页面就是任务点已完成），
            // 也能立即再次触发 GO_NEXT 继续往下跳，而不会被 6 秒防抖吃掉。
            _lastNextTriggerByTab.delete(tabId);
            try { chrome.tabs.sendMessage(tabId, { type: "NEXT_LOADED" }).catch(() => {}); } catch (e) {}
          }
          sendResp({ ok: true });
          break;
        }
        case "OPEN_OPTIONS_PAGE":
          try { chrome.runtime.openOptionsPage(); } catch (e) {}
          sendResp({ ok: true });
          break;
        default:
          sendResp({ ok: false, error: "unknown message" });
      }
    } catch (e) {
      CHLogger.error("bg handler error", e);
      sendResp({ ok: false, error: String(e?.message || e) });
    }
  })();
  return true; // async
});

/* ===== 视频结束 → 命令该 tab 切下一节（带跨 reason 防抖） ===== */
const _lastNextTriggerByTab = new Map(); // tabId -> ts
const NEXT_DEBOUNCE_MS = 6000;

async function handleVideoEnded(sender, reason) {
  const tabId = sender?.tab?.id;
  if (!tabId) return;
  await setStore({ [STORE_KEYS.lastCourseTab]: tabId });

  const now = Date.now();
  const last = _lastNextTriggerByTab.get(tabId) || 0;
  if (now - last < NEXT_DEBOUNCE_MS) {
    CHLogger.info("[CH] skip GO_NEXT (debounced)", { tabId, reason });
    return;
  }
  _lastNextTriggerByTab.set(tabId, now);

  await handleChatLog({
    kind: "event",
    text: reasonText(reason),
  });

  // 给所有 frame 发 GO_NEXT（auto-next.js 各 frame 自己判断）
  try {
    chrome.tabs.sendMessage(tabId, { type: "GO_NEXT", reason }).catch(() => {});
  } catch (e) { CHLogger.warn(e); }
}

function reasonText(reason) {
  switch (reason) {
    case "video.ended": return "🎬 视频播放结束，准备进入下一节";
    case "task-done":   return "✅ 检测到任务点已完成，准备进入下一节";
    case "answer-done": return "📝 答题已完成，准备进入下一节";
    default:            return "➡ 准备进入下一节";
  }
}

/* ===== 课程完成 → 返回课程列表 → 换下一门未完成的课（v0.3 新增） =====
 * 链路（全部在同一个 tab 内导航，不开新窗口，降低触发平台风控的概率）：
 *   学习页(auto-next.js 判定整门课完成) → COURSE_FINISHED
 *     → 回课程列表(course-flow.js 上报 COURSE_LIST_READY)
 *     → 挑一门进度 <100% 的课跳 its 进入地址
 *     → 课程首页目录(course-flow.js 上报 COURSE_PAGE_READY)
 *     → 命令点击第一个待完成任务点的章节 → 回到学习页继续托管
 * 为避免频繁开关课程页触发平台风控，做了 60s 去重 + 10 分钟内最多切 3 门课的限制。 */
const _courseFinishedAt = new Map();     // tabId -> ts（短周期去重，内存即可）
const _pickCoursePending = new Map();    // tabId -> {timer}（短周期，SW 存活期内有效）
const _pickChapterPending = new Map();   // tabId -> {timer}
const COURSE_FINISH_COOLDOWN_MS = 60 * 1000;
const COURSE_SWITCH_MAX_ATTEMPTS = 3;
const COURSE_SWITCH_WINDOW_MS = 10 * 60 * 1000;

function armPending(map, tabId, ms) {
  disarmPending(map, tabId);
  map.set(tabId, { timer: setTimeout(() => map.delete(tabId), ms) });
}
function disarmPending(map, tabId) {
  const p = map.get(tabId);
  if (p) { clearTimeout(p.timer); map.delete(tabId); }
}

/* ===== 跨 Service Worker 重启的状态（MV3 的 SW 空闲约 30 秒就被回收，
 * 健康检查间隔 10 分钟、换课配额窗口 10 分钟，期间必然重启过 —— 这些跨检查
 * 状态必须放 storage.session（浏览器会话内持久、SW 重启不丢、关浏览器即清） ===== */
const SESS_KEY = "chCrossState";
async function loadCrossState() {
  try { return (await chrome.storage.session.get(SESS_KEY))[SESS_KEY] || {}; }
  catch (e) { return {}; }
}
async function saveCrossState(st) {
  try { await chrome.storage.session.set({ [SESS_KEY]: st }); } catch (e) {}
}

/** 消耗一次"自动换课"配额（防风控：10 分钟内最多 3 次），返回是否允许 */
async function consumeCourseSwitchQuota(tabId) {
  const st = await loadCrossState();
  st.quota = st.quota || {};
  const now = Date.now();
  const rec = st.quota[tabId] || { count: 0, ts: now };
  if (now - rec.ts > COURSE_SWITCH_WINDOW_MS) { rec.count = 0; rec.ts = now; }
  rec.count++;
  st.quota[tabId] = rec;
  await saveCrossState(st);
  return rec.count <= COURSE_SWITCH_MAX_ATTEMPTS;
}

/** 把 tab 导航回课程列表（优先记住的列表地址，其次个人空间地址；preferSpace 反过来，用于重登后拿新会话） */
async function goCourseList(tabId, whyText, opts = {}) {
  const { [STORE_KEYS.courseList]: listUrl, [STORE_KEYS.courseSpace]: spaceUrl } =
    await getStore([STORE_KEYS.courseList, STORE_KEYS.courseSpace]);
  const url = opts.preferSpace ? (spaceUrl || listUrl) : (listUrl || spaceUrl);
  if (!url) {
    await handleChatLog({ kind: "event", text: "⚠ 未记录过课程列表页地址，无法自动切换课程，请手动返回课程列表（打开一次列表页后会自动记住）" });
    notify("网课助手", "本课程已完成。请手动返回课程列表选择下一门课程。");
    return false;
  }
  if (!(await consumeCourseSwitchQuota(tabId))) {
    await handleChatLog({ kind: "event", text: `⚠ 10 分钟内已自动换课 ${COURSE_SWITCH_MAX_ATTEMPTS} 次，已暂停自动换课（避免触发平台风控），请手动选择课程` });
    notify("网课助手", "自动换课过于频繁已暂停，请手动选择课程。");
    return false;
  }
  if (whyText) await handleChatLog({ kind: "event", text: whyText });
  armPending(_pickCoursePending, tabId, 30 * 1000);
  try { await chrome.tabs.update(tabId, { url }); return true; }
  catch (e) { disarmPending(_pickCoursePending, tabId); CHLogger.warn(e); return false; }
}

/** 从课程列表里挑一门进度未完成的课 */
function pickTargetCourse(courses) {
  return (courses || []).find(c => c && c.enterUrl &&
    (typeof c.percent === "number" ? c.percent < 100 : (c.total > 0 && c.done < c.total))) || null;
}

/** 整门课学完的统一入口（auto-next.js 上报 / 健康检查都会走这里） */
async function triggerCourseFinished(tabId) {
  const now = Date.now();
  if (now - (_courseFinishedAt.get(tabId) || 0) < COURSE_FINISH_COOLDOWN_MS) {
    return { dedup: true };
  }
  _courseFinishedAt.set(tabId, now);

  await handleChatLog({ kind: "event", text: "🎓 本课程任务点已全部完成" });

  const { [STORE_KEYS.autoNextCourse]: autoNext } = await getStore([STORE_KEYS.autoNextCourse]);
  if (autoNext === false) {
    notify("网课助手", "本课程已全部完成。未开启「自动切换下一门课」。");
    return {};
  }
  const ok = await goCourseList(tabId, "↩ 正在返回课程列表，挑选下一门未完成课程…");
  if (ok) notify("网课助手", "本课程已完成，正在切换下一门课程…");
  return {};
}

async function handleCourseFinished(sender, msg) {
  const tabId = sender?.tab?.id;
  if (!tabId) return { ok: false };
  const r = await triggerCourseFinished(tabId);
  return { ok: true, ...r };
}

async function handleCourseListReady(sender, msg) {
  const tabId = sender?.tab?.id;
  // 记录课程列表地址（带会话参数），课程完成后靠它自动返回；顺带记个人空间地址兜底
  if (msg?.pageUrl && /chaoxing\.com/i.test(msg.pageUrl)) {
    await setStore({ [STORE_KEYS.courseList]: msg.pageUrl });
    if (msg.referrer && /chaoxing\.com\/(base|space)/i.test(msg.referrer)) {
      await setStore({ [STORE_KEYS.courseSpace]: msg.referrer });
    }
  }
  const courses = Array.isArray(msg.courses) ? msg.courses : [];
  if (tabId != null) {
    const st = await loadCrossState(); // 供健康检查"卡在列表"时重选
    st.lastList = st.lastList || {};
    st.lastList[tabId] = courses;
    await saveCrossState(st);
  }
  if (!tabId || !_pickCoursePending.has(tabId)) return { ok: true };
  disarmPending(_pickCoursePending, tabId);

  const target = pickTargetCourse(courses);
  if (!target) {
    await handleChatLog({ kind: "event", text: "🎉 课程列表中没有学习进度未完成的课程，自动托管到这里结束" });
    notify("网课助手", "所有课程学习进度均已完成 🎉");
    return { ok: true, done: true };
  }
  await enterCourse(tabId, target);
  return { ok: true };
}

/** 进入某门课程（列表页 → 课程首页） */
async function enterCourse(tabId, target) {
  await handleChatLog({
    kind: "event",
    text: `📚 选择课程：${target.title}（章节任务点 ${target.done}/${target.total}）`,
  });
  armPending(_pickChapterPending, tabId, 40 * 1000);
  try { await chrome.tabs.update(tabId, { url: target.enterUrl }); }
  catch (e) { disarmPending(_pickChapterPending, tabId); CHLogger.warn(e); }
}

async function handleCoursePageReady(sender, msg) {
  const tabId = sender?.tab?.id;
  const chapters = Array.isArray(msg.chapters) ? msg.chapters : [];
  if (tabId != null) {
    const st = await loadCrossState(); // 供健康检查"卡在目录"时重进
    st.lastChapters = st.lastChapters || {};
    st.lastChapters[tabId] = chapters;
    await saveCrossState(st);
  }
  if (!tabId || !_pickChapterPending.has(tabId)) return { ok: true };
  disarmPending(_pickChapterPending, tabId);

  const target = chapters.find(c => (c.pending || 0) > 0);
  if (!target) {
    // 目录里没有待完成任务点（列表进度数据可能滞后）→ 回列表换一门
    await handleChatLog({ kind: "event", text: "⚠ 该课程目录中没有待完成任务点，返回课程列表重新选择" });
    await goCourseList(tabId, null);
    return { ok: true };
  }
  await enterChapter(tabId, target);
  return { ok: true };
}

/** 进入某章节（课程首页目录 → 学习页） */
async function enterChapter(tabId, target) {
  await handleChatLog({ kind: "event", text: `▶ 进入章节：${target.title || target.id}` });
  armPending(_pickChapterPending, tabId, 20 * 1000); // 点击成功后自然超时清理
  try {
    await chrome.tabs.sendMessage(tabId, { type: "PICK_CHAPTER", chapterId: target.id });
  } catch (e) { CHLogger.warn(e); }
}

/* ===== 定时健康检查（v0.4 新增，每 10 分钟） =====
 * background 广播 HEALTH_CHECK_REQ → 各 frame 上报 HEALTH_REPORT → 汇总决策：
 *   · 学习页 + 整门课学完          → 换下一门课（复用换课链路）
 *   · 学习页 + 本节已完成但没切换   → 重新触发 GO_NEXT
 *   · 学习页 + 视频没在播且进度没动 → 刷新页面
 *   · 学习页 + 连续两次找不到视频   → 刷新页面（播放器可能没加载出来）
 *   · 停在登录页                   → 自动重登（login-handler），停留过久通知人工
 *   · 曾是学习页的 tab 卡在列表/目录 → 重新选课 / 重新进章节（受换课配额限制）
 *   · 学习页脚本完全无响应          → 刷新页面重连（扩展重载后未刷新的场景）
 * 跨检查的状态（上次视频进度、连续次数等）放 storage.session，见 loadCrossState。 */
const _healthReports = new Map();      // tabId -> Map(frameId -> report)，仅本次检查的收集缓冲
const HEALTH_COLLECT_MS = 3000;

function isLoginUrl(url) {
  return /passport2?\.chaoxing\.com\/login/i.test(url || "") ||
         /\/\/[^/]+\/login\/?(\?|#|$)/i.test(url || "");
}

async function runHealthCheck() {
  const { [STORE_KEYS.enabled]: enabled } = await getStore([STORE_KEYS.enabled]);
  if (!enabled) return;
  let tabs;
  try { tabs = await chrome.tabs.query({ url: ["*://*.chaoxing.com/*"] }); }
  catch (e) { return; }
  if (!tabs.length) return;

  _healthReports.clear();
  for (const t of tabs) {
    try { chrome.tabs.sendMessage(t.id, { type: "HEALTH_CHECK_REQ" }).catch(() => {}); } catch (e) {}
  }
  await new Promise(r => setTimeout(r, HEALTH_COLLECT_MS));

  const st = await loadCrossState();
  for (const key of ["videoTime", "noVideo", "login", "studySeen", "lastList", "lastChapters", "autoLogin", "quota"]) {
    st[key] = st[key] || {};
  }
  for (const t of tabs) {
    try { await evaluateTabHealth(t, st); } catch (e) { CHLogger.warn("health eval failed", e); }
  }
  // 清理已关闭 tab 的状态
  const ids = new Set(tabs.map(t => String(t.id)));
  for (const key of ["videoTime", "noVideo", "login", "studySeen", "lastList", "lastChapters", "autoLogin", "quota"]) {
    for (const k of Object.keys(st[key])) if (!ids.has(k)) delete st[key][k];
  }
  await saveCrossState(st);
}

async function evaluateTabHealth(tab, st) {
  const tabId = tab.id;
  const url = tab.url || "";
  const reports = _healthReports.get(tabId);
  const anyReport = !!reports && reports.size > 0;
  const all = anyReport ? Array.from(reports.values()) : [];
  const study = all.find(r => r.role === "study");
  const video = all.find(r => r.role === "video" && r.hasVideo);
  const isStudyUrl = /\/mycourse\/studentstudy/i.test(url);

  /* --- 登录页：登录超时 --- */
  if (isLoginUrl(url)) {
    const n = (st.login[tabId] || 0) + 1;
    st.login[tabId] = n;
    if (n === 1) {
      // login-handler 已在页面上自动填表提交，这里再推它重试一次
      try { await chrome.tabs.sendMessage(tabId, { type: "RETRY_AUTO_LOGIN" }); } catch (e) {}
      await handleChatLog({ kind: "event", text: "🔑 健康检查：检测到登录页，已触发自动重登（滑块/短信验证码需人工完成）" });
    } else if (n === 2) {
      await handleChatLog({ kind: "event", text: "⚠ 登录页停留超过 10 分钟，请手动完成登录" });
      notify("网课助手", "登录页停留过久，请手动完成登录（可能需要验证码）。");
    }
    return;
  }
  delete st.login[tabId];

  /* --- 学习页 --- */
  if (isStudyUrl) {
    st.studySeen[tabId] = Date.now();
    if (!anyReport) {
      // 学习页但所有 frame 都没响应 —— 通常是扩展重载后没刷新页面
      await handleChatLog({ kind: "event", text: "🩺 健康检查：学习页脚本无响应，自动刷新页面重连" });
      try { chrome.tabs.reload(tabId); } catch (e) {}
      return;
    }
    if (!study) return; // 学习页在但学习层 frame 没上报（布局可能不同），不轻举妄动

    if (study.courseFinished) {
      await handleChatLog({ kind: "event", text: "🩺 健康检查：本课程任务点已全部完成" });
      await triggerCourseFinished(tabId);
      return;
    }
    // 还有没完成的小节 → 确保视频在动
    const hasPending = (study.unfinishedElsewhere || 0) > 0 || study.currentChapterDone === false;
    if (!hasPending) return;

    if (study.currentChapterDone === true) {
      // 本节任务点都完成了却还停在本页 → 推一把切换流程
      await handleChatLog({ kind: "event", text: "🩺 健康检查：本节已完成但未切换，重新触发下一节" });
      try { await chrome.tabs.sendMessage(tabId, { type: "GO_NEXT", reason: "health-check" }); } catch (e) {}
      delete st.videoTime[tabId];
      return;
    }
    if (video) {
      delete st.noVideo[tabId];
      if (video.ended) {
        await handleChatLog({ kind: "event", text: "🩺 健康检查：视频已播完但未切换，重新触发下一节" });
        try { await chrome.tabs.sendMessage(tabId, { type: "GO_NEXT", reason: "health-check" }); } catch (e) {}
      } else if (!video.playing) {
        const last = st.videoTime[tabId];
        if (last != null && last === video.currentTime) {
          delete st.videoTime[tabId];
          await handleChatLog({ kind: "event", text: `🩺 健康检查：视频卡住未播放（进度停在 ${video.currentTime}s），自动刷新页面` });
          try { chrome.tabs.reload(tabId); } catch (e) {}
        } else {
          st.videoTime[tabId] = video.currentTime;
        }
      } else {
        st.videoTime[tabId] = video.currentTime; // 正常播放
      }
      return;
    }
    // 学习页上没有任何视频（连续两次 → 可能播放器没加载出来，刷新）
    const n = (st.noVideo[tabId] || 0) + 1;
    st.noVideo[tabId] = n;
    delete st.videoTime[tabId];
    if (n >= 2) {
      delete st.noVideo[tabId];
      await handleChatLog({ kind: "event", text: "🩺 健康检查：学习页连续两次未发现视频，可能页面卡住，自动刷新" });
      try { chrome.tabs.reload(tabId); } catch (e) {}
    }
    return;
  }

  /* --- 曾是学习页的 tab 卡在课程列表 / 课程目录 --- */
  if (anyReport && st.studySeen[tabId]) {
    const roles = all.map(r => r.role);
    if (roles.includes("course-list")) {
      const { [STORE_KEYS.autoNextCourse]: autoNext } = await getStore([STORE_KEYS.autoNextCourse]);
      if (autoNext !== false) {
        const target = pickTargetCourse(st.lastList[tabId]);
        if (target && await consumeCourseSwitchQuota(tabId)) {
          await handleChatLog({ kind: "event", text: `🩺 健康检查：停留在课程列表，重新选择课程：${target.title}` });
          await enterCourse(tabId, target);
        }
      }
      return;
    }
    if (roles.includes("course-catalog")) {
      const { [STORE_KEYS.autoNextCourse]: autoNext } = await getStore([STORE_KEYS.autoNextCourse]);
      if (autoNext !== false) {
        const target = (st.lastChapters[tabId] || []).find(c => (c.pending || 0) > 0);
        if (target && await consumeCourseSwitchQuota(tabId)) {
          await handleChatLog({ kind: "event", text: `🩺 健康检查：停留在课程目录，重新进入章节：${target.title || target.id}` });
          await enterChapter(tabId, target);
        }
      }
      return;
    }
  }
}

/* ===== LLM 答题 ===== */
async function handleLLMAnswer(question) {
  const { [STORE_KEYS.ark]: ark } = await getStore([STORE_KEYS.ark]);
  if (!ark || !ark.apiKey || !ark.model) {
    return { ok: false, error: "方舟未配置" };
  }
  const messages = CHPrompt.buildAnswerPrompt(question);
  const { content } = await CHArk.arkChatWithRetry({
    apiKey: ark.apiKey,
    model: ark.model,
    baseURL: ark.baseURL || CHArk.ARK_DEFAULT_BASE,
    temperature: ark.temperature ?? 0.1,
    timeoutMs: (ark.timeoutMs ?? 30) * 1000,
    messages,
  }, ark.retry ?? 2);
  const answers = CHPrompt.parseAnswer(question.type, content);
  return { ok: true, answers, raw: content };
}

/* ===== 凭据 ===== */
async function handleGetCredentials() {
  const { [STORE_KEYS.cred]: c } = await getStore([STORE_KEYS.cred]);
  if (!c || (!c.username && !c.password)) {
    return { ok: true, username: "", password: "", autoRelogin: false, configured: false };
  }
  const username = await CHCrypto.decryptText(c.username || "");
  const password = await CHCrypto.decryptText(c.password || "");
  // configured=true 但解密出空串 → 密文损坏/换环境后解不开，调用方据此提示重新保存
  return {
    ok: true, username, password, autoRelogin: !!c.autoRelogin,
    configured: true, decryptFailed: !username || !password,
  };
}

async function handleSaveCredentials({ username, password, autoRelogin }) {
  const enc = {
    username: await CHCrypto.encryptText(username || ""),
    password: await CHCrypto.encryptText(password || ""),
    autoRelogin: !!autoRelogin,
  };
  await setStore({ [STORE_KEYS.cred]: enc });
  return { ok: true };
}

/* ===== 方舟测试 ===== */
async function handleTestArk(cfg) {
  try {
    const { content } = await CHArk.arkChat({
      apiKey: cfg.apiKey,
      model: cfg.model,
      baseURL: cfg.baseURL || CHArk.ARK_DEFAULT_BASE,
      temperature: 0,
      timeoutMs: 15000,
      messages: [{ role: "user", content: "回复 OK 两个字母即可。" }],
    });
    return { ok: true, content };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}

/* ===== 统计 ===== */
async function handleStatInc(key) {
  const { [STORE_KEYS.stats]: s } = await getStore([STORE_KEYS.stats]);
  const stats = s || { videosDone: 0, questionsDone: 0 };
  stats[key] = (stats[key] || 0) + 1;
  await setStore({ [STORE_KEYS.stats]: stats });
}

/* ===== 答题历史 ===== */
async function handleAnswerLog(record) {
  const { [STORE_KEYS.history]: h } = await getStore([STORE_KEYS.history]);
  const arr = Array.isArray(h) ? h : [];
  arr.unshift(record);
  if (arr.length > 200) arr.length = 200;
  await setStore({ [STORE_KEYS.history]: arr });
}

/* ===== 对话流日志（用于浮窗 / popup 显示） ===== */
async function handleChatLog(entry) {
  if (!entry || !entry.text) return;
  const { [STORE_KEYS.chatLog]: h } = await getStore([STORE_KEYS.chatLog]);
  const arr = Array.isArray(h) ? h : [];
  const item = {
    ts: entry.ts || Date.now(),
    kind: entry.kind || "info", // toggle/event/answer/error/info
    text: String(entry.text).slice(0, 800),
  };
  arr.push(item);
  if (arr.length > 500) arr.splice(0, arr.length - 500);
  await setStore({ [STORE_KEYS.chatLog]: arr });
  broadcastChatUpdate(item);
}

async function handleGetChat() {
  const { [STORE_KEYS.chatLog]: h } = await getStore([STORE_KEYS.chatLog]);
  return { ok: true, items: Array.isArray(h) ? h : [] };
}

/** 广播给所有 chaoxing tab 的浮窗，让它增量刷新 */
function broadcastChatUpdate(item) {
  try {
    chrome.tabs.query({ url: ["*://*.chaoxing.com/*"] }, tabs => {
      for (const t of tabs) {
        try { chrome.tabs.sendMessage(t.id, { type: "CHAT_UPDATE", item }); } catch (e) {}
      }
    });
  } catch (e) {}
}

/* ===== 通知 ===== */
function notify(title, message) {
  try {
    chrome.notifications.create({
      type: "basic",
      iconUrl: "assets/icons/icon128.png",
      title, message,
    });
  } catch (e) { CHLogger.warn(e); }
}

/* ===== 监听登录页跳转：用户因过期被踢回 login → 通知 + 已配置则尝试自动 =====
 * 同时覆盖：passport2 通用登录页 与 继续教育门户自己的 /login（isLoginUrl 与 adapter.isLoginPage 保持同步） */
chrome.webNavigation.onCommitted.addListener(async (details) => {
  if (details.frameId !== 0) return;
  if (isLoginUrl(details.url)) {
    CHLogger.info("login page detected, may be session expired");
    const { [STORE_KEYS.cred]: c } = await getStore([STORE_KEYS.cred]);
    if (c && c.autoRelogin) {
      notify("网课助手", "检测到登录已过期，正在尝试自动登录…");
    } else {
      notify("网课助手", "检测到登录已过期，请手动登录。");
    }
    return;
  }
  // 自动重登提交后的回跳：10 秒后若仍未回到学习页，则带回到课程列表继续托管
  const st = await loadCrossState();
  st.autoLogin = st.autoLogin || {};
  const armed = st.autoLogin[details.tabId];
  if (armed && Date.now() - armed < 120 * 1000 && /chaoxing\.com/i.test(details.url)) {
    delete st.autoLogin[details.tabId];
    await saveCrossState(st);
    setTimeout(async () => {
      try {
        const tab = await chrome.tabs.get(details.tabId);
        if (!tab || !tab.url || isLoginUrl(tab.url) || /\/mycourse\/studentstudy/i.test(tab.url)) return;
        const { [STORE_KEYS.enabled]: enabled } = await getStore([STORE_KEYS.enabled]);
        if (!enabled) return;
        await goCourseList(details.tabId, "🔑 重新登录成功，回到课程列表继续托管…", { preferSpace: true });
      } catch (e) {}
    }, 10 * 1000);
  }
});

/* ===== 首次安装默认值 ===== */
chrome.runtime.onInstalled.addListener(async () => {
  const cur = await getStore(Object.values(STORE_KEYS));
  const patch = {};
  if (cur[STORE_KEYS.enabled] === undefined) patch[STORE_KEYS.enabled] = false;
  if (!cur[STORE_KEYS.stats]) patch[STORE_KEYS.stats] = { videosDone: 0, questionsDone: 0 };
  if (cur[STORE_KEYS.autoSubmit] === undefined) patch[STORE_KEYS.autoSubmit] = true;
  if (cur[STORE_KEYS.autoNextCourse] === undefined) patch[STORE_KEYS.autoNextCourse] = true;
  if (!cur[STORE_KEYS.ark]) patch[STORE_KEYS.ark] = {
    apiKey: "", model: "", baseURL: CHArk.ARK_DEFAULT_BASE,
    temperature: 0.1, timeoutMs: 30, retry: 2,
  };
  if (Object.keys(patch).length) await setStore(patch);
});

/* ===== 心跳闹钟 =====
 * 注意：顶层每次 create 同名 alarm 都会重置倒计时，而 MV3 的 SW 每次被事件唤醒
 * 都会重新执行本文件 —— 必须"不存在才创建"，否则闹钟永远凑不够间隔。 */
for (const [name, minutes] of [["session-check", 5], ["health-check", 10]]) {
  chrome.alarms.get(name).then(existing => {
    if (!existing) chrome.alarms.create(name, { periodInMinutes: minutes });
  }).catch(() => {});
}
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === "health-check") {
    await runHealthCheck();
    return;
  }
  if (alarm.name !== "session-check") return;
  try {
    const cookies = await chrome.cookies.getAll({ domain: "chaoxing.com" }).catch(() => []);
    const hasUid = cookies.some(c => c.name === "_uid" || c.name === "UID");
    if (!hasUid) {
      CHLogger.info("session may be lost (no uid cookie)");
    }
  } catch (e) {}
});

async function handleOpenLastCourse() {
  const { [STORE_KEYS.lastCourseTab]: tid } = await getStore([STORE_KEYS.lastCourseTab]);
  if (tid) {
    try { await chrome.tabs.update(tid, { active: true }); return { ok: true }; } catch (e) {}
  }
  // 优先打开记住的课程列表页，其次个人空间，最后退回门户首页
  const { [STORE_KEYS.courseList]: listUrl, [STORE_KEYS.courseSpace]: spaceUrl } =
    await getStore([STORE_KEYS.courseList, STORE_KEYS.courseSpace]);
  chrome.tabs.create({ url: listUrl || spaceUrl || "https://hnnydx.jxjy.chaoxing.com/" });
  return { ok: true };
}
