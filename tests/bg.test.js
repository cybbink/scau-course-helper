/* background.js 单元测试：stub chrome API，走真实消息路由 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const ROOT = "D:/Workspace/Workspace/scau-course-helper/scau-course-helper";
const read = f => fs.readFileSync(path.join(ROOT, f), "utf8");

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log("  OK", name); }
  else { fail++; console.log("  ** FAIL:", name, extra !== undefined ? JSON.stringify(extra).slice(0, 300) : ""); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---- chrome stub（主上下文） ---- */
const store = { local: {}, sync: {}, session: {} };
const tabsUpdated = [], tabMessages = [], notifs = [];
function snap(obj, keys) {
  const arr = Array.isArray(keys) ? keys : typeof keys === "string" ? [keys] : Object.keys(keys || {});
  const out = {};
  for (const k of arr) if (obj[k] !== undefined) out[k] = obj[k];
  return out;
}
global.self = global;
global.importScripts = () => {};
for (const f of ["lib/logger.js", "lib/crypto.js", "lib/ark-client.js", "lib/prompt-builder.js"]) {
  vm.runInThisContext(read(f), { filename: f });
}
const routerListeners = [];
global.chrome = {
  runtime: { id: "test-ext-id", onMessage: { addListener: fn => routerListeners.push(fn) }, onInstalled: { addListener() {} }, openOptionsPage() {} },
  storage: {
    local: {
      get: (keys, cb) => { const r = snap(store.local, keys); if (cb) cb(r); else return Promise.resolve(r); },
      set: (obj, cb) => { Object.assign(store.local, JSON.parse(JSON.stringify(obj))); if (cb) cb(); else return Promise.resolve(); },
    },
    sync: {
      get: (keys, cb) => { const r = snap(store.sync, keys); if (cb) cb(r); else return Promise.resolve(r); },
      set: (obj, cb) => { Object.assign(store.sync, obj); if (cb) cb(); else return Promise.resolve(); },
    },
    session: {
      get: async keys => snap(store.session, keys),
      set: async obj => Object.assign(store.session, JSON.parse(JSON.stringify(obj))),
    },
    onChanged: { addListener() {} },
  },
  tabs: {
    query: async () => [],
    update: async (id, props) => { tabsUpdated.push({ id, props }); return { id, ...props }; },
    sendMessage: async (id, msg) => { tabMessages.push({ id, msg }); return { ok: true }; },
    create: async o => ({ id: 9, ...o }),
    get: async id => ({ id, url: "https://mooc1.chaoxing.com/x" }),
    reload() {},
  },
  webNavigation: { onCommitted: { addListener() {} } },
  alarms: { create() {}, get: async () => null, onAlarm: { addListener() {} } },
  cookies: { getAll: async () => [{ name: "_uid" }] },
  notifications: { create: o => notifs.push(o) },
};
vm.runInThisContext(read("background.js"), { filename: "background.js" });

function dispatch(msg, tabId) {
  return new Promise(resolve => {
    for (const fn of routerListeners) {
      const r = fn(msg, { tab: { id: tabId }, frameId: 0 }, resp => resolve(resp));
      if (r === true) return;
    }
    resolve({ __noreply: true });
  });
}

