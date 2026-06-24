/* 答题 Prompt 构造 & 答案解析 */

function buildAnswerPrompt(question) {
  const { type, stem, options } = question;
  let typeDesc, formatHint;
  switch (type) {
    case "single":
      typeDesc = "单选题";
      formatHint = "只输出一个选项字母，如：A";
      break;
    case "multi":
      typeDesc = "多选题";
      formatHint = "输出全部正确选项字母，用英文逗号分隔，如：A,C,D";
      break;
    case "judge":
      typeDesc = "判断题";
      formatHint = "只输出 对 或 错（也可输出 T / F），不要解释";
      break;
    case "fill":
      typeDesc = "填空题";
      formatHint = "按填空顺序，每个空一行，不要序号、不要解释";
      break;
    default:
      typeDesc = "题目";
      formatHint = "直接给出答案，不要解释";
  }

  let optionsText = "";
  if (Array.isArray(options) && options.length) {
    optionsText = "\n选项：\n" + options.map(o => `${o.label}. ${o.text}`).join("\n");
  }

  const user = `题型：${typeDesc}
题目：${stem}${optionsText}

请严格按以下格式回答，禁止输出其他任何内容：
${formatHint}`;

  return [
    { role: "system", content: "你是一名严谨的中国大学课程考试答题助手。务必只输出答案本身，禁止解释、禁止寒暄、禁止使用 Markdown。" },
    { role: "user", content: user },
  ];
}

/* 解析 LLM 返回的答案 */
function parseAnswer(type, raw) {
  if (!raw) return null;
  const txt = String(raw).trim();

  if (type === "single") {
    const m = txt.match(/[A-Z]/i);
    return m ? [m[0].toUpperCase()] : null;
  }
  if (type === "multi") {
    const letters = txt.toUpperCase().match(/[A-Z]/g);
    if (!letters) return null;
    return Array.from(new Set(letters));
  }
  if (type === "judge") {
    if (/对|正确|true|^t$|^t[^a-z]/i.test(txt)) return ["T"];
    if (/错|错误|false|^f$|^f[^a-z]/i.test(txt)) return ["F"];
    return null;
  }
  if (type === "fill") {
    return txt.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  }
  return [txt];
}

if (typeof self !== "undefined") {
  self.CHPrompt = { buildAnswerPrompt, parseAnswer };
}
