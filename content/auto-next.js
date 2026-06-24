/* 自动切换下一节
 * - 由 background 在 VIDEO_ENDED 后向 tab 所有 frame 广播 GO_NEXT
 * - 只有外层 TOP frame（/mycourse/studentstudy）拥有"下一节"按钮，所以只在该 frame 真正执行
 * - 其他 frame 收到消息后静默忽略（避免重复点击/误报通知）
 */
(function () {
  const log = window.CHLogger || console;
  const Adapter = window.CHAdapter;

  let switching = false;

  function isTopCoursePage() {
    return /\/mycourse\/studentstudy/i.test(location.href);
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
        chrome.runtime.sendMessage({ type: "STAT_INC", key: "videosDone" });
        return true;
      }

      // 否则点击目录的下一个节点
      const next = Adapter.findNextChapterEl();
      if (next) {
        log.info("[CH] click next catalog item");
        next.click();
        chrome.runtime.sendMessage({ type: "STAT_INC", key: "videosDone" });
        return true;
      }

      log.warn("[CH] no next item found, course may be finished");
      chrome.runtime.sendMessage({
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
