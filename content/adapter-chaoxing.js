/* 超星泛雅平台适配器 - 选择器集中管理
 * 由于超星 DOM 经常微调，全部选择器在此一处维护
 */
(function () {
  const Adapter = {
    name: "chaoxing",

    /* ====== 视频 ====== */
    findVideo() {
      // 当前 frame 内的 video 元素
      const v = document.querySelector("video");
      return v || null;
    },

    /* ====== 章节目录 / 下一节 ====== */
    findCatalogItems() {
      // 超星泛雅的章节项常见类名
      const sel = [
        ".posCatalog_select",
        ".chapterText",
        ".chapter_item",
        ".chapter-item",
        "li[catalogid]",
        "li[onclick*='getTeacherAjax']",
      ].join(",");
      return Array.from(document.querySelectorAll(sel));
    },

    findCurrentCatalogIndex(items) {
      const idx = items.findIndex(el =>
        el.classList.contains("posCatalog_active") ||
        el.classList.contains("active") ||
        el.classList.contains("on") ||
        el.getAttribute("aria-current") === "true"
      );
      return idx;
    },

    findNextChapterEl() {
      const items = this.findCatalogItems();
      if (!items.length) return null;
      const curIdx = this.findCurrentCatalogIndex(items);
      if (curIdx < 0) return null;
      // 新版目录（叶子节点 id 带 cur 前缀）要跳过"章标题"节点——点它无效；
      // 旧版目录（无 cur id）保持原有行为
      const hasLeafIds = items.some(el => /^cur/.test(el.id));
      for (let i = curIdx + 1; i < items.length; i++) {
        if (!hasLeafIds) return items[i];
        if (/^cur/.test(items[i].id)) return items[i];
      }
      return null;
    },

    /* 目录节点真正的 onclick 可能挂在内层（学习页挂在 .posCatalog_name 上），
     * 直接点外层容器不会触发，统一用这个方法点 */
    clickCatalogItem(el) {
      if (!el) return false;
      const t = el.querySelector(".posCatalog_name") || el.querySelector(".catalog_name") || el;
      t.click();
      return true;
    },

    findExplicitNextButton() {
      // 1) 超星泛雅"下一节"按钮（最稳定的入口，外层 mycourse/studentstudy 页面）
      const explicit = document.getElementById("prevNextFocusNext");
      if (explicit && this._isVisible(explicit)) return explicit;
      // 2) class 中含 nextChapter / prev_next next 的可见元素
      const byCls = Array.from(document.querySelectorAll(
        "a.nextChapter, div.prev_next.next, a.bluebtn02.nextbutton, [onclick*='PCount.next']"
      )).find(el => this._isVisible(el));
      if (byCls) return byCls;
      // 3) 兜底：文本为"下一节/下一集/下一课/下一章"的可见元素
      const candidates = Array.from(document.querySelectorAll("a,button,div,span"));
      return candidates.find(el =>
        /^(下一[节集课章])$/.test((el.textContent || "").trim()) && this._isVisible(el)
      ) || null;
    },

    _isVisible(el) {
      if (!el) return false;
      const s = window.getComputedStyle(el);
      if (s.display === "none" || s.visibility === "hidden" || s.opacity === "0") return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    },

    /* ====== 任务点已完成检测（适用于 mooc-ans/knowledge/cards 这一层 frame） ====== */
    findTaskDoneNodes() {
      // 视频任务点完成时，容器会被加上 ans-job-finished class
      // 子元素 .ans-job-icon[aria-label="任务点已完成"] 也是稳定信号
      const sel = [
        ".ans-attach-ct.ans-job-finished",
        ".videoContainer.ans-job-finished",
        ".ans-job-finished",
        ".ans-job-icon[aria-label='任务点已完成']",
        "[aria-label='任务点已完成']",
      ].join(",");
      return Array.from(document.querySelectorAll(sel));
    },

    isTaskDone() {
      return this.findTaskDoneNodes().length > 0;
    },

    isCardsFrame() {
      return /\/mooc-ans\/knowledge\/cards/i.test(location.href);
    },

    isVideoFrame() {
      return /\/ananas\/modules\/video\//i.test(location.href);
    },

    /* ====== 课程流程页面角色（v0.3 新增） ======
     * 继续教育门户完整学习链路（实测）：
     *   课程列表  hnnydx.jxjy.chaoxing.com/course-v2/studyApp/studying?s=..&space_token=..
     *       └ 点「进入学习」→ /course-v2/studyApp/setViewTime?xkid=<课程id>&istextbook=0&mooc_menu=1
     *   课程首页  mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu?courseid=..
     *       └ iframe#frame_content-zj → /mooc2-ans/mycourse/studentcourse?..（章节目录在这一层）
     *   学习页    mooc1.chaoxing.com/mycourse/studentstudy?chapterId=..
     *       └ iframe#iframe → /mooc-ans/knowledge/cards（任务点状态）
     *             └ iframe → /ananas/modules/video（<video>）
     * 由于 all_frames=true，各层内容脚本只读自己这一层的 DOM，跨层协调走 background。 */
    isCourseListPage() {
      return /\/studyApp\/studying/i.test(location.href);
    },

    isCourseCatalogPage() {
      return /\/mycourse\/studentcourse/i.test(location.href);
    },

    isStudyPage() {
      return /\/mycourse\/studentstudy/i.test(location.href);
    },

    /* 课程列表页：解析每门课的章节任务点进度与「进入学习」目标
     * 返回 [{ id, title, done, total, percent, enterUrl }] */
    getCourseListItems() {
      return Array.from(document.querySelectorAll(".w_cour")).map(card => {
        const link = card.querySelector("a.study");
        const idMatch = ((link && link.getAttribute("onclick")) || "").match(/toMooc\(\s*(\d+)/);
        if (!idMatch) return null;
        const title = (card.querySelector("h3.w_cour_txtH")?.textContent || "").replace(/\s+/g, " ").trim();
        // 「章节任务点： <span class="w_cour_txtblue">10/10</span> <canvas class="process">100%</canvas>」
        const cntTxt = (card.querySelector(".w_cour_txtPitem .w_cour_txtblue")?.textContent || "").trim();
        const done = parseInt(cntTxt.split("/")[0], 10) || 0;
        const total = parseInt(cntTxt.split("/")[1], 10) || 0;
        const pctTxt = (card.querySelector("canvas.process")?.textContent || "").replace(/[^\d.]/g, "");
        const percent = pctTxt !== "" ? parseFloat(pctTxt)
          : (total > 0 ? Math.round((done / total) * 100) : 100);
        return { id: idMatch[1], title, done, total, percent, enterUrl: this.getEnterCourseUrl(idMatch[1]) };
      }).filter(Boolean);
    },

    /* 「进入学习」的真实跳转地址。优先从页面自身 toMooc 源码里提取模板，避免站点改版后硬编码失效 */
    getEnterCourseUrl(id) {
      let prefix = "/course-v2/studyApp/setViewTime?xkid=";
      try {
        if (typeof window.toMooc === "function") {
          const m = window.toMooc.toString().match(/window\.open\(\s*(['"])(\/[^'"]*xkid=)/);
          if (m) prefix = m[2];
        }
      } catch (e) {}
      return new URL(prefix + id + "&istextbook=0&mooc_menu=1", location.href).href;
    },

    /* 课程首页目录（studentcourse frame）：解析章节与完成状态
     * 叶子节点 id 形如 cur1204319065；已完成 → .catalog_state.icon_yiwanc，
     * 未完成 → input.knowledgeJobCount（待完成任务点个数）
     * 返回 [{ el, id, title, done, pending }] */
    getChapterItems() {
      return Array.from(document.querySelectorAll("#fanyaChapter .chapter_item[id^='cur']")).map(el => ({
        el,
        id: el.id.replace(/^cur/, ""),
        title: (el.querySelector(".catalog_name")?.textContent || "").replace(/\s+/g, " ").trim(),
        done: !!el.querySelector(".catalog_state.icon_yiwanc"),
        pending: parseInt(el.querySelector(".knowledgeJobCount")?.value || "0", 10) || 0,
      }));
    },

    /* 在课程首页目录中点击某一章（onclick=toOld(..) 在 .chapter_item 上，点子元素会冒泡触发） */
    clickChapter(id) {
      const el = document.getElementById("cur" + id);
      if (!el) return false;
      const t = el.querySelector(".catalog_name") || el;
      t.click();
      return true;
    },

    /* 学习页：当前章节 id（目录激活项优先，退回 URL 参数） */
    getStudyChapterId() {
      const act = document.querySelector("#coursetree .posCatalog_select.posCatalog_active");
      if (act && /^cur/.test(act.id)) return act.id.slice(3);
      const m = location.href.match(/[?&]chapterId=(\d+)/);
      return m ? m[1] : null;
    },

    /* 学习页专用：读取同源 cards iframe 里的任务点图标（思路同页面自身的 checkJob()）。
     * 与 Adapter.isTaskDone() 不同的是它反映"实时"状态——刚看完的视频会立刻变成已完成。
     * 返回 null 表示当前 frame 不是学习页 / cards 尚未加载 / 本章节没有任务点。 */
    findCardJobIcons() {
      const d = document.getElementById("iframe")?.contentDocument;
      if (!d || !d.body) return null;
      return Array.from(d.querySelectorAll(".ans-job-icon"));
    },

    /* ====== 题目 ====== */
    findQuestionContainers() {
      return Array.from(document.querySelectorAll(".TiMu, .singleQuesId, .questionLi"));
    },

    parseQuestion(container) {
      try {
        // 题型
        const titleNode = container.querySelector(".Cy_TItle, .mark_name, .questionTitle");
        const titleText = (titleNode?.textContent || "").trim();
        let type = "single";
        if (/多选/.test(titleText)) type = "multi";
        else if (/判断/.test(titleText)) type = "judge";
        else if (/填空/.test(titleText)) type = "fill";
        else if (/单选/.test(titleText)) type = "single";

        // 题干
        const stemNode = container.querySelector(".Cy_TItle .clearfix, .Cy_TItle, .Zy_TItle, .mark_name");
        let stem = (stemNode?.textContent || "").replace(/^\s*\d+[、.\s]*/, "").trim();
        // 去除题型标签
        stem = stem.replace(/^(（|\()?(单选题|多选题|判断题|填空题)(）|\))?/, "").trim();

        // 选项
        const optionEls = Array.from(container.querySelectorAll(".Cy_ulTk li, .Cy_ulBottom li, ul.Cy_ulTk > li"));
        const options = optionEls.map(li => {
          const labelMatch = (li.textContent || "").trim().match(/^([A-Z])[、.\s]/);
          const label = labelMatch ? labelMatch[1] : (li.getAttribute("data-name") || "").toUpperCase();
          const text = (li.textContent || "").replace(/^[A-Z][、.\s]*/, "").trim();
          return { label, text, el: li };
        }).filter(o => o.label);

        return { type, stem, options, container };
      } catch (e) {
        console.warn("[CourseHelper] parseQuestion error", e);
        return null;
      }
    },

    /* 答题 - 选择某选项 */
    selectOption(question, label) {
      const opt = question.options.find(o => o.label === label);
      if (!opt) return false;
      // 优先点击 input
      const input = opt.el.querySelector("input[type=radio], input[type=checkbox]");
      if (input) {
        input.click();
        return true;
      }
      opt.el.click();
      return true;
    },

    /* 判断题特殊处理：找到 对/错 选项 */
    selectJudge(question, val) {
      // val: "T" / "F"
      const wantTrue = val === "T";
      const opts = question.options.length ? question.options :
        Array.from(question.container.querySelectorAll(".Cy_ulTk li, li"))
          .map(li => ({ label: "", text: (li.textContent || "").trim(), el: li }));

      const target = opts.find(o => {
        const t = o.text;
        return wantTrue ? /对|正确|√|true/i.test(t) : /错|错误|×|false/i.test(t);
      });
      if (!target) return false;
      const input = target.el.querySelector("input[type=radio], input[type=checkbox]");
      if (input) input.click(); else target.el.click();
      return true;
    },

    /* 填空 */
    fillBlanks(question, answers) {
      const inputs = Array.from(question.container.querySelectorAll("input[type=text], textarea, .editor"));
      let ok = 0;
      for (let i = 0; i < Math.min(inputs.length, answers.length); i++) {
        const el = inputs[i];
        if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
          el.focus();
          el.value = answers[i];
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
        } else {
          el.textContent = answers[i];
          el.dispatchEvent(new Event("input", { bubbles: true }));
        }
        ok++;
      }
      return ok > 0;
    },

    /* 提交答案按钮 */
    findSubmitButton() {
      const all = Array.from(document.querySelectorAll("a,button,div,span"));
      return all.find(el => /^(提交|完成|交卷|下一题)$/.test((el.textContent || "").trim())) || null;
    },

    /* ====== 登录页 ====== */
    isLoginPage() {
      return /passport2?\.chaoxing\.com\/login/.test(location.href) ||
             /passport2?\.chaoxing\.com\/mooc/.test(location.href) ||
             this.isPortalLoginPage();
    },

    /* 继续教育门户自己的登录页（如 hnnydx.jxjy.chaoxing.com/login，会话过期时整站跳到这里）。
     * 注意 passport2.chaoxing.com/login 的 pathname 同样是 /login，必须排除，否则会用错填表逻辑 */
    isPortalLoginPage() {
      if (/^passport/i.test(location.hostname) || /(^|\.)passport2?\.chaoxing\.com$/i.test(location.hostname)) return false;
      return /^\/login\/?$/i.test(location.pathname);
    },

    findLoginForm() {
      const phone = document.querySelector("#phone, input[name=uname], #uname, input[placeholder*='手机'], input[placeholder*='账号']");
      const pwd = document.querySelector("#pwd, input[name=password], input[type=password]");
      const btn = document.querySelector("#loginBtn, .btn-big-blue, button[type=submit]") ||
                  Array.from(document.querySelectorAll("a,button,div,span")).find(el => /^登\s*录$/.test((el.textContent || "").trim()));
      return { phone, pwd, btn };
    },

    /* 门户登录页表单：默认「手机号登录」tab(#phoneloginForm)，可切「机构账号登录」(#loginForm)，
     * 只填当前可见的那个 tab。返回 { kind, phone, pwd, btn } 或 null */
    findPortalLoginForm() {
      const visible = el => !!el && el.offsetParent !== null;
      const phoneForm = document.getElementById("phoneloginForm");
      const orgForm = document.getElementById("loginForm");
      if (phoneForm && visible(phoneForm.querySelector("input"))) {
        return {
          kind: "phone",
          phone: phoneForm.querySelector("#phoneName, input[name=userName]"),
          pwd: phoneForm.querySelector("#phonepassword, input[name=passWord]"),
          btn: phoneForm.querySelector("button[type=submit], .btn-big-blue"),
        };
      }
      if (orgForm && visible(orgForm.querySelector("input"))) {
        return {
          kind: "org",
          phone: orgForm.querySelector("#userName, input[name=userName]"),
          pwd: orgForm.querySelector("#passWord, input[name=passWord]"),
          btn: orgForm.querySelector("button[type=submit], .btn-big-blue"),
        };
      }
      return null;
    },
  };

  window.CHAdapter = Adapter;
})();
