/* 视频播放监控（适配超星三层 iframe 结构）
 *
 * 页面层级：
 *   [TOP] mooc1.chaoxing.com/mycourse/studentstudy
 *      └─ [CARDS] mooc1.chaoxing.com/mooc-ans/knowledge/cards   ← "任务点已完成"提示在这里
 *           └─ [VIDEO] mooc1.chaoxing.com/ananas/modules/video/ ← <video> 元素在这里
 *
 * 由于 content_scripts.all_frames=true，本脚本会在三层都执行。
 * 每层只做自己擅长的事：
 *   - VIDEO frame：监听 video.ended / 时间轮询
 *   - CARDS frame：轮询 .ans-job-finished / aria-label="任务点已完成"
 *   - TOP   frame：什么也不做（由 auto-next.js 负责点击下一节）
 *
 * 命中后通过 chrome.runtime.sendMessage 通知 background，
 * 由 background 用 tabs.sendMessage 给 TOP frame 发 GO_NEXT。
 */
(function () {
  const log = window.CHLogger || console;
  const Adapter = window.CHAdapter;

  let currentVideo = null;
  let monitoring = false;
  let endedFired = false;
  let pollTimer = null;
  let taskDoneTimer = null;
  let observer = null;

  function attachToVideo(video) {
    if (!video || currentVideo === video) return;
    detachVideo();
    currentVideo = video;
    endedFired = false;

    log.info("[CH] attach to video", video.src || "(no src)");

    // 防止页面切到后台时被暂停（仅在托管开启时）
    chrome.storage.local.get(["enabled"], ({ enabled }) => {
      if (!enabled) return;
      try {
        video.muted = false;
        const p = video.play();
        if (p?.catch) p.catch(() => {});
      } catch (e) {}
    });

    video.addEventListener("ended", onEnded);
    video.addEventListener("pause", onPause);
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(pollCheck, 2000);
  }

  function detachVideo() {
    if (currentVideo) {
      currentVideo.removeEventListener("ended", onEnded);
      currentVideo.removeEventListener("pause", onPause);
    }
    if (pollTimer) clearInterval(pollTimer);
    currentVideo = null;
    pollTimer = null;
  }

  function onEnded() {
    if (endedFired) return;
    endedFired = true;
    log.info("[CH] video ended (event)");
    notifyEnded("video.ended");
  }

  function onPause() {
    chrome.storage.local.get(["enabled"], ({ enabled }) => {
      if (!enabled || !currentVideo) return;
      if (currentVideo.ended) return;
      setTimeout(() => {
        try { currentVideo.play().catch(() => {}); } catch (e) {}
      }, 500 + Math.random() * 800);
    });
  }

  function pollCheck() {
    if (!currentVideo || endedFired) return;
    const { currentTime, duration } = currentVideo;
    if (duration && currentTime && duration - currentTime <= 0.8) {
      log.info("[CH] video near end via poll", { currentTime, duration });
      onEnded();
    }
  }

  /* ===== CARDS 层：检测"任务点已完成" ===== */
  let cardsDoneFired = false;
  function checkTaskDone() {
    if (cardsDoneFired) return;
    try {
      if (Adapter.isTaskDone()) {
        cardsDoneFired = true;
        log.info("[CH] task point completed detected in cards frame");
        notifyEnded("task-done");
      }
    } catch (e) {}
  }

  function notifyEnded(reason) {
    try {
      chrome.runtime.sendMessage({
        type: "VIDEO_ENDED",
        reason,
        href: location.href,
      });
    } catch (e) { log.warn("[CH] sendMessage VIDEO_ENDED failed", e); }
  }

  function scan() {
    const v = Adapter.findVideo();
    if (v) attachToVideo(v);
  }

  function startMonitor() {
    if (monitoring) return;
    monitoring = true;

    const isVideo = Adapter.isVideoFrame();
    const isCards = Adapter.isCardsFrame();

    log.info("[CH] startMonitor", { isVideo, isCards, href: location.href });

    if (isVideo) {
      // VIDEO frame：监视 <video>
      scan();
      observer = new MutationObserver(() => scan());
      observer.observe(document.documentElement, { childList: true, subtree: true });
    } else if (isCards) {
      // CARDS frame：轮询任务点完成提示
      taskDoneTimer = setInterval(checkTaskDone, 1500);
      checkTaskDone();
      // 同时用 MutationObserver 即时检测 class 变化
      observer = new MutationObserver(() => checkTaskDone());
      observer.observe(document.documentElement, {
        childList: true, subtree: true, attributes: true,
        attributeFilter: ["class", "aria-label"],
      });
    } else {
      // 兜底：如果当前 frame 既不是 video 也不是 cards，
      // 但又确实存在 <video>（其他超星页面），也按 video 处理
      const v = Adapter.findVideo();
      if (v) {
        scan();
        observer = new MutationObserver(() => scan());
        observer.observe(document.documentElement, { childList: true, subtree: true });
      }
      // 否则什么都不做（TOP frame 由 auto-next 处理）
    }

    // 伪造前台（仅 VIDEO frame 需要，但放这里也无害）
    try {
      Object.defineProperty(document, "hidden", { value: false, configurable: true });
      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    } catch (e) {}
    window.addEventListener("visibilitychange", e => e.stopImmediatePropagation(), true);
  }

  function stopMonitor() {
    monitoring = false;
    detachVideo();
    if (taskDoneTimer) clearInterval(taskDoneTimer);
    taskDoneTimer = null;
    if (observer) observer.disconnect();
    observer = null;
  }

  /* ===== 启动 ===== */
  chrome.storage.local.get(["enabled"], ({ enabled }) => {
    if (enabled) startMonitor();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.enabled) return;
    if (changes.enabled.newValue) startMonitor();
    else stopMonitor();
  });

  chrome.runtime.onMessage.addListener((msg, sender, sendResp) => {
    if (msg?.type === "PING_VIDEO") {
      sendResp({ hasVideo: !!currentVideo, ended: endedFired || cardsDoneFired });
    }
  });
})();
