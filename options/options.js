const $ = sel => document.querySelector(sel);

/* 与 background.js 中保持一致的 sync 白名单 */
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
      if (Object.keys(result).length) {
        chrome.storage.local.set(result).catch(() => {});
      }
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

function setStatus(el, msg, type) {
  el.textContent = msg;
  el.className = "status " + (type || "");
  if (msg) setTimeout(() => { el.textContent = ""; el.className = "status"; }, 3000);
}

/* ========== 账号 ========== */
async function loadCredentials() {
  const resp = await chrome.runtime.sendMessage({ type: "GET_CREDENTIALS" });
  if (resp?.ok) {
    $("#username").value = resp.username || "";
    $("#password").value = resp.password || "";
    $("#autoRelogin").checked = !!resp.autoRelogin;
  }
}

$("#saveCredBtn").addEventListener("click", async () => {
  const payload = {
    username: $("#username").value.trim(),
    password: $("#password").value,
    autoRelogin: $("#autoRelogin").checked,
  };
  const resp = await chrome.runtime.sendMessage({ type: "SAVE_CREDENTIALS", payload });
  setStatus($("#credStatus"), resp?.ok ? "已保存" : "失败：" + (resp?.error || ""), resp?.ok ? "ok" : "err");
});

$("#togglePwd").addEventListener("click", () => {
  const i = $("#password");
  if (i.type === "password") { i.type = "text"; $("#togglePwd").textContent = "隐藏"; }
  else { i.type = "password"; $("#togglePwd").textContent = "显示"; }
});

/* ========== 方舟 ========== */
async function loadArk() {
  const { arkConfig } = await getStore(["arkConfig"]);
  const c = arkConfig || {};
  $("#arkBaseURL").value = c.baseURL || "https://ark.cn-beijing.volces.com/api/v3";
  $("#arkApiKey").value = c.apiKey || "";
  $("#arkModel").value = c.model || "";
  $("#arkTemp").value = c.temperature ?? 0.1;
  $("#arkTimeout").value = c.timeoutMs ?? 30;
  $("#arkRetry").value = c.retry ?? 2;
}

function readArkForm() {
  return {
    baseURL: $("#arkBaseURL").value.trim(),
    apiKey: $("#arkApiKey").value.trim(),
    model: $("#arkModel").value.trim(),
    temperature: parseFloat($("#arkTemp").value) || 0.1,
    timeoutMs: parseInt($("#arkTimeout").value) || 30,
    retry: parseInt($("#arkRetry").value) || 2,
  };
}

$("#saveArkBtn").addEventListener("click", async () => {
  const cfg = readArkForm();
  await setStore({ arkConfig: cfg });
  setStatus($("#arkStatus"), "已保存", "ok");
});

$("#testArkBtn").addEventListener("click", async () => {
  const cfg = readArkForm();
  setStatus($("#arkStatus"), "测试中…");
  const resp = await chrome.runtime.sendMessage({ type: "TEST_ARK", payload: cfg });
  if (resp?.ok) setStatus($("#arkStatus"), "连接成功：" + (resp.content || "").slice(0, 40), "ok");
  else setStatus($("#arkStatus"), "失败：" + (resp?.error || ""), "err");
});

/* ========== 行为 ========== */
async function loadBehavior() {
  const { autoSubmit, autoNextCourse } = await getStore(["autoSubmit", "autoNextCourse"]);
  $("#autoSubmit").checked = autoSubmit !== false;
  $("#autoNextCourse").checked = autoNextCourse !== false;
}
$("#saveBehaviorBtn").addEventListener("click", async () => {
  await setStore({
    autoSubmit: $("#autoSubmit").checked,
    autoNextCourse: $("#autoNextCourse").checked,
  });
  setStatus($("#behaviorStatus"), "已保存", "ok");
});

/* ========== 配置备份 / 恢复 ========== */
const BACKUP_KEYS = ["credentials", "arkConfig", "autoSubmit", "stats"];

$("#exportBtn").addEventListener("click", async () => {
  try {
    const data = await getStore(BACKUP_KEYS);
    const payload = {
      _meta: {
        app: "scau-course-helper",
        version: 1,
        exportedAt: new Date().toISOString(),
      },
      data,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `scau-course-helper-config-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setStatus($("#backupStatus"), "已导出", "ok");
  } catch (e) {
    setStatus($("#backupStatus"), "失败：" + e.message, "err");
  }
});

$("#importBtn").addEventListener("click", () => {
  $("#importFile").click();
});

$("#importFile").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    const obj = JSON.parse(text);
    const data = obj?.data || obj;
    const patch = {};
    for (const k of BACKUP_KEYS) {
      if (data[k] !== undefined) patch[k] = data[k];
    }
    if (!Object.keys(patch).length) {
      setStatus($("#backupStatus"), "文件中没有可导入的配置", "err");
      return;
    }
    await setStore(patch);
    setStatus($("#backupStatus"), "已导入，正在刷新…", "ok");
    setTimeout(() => location.reload(), 800);
  } catch (err) {
    setStatus($("#backupStatus"), "导入失败：" + err.message, "err");
  } finally {
    e.target.value = "";
  }
});

/* ========== 答题历史 ========== */
async function loadHistory() {
  const { answerHistory } = await getStore(["answerHistory"]);
  const box = $("#historyBox");
  box.innerHTML = "";
  const arr = answerHistory || [];
  if (!arr.length) { box.innerHTML = "<div class='item'>暂无记录</div>"; return; }
  for (const r of arr) {
    const div = document.createElement("div");
    div.className = "item";
    const t = new Date(r.ts).toLocaleString();
    div.innerHTML = `<div class="meta">[${t}] ${typeLabel(r.type)}</div>` +
      `Q: ${escapeHTML(r.stem)}\nA: ${escapeHTML((r.answers || []).join(" / "))}`;
    box.appendChild(div);
  }
}
function typeLabel(t) {
  return { single: "单选", multi: "多选", judge: "判断", fill: "填空" }[t] || t;
}
function escapeHTML(s) {
  return String(s || "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
$("#refreshHistoryBtn").addEventListener("click", loadHistory);
$("#clearHistoryBtn").addEventListener("click", async () => {
  await setStore({ answerHistory: [] });
  loadHistory();
});

/* ========== 初始化 ========== */
(async function init() {
  await loadCredentials();
  await loadArk();
  await loadBehavior();
  await loadHistory();
})();
