# 智慧树自动刷课 (zhihuishu-auto)

一款轻量、纯净、无需配置题库的 **Chrome / Edge 浏览器扩展（Manifest V3）**，同时支持：

- 旧版智慧树共享课学习页：`studyvideoh5.zhihuishu.com/stuStudy?recruitAndCourseId=...`
- 新版 AI 智慧课程学习页：`ai-smart-course-student-pro.zhihuishu.com/learnPage/:courseId/:nodeUid/:classId`
- 知识点练习 H5 页：`studentexamcomh5.zhihuishu.com/studentReviewTestOrExam/...`（`foAiRun=1&point=1`，即「知识点掌握度 → 去提升」）
- 融合共享课 / 智慧慕课 H5 学习页：`studywisdomh5.zhihuishu.com/study/index?recruitAndCourseId=...`
- 作业 / 章节测试 H5 做题页：`onlineexamh5new.zhihuishu.com/stuExamWeb.html#/webExamList/dohomework/{recruitId}/{stuExamId}/{examId}/{courseId}/{schoolId}/{meetCourseType}`（如 `.../dohomework/479677/erQdr4a1/e94pvD7w/1000154563/413/0`）

除安全验证识图与作业/章节测试答题会按你配置的接口地址直接请求你填写的 AI 服务外，所有逻辑均在本地浏览器运行，不收集、不上传任何个人数据，仅使用 `chrome.storage.local` 保存开关配置与本地统计（答案库保存在页面 `localStorage`）。

---

## ✨ 功能特性

- **自动播放与静音**：进入课程页后自动静音并开始播放，遇到缓冲、意外暂停或习惯提醒弹窗时自动恢复。
- **弹题自动满分作答**：直接从页面 Vue 实例数据中读取标准答案（`result === 1`），支持单选题、多选题、判断题及多题连弹，作答后安全关闭弹窗并继续播放。
- **未满进度自动重播补刷**：当视频播放到末尾但实际结算进度未达标（例如只结算到 `74%`、右侧目录未出现蓝色完成对勾 `.time_icofinish`）时，自动从 `00:00` 重新播放当前小节，直到拿到完成对勾并落库保存后再切换下一集。
- **自动过安全验证（网易易盾 3D 立体字点选）**：当提交进度偶发触发 `code === -12`（「请完成安全验证」弹窗，如“请点击灰色大写U”）时，自动截取 `320×160` 验证码背景图与提示文案，调用你配置的 AI 视觉大模型（支持硅基流动 Qwen2.5-VL、DeepSeek Vision、阿里云百炼、智谱 GLM-4V 及任意 OpenAI 兼容多模态接口）定位目标字符坐标，并通过易盾内部组件模拟真实人类贝塞尔鼠标轨迹完成点击验证与自动续播。
- **自动切换未完成章节**：当前小节完成后自动切换到下一未完成小节；打开页面时若默认停留在已完成小节，自动跳转到第一个未完成小节（自动跳过「平时测试」等非视频项）。
- **后台 / 最小化防暂停与计时补偿**：伪装页面前台可见与焦点状态，并利用媒体线程 `timeupdate` 事件补偿后台标签页 `setInterval` 节流，防止后台挂机时学习时长少记。
- **内置反检测保护**：接管页面 `stuStudy` Vue 组件实例与原生函数自检，彻底规避「检测到异常脚本」拦截。
- **新版 AI 智慧课程页面适配**：自动识别 `ai-smart-course-student-pro.zhihuishu.com/learnPage/...` 页面（Vue 3 + Element Plus + ablePlayer4），按知识点资源卡片完成状态（`.finished-icon` / 平台 80% 完成规则）自动重播未完成视频、切换下一资源与下一知识点；支持自动处理「AI 随堂检测」弹窗；自动跳过已完成或前面遗漏的知识点。
- **知识点练习 H5 自动作答（v0.8.3）**：从学习页「知识点掌握度 → 去提升」进入的 `studentexamcomh5.zhihuishu.com/studentReviewTestOrExam/...` 练习页（`foAiRun=1&point=1`），自动抓取题目与答案、逐题调用 `saveAnswer` 保存、`submitAI` 提交，并在提交后回到知识点掌握度页，无需手动作答。
- **学习页一键后台批量刷题（v0.9.0）**：无需逐个点击「去提升」跳转，停留在新版 AI 智慧课程学习页，点击弹窗「一键刷有题知识点」（或勾选「进入学习页自动批量刷题」），自动扫描整门课所有章节/知识点、筛出有题的知识点，并在后台直接调用页面同款加密接口依次完成「打开练习 → 逐题作答保存 → 提交 → 刷新掌握度」，支持「每个知识点刷一遍」与「刷到满掌握度（最多 8 轮）」两种模式，右下角 HUD 实时显示进度并可随时停止。
- **学习页一键后台刷视频/知识点（v0.9.1）**：延续「直接完成」的接口能力，点击弹窗「一键刷视频/知识点」（或勾选「进入学习页自动刷视频/知识点」），无需播放视频、无需逐个切换/刷新知识点页面，自动读取整门课知识点列表并逐个知识点查询资源：非视频资源调用 `completed` 直接完成，视频资源复刻页面每 10 秒一次的学习时长上报直到服务端入账；已学完的资源自动跳过，单个视频失败不会阻塞后续资源，HUD/弹窗显示当前知识点、资源进度、成功/失败数，可随时停止。与批量刷题串行（都勾选时先刷视频再刷题），执行期间暂停页面自动切换，避免整页刷新打断后台任务。
- **智慧树 H5 学习页自动刷视频+弹题（v0.9.2）**：打开 `studywisdomh5.zhihuishu.com/study/index?recruitAndCourseId=...` 后，点击弹窗「一键刷 H5 视频+弹题」（或勾选「进入 H5 学习页自动刷视频+弹题」），自动读取整门课视频列表与学习进度，跳过已完成视频，对未完成视频调用页面同款加密接口 `/learning/prelearningNote` + `/learning/saveDatabaseIntervalTimeV2` 逐段（默认 10 秒一段、6 倍速 ≈ 1.6 秒一段）上报学习时长，每个视频结束后以服务端 `watchState/studyTotalTime` 回查确认完成；同时读取 `/popupAnswer/loadVideoPointerInfo` 弹题点，调 `/popupAnswer/lessonPopupExam` 取题并按服务端下发的正确选项（`result === "1"`）自动提交（批量提交失败自动回退逐题接口），已完成视频也会补做未答/答错的弹题。运行期间强制暂停页面播放器避免触发「多窗口观看（code -10）」，右下角 HUD 显示视频进度、已看/总秒、分段与弹题数，可随时停止；因外部考试页一次性提交且有滑块/重做限制，**章测试不自动完成**。
- **作业 / 章节测试 H5 自动作答（v0.9.3 / v0.9.4 修复单题保存 / v0.9.5 直接抓答案）**：打开 `onlineexamh5new.zhihuishu.com/stuExamWeb.html#/webExamList/dohomework/...` 做题页后，点击弹窗「一键作答并交卷」（或勾选「进入作业做题页自动作答」），自动读取整卷题目（含组合题子题），逐题求答案。**答案优先「直接抓」**（v0.9.5）：① 试卷数据自带的标准答案字段（`isCorrect/isAnswer/result/answer/rightAnswer/correctAnswer` 等）；② 平台「查看解析」同款接口 `/exam/getAllQuesitonAnalysis` 返回的标准答案（作答前先试一次，能拿到就完全不调用 AI）；③ 本地答案库 `zhs_homework_bank_v1`；三者都没有才调用 AI 文本模型。选项乱序时按选项内容 / 选项 id 反查当前选项 id。弹窗新增「作业仅抓答案（不调用 AI）」开关，勾选后完全不调用 AI，抓不到答案的题跳过；若整卷都没抓到答案则报错且不交卷。随后按页面同款加密接口逐题单独保存 `/answer/saveStudentAnswer`（平台禁止一次提交多题，每次只提交当前 1 题），全部完成后 `/answer/submit` 交卷，回查得分与每题对错并写回答案库；交卷后还会再抓一次平台解析答案补全答案库（下次重做直接命中）。右下角 HUD 实时显示题号、题型、已保存、跳过已答、AI / 答案库命中数、不支持 / 失败数；支持安全验证暂停后手点「继续」续跑、随时停止（不交卷）；取消勾选「作业作答后自动交卷」则只保存不交卷。9 完形 / 10 听力 / 11 自定义题型暂不支持，自动跳过并计数。

