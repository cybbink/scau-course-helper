/* 视频播放监控（适配超星三层 iframe 结构）
 *
 * 页面层级：
 *   [TOP] mooc1.chaoxing.com/mycourse/studentstudy
 *      └─ [CARDS] mooc1.chaoxing.com/mooc-ans/knowledge/cards   ← "任务点已完成"提示在这里
 *           └─ [VIDEO] mooc1.chaoxing.com/ananas/modules/video/ ← <video> 元素在这里
 *
 * 由于 content_scripts.all_frames=true，本脚本会在三层都执行。
 * 每层只做自己擅长的事：
 *   - VIDEO frame：监听 video.ended / 时间轮询 / 自动播放新视频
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
  let autoPlayTimer = null;
  let observer = null;

  /** 尝试让一个 video 播起来（用于切到下一节后的"自动开播"）
   *  默认不静音；只有被浏览器 autoplay 策略拦截时，才静音重试一次。 */
  function tryPlay(video, opts = {}) {
    if (!video) return;
    try {
      // 默认保持有声（不动 video.muted）
      const p = video.play();
      if (p && p.catch) {
        p.catch(err => {
          // 被浏览器拦截（NotAllowedError）→ 静音兜底再试一次
          const name = err && err.name;
          if (name === "NotAllowedError" || name === "AbortError") {
            try {
              video.muted = true;
              video.play().catch(() => {});
            } catch (e) {}
          }
        });
      }
    } catch (e) {}
  }

  function attachToVideo(video) {
    if (!video || currentVideo === video) return;
    const isNewVideo = currentVideo !== video;
    detachVideo();
    currentVideo = video;
    endedFired = false;

    log.info("[CH] attach to video", video.src || "(no src)");

    // 新视频出现 → 立即尝试播放（下一节进来时的关键）
    chrome.storage.local.get(["enabled"], ({ enabled }) => {
      if (!enabled) return;
      tryPlay(video);
      // 关键事件：metadata 加载完 / 可播放 / 重新载入 时都再尝试一次
      const replay = () => tryPlay(video);
      video.addEventListener("loadedmetadata", replay);
      video.addEventListener("canplay", replay);
      video.addEventListener("loadstart", replay);
      video.addEventListener("emptied", replay);
    });

    video.addEventListener("ended", onEnded);
    video.addEventListener("pause", onPause);
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(pollCheck, 2000);

    // 兜底：每 2s 检查一次是不是被暂停了
    if (autoPlayTimer) clearInterval(autoPlayTimer);
    autoPlayTimer = setInterval(() => {
      chrome.storage.local.get(["enabled"], ({ enabled }) => {
        if (!enabled || !currentVideo) return;
        if (currentVideo.ended || endedFired) return;
        if (currentVideo.paused) {
          log.debug("[CH] auto resume paused video");
          tryPlay(currentVideo);
        }
      });
    }, 2000);
  }

  function detachVideo() {
    if (currentVideo) {
      currentVideo.removeEventListener("ended", onEnded);
      currentVideo.removeEventListener("pause", onPause);
    }
    if (pollTimer) clearInterval(pollTimer);
    if (autoPlayTimer) clearInterval(autoPlayTimer);
    currentVideo = null;
    pollTimer = null;
    autoPlayTimer = null;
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
        try { tryPlay(currentVideo); } catch (e) {}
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

  /* ===== 检测"任务点已完成"（可能在任意 frame） =====
   * 不再用"只触发一次"的布尔标志，改成"冷却重试"：
   * 只要页面仍停在已完成的这一节，就每隔 TASK_DONE_RETRY_MS 重报一次。
   * 这样即使某次上报被 background 的防抖 / auto-next 的点击锁挡掉，
   * 也会自动再报，直到真正翻到下一节 —— 跳到"已看过"的节点也能继续连跳。 */
  const TASK_DONE_RETRY_MS = 4000;
  let lastTaskDoneNotify = 0;
  function checkTaskDone() {
    try {
      if (!Adapter.isTaskDone()) return;
      const now = Date.now();
      if (now - lastTaskDoneNotify < TASK_DONE_RETRY_MS) return; // 冷却中，避免刷屏
      lastTaskDoneNotify = now;
      log.info("[CH] task point completed detected");
      notifyEnded("task-done");
    } catch (e) {}
  }

  function notifyEnded(reason) {
    // sendMessage 返回 Promise；MV3 下 service worker 可能被回收，
    // 或扩展刚刚重载，导致 "Receiving end does not exist"。用 .catch 兜底，
    // 避免控制台刷 Uncaught (in promise) 红字。
    try {
      chrome.runtime.sendMessage({
        type: "VIDEO_ENDED",
        reason,
        href: location.href,
      }).catch(err => {
        log.debug("[CH] VIDEO_ENDED sendMessage failed (will retry)", err?.message);
      });
    } catch (e) { log.warn("[CH] sendMessage VIDEO_ENDED failed", e); }
  }

  function scan() {
    const v = Adapter.findVideo();
    if (v && v !== currentVideo) {
      // 新视频出现（切到下一节后）
      log.info("[CH] new video detected, reset state");
      lastTaskDoneNotify = 0;
      attachToVideo(v);
    } else if (v) {
      attachToVideo(v);
    }
  }

  function startMonitor() {
    if (monitoring) return;
    monitoring = true;

    const isVideo = Adapter.isVideoFrame();
    const isCards = Adapter.isCardsFrame();
    const hasVideo = !!Adapter.findVideo();

    log.info("[CH] startMonitor", { isVideo, isCards, hasVideo, href: location.href });

    // VIDEO 监视：URL 命中 video frame 或当前 frame 里确实有 <video>
    if (isVideo || hasVideo) {
      scan();
      observer = new MutationObserver(() => {
        scan();
        checkTaskDone();
      });
      observer.observe(document.documentElement, {
        childList: true, subtree: true, attributes: true,
        attributeFilter: ["class", "aria-label"],
      });
    } else {
      // 非 video frame：仅监听任务点完成提示的 DOM/属性变化
      observer = new MutationObserver(() => checkTaskDone());
      observer.observe(document.documentElement, {
        childList: true, subtree: true, attributes: true,
        attributeFilter: ["class", "aria-label"],
      });
    }

    // 任务点完成检测：不再依赖 frame URL（不同院校/继续教育门户的 iframe
    // 域名和路径可能与 mooc1.chaoxing.com 不同）。在所有 frame 里都轮询，
    // 命中 .ans-job-finished / aria-label="任务点已完成" 即视为该节完成。
    // querySelectorAll 开销极小，每 1.5s 一次可接受。
    taskDoneTimer = setInterval(checkTaskDone, 1500);
    checkTaskDone();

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
      sendResp({ hasVideo: !!currentVideo, ended: endedFired || lastTaskDoneNotify > 0 });
    }
    // 健康检查：上报本 frame 的视频播放状态（只有 ananas frame 会有 hasVideo=true）
    if (msg?.type === "HEALTH_CHECK_REQ") {
      const v = currentVideo;
      try {
        chrome.runtime.sendMessage({
          type: "HEALTH_REPORT",
          role: "video",
          hasVideo: !!v,
          playing: !!(v && !v.paused && !v.ended),
          ended: endedFired || !!(v && v.ended),
          currentTime: v ? Math.floor(v.currentTime || 0) : 0,
          duration: v ? Math.floor(v.duration || 0) : 0,
          taskDone: lastTaskDoneNotify > 0,
          href: location.href,
        }).catch(() => {});
      } catch (e) {}
    }
    // 进入下一节后 TOP frame 会广播 NEXT_LOADED，video frame 重置 ended 状态
    if (msg?.type === "NEXT_LOADED") {
      log.info("[CH] received NEXT_LOADED, reset ended state");
      endedFired = false;
      lastTaskDoneNotify = 0;
      const v = Adapter.findVideo();
      if (v) tryPlay(v);
    }
  });
})();
