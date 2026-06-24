const $ = (sel) => document.querySelector(sel);

/* 与 background.js 保持一致的 sync 白名单：本地缺失时从 sync 恢复 */
const SYNC_KEYS = ["credentials", "arkConfig", "autoSubmit", "stats"];

async function getStore(keys) {
  const result = await new Promise(res => chrome.storage.local.get(keys, res));
  const keyArr = Array.isArray(keys) ? keys : typeof keys === "string" ? [keys] : Object.keys(keys);
  const needRestore = keyArr.some(k => SYNC_KEYS.includes(k) && result[k] == null);
  if (needRestore) {
    try {
      const fromSync = await new Promise(res => chrome.storage.sync.get(keyArr, res));
      for (const k of keyArr) {
        if (fromSync[k] != null && result[k] == null) result[k] = fromSync[k];
      }
      if (Object.keys(result).length) chrome.storage.local.set(result).catch(() => {});
    } catch (e) { console.warn("sync restore failed", e); }
  }
  return result;
}

async function setStore(obj) {
  await new Promise(res => chrome.storage.local.set(obj, res));
  try {
    const toSync = {};
    for (const [k, v] of Object.entries(obj)) {
      if (SYNC_KEYS.includes(k)) toSync[k] = v;
    }
    if (Object.keys(toSync).length) {
      await new Promise(res => chrome.storage.sync.set(toSync, res));
    }
  } catch (e) { console.warn("sync backup failed", e); }
}

function maskAccount(u) {
  if (!u) return "未设置";
  if (u.length <= 4) return u[0] + "***";
  return u.slice(0, 3) + "****" + u.slice(-2);
}

async function refresh() {
  const { enabled, stats } = await getStore(["enabled", "stats"]);
  const dot = $("#statusDot");
  const btn = $("#toggleBtn");
  if (enabled) {
    dot.className = "dot on";
    btn.textContent = "暂停托管";
    btn.classList.add("running");
  } else {
    dot.className = "dot off";
    btn.textContent = "开始托管";
    btn.classList.remove("running");
  }
  $("#videosDone").textContent = stats?.videosDone ?? 0;
  $("#questionsDone").textContent = stats?.questionsDone ?? 0;

  // 登录态：用 cookie 判断
  try {
    const cookies = await chrome.cookies.getAll({ domain: "chaoxing.com" });
    const ok = cookies.some(c => /^_uid$|^UID$/i.test(c.name));
    $("#loginStatus").textContent = ok ? "✓ 已登录" : "✗ 未登录";
    $("#loginStatus").style.color = ok ? "#10b981" : "#ef4444";
  } catch (e) {
    $("#loginStatus").textContent = "未知";
  }

  // 账号脱敏显示
  const resp = await chrome.runtime.sendMessage({ type: "GET_CREDENTIALS" });
  $("#accountText").textContent = resp?.username ? maskAccount(resp.username) : "未设置";
}

$("#toggleBtn").addEventListener("click", async () => {
  const { enabled } = await getStore(["enabled"]);
  await setStore({ enabled: !enabled });
  refresh();
});

$("#openCourseBtn").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "OPEN_COURSE" });
});

$("#resetBtn").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "RESET_STATS" });
  refresh();
});

$("#optionsLink").addEventListener("click", (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});

refresh();
setInterval(refresh, 2000);
