/* 内容脚本 DOM 测试：用实测抓取的超星 DOM 结构验证 adapter / auto-next / login-handler */
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");
const ROOT = "D:/Workspace/Workspace/scau-course-helper/scau-course-helper";
const read = f => fs.readFileSync(path.join(ROOT, f), "utf8");
const sleep = ms => new Promise(r => setTimeout(r, ms));

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log("  OK", name); }
  else { fail++; console.log("  ** FAIL:", name, extra !== undefined ? JSON.stringify(extra) : ""); }
}

const STUDY_URL = "https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=800002&courseId=700001&clazzid=600001&cpi=500001&enc=abc&mooc2=1";
const LIST_URL = "https://hnnydx.jxjy.chaoxing.com/course-v2/studyApp/studying?s=xx&space_token=yy";
const CATALOG_URL = "https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/studentcourse?courseid=700002&clazzid=600002";
const PORTAL_LOGIN_URL = "https://hnnydx.jxjy.chaoxing.com/login";

const REAL_TOMOOC = "function toMooc(id, isTextbook, khbz) {\n" +
  "  var pageHeader = khbzPageHeaderMap[khbz]\n  if (!pageHeader) { pageHeader = 1 }\n" +
  "  window.open('/course-v2/studyApp/setViewTime?xkid=' + id + '&istextbook=' + isTextbook + \"&mooc_menu=\" + pageHeader)\n}";

function makePage(url, bodyHtml, scripts, opts = {}) {
  const sent = [], listeners = [];
  const dom = new JSDOM("<!DOCTYPE html><html><body>" + bodyHtml + "</body></html>", { url, runScripts: "outside-only" });
  const w = dom.window;
  w.Object.defineProperty(w.HTMLElement.prototype, "getBoundingClientRect", {
    value() { return { width: 100, height: 20, top: 0, left: 0, right: 100, bottom: 20 }; }, configurable: true,
  });
  w.Object.defineProperty(w.HTMLElement.prototype, "offsetParent", { get() { return {}; }, configurable: true });
  w.chrome = {
    runtime: {
      id: "test-ext",
      sendMessage: msg => { sent.push(JSON.parse(JSON.stringify(msg))); return Promise.resolve({ ok: true }); },
      onMessage: { addListener: fn => listeners.push(fn) },
    },
    storage: {
      local: { get: async () => ({ enabled: true }), set: async () => {} },
      onChanged: { addListener: () => {} },
    },
  };
  if (opts.toMooc) w.eval("window.toMooc = " + REAL_TOMOOC);
  for (const s of scripts) w.eval(read(s));
  return { w, sent, listeners, dom };
}

function dispatch(listeners, msg) {
  let resp;
  for (const fn of listeners) {
    try { const r = fn(msg, { tab: { id: 1 } }, x => { resp = x; }); if (r === true) resp = resp || "async"; }
    catch (e) { console.log("  listener error:", e.message); }
  }
  return resp;
}