---

## 📦 安装方法

> **环境要求**：Chrome 111+ 或 Edge 111+（依赖 Manifest V3 的 `world: "MAIN"` 内容脚本支持）。

### 1. 获取源码

克隆本仓库，或在页面右上角点击 **Code → Download ZIP** 下载并解压到本地任意目录：

```bash
git clone https://github.com/Troy0408/zhihuishu-auto.git
```

### 2. 加载扩展

#### Chrome 浏览器
1. 地址栏输入 `chrome://extensions` 并回车。
2. 打开右上角的「**开发者模式**」。
3. 点击左上角「**加载已解压的扩展程序**」，选择解压后的 `zhihuishu-auto` 文件夹。
4. 点击浏览器右上角拼图图标，将「**智慧树自动刷课**」固定到工具栏。

#### Edge 浏览器
1. 地址栏输入 `edge://extensions` 并回车。
2. 打开左侧或左下角的「**开发人员模式**」。
3. 点击「**加载解压缩的扩展**」，选择解压后的 `zhihuishu-auto` 文件夹。
4. 将扩展图标固定到工具栏。

---

## 🚀 使用说明

1. 登录智慧树，进入课程视频学习页：
   - 旧版共享课：`https://studyvideoh5.zhihuishu.com/stuStudy?recruitAndCourseId=...`
   - 新版 AI 智慧课程：`https://ai-smart-course-student-pro.zhihuishu.com/learnPage/...`
   - 融合共享课 / 智慧慕课 H5 学习页：`https://studywisdomh5.zhihuishu.com/study/index?recruitAndCourseId=...`（进入后点击弹窗「一键刷 H5 视频+弹题」或勾选自动开关，页面右下角出现 `#zhs-wisdom-hud` 进度面板）
   - 作业 / 章节测试做题页：`https://onlineexamh5new.zhihuishu.com/stuExamWeb.html#/webExamList/dohomework/...`（先在弹窗配置 AI 文本模型 API Key；进入后点击弹窗「一键作答并交卷」或勾选「进入作业做题页自动作答」，页面右下角出现 `#zhs-homework-hud` 进度面板）
2. 插件会自动接管播放器与章节/知识点状态；点击工具栏上的扩展图标可查看当前运行状态（如 `播放中 3:20 / 11:14 · 结算进度 74%` 或 `· 已完成✓`）。
3. 挂机期间可自由切换到其他标签页或最小化浏览器窗口。
4. 更新扩展后请**刷新已打开的课程页面**，确保新版内容脚本注入成功。

### 面板配置项

| 选项 | 默认值 | 说明 |
| :--- | :---: | :--- |
| **总开关** | 开启 | 关闭后插件暂停一切自动操作 |
| **自动静音** | 开启 | 自动将视频设为静音，防止挂机声音打扰并确保浏览器允许自动播放 |
| **播完自动下一节** | 开启 | 当前小节结算完成（出现对勾）后自动切换到下一节 |
| **跳过已完成章节** | 开启 | 自动跳过已带对勾图标（`.time_icofinish`）的小节 |
| **切后台/最小化继续播** | 开启 | 伪装页面可见性与焦点，并自动关闭「学前必读」「弹图」「学习习惯提醒」等阻断弹窗 |
| **自动答弹题** | 开启 | 自动作答播放期间弹出的测验题并安全关闭弹窗 |
| **答题策略** | 自动选正解 | 「自动选正解（推荐）」直接读取选项 `result === 1` 满分作答；「随机选」在无标记时随机选择 |
| **页面右下角状态角标** | 关闭 | 开启后在视频页右下角显示小型运行状态提示 |
| **自动过安全验证（AI 视觉）** | 开启 | 配置 AI 视觉模型 API Key 后，自动识别并点击网易易盾 3D 立体字符安全验证弹窗 |
| **知识点练习自动作答（H5）** | 开启 | 打开「去提升」H5 练习页时自动作答并提交；关闭后练习页只显示未启用状态，不再请求任何接口 |
| **进入学习页自动刷视频/知识点** | 关闭 | 进入新版 AI 智慧课程学习页约 6 秒后，自动在后台完成整门课未完成的视频/课件等资源（不跳页面、不刷新），完成后知识点自动达标；同一标签页会话内同一课程只自动触发一次（`sessionStorage['zhs_video_batch_auto_done']`） |
| **进入学习页自动批量刷题** | 关闭 | 进入新版 AI 智慧课程学习页约 6 秒后，自动在后台扫描整门课有题知识点并依次作答提交（不跳转页面）；同一标签页会话内同一课程只自动触发一次（`sessionStorage['zhs_batch_auto_done']`，切换知识点整页刷新也不会重复刷），需要再次执行可点手动按钮或新开标签页 |
| **批量刷题模式** | 每个知识点刷一遍 | 「每个知识点刷一遍」：对掌握度未满的有题知识点各刷 1 轮；「刷到满掌握度」：同一知识点反复作答最多 8 轮直到掌握度 100%（连续 2 轮无提升会提前停止该知识点） |
| **一键刷视频/知识点 / 一键刷有题知识点 / 停止** | — | 在新版学习页手动启动整门课视频/资源批量完成、有题知识点批量刷题，或停止当前批量任务；仅 `ai-smart-course-student-pro.zhihuishu.com/learnPage/...` 页面生效，其它页面会提示无法连接 |
| **进入 H5 学习页自动刷视频+弹题** | 关闭 | 打开智慧树 H5 学习页（`studywisdomh5.zhihuishu.com/study/index?recruitAndCourseId=...`）后自动开始刷视频并提交弹题；同一页面只会自动触发一次，完成后不再重复 |
| **一键刷 H5 视频+弹题 / 停止** | — | 在 H5 学习页手动启动整门课视频（默认 6 倍速、10 秒一段）与弹题自动提交，或停止当前任务；仅 `studywisdomh5.zhihuishu.com/study/...` 页面显示这组按钮 |
| **进入作业做题页自动作答** | 关闭 | 打开作业 / 章节测试做题页（`onlineexamh5new.zhihuishu.com/... #/webExamList/dohomework/...`）后自动开始读题、作答、保存并交卷；同一页面只会自动触发一次，完成后不再重复 |
| **作业作答后自动交卷** | 开启 | 勾选时全部题目保存后自动 `/answer/submit` 交卷（**不可逆**，交卷后无法修改）；取消勾选则只逐题保存不交卷，由你在页面核对后手动提交 |
| **作业仅抓答案（不调用 AI）（v0.9.5）** | 关闭 | 勾选后答题只使用「平台解析接口抓到的标准答案 + 本地答案库」，完全不调用 AI；抓不到答案的题跳过，整卷都没抓到则报错且不交卷。适合不想消耗 AI 额度时使用 |
| **一键作答并交卷 / 一键作答（仅保存） / 停止** | — | 在作业做题页手动开始（按钮文案随「作业作答后自动交卷」切换）或停止当前作答（停止后已保存题目保留、**不会交卷**）；仅 `onlineexamh5new.zhihuishu.com/... dohomework` 页面显示这组按钮 |
| **文本答题模型（v0.9.3）** | 空（复用视觉模型） | 作业 / 章节测试答题使用的 OpenAI 兼容文本模型名（如 `deepseek-chat`、`Qwen/Qwen2.5-72B-Instruct`），留空则复用上方的视觉模型；与视觉模型共用 API Base URL 与 API Key |

