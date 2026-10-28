/* 登录页面自动填表
 * 覆盖两类登录页：
 *   1) passport2.chaoxing.com/login —— 超星通用登录
 *   2) 继续教育门户自己的 /login（如 hnnydx.jxjy.chaoxing.com/login）—— 会话过期时整站跳到这里
 * 自动填账号密码并点击登录；出现验证码时通知人工。
 * 提交后向 background 发 AUTO_LOGIN_SUBMITTED，用于"重登成功后自动回到课程列表继续托管"。
 */
(function () {
  const log = window.CHLogger || console;
  const Adapter = window.CHAdapter;

  if (!Adapter.isLoginPage()) return;
  log.info("detected login page", location.href);

  let tried = 0;
  const MAX = 3;
  let notifiedCaptcha = false;
  let notifiedSkip = false;

  function safeSend(msg) {
    try { return chrome.runtime.sendMessage(msg).catch(() => {}); } catch (e) {}
  }

  function notifyOnce(message) {
    if (notifiedSkip) return;
    notifiedSkip = true;
    safeSend({ type: "NOTIFY", title: "网课助手", message });
  }

  function fillInput(el, value) {
    el.focus();
    el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  async function getCredential() {
    let resp;
    try {
      resp = await chrome.runtime.sendMessage({ type: "GET_CREDENTIALS" });
    } catch (e) {
      log.warn("get credentials failed（扩展可能刚重载，请刷新本页）", e?.message || e);
      return null;
    }
    if (!resp?.ok) {
      log.warn("get credentials failed:", resp?.error);
      return null;
    }
    if (!resp.configured) {
      log.warn("no credentials saved, skip auto login —— 请到扩展「设置」保存账号密码并勾选「启用登录过期自动重登」");
      notifyOnce("未配置账号密码，无法自动重登。请点击扩展图标 → ⚙ 设置，保存账号并开启自动重登。");
      return null;
    }
    if (!resp.autoRelogin) {
      log.info("auto relogin disabled（设置页里未勾选自动重登）");
      return null;
    }
    if (!resp.username || !resp.password) {
      log.warn("credentials decrypt failed —— 请到扩展「设置」重新保存一次账号密码");
      notifyOnce("已保存的账号密码解密失败，请到扩展「设置」重新保存一次账号。");
      return null;
    }
    return resp;
  }

  /* ===== 门户登录页（/login） ===== */
  async function tryPortalLogin() {
    if (tried >= MAX) return;
    tried++;

    const cred = await getCredential();
    if (!cred) return;

    const form = Adapter.findPortalLoginForm();
    if (!form || !form.phone || !form.pwd) {
      log.warn("portal login form not found, retrying", tried);
      setTimeout(tryPortalLogin, 1500);
      return;
    }

    fillInput(form.phone, cred.username);
    fillInput(form.pwd, cred.password);
    await new Promise(r => setTimeout(r, 600 + Math.random() * 600));

    if (form.btn) {
      log.info("click portal login button", form.kind);
      form.btn.click();
    }
    // 门户登录通常带滑块/短信验证码，无法全自动 —— 通知人工兜底
    if (!notifiedCaptcha) {
      notifiedCaptcha = true;
      safeSend({
        type: "NOTIFY",
        title: "网课助手",
        message: "登录已超时，已自动填写并提交登录。若出现滑块/短信验证码，请手动完成。",
      });
    }
    safeSend({ type: "AUTO_LOGIN_SUBMITTED", href: location.href });
  }

  /* ===== 超星通用登录页（passport2） ===== */
  async function tryAutoLogin() {
    if (tried >= MAX) return;
    tried++;

    const cred = await getCredential();
    if (!cred) return;

    // 切换到账号密码登录 tab（如果是手机验证码登录默认）
    const accountTab = Array.from(document.querySelectorAll("a,div,span,li,button"))
      .find(el => /密码登录|账号登录/.test((el.textContent || "").trim()));
    if (accountTab) {
      try { accountTab.click(); } catch (e) {}
      await new Promise(r => setTimeout(r, 400));
    }

    const { phone, pwd, btn } = Adapter.findLoginForm();
    if (!phone || !pwd) {
      log.warn("login form not found, retrying", tried);
      setTimeout(tryAutoLogin, 1500);
      return;
    }

    fillInput(phone, cred.username);
    fillInput(pwd, cred.password);

    // 勾选"记住我"
    const remember = document.querySelector("#rememberName, input[name=rememberName]");
    if (remember && !remember.checked) {
      try { remember.click(); } catch (e) {}
    }

    await new Promise(r => setTimeout(r, 600 + Math.random() * 600));

    // 检查验证码
    const captchaImg = document.querySelector("#numVerCode, img[src*='code'], img[src*='captcha']");
    const captchaInput = document.querySelector("#numcode, input[name=numcode]");
    if (captchaImg && captchaInput && captchaInput.offsetParent !== null) {
      log.warn("captcha detected, notify user");
      if (!notifiedCaptcha) {
        notifiedCaptcha = true;
        safeSend({
          type: "NOTIFY",
          title: "网课助手 - 需要验证码",
          message: "登录页出现验证码，请手动输入后点击登录。",
        });
      }
      return;
    }

    if (btn) {
      log.info("click login button");
      btn.click();
      safeSend({ type: "AUTO_LOGIN_SUBMITTED", href: location.href });
    }
  }

  const tryLogin = Adapter.isPortalLoginPage() ? tryPortalLogin : tryAutoLogin;

  // 延时启动，等待页面 JS 初始化
  setTimeout(tryLogin, 1200);

  // 健康检查发现"停在登录页"时的重试入口
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "RETRY_AUTO_LOGIN") {
      log.info("retry auto login (health check)");
      tried = 0;
      setTimeout(tryLogin, 500);
    }
  });
})();
