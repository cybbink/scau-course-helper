/* 页面右侧悬浮图标 + 对话框面板
 * - 仅在 TOP frame（最外层）注入 UI，避免被其他 frame 重复绘制
 * - 使用 Shadow DOM 隔离样式，不受超星 CSS 影响
 * - 图标固定屏幕右侧中部，可拖动上下移动（位置存 localStorage）
 * - 点击图标 -> 切换对话框显示
 * - 对话框内容 = background.chatLog；监听 CHAT_UPDATE 增量刷新
 */
(function () {
  // 只在最外层窗口注入 UI
  if (window.top !== window.self) return;

  const POS_KEY = "ch_panel_top_pct";

  /* ====== 1. 构建 DOM ====== */
  const host = document.createElement("div");
  host.id = "__ch_panel_host__";
  host.style.cssText = "position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;";
  const root = host.attachShadow({ mode: "open" });

  root.innerHTML = [
    "<style>",
    ".fab{position:fixed;right:16px;width:44px;height:44px;border-radius:22px;background:#1a1a1a;color:#fff;display:flex;align-items:center;justify-content:center;cursor:pointer;user-select:none;box-shadow:0 4px 16px rgba(0,0,0,0.25);font-size:20px;font-family:-apple-system,'Segoe UI','PingFang SC',sans-serif;transition:transform .15s,box-shadow .15s;}",
    ".fab:hover{transform:scale(1.05);box-shadow:0 6px 20px rgba(0,0,0,0.3);}",
    ".fab .dot{position:absolute;top:4px;right:4px;width:9px;height:9px;border-radius:50%;background:#ccc;border:2px solid #1a1a1a;}",
    ".fab .dot.on{background:#10b981;}",
    ".panel{position:fixed;right:70px;width:340px;max-height:480px;min-height:200px;background:#fff;border-radius:10px;box-shadow:0 8px 32px rgba(0,0,0,0.18);display:none;flex-direction:column;font-family:-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;font-size:13px;color:#1a1a1a;overflow:hidden;border:1px solid #eee;}",
    ".panel.show{display:flex;}",
    ".head{display:flex;align-items:center;justify-content:space-between;padding:10px 14px;border-bottom:1px solid #eee;background:#fafafa;}",
    ".head .title{font-weight:600;font-size:14px;display:flex;align-items:center;gap:8px;}",
    ".head .badge{font-size:11px;color:#888;}",
    ".head .actions{display:flex;gap:8px;}",
    ".head button{background:none;border:none;color:#888;cursor:pointer;font-size:12px;padding:2px 6px;border-radius:4px;}",
    ".head button:hover{background:#f0f0f0;color:#1a1a1a;}",
    ".toolbar{display:flex;gap:8px;padding:8px 14px;border-bottom:1px solid #eee;}",
    ".toolbar button{flex:1;padding:8px 10px;font-size:12px;border:1px solid #ddd;background:#fff;color:#1a1a1a;border-radius:5px;cursor:pointer;}",
    ".toolbar button:hover{background:#f5f5f5;}",
    ".toolbar button.primary{background:#000;color:#fff;border-color:#000;}",
    ".toolbar button.primary.on{background:#fff;color:#000;border-color:#ddd;}",
    ".chat{flex:1;overflow-y:auto;padding:10px;background:#fafafa;display:flex;flex-direction:column;gap:6px;}",
    ".chat::-webkit-scrollbar{width:6px;}",
    ".chat::-webkit-scrollbar-thumb{background:#ddd;border-radius:3px;}",
    ".item{padding:6px 10px;border-radius:6px;background:#fff;border:1px solid #eee;line-height:1.5;word-break:break-all;white-space:pre-wrap;}",
    ".item .ts{color:#aaa;font-size:11px;margin-right:6px;}",
    ".item.toggle{border-left:3px solid #10b981;}",
    ".item.event{border-left:3px solid #3b82f6;}",
    ".item.question{border-left:3px solid #f59e0b;}",
    ".item.answer{border-left:3px solid #8b5cf6;}",
    ".item.error{border-left:3px solid #ef4444;}",
    ".empty{color:#aaa;text-align:center;padding:20px 0;}",
    ".footer{padding:6px 14px;font-size:11px;color:#aaa;text-align:center;border-top:1px solid #eee;}",
    "</style>",
    "<div id='fab' class='fab' title='网课助手'><span>📚</span><span id='dot' class='dot'></span></div>",
    "<div id='panel' class='panel'>",
    "  <div class='head'>",
    "    <div class='title'><span>网课助手</span><span id='badge' class='badge'>未托管</span></div>",
    "    <div class='actions'><button id='clearBtn'>清空</button><button id='closeBtn'>×</button></div>",
    "  </div>",
    "  <div class='toolbar'><button id='toggleBtn' class='primary'>开始托管</button><button id='optBtn'>设置</button></div>",
    "  <div id='chat' class='chat'><div class='empty'>暂无记录</div></div>",
    "  <div class='footer'>最多保留最近 500 条记录</div>",
    "</div>"
  ].join("");

  function append() {
    if (!document.body) { setTimeout(append, 100); return; }
    document.body.appendChild(host);
    init();
  }
  append();

  /* ====== 2. 交互 ====== */
  function $(s) { return root.querySelector(s); }

  function isContextValid() {
    try { return !!chrome.runtime.id; } catch (e) { return false; }
  }

  function ensureContext() {
    if (isContextValid()) return true;
    alert("扩展已重新加载，请刷新当前页面后再操作。");
    return false;
  }

  function fmtTime(ts) {
    const d = new Date(ts);
    const p = n => String(n).padStart(2, "0");
    return p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
  }

  function escapeHTML(s) {
    return String(s || "").replace(/[&<>"']/g, c =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function makeItem(it) {
    const div = document.createElement("div");
    div.className = "item " + (it.kind || "info");
    div.innerHTML = "<span class='ts'>" + fmtTime(it.ts) + "</span>" + escapeHTML(it.text);
    return div;
  }

  function init() {
    const fab = $("#fab");
    const panel = $("#panel");
    const chat = $("#chat");

    /* 位置：上下拖动 */
    const savedTop = parseFloat(localStorage.getItem(POS_KEY) || "45");
    applyTop(savedTop);

    function applyTop(pct) {
      pct = Math.max(5, Math.min(90, pct));
      fab.style.top = "calc(" + pct + "vh)";
      panel.style.top = "calc(" + pct + "vh - 40px)";
    }

    let dragging = false, dragMoved = false, startY = 0, startTop = 0;
    fab.addEventListener("mousedown", e => {
      dragging = true; dragMoved = false;
      startY = e.clientY;
      const rect = fab.getBoundingClientRect();
      startTop = rect.top;
      e.preventDefault();
    });
    document.addEventListener("mousemove", e => {
      if (!dragging) return;
      const dy = e.clientY - startY;
      if (Math.abs(dy) > 3) dragMoved = true;
      const newTopPx = startTop + dy;
      const pct = (newTopPx / window.innerHeight) * 100;
      applyTop(pct);
    });
    document.addEventListener("mouseup", () => {
      if (!dragging) return;
      dragging = false;
      if (dragMoved) {
        const rect = fab.getBoundingClientRect();
        const pct = (rect.top / window.innerHeight) * 100;
        localStorage.setItem(POS_KEY, String(pct));
      }
    });

    /* 点击 fab -> 切换 */
    fab.addEventListener("click", () => {
      if (dragMoved) return;
      panel.classList.toggle("show");
      if (panel.classList.contains("show")) loadAll();
    });

    $("#closeBtn").addEventListener("click", () => panel.classList.remove("show"));

    $("#clearBtn").addEventListener("click", async () => {
      if (!ensureContext()) return;
      try {
        await chrome.runtime.sendMessage({ type: "CLEAR_CHAT" });
      } catch (e) {}
      chat.innerHTML = "<div class='empty'>暂无记录</div>";
    });

    $("#toggleBtn").addEventListener("click", async () => {
      if (!ensureContext()) return;
      try {
        const { enabled } = await new Promise(res =>
          chrome.storage.local.get(["enabled"], res));
        const next = !enabled;
        await new Promise(res => chrome.storage.local.set({ enabled: next }, res));
        chrome.runtime.sendMessage({
          type: "CHAT_LOG",
          entry: { kind: "toggle", text: next ? "🟢 已开启托管" : "⏸ 已暂停托管" },
        }).catch(() => {});
      } catch (e) {
        alert("扩展连接已断开，请刷新页面后再试。");
      }
      refreshStatus();
    });

    $("#optBtn").addEventListener("click", () => {
      if (!ensureContext()) return;
      chrome.runtime.sendMessage({ type: "OPEN_OPTIONS_PAGE" }).catch(() => {});
    });

    async function refreshStatus() {
      try {
        const { enabled } = await new Promise(res =>
          chrome.storage.local.get(["enabled"], res));
        const dot = $("#dot");
        const btn = $("#toggleBtn");
        const badge = $("#badge");
        if (enabled) {
          dot.classList.add("on");
          btn.classList.add("on");
          btn.textContent = "暂停托管";
          badge.textContent = "● 托管中";
          badge.style.color = "#10b981";
        } else {
          dot.classList.remove("on");
          btn.classList.remove("on");
          btn.textContent = "开始托管";
          badge.textContent = "未托管";
          badge.style.color = "#888";
        }
      } catch (e) {
        // 扩展已重载，忽略
      }
    }

    async function loadAll() {
      try {
        const resp = await chrome.runtime.sendMessage({ type: "GET_CHAT" });
        const items = (resp && resp.items) || [];
        chat.innerHTML = "";
        if (!items.length) {
          chat.innerHTML = "<div class='empty'>暂无记录</div>";
          return;
        }
        for (const it of items) chat.appendChild(makeItem(it));
        chat.scrollTop = chat.scrollHeight;
      } catch (e) {
        // 扩展已重载，忽略
      }
    }

    /* 增量更新 */
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg && msg.type === "CHAT_UPDATE" && msg.item) {
        const empty = chat.querySelector(".empty");
        if (empty) empty.remove();
        chat.appendChild(makeItem(msg.item));
        chat.scrollTop = chat.scrollHeight;
      }
    });

    chrome.storage.onChanged.addListener((c, area) => {
      if (area === "local" && c.enabled) refreshStatus();
    });

    refreshStatus();
    loadAll();
  }
})();