---

## 🛠️ 技术原理与防检测机制

智慧树课程学习页（`stuStudy.js` + `app.js`）包含 5 处针对自动化脚本的检测：

1. **弹题选项点击检测（`topicClick`）**：检查点击事件对象的 `e.isTrusted && e.clientX && e.clientY`，普通脚本派发的合成 `MouseEvent`（`isTrusted: false`）会被静默忽略。
2. **弹题关闭按钮检测（`closeTest`）**：检查 `false !== e.isTrusted`，一旦用合成事件点击「关闭」按钮，立即触发 `this.notTrustScript()`，弹出「检测到异常脚本」警告并强制跳回首页。
3. **章节列表点击检测（`videoClick`）**：检查末尾参数是否为 `PointerEvent` 且 `isTrusted === false`。
4. **播放器容器捕获监听（`#container`）**：在捕获阶段监听 `click` 事件，发现 `!e.isTrusted` 即报警拦截。
5. **定时环境自检（`checkout`）与倍速检测（`onTime`）**：每 60 秒利用页面头部冻结的 `window.originFunction.FunctionToString` 校验 `XMLHttpRequest`、`XMLHttpRequest.prototype.open`、`Element.prototype.addEventListener` 是否为原生 `[native code]`、检查 `window.OCS` 是否存在，以及校验 `video.playbackRate <= 1.8`。

### 旧版共享课（studyvideoh5.zhihuishu.com）的解决方案

- **Vue 实例级原生调用（[src/main-world.js](src/main-world.js)）**：
  - 在页面 `mounted` 钩子抹除 `.video-study.__vue__` 之前拦截并保存 `stuStudy` Vue 组件实例（同时支持从 `#app.__vue__.$children` 递归检索）。
  - 将实例上的 `notTrustScript`、`collectLog`、`checkout`、`checkoutNotTrustScript` 置空并清理 `checkTimer` 定时器。
  - **弹题作答与关窗零合成事件**：直接读取 `vm.topicInfo.lessonTestQuestionUseInterfaceDtos` 中的题目选项，调用 `vm.topicClickQot(opt, 1)` 完成作答，随后调用 `vm.closeTest({ isTrusted: true })` 关闭弹窗。
  - **章节切换零合成事件**：直接调用 `vm.videoClick(...)` 切换小节（与平台自带的 `videoNext()` 完全一致）。
- **`document_start` 原生函数保护**：
  - 在页面内联 `<script>` 冻结 `window.originFunction` 之前保护 `Function.prototype.toString` 与 `window.OCS`，即使浏览器同时安装了沉浸式翻译、篡改猴等会改写 `XMLHttpRequest` 或 `addEventListener` 的扩展，也不会误触平台的 60 秒环境自检。
- **`#container` 捕获阶段护栏**：
  - 在 `window` 捕获阶段拦截一切落入 `#container` 内部的非可信点击，先于播放器容器自身的监听器执行。

### 新版 AI 智慧课程（ai-smart-course-student-pro.zhihuishu.com/learnPage/...）的适配

新版为 Vue 3 + Element Plus + ablePlayer4 架构，页面自身每 10 秒调用 `/studyRecord/report` 上报学习进度，旧版 `stuStudy` 实例不复存在，扩展改为纯 DOM + 播放器驱动：

- **页面识别**：`manifest.json` 同时匹配 new 域名与 `*/learnPage/*` 路径；`app.js` 启动时自动识别 `new` 平台并走新版主循环。
- **目录与完成状态**：
  - 个性化目录：`.list-container .list-item[data-node-uid]`，当前项 `.is-selected`，进度文案「资源 x / y」
  - 章节模式：`.section-item-collapse-info`，当前项 `.active`，进度文案「必学 x / y」/ 完成图标
  - 资源卡片：`.basic-info-video-card-container`，当前资源 `.active`；已完成卡片为 `.finished-icon` 内含「已完成」，而未完成视频卡片同样是 `.finished-icon`（蓝底，内部显示「45%」这类进度百分比），扩展按内部文案区分，避免把进度误判为完成
- **自动播放与补刷**：绑定 `#videoContStudy video` / `#videoContainer video`；播放结束若当前资源未完成且未达到 80% 规则则从头重播，完成后自动点击下一未完成资源，资源全部完成后自动切换下一未完成知识点。
- **视频加载与观看进度保护**：
  - 页面上没有视频播放器（未选中资源、播放器初始化失败或无片源）时，自动点击当前/第一个未完成资源卡片让页面重建播放器（带冷却与次数限制，不点击目录节点）；
  - 出现视频元素但超过 6 秒仍无片源时同样尝试重开资源卡片；
  - 记录本次会话真实观看进度：只有当视频从较低位置真实推进到 80% 以上（至少推进 20%，上限按 30 秒计）才触发「80% 视为完成」兜底；若页面把续播点直接定位到接近末尾，会自动从头重播，避免没看却被误判完成。
