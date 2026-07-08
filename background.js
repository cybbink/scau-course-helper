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
};

/* ===== 通用读写：优先 local，同时 sync 备份（卸载重装后自动恢复） ===== */
const SYNC_STORE_KEYS = [
  STORE_KEYS.cred,
  STORE_KEYS.ark,
  STORE_KEYS.autoSubmit,
  STORE_KEYS.stats,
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
  if (!c) return { ok: true, username: "", password: "", autoRelogin: false };
  const username = await CHCrypto.decryptText(c.username || "");
  const password = await CHCrypto.decryptText(c.password || "");
  return { ok: true, username, password, autoRelogin: !!c.autoRelogin };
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

/* ===== 监听登录页跳转：用户因过期被踢回 login → 通知 + 已配置则尝试自动 ===== */
chrome.webNavigation.onCommitted.addListener(async (details) => {
  if (details.frameId !== 0) return;
  if (!/passport2?\.chaoxing\.com\/login/.test(details.url)) return;
  CHLogger.info("login page detected, may be session expired");
  const { [STORE_KEYS.cred]: c } = await getStore([STORE_KEYS.cred]);
  if (c && c.autoRelogin) {
    notify("网课助手", "检测到登录已过期，正在尝试自动登录…");
  } else {
    notify("网课助手", "检测到登录已过期，请手动登录。");
  }
});

/* ===== 首次安装默认值 ===== */
chrome.runtime.onInstalled.addListener(async () => {
  const cur = await getStore(Object.values(STORE_KEYS));
  const patch = {};
  if (cur[STORE_KEYS.enabled] === undefined) patch[STORE_KEYS.enabled] = false;
  if (!cur[STORE_KEYS.stats]) patch[STORE_KEYS.stats] = { videosDone: 0, questionsDone: 0 };
  if (cur[STORE_KEYS.autoSubmit] === undefined) patch[STORE_KEYS.autoSubmit] = true;
  if (!cur[STORE_KEYS.ark]) patch[STORE_KEYS.ark] = {
    apiKey: "", model: "", baseURL: CHArk.ARK_DEFAULT_BASE,
    temperature: 0.1, timeoutMs: 30, retry: 2,
  };
  if (Object.keys(patch).length) await setStore(patch);
});

/* ===== 心跳：每 5 分钟检查所有 chaoxing tab 是否仍登录（简单方式：检查 cookie） ===== */
chrome.alarms.create("session-check", { periodInMinutes: 5 });
chrome.alarms.onAlarm.addListener(async (alarm) => {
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
  chrome.tabs.create({ url: "https://hnnydx.jxjy.chaoxing.com/" });
  return { ok: true };
}
