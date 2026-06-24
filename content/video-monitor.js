/* 视频播放监控
 * - 监听 video.ended
 * - 兜底：定时轮询 currentTime / duration
 * - SPA 路由变化重新挂载
 */
(function () {
  const log = window.CHLogger || console;
  const Adapter = window.CHAdapter;

  let currentVideo = null;
  let monitoring = false;
  let endedFired = false;
  let pollTimer = null;
  let observer = null;

  function attachToVideo(video) {
    if (!video || currentVideo === video) return;
    detach();
    currentVideo = video;
    endedFired = false;

    log.info("attach to video", video);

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
    pollTimer = setInterval(pollCheck, 2000);
  }

  function detach() {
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
    log.info("video ended event");
    notifyEnded();
  }

  function onPause() {
    // 被动暂停（非用户主动）→ 尝试恢复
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
      log.info("video near end via poll");
      onEnded();
    }
  }

  function notifyEnded() {
    chrome.runtime.sendMessage({ type: "VIDEO_ENDED", href: location.href });
  }

  function scan() {
    const v = Adapter.findVideo();
    if (v) attachToVideo(v);
  }

  function startMonitor() {
    if (monitoring) return;
    monitoring = true;
    scan();
    observer = new MutationObserver(() => scan());
    observer.observe(document.documentElement, { childList: true, subtree: true });

    // 伪造前台
    try {
      Object.defineProperty(document, "hidden", { value: false, configurable: true });
      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    } catch (e) {}
    window.addEventListener("visibilitychange", e => e.stopImmediatePropagation(), true);
  }

  function stopMonitor() {
    monitoring = false;
    detach();
    if (observer) observer.disconnect();
    observer = null;
  }

  // 启动逻辑：根据托管开关
  chrome.storage.local.get(["enabled"], ({ enabled }) => {
    if (enabled) startMonitor();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.enabled) return;
    if (changes.enabled.newValue) startMonitor();
    else stopMonitor();
  });

  // 接收来自 background 的命令
  chrome.runtime.onMessage.addListener((msg, sender, sendResp) => {
    if (msg?.type === "PING_VIDEO") {
      sendResp({ hasVideo: !!currentVideo, ended: endedFired });
    }
  });
})();