/* ---------- 1. 课程列表解析 ---------- */
console.log("\n[1] adapter.getCourseListItems 课程列表解析");
function card(id, title, cnt, pct) {
  return '<div class="w_cour w_cournopadd"><dl class="w_cour_row onexk">' +
    '<dd class="w_cour_btn ddstyle"><span class="w_cour_txtP">课程起止时间： 2026-08-31 ~ 2026-12-20</span>' +
    '<a class="study ddsubstyle" href="javascript:;" onclick="toMooc(' + id + ', 0)">进入学习</a></dd>' +
    '<dt class="w_cour_pic fl"></dt>' +
    '<dd class="w_cour_txt" style="margin-left: 198px"><div class="clearfix width85">' +
    '<h3 class="w_cour_txtH fl">' + title + ' <span class="w_coulogo bluebg">必修课</span></h3></div>' +
    '<p class="w_cour_txtP width85">考核权重： (录播) 章节任务点:25%+期末考试:60%+平时成绩:15%</p>' +
    '<p class="w_cour_txtP width85">学习进度：<i class="w_cour_txtPitem" style="cursor: pointer;">章节任务点：' +
    '<span class=" w_cour_txtblue">' + cnt + '</span>' +
    '<canvas class="process" width="20px" height="20px">' + pct + '</canvas></i></p>' +
    '</dd></dl></div>';
}
const listBody = '<div class="w_main"><div id="xqkcdiv_100389">' +
  card(900001, "课程一", "10/10", "100%") + card(900002, "课程二", "20/20", "100%") +
  card(900003, "课程三", "0/35", "0%") + card(900004, "课程四", "0/26", "0%") +
  card(900005, "课程五", "0/35", "0%") + card(900006, "课程六", "0/17", "0%") + '</div></div>';
{
  const { w } = makePage(LIST_URL, listBody, ["lib/logger.js", "content/adapter-chaoxing.js"], { toMooc: true });
  const A = w.CHAdapter;
  ok(A.isCourseListPage() === true, "isCourseListPage 识别课程列表页");
  const items = A.getCourseListItems();
  ok(items.length === 6, "解析出 6 门课", items.length);
  ok(items[0].id === "900001" && items[0].title.indexOf("课程一") >= 0, "第 1 门课 id/标题", items[0]);
  ok(items[0].done === 10 && items[0].total === 10 && items[0].percent === 100, "已完成课进度 10/10 100%", items[0]);
  ok(items[2].id === "900003" && items[2].percent === 0 && items[2].total === 35, "未完成课 0/35 0%", items[2]);
  ok(items[2].enterUrl === "https://hnnydx.jxjy.chaoxing.com/course-v2/studyApp/setViewTime?xkid=900003&istextbook=0&mooc_menu=1",
    "进入课程 URL（从页面 toMooc 源码提取模板）", items[2].enterUrl);
  const first = items.find(c => (typeof c.percent === "number" ? c.percent < 100 : (c.total > 0 && c.done < c.total)));
  ok(first && first.id === "900003", "首个未完成课是 课程三", first && first.id);
}
{
  const { w } = makePage(LIST_URL, listBody, ["lib/logger.js", "content/adapter-chaoxing.js"]);
  const url = w.CHAdapter.getEnterCourseUrl("900003");
  ok(url === "https://hnnydx.jxjy.chaoxing.com/course-v2/studyApp/setViewTime?xkid=900003&istextbook=0&mooc_menu=1",
    "页面无 toMooc 时走硬编码兜底", url);
}

/* ---------- 2. 课程首页目录解析 + clickChapter ---------- */
console.log("\n[2] adapter.getChapterItems / clickChapter 课程目录");
function leaf(id, title, state) {
  const task = state === "done"
    ? '<div class="catalog_task"><div class="catalog_state icon_yiwanc catalog_tishi56"><span class="bntHoverTips">已完成<i></i></span></div></div>'
    : '<div class="catalog_task"><input type="hidden" value="1" class="knowledgeJobCount"><div class="catalog_jindu catalog_tishi120"><span class="catalog_points_yi">1</span><span class="bntHoverTips">1个待完成任务点<i></i></span></div></div>';
  return '<li><div class="chapter_item" id="cur' + id + '" onclick="toOld(1)" title="' + title + '">' +
    '<div class="catalog_title" role="link"><div class="catalog_name newCatalog_name"><a class="clicktitle"><span class="catalog_sbar">x.x</span> ' + title + '</a></div>' + task + '</div></div></li>';
}
const catalogBody = '<div class="fanyaChapter clearfix" id="fanyaChapter">' +
  '<div class="chapter_head clearfix"><h2 class="xs_head_name fl">已完成任务点: <span>10</span>/10</h2></div>' +
  '<div class="chapter_body xs_table"><div class="chapter_td"><div class="chapter_unit">' +
  '<div class="chapter_item"><div class="catalog_title chapter_Thats_bnt"><div class="catalog_num fl"><span><i><em>1</em></i></span></div>' +
  '<div class="catalog_name newCatalog_name"><a class="clicktitle"><span title="第一章">第一章</span></a></div></div></div>' +
  '<div class="catalog_level"><ul>' +
  leaf(800101, "章节甲", "done") +
  leaf(800102, "章节乙", "done") +
  leaf(800103, "章节丙", "pending") +
  '</ul></div></div></div></div></div>';
{
  const { w } = makePage(CATALOG_URL, catalogBody, ["lib/logger.js", "content/adapter-chaoxing.js"]);
  const A = w.CHAdapter;
  ok(A.isCourseCatalogPage() === true, "isCourseCatalogPage 识别课程目录页");
  const chs = A.getChapterItems();
  ok(chs.length === 3, "只解析叶子章节（跳过章标题），共 3 个", chs.length);
  ok(chs[0].done === true && chs[0].pending === 0, "已完成章 done=true pending=0", chs[0]);
  ok(chs[2].done === false && chs[2].pending === 1, "待完成章 pending=1", chs[2]);
  let clicked = 0;
  w.document.getElementById("cur800103").addEventListener("click", () => clicked++);
  ok(A.clickChapter("800103") === true && clicked === 1, "clickChapter 触发目标章节点击");
  ok(A.clickChapter("999999") === false, "clickChapter 不存在的章节返回 false");
}