- **「直接完成」模式（实验性，默认关闭）**：弹窗勾选「直接完成（不播放，实验）」后，扩展会通过页面自身的加密通道（`window.labc` / `window.yxyz`）复刻页面自己的学习上报逻辑，对当前知识点的未完成资源写入完成状态，不实际播放视频：
  - 先请求 `/resources/list-knowledge-resource` 获取当前知识点资源列表，并用 `/resources-lab/get-video-time` 获取每个视频的真实时长；
  - 非视频资源：调用页面标记完成时使用的 `/studyRecord/completed`（+ `/studyRecord/study`）；
  - 视频资源：复刻播放器每 10 秒一次的 `/studyRecord/study`（`studyFileType:1`）与 `/studyRecord/report`（`studyTotalTime:10`、`lastWatchTime` 从 0 逐步推进到片尾、`nodeType:0`、`fileId` 为数字 `resourcesFileId`），先尝试一次大额上报，若服务端未入账则按 10 秒一步逐条补报累计学习时长，每 5 步回查一次资源状态，达标即停；
  - 请求完成后刷新页面由服务端状态确认；若刷新后知识点仍未完成，本知识点自动回退为正常播放并记住不再重试（`sessionStorage`），避免死循环；
  - 当前知识点完成后沿用正常逻辑自动跳到下一个未完成知识点循环处理。
- **AI 随堂检测**：检测 `.ai-classroom-quiz-dialog` 弹窗，自动选择选项并提交；等待反馈后点击「明白了，继续学习」，异常时回退到「暂时跳过」避免阻塞视频。
- **跨资源/知识点切换与防刷新保护**：直接点击资源卡片与目录节点触发页面自身的选中与路由切换逻辑（点击目录节点页面会整页 reload，扩展自动重新接管）。所有目录节点跳转必须经过安全层：
  - 当前知识点未完成时不跳到其他知识点；视频/资源尚未渲染时绝不点击目录节点；
  - 完成判定双保险：目录节点显示「资源 x / y」全部完成，**或**当前知识点下所有资源卡片都已显示「已完成」（目录计数可能滞后于资源状态，直接用资源卡片作为本地证据，避免刷完停在原地）；
  - 绝不点击当前已选中的节点（新版页面点击任意目录节点都会 reload，点当前节点会造成无限刷新）；
  - 跳转冷却与回环保护记录写入 `sessionStorage`（reload 后仍有效）：每次跳转后 12 秒内不再切节点；10 分钟内重复把同一个节点作为跳转目标则判定为回环，暂停自动切换 3 分钟。**不再限制正常的顺序向后推进次数**，快速刷课（如「直接完成」每十几秒完成一个知识点）不会被误熔断。

### 学习页一键后台刷视频/知识点（v0.9.1）的实现

`main-world.js` 复用「直接完成」的加密与接口封装，但不再只处理当前知识点、也不再刷新页面，而是由批量状态机 `task: 'video'` 一次跑完整门课：

1. 调用 `/knowledge-study/get-course-knowledge-dic` 取得整门课知识点列表（与批量刷题同一份字典）；
2. 对每个知识点用 `{courseId, classId, knowledgeId}` 调用 `/resources/list-knowledge-resource`，筛选 `studyStatus !== 1` 的待完成资源；没有待完成资源的知识点直接标记完成；
3. 对每个待完成资源：
   - 先用非视频通道 `/studyRecord/completed` + `/studyRecord/study`（`studyFileType: 2`），回查资源列表 `studyStatus` 确认是否入账；
   - 未入账则按视频通道处理：时长依次取资源 `resourcesTime`、`/resources-lab/get-video-time`、`/resources/get-node-resources-detail`，当前知识点可兜底读取播放器时长；先试一次大额 `/studyRecord/study` + `/studyRecord/report`（S1），再按每步 10 秒、`lastWatchTime` 逐步推进到片尾逐条补报（S2，`studyTotalTime: 10`），仍失败则 `completed` + 末尾 report 兜底（S3）；每一步都会回查服务端状态，达标即停；
   - 每个资源间隔约 120ms，停止按钮可在视频补报循环中途立即中断（`batchStop` 会在每步检查）；
4. 单个资源失败只记入失败数并继续下一个，最终生成「处理 x/y 个知识点（完成资源 a 个，失败资源 b 个）」汇总；`totalResourceDone / totalResourceFailed / completedNodes` 同时显示在弹窗状态与右下角 HUD；
5. 批量任务（刷视频或刷题）执行期间 `app.js` 暂停页面自动播放/切换/「直接完成」控制，避免点击目录节点触发整页刷新打断后台任务；弹窗同时提供「进入学习页自动刷视频/知识点」开关，进入页面约 6 秒后自动启动一次，执行完视频后若同时开启自动刷题会按冷却时间继续刷题。

### 智慧树 H5 学习页（studywisdomh5）视频与弹题自动刷（v0.9.2）的实现

`studywisdomh5.zhihuishu.com/study/index?recruitAndCourseId=...` 是 Vue 3 SPA（融合共享课 / 智慧慕课 H5），视频学习与弹题全部走 `https://studyservice-api.zhihuishu.com/gateway/t/v1`，除 `courseId` 外全部字段封装在 `secretStr` 密文中：

- **加密通道**：页面 `https://base2.zhihuishu.com/js/4.js` 暴露 `window.l0a1b2c(kind)`（异步取密钥，`studyservice-api` 对应编号 `11`）与 `window.y9x8y7z(data, key)`（AES-128-CBC/PKCS7 → base64）。`wisdom-world.js`（MAIN world）直接用这两个页面全局函数加密，请求为 `POST application/x-www-form-urlencoded`：`secretStr=<密文>&dateFormate=<毫秒时间戳>`，密文 JSON 内部同样带 `dateFormate`，`credentials: 'include'` 自动携带按域 Cookie。
- **视频进度上报**（复刻页面 `videoPlay` 组件每 10 秒一段的节奏）：
  1. `/learning/queryCourse` `{recruitAndCourseId}` → `recruitId / courseInfo.courseId / isApply / studyStatus`；`/learning/videolist` `{recruitAndCourseId}` → 章节与大节/小节（`ishaveChildrenLesson > 0 && videoSmallLessons.length` 时按小节展开，否则按大节）。
  2. `/learning/queryStuyInfo` `{recruitId, lessonIds[], lessonVideoIds[]}` → `data.lesson[id]`（大节）与 `data.lv[id]`（小节）的 `watchState / studyTotalTime`，`watchState === 1 || studyTotalTime >= videoSec` 记为已完成并跳过。
  3. `/learning/prelearningNote` `{ccCourseId, chapterId, isApply, lessonId, lessonVideoId?, recruitId, videoId}` → 取 `data.studiedLessonDto.id` 作为学习令牌（`zwsds = base64(token)`），并以返回的 `studyTotalTime` 续播。
  4. 每段 `end = min(videoSec, watched + span)` 调 `/learning/saveDatabaseIntervalTimeV2`（`span` 默认 10）：
     - `ewssw`（watchPoint）：固定 `0,1` 前缀 + 本段 `[end-span, end)` 每秒 `Math.round(second / 5) + 2`；
     - `sdsew`（playingEncrypt）：`[recruitId, lessonId, lessonVideoId(无则0), videoId, chapterId, String(studyStatus), 本段秒数, 累计秒数, "HH:MM:SS", uuid + "zhs"]` 用 `;` 连接后逐字符与 `zzpttjd` 异或、转 hex 补足两位取末四位（即 `slice(-4)`，2/3/4 位不定长）拼接；`uuid` 取 Cookie `CASLOGC.uuid`，取不到时回退 `/login/getLoginUserInfo`；
     - `zwsds`、`courseId` 同上；段间等待 `span / speed`（默认 6 倍速 ≈ 1.6 秒），`speed` 可调 1~30。
  5. 每个视频结束后重新调 `/learning/queryStuyInfo` 以服务端 `watchState/studyTotalTime` 确认完成，未入账计入失败但不阻塞后续视频。
  6. 错误码：`-10`「疑是多窗口观看」、`-12` 易盾验证、`-9` 学习已结束均视为致命错误立即终止并提示；其它错误自动退避重试最多 5 次；HTTP/业务 401/403 清空密钥缓存并提示登录失效。