(async function main() {
  console.log("\n[B1] GET_CREDENTIALS 三种状态");
  let r = await dispatch({ type: "GET_CREDENTIALS" }, 1);
  ok(r && r.ok && r.configured === false, "未配置 → configured=false", r);
  await dispatch({ type: "SAVE_CREDENTIALS", payload: { username: "13800000000", password: "pw#123", autoRelogin: true } }, 1);
  r = await dispatch({ type: "GET_CREDENTIALS" }, 1);
  ok(r && r.configured === true && r.username === "13800000000" && r.password === "pw#123" && r.decryptFailed === false,
    "保存后能解密，decryptFailed=false", { u: r.username, d: r.decryptFailed });
  ok(store.local.credentials.username.startsWith("v2:"), "密文为 v2 格式且落盘加密");
  ok(store.sync.credentials && store.sync.credentials.username.startsWith("v2:"), "同步备份到 storage.sync");
  const broken = JSON.parse(JSON.stringify(store.local.credentials));
  broken.username = "v2:AAAA:BBBB";
  store.local.credentials = broken;
  r = await dispatch({ type: "GET_CREDENTIALS" }, 1);
  ok(r && r.configured === true && r.decryptFailed === true && r.username === "", "密文损坏 → decryptFailed=true", r);
  delete store.local.credentials; delete store.sync.credentials;
  await dispatch({ type: "SAVE_CREDENTIALS", payload: { username: "13800000000", password: "pw#123", autoRelogin: true } }, 1);

  console.log("\n[B2] isLoginUrl / pickTargetCourse");
  ok(global.isLoginUrl("https://passport2.chaoxing.com/login?refer=x") === true, "passport2 登录页");
  ok(global.isLoginUrl("https://hnnydx.jxjy.chaoxing.com/login") === true, "门户 /login");
  ok(global.isLoginUrl("https://i.chaoxing.com/base?ws=1") === false, "个人空间不是登录页");
  ok(global.isLoginUrl("https://mooc1.chaoxing.com/mycourse/studentstudy?x=1") === false, "学习页不是登录页");
  const courses = [
    { id: "a", percent: 100, enterUrl: "u/a", title: "A" },
    { id: "b", percent: 0, total: 35, done: 0, enterUrl: "u/b", title: "B" },
  ];
  ok(global.pickTargetCourse(courses).id === "b", "选首个未完成课");
  ok(global.pickTargetCourse([{ id: "a", percent: 100, enterUrl: "u/a" }]) === null, "全部完成返回 null");
  ok(global.pickTargetCourse([]) === null, "空列表返回 null");

  console.log("\n[B3] 换课配额（10 分钟 3 次，session 持久化）");
  const q = [];
  for (let i = 0; i < 4; i++) q.push(await global.consumeCourseSwitchQuota(77));
  ok(JSON.stringify(q) === JSON.stringify([true, true, true, false]), "第 4 次被拒绝", q);
  ok(store.session.chCrossState && store.session.chCrossState.quota["77"].count === 4, "配额写入 storage.session");

  console.log("\n[B4] 换课链路：COURSE_FINISHED → 课程列表 → 进入课程 → 进入章节");
  store.local.courseListUrl = "https://hnnydx.jxjy.chaoxing.com/course-v2/studyApp/studying?s=tok&space_token=tp";
  r = await dispatch({ type: "COURSE_FINISHED", chapterId: "800002" }, 1);
  await sleep(30);
  ok(r && r.ok && !r.dedup, "首次 COURSE_FINISHED 正常处理", r);
  ok(tabsUpdated.length === 1 && tabsUpdated[0].props.url === store.local.courseListUrl,
    "跳回记住的课程列表地址", tabsUpdated[0] && tabsUpdated[0].props);
  r = await dispatch({ type: "COURSE_FINISHED", chapterId: "800002" }, 1);
  ok(r && r.dedup === true, "60 秒内重复上报被去重", r);
  ok(tabsUpdated.length === 1, "去重后不重复导航");

  const listMsg = { type: "COURSE_LIST_READY", pageUrl: "https://hnnydx.jxjy.chaoxing.com/course-v2/studyApp/studying?s=tok2",
    referrer: "https://i.chaoxing.com/base?ws=1",
    courses: [
      { id: "900001", title: "课程一", done: 10, total: 10, percent: 100, enterUrl: "https://x/setViewTime?xkid=900001" },
      { id: "900003", title: "课程三", done: 0, total: 35, percent: 0, enterUrl: "https://x/setViewTime?xkid=900003" },
    ] };
  r = await dispatch(listMsg, 1);
  await sleep(30);
  ok(r && r.ok, "COURSE_LIST_READY 处理成功", r);
  ok(store.local.courseListUrl === listMsg.pageUrl, "记录最新课程列表地址");
  ok(store.local.courseSpaceUrl === "https://i.chaoxing.com/base?ws=1", "记录个人空间地址兜底");
  ok(tabsUpdated.length === 2 && tabsUpdated[1].props.url === "https://x/setViewTime?xkid=900003",
    "自动选中未完成课并跳转", tabsUpdated[1]);
  ok(store.session.chCrossState.lastList && store.session.chCrossState.lastList["1"].length === 2, "课程列表缓存到 session（健康检查用）");

  r = await dispatch({ type: "COURSE_PAGE_READY", head: "已完成任务点: 1/35",
    chapters: [
      { id: "800001", title: "1.1", done: true, pending: 0 },
      { id: "800002", title: "1.2", done: false, pending: 1 },
    ] }, 1);
  await sleep(30);
  ok(r && r.ok, "COURSE_PAGE_READY 处理成功", r);
  ok(tabMessages.length === 1 && tabMessages[0].msg.type === "PICK_CHAPTER" && tabMessages[0].msg.chapterId === "800002",
    "命令点击第一个待完成章节", tabMessages[0]);
  ok(store.session.chCrossState.lastChapters["1"].length === 2, "章节列表缓存到 session");

  console.log("\n[B5] 关闭自动换课 / 无列表地址时的降级");
  store.local.autoNextCourse = false;
  const n0 = tabsUpdated.length;
  r = await dispatch({ type: "COURSE_FINISHED", chapterId: "x" }, 2);
  await sleep(30);
  ok(r && r.ok && tabsUpdated.length === n0, "autoNextCourse=false 只通知不导航", r);
  store.local.autoNextCourse = true;
  delete store.local.courseListUrl; delete store.local.courseSpaceUrl;
  r = await dispatch({ type: "COURSE_FINISHED", chapterId: "y" }, 3);
  await sleep(30);
  ok(r && r.ok && tabsUpdated.length === n0, "未记录列表地址 → 通知人工，不导航", r);

  console.log("\n[B6] 健康检查端到端（干净上下文副本）");
  store.local.enabled = true; // 健康检查会检查托管开关
  let reloads = 0, sandboxRouter = null;
  const alarmFns = [];
  const sandboxTabs = {
    list: [{ id: 21, url: "https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=1" }],
    query: async () => sandboxTabs.list,
    update: async (id, props) => { tabsUpdated.push({ id, props }); return { id, ...props }; },
    sendMessage: async (id, msg) => { tabMessages.push({ id, msg }); return { ok: true }; },
    get: async id => ({ id, url: "https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=1" }),
    reload: () => { reloads++; },
    create: async () => ({}),
  };
  const ctx = { setTimeout, clearTimeout, console, Date, JSON, Promise, Math, Object, Array, Map, Set };
  ctx.global = ctx; ctx.self = ctx; ctx.importScripts = () => {};
  ctx.chrome = {
    runtime: { id: "t2", onMessage: { addListener: fn => { sandboxRouter = fn; } }, onInstalled: { addListener() {} } },
    storage: {
      local: { get: (k, cb) => { const v = snap(store.local, k); if (cb) cb(v); return Promise.resolve(v); },
               set: (o, cb) => { Object.assign(store.local, JSON.parse(JSON.stringify(o))); if (cb) cb(); return Promise.resolve(); } },
      sync: { get: (k, cb) => { const v = snap(store.sync, k); if (cb) cb(v); return Promise.resolve(v); },
              set: (o, cb) => { Object.assign(store.sync, o); if (cb) cb(); return Promise.resolve(); } },
      session: { get: async k => snap(store.session, k),
                 set: async o => Object.assign(store.session, JSON.parse(JSON.stringify(o))) },
      onChanged: { addListener() {} },
    },
    tabs: sandboxTabs,
    webNavigation: { onCommitted: { addListener() {} } },
    alarms: { create() {}, get: async () => null, onAlarm: { addListener: fn => alarmFns.push(fn) } },
    cookies: { getAll: async () => [] },
    notifications: { create: o => notifs.push(o) },
  };
  const sandbox = vm.createContext(ctx);
  for (const f of ["lib/logger.js", "lib/crypto.js", "lib/ark-client.js", "lib/prompt-builder.js", "background.js"]) {
    vm.runInContext(read(f), sandbox, { filename: f });
  }
  ok(!!sandboxRouter && alarmFns.length === 1, "sandbox 中 background 已加载（消息路由 + 闹钟监听）");
  const alarmHandler = alarmFns[alarmFns.length - 1];

  const FRAME_ID_BY_ROLE = { video: 5, study: 0, "course-list": 2, "course-catalog": 3 };
  async function inject(reports, tabId) {
    setTimeout(async () => {
      for (const m of reports) {
        await sandboxRouter(m, { tab: { id: tabId }, frameId: FRAME_ID_BY_ROLE[m.role] ?? 0 }, () => {});
      }
    }, 30);
    await alarmHandler({ name: "health-check" });
  }

  // 场景 1：视频没在播 —— 首次只记录
  await inject([
    { type: "HEALTH_REPORT", role: "video", hasVideo: true, playing: false, ended: false, currentTime: 100, duration: 600 },
    { type: "HEALTH_REPORT", role: "study", href: "x", chapterId: "1", hasCatalog: true, currentChapterDone: false, unfinishedElsewhere: 2, courseFinished: false },
  ], 21);
  ok(reloads === 0, "首次发现视频没在播 → 只记录等待下次确认", reloads);
  ok(store.session.chCrossState.videoTime["21"] === 100, "currentTime 已记入 session", store.session.chCrossState.videoTime);

  // 场景 2：进度仍停在 100 → 刷新
  await inject([
    { type: "HEALTH_REPORT", role: "video", hasVideo: true, playing: false, ended: false, currentTime: 100, duration: 600 },
    { type: "HEALTH_REPORT", role: "study", href: "x", chapterId: "1", hasCatalog: true, currentChapterDone: false, unfinishedElsewhere: 2, courseFinished: false },
  ], 21);
  ok(reloads === 1, "两次检查进度未动 → 自动刷新页面", reloads);

  // 场景 3：本节完成但没切换 → 重新触发 GO_NEXT
  tabMessages.length = 0;
  await inject([
    { type: "HEALTH_REPORT", role: "video", hasVideo: true, playing: false, ended: false, currentTime: 100, duration: 600 },
    { type: "HEALTH_REPORT", role: "study", href: "x", chapterId: "1", hasCatalog: true, currentChapterDone: true, unfinishedElsewhere: 2, courseFinished: false },
  ], 21);
  ok(tabMessages.some(m => m.msg.type === "GO_NEXT"), "本节已完成但未切换 → 重发 GO_NEXT", tabMessages);

  // 场景 4：整门课完成 → 换课
  store.local.courseListUrl = "https://hnnydx.jxjy.chaoxing.com/course-v2/studyApp/studying?s=tok3";
  const before = tabsUpdated.length;
  await inject([
    { type: "HEALTH_REPORT", role: "video", hasVideo: true, playing: false, ended: true, currentTime: 600, duration: 600 },
    { type: "HEALTH_REPORT", role: "study", href: "x", chapterId: "1", hasCatalog: true, currentChapterDone: true, unfinishedElsewhere: 0, courseFinished: true },
  ], 21);
  ok(tabsUpdated.length > before && tabsUpdated[tabsUpdated.length - 1].props.url === store.local.courseListUrl,
    "整门课完成 → 自动跳课程列表", { before, after: tabsUpdated.length });

  // 场景 5：视频正常播放 → 不动作
  reloads = 0;
  const tuBefore = tabsUpdated.length;
  await inject([
    { type: "HEALTH_REPORT", role: "video", hasVideo: true, playing: true, ended: false, currentTime: 200, duration: 600 },
    { type: "HEALTH_REPORT", role: "study", href: "x", chapterId: "1", hasCatalog: true, currentChapterDone: false, unfinishedElsewhere: 2, courseFinished: false },
  ], 21);
  ok(reloads === 0 && tabsUpdated.length === tuBefore && store.session.chCrossState.videoTime["21"] === 200,
    "视频正常播放 → 不打扰，仅记录进度");

  // 场景 6：学习页连续两次无视频 → 刷新
  reloads = 0;
  await inject([
    { type: "HEALTH_REPORT", role: "video", hasVideo: false, playing: false, ended: false, currentTime: 0, duration: 0 },
    { type: "HEALTH_REPORT", role: "study", href: "x", chapterId: "1", hasCatalog: true, currentChapterDone: false, unfinishedElsewhere: 2, courseFinished: false },
  ], 21);
  ok(reloads === 0, "首次无视频只计数");
  await inject([
    { type: "HEALTH_REPORT", role: "video", hasVideo: false, playing: false, ended: false, currentTime: 0, duration: 0 },
    { type: "HEALTH_REPORT", role: "study", href: "x", chapterId: "1", hasCatalog: true, currentChapterDone: false, unfinishedElsewhere: 2, courseFinished: false },
  ], 21);
  ok(reloads === 1, "连续两次无视频 → 刷新页面", reloads);

  // 场景 7：登录页 → 触发自动重登重试
  tabMessages.length = 0;
  sandboxTabs.list = [{ id: 31, url: "https://hnnydx.jxjy.chaoxing.com/login" }];
  await inject([], 31);
  ok(tabMessages.some(m => m.msg.type === "RETRY_AUTO_LOGIN"), "登录页 → 触发自动重登重试", tabMessages);

  console.log("\n=== background 测试结果: " + pass + " 通过, " + fail + " 失败 ===");
  process.exit(fail ? 1 : 0);
})();
