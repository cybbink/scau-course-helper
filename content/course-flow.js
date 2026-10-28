/* 课程流程衔接：课程列表 → 课程首页目录 → 学习页（v0.3 新增）
 *
 * 背景：v0.2 只会在学习页里点"下一节"。一门课的最后一个视频播完后，
 *       超星的「下一节」按钮仍然可见但已无下一节，扩展会原地空转，
 *       永远不会回到课程列表挑选下一门课。
 *
 * 这里补齐两段（各 frame 只读自己这一层的 DOM，跨层协调走 background）：
 *   1) 课程列表 frame（hnnydx.jxjy.chaoxing.com/.../studyApp/studying）
 *      上报每门课的章节任务点进度 → background 选一门"进度未完成"的课并跳转
 *   2) 课程首页目录 frame（mooc2-ans.chaoxing.com/.../mycourse/studentcourse）
 *      上报各章节完成状态 → background 命令点击"没完成任务点"的章节
 * 学习页检测到整门课完成时会上报 COURSE_FINISHED（见 auto-next.js），
 * 由 background 统一调度：回课程列表 → 选课 → 进章节 → 正常看视频。
 */
(function () {
  const log = window.CHLogger || console;
  const Adapter = window.CHAdapter;
  if (!Adapter) return;

  let started = false;

  function safeSend(msg) {
    try { return chrome.runtime.sendMessage(msg).catch(() => {}); } catch (e) {}
  }

  /* ===== 课程列表页 ===== */
  function initCourseList() {
    let reported = false;
    function report() {
      if (reported) return true;
      const courses = Adapter.getCourseListItems();
      if (!courses.length) return false;
      reported = true;
      log.info("[CH] course list ready:", courses.length, "courses");
      safeSend({
        type: "COURSE_LIST_READY",
        pageUrl: location.href,
        referrer: document.referrer || "",
        courses: courses.map(c => ({
          id: c.id, title: c.title, done: c.done, total: c.total,
          percent: c.percent, enterUrl: c.enterUrl,
        })),
      });
      return true;
    }
    // 列表由服务端渲染，理论上首帧就有；轮询兜底
    if (!report()) {
      let n = 0;
      const t = setInterval(() => { if (report() || ++n > 20) clearInterval(t); }, 1000);
    }
  }

  /* ===== 课程首页目录（studentcourse frame） ===== */
  function initCourseCatalog() {
    let reported = false;
    function report() {
      if (reported) return true;
      const chapters = Adapter.getChapterItems();
      if (!chapters.length) return false;
      reported = true;
      const head = (document.querySelector(".chapter_head")?.textContent || "").replace(/\s+/g, " ").trim();
      log.info("[CH] course catalog ready:", chapters.length, "chapters,", head);
      safeSend({
        type: "COURSE_PAGE_READY",
        pageUrl: location.href,
        head,
        chapters: chapters.map(c => ({ id: c.id, title: c.title, done: c.done, pending: c.pending })),
      });
      return true;
    }
    let n = 0;
    const t = setInterval(() => { if (report() || ++n > 20) clearInterval(t); }, 1200);

    chrome.runtime.onMessage.addListener((msg, sender, sendResp) => {
      if (msg?.type === "PICK_CHAPTER") {
        const ok = Adapter.clickChapter(msg.chapterId);
        log.info("[CH] pick chapter", msg.chapterId, ok ? "ok" : "not found");
        sendResp({ ok });
        return true;
      }
    });
  }

  /* ===== 健康检查上报：让 background 知道这个 tab 停在课程列表还是课程目录 ===== */
  let myRole = null;

  function start() {
    if (started) return;
    if (Adapter.isCourseListPage()) { started = true; myRole = "course-list"; initCourseList(); }
    else if (Adapter.isCourseCatalogPage()) { started = true; myRole = "course-catalog"; initCourseCatalog(); }
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "HEALTH_CHECK_REQ" && myRole) {
      try {
        chrome.runtime.sendMessage({
          type: "HEALTH_REPORT",
          role: myRole,
          href: location.href,
        }).catch(() => {});
      } catch (e) {}
    }
  });

  chrome.storage.local.get(["enabled"], ({ enabled }) => { if (enabled) start(); });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.enabled) return;
    if (changes.enabled.newValue) start();
  });
})();
