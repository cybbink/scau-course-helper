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
      if (curIdx < 0 || curIdx >= items.length - 1) return null;
      // 返回下一个可点击节点
      return items[curIdx + 1];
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
             /passport2?\.chaoxing\.com\/mooc/.test(location.href);
    },

    findLoginForm() {
      const phone = document.querySelector("#phone, input[name=uname], #uname, input[placeholder*='手机'], input[placeholder*='账号']");
      const pwd = document.querySelector("#pwd, input[name=password], input[type=password]");
      const btn = document.querySelector("#loginBtn, .btn-big-blue, button[type=submit]") ||
                  Array.from(document.querySelectorAll("a,button,div,span")).find(el => /^登\s*录$/.test((el.textContent || "").trim()));
      return { phone, pwd, btn };
    },
  };

  window.CHAdapter = Adapter;
})();