- **视频弹题**：
  1. `/popupAnswer/loadVideoPointerInfo` `{lessonId, recruitId, courseId, lessonVideoId?}` → `data.questionPoint[].{timeSec, questionIds}`（也可在 `configData.questionIds`），按时间排序，只保留 `0 < timeSec <= videoSec + 1` 的点；
  2. 播放进度跨过 `timeSec` 时（续播前已跨过的先补做，视频结束后剩余点兜底）调 `/popupAnswer/lessonPopupExam` `{lessonId, questionIds, time, date, lessonVideoId?}` → `data.lessonTestQuestionUseInterfaceDtos[]`，每个 `testQuestion.{questionId, questionOptions[].{id, result}}` 中 `result == "1"` 的选项为正确项（无 `result` 时回退 `zAnswer.answer`），按选项原顺序用 `,` 连接作为 `answer`；`zAnswer.answer` 已与正确答案相同则跳过不重复提交，答错则重新提交正解；
  3. 优先 `/popupAnswer/batchSaveLessonPopupExamSaveAnswer` `{result:[{courseId, recruitId, testQuestionId, lessonId, lessonVideoId?, answer, isCurrent: 1}]}`，失败自动回退逐题 `/popupAnswer/saveLessonPopupExamSaveAnswer` `{courseId, recruitId, testQuestionId, isCurrent: "1", lessonId, lessonVideoId?, answer, testType: 0}`；
  4. 已完成视频也会在开始阶段补做全部弹题点（已答对的跳过）。
- **防多窗口与 HUD**：运行期间每 1.2 秒强制 `ablePlayerX('container').pause()` 与 `#container video.pause()`，避免页面自身播放触发 `-10`；视频串行处理、间隔 0.8~1.6 秒随机。`wisdom-world.js` 通过 `REQ_EVENT='__zhs_wisdom_req__'` 与 `data-zhs-wisdom-req/res` 属性同步桥暴露 `ping / getState / start / stop`，`wisdom-app.js`（ISOLATED）负责 `#zhs-wisdom-hud`、`ZHS_GET_STATUS / ZHS_WISDOM_START / ZHS_WISDOM_STOP` 消息与 `settings.autoWisdom` 自动启动（同一页面仅自动触发一次）。
- **已知限制**：
  - 章测试 / 作业入口指向外部 `exam.zhihuishu.com` / `onlineexamh5new.zhihuishu.com`（`studentExamDto.state === 4` 已上交、`state === 3` 仅可查看），走另一套 `studentexam-api` 协议，且为一次性提交、带滑块风控与重做限制，本扩展**不自动完成**，需要时请手动打开该考试页完成；
  - 触发易盾（`code -12`）或人脸/拍照类弹窗（页面 `isSlide/isFace`）时脚本无法代为验证，会终止并提示人工处理；
  - 仅适配 `studywisdomh5.zhihuishu.com/study/...`；`xfwisdomh5.zhihuishu.com/study/:id` 是另一套前端与接口，未适配；
  - 依赖页面全局 `window.l0a1b2c / y9x8y7z`，页面尚未加载完成时启动会提示刷新；建议先在一门小课程上试跑确认课程结构与进度入账正常。

### 作业 / 章节测试 H5（onlineexamh5new）自动作答（v0.9.3）的实现

做题页 `onlineexamh5new.zhihuishu.com/stuExamWeb.html#/webExamList/dohomework/{recruitId}/{stuExamId}/{examId}/{courseId}/{schoolId}/{meetCourseType}` 是 Vue SPA，接口统一走 `https://studentexam-api.zhihuishu.com/studentExam/gateway/t/v1`，请求为 `POST application/x-www-form-urlencoded` 的 `secretStr=...`（payload **不带** `dateFormate`），由页面 `window.labc(3)` 取密钥、`window.yxyz(payload, key)` 加密，`credentials: 'include'` 携带 Cookie；响应形如 `{status, rt, code?}`。扩展通过 `homework-world.js`（MAIN world）走接口、`homework-app.js`（ISOLATED）做 HUD 与消息桥：

- **加载与缓存**：`answer/hasAnswer` 判断是否已有作答（`rt === 1`），有则用 `answer/getStuAnswerInfoNew` 取回已保存答案，这些题自动跳过并计入「跳过已答」。
- **试卷结构**：`student/doHomework`（`{recruitId, examId, studentExamId: stuExamId, schoolId, courseId}`）返回 `rt.examBase.workExamParts[].questionDtos[]`；`questionChildrens` 中的组合题子题递归展开为独立题目，题干带上父题干作为上下文，`eid` 缺失的条目跳过。
- **题型与保存格式**：
  - 选择类（1 单选、2 多选、14 判断）：保存项 `{examId, recruitId, stuExamId, eid, answer, schoolId, deviceId, examType, fromType: 3, dataIds: "", questionType}`；多选答案为若干选项 id 用 `,` 连接；`deviceId` 取 `localStorage.DEVICE_CODE.deviceId`，`examType` 取 `setGoErweimaObj.examType`；
  - 顶层填空题（3 及同类文本题型，非子题）：同上完整字段但 `questionType: 3`；
  - 子题 / 简答类（`questionChildrens` 递归出的填空、简答 4/6/13）：精简字段 `{recruitId, examId, stuExamId, eid, answer, dataIds: "", questionType: 3}`；
  - 9 完形、10 听力、11 自定义题型暂不支持，跳过并计入 `unsupported`。
  - 页面 `localStorage` 同步维护 `stuExamAnswer{stuExamId}`（按 `eid` 合并的累计数组）与 `achieveCount{stuExamId}`，`sessionStorage.recruitId` 与页面保持一致。
