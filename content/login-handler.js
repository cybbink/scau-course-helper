/* 登录页面自动填表
 * 在 passport2.chaoxing.com/login 页面注入，自动填账号密码并点击登录。
 */
(function () {
  const log = window.CHLogger || console;
  const Adapter = window.CHAdapter;

  if (!Adapter.isLoginPage()) return;
  log.info("detected login page");

  let tried = 0;
  const MAX = 3;

  async function tryAutoLogin() {
    if (tried >= MAX) return;
    tried++;

    const resp = await chrome.runtime.sendMessage({ type: "GET_CREDENTIALS" });
    if (!resp?.ok || !resp.username || !resp.password) {
      log.warn("no credentials saved, skip auto login");
      return;
    }
    if (!resp.autoRelogin) {
      log.info("auto relogin disabled");
      return;
    }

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

    fillInput(phone, resp.username);
    fillInput(pwd, resp.password);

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
      chrome.runtime.sendMessage({
        type: "NOTIFY",
        title: "网课助手 - 需要验证码",
        message: "登录页出现验证码，请手动输入后点击登录。",
      });
      return;
    }

    if (btn) {
      log.info("click login button");
      btn.click();
    }
  }

  function fillInput(el, value) {
    el.focus();
    el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  // 延时启动，等待页面 JS 初始化
  setTimeout(tryAutoLogin, 1200);
})();
