/* 自动切换下一节
 * - 由 background 在 VIDEO_ENDED 后向 tab 所有 frame 广播 GO_NEXT
 * - 只有外层 TOP frame（/mycourse/studentstudy）拥有"下一节"按钮，所以只在该 frame 真正执行
 * - 其他 frame 收到消息后静默忽略（避免重复点击/误报通知）
 */
(function () {
  const log = window.CHLogger || console;
  const Adapter = window.CHAdapter;

  let switching = false;

  function safeSend(msg) {
    try { chrome.runtime.sendMessage(msg).catch(() => {}); } catch (e) {}
  }

  function isTopCoursePage() {
    // 泛雅普通课 /mycourse/studentstudy；继续教育门户等路径可能不同，
    // 因此不再只认这一个 URL：只要当前 frame 里能找到"下一节"按钮或章节目录，
    // 就认为它是负责翻页的那一层 frame。
    if (/\/mycourse\/studentstudy/i.test(location.href)) return true;
    try {
      if (Adapter.findExplicitNextButton()) return true;
      if (Adapter.findCatalogItems().length > 0) return true;
    } catch (e) {}
    return false;
  }

  async function humanDelay(min = 800, max = 2200) {
    await new Promise(r => setTimeout(r, min + Math.random() * (max - min)));
  }

  async function goNext() {
    if (!isTopCoursePage()) {
      // 子 frame 没有"下一节"按钮，直接放弃
      return false;
    }
    if (switching) return false;
    switching = true;
    try {
      log.info("[CH] trying to go next");
      await humanDelay();

      // 优先点击显式"下一节"按钮（超星 #prevNextFocusNext）
      const explicit = Adapter.findExplicitNextButton();
      if (explicit) {
        log.info("[CH] click explicit next button", explicit.id || explicit.className);
        explicit.click();
        safeSend({ type: "STAT_INC", key: "videosDone" });
        safeSend({ type: "CHAT_LOG", entry: { kind: "event", text: "▶ 已点击下一节按钮" } });
        // 给所有 frame 广播：新视频要来了，重置 ended 状态、准备自动播放
        setTimeout(() => {
          safeSend({ type: "BROADCAST_NEXT_LOADED" });
        }, 1500);
        return true;
      }

      // 否则点击目录的下一个节点
      const next = Adapter.findNextChapterEl();
      if (next) {
        log.info("[CH] click next catalog item");
        next.click();
        safeSend({ type: "STAT_INC", key: "videosDone" });
        safeSend({ type: "CHAT_LOG", entry: { kind: "event", text: "▶ 已点击目录中的下一节" } });
        setTimeout(() => {
          safeSend({ type: "BROADCAST_NEXT_LOADED" });
        }, 1500);
        return true;
      }

      log.warn("[CH] no next item found, course may be finished");
      safeSend({
        type: "NOTIFY", title: "网课助手", message: "未找到下一节，课程可能已完成",
      });
      return false;
    } finally {
      setTimeout(() => { switching = false; }, 3000);
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResp) => {
    if (msg?.type === "GO_NEXT") {
      goNext().then(ok => sendResp({ ok }));
      return true;
    }
  });
})();