- **答案来源**：先查本地答案库 `localStorage['zhs_homework_bank_v1']`——键为「题型 + 归一化题干 + 父题干 + 排序后的选项内容」的哈希，**不依赖选项顺序/选项 id**，回填时按选项内容反查当前选项 id；只复用曾回查判对（`ok === true`）的记录；未命中时把题干、上下文材料、选项（`A. 内容` 逐行）、上次被判错的选项提示拼成 prompt，经 `homework-app` 的 `__zhs_homework_ai_req__` 桥转给 background `ZHS_AI_CHAT` 调用 OpenAI 兼容 `chat/completions`（模型优先级：消息指定 → `settings.aiTextModel` → `settings.aiModel`；temperature 0.1，deepseek 自动附 `thinking: {type: 'disabled'}` 并在 400 时去掉重试）。AI 输出约定为 JSON `{"answer":"B"}` / `{"answer":["A","C"]}`，解析时支持字母、字母串、数字序号与内容匹配，映射到当前乱序后的选项 id；解析失败重试一次，仍失败则跳过该题并计入 `failed`。
- **保存与交卷**：逐题调用 `answer/saveStudentAnswer`（`{stuExamAnswer: JSON.stringify([当前题]), recruitId}`——**每次只提交当前 1 题**，`status === 200 && rt.statu === 1` 为成功，题间随机 0.9~2 秒间隔；`status: -1 && msg: 2` 视为需退避，最多重试 3 次）；`localStorage` 的 `stuExamAnswer{stuExamId}` 仍保存累计数组供页面回显，但请求体不能带累计数组（实测长度 > 1 会被平台拒绝：`msg: 禁止批量保存答案`），因此交卷前也不再整体保存；全部题目保存成功后直接调用 `answer/submit`（`{recruitId, examId, stuExamId, achieveCount}`，`rt.statu === 1/0` 成功，`-1` 视为已提交；`"试卷已提交,不能继续答题"` 视为已提交）。
- **回查与答案库回写**：交卷后 `student/lookHomework` 取 `rt.score` 与 `examBase`，再 `answer/getStuAnswerInfo`（`questionIds` 传全部 `eid`，兼容返回数组或 `eid → 对象` 映射）逐题核对 `isCurrent` / `score`，统计对/错题数，并把 `ok = true/false` 与错误选项写入答案库 `wrong` 列表；后续再遇到同题答错过的，会在 prompt 中提示「之前有人选择 … 被判错」。
- **安全验证与异常处理**：接口返回 `code === -12`、`rt.statu === -10/-20` 或其它非 1 状态时判定触发网易易盾安全验证，脚本**暂停并进入 `captcha` 阶段**（不代点验证码），HUD/弹窗提示「请在页面完成验证后点继续」；用户手动完成验证后点击 HUD「继续」（或弹窗「继续作答」/再次「一键作答」），已保存题目由服务端 `getStuAnswerInfoNew` 自动跳过，从剩余题目续跑。登录失效（HTTP 401/403 或 `status: 401/-3`）提示刷新重新登录；HTTP 422 或提示含滑块/验证时提示风险拦截。停止按钮立即中断循环，已保存题目保留、**不交卷**。
- **防页面反脚本检测**：做题页会定时执行 `isAllNative()` 检查 `XMLHttpRequest / open / attachShadow / JSON.parse / getSelection / call / apply / bind` 等是否为原生实现，失败会弹出「检测到异常脚本」并 `window.close()`。扩展的 `homework-world.js` 不包装、不劫持任何原生对象与原型，只发起自己的 `window.fetch` 请求，因此不会破坏原生性检查；同时也不通过点击 DOM 选项作答，避免引入合成事件。
- **消息与开关**：`ZHS_GET_STATUS` 返回 `platform: 'homework'` 与 `homework` 状态对象；`ZHS_HOMEWORK_START {submit}` / `ZHS_HOMEWORK_STOP` 控制作答与停止（`submit === false` 只保存不交卷）；`settings.autoHomework` 控制进入做题页自动开始，`settings.homeworkSubmit` 控制是否自动交卷（默认开启）。
- **已知限制与提醒**：
  - **自动交卷不可逆**：交卷后无法修改答案、通常也不能重做；不放心时请取消勾选「作业作答后自动交卷」（或点击「一键作答（仅保存）」），在页面核对后再手动提交；
  - 9 完形、10 听力、11 自定义题型未适配，会自动跳过并在 HUD/汇总中显示数量；
  - 主观题（简答/问答）由 AI 生成文本答案，不保证与标准答案一致；
  - AI 作答依赖你配置的文本模型质量与接口可用性，未配置 API Key 会直接报错停止；
  - 触发安全验证时不会自动完成易盾验证，需人工完成后再点「继续」；
  - 仅适配 `onlineexamh5new.zhihuishu.com/stuExamWeb.html#/webExamList/dohomework/...` 做题页（6 段路由），其它页面（考试列表、成绩页等）保持静默；接口字段来自页面逆向，平台改版后可能失效。
- **v0.9.4 修复**：`answer/saveStudentAnswer` 每次只提交当前 1 题的数组（长度 > 1 会被平台以「禁止批量保存答案」拒绝），并移除交卷前的整体保存步骤；本地缓存 `stuExamAnswer{stuExamId}` 仍为累计数组。
- **v0.9.5 直接抓答案（尽量减少 / 不调用 AI）**：
  - **事实说明**：`student/doHomework` 下发的题目不含标准答案（`result` 为 null、选项无 `isCorrect`），所以首做且平台未开放解析时无法「纯抓取」拿到答案；但平台「查看解析」页使用的 `/exam/getAllQuesitonAnalysis`（`{examId}`）只按试卷 id 查询，扩展会在作答前先调用一次，若服务端返回了标准答案/解析就直接使用（支持 `answer/rightAnswer/correctAnswer/standardAnswer/answerKey/...` 字段、选项 id、选项内容、字母、判断题词以及解析文本中的「答案：X」），完全不调用 AI；
  - 试卷数据里若自带答案字段（部分课程/重做场景可能返回 `isCorrect/isAnswer/result/answer` 等）直接收集使用；
  - 弹窗「作业仅抓答案（不调用 AI）」对应 `settings.homeworkNoAI`，开启后 `ZHS_HOMEWORK_START { noAi: true }`，未命中平台答案/答案库的题直接跳过并计入「未抓到答案」，整卷无新答案时**不交卷**并报错提示；
  - 交卷后回查阶段会再次调用 `/exam/getAllQuesitonAnalysis`，把平台标准答案写回答案库（`ok: true`，覆盖回查推断结果），下次重做/同题直接命中答案库。

### 学习页一键后台批量刷题（v0.9.0）的实现

