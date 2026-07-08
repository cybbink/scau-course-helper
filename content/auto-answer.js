/* 自动答题
 * 检测页面题目 → 请求 background 调用方舟 → 解析 → 勾选 → 提交
 */
(function () {
  const log = window.CHLogger || console;
  const Adapter = window.CHAdapter;

  let busy = false;
  let scanTimer = null;
  const answeredKeys = new Set();

  function qKey(q) {
    return (q.type + "::" + (q.stem || "").replace(/\s+/g, "")).slice(0, 200);
  }

  async function humanDelay(min = 600, max = 1800) {
    await new Promise(r => setTimeout(r, min + Math.random() * (max - min)));
  }

  async function answerOne(q) {
    const key = qKey(q);
    if (answeredKeys.has(key)) return;
    answeredKeys.add(key);

    log.info("answer question", q.type, q.stem.slice(0, 60));

    chrome.runtime.sendMessage({
      type: "CHAT_LOG",
      entry: { kind: "question", text: `❓ [${typeLabel(q.type)}] ${q.stem.slice(0, 120)}` },
    });

    // 通过 background 调用大模型（避免 CORS、统一密钥管理）
    const resp = await chrome.runtime.sendMessage({
      type: "LLM_ANSWER",
      question: { type: q.type, stem: q.stem, options: q.options.map(o => ({ label: o.label, text: o.text })) },
    });
    if (!resp?.ok) {
      log.warn("llm failed", resp?.error);
      chrome.runtime.sendMessage({
        type: "CHAT_LOG",
        entry: { kind: "error", text: "⚠ 大模型答题失败：" + (resp?.error || "未知错误") },
      });
      return;
    }
    const answers = resp.answers; // ["A"] / ["A","C"] / ["T"] / ["填空1","填空2"]
    if (!answers || !answers.length) {
      log.warn("empty answers");
      chrome.runtime.sendMessage({
        type: "CHAT_LOG",
        entry: { kind: "error", text: "⚠ 大模型未返回有效答案" },
      });
      return;
    }

    await humanDelay();

    if (q.type === "single" || q.type === "multi") {
      for (const ans of answers) {
        Adapter.selectOption(q, ans);
        await humanDelay(200, 600);
      }
    } else if (q.type === "judge") {
      Adapter.selectJudge(q, answers[0]);
    } else if (q.type === "fill") {
      Adapter.fillBlanks(q, answers);
    }

    chrome.runtime.sendMessage({ type: "STAT_INC", key: "questionsDone" });
    chrome.runtime.sendMessage({
      type: "CHAT_LOG",
      entry: { kind: "answer", text: `✔ 答案：${answers.join(" / ")}` },
    });

    // 记录历史
    chrome.runtime.sendMessage({
      type: "ANSWER_LOG",
      record: {
        ts: Date.now(),
        type: q.type,
        stem: q.stem.slice(0, 200),
        answers,
      },
    });
  }

  function typeLabel(t) {
    return { single: "单选", multi: "多选", judge: "判断", fill: "填空" }[t] || t;
  }

  async function scanAndAnswer() {
    if (busy) return;
    const containers = Adapter.findQuestionContainers();
    if (!containers.length) return;
    busy = true;
    let answeredCount = 0;
    try {
      for (const c of containers) {
        const q = Adapter.parseQuestion(c);
        if (!q || !q.stem) continue;
        if (q.type !== "fill" && !q.options.length && q.type !== "judge") continue;
        const before = answeredKeys.size;
        await answerOne(q);
        if (answeredKeys.size > before) answeredCount++;
        await humanDelay(400, 1000);
      }

      // 尝试提交
      chrome.storage.local.get(["autoSubmit"], async ({ autoSubmit }) => {
        if (autoSubmit === false) return;
        await humanDelay(500, 1500);
        const btn = Adapter.findSubmitButton();
        if (btn) {
          log.info("click submit");
          btn.click();
          chrome.runtime.sendMessage({
            type: "CHAT_LOG",
            entry: { kind: "event", text: "📤 已提交答案" },
          });
        }

        // 本轮如果有新答题，且页面不再产生新题，触发进入下一节
        if (answeredCount > 0) {
          setTimeout(() => {
            // 再确认一下页面没有新题（否则可能是连环题）
            const stillHas = Adapter.findQuestionContainers().some(c => {
              const q = Adapter.parseQuestion(c);
              return q && q.stem && !answeredKeys.has(qKey(q));
            });
            if (!stillHas) {
              chrome.runtime.sendMessage({
                type: "VIDEO_ENDED",
                reason: "answer-done",
                href: location.href,
              });
            }
          }, 3500);
        }
      });
    } finally {
      busy = false;
    }
  }

  function start() {
    if (scanTimer) return;
    scanTimer = setInterval(scanAndAnswer, 3500);
    scanAndAnswer();
  }

  function stop() {
    if (scanTimer) clearInterval(scanTimer);
    scanTimer = null;
  }

  chrome.storage.local.get(["enabled"], ({ enabled }) => {
    if (enabled) start();
  });
  chrome.storage.onChanged.addListener((c, area) => {
    if (area !== "local" || !c.enabled) return;
    if (c.enabled.newValue) start(); else stop();
  });
})();
