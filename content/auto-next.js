/* 自动切换下一节
 * - 由 background 在 VIDEO_ENDED 后向 tab 所有 frame 广播 GO_NEXT
 * - 只有外层 TOP frame（/mycourse/studentstudy）拥有"下一节"按钮，所以只在该 frame 真正执行
 * - 其他 frame 收到消息后静默忽略（避免重复点击/误报通知）
 * - v0.3：整门课的最后一个任务点完成后，不再空点「下一节」，而是上报 COURSE_FINISHED，
 *   由 background 返回课程列表并挑选下一门未完成课程
 */
(function () {
  const log = window.CHLogger || console;
  const Adapter = window.CHAdapter;

  let switching = false;
  /* 本页面内已确认完成的章节 id。目录上的完成标记（.icon_Completed/.jobUnfinishCount）
   * 是进入页面时服务端渲染的，站内切章后不会刷新，用它兜底避免误判。 */
  const sessionDoneChapters = new Set();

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

  /* ===== 整门课程是否已经没有任何待完成任务点（仅学习页有意义） ===== */

  /** 当前章节的任务点是否全部完成（实时，读同源 cards iframe）。null = 无法判断 */
  function allJobsDoneNow() {
    const icons = Adapter.findCardJobIcons ? Adapter.findCardJobIcons() : null;
    if (!icons || !icons.length) return null; // 本章节没有任务点
    return icons.every(i => i.parentElement && i.parentElement.classList.contains("ans-job-finished"));
  }

  /** 学习页右侧目录的章节（叶子）节点 */
  function catalogLeafItems() {
    return Array.from(document.querySelectorAll("#coursetree .posCatalog_select"))
      .filter(el => /^cur/.test(el.id));
  }

  /** 某章节是否还有待完成任务点（当前章节除外，它的实时状态由 allJobsDoneNow 负责） */
  function isChapterUnfinished(el) {
    if (el.classList.contains("posCatalog_active")) return false;
    if (el.querySelector(".icon_Completed")) return false;
    const id = el.id.replace(/^cur/, "");
    if (sessionDoneChapters.has(id)) return false;
    const v = el.querySelector(".jobUnfinishCount");
    return !!v && (parseInt(v.value, 10) || 0) > 0;
  }

  function firstUnfinishedChapterEl() {
    return catalogLeafItems().find(isChapterUnfinished) || null;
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

      /* ★ 新增：整门课学完的判定。
       * 必须同时满足：① 本章节所有任务点实时已完成（cards iframe）
       *              ② 目录里其他章节也没有待完成任务点（目录必须解析得到，防误判）
       * 否则继续走原有的"下一节"逻辑。 */
      if (Adapter.isStudyPage && Adapter.isStudyPage()) {
        const curId = Adapter.getStudyChapterId();
        const done = allJobsDoneNow();
        const leaves = catalogLeafItems();
        if (done === true && curId) sessionDoneChapters.add(curId);

        if (done === true && curId && leaves.length && !firstUnfinishedChapterEl()) {
          log.info("[CH] course finished, report to background");
          safeSend({ type: "COURSE_FINISHED", chapterId: curId });
          safeSend({ type: "CHAT_LOG", entry: { kind: "event", text: "🎓 本课程任务点已全部完成" } });
          return true;
        }
      }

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
        Adapter.clickCatalogItem ? Adapter.clickCatalogItem(next) : next.click();
        safeSend({ type: "STAT_INC", key: "videosDone" });
        safeSend({ type: "CHAT_LOG", entry: { kind: "event", text: "▶ 已点击目录中的下一节" } });
        setTimeout(() => {
          safeSend({ type: "BROADCAST_NEXT_LOADED" });
        }, 1500);
        return true;
      }

      // ★ 新增兜底：「下一节」没了但目录里仍有未完成章节（例如手动跳到最后章节）
      const jump = (Adapter.isStudyPage && Adapter.isStudyPage()) ? firstUnfinishedChapterEl() : null;
      if (jump) {
        log.info("[CH] no next button, jump to first unfinished chapter", jump.id);
        Adapter.clickCatalogItem ? Adapter.clickCatalogItem(jump) : jump.click();
        safeSend({ type: "CHAT_LOG", entry: { kind: "event", text: "↪ 跳转到目录中未完成的章节" } });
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

  /* ===== 健康检查上报（仅学习页 frame） =====
   * 让 background 每 10 分钟能判断：视频是否卡住 / 本节是否完成 / 整门课是否学完 */
  function reportHealth() {
    try {
      const leaves = catalogLeafItems();
      const curId = Adapter.getStudyChapterId ? Adapter.getStudyChapterId() : null;
      const curDone = allJobsDoneNow(); // true / false / null(未知)
      const unfinishedElsewhere = leaves.filter(isChapterUnfinished).length;
      chrome.runtime.sendMessage({
        type: "HEALTH_REPORT",
        role: "study",
        href: location.href,
        chapterId: curId,
        hasCatalog: leaves.length > 0,
        currentChapterDone: curDone,
        unfinishedElsewhere,
        courseFinished: curDone === true && leaves.length > 0 && unfinishedElsewhere === 0,
      }).catch(() => {});
    } catch (e) {}
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResp) => {
    if (msg?.type === "GO_NEXT") {
      goNext().then(ok => sendResp({ ok }));
      return true;
    }
    if (msg?.type === "HEALTH_CHECK_REQ" && Adapter.isStudyPage && Adapter.isStudyPage()) {
      reportHealth();
    }
  });
})();