学习页自身的「知识点掌握度」数据与练习接口全部走 `kg-ai-run.zhihuishu.com/run/gateway/t/stu`（key6）与 `studentexamtest.zhihuishu.com/gateway/t/v1`（key3），两者都由页面自带 `window.labc(kind)` 派生密钥、`window.yxyz(data, key)` 加密。`main-world.js`（MAIN world）直接复用这两个页面全局函数，在**不打开 H5 页面**的情况下复刻整套流程：

1. **扫描有题知识点**：`POST /knowledge-study/get-course-knowledge-dic`（`{courseId, classId}`）取 `themeList[].subThemeList[].knowledgeList[]` 全部知识点；对每个知识点调用 `POST /exam/questions-paper`（`{scMapId: courseId, courseId, classId, knowledgeId}`），`data.questionNum > 0` 记为有题知识点，同时记录 `examTestId / paperId / highMasteryScore`（120ms 间隔避免高频请求）。
2. **单知识点作答**（与 H5 同款接口顺序）：
   - `POST /exam/questions-paper` 取最新 `examTestId / paperId`；
   - `POST /exam/user/openExam`（key3，表单 `secretStr` 且**不带 date**，`{examTestId, examPaperId, courseId}`）；
   - `GET /exam/user/getExamTestUserInfo`（`examState ∈ {2,3,6,7}` 才作答）；
   - `GET /exam/user/getExamSheetInfo`（无 date）取 `partSheetVos[].questionSheetVos[]` 行；组合题按 `parentId` 请求父题详情并在 `childQuestionVos` 中按 `id === 行.questionId` 取子题，保存仍用行上的 `questionId`；
   - 逐题 `GET /question/getExamQuestionInfo` → 解析答案 → 表单 `POST /answer/saveAnswer`（`{recruitId: courseId, examTestId, examPaperId, questionId, dataVos: null, answer}`，`code 0 && data` 才算成功），题间随机 350~700ms 间隔；
   - 全部保存后 `POST /exam/user/submit`（`{examTestId, courseId, courseType: 8, examPaperId, aiKnlowledgeId: knowledgeId}`，允许 `code 2017` 已提交）；再调用 `/exam/questions-paper-result-page` 把解析出的正确答案写入本地题库。
3. **答案来源优先级**（与 H5 版 `exam-world.js` 一致）：① 题目详情 `optionVos[].isCorrect` / 填空题 `result` / 解析文字「答案：X」；② 本地答案题库 `localStorage['zhs_batch_answer_bank_v1']`（按 `questionId`、题干 hash 索引，选项顺序变化按字母映射）；③ 知识点「测试题推荐」`/mastery-statistics/get-test-question`（或 `bd/get-test-question`）返回的 `questionList[].optionVos[].isCorrect`；④ 都没有则兜底选第一项/填「略」，计入「猜测」保证整卷仍能提交。
4. **掌握度刷新与多轮**：每轮结束后调用 `POST /mastery-statistics/get-node-master-max`（回退 `get-knowledge-mastery-stat`）刷新知识点掌握度；`full` 模式在同一知识点上重复「取卷 → 作答 → 提交」直到掌握度达到 100%，连续 2 轮没有提升则提前放弃该知识点；`once` 模式每个未满掌握度的有题知识点只跑 1 轮，已经满掌握度的知识点直接跳过。
5. **HUD 与消息桥**：
   - `main-world.js` 暴露 `getBatchState / batchStart / batchStop` 三个同步桥指令，状态写入 `window.__ZHS_BATCH_STATE__`，日志前缀 `[ZHS-BATCH]`；
   - `app.js` 轮询桥状态并在学习页右下角渲染 `#zhs-batch-hud` 面板（进度、当前知识点、轮次、本知识点题数、有答案/猜测、掌握度、停止/关闭按钮），同时通过 `ZHS_BATCH_START / ZHS_BATCH_STOP` 响应弹窗按钮，`ZHS_GET_STATUS` 返回 `batch` 字段供弹窗显示；
   - 弹窗勾选「进入学习页自动批量刷题」时，进入学习页约 6 秒后自动启动一次（同一标签页会话内同一课程只触发一次，10 秒冷却，标记写入 `sessionStorage['zhs_batch_auto_done']`）。
6. **已知限制**：仅新版 `ai-smart-course-student-pro.zhihuishu.com/learnPage/:courseId/:nodeUid/:classId` 页面生效（`getDirectTarget()` 依赖该路由取 `courseId/classId`）；依赖页面全局 `window.labc / yxyz`，页面尚未加载出密钥时会提示「请刷新页面重试」；答案仍拿不到的题只能猜测，需结合 HUD 的「猜测 N」与掌握度变化判断效果；`full` 模式会反复刷同一知识点，注意平台风控，建议先用 `once` 模式在单个知识点验证。

### 知识点练习 H5（studentexamcomh5.zhihuishu.com/studentReviewTestOrExam/...）的自动作答

`studentReviewTestOrExam` 是 Vue2 SPA 练习页，接口全部用页面自带 `window.labc(kind)` / `window.yxyz(data, key)` 加密。扩展通过两个脚本处理：

