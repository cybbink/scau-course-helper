/* 火山引擎方舟 API 封装 - OpenAI 兼容协议 */
const ARK_DEFAULT_BASE = "https://ark.cn-beijing.volces.com/api/v3";

async function arkChat({ apiKey, model, messages, temperature = 0.1, timeoutMs = 30000, baseURL }) {
  if (!apiKey) throw new Error("方舟 API Key 未配置");
  if (!model) throw new Error("方舟模型/接入点 ID 未配置");

  const url = (baseURL || ARK_DEFAULT_BASE).replace(/\/+$/, "") + "/chat/completions";
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + apiKey,
      },
      body: JSON.stringify({ model, messages, temperature }),
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) {
      const txt = await resp.text();
      throw new Error(`方舟接口 HTTP ${resp.status}: ${txt.slice(0, 200)}`);
    }
    const data = await resp.json();
    const content = data?.choices?.[0]?.message?.content || "";
    return { content, raw: data };
  } catch (e) {
    clearTimeout(timer);
    throw e;
  }
}

async function arkChatWithRetry(opts, retry = 2) {
  let lastErr;
  for (let i = 0; i <= retry; i++) {
    try {
      return await arkChat(opts);
    } catch (e) {
      lastErr = e;
      console.warn("[CourseHelper] ark retry", i + 1, e?.message);
      await new Promise(r => setTimeout(r, 800 + Math.random() * 1200));
    }
  }
  throw lastErr;
}

if (typeof self !== "undefined") {
  self.CHArk = { arkChat, arkChatWithRetry, ARK_DEFAULT_BASE };
}
