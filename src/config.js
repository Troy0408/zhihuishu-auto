/**
 * 选择器 / 文案配置 —— 已按旧版共享课、新版 AI 智慧课程页面、H5 学习页与作业做题页共同校准（v0.9.5）。
 *
 * ① 旧版共享课播放页：studyvideoh5.zhihuishu.com/stuStudy?...
 *   - 播放器：video.js，<video id="vjs_container_html5_api" class="vjs-tech">
 *   - 弹题：  <div id="playTopic-dialog" class="el-dialog__wrapper dialog-test">
 *            选项 <li class="topic-item">，答完出现 <p class="answer">正确答案：X</p>
 *   - 章节：  <li class="clearfix video">，当前节带 current_play，
 *            已看完的节里有 <b class="time_icofinish">，在看的节里有 .el-progress + .progress-num
 *   - 「平时测试」是 <li class="chapter-test">，不要点
 *
 * ② 新版 AI 智慧课程学习页：ai-smart-course-student-pro.zhihuishu.com/learnPage/:courseId/:nodeUid/:classId
 *   - Vue 3 + Element Plus，播放器为 ablePlayer4，容器 #videoContStudy / #videoContainer
 *   - 目录（个性化学习）：.list-container .list-item[data-node-uid]，当前节点 .is-selected，进度文案「资源 x / y」
 *   - 目录（章节目录）：.section-item-collapse-info，当前节点 .active，进度文案「必学 x / y」或完成图标
 *   - 资源卡片：.basic-info-video-card-container，当前资源 .active；
 *     已完成：.finished-icon 内文案「已完成」；学习中的视频：也是 .finished-icon（蓝底，内部显示「xx%」百分比进度）
 *     —— 判定完成必须看内部文案，不能只看类名，否则会把进度误当完成（v0.6.3 起）
 *   - 页面每 10s 自动调用 /studyRecord/report 上报学习时长，规则为「正常速度看满 80% 即视为完成」
 *   - AI 随堂检测弹窗：.ai-classroom-quiz-dialog（.quiz-option / .quiz-footer .quiz-primary / .quiz-link）
 *
 * 平台改版时优先改这里。
 */
window.ZHS_CONFIG = {
  version: '0.9.5',

  selectors: {
    // 旧版视频；同时兼容新版 #videoContStudy / #videoContainer 容器
    video: [
      '#videoContStudy video',
      '#videoContainer video',
      '#container video',
      'video.vjs-tech',
      '#videoContStudy video-js video',
      'video',
    ],

    // 播放器容器（用于兜底点击保护）
    playerContainer: ['#container', '#videoContStudy', '#videoContainer'],

    // 弹题弹窗（旧版）
    quizDialog: ['#playTopic-dialog', '.el-dialog__wrapper.dialog-test'],
    quizOption: ['li.topic-item', '.topic-list li'],
    quizTitle: ['.topic-title'],
    quizAnswer: ['.answer'],
    quizPager: ['.el-pager li.number'],
    quizFooter: ['.dialog-footer .btn', '.el-dialog__footer .btn', '.el-dialog__footer button'],
    quizCloseBtn: ['.el-dialog__headerbtn', '.el-dialog__close'],

    // 网易易盾安全验证弹窗（3D 空间文字/数字点选，旧版）
    captchaPopup: ['.yidun_popup', '.yidun_modal__wrap'],
    captchaBgImg: ['.yidun_bg-img'],
    captchaTip: ['.yidun_tips__text', '.yidun-fallback__tip'],
    captchaRefresh: ['.yidun_refresh'],

    // 章节列表（旧版）
    chapterList: [
      '.box-right .chapterScrollbar li.clearfix.video',
      '.box-right li.clearfix.video',
      'li.clearfix.video',
    ],
    chapterDone: ['.time_icofinish'],
    chapterTest: ['li.chapter-test'],
    chapterActiveClass: 'current_play',
  },

  // 新版 AI 智慧课程学习页专用选择器与规则
  newPlatform: {
    // 目录节点（按顺序尝试，命中即用）
    nodeItem: [
      '.list-container .list-item[data-node-uid]',
      '.section-item-collapse-info',
    ],
    nodeSelectedClass: ['is-selected', 'active'],
    nodeDoneIcon: [
      'img[src*="8a25bf36f37f4c31b98662dcd7e711f3"]',
      'img[src*="finished"]',
      '.finished-icon',
    ],
    nodePendingIcon: [
      'img[src*="510e0360f8c84ff48f37572097e697c7"]',
    ],
    nodeCountRe: /(?:资源|必学|选学)\s*(\d+)\s*\/\s*(\d+)/,
    nodeCountFallbackRe: /(\d+)\s*\/\s*(\d+)/,

    // 当前知识点下的资源卡片
    resourceCard: '.basic-info-video-card-container',
    resourceTitle: '.video-title',
    // 注意：未完成视频卡片也有 .finished-icon（蓝底，内部为 "45%" 进度），需按内部文案区分
    resourceDone: '.finished-icon',
    resourceDoneTextRe: /已完成/,
    resourceProgressRe: /%/,
    resourceActiveClass: 'active',
    resourceSectionTitle: '.resources-detail-title0',
    resourceIgnoreSectionRe: /精选|推荐/,

    // AI 随堂检测弹窗
    quizDialog: '.ai-classroom-quiz-dialog',
    quizOption: '.quiz-option',
    quizSubmit: '.quiz-footer .quiz-primary',
    quizSkip: '.quiz-footer .quiz-link',
    quizClose: '.quiz-close',
    quizResult: '.quiz-feedback',
  },

  text: {
    // 提交/关闭类按钮（弹题底部）
    footerBtnRe: /^(关闭|提交|确定|确认|下一题|我知道了|知道了)$/,
    closeRe: /^(关闭|我知道了|确定|确认)$/,

    // “继续播放”类提示
    resumeRe: /^(继续观看|继续播放|继续学习|继续|我知道了|知道了)$/,

    // “下一节”按钮
    nextRe: /下一[节章个课]|下一节|下一章|播放下一个/,
  },
};