- **`src/exam-world.js`（MAIN world，`document_start`）**：优先走页面自带的接口层 `Vue.prototype.$api`（从 `__vue__` 实例读取 `$api`，含 `getExamTestUserInfo / getExamSheetInfo / getExamQuestionInfo / saveAnswer / submitAI / questionsPaperMidPage`，其内部 axios 已带加密与请求头，与 `1-答题助手.js` 取页面内部函数的思路一致，不依赖 `window.labc` 是否存在）；找不到 `$api` 时自动回退到 `window.labc / window.yxyz` 直连加密。完整复刻页面原生作答流程：
  - 仅对路径含 `/studentReviewTestOrExam/` 且 query 满足 `foAiRun=1&point=1` 的 AI 知识点练习页生效，其它页面（含正式考试）保持静默；
  - `getExamTestUserInfo` 校验 `examState ∈ {2,3,6,7}`（其它状态视为已结束，不再作答）；
  - `getExamSheetInfo` 取 `partSheetVos[].questionSheetVos[]` 行；组合题（`parentQuestionType` 为 9/10/11）按 `parentId` 请求父题详情，再按 `childQuestionVos[].id === 行.questionId` 取对应子题，保存时始终用行上的 `questionId`（与页面 `saveAnswer` 完全一致）；
  - `getExamQuestionInfo` 取题目详情，`saveAnswer` 逐题保存（请求体为页面同款表单编码 `secretStr=...&date=...`，`code===0 && data` 才算成功），题间留随机间隔，避免过快触发风控校验页（`code 4003`）；
  - 答案来源优先级（v0.8.3 起）：① 题目详情里的 `optionVos[].isCorrect == 1`（单选/判断取该选项 `id`，多选用 `#@#` 连接）、填空题 `result`（按 `#@#` 分空并去 HTML）、`analysisVo/analysisDto` 解析文字里的「答案：X」（**实测练习页详情这些字段全为 null**）；② **本地答案题库** `localStorage['zhs_exam_answer_bank_v1']`（历次提交后从解析页学到的正确答案，按 `questionId` 与题干 hash 索引，选项换了按字母映射）；③ 知识点「测试题推荐」接口 `kg-ai-run…/mastery-statistics/get-test-question` 返回的 `questionList[].optionVos[].isCorrect`（学习页知识点页用它渲染参考答案，按题号/题干匹配本次题目）；④ 学习页同款试卷结果接口 `questions-paper-result-page`（作答中实测返回 code 500，提交后可用）；⑤ 仍无答案则兜底选第一项/填「略」并计入「猜测」，保证整卷可提交；
  - **提交后学习**：`submitAI` 成功后重新调用 `questions-paper-result-page` 拉取解析，用 `optionDtos[].isCorrect` 算出每道题的标准答案写入本地题库，下次练习遇到同题直接答对（HUD 显示「已记住 N 题正确答案」；诊断文件里记录 `testQuestion` 与 `resultPageAfter` 原始返回）；
  - 全部题目保存后调用 `/exam/user/submit`（`courseType: 8`，`point=1` 时带 `aiKnlowledgeId=pointId`，与页面 `submitAI` 一致），再查询 `get-knowledge-mastery-stat` 掌握度与 `questions-paper-mid-page` 试卷状态；`examState=5/6` 时按页面规则跳回 `ai-smart-course-student-pro…/point/...`（特殊课程 `bjgongyepoint`、`seedTaskId` 走 `levelStatistics`、`autoBack=1` 时 `history.back()`）；
  - 同一 `examTestId` 提交后用 `sessionStorage` 去重，避免刷新后重复作答；HUD 上「重新执行」可强制重跑。
  - **答案字段排查（v0.8.3）**：作答应答过程中会记录接口原始返回（`getExamTestUserInfo`、`getExamSheetInfo`、前 12 道 `getExamQuestionInfo`、试卷结果页接口、每题答案来源 `decisions`、`$api` 方法名列表）。只要本次出现「猜测」或完全没抓到答案，会**自动下载** `zhs-exam-debug.json`；HUD 也提供「导出诊断」按钮（下载文件 + 弹出含 JSON 的文本框，可 Ctrl+A 复制）。控制台执行 `__ZHS_EXAM_DUMP__()` 也可取得同一份数据。
- **`src/exam-app.js`（ISOLATED world，`document_idle`）**：读取 `chrome.storage` 的 `enabled` 与 `autoExam` 开关，通过 `window.postMessage` 桥与 MAIN world 通信，在右下角显示进度 HUD（知识点、已保存 x/y、有答案/猜测数、掌握度，未抓到答案时给出提示）、提供「重新执行」「导出诊断」按钮，并响应 popup 的 `ZHS_GET_STATUS` / `ZHS_SCAN_NOW`。

---

## 📂 目录结构

```text
zhihuishu-auto/
├─ manifest.json        # Chrome / Edge MV3 扩展清单
├─ src/
│  ├─ background.js     # Service Worker：默认配置初始化与图标角标状态
│  ├─ main-world.js     # MAIN world (document_start)：防检测护栏、Vue 实例接管与学习页批量刷视频/刷题（v0.9.1）
│  ├─ config.js         # 页面 DOM 选择器与匹配规则配置
│  ├─ app.js            # ISOLATED world：播放控制、弹题调度、未完重播、章节切换与批量任务 HUD
│  ├─ exam-world.js     # MAIN world：H5 知识点练习页自动作答/提交（v0.8.3）
│  ├─ exam-app.js       # ISOLATED world：练习页开关、HUD 与 popup 状态桥（v0.8.3）
│  ├─ wisdom-world.js   # MAIN world：H5 学习页（studywisdomh5）视频上报与弹题提交（v0.9.2）
│  ├─ wisdom-app.js     # ISOLATED world：H5 学习页 HUD、消息与自动启动（v0.9.2）
│  ├─ homework-world.js # MAIN world：作业/章节测试做题页自动作答、保存、交卷、回查与答案库（v0.9.3，v0.9.4 修复单题保存）
│  ├─ homework-app.js   # ISOLATED world：做题页 HUD、消息、AI 请求桥与自动启动（v0.9.3）
│  ├─ popup.html        # 扩展弹出面板结构
│  ├─ popup.css         # 扩展弹出面板样式
│  └─ popup.js          # 扩展弹出面板交互逻辑
└─ README.md            # 项目说明文档
```

---

## 🔍 调试与排错

在课程学习页按 `F12` 打开开发者工具（Console）：

- 过滤 `[ZHS]` 或 `[ZHS-MW]` 可查看扩展的详细运行日志（Vue 实例接管、弹题作答、重播补刷、章节切换等）。
- 在练习页过滤 `[ZHS-EXAM]` 或在控制台输入 `__ZHS_EXAM_STATE__` 可查看自动作答过程日志、题目数、保存/提交结果与掌握度。
- 在新版学习页过滤 `[ZHS-BATCH]` 或输入 `__ZHS_BATCH_STATE__` 可查看批量任务状态（`task`、`nodes` 资源/题目进度、日志；批量刷视频可在控制台调用 `__ZHS_BATCH_STATE__` 查看每个资源的成功/失败明细），也可在弹窗勾选对应自动开关后观察右下角 HUD。
- 在 H5 学习页（`studywisdomh5`）过滤 `[ZHS-WISDOM]` 可查看接口调用、分段上报、弹题提交与错误重试日志；控制台输入 `__ZHS_WISDOM_STATE__` 查看完整状态与 `logs`，`__ZHS_WISDOM_STATUS__()` 可取得与弹窗相同的状态对象，右下角面板为 `#zhs-wisdom-hud`。
- 在作业/章节测试做题页（`onlineexamh5new`）过滤 `[ZHS-HOMEWORK]` 可查看读卷、逐题求答案（答案库/AI）、保存、交卷与回查日志；控制台输入 `__ZHS_HOMEWORK_STATE__` 查看完整状态与 `logs`，`__ZHS_HOMEWORK_STATUS__()` 可取得与弹窗相同的状态对象，右下角面板为 `#zhs-homework-hud`；答案库保存在 `localStorage['zhs_homework_bank_v1']`，需要清空可在控制台执行 `localStorage.removeItem('zhs_homework_bank_v1')`。
- 在控制台输入 `__ZHS_STATUS__()` 回车，可查看当前视频状态、Vue 接管状态、当前小节结算百分比及统计数据。
- 若平台前端改版导致部分选择器变化，可修改 [src/config.js](src/config.js)，随后在浏览器扩展管理页点击刷新按钮即可生效。

---

## ⚠️ 免责声明

1. 本项目仅供个人学习与浏览器扩展技术交流使用，请勿用于任何商业用途。
2. 自动化脚本可能违反所在院校或智慧树平台的相关规定，使用本扩展产生的一切风险与后果（包括但不限于学习进度异常、账号风控等）由使用者自行承担。
