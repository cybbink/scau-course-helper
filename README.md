# 网课视频学习助手 · 华南农业大学继续教育

一个 Chrome / Edge 浏览器扩展（Manifest V3），用于自动化处理 `hnnydx.jxjy.chaoxing.com` 课程：

- ✅ 视频播放完自动切换下一节
- ✅ 检测到答题界面，调用火山方舟大模型自动作答
- ✅ 登录过期自动重登（账号密码本地 AES-GCM 加密）
- ✅ 极简风格 UI

---

## 一、安装

1. 打开浏览器扩展页：
   - Chrome：`chrome://extensions`
   - Edge：`edge://extensions`
2. 右上角打开「开发者模式」
3. 点「加载已解压的扩展程序」，选择本目录 `scau-course-helper/`
4. 安装完成后浏览器右上角出现「网课助手」图标

---

## 二、配置

点击扩展图标 → 右下角「⚙ 设置」

### 1. 账号
- 填写你的学号/手机号 + 密码
- 勾选「启用登录过期自动重登」
- 点击「保存账号」

> 凭据使用 AES-GCM 256 位加密保存在本机 `chrome.storage.local`，扩展不会上传任何凭据。

### 2. 火山方舟大模型
1. 前往 [方舟控制台](https://console.volcengine.com/ark) 申请 API Key
2. 创建一个推理接入点（Endpoint），复制接入点 ID（形如 `ep-xxxxxxxx-xxxxx`），或直接使用模型名（如 `doubao-pro-32k`）
3. 在设置页填入：
   - API Base URL：`https://ark.cn-beijing.volces.com/api/v3`（默认）
   - API Key
   - 模型 / 接入点 ID
4. 点击「测试连接」验证；成功后点「保存方舟配置」

### 3. 行为
- 「答题后自动点击提交」：默认开启，可关闭以人工确认答案

---

## 三、使用

1. 在浏览器登录 `https://hnnydx.jxjy.chaoxing.com/`
2. 进入任一课程的播放页
3. 点击扩展图标 → 「开始托管」
4. 扩展会自动：
   - 监听视频结束 → 切换下一节
   - 检测题目 → 调用方舟 → 勾选答案 → 提交
   - 登录过期 → 自动填账号密码登录

随时点「暂停托管」可停止。

---

## 四、答题历史

设置页底部「答题历史」可查看最近 200 条作答记录（题干 + LLM 给出的答案），便于回查正确率。

---

## 五、目录结构

```
scau-course-helper/
├── manifest.json
├── background.js                # Service Worker
├── content/
│   ├── adapter-chaoxing.js      # 超星 DOM 选择器
│   ├── video-monitor.js
│   ├── auto-next.js
│   ├── auto-answer.js
│   └── login-handler.js
├── popup/                       # 弹出面板
├── options/                     # 设置页
├── lib/                         # 工具库（方舟客户端、加密、Prompt）
└── assets/icons/                # 图标
```

---

## 六、常见问题

**Q1：点击托管后视频没有自动切换？**
A：超星部分课程的视频嵌套在多层 iframe，请先确认浏览器控制台是否有 `[CourseHelper]` 日志输出。如果完全没有，可能页面 DOM 结构与默认选择器不一致，请截图反馈。

**Q2：答题不准？**
A：可在「设置 → 大模型」尝试更换更强模型（如 `doubao-pro-32k`），或降低 temperature 至 0；查看「答题历史」可分析 LLM 输出。

**Q3：遇到滑块/短信验证码？**
A：扩展不会自动处理这类强验证，会通过系统通知提醒，请人工完成。

**Q4：密码会被泄露吗？**
A：本扩展不联网上传任何凭据。本机存储为 AES-GCM 加密（密钥由扩展 ID 派生）。建议不在公用电脑使用。

---

## 七、风险与合规 ⚠️

- 本工具仅供个人学习辅助、技术研究
- 使用者需自行承担违反平台用户协议的风险
- 禁止用于代刷牟利等商业用途
- 不建议在重要考试、有学时学费考核的课程上完全依赖自动答题

---

## 八、版本

- v0.1.0 (2026-06-24) 首版
