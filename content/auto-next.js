/* 自动切换下一节
 * 接收来自 background 的 GO_NEXT 命令（或 VIDEO_ENDED 后自身决策）
 */
(function () {
  const log = window.CHLogger || console;
  const Adapter = window.CHAdapter;

  let switching = false;

  async function humanDelay(min = 800, max = 2200) {
    await new Promise(r => setTimeout(r, min + Math.random() * (max - min)));
  }

  async function goNext() {
    if (switching) return;
    switching = true;
    try {
      log.info("trying to go next");
      await humanDelay();

      // 优先点击显式"下一节"按钮
      const explicit = Adapter.findExplicitNextButton();
      if (explicit) {
        log.info("click explicit next button");
        explicit.click();
        return true;
      }

      // 否则点击目录的下一个节点
      const next = Adapter.findNextChapterEl();
      if (next) {
        log.info("click next catalog item");
        next.click();
        // 通知统计
        chrome.runtime.sendMessage({ type: "STAT_INC", key: "videosDone" });
        return true;
      }

      log.warn("no next item found, course may be finished");
      chrome.runtime.sendMessage({ type: "NOTIFY", title: "网课助手", message: "未找到下一节，课程可能已完成" });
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
