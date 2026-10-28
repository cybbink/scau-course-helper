# 轻量测试

不引入构建系统，仅用 Node 内置能力 + jsdom 做回归测试：

- `bg.test.js` —— background.js 单元测试（stub chrome API，走真实消息路由）：
  凭据加解密与 configured/decryptFailed、换课链路（COURSE_FINISHED → 课程列表 → 选课 → 进章节）、
  换课配额（session 持久化）、健康检查全部决策分支、登录页重试。
- `dom.test.js` —— 内容脚本 DOM 测试（jsdom + 实测抓取的超星 DOM 结构）：
  课程列表/课程目录/学习页选择器解析、「下一节」与整门课完成判定、
  兜底跳转、门户/passport2 登录页识别与自动填表。

## 运行

```bash
cd tests
npm install        # 仅安装 jsdom（约 1MB 级）
node bg.test.js    # 38 项
node dom.test.js   # 46 项
```

退出码非 0 即存在失败。改选择器或流程逻辑后请先跑一遍。