/* ---------- 3. 学习页：整门课完成判定 ---------- */
console.log("\n[3] auto-next 整门课完成判定");
const studyBase = `
  <div id="prevNextFocusNext" class="jb_btn jb_btn_92 fs14 prev_next next fr btnWidAuto" style="display: block;">下一节</div>
  <a href="javascript:" class="jb_btn jb_btn_92 fr fs14 nextChapter" style="display: none">下一节</a>
  <div id="coursetree" class="onetoone posCatalog">
    <div class="posCatalog_select firstLayer" id="800005"><span class="posCatalog_title">第一章</span></div>
    <div class="posCatalog_select" id="cur800001"><span class="posCatalog_name">1.1 小节一</span><span class="icon_Completed prevTips">已完成</span></div>
    <div class="posCatalog_select posCatalog_active" id="cur800002"><span class="posCatalog_name">1.2 小节二</span><span class="icon_Completed prevTips">已完成</span></div>
  </div>
  <iframe id="iframe"></iframe>`;
function setCards(w, finished) {
  const cardsDoc = new JSDOM('<div class="ans-attach-ct videoContainer ' + (finished ? "ans-job-finished" : "") + '">' +
    '<div class="ans-job-icon ans-job-video" aria-label="' + (finished ? "任务点已完成" : "任务点未完成") + '"></div></div>').window.document;
  Object.defineProperty(w.document.getElementById("iframe"), "contentDocument", { get: () => cardsDoc, configurable: true });
}
(async function main() {
  {
    const { w, sent, listeners } = makePage(STUDY_URL, studyBase, ["lib/logger.js", "content/adapter-chaoxing.js", "content/auto-next.js"]);
    setCards(w, true);
    const A = w.CHAdapter;
    ok(A.isStudyPage() === true, "isStudyPage 识别学习页");
    ok(A.getStudyChapterId() === "800002", "getStudyChapterId 取当前章节 id", A.getStudyChapterId());
    const icons = A.findCardJobIcons();
    ok(icons && icons.length === 1, "findCardJobIcons 读到同源 cards iframe 的任务点");
    let nextClicked = 0;
    w.document.getElementById("prevNextFocusNext").addEventListener("click", () => nextClicked++);
    dispatch(listeners, { type: "GO_NEXT", reason: "task-done" });
    await sleep(3000);
    const fin = sent.find(m => m.type === "COURSE_FINISHED");
    ok(!!fin && fin.chapterId === "800002", "整门课完成 → 上报 COURSE_FINISHED", fin);
    ok(nextClicked === 0, "不再空点「下一节」按钮", nextClicked);
    ok(!sent.some(m => m.type === "STAT_INC"), "不计入已完成视频数");
    ok(sent.some(m => m.type === "CHAT_LOG" && m.entry && m.entry.text.indexOf("🎓") >= 0), "悬浮日志记录课程完成");
    dispatch(listeners, { type: "HEALTH_CHECK_REQ" });
    await sleep(60);
    const hr = sent.filter(m => m.type === "HEALTH_REPORT" && m.role === "study").pop();
    ok(!!hr && hr.courseFinished === true && hr.currentChapterDone === true && hr.unfinishedElsewhere === 0 && hr.hasCatalog === true,
      "HEALTH_REPORT: courseFinished=true", hr);
  }
  /* 3b. 本节完成但还有别的章节没完成 → 正常点下一节 */
  {
    const body = studyBase.replace(
      '<div class="posCatalog_select firstLayer" id="800005">',
      '<div class="posCatalog_select" id="cur800003"><span class="posCatalog_name">1.3 小节三</span><input type="hidden" value="1" class="jobUnfinishCount"><span class="catalog_points_yi">1</span></div>' +
      '<div class="posCatalog_select firstLayer" id="800005">');
    const { w, sent, listeners } = makePage(STUDY_URL, body, ["lib/logger.js", "content/adapter-chaoxing.js", "content/auto-next.js"]);
    setCards(w, true);
    let nextClicked = 0;
    w.document.getElementById("prevNextFocusNext").addEventListener("click", () => nextClicked++);
    dispatch(listeners, { type: "GO_NEXT", reason: "task-done" });
    await sleep(4500);
    ok(!sent.some(m => m.type === "COURSE_FINISHED"), "还有未完成章节时不上报 COURSE_FINISHED");
    ok(nextClicked === 1, "正常点击「下一节」", nextClicked);
    ok(sent.some(m => m.type === "STAT_INC" && m.key === "videosDone"), "计入已完成视频数");
    ok(sent.some(m => m.type === "CHAT_LOG" && m.entry && m.entry.text.indexOf("已点击下一节按钮") >= 0), "悬浮日志记录点击下一节");
    ok(sent.some(m => m.type === "BROADCAST_NEXT_LOADED"), "广播 NEXT_LOADED 让新视频自动播放");
    dispatch(listeners, { type: "HEALTH_CHECK_REQ" });
    await sleep(60);
    const hr = sent.filter(m => m.type === "HEALTH_REPORT" && m.role === "study").pop();
    ok(!!hr && hr.courseFinished === false && hr.currentChapterDone === true && hr.unfinishedElsewhere === 1,
      "HEALTH_REPORT: 本节完成但 unfinishedElsewhere=1", hr);
  }
  /* 3c. 本节任务点没完成（cards 未标记）→ 不得判整门课完成 */
  {
    const { w, sent, listeners } = makePage(STUDY_URL, studyBase, ["lib/logger.js", "content/adapter-chaoxing.js", "content/auto-next.js"]);
    setCards(w, false);
    let nextClicked = 0;
    w.document.getElementById("prevNextFocusNext").addEventListener("click", () => nextClicked++);
    dispatch(listeners, { type: "GO_NEXT", reason: "task-done" });
    await sleep(3600);
    ok(!sent.some(m => m.type === "COURSE_FINISHED"), "cards 未标记完成时不得误判整门课完成");
    ok(nextClicked === 1, "回退到正常「下一节」点击", nextClicked);
  }
  /* 3d. 兜底：没有下一节按钮、当前章节已是目录最后一项，但前面还有未完成章节 → 直接跳 */
  {
    const body = studyBase
      .replace('<div id="prevNextFocusNext" class="jb_btn jb_btn_92 fs14 prev_next next fr btnWidAuto" style="display: block;">下一节</div>', "")
      .replace('<div class="posCatalog_select posCatalog_active" id="cur800002">',
        '<div class="posCatalog_select" id="cur800004"><span class="posCatalog_name">1.1b 小节补</span><input type="hidden" value="1" class="jobUnfinishCount"><span class="catalog_points_yi">1</span></div>' +
        '<div class="posCatalog_select posCatalog_active" id="cur800002">');
    const { w, sent, listeners } = makePage(STUDY_URL, body, ["lib/logger.js", "content/adapter-chaoxing.js", "content/auto-next.js"]);
    setCards(w, true);
    let nameClicked = 0;
    w.document.querySelector("#cur800004 .posCatalog_name").addEventListener("click", () => nameClicked++);
    dispatch(listeners, { type: "GO_NEXT", reason: "task-done" });
    await sleep(3600);
    ok(!sent.some(m => m.type === "COURSE_FINISHED"), "还有未完成章节时不判课程完成");
    ok(nameClicked === 1, "兜底跳转到目录中未完成章节（点击 .posCatalog_name）", nameClicked);
    ok(sent.some(m => m.type === "CHAT_LOG" && m.entry && m.entry.text.indexOf("跳转到目录中未完成的章节") >= 0), "悬浮日志记录兜底跳转");
  }
  /* 3e. findNextChapterEl 跳过章标题：当前是 1.1（章内最后一节是 1.2 未完成）时，下一节点应是 1.2 而不是章标题 */
  {
    const { w } = makePage(STUDY_URL, studyBase, ["lib/logger.js", "content/adapter-chaoxing.js"]);
    const A = w.CHAdapter;
    const items = A.findCatalogItems();
    // 把激活项临时挪到 1.1，验证 next 跳过章标题
    items[2].classList.remove("posCatalog_active");
    items[1].classList.add("posCatalog_active");
    const nx = A.findNextChapterEl();
    ok(nx && nx.id === "cur800002", "findNextChapterEl 跳过章标题只点叶子章节", nx && nx.id);
    // 激活项是最后一个叶子 → 无下一节
    items[1].classList.remove("posCatalog_active");
    items[2].classList.add("posCatalog_active");
    ok(A.findNextChapterEl() === null, "已是最后一个叶子章节时 findNextChapterEl 返回 null");
  }

  /* ---------- 4. 门户登录页 ---------- */
  console.log("\n[4] 门户登录页 isPortalLoginPage / findPortalLoginForm / login-handler");
  const portalForm = `
    <div class="tab-body">
      <div class="tab-list" id="phonestyle"><form id="phoneloginForm" onsubmit="return phoneuserlogin()">
        <input type="hidden" name="enToken" id="enToken" value="tok1"/>
        <input type="text" class="ipt-tel" placeholder="手机号" name="userName" id="phoneName">
        <input type="password" class="ipt-pwd" placeholder="密码" name="passWord" id="phonepassword">
        <button type="submit" class="btn-big-blue margin-btm24">登录</button></form></div>
      <div class="tab-list" id="jgzhstyle"><form method="post" id="loginForm" onsubmit="return userlogin()">
        <input type="text" class="w-ipt-100" placeholder="学号/账号" name="userName" id="userName">
        <input type="password" class="pd-right60" placeholder="密码" name="passWord" id="passWord">
        <button type="submit" class="btn-big-blue">登录</button></form></div>
    </div>`;
  {
    const { w } = makePage(PORTAL_LOGIN_URL, portalForm, ["lib/logger.js", "content/adapter-chaoxing.js"]);
    const A = w.CHAdapter;
    ok(A.isPortalLoginPage() === true && A.isLoginPage() === true, "门户 /login 被识别为登录页");
    const f = A.findPortalLoginForm();
    ok(!!f && f.kind === "phone" && f.phone.id === "phoneName" && f.pwd.id === "phonepassword", "默认手机号登录 tab 表单", f);
  }
  {
    const { w } = makePage(PORTAL_LOGIN_URL, portalForm, ["lib/logger.js", "content/adapter-chaoxing.js"]);
    w.document.getElementById("phoneloginForm").remove();
    const f = w.CHAdapter.findPortalLoginForm();
    ok(!!f && f.kind === "org" && f.phone.id === "userName" && f.pwd.id === "passWord", "手机表单不在时取机构账号表单", f);
  }
  {
    const { w } = makePage("https://passport2.chaoxing.com/login?refer=x", portalForm, ["lib/logger.js", "content/adapter-chaoxing.js"]);
    ok(w.CHAdapter.isLoginPage() === true && w.CHAdapter.isPortalLoginPage() === false, "passport2 登录页不误判为门户登录页");
  }
  /* 4b. login-handler：无凭据 → 明确提示；有凭据 → 填表 + 提交 */
  {
    const sent = [];
    const dom = new JSDOM("<!DOCTYPE html><html><body>" + portalForm + "</body></html>", { url: PORTAL_LOGIN_URL, runScripts: "outside-only" });
    const w = dom.window;
    w.Object.defineProperty(w.HTMLElement.prototype, "offsetParent", { get() { return {}; }, configurable: true });
    w.chrome = {
      runtime: { id: "t",
        sendMessage: msg => { sent.push(JSON.parse(JSON.stringify(msg)));
          if (msg.type === "GET_CREDENTIALS") return Promise.resolve({ ok: true, username: "", password: "", autoRelogin: false, configured: false });
          return Promise.resolve({ ok: true }); },
        onMessage: { addListener() {} } },
      storage: { local: { get: async () => ({ enabled: true }) }, onChanged: { addListener() {} } },
    };
    w.eval(read("lib/logger.js")); w.eval(read("content/adapter-chaoxing.js")); w.eval(read("content/login-handler.js"));
    await sleep(2600);
    ok(sent.some(m => m.type === "NOTIFY" && m.message.indexOf("未配置账号密码") >= 0), "无凭据 → 系统通知引导去设置页", sent.find(m => m.type === "NOTIFY"));
    ok(!sent.some(m => m.type === "AUTO_LOGIN_SUBMITTED"), "无凭据不提交登录");
    ok(w.document.getElementById("phoneName").value === "", "无凭据不填表");
  }
  {
    const sent = [];
    const dom = new JSDOM("<!DOCTYPE html><html><body>" + portalForm + "</body></html>", { url: PORTAL_LOGIN_URL, runScripts: "outside-only" });
    const w = dom.window;
    w.Object.defineProperty(w.HTMLElement.prototype, "offsetParent", { get() { return {}; }, configurable: true });
    let btnClicked = 0;
    w.document.querySelector("#phoneloginForm button").addEventListener("click", () => btnClicked++);
    w.chrome = {
      runtime: { id: "t",
        sendMessage: msg => { sent.push(JSON.parse(JSON.stringify(msg)));
          if (msg.type === "GET_CREDENTIALS") return Promise.resolve({ ok: true, username: "13800000000", password: "pw#123", autoRelogin: true, configured: true });
          return Promise.resolve({ ok: true }); },
        onMessage: { addListener() {} } },
      storage: { local: { get: async () => ({ enabled: true }) }, onChanged: { addListener() {} } },
    };
    w.eval(read("lib/logger.js")); w.eval(read("content/adapter-chaoxing.js")); w.eval(read("content/login-handler.js"));
    await sleep(3000);
    ok(w.document.getElementById("phoneName").value === "13800000000" && w.document.getElementById("phonepassword").value === "pw#123",
      "门户登录页自动填表", w.document.getElementById("phoneName").value);
    ok(btnClicked === 1, "自动点击登录按钮", btnClicked);
    ok(sent.some(m => m.type === "AUTO_LOGIN_SUBMITTED"), "提交后上报 AUTO_LOGIN_SUBMITTED（供重登回跳）");
    ok(sent.some(m => m.type === "NOTIFY" && m.message.indexOf("滑块") >= 0), "提示可能需要滑块验证码");
  }

  console.log("\n=== DOM 测试结果: " + pass + " 通过, " + fail + " 失败 ===");
  process.exit(fail ? 1 : 0);
})();
