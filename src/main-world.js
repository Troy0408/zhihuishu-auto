/**
 * MAIN world 脚本：在 document_start（页面内联 <script> 之前）运行（v0.5.0）。
 *
 * 核心职责：
 *  1. 伪装页面可见性（hidden / visibilityState / hasFocus），切后台不暂停。
 *  2. 在页面冻结 window.originFunction 之前保护 Function.prototype.toString，
 *     防止其他扩展改写 XMLHttpRequest / addEventListener 或注入 window.OCS 导致 60s 环境自检（checkout）误报。
 *  3. 阻止页面抹除 DOM 节点上的 __vue__ 引用，捕获并接管智慧树 stuStudy 的 Vue 组件实例（vm）：
 *     - 屏蔽 notTrustScript / collectLog / checkout / 异常脚本弹窗
 *     - 将 topicClick / closeTest / videoClick 的 isTrusted 校验安全放行
 *     - 接管 videoNext：播放器触发切集时若当前小节未出对勾，强制重播当前节而非切走
 *     - 队列化保护 saveDdsjkTimeInWhileFn：防止 isSaving 期间丢失入库请求
 *     - 对 totalStudyTimeFun (4.8s 防重锁) 与 learningTimeRecord (1.8s 防重锁) 加硬性节流保护：
 *       配合后台 Service Worker 1.5s 心跳，保证前后台均严格按 1x 真实时间单步触发，
 *       绝不与页面原生 setInterval 重复叠加，避免触发服务端进度校验失败（backDialog）
 *     - 若偶发网络波动弹出 backDialog（“因网络连接问题，导致学习进度提交失败”），自动关闭并重新同步当前小节状态继续播放
 *     - 深度接管网易易盾（yidunInstance）安全验证组件（3D 空间文字/数字点选验证码）：
 *       读取内部组件状态（token / load / bg / front / verifyStatus），并在获取 AI 识别坐标后模拟人类轨迹直接调用内部 trackMoving + addPoint 触发验证，
 *       如遇连续 5 次错误弹出 showToastDialog，自动调用 toastDialogClick(1) 重新拉起图像验证码而非进入短信验证
 *  4. 在 window 捕获阶段拦截落入 #container 的非可信点击，避免触发播放器容器的捕获监听。
 */
(() => {
  'use strict';
  if (window.__ZHS_MW__) return;
  window.__ZHS_MW__ = true;

  const TAG = '[ZHS-MW]';
  const REQ_EVENT = '__zhs_mw_req__';
  const REQ_ATTR = 'data-zhs-req';
  const RES_ATTR = 'data-zhs-res';

  // ==================== 1. 保护原生函数自检（checkout） ====================
  try {
    const nativeToString = Function.prototype.toString;
    const nativeXHR = window.XMLHttpRequest;
    const nativeXHROpen = nativeXHR && nativeXHR.prototype && nativeXHR.prototype.open;
    const nativeAEL = Element.prototype.addEventListener;
    const nativeET_AEL = EventTarget && EventTarget.prototype && EventTarget.prototype.addEventListener;

    const strXHR = nativeXHR ? nativeToString.call(nativeXHR) : 'function XMLHttpRequest() { [native code] }';
    const strXHROpen = nativeXHROpen ? nativeToString.call(nativeXHROpen) : 'function open() { [native code] }';
    const strAEL = nativeAEL ? nativeToString.call(nativeAEL) : 'function addEventListener() { [native code] }';
    const strToString = nativeToString.call(nativeToString);

    const wrappedToString = function toString() {
      if (this === wrappedToString) return strToString;
      if (this === window.XMLHttpRequest || this === nativeXHR) return strXHR;
      if (
        (window.XMLHttpRequest &&
          window.XMLHttpRequest.prototype &&
          this === window.XMLHttpRequest.prototype.open) ||
        this === nativeXHROpen
      ) {
        return strXHROpen;
      }
      if (
        this === Element.prototype.addEventListener ||
        (EventTarget && EventTarget.prototype && this === EventTarget.prototype.addEventListener) ||
        this === nativeAEL ||
        this === nativeET_AEL
      ) {
        return strAEL;
      }
      return nativeToString.call(this);
    };

    Object.defineProperty(Function.prototype, 'toString', {
      configurable: true,
      writable: true,
      value: wrappedToString,
    });

    try {
      if ('OCS' in window) {
        try { delete window.OCS; } catch (e) {}
      }
      Object.defineProperty(window, 'OCS', {
        configurable: true,
        enumerable: false,
        get() { return undefined; },
        set() {},
      });
    } catch (e) {}
  } catch (e) {
    console.warn(TAG, 'native check guard failed:', e);
  }

  // ==================== 2. 伪装页面可见性与焦点 ====================
  // 先保存原生可见性 getter，供后台定时器补偿判断页面是否真的被隐藏
  let nativeVisibilityGetter = null;
  let nativeHiddenGetter = null;
  try {
    const d1 = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
    const d2 = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden');
    nativeVisibilityGetter = d1 && d1.get ? d1.get : null;
    nativeHiddenGetter = d2 && d2.get ? d2.get : null;
  } catch (e) {}

  function isPageTrulyHidden() {
    try {
      if (nativeVisibilityGetter) return nativeVisibilityGetter.call(document) === 'hidden';
      if (nativeHiddenGetter) return Boolean(nativeHiddenGetter.call(document));
    } catch (e) {}
    return false;
  }

  function overrideGetter(proto, prop, value) {
    try {
      Object.defineProperty(proto, prop, {
        configurable: true,
        enumerable: true,
        get() {
          return value;
        },
      });
    } catch (e) {}
  }

  try {
    overrideGetter(Document.prototype, 'hidden', false);
    overrideGetter(Document.prototype, 'visibilityState', 'visible');
    overrideGetter(Document.prototype, 'webkitHidden', false);
    overrideGetter(Document.prototype, 'webkitVisibilityState', 'visible');
    overrideGetter(Document.prototype, 'msHidden', false);
    overrideGetter(Document.prototype, 'msVisibilityState', 'visible');
    Document.prototype.hasFocus = function hasFocus() {
      return true;
    };
  } catch (e) {}

  // ==================== 3. 拦截 #container 内的非可信点击 ====================
  try {
    window.addEventListener(
      'click',
      (e) => {
        if (!e || e.isTrusted) return;
        if (isNewPlatform()) return;
        const target = e.target;
        if (
          target &&
          typeof target.closest === 'function' &&
          target.closest('#container, #videoContStudy, #videoContainer')
        ) {
          e.stopImmediatePropagation();
          e.preventDefault();
          console.warn(TAG, '已拦截落入播放器容器的非可信 click 事件');
        }
      },
      true
    );
  } catch (e) {}

  // ==================== 3.5 页面平台与播放器适配 ====================
  function isNewPlatform() {
    try {
      if (location.hostname === 'studyvideoh5.zhihuishu.com') return false;
      return (
        /\/learnPage\//i.test(location.pathname) ||
        /ai-smart-course/i.test(location.hostname)
      );
    } catch (e) {
      return false;
    }
  }

  function getVideoEl() {
    return document.querySelector(
      '#videoContStudy video, #videoContainer video, #container video, video.vjs-tech, video'
    );
  }

  function getPlayerApi() {
    if (typeof window.ablePlayerX !== 'function') return null;
    const ids = isNewPlatform()
      ? ['videoContStudy', 'videoContainer', 'recommendedStaticResources']
      : ['container'];
    for (const id of ids) {
      try {
        if (!document.getElementById(id)) continue;
        const player = window.ablePlayerX(id);
        if (player && (typeof player.play === 'function' || typeof player.pause === 'function')) {
          return player;
        }
      } catch (e) {}
    }
    return null;
  }

  /**
   * 新版页面自身每 10s 用 setInterval 调用 /studyRecord/report 上报学习时长。
   * 后台标签页会被 Chrome 节流到约 1 次/分钟，导致上报时长少记。
   * 这里在 MAIN world 接管页面周期 >=4s 的 setInterval：页面真实隐藏时改由 Web Worker
   * 以原周期驱动回调，页面回到前台后自动恢复原生定时器，保证上报节奏与前台一致。
   */
  function installBackgroundTimerBridge() {
    try {
      if (typeof Worker !== 'function') return;
      const nativeSetInterval = window.setInterval;
      const nativeClearInterval = window.clearInterval;
      const records = new Map();
      let worker = null;

      try {
        const code = 'setInterval(function(){postMessage(0)}, 500);';
        const blob = new Blob([code], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        worker = new Worker(url);
      } catch (e) {
        return;
      }
      if (!worker) return;

      worker.onmessage = () => {
        if (!isPageTrulyHidden()) return;
        const t = Date.now();
        for (const rec of records.values()) {
          if (!rec.active) continue;
          if (t - rec.lastRun < rec.delay - 200) continue;
          rec.lastRun = t;
          try {
            rec.fn.apply(window, rec.args);
          } catch (e) {}
        }
      };
      worker.onerror = () => {
        // Worker 出错时放弃接管，页面原生 setInterval 仍可继续工作
        try {
          worker.terminate();
        } catch (e) {}
        worker = null;
      };

      window.setInterval = function setInterval(fn, delay, ...args) {
        if (typeof fn !== 'function' || !(Number(delay) >= 4000) || !worker) {
          return nativeSetInterval.apply(window, arguments);
        }
        const rec = {
          fn,
          delay: Number(delay),
          args,
          lastRun: Date.now(),
          active: true,
        };
        const wrapped = function () {
          // 页面真实处于后台时由 Worker 按原周期驱动，避免浏览器节流且不重复触发
          if (isPageTrulyHidden()) return;
          rec.lastRun = Date.now();
          return fn.apply(window, args);
        };
        const id = nativeSetInterval.call(window, wrapped, delay);
        rec.id = id;
        records.set(id, rec);
        return id;
      };

      window.clearInterval = function clearInterval(id) {
        const rec = records.get(id);
        if (rec) {
          rec.active = false;
          records.delete(id);
        }
        return nativeClearInterval.call(window, id);
      };
    } catch (e) {}
  }

  if (isNewPlatform()) {
    installBackgroundTimerBridge();
  }

  // ==================== 4. 捕获并接管 stuStudy Vue 实例 ====================
  let rootVueVm = null;
  let stuStudyVm = null;
  const patchedVms = new WeakSet();
  let lastStudyTickAt = 0;
  let lastRecordTickAt = 0;
  let lastTrackedVideoId = '';
  let pendingDbSaveArgs = null;
  let pendingDbSaveTimer = null;

  function isStuStudyVm(vm) {
    return Boolean(
      vm &&
        typeof vm === 'object' &&
        (typeof vm.topicClickQot === 'function' ||
          typeof vm.videoClick === 'function' ||
          typeof vm.notTrustScript === 'function')
    );
  }

  function ensureLessonStudyTotalTimeInit(vm) {
    if (!vm || !Array.isArray(vm.videoList)) return;
    try {
      const lessons = getPlayableLessons(vm);
      const cur = lessons.find((x) => x.videoId === vm.lastViewVideoId);
      if (cur && cur.raw && (typeof cur.raw.studyTotalTime !== 'number' || isNaN(cur.raw.studyTotalTime))) {
        cur.raw.studyTotalTime = 0;
      }
    } catch (e) {}
  }

  function patchVm(vm) {
    if (!vm || patchedVms.has(vm)) return vm;
    patchedVms.add(vm);
    stuStudyVm = vm;

    try {
      // 1) 彻底禁用异常脚本报警与日志上报
      vm.notTrustScript = function () {
        console.warn(TAG, '已拦截 notTrustScript 调用');
      };
      vm.collectLog = function () {
        console.warn(TAG, '已拦截 collectLog 上报');
      };
      vm.checkout = function () {
        return true;
      };
      vm.checkoutNotTrustScript = function () {};
      if (vm.checkTimer) {
        clearInterval(vm.checkTimer);
        vm.checkTimer = null;
      }

      // 2) 过滤包含“异常脚本”的 $alert 弹窗
      if (typeof vm.$alert === 'function') {
        const origAlert = vm.$alert;
        vm.$alert = function (msg, ...rest) {
          if (typeof msg === 'string' && msg.includes('异常脚本')) {
            console.warn(TAG, '已拦截异常脚本 $alert:', msg);
            return Promise.resolve();
          }
          return origAlert.call(this, msg, ...rest);
        };
      }

      // 3) 包装 topicClick：无论事件是否 isTrusted 都转发给 topicClickQot
      if (typeof vm.topicClick === 'function' && typeof vm.topicClickQot === 'function') {
        vm.topicClick = function (option, ev) {
          return this.topicClickQot(option, 1);
        };
      }

      // 4) 包装 closeTest：始终传入 isTrusted: true，且若还有未勾选题先自动补答
      if (typeof vm.closeTest === 'function') {
        const origCloseTest = vm.closeTest;
        vm.closeTest = function (ev) {
          try {
            const list = this.topicInfo && this.topicInfo.lessonTestQuestionUseInterfaceDtos;
            if (Array.isArray(list)) {
              for (const q of list) {
                if (q && !q.isCheck) {
                  q.isCheck = true;
                }
              }
            }
          } catch (e) {}
          const safeEv = ev && typeof ev === 'object' && ev.isTrusted === true ? ev : { isTrusted: true };
          return origCloseTest.call(this, safeEv);
        };
      }

      // 5) 包装 videoClick：剔除末尾非可信的 Event 参数，避免 PointerEvent 检查
      if (typeof vm.videoClick === 'function') {
        const origVideoClick = vm.videoClick;
        vm.videoClick = function (...args) {
          const last = args[args.length - 1];
          if (last instanceof Event && !last.isTrusted) {
            args.pop();
          }
          return origVideoClick.apply(this, args);
        };
      }

      // 6) 包装 videoNext / playerNext：当播放器内部触发切下一集时，若当前小节未完成（无对勾），强制重播当前集
      if (typeof vm.videoNext === 'function') {
        vm.videoNext = function () {
          const st = getVmState();
          if (st && st.hasVm && !st.curDone) {
            console.log(TAG, '拦截播放器自动 videoNext：当前小节尚未完成，改为从头重播当前节');
            replayCurrentLesson();
            return;
          }
          switchLesson('next', true, false);
        };
      }

      // 7) 包装 saveDdsjkTimeInWhileFn：防止在 isSaving（如 3 分钟缓存保存）期间调用导致丢失入库请求或卡住切集
      if (typeof vm.saveDdsjkTimeInWhileFn === 'function') {
        const origSaveDb = vm.saveDdsjkTimeInWhileFn;
        vm.saveDdsjkTimeInWhileFn = function (...args) {
          if (this.isSaving) {
            pendingDbSaveArgs = args;
            if (!pendingDbSaveTimer) {
              pendingDbSaveTimer = setInterval(() => {
                if (!this.isSaving && pendingDbSaveArgs) {
                  const nextArgs = pendingDbSaveArgs;
                  pendingDbSaveArgs = null;
                  clearInterval(pendingDbSaveTimer);
                  pendingDbSaveTimer = null;
                  try {
                    origSaveDb.apply(this, nextArgs);
                  } catch (e) {}
                }
              }, 250);
            }
            return;
          }
          return origSaveDb.apply(this, args);
        };
      }

      // 8) 包装学习计时器心跳函数：加入硬性最小间隔防重锁（4.8s / 1.8s），
      //    确保后台心跳唤醒与页面原生 setInterval 绝不重复叠加导致 playTimes 超速报错
      if (typeof vm.totalStudyTimeFun === 'function') {
        const origTotalStudyTimeFun = vm.totalStudyTimeFun;
        vm.totalStudyTimeFun = function (...args) {
          const t = Date.now();
          if (lastStudyTickAt > 0 && t - lastStudyTickAt < 4800) {
            return;
          }
          lastStudyTickAt = t;
          ensureLessonStudyTotalTimeInit(this);
          return origTotalStudyTimeFun.apply(this, args);
        };
      }
      if (typeof vm.learningTimeRecord === 'function') {
        const origLearningTimeRecord = vm.learningTimeRecord;
        vm.learningTimeRecord = function (...args) {
          const t = Date.now();
          if (lastRecordTickAt > 0 && t - lastRecordTickAt < 1800) {
            return;
          }
          lastRecordTickAt = t;
          return origLearningTimeRecord.apply(this, args);
        };
      }

      // 若接管前计时器已启动，重启一次使 setInterval 绑定到包装后的防重函数
      if (vm.totalStudyTimeInterval && typeof vm.startTotalTimer === 'function') {
        try {
          vm.startTotalTimer();
        } catch (e) {}
      }

      console.log(TAG, '已接管并保护 stuStudy Vue 实例');
    } catch (e) {
      console.warn(TAG, 'patchVm 出错:', e);
    }

    return vm;
  }

  // 阻止页面通过 Object.defineProperty(el, '__vue__', { get(){}, set(){} }) 抹除 __vue__，并第一时间捕获实例
  try {
    const origDefineProperty = Object.defineProperty;
    Object.defineProperty = function (target, prop, descriptor) {
      if (prop === '__vue__' && target && target instanceof Element) {
        try {
          const existing = target.__vue__;
          if (existing && typeof existing === 'object') {
            if (existing.$root) rootVueVm = existing.$root;
            else if (!rootVueVm) rootVueVm = existing;
            if (isStuStudyVm(existing)) {
              patchVm(existing);
            }
          }
        } catch (e) {}
        // 阻止页面用空 getter/setter 抹掉 DOM 上的 __vue__
        if (descriptor && typeof descriptor.get === 'function' && !('value' in descriptor)) {
          return target;
        }
      }
      return origDefineProperty.call(this, target, prop, descriptor);
    };
    try {
      Object.defineProperty.toString = () => 'function defineProperty() { [native code] }';
    } catch (e) {}
  } catch (e) {}

  function findVmFromRoot() {
    if (stuStudyVm && !stuStudyVm._isDestroyed) {
      if (stuStudyVm.checkTimer) {
        clearInterval(stuStudyVm.checkTimer);
        stuStudyVm.checkTimer = null;
      }
      return stuStudyVm;
    }
    try {
      const videoStudyEl = document.querySelector('.video-study');
      if (videoStudyEl && isStuStudyVm(videoStudyEl.__vue__)) {
        return patchVm(videoStudyEl.__vue__);
      }
      const appEl = document.getElementById('app');
      const root = (appEl && appEl.__vue__) || rootVueVm || (videoStudyEl && videoStudyEl.__vue__ && videoStudyEl.__vue__.$root);
      if (!root) return null;
      const queue = [root];
      const visited = new Set();
      while (queue.length) {
        const cur = queue.shift();
        if (!cur || visited.has(cur)) continue;
        visited.add(cur);
        if (isStuStudyVm(cur)) {
          return patchVm(cur);
        }
        if (Array.isArray(cur.$children)) {
          for (const child of cur.$children) queue.push(child);
        }
      }
    } catch (e) {}
    return null;
  }

  setInterval(() => {
    findVmFromRoot();
  }, 500);

  // ==================== 5. 课程章节与弹题操作封装 ====================
  function isCurrentDomFinished() {
    try {
      if (isNewPlatform()) {
        const activeCard = document.querySelector('.basic-info-video-card-container.active');
        if (activeCard) return Boolean(activeCard.querySelector('.finished-icon'));
      }
      const activeLi = document.querySelector('li.clearfix.video.current_play');
      if (!activeLi) return false;
      return Boolean(activeLi.querySelector('.time_icofinish'));
    } catch (e) {
      return false;
    }
  }

  function getPlayableLessons(vm) {
    const out = [];
    if (!vm || !Array.isArray(vm.videoList)) return out;
    vm.videoList.forEach((chapter, chapIdx) => {
      if (!chapter || !Array.isArray(chapter.videoLessons)) return;
      chapter.videoLessons.forEach((lesson, lessonIdx) => {
        if (!lesson) return;
        const hasSmall =
          lesson.ishaveChildrenLesson > 0 &&
          Array.isArray(lesson.videoSmallLessons) &&
          lesson.videoSmallLessons.length > 0;
        if (hasSmall) {
          lesson.videoSmallLessons.forEach((small, smallIdx) => {
            if (!small || !small.videoId) return;
            out.push({
              videoId: small.videoId,
              name: `${chapter.orderNumber || ''}.${lesson.orderNumber || ''}.${small.orderNumber || ''} ${small.name || lesson.name || ''}`.trim(),
              done: Number(small.isStudiedLesson) === 1,
              state: Number(small.isStudiedLesson) || 0,
              percentage: Number(small.percentage) || 0,
              studyTotalTime: Number(small.studyTotalTime) || 0,
              hasStudyInfo: typeof small.studyTotalTime === 'number',
              videoSec: Number(small.videoSec) || 0,
              raw: small,
              args: [chapter, chapIdx, lesson, lessonIdx, small, smallIdx],
            });
          });
        } else if (lesson.videoId) {
          out.push({
            videoId: lesson.videoId,
            name: `${chapter.orderNumber || ''}.${lesson.orderNumber || ''} ${lesson.name || ''}`.trim(),
            done: Number(lesson.isStudiedLesson) === 1,
            state: Number(lesson.isStudiedLesson) || 0,
            percentage: Number(lesson.percentage) || 0,
            studyTotalTime: Number(lesson.studyTotalTime) || 0,
            hasStudyInfo: typeof lesson.studyTotalTime === 'number',
            videoSec: Number(lesson.videoSec) || 0,
            raw: lesson,
            args: [chapter, chapIdx, lesson, lessonIdx, null, null],
          });
        }
      });
    });
    return out;
  }

  function getVmState() {
    const vm = findVmFromRoot();
    const domDone = isCurrentDomFinished();
    if (!vm) return { hasVm: false, domDone };

    const lessons = getPlayableLessons(vm);
    const curIdx = lessons.findIndex((x) => x.videoId === vm.lastViewVideoId);
    const curLesson = curIdx >= 0 ? lessons[curIdx] : null;
    const studyInfoReady = lessons.some((x) => x.hasStudyInfo || x.state > 0 || x.percentage > 0);

    const firstUnfinishedIdx = lessons.findIndex((x) => !x.done);
    const firstUnfinished = firstUnfinishedIdx >= 0 ? lessons[firstUnfinishedIdx] : null;
    const hasEarlierUnfinished = Boolean(
      studyInfoReady && firstUnfinishedIdx >= 0 && curIdx > firstUnfinishedIdx
    );

    const dtos =
      (vm.topicInfo &&
        Array.isArray(vm.topicInfo.lessonTestQuestionUseInterfaceDtos) &&
        vm.topicInfo.lessonTestQuestionUseInterfaceDtos) ||
      [];
    const allQuizChecked = dtos.length > 0 && dtos.every((q) => Boolean(q && q.isCheck));

    // 只有 Vue 状态为 isStudiedLesson === 1（或 DOM 中明确出现对勾图标 .time_icofinish）才算真正完成
    const curDone = Boolean((curLesson && curLesson.done) || domDone);
    const capState = getCaptchaState(vm);

    return {
      hasVm: true,
      lastViewVideoId: vm.lastViewVideoId || '',
      testDialog: Boolean(vm.testDialog),
      quizCount: dtos.length,
      allQuizChecked,
      imgDialog: Boolean(vm.imgDialog),
      lookHabitDialog: Boolean(vm.lookHabitDialog),
      readDialog: Boolean(vm.readDialog),
      backDialog: Boolean(vm.backDialog),
      tipsDialog: Boolean(vm.tipsDialog),
      tipsMsg: vm.tipsMsg || '',
      faceVisible: Boolean(vm.FaceVisible || vm.FaceIdentityVisible),
      showToastDialog: Boolean(vm.showToastDialog),
      showMessageDialog: Boolean(vm.showMessageDialog),
      captchaOpen: Boolean(capState && capState.open),
      captchaState: capState,
      isSaving: Boolean(vm.isSaving),
      totalStudyTime: Number(vm.totalStudyTime) || 0,
      playTimes: Number(vm.playTimes) || 0,
      lessonCount: lessons.length,
      curIdx,
      curDone,
      domDone,
      curPercentage: curLesson ? curLesson.percentage : 0,
      curVideoSec: curLesson ? curLesson.videoSec : 0,
      curName: curLesson ? curLesson.name : '',
      studyInfoReady,
      firstUnfinishedIdx,
      firstUnfinishedName: firstUnfinished ? firstUnfinished.name : '',
      hasEarlierUnfinished,
    };
  }

  function pickOptionsForQuestion(q, strategy) {
    const opts =
      (q && q.testQuestion && Array.isArray(q.testQuestion.questionOptions) && q.testQuestion.questionOptions) || [];
    if (!opts.length) return [];

    const inputType = (q.testQuestion && q.testQuestion.questionType && q.testQuestion.questionType.inputType) || 'radio';
    const rightOpts = opts.filter((o) => Number(o.result) === 1);

    if (inputType === 'checkbox') {
      return rightOpts.length ? rightOpts : [opts[0]];
    }

    if (rightOpts.length) {
      return [rightOpts[0]];
    }
    if (strategy === 'random') {
      return [opts[Math.floor(Math.random() * opts.length)]];
    }
    return [opts[0]];
  }

  function answerNextUncheckedQuestion(strategy = 'first') {
    const vm = findVmFromRoot();
    if (!vm || !vm.testDialog) return { ok: false, reason: 'no_quiz' };

    const dtos =
      (vm.topicInfo &&
        Array.isArray(vm.topicInfo.lessonTestQuestionUseInterfaceDtos) &&
        vm.topicInfo.lessonTestQuestionUseInterfaceDtos) ||
      [];
    if (!dtos.length) return { ok: false, reason: 'empty_dtos' };

    let targetIdx = dtos.findIndex((q) => !q || !q.isCheck || !q.showAnswer);
    if (targetIdx < 0) {
      return { ok: true, done: true, answered: 0 };
    }

    const q = dtos[targetIdx];
    if (vm.pageList !== q && typeof vm.pageeClick === 'function') {
      try {
        vm.pageeClick(targetIdx + 1);
      } catch (e) {}
    }

    const inputType = (q.testQuestion && q.testQuestion.questionType && q.testQuestion.questionType.inputType) || 'radio';
    const opts = (q.testQuestion && q.testQuestion.questionOptions) || [];
    const targets = pickOptionsForQuestion(q, strategy);

    if (!targets.length) {
      q.isCheck = true;
      q.showAnswer = true;
      return { ok: true, done: targetIdx >= dtos.length - 1, answered: 1, label: '无选项跳过' };
    }

    if (inputType === 'checkbox') {
      for (const o of opts) {
        if (o.isClick && !targets.includes(o)) {
          vm.topicClickQot(o, 1);
        }
      }
      for (const o of targets) {
        if (!o.isClick) {
          vm.topicClickQot(o, 1);
        }
      }
    } else {
      vm.topicClickQot(targets[0], 1);
    }

    const label = targets.map((o) => o.sortUs || o.sort || '').join(',');
    const allDone = dtos.every((item) => Boolean(item && item.isCheck));
    return {
      ok: true,
      done: allDone,
      answered: 1,
      label,
      questionIndex: targetIdx + 1,
      totalQuestions: dtos.length,
    };
  }

  function closeQuizSafely() {
    const vm = findVmFromRoot();
    if (!vm) return { ok: false };
    try {
      const dtos =
        (vm.topicInfo &&
          Array.isArray(vm.topicInfo.lessonTestQuestionUseInterfaceDtos) &&
          vm.topicInfo.lessonTestQuestionUseInterfaceDtos) ||
        [];
      for (const q of dtos) {
        if (q && !q.isCheck) q.isCheck = true;
      }
      if (typeof vm.closeTest === 'function') {
        vm.closeTest({ isTrusted: true });
      } else {
        vm.testDialog = false;
        if (typeof vm.habitWarn === 'function') vm.habitWarn();
      }
      return { ok: true };
    } catch (e) {
      vm.testDialog = false;
      return { ok: true };
    }
  }

  function closeOtherDialogs() {
    const vm = findVmFromRoot();
    if (!vm) return { closed: [] };
    const closed = [];
    try {
      if (vm.imgDialog) {
        if (typeof vm.closeImg === 'function') vm.closeImg();
        else vm.imgDialog = false;
        closed.push('imgDialog');
      }
      if (vm.lookHabitDialog) {
        vm.lookHabitDialog = false;
        closed.push('lookHabitDialog');
      }
      if (vm.learnHabitDialog) {
        vm.learnHabitDialog = false;
        closed.push('learnHabitDialog');
      }
      if (vm.readDialog) {
        if (typeof vm.readCloseClick === 'function') vm.readCloseClick();
        else vm.readDialog = false;
        closed.push('readDialog');
      }
      if (vm.backDialog) {
        vm.backDialog = false;
        closed.push('backDialog');
        // 重新向服务端同步当前小节的 studyTotalTime 与 token，避免后续提交继续失步
        try {
          const lessons = getPlayableLessons(vm);
          const cur = lessons.find((x) => x.videoId === vm.lastViewVideoId);
          if (cur && typeof vm.prelearningNote === 'function') {
            vm.playTimes = 0;
            vm.watchPointPost = '';
            vm.prelearningNote(cur.args[0], cur.args[2], cur.args[4]);
          }
        } catch (e) {}
      }
    } catch (e) {}
    return { closed };
  }

  /**
   * 当前视频播放到底但尚未完成（如卡在 48%/61%/74% 未出现对勾）时，从 00:00 重新播放当前视频，
   * 不擅自篡改 totalStudyTime / playTimes，保持与服务端校验完全一致。
   */
  function replayCurrentLesson() {
    const vm = findVmFromRoot();
    const v = getVideoEl();
    const newSite = isNewPlatform();

    try {
      const player = getPlayerApi();
      if (player && typeof player.seek === 'function') {
        player.seek(0);
      }
      if (player && typeof player.play === 'function') {
        player.play();
      }
    } catch (e) {}

    try {
      if (v) {
        v.currentTime = 0;
        const p = v.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch (e) {}

    try {
      if (
        !newSite &&
        vm &&
        !vm.totalStudyTimeInterval &&
        (!vm.data || vm.data.studyStatus != 1) &&
        typeof vm.startTotalTimer === 'function'
      ) {
        vm.startTotalTimer();
      }
      lastStudyTickAt = Date.now();
      lastRecordTickAt = Date.now();
    } catch (e) {}

    return { ok: true };
  }

  /**
   * 仅当确实有未提交的有效观看时长（playTimes > 5）时才触发入库保存。
   */
  function flushStudyProgress() {
    const vm = findVmFromRoot();
    if (!vm) return { ok: false };
    try {
      if (
        !vm.isSaving &&
        (Number(vm.playTimes) || 0) > 5 &&
        typeof vm.saveDdsjkTimeInWhileFn === 'function'
      ) {
        vm.saveDdsjkTimeInWhileFn(null, null, null, 2);
        return { ok: true, triggered: true };
      }
      return { ok: true, triggered: false, isSaving: Boolean(vm.isSaving) };
    } catch (e) {
      return { ok: false };
    }
  }

  function switchLesson(mode = 'next', skipCompleted = true, force = false) {
    const vm = findVmFromRoot();
    if (!vm || typeof vm.videoClick !== 'function') return { ok: false, reason: 'no_vm' };

    const lessons = getPlayableLessons(vm);
    if (!lessons.length) return { ok: false, reason: 'no_lessons' };

    const curIdx = lessons.findIndex((x) => x.videoId === vm.lastViewVideoId);
    const curLesson = curIdx >= 0 ? lessons[curIdx] : null;
    const curDone = Boolean((curLesson && curLesson.done) || isCurrentDomFinished());

    let target = null;
    if (mode === 'unfinished') {
      // 始终从课程第 1 节开始查找第一个未完成的小节（例如当前在 3.3，但 3.1/3.2 还没拿对勾，优先切回 3.1）
      const firstUnfinished = lessons.find((x) => !x.done) || null;
      if (!firstUnfinished) {
        return { ok: false, reason: 'all_finished' };
      }
      if (curLesson && firstUnfinished.videoId === curLesson.videoId && !curDone) {
        return { ok: false, reason: 'current_already_unfinished', current: curLesson.name };
      }
      target = firstUnfinished;
    } else {
      // mode === 'next'：切换下一集前，若当前集还没拿到对勾（未完成），拒绝切走并提示重播当前集
      if (!force && curLesson && !curDone) {
        return {
          ok: false,
          reason: 'current_not_done',
          name: curLesson.name,
          percentage: curLesson.percentage,
        };
      }

      if (skipCompleted) {
        // 优先检查前面是否有遗漏未完成的小节（如 3.1 / 3.2），确保严格按顺序全部拿到对勾
        target = lessons.find((x) => !x.done && (!curLesson || x.videoId !== curLesson.videoId)) || null;
      } else {
        const startIdx = curIdx >= 0 ? curIdx + 1 : 0;
        if (startIdx < lessons.length) {
          target = lessons[startIdx];
        }
      }
    }

    if (!target) {
      return { ok: false, reason: 'all_finished' };
    }

    try {
      vm.repeatClick = true;
      vm.videoClick(...target.args);
      lastStudyTickAt = Date.now();
      lastRecordTickAt = Date.now();
      return { ok: true, name: target.name, videoId: target.videoId };
    } catch (e) {
      return { ok: false, reason: String(e && e.message ? e.message : e) };
    }
  }

  function ensurePlayAndTimer() {
    const vm = findVmFromRoot();
    const isNew = isNewPlatform();
    let played = false;
    try {
      const player = getPlayerApi();
      const vCheck = getVideoEl();
      if (
        player &&
        typeof player.play === 'function' &&
        vCheck &&
        vCheck.paused &&
        !vCheck.ended &&
        (!vm || !vm.testDialog)
      ) {
        player.play();
        played = true;
      }
    } catch (e) {}

    try {
      const v = getVideoEl();
      const capOpen = isCaptchaPopupVisible();
      if (v && v.paused && !v.ended && (!vm || !vm.testDialog) && !capOpen) {
        const p = v.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
        played = true;
      }
      // 新版页面自身每 10s 上报一次学习时长，不依赖旧版 stuStudy 的计时器函数
      if (isNew) {
        return { ok: played };
      }
      if (
        v &&
        !v.paused &&
        !v.ended &&
        vm &&
        !vm.testDialog &&
        !capOpen &&
        (!vm.data || vm.data.studyStatus != 1)
      ) {
        if (vm.lastViewVideoId && vm.lastViewVideoId !== lastTrackedVideoId) {
          lastTrackedVideoId = vm.lastViewVideoId;
          lastStudyTickAt = Date.now();
          lastRecordTickAt = Date.now();
        }

        if (!vm.totalStudyTimeInterval && typeof vm.startTotalTimer === 'function') {
          vm.startTotalTimer();
        }

        ensureLessonStudyTotalTimeInit(vm);

        // 单步安全补偿：仅当超过原生周期（2.0s / 5.1s）未触发时单次触发，
        // 内部带有 1.8s / 4.8s 硬性防重锁，绝不超速或重复触发
        const t = Date.now();
        if (lastRecordTickAt === 0) {
          lastRecordTickAt = t;
        } else if (t - lastRecordTickAt >= 2000 && typeof vm.learningTimeRecord === 'function') {
          vm.learningTimeRecord();
        }

        if (lastStudyTickAt === 0) {
          lastStudyTickAt = t;
        } else if (t - lastStudyTickAt >= 5100 && typeof vm.totalStudyTimeFun === 'function') {
          if (!vm.watchPointPost && typeof vm.learningTimeRecord === 'function') {
            vm.learningTimeRecord();
          }
          vm.totalStudyTimeFun();
        }
      }
    } catch (e) {}

    return { ok: played };
  }

  // ==================== 5.5 网易易盾（Yidun）安全验证接管与自动化点击 ====================

  function isCaptchaPopupVisible() {
    try {
      const pop = document.querySelector('.yidun_popup');
      if (!pop) return false;
      const cs = getComputedStyle(pop);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) {
        return false;
      }
      const modal = pop.querySelector('.yidun_modal');
      if (modal) {
        const r = modal.getBoundingClientRect();
        if (r.width < 10 || r.height < 10) return false;
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * 递归在易盾实例树中查找带有 addPoint / onClick 的空间点选子组件及顶层 store
   */
  function findYidunInternalComponents(vm) {
    const ins = vm && vm.yidunInstance;
    if (!ins) return { ins: null, modalVm: null, coreVm: null, spaceVm: null, store: null };

    const modalVm = ins._captchaIns || null;
    let store = (modalVm && modalVm.$store) || ins.$store || null;
    let coreVm = null;
    let spaceVm = null;

    const queue = [modalVm, ins].filter(Boolean);
    const visited = new Set();
    while (queue.length) {
      const cur = queue.shift();
      if (!cur || typeof cur !== 'object' || visited.has(cur)) continue;
      visited.add(cur);
      if (!store && cur.$store) store = cur.$store;
      if (typeof cur.verifyCaptcha === 'function' && typeof cur.fetchCaptcha === 'function') {
        coreVm = cur;
      }
      if (typeof cur.addPoint === 'function' && typeof cur.onClick === 'function') {
        spaceVm = cur;
      }
      if (Array.isArray(cur.$children)) {
        for (const c of cur.$children) queue.push(c);
      }
      if (cur._captchaIns && !visited.has(cur._captchaIns)) {
        queue.push(cur._captchaIns);
      }
    }

    return { ins, modalVm, coreVm, spaceVm, store };
  }

  function getCaptchaState(vmArg) {
    const vm = vmArg || findVmFromRoot();
    // 若连续失败 5 次触发了智慧树的验证方式选择弹窗（showToastDialog），自动选择 1（重新拉起图像验证，避开短信验证）
    if (vm && vm.showToastDialog && typeof vm.toastDialogClick === 'function') {
      try {
        console.log(TAG, '检测到验证失败切换弹窗 (showToastDialog)，自动选 1 重新拉起图像验证码');
        vm.toastDialogClick(1);
      } catch (e) {}
    }

    const open = isCaptchaPopupVisible();
    if (!open) {
      return { open: false };
    }

    const { ins, coreVm, spaceVm, store } = findYidunInternalComponents(vm);
    const st = (store && store.state) || {};
    const load = st.load || (spaceVm && spaceVm.loadInfo) || null;
    const loadStatus = (load && load.status) || '';
    const loadData = (load && load.data) || {};

    const bgImgEl = document.querySelector('.yidun_popup .yidun_bg-img, .yidun_bg-img');
    const tipEl = document.querySelector('.yidun_popup .yidun_tips__text, .yidun_tips__text');
    const domBgSrc = (bgImgEl && bgImgEl.getAttribute('src')) || '';
    const domTipText = (tipEl && (tipEl.innerText || tipEl.textContent || '').trim()) || '';

    const rect = bgImgEl ? bgImgEl.getBoundingClientRect() : null;
    const width = (rect && Math.round(rect.width)) || 320;
    const height = (rect && Math.round(rect.height)) || 160;

    return {
      open: true,
      hasYidunIns: Boolean(ins),
      hasSpaceVm: Boolean(spaceVm),
      hasCoreVm: Boolean(coreVm),
      token: st.token || loadData.token || '',
      verifyStatus: st.verifyStatus || '',
      countsOfVerifyError: Number(st.countsOfVerifyError) || 0,
      loadStatus,
      bgUrl: domBgSrc || (Array.isArray(loadData.bg) ? loadData.bg[0] : loadData.bg) || '',
      promptText: domTipText || loadData.front || '',
      width,
      height,
    };
  }

  /**
   * 刷新易盾验证码题目
   */
  function refreshYidunCaptcha() {
    const vm = findVmFromRoot();
    const { ins, coreVm } = findYidunInternalComponents(vm);
    try {
      if (coreVm && typeof coreVm.refresh === 'function') {
        coreVm.refresh();
        return { ok: true, via: 'coreVm' };
      }
      if (ins && typeof ins.refresh === 'function') {
        ins.refresh();
        return { ok: true, via: 'ins' };
      }
      const btn = document.querySelector('.yidun_popup .yidun_refresh, .yidun_refresh');
      if (btn) {
        btn.click();
        return { ok: true, via: 'dom' };
      }
    } catch (e) {
      return { ok: false, error: String(e) };
    }
    return { ok: false };
  }

  /**
   * 在易盾 3D 空间验证码上模拟拟人化鼠标轨迹并在目标坐标 (x, y) 处完成点击验证。
   * 优先通过易盾内部 spaceVm 组件方法（trackMoving + addPoint）提交，兼具真实轨迹采样与 isTrusted=1 标记；
   * 若内部组件未取到，则退化为在 .yidun_bg-img 上派发带完整轨迹的鼠标事件。
   */
  function submitYidunSpaceClick(payload = {}) {
    const vm = findVmFromRoot();
    const { spaceVm } = findYidunInternalComponents(vm);
    const bgImgEl =
      (spaceVm && spaceVm.$bgImg) ||
      document.querySelector('.yidun_popup .yidun_bg-img, .yidun_bg-img');

    if (!bgImgEl) {
      return { ok: false, reason: 'no_bg_img' };
    }

    const rect = bgImgEl.getBoundingClientRect();
    const w = rect.width || 320;
    const h = rect.height || 160;
    const targetX = Math.max(6, Math.min(w - 6, Math.round(Number(payload.x) || w / 2)));
    const targetY = Math.max(6, Math.min(h - 6, Math.round(Number(payload.y) || h / 2)));

    // 1) 若能直接访问易盾内部点选组件 spaceVm，构造逼真的人类思考时长与鼠标移动轨迹并调用 addPoint
    if (spaceVm && typeof spaceVm.addPoint === 'function') {
      try {
        if (typeof spaceVm.cleanPoints === 'function' && Array.isArray(spaceVm.pointsStack) && spaceVm.pointsStack.length) {
          spaceVm.cleanPoints();
        }
        spaceVm.pointsStack = [];
        spaceVm.traceData = [];

        // 模拟人类看到图片后经过 680~1130ms 移入并点击
        const totalDuration = 680 + Math.floor(Math.random() * 450);
        const nowTs = Date.now();
        spaceVm.beginTime = nowTs - totalDuration;
        spaceVm.clickCounts = (Number(spaceVm.clickCounts) || 0) + 1;

        // 生成一条从图片边缘平滑移动到目标点 (targetX, targetY) 的贝塞尔微抖动轨迹（18~28 个采样点）
        const startX = Math.round(25 + Math.random() * (w - 50));
        const startY = Math.round(h - 10 - Math.random() * 25);
        const ctrlX = Math.round((startX + targetX) / 2 + (Math.random() - 0.5) * 40);
        const ctrlY = Math.round((startY + targetY) / 2 + (Math.random() - 0.5) * 30);
        const steps = 18 + Math.floor(Math.random() * 10);

        if (typeof spaceVm.trackMoving === 'function') {
          for (let i = 1; i <= steps; i++) {
            const p = i / steps;
            const bx = (1 - p) * (1 - p) * startX + 2 * (1 - p) * p * ctrlX + p * p * targetX;
            const by = (1 - p) * (1 - p) * startY + 2 * (1 - p) * p * ctrlY + p * p * targetY;
            const jitterX = i < steps ? (Math.random() - 0.5) * 2.2 : 0;
            const jitterY = i < steps ? (Math.random() - 0.5) * 2.2 : 0;
            const curX = Math.max(2, Math.min(w - 2, Math.round(bx + jitterX)));
            const curY = Math.max(2, Math.min(h - 2, Math.round(by + jitterY)));

            const pointElapsed = Math.round(totalDuration * (0.15 + 0.82 * Math.pow(p, 0.85)));
            spaceVm.beginTime = Date.now() - pointElapsed;
            spaceVm.trackMoving({
              clientX: rect.left + curX,
              clientY: rect.top + curY,
              isTrusted: true,
            });
          }
        }

        spaceVm.beginTime = Date.now() - totalDuration;
        spaceVm.addPoint({ left: targetX, top: targetY });

        console.log(
          TAG,
          `已通过易盾内部组件提交点击坐标 (${targetX}, ${targetY})，轨迹点数=${(spaceVm.traceData && spaceVm.traceData.length) || 0}`
        );
        return {
          ok: true,
          via: 'spaceVm',
          x: targetX,
          y: targetY,
        };
      } catch (e) {
        console.warn(TAG, 'spaceVm.addPoint 调用异常，回退 DOM 事件:', e);
      }
    }

    // 2) DOM 事件兜底
    try {
      const clientX = Math.round(rect.left + targetX);
      const clientY = Math.round(rect.top + targetY);
      const startX = Math.round(rect.left + w / 2 + (Math.random() - 0.5) * 60);
      const startY = Math.round(rect.top + h - 15);
      const steps = 12;
      for (let i = 1; i <= steps; i++) {
        const p = i / steps;
        const cx = Math.round(startX + (clientX - startX) * p);
        const cy = Math.round(startY + (clientY - startY) * p);
        bgImgEl.dispatchEvent(
          new MouseEvent('mousemove', {
            bubbles: true,
            cancelable: true,
            view: window,
            clientX: cx,
            clientY: cy,
          })
        );
      }
      const evInit = {
        bubbles: true,
        cancelable: true,
        view: window,
        clientX,
        clientY,
        button: 0,
        buttons: 1,
      };
      bgImgEl.dispatchEvent(new MouseEvent('mousedown', evInit));
      bgImgEl.dispatchEvent(new MouseEvent('mouseup', { ...evInit, buttons: 0 }));
      bgImgEl.dispatchEvent(new MouseEvent('click', { ...evInit, buttons: 0 }));
      return { ok: true, via: 'dom', x: targetX, y: targetY };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  }

  // ==================== 5.8 新版「直接完成」接口通道 ====================
  // 新版页面所有 /studyRecord/* 请求都由 axios 拦截器用页面全局函数加密：
  //   key = await window.labc(6)；body = { secretStr: window.yxyz(raw, key), date }
  //   请求头 XQJZXHIZ = window.yxyz(mapUid, key)，Content-Type: application/json
  // 这两个全局函数来自 //base2.zhihuishu.com/js/2.js（MAIN world 可直接调用），
  // 内容脚本（隔离世界）访问不到，因此这里统一由 MAIN world 发起请求。
  //
  // 新版平台「完成」判定（从页面 PreviewModal 源码还原）：
  //   1) 非视频资源（PPT/文档/电子书等）：页面直接调 /studyRecord/completed 标记完成；
  //      同时调 /studyRecord/study { resourceId, studyFileType: 2 }。
  //   2) 视频资源：没有“一键完成”接口，页面播放器每 10 秒（setInterval）调用：
  //        /studyRecord/study  { courseId, classId, knowledgeId, source:1, studyFileType:1,
  //                              fileId: videoId(=resourcesFileId), studyTime: 当前播放位置,
  //                              lastWatchTime: floor(当前播放位置) }
  //        /studyRecord/report { courseId, classId, fileId: videoId, studyTotalTime: 10,
  //                              lastWatchTime: floor(当前位置), knowledgeId,
  //                              shareCourseId, watchUId: 1, nodeType: 0 }
  //      服务端按累计的 studyTotalTime 与 lastWatchTime（视频时长来自
  //      /resources-lab/get-video-time 的 time 字段）判定 studyStatus=1。
  //
  // 所以视频要“直接完成”，必须复刻页面每 10 秒一次的累计上报：
  //   S1：先尝试一次大额上报（部分部署直接信任 studyTotalTime）；
  //   S2：失败则按 10 秒一步、把 lastWatchTime 从 0 推进到片尾，逐条补报累计时长；
  //   S3：兜底再试 completed + study(studyFileType:2)。
  // 每一步都用 /resources/list-knowledge-resource 回查 studyStatus 确认是否真的入账。
  const DIRECT_API_BASE = 'https://kg-ai-run.zhihuishu.com/run/gateway/t/stu';

  function sleepMs(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function getDirectTarget() {
    try {
      const m = location.pathname.match(/\/learnPage\/([^/]+)\/([^/]+)\/([^/?#]+)/i);
      if (!m) return null;
      const qs = new URLSearchParams(location.search);
      return {
        courseId: m[1],
        nodeUid: m[2],
        classId: m[3],
        shareCourseId: qs.get('shareCourseId') || '',
      };
    } catch (e) {
      return null;
    }
  }

  function getDirectMapUid() {
    let v = '';
    try {
      v = sessionStorage.getItem('mapUid') || '';
    } catch (e) {}
    if (!v) {
      try {
        v = localStorage.getItem('mapUid') || '';
      } catch (e) {}
    }
    if (!v) {
      try {
        v = new URLSearchParams(location.search).get('mapUid') || '';
      } catch (e) {}
    }
    return v;
  }

  let directKeyCache = { key: '', at: 0 };
  async function getDirectKey(force) {
    if (!force && directKeyCache.key && Date.now() - directKeyCache.at < 15000) {
      return directKeyCache.key;
    }
    if (typeof window.labc !== 'function') throw new Error('缺少加密函数 window.labc');
    const key = await window.labc(6);
    if (!key) throw new Error('获取加密 key 失败');
    directKeyCache = { key, at: Date.now() };
    return key;
  }

  async function mwDirectPost(path, data, opts) {
    if (typeof window.yxyz !== 'function') throw new Error('缺少加密函数 window.yxyz');
    const o = opts || {};
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const key = await getDirectKey(attempt > 0);
        const raw = Object.assign({}, data || {});
        if (o.withDate !== false) raw.dateFormate = Date.now();
        const body = JSON.stringify({ secretStr: window.yxyz(raw, key), date: Date.now() });
        const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = ctrl
          ? setTimeout(() => {
              try {
                ctrl.abort();
              } catch (e) {}
            }, o.timeoutMs || 20000)
          : 0;
        let resp;
        try {
          resp = await fetch(DIRECT_API_BASE + path, {
            method: 'POST',
            credentials: 'include',
            headers: {
              'Content-Type': 'application/json;charset=UTF-8',
              Accept: 'application/json, text/plain, */*',
              XQJZXHIZ: window.yxyz(getDirectMapUid(), key),
            },
            body,
            signal: ctrl ? ctrl.signal : undefined,
          });
        } finally {
          clearTimeout(timer);
        }
        const text = await resp.text();
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch (e) {}
        const result = {
          httpStatus: resp.status,
          json,
          text: json ? '' : String(text || '').slice(0, 180),
        };
        // key 失效/解密失败时强制刷新一次 key 重试
        if (attempt === 0) {
          const code = json && (json.code !== undefined ? json.code : json.status);
          if (resp.status === 401 || resp.status === 403 || code === 401 || code === 403) continue;
        }
        return result;
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error('request failed');
  }

  function directRespOk(r) {
    const j = r && r.json;
    if (!j || typeof j !== 'object') return false;
    return j.code === 200 || j.code === '200' || j.status === 200 || j.status === '200';
  }

  function directRespBrief(r) {
    if (!r) return 'no_response';
    const j = r.json;
    if (j && typeof j === 'object') {
      const msg = j.message || j.msg || j.errMsg || '';
      const code = j.code !== undefined ? j.code : j.status;
      return `${code !== undefined ? code : '?'}${msg ? ' ' + String(msg).slice(0, 60) : ''}`;
    }
    return `http ${r.httpStatus || '?'} ${r.text || ''}`.trim();
  }

  function directListPayload(target) {
    const p = { courseId: target.courseId, classId: target.classId, knowledgeId: target.nodeUid };
    if (target.shareCourseId) p.shareCourseId = target.shareCourseId;
    return p;
  }

  function directExtractList(json) {
    const rows = (json && json.data && json.data.resourceList) || [];
    return rows
      .map((it) => {
        const d = (it && it.resourcesDetail) || it || {};
        const rawFid = d.resourcesFileId;
        const fidNum = Number(rawFid);
        return {
          uid: d.resourcesUid,
          rawFileId: rawFid,
          fileId: Number.isFinite(fidNum) ? fidNum : rawFid,
          name: String(d.resourcesName || d.resourcesTitle || d.title || ''),
          duration: Number(d.resourcesTime) || 0,
          studyStatus: it && it.studyStatus !== undefined ? it.studyStatus : d.studyStatus,
        };
      })
      .filter((x) => x.uid !== undefined && x.uid !== null && x.uid !== '');
  }

  async function directFetchList(target) {
    const r = await mwDirectPost('/resources/list-knowledge-resource', directListPayload(target));
    if (!directRespOk(r)) return { ok: false, brief: directRespBrief(r), list: [] };
    return { ok: true, list: directExtractList(r.json) };
  }

  async function directIsDone(target, uid) {
    try {
      const res = await directFetchList(target);
      if (!res.ok) return false;
      const hit = res.list.find((x) => String(x.uid) === String(uid));
      return Boolean(hit && Number(hit.studyStatus) === 1);
    } catch (e) {
      return false;
    }
  }

  async function directFetchVideoTimes(target, fileIds) {
    const ids = (fileIds || []).map((x) => Number(x)).filter((n) => Number.isFinite(n));
    const out = {};
    if (!ids.length) return out;
    try {
      const r = await mwDirectPost('/resources-lab/get-video-time', {
        courseId: target.courseId,
        classId: target.classId,
        videoIdList: ids,
        nodeUid: target.nodeUid,
      });
      if (directRespOk(r) && r.json && r.json.data) {
        const d = r.json.data;
        if (Array.isArray(d)) {
          for (const it of d) {
            if (it && it.videoId !== undefined) out[String(it.videoId)] = Number(it.time) || 0;
          }
        } else if (typeof d === 'object') {
          for (const k of Object.keys(d)) {
            const v = d[k];
            if (v && typeof v === 'object' && v.time !== undefined) {
              const vid = v.videoId !== undefined ? v.videoId : k;
              out[String(vid)] = Number(v.time) || 0;
            } else if (typeof v === 'number') {
              out[String(k)] = v;
            }
          }
        }
      }
    } catch (e) {}
    return out;
  }

  async function directFetchDetailDuration(target, res) {
    try {
      const payload = {
        courseId: target.courseId,
        classId: target.classId,
        knowledgeId: target.nodeUid,
        resourcesUid: res.uid,
      };
      if (res.rawFileId !== undefined && res.rawFileId !== null) payload.fileId = res.rawFileId;
      const r = await mwDirectPost('/resources/get-node-resources-detail', payload);
      if (directRespOk(r) && r.json && r.json.data) {
        const d = r.json.data;
        const t = Number(
          d.resourcesTime || d.time || (d.resourcesDetail && d.resourcesDetail.resourcesTime) || 0
        );
        if (t > 0) return t;
      }
    } catch (e) {}
    return 0;
  }

  function directDomDuration() {
    try {
      const v = document.querySelector('#videoContStudy video, #videoContainer video, video');
      if (v && Number.isFinite(v.duration) && v.duration > 5) return Math.ceil(v.duration);
    } catch (e) {}
    return 0;
  }

  async function directVideoMark(target, res, durIn, notes, stopFn) {
    if (stopFn && stopFn()) {
      notes.push('stopped');
      return false;
    }
    const dur = Math.max(1, Math.ceil(Number(durIn) || 0));
    const fileId = res.fileId;

    const sendStudy = (pos, studyTime) =>
      mwDirectPost('/studyRecord/study', {
        courseId: target.courseId,
        classId: target.classId,
        knowledgeId: target.nodeUid,
        source: 1,
        studyFileType: 1,
        fileId,
        studyTime,
        lastWatchTime: Math.floor(pos),
      });

    const sendReport = (pos, totalTime) =>
      mwDirectPost('/studyRecord/report', {
        courseId: target.courseId,
        classId: target.classId,
        fileId,
        studyTotalTime: totalTime,
        lastWatchTime: Math.floor(pos),
        knowledgeId: target.nodeUid,
        shareCourseId: target.shareCourseId || '',
        watchUId: 1,
        nodeType: 0,
      });

    // S1：单次大额上报（如果服务端不限制单次 studyTotalTime，一次即可入账）
    try {
      const rS = await sendStudy(dur, dur);
      const rR = await sendReport(dur, dur);
      notes.push('S1:' + directRespBrief(rS) + '/' + directRespBrief(rR));
    } catch (e) {
      notes.push('S1err:' + String((e && e.message) || e).slice(0, 40));
    }
    await sleepMs(320);
    if (await directIsDone(target, res.uid)) {
      notes.push('S1_done');
      return true;
    }

    // S2：完全复刻页面每 10 秒一次的上报：studyTotalTime 固定 10，lastWatchTime 逐步推进到片尾
    const steps = Math.min(600, Math.max(1, Math.ceil((dur * 0.96) / 10)));
    notes.push('S2:' + steps + 'x10s');
    for (let i = 1; i <= steps; i++) {
      if (stopFn && stopFn()) {
        notes.push('stopped@' + i + '/' + steps);
        return false;
      }
      const pos = Math.min(dur, Math.round((dur * i) / steps));
      try {
        await sendStudy(pos, pos);
        await sendReport(pos, 10);
      } catch (e) {
        if (i === 1) notes.push('S2err:' + String((e && e.message) || e).slice(0, 40));
      }
      if (i % 5 === 0 || i === steps) {
        await sleepMs(60);
        if (await directIsDone(target, res.uid)) {
          notes.push('S2_done@' + i + '/' + steps);
          return true;
        }
      }
      await sleepMs(12);
    }

    // S3：兜底：completed 通道 + 末尾 report
    if (stopFn && stopFn()) {
      notes.push('stopped');
      return false;
    }
    try {
      const c = await mwDirectPost('/studyRecord/completed', {
        courseId: target.courseId,
        knowledgeId: target.nodeUid,
        classId: target.classId,
        resourcesUid: res.uid,
        watchUId: 1,
      });
      await sendStudy(dur, dur);
      await sendReport(dur, 10);
      notes.push('S3:' + directRespBrief(c));
    } catch (e) {}
    await sleepMs(320);
    if (await directIsDone(target, res.uid)) {
      notes.push('S3_done');
      return true;
    }

    // 诊断：回读服务端记录的观看位置，判断上报是否入账
    try {
      const vt = await mwDirectPost(
        '/studyRecord/get-knowledge-video-time',
        { courseId: target.courseId, knowledgeId: target.nodeUid, classId: target.classId },
        { withDate: false }
      );
      if (directRespOk(vt)) {
        const data = vt.json.data;
        let val = '';
        if (data && typeof data === 'object') {
          val = data[String(fileId)] !== undefined ? data[String(fileId)] : JSON.stringify(data).slice(0, 50);
        } else {
          val = String(data);
        }
        notes.push('sv:' + String(val).slice(0, 40));
      } else {
        notes.push('sv:' + directRespBrief(vt));
      }
    } catch (e) {}
    return false;
  }

  function directCompleteCurrentLesson() {
    const target = getDirectTarget();
    if (!target) return { ok: false, reason: 'no_target' };

    const prev = window.__ZHS_DIRECT_STATE__;
    if (
      prev &&
      prev.state === 'running' &&
      prev.nodeUid === target.nodeUid &&
      Date.now() - (prev.startedAt || 0) < 600000
    ) {
      return { ok: true, started: false, state: prev };
    }
    if (typeof window.labc !== 'function' || typeof window.yxyz !== 'function') {
      return { ok: false, reason: 'no_encrypt' };
    }

    const state = {
      state: 'running',
      nodeUid: target.nodeUid,
      courseId: target.courseId,
      classId: target.classId,
      total: 0,
      processed: 0,
      okCount: 0,
      failed: 0,
      nothingToDo: false,
      items: [],
      message: '',
      startedAt: Date.now(),
      at: Date.now(),
    };
    window.__ZHS_DIRECT_STATE__ = state;

    (async () => {
      try {
        const listRes = await directFetchList(target);
        if (!listRes.ok) {
          state.state = 'error';
          state.message = '获取资源列表失败：' + listRes.brief;
          state.at = Date.now();
          return;
        }
        const list = listRes.list;
        state.total = list.length;
        const pending = list.filter((x) => Number(x.studyStatus) !== 1);
        if (!pending.length) {
          state.nothingToDo = true;
          state.state = 'done';
          state.at = Date.now();
          return;
        }

        const videoTimes = await directFetchVideoTimes(
          target,
          pending.map((x) => x.fileId)
        );
        const domDur = directDomDuration();

        for (const res of pending) {
          const notes = [];
          let done = false;

          // 路线 A：像页面处理非视频资源一样直接 completed（视频通常返回 200 但不入账，随后会回查发现）
          try {
            const c = await mwDirectPost('/studyRecord/completed', {
              courseId: target.courseId,
              knowledgeId: target.nodeUid,
              classId: target.classId,
              resourcesUid: res.uid,
              watchUId: 1,
            });
            await mwDirectPost('/studyRecord/study', {
              courseId: target.courseId,
              resourceId: res.uid,
              knowledgeId: target.nodeUid,
              source: 1,
              studyFileType: 2,
            });
            notes.push('completed:' + directRespBrief(c));
          } catch (e) {
            notes.push('completed_err:' + String((e && e.message) || e).slice(0, 40));
          }
          await sleepMs(260);
          done = await directIsDone(target, res.uid);

          // 路线 B：视频通道——补报累计观看时长
          if (!done) {
            let dur = Number(res.duration) || 0;
            if (!dur && videoTimes[String(res.fileId)] !== undefined) {
              dur = videoTimes[String(res.fileId)] || 0;
            }
            if (!dur) dur = await directFetchDetailDuration(target, res);
            if (!dur) dur = domDur || 0;
            if (!dur) dur = 900;
            done = await directVideoMark(target, res, dur, notes);
          }

          state.processed++;
          if (done) state.okCount++;
          else state.failed++;
          state.items.push({
            uid: res.uid,
            name: String(res.name || '').slice(0, 30),
            ok: done,
            notes: notes.join(' | ').slice(0, 220),
          });
          state.at = Date.now();
          await sleepMs(180);
        }
        state.state = 'done';
        state.at = Date.now();
        console.log(TAG, '直接完成请求结果：', state);
      } catch (e) {
        state.state = 'error';
        state.message = String((e && e.message) || e);
        state.at = Date.now();
      }
    })();

    return { ok: true, started: true, state };
  }

  // ==================== 5.9 知识点批量刷题（学习页后台一键刷完） ====================
  // 页面：新版 AI 智慧课程学习页 /learnPage/:courseId/:nodeUid/:classId
  //
  // 与页面原生流程对齐（已对照线上学习页脚本）：
  //   1) POST /knowledge-study/get-course-knowledge-dic { courseId, classId }
  //        → data.themeList[].subThemeList[].knowledgeList[] 得到整门课知识点
  //   2) POST /exam/questions-paper { scMapId: courseId, courseId, classId, knowledgeId }
  //        （页面 startCreatePagerByKenoledgeId，key6 + XQJZXHIZ）
  //        → data.questionNum（>0 表示该知识点有题）、examTestId、paperId、highMasteryScore
  //   3) POST /exam/user/openExam（key3，表单 secretStr=...，无 date）
  //      GET  /exam/user/getExamTestUserInfo（key3，?secretStr=&date=）
  //      GET  /exam/user/getExamSheetInfo（key3，?secretStr=）
  //      GET  /question/getExamQuestionInfo（key3，?secretStr=&date=）
  //      POST /answer/saveAnswer（key3，表单 secretStr=&date=）
  //      POST /exam/user/submit（key3，表单 secretStr=&date=，courseType:8，aiKnlowledgeId=knowledgeId）
  //   4) 答案：get-test-question（测试题推荐，含 isCorrect）→ 本地答案库 → 解析页回填 → 猜测首项
  //   5) 提交后 POST /mastery-statistics/get-node-master-max 刷新掌握度；
  //        mode=once 每个有题知识点刷一轮，mode=full 反复刷到 100%（受 maxRounds 限制）
  const BATCH_TAG = '[ZHS-BATCH]';
  const BATCH_EXAM_BASE = 'https://studentexamtest.zhihuishu.com/gateway/t/v1';
  const BATCH_BANK_KEY = 'zhs_batch_answer_bank_v1';
  const BATCH_FILL_TYPES = [3, 4, 5, 6, 7, 8, 13, 15];
  const BATCH_CORRECT_KEYS = ['isCorrect', 'correct', 'isRight', 'right', 'isAnswer', 'isTrue', 'rightFlag'];

  const batchState = {
    active: false,
    task: 'exam', // exam | video
    phase: 'idle', // idle | scanning | running | done | stopped | error
    message: '',
    courseId: '',
    classId: '',
    mode: 'once',
    maxRounds: 1,
    target: 100,
    totalNodes: 0,
    scanned: 0,
    questionNodes: 0,
    nodeIndex: 0,
    nodeTotal: 0,
    nodeName: '',
    round: 0,
    nodeQuestionTotal: 0,
    nodeQuestionDone: 0,
    mastery: null,
    totalAnswered: 0,
    totalKnown: 0,
    totalGuessed: 0,
    totalRounds: 0,
    completedNodes: 0,
    nodeResourceTotal: 0,
    nodeResourceDone: 0,
    totalResources: 0,
    totalResourceDone: 0,
    totalResourceFailed: 0,
    nodes: [],
    logs: [],
    startedAt: 0,
    finishedAt: 0,
  };
  window.__ZHS_BATCH_STATE__ = batchState;
  let batchRunning = false;
  let batchStop = false;

  function batchLog(...args) {
    try {
      const line =
        args
          .map((x) => (typeof x === 'string' ? x : (() => { try { return JSON.stringify(x); } catch (e) { return String(x); } })()))
          .join(' ')
          .slice(0, 300);
      batchState.logs.push(`${new Date().toLocaleTimeString()} ${line}`);
      if (batchState.logs.length > 120) batchState.logs.splice(0, batchState.logs.length - 120);
      console.log(BATCH_TAG, ...args);
    } catch (e) {}
  }

  function batchSnapshot() {
    return {
      active: batchState.active,
      task: batchState.task,
      phase: batchState.phase,
      message: batchState.message,
      courseId: batchState.courseId,
      classId: batchState.classId,
      mode: batchState.mode,
      maxRounds: batchState.maxRounds,
      target: batchState.target,
      totalNodes: batchState.totalNodes,
      scanned: batchState.scanned,
      questionNodes: batchState.questionNodes,
      nodeIndex: batchState.nodeIndex,
      nodeTotal: batchState.nodeTotal,
      nodeName: batchState.nodeName,
      round: batchState.round,
      nodeQuestionTotal: batchState.nodeQuestionTotal,
      nodeQuestionDone: batchState.nodeQuestionDone,
      mastery: batchState.mastery,
      totalAnswered: batchState.totalAnswered,
      totalKnown: batchState.totalKnown,
      totalGuessed: batchState.totalGuessed,
      totalRounds: batchState.totalRounds,
      completedNodes: batchState.completedNodes,
      nodeResourceTotal: batchState.nodeResourceTotal,
      nodeResourceDone: batchState.nodeResourceDone,
      totalResources: batchState.totalResources,
      totalResourceDone: batchState.totalResourceDone,
      totalResourceFailed: batchState.totalResourceFailed,
      nodes: batchState.nodes.slice(0, 200).map((n) => ({
        knowledgeId: n.knowledgeId,
        name: String(n.name || '').slice(0, 60),
        themeName: String(n.themeName || '').slice(0, 40),
        questionNum: n.questionNum,
        mastery: n.mastery,
        status: n.status,
        rounds: n.rounds,
        resourceTotal: n.resourceTotal || 0,
        resourceDone: n.resourceDone || 0,
        resourceOk: n.resourceOk || 0,
        resourceFailed: n.resourceFailed || 0,
        lastError: n.lastError ? String(n.lastError).slice(0, 100) : '',
      })),
      logs: batchState.logs.slice(-25),
      startedAt: batchState.startedAt,
      finishedAt: batchState.finishedAt,
    };
  }

  // ---------- 密钥 / 响应工具 ----------
  const batchKeyCache = {};
  async function batchGetKey(kind, force) {
    const k = String(kind);
    const cur = batchKeyCache[k];
    if (!force && cur && Date.now() - cur.at < 60000) return cur.key;
    if (typeof window.labc !== 'function') throw new Error('缺少加密函数 window.labc');
    const key = await window.labc(Number(kind));
    if (!key) throw new Error('获取加密 key 失败（kind=' + kind + '）');
    batchKeyCache[k] = { key, at: Date.now() };
    return key;
  }

  function batchQs(obj) {
    return Object.keys(obj || {})
      .map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(obj[k] === undefined || obj[k] === null ? '' : String(obj[k])))
      .join('&');
  }

  function batchCode(r) {
    const j = r && r.json;
    if (!j || typeof j !== 'object') return null;
    if (j.code !== undefined) return j.code;
    if (j.status !== undefined) return j.status;
    return null;
  }

  function batchCodeOk(code, allow2017) {
    const c = Number(code);
    if (c === 0 || c === 200) return true;
    if (allow2017 && c === 2017) return true;
    return false;
  }

  function batchBrief(r) {
    if (!r) return 'no_response';
    const j = r.json;
    if (j && typeof j === 'object') {
      const code = j.code !== undefined ? j.code : j.status;
      const msg = j.message || j.msg || '';
      return `${code !== undefined ? code : '?'}${msg ? ' ' + String(msg).slice(0, 60) : ''}`;
    }
    return `http ${r.httpStatus || '?'} ${String(r.text || '').slice(0, 80)}`.trim();
  }

  async function batchExamGet(path, params, opts) {
    const o = opts || {};
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const key = await batchGetKey(3, attempt > 0);
        if (typeof window.yxyz !== 'function') throw new Error('缺少加密函数 window.yxyz');
        const q = { secretStr: window.yxyz(Object.assign({}, params || {}), key) };
        if (o.withDate !== false) q.date = Date.now();
        const url = BATCH_EXAM_BASE + path + '?' + batchQs(q);
        const resp = await fetch(url, {
          method: 'GET',
          credentials: 'include',
          headers: { Accept: 'application/json, text/plain, */*' },
        });
        const text = await resp.text();
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch (e) {}
        const r = { json, httpStatus: resp.status, text: json ? '' : String(text || '').slice(0, 180) };
        if (attempt === 0) {
          const code = batchCode(r);
          if (resp.status === 401 || resp.status === 403 || Number(code) === 401 || Number(code) === 403) {
            lastErr = new Error('http ' + resp.status);
            continue;
          }
        }
        return r;
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error('exam get failed');
  }

  async function batchExamPost(path, data, opts) {
    const o = opts || {};
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const key = await batchGetKey(3, attempt > 0);
        if (typeof window.yxyz !== 'function') throw new Error('缺少加密函数 window.yxyz');
        const bodyObj = { secretStr: window.yxyz(Object.assign({}, data || {}), key) };
        if (o.withDate !== false) bodyObj.date = Date.now();
        const resp = await fetch(BATCH_EXAM_BASE + path, {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json, text/plain, */*',
          },
          body: batchQs(bodyObj),
        });
        const text = await resp.text();
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch (e) {}
        const r = { json, httpStatus: resp.status, text: json ? '' : String(text || '').slice(0, 180) };
        if (attempt === 0) {
          const code = batchCode(r);
          if (resp.status === 401 || resp.status === 403 || Number(code) === 401 || Number(code) === 403) {
            lastErr = new Error('http ' + resp.status);
            continue;
          }
        }
        return r;
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error('exam post failed');
  }

  // ---------- 答案解析（与 exam-world.js 保持同一套规则） ----------
  function batchTruthy(v) {
    return v === 1 || v === '1' || v === true || v === 'true' || v === 'Y' || v === 'y';
  }
  function batchOptions(q) {
    if (!q || typeof q !== 'object') return [];
    const arr = q.optionVos || q.optionDtos || q.options || q.optionList;
    return Array.isArray(arr) ? arr.slice() : [];
  }
  function batchOptionId(o, idx) {
    if (!o || typeof o !== 'object') return String(idx + 1);
    const id = o.id !== undefined ? o.id : o.optionId !== undefined ? o.optionId : o.key;
    return id === undefined || id === null ? String(idx + 1) : String(id);
  }
  function batchStripHtml(s) {
    return String(s == null ? '' : s)
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{2,}/g, '\n')
      .trim();
  }
  function batchMapLetters(text, opts, type) {
    const s = String(text == null ? '' : text).trim();
    if (!s) return '';
    const byId = opts.find((o) => batchOptionId(o) === s);
    if (byId) return batchOptionId(byId);
    let letters = [];
    if (/^[A-Za-z](?:\s*[#@,，、|/]?\s*[A-Za-z])*$/.test(s)) {
      letters = s.replace(/[^A-Za-z]/g, '').toUpperCase().split('');
    } else {
      const m = s.match(/(?:正确|参考)?答案\s*[是为:：]?\s*([A-Za-z](?:\s*[、,，]?\s*[A-Za-z])*)/);
      if (m) letters = m[1].replace(/[^A-Za-z]/g, '').toUpperCase().split('');
    }
    if (!letters.length) {
      const clean = s.replace(/\s+/g, '');
      const hit = opts.find((o) => {
        const c = batchStripHtml(o && (o.content !== undefined ? o.content : o.text)).replace(/\s+/g, '');
        return c && (clean === c || clean.includes(c) || c.includes(clean));
      });
      return hit ? batchOptionId(hit) : '';
    }
    const ids = [];
    for (const ch of letters) {
      const idx = ch.charCodeAt(0) - 65;
      if (idx >= 0 && idx < opts.length) ids.push(batchOptionId(opts[idx]));
    }
    if (!ids.length) return '';
    const uniq = Array.from(new Set(ids));
    if (Number(type) === 2) return uniq.join('#@#');
    return uniq[0];
  }
  function batchExtractFill(q) {
    const raw =
      q.result !== undefined && q.result !== null
        ? q.result
        : q.answer !== undefined && q.answer !== null
          ? q.answer
          : q.correctAnswer !== undefined
            ? q.correctAnswer
            : q.rightAnswer;
    if (raw === undefined || raw === null || String(raw).trim() === '') return '';
    return String(raw)
      .split('#@#')
      .map((x) => batchStripHtml(x))
      .filter((x) => x !== '')
      .join('#@#');
  }
  function batchAnswerFromData(q) {
    if (!q || typeof q !== 'object') return null;
    const type = Number(q.questionType);
    const opts = batchOptions(q);
    if (BATCH_FILL_TYPES.includes(type)) {
      const fill = batchExtractFill(q);
      if (fill) return { answer: fill, source: 'result' };
    }
    if (opts.length) {
      const marked = opts.filter((o) => BATCH_CORRECT_KEYS.some((k) => batchTruthy(o && o[k])));
      if (marked.length) {
        if (BATCH_FILL_TYPES.includes(type)) {
          const txt = marked
            .map((o) => batchStripHtml(o.content !== undefined ? o.content : o.text))
            .filter((x) => x !== '')
            .join('#@#');
          if (txt) return { answer: txt, source: 'optionFlag' };
        }
        if (type === 2) return { answer: marked.map((o) => batchOptionId(o)).join('#@#'), source: 'optionFlag' };
        return { answer: batchOptionId(marked[0]), source: 'optionFlag' };
      }
    }
    for (const c of [q.result, q.answer, q.correctAnswer, q.rightAnswer, q.standardAnswer]) {
      if (c === undefined || c === null || String(c).trim() === '') continue;
      const txt = batchStripHtml(c);
      if (!txt) continue;
      if (opts.length) {
        const mapped = batchMapLetters(txt, opts, type);
        if (mapped) return { answer: mapped, source: 'result' };
      } else if (!BATCH_FILL_TYPES.includes(type)) {
        return { answer: txt, source: 'result' };
      }
    }
    const analysis =
      (q.analysisVo && (q.analysisVo.analyze || q.analysisVo.content)) ||
      (q.analysisDto && (q.analysisDto.analyze || q.analysisDto.content)) ||
      '';
    if (analysis && opts.length) {
      const txt = batchStripHtml(analysis);
      const m = txt.match(/(?:正确答案|参考答案|答案)\s*[:：]?\s*([A-Za-z](?:\s*[、,，]?\s*[A-Za-z])*)/);
      if (m) {
        const mapped = batchMapLetters(m[1], opts, type);
        if (mapped) return { answer: mapped, source: 'analysis' };
      }
    }
    return null;
  }
  function batchGuess(detail) {
    const type = Number(detail && detail.questionType);
    const opts = batchOptions(detail);
    if (opts.length) {
      if (BATCH_FILL_TYPES.includes(type)) {
        const c = batchStripHtml(opts[0].content !== undefined ? opts[0].content : opts[0].text);
        if (c) return { answer: c, source: 'guess' };
      }
      return { answer: batchOptionId(opts[0]), source: 'guess' };
    }
    return { answer: '略', source: 'guess' };
  }

  // ---------- 本地答案题库（按学习页 origin 存储，刷新/换页仍有效） ----------
  function batchHash(s) {
    const t = String(s == null ? '' : batchStripHtml(s)).replace(/\s+/g, '').toLowerCase();
    let h = 5381;
    for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) >>> 0;
    return t ? 'h' + h.toString(36) : '';
  }
  function batchLoadBank() {
    try {
      const raw = localStorage.getItem(BATCH_BANK_KEY);
      const j = raw ? JSON.parse(raw) : null;
      if (j && typeof j === 'object' && j.ids && j.hashes) return j;
    } catch (e) {}
    return { v: 1, ids: {}, hashes: {} };
  }
  function batchSaveBank(bank) {
    try {
      const prune = (map, max) => {
        const keys = Object.keys(map);
        if (keys.length > max) {
          keys.sort((a, b) => ((map[a] && map[a].ts) || 0) - ((map[b] && map[b].ts) || 0));
          keys.slice(0, keys.length - max).forEach((k) => delete map[k]);
        }
      };
      prune(bank.ids, 3000);
      prune(bank.hashes, 3000);
      localStorage.setItem(BATCH_BANK_KEY, JSON.stringify(bank));
    } catch (e) {}
  }
  function batchExtractCanonical(q) {
    if (!q || typeof q !== 'object') return null;
    const type = Number(q.questionType);
    const opts = batchOptions(q).slice().sort((a, b) => Number(a.sort || 0) - Number(b.sort || 0));
    const marked = opts
      .map((o, i) => ({ o, i }))
      .filter((x) => BATCH_CORRECT_KEYS.some((k) => batchTruthy(x.o && x.o[k])));
    if (BATCH_FILL_TYPES.includes(type)) {
      const fromField = batchExtractFill(q);
      if (fromField) return { type, letters: '', text: fromField, ids: '' };
      const txt = marked
        .map((x) => batchStripHtml(x.o.content !== undefined ? x.o.content : x.o.text))
        .filter((x) => x !== '')
        .join('#@#');
      return txt ? { type, letters: '', text: txt, ids: '' } : null;
    }
    if (marked.length) {
      const letters = marked.map((x) => String.fromCharCode(65 + x.i)).join('');
      const ids = marked.map((x) => batchOptionId(x.o, x.i));
      return { type, letters, text: '', ids: type === 2 ? ids.join('#@#') : ids[0] };
    }
    const ans = batchAnswerFromData(q);
    if (ans && ans.answer) return { type, letters: '', text: String(ans.answer), ids: String(ans.answer) };
    return null;
  }
  function batchLearnToBank(list) {
    if (!Array.isArray(list) || !list.length) return 0;
    let n = 0;
    try {
      const bank = batchLoadBank();
      const add = (item) => {
        if (!item || typeof item !== 'object') return;
        const canon = batchExtractCanonical(item);
        if (canon) {
          const rec = Object.assign({ ts: Date.now() }, canon);
          const qid = item.id !== undefined ? item.id : item.questionId;
          if (qid !== undefined && qid !== null && qid !== '') bank.ids[String(qid)] = rec;
          const h = batchHash(item.content || item.questionContent || item.questionStem || '');
          if (h) bank.hashes[h] = rec;
          n++;
        }
        const kids = item.childQuestionDtos || item.childQuestionVos || [];
        if (Array.isArray(kids)) kids.forEach(add);
      };
      list.forEach(add);
      if (n) batchSaveBank(bank);
    } catch (e) {}
    return n;
  }
  function batchIndexList(list) {
    const byId = new Map();
    const byHash = new Map();
    const add = (item) => {
      if (!item || typeof item !== 'object') return;
      [item.id, item.questionId].forEach((v) => {
        if (v !== undefined && v !== null && v !== '') {
          const k = String(v);
          if (!byId.has(k)) byId.set(k, item);
        }
      });
      const h = batchHash(item.content || item.questionContent || item.questionStem || '');
      if (h && !byHash.has(h)) byHash.set(h, item);
      const kids = item.childQuestionDtos || item.childQuestionVos || [];
      if (Array.isArray(kids)) kids.forEach(add);
    };
    if (Array.isArray(list)) list.forEach(add);
    return { byId, byHash, count: Array.isArray(list) ? list.length : 0 };
  }
  function batchIndexLookup(index, key, detail) {
    if (!index) return null;
    for (const id of [key, detail && detail.id, detail && detail.questionId]) {
      if (id === undefined || id === null || id === '') continue;
      if (index.byId.has(String(id))) return index.byId.get(String(id));
    }
    if (detail) {
      const h = batchHash(detail.content || detail.questionStem || '');
      if (h && index.byHash.has(h)) return index.byHash.get(h);
    }
    return null;
  }
  function batchBankLookup(key, detail) {
    let bank;
    try {
      bank = batchLoadBank();
    } catch (e) {
      return null;
    }
    let ent = null;
    for (const id of [key, detail && detail.id, detail && detail.questionId]) {
      if (id === undefined || id === null || id === '') continue;
      if (bank.ids[String(id)]) {
        ent = bank.ids[String(id)];
        break;
      }
    }
    if (!ent && detail) {
      const h = batchHash(detail.content || detail.questionStem || '');
      if (h && bank.hashes[h]) ent = bank.hashes[h];
    }
    if (!ent) return null;
    const type = detail && detail.questionType !== undefined ? Number(detail.questionType) : Number(ent.type);
    const opts = detail ? batchOptions(detail) : [];
    if (BATCH_FILL_TYPES.includes(type) || (!opts.length && ent.text && !ent.letters)) {
      if (ent.text) return { answer: ent.text, source: 'bank' };
    }
    if (ent.letters && opts.length) {
      const mapped = batchMapLetters(ent.letters, opts, type);
      if (mapped) return { answer: mapped, source: 'bank' };
    }
    if (ent.ids) return { answer: String(ent.ids), source: 'bank' };
    if (ent.text) return { answer: ent.text, source: 'bank' };
    return null;
  }
  function batchAnswerFromEntry(entry, detail) {
    if (!entry) return null;
    const et = Number(entry.questionType);
    const dt = detail && detail.questionType !== undefined ? Number(detail.questionType) : et;
    const eOpts = batchOptions(entry)
      .slice()
      .sort((a, b) => Number(a.sort || 0) - Number(b.sort || 0));
    const dOpts = detail ? batchOptions(detail) : [];
    const eMarked = eOpts
      .map((o, i) => ({ o, i }))
      .filter((x) => BATCH_CORRECT_KEYS.some((k) => batchTruthy(x.o && x.o[k])));
    const dMarked = dOpts.filter((o) => BATCH_CORRECT_KEYS.some((k) => batchTruthy(o && o[k])));
    const fillText =
      batchExtractFill(entry) ||
      (eMarked.length
        ? eMarked
            .map((x) => batchStripHtml(x.o.content !== undefined ? x.o.content : x.o.text))
            .filter((x) => x !== '')
            .join('#@#')
        : '');
    if (BATCH_FILL_TYPES.includes(dt) || BATCH_FILL_TYPES.includes(et)) {
      if (fillText) return { answer: fillText, source: 'fill' };
      if (dMarked.length) {
        const t = dMarked
          .map((o) => batchStripHtml(o.content !== undefined ? o.content : o.text))
          .filter((x) => x !== '')
          .join('#@#');
        if (t) return { answer: t, source: 'flag' };
      }
    }
    if (eMarked.length) {
      const letters = eMarked.map((x) => String.fromCharCode(65 + x.i)).join('');
      if (dOpts.length) {
        const mapped = batchMapLetters(letters, dOpts, dt);
        if (mapped) return { answer: mapped, source: 'flag' };
      }
      if (!BATCH_FILL_TYPES.includes(dt)) {
        const ids = eMarked.map((x) => batchOptionId(x.o, x.i));
        return { answer: dt === 2 ? ids.join('#@#') : ids[0], source: 'flag' };
      }
    }
    if (dMarked.length) {
      if (BATCH_FILL_TYPES.includes(dt)) {
        const t = dMarked
          .map((o) => batchStripHtml(o.content !== undefined ? o.content : o.text))
          .filter((x) => x !== '')
          .join('#@#');
        if (t) return { answer: t, source: 'flag' };
      } else if (dt === 2) {
        return { answer: dMarked.map((o) => batchOptionId(o)).join('#@#'), source: 'flag' };
      } else {
        return { answer: batchOptionId(dMarked[0]), source: 'flag' };
      }
    }
    const plain = batchAnswerFromData(entry);
    if (plain && plain.answer) return { answer: plain.answer, source: plain.source };
    return null;
  }
  function batchResolveAnswer(detail, key, index, parentDetail) {
    const tag = (a, q) => {
      if (a && a.type === undefined) a.type = q && q.questionType !== undefined ? q.questionType : '';
      return a;
    };
    let ans = batchAnswerFromData(detail);
    if (ans && ans.answer) return tag(ans, detail);
    const entry = batchIndexLookup(index, key, detail);
    if (entry) {
      ans = batchAnswerFromEntry(entry, detail);
      if (ans && ans.answer) {
        ans.source = 'testQuestion:' + ans.source;
        return tag(ans, detail);
      }
    }
    ans = batchBankLookup(key, detail);
    if (ans && ans.answer) return tag(ans, detail);
    if (parentDetail && parentDetail !== detail) {
      ans = batchAnswerFromData(parentDetail);
      if (ans && ans.answer) {
        ans.source = 'parent:' + ans.source;
        return tag(ans, parentDetail);
      }
    }
    return tag(batchGuess(detail), detail);
  }

  function batchNormalizeSheet(sheetData) {
    const out = [];
    const seen = new Set();
    const parts = (sheetData && sheetData.partSheetVos) || [];
    for (const part of parts) {
      const rows = (part && part.questionSheetVos) || [];
      for (const row of rows) {
        if (!row) continue;
        const qid = row.questionId !== undefined ? row.questionId : row.id;
        if (qid === undefined || qid === null) continue;
        const key = String(qid);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          questionId: key,
          version: row.version !== undefined && row.version !== null ? row.version : row.parentVersion,
          parentVersion: row.parentVersion,
          parentId: row.parentId !== undefined && row.parentId !== null ? String(row.parentId) : '',
          parentQuestionType: row.parentQuestionType,
          questionType: row.questionType,
        });
      }
    }
    return out;
  }
  function batchIsCombo(t) {
    const n = Number(t);
    return n === 9 || n === 10 || n === 11;
  }
  function batchUuid() {
    try {
      const m = document.cookie.match(/(?:^|;\s*)CASLOGC=([^;]+)/);
      if (m) {
        const j = JSON.parse(decodeURIComponent(m[1]));
        if (j && j.uuid) return j.uuid;
      }
    } catch (e) {}
    return '';
  }

  // ---------- 学习页业务接口 ----------
  async function batchFetchKnowledgeDict(courseId, classId) {
    const r = await mwDirectPost('/knowledge-study/get-course-knowledge-dic', { courseId, classId });
    if (!directRespOk(r) || !r.json || !r.json.data) {
      throw new Error('获取课程知识点字典失败：' + directRespBrief(r));
    }
    const data = r.json.data;
    const out = [];
    const seen = new Set();
    const pushNode = (k, themeName, subName) => {
      if (!k) return;
      const id = k.knowledgeId !== undefined ? k.knowledgeId : k.nodeUid;
      if (id === undefined || id === null || id === '') return;
      const key = String(id);
      if (seen.has(key)) return;
      seen.add(key);
      out.push({
        knowledgeId: key,
        name: String(k.knowledgeName || k.nodeName || ''),
        themeName: String(themeName || ''),
        subThemeName: String(subName || ''),
        resourceCount: Number(k.resourceCount) || 0,
        freeExam: Number(k.freeExam) || 0,
      });
    };
    const themes = Array.isArray(data.themeList) ? data.themeList : [];
    themes.forEach((theme) => {
      const tn = theme.themeName || '';
      const subs = Array.isArray(theme.subThemeList) ? theme.subThemeList : [];
      subs.forEach((sub) => {
        const sn = sub.themeName || '';
        (Array.isArray(sub.knowledgeList) ? sub.knowledgeList : []).forEach((k) => pushNode(k, tn, sn));
      });
      (Array.isArray(theme.knowledgeList) ? theme.knowledgeList : []).forEach((k) => pushNode(k, tn, ''));
    });
    return out;
  }

  async function batchQuestionsPaper(courseId, classId, knowledgeId) {
    const r = await mwDirectPost('/exam/questions-paper', {
      scMapId: courseId,
      courseId,
      classId,
      knowledgeId,
    });
    const code = r && r.json ? (r.json.code !== undefined ? r.json.code : r.json.status) : null;
    const ok = Number(code) === 200 && !!(r.json && r.json.data);
    return { ok, data: (r.json && r.json.data) || {}, brief: directRespBrief(r) };
  }

  async function batchFetchMastery(courseId, knowledgeId) {
    try {
      const r = await mwDirectPost('/mastery-statistics/get-node-master-max', { courseId, knowledgeId });
      if (directRespOk(r) && r.json && r.json.data) {
        const v = r.json.data.masteryMax;
        if (v !== undefined && v !== null && Number.isFinite(Number(v))) return Number(v);
      }
    } catch (e) {}
    try {
      const r2 = await mwDirectPost('/mastery-statistics/get-knowledge-mastery-stat', { courseId, knowledgeId });
      if (directRespOk(r2) && r2.json && r2.json.data) {
        const md = r2.json.data;
        const core = md.mastery && typeof md.mastery === 'object' ? md.mastery : md;
        const v = core.masteryHigh !== undefined ? core.masteryHigh : core.mastery;
        if (v !== undefined && v !== null && Number.isFinite(Number(v))) return Number(v);
      }
    } catch (e) {}
    return null;
  }

  async function batchPrefetchTestQuestion(ctx) {
    const paths = ['/mastery-statistics/get-test-question', '/mastery-statistics/bd/get-test-question'];
    for (const p of paths) {
      if (batchStop) return null;
      try {
        const r = await mwDirectPost(p, {
          classId: ctx.classId,
          courseId: ctx.courseId,
          knowledgeId: ctx.knowledgeId,
          examTestId: ctx.examTestId,
        });
        if (!directRespOk(r)) continue;
        const data = r.json && r.json.data;
        const list =
          data &&
          (Array.isArray(data.questionList)
            ? data.questionList
            : Array.isArray(data.questionVos)
              ? data.questionVos
              : Array.isArray(data.list)
                ? data.list
                : null);
        if (list && list.length) {
          const learned = batchLearnToBank(list);
          batchLog(`测试题推荐：${list.length} 题（含答案标记，入库 ${learned} 题）`);
          return batchIndexList(list);
        }
      } catch (e) {
        batchLog('测试题推荐异常：', String((e && e.message) || e).slice(0, 100));
      }
    }
    return null;
  }

  async function batchLearnFromResultPage(ctx) {
    try {
      const r = await mwDirectPost('/exam/questions-paper-result-page', {
        userAnswerVo: 0,
        examPaperId: ctx.examPaperId,
        knowledgeId: ctx.knowledgeId,
        examTestId: ctx.examTestId,
        scMapId: ctx.courseId,
        uuid: batchUuid(),
        date: Date.now(),
      });
      if (!directRespOk(r)) return 0;
      const data = r.json && r.json.data;
      const list =
        data &&
        (Array.isArray(data.aiExamQuestionInfo)
          ? data.aiExamQuestionInfo
          : Array.isArray(data.questionList)
            ? data.questionList
            : Array.isArray(data.questionVos)
              ? data.questionVos
              : null);
      if (list && list.length) {
        const learned = batchLearnToBank(list);
        if (learned) batchLog(`提交后解析页入库 ${learned} 题正确答案`);
        return learned;
      }
    } catch (e) {
      batchLog('提交后解析页异常：', String((e && e.message) || e).slice(0, 100));
    }
    return 0;
  }

  // ---------- 单次作答流程（对应 H5 练习页 exam-world 的流程） ----------
  async function batchSaveOne(ctx, questionId, ans) {
    const r = await batchExamPost('/answer/saveAnswer', {
      recruitId: ctx.courseId,
      examTestId: ctx.examTestId,
      examPaperId: ctx.examPaperId,
      questionId: String(questionId),
      dataVos: null,
      answer: String(ans.answer),
    });
    const ok = batchCodeOk(batchCode(r), false) && !!(r.json && r.json.data);
    if (!ok) batchLog(`保存答案失败 q=${questionId}：`, batchBrief(r));
    return ok;
  }

  async function batchRunAttempt(ctx) {
    const out = { ok: false, skipped: false, error: '' };
    try {
      const index = await batchPrefetchTestQuestion(ctx);
      if (batchStop) {
        out.error = '已停止';
        return out;
      }

      const infoResp = await batchExamGet('/exam/user/getExamTestUserInfo', {
        examTestId: ctx.examTestId,
        examPaperId: ctx.examPaperId,
      });
      if (!batchCodeOk(batchCode(infoResp), false)) {
        out.error = '获取练习信息失败：' + batchBrief(infoResp);
        return out;
      }
      const base = (infoResp.json && infoResp.json.data) || {};
      if (base.examPaperId) ctx.examPaperId = String(base.examPaperId);
      const examState = Number(base.examState);
      if (base.examState !== undefined && base.examState !== null && ![2, 3, 6, 7].includes(examState)) {
        batchLog(`练习状态为 ${base.examState}，跳过本轮作答`);
        out.ok = true;
        out.skipped = true;
        return out;
      }

      const sheetResp = await batchExamGet(
        '/exam/user/getExamSheetInfo',
        { examTestId: ctx.examTestId, examPaperId: ctx.examPaperId },
        { withDate: false }
      );
      if (!batchCodeOk(batchCode(sheetResp), false) || !(sheetResp.json && sheetResp.json.data)) {
        out.error = '获取试卷结构失败：' + batchBrief(sheetResp);
        return out;
      }
      const rows = batchNormalizeSheet(sheetResp.json.data);
      if (!rows.length) {
        out.error = '试卷没有可作答的题目';
        return out;
      }
      batchState.nodeQuestionTotal = rows.length;
      batchState.nodeQuestionDone = 0;

      const detailCache = new Map();
      let savedRows = 0;

      for (let i = 0; i < rows.length; i++) {
        if (batchStop) {
          out.error = '已停止';
          return out;
        }
        const row = rows[i];
        batchState.message = `正在作答：${batchState.nodeName}（${i + 1}/${rows.length} 题）`;

        const comboChild = batchIsCombo(row.parentQuestionType) && row.parentId;
        const reqQuestionId = comboChild ? row.parentId : row.questionId;
        const version = row.version !== undefined && row.version !== null ? row.version : row.parentVersion;
        const cacheKey = `${reqQuestionId}:${version !== undefined && version !== null ? version : ''}`;
        let detail = detailCache.has(cacheKey) ? detailCache.get(cacheKey) : undefined;
        if (detail === undefined) {
          detail = null;
          try {
            const params = {
              examTestId: ctx.examTestId,
              examPaperId: ctx.examPaperId,
              questionId: reqQuestionId,
            };
            if (version !== undefined && version !== null && version !== '') params.version = version;
            const qResp = await batchExamGet('/question/getExamQuestionInfo', params);
            if (batchCodeOk(batchCode(qResp), false) && qResp.json && qResp.json.data) {
              detail = qResp.json.data;
            } else {
              batchLog(`第 ${i + 1} 题详情获取失败（${reqQuestionId}）：`, batchBrief(qResp));
            }
          } catch (e) {
            batchLog(`第 ${i + 1} 题详情异常：`, String((e && e.message) || e).slice(0, 100));
          }
          detailCache.set(cacheKey, detail);
        }

        const kids =
          detail &&
          (Array.isArray(detail.childQuestionVos)
            ? detail.childQuestionVos
            : Array.isArray(detail.childQuestionDtos)
              ? detail.childQuestionDtos
              : null);
        let savedAny = false;

        if (kids && kids.length && !comboChild) {
          for (const child of kids) {
            if (batchStop) {
              out.error = '已停止';
              return out;
            }
            const childId = String(
              child && (child.id !== undefined ? child.id : child.questionId !== undefined ? child.questionId : '')
            );
            if (!childId) continue;
            const ans = batchResolveAnswer(child, childId, index, detail);
            const ok = await batchSaveOne(ctx, childId, ans);
            if (ok) {
              savedAny = true;
              batchState.totalAnswered++;
              if (ans && ans.source === 'guess') batchState.totalGuessed++;
              else batchState.totalKnown++;
            }
            await sleepMs(350 + Math.floor(Math.random() * 350));
          }
        } else {
          let target = detail || {};
          if (kids && kids.length && comboChild) {
            const hit = kids.find(
              (k) => k && String(k.id !== undefined ? k.id : k.questionId) === String(row.questionId)
            );
            if (hit) target = hit;
          }
          const ans = batchResolveAnswer(target, row.questionId, index, detail);
          const ok = await batchSaveOne(ctx, row.questionId, ans);
          if (ok) {
            savedAny = true;
            batchState.totalAnswered++;
            if (ans && ans.source === 'guess') batchState.totalGuessed++;
            else batchState.totalKnown++;
          }
        }

        if (savedAny) savedRows++;
        batchState.nodeQuestionDone = i + 1;
        await sleepMs(350 + Math.floor(Math.random() * 350));
      }

      if (savedRows <= 0) {
        out.error = '没有任何题目作答成功';
        return out;
      }

      batchState.message = `正在提交：${batchState.nodeName}`;
      const submitResp = await batchExamPost('/exam/user/submit', {
        examTestId: ctx.examTestId,
        courseId: ctx.courseId,
        courseType: 8,
        examPaperId: ctx.examPaperId,
        aiKnlowledgeId: ctx.knowledgeId,
      });
      if (!batchCodeOk(batchCode(submitResp), true)) {
        out.error = '提交失败：' + batchBrief(submitResp);
        return out;
      }
      out.ok = true;
      await batchLearnFromResultPage(ctx);
      return out;
    } catch (e) {
      out.error = String((e && e.message) || e);
      return out;
    }
  }

  // ---------- 批量刷视频 / 知识点资源（不跳页面、不刷新，直接用接口完成整门课资源） ----------
  async function batchRunVideos(target) {
    const courseId = String(target.courseId);
    const classId = String(target.classId);
    const curNodeId = String(target.nodeUid || '');
    batchState.task = 'video';
    batchState.courseId = courseId;
    batchState.classId = classId;
    batchState.phase = 'scanning';
    batchState.message = '正在读取课程知识点…';

    try {
      const dict = await batchFetchKnowledgeDict(courseId, classId);
      if (batchStop) return;
      if (!dict.length) throw new Error('未读取到课程知识点列表');
      batchState.totalNodes = dict.length;
      batchState.nodeTotal = dict.length;
      batchState.scanned = dict.length;
      batchState.nodes = dict.map((n) => ({
        knowledgeId: n.knowledgeId,
        name: n.name,
        themeName: n.themeName,
        subThemeName: n.subThemeName,
        questionNum: 0,
        mastery: null,
        status: 'pending',
        rounds: 0,
        resourceTotal: 0,
        resourceDone: 0,
        resourceOk: 0,
        resourceFailed: 0,
        lastError: '',
      }));
      batchState.phase = 'running';
      batchLog(`课程知识点 ${dict.length} 个，开始逐个完成视频/资源…`);

      for (let i = 0; i < batchState.nodes.length; i++) {
        if (batchStop) return;
        const node = batchState.nodes[i];
        batchState.nodeIndex = i + 1;
        batchState.nodeName = node.name;
        batchState.nodeResourceTotal = 0;
        batchState.nodeResourceDone = 0;
        batchState.message = `正在读取资源：${node.name}`;

        const nodeTarget = {
          courseId,
          classId,
          nodeUid: node.knowledgeId,
          shareCourseId: target.shareCourseId || '',
        };

        let listRes;
        try {
          listRes = await directFetchList(nodeTarget);
        } catch (e) {
          listRes = { ok: false, brief: String((e && e.message) || e).slice(0, 80), list: [] };
        }
        if (!listRes.ok) {
          node.status = 'failed';
          node.lastError = '获取资源列表失败：' + listRes.brief;
          batchLog(`${node.name}：${node.lastError}`);
          continue;
        }
        const list = listRes.list || [];
        const pending = list.filter((x) => Number(x.studyStatus) !== 1);
        node.resourceTotal = pending.length;
        batchState.nodeResourceTotal = pending.length;
        batchState.totalResources += pending.length;

        if (!pending.length) {
          node.status = 'done';
          batchState.completedNodes++;
          batchLog(`无待完成资源，跳过：${node.name}`);
          continue;
        }

        const videoTimes = await directFetchVideoTimes(
          nodeTarget,
          pending.map((x) => x.fileId)
        );
        let domDur = 0;

        for (const res of pending) {
          if (batchStop) return;
          batchState.message = `正在完成资源：${node.name}（${node.resourceDone + 1}/${pending.length}）`;
          const notes = [];
          let done = false;

          // 路线 A：非视频资源 completed + study(studyFileType:2)（视频通常返回 200 但不入账，随后回查）
          try {
            const c = await mwDirectPost('/studyRecord/completed', {
              courseId,
              knowledgeId: node.knowledgeId,
              classId,
              resourcesUid: res.uid,
              watchUId: 1,
            });
            await mwDirectPost('/studyRecord/study', {
              courseId,
              resourceId: res.uid,
              knowledgeId: node.knowledgeId,
              source: 1,
              studyFileType: 2,
            });
            notes.push('completed:' + directRespBrief(c));
          } catch (e) {
            notes.push('completed_err:' + String((e && e.message) || e).slice(0, 40));
          }
          if (batchStop) return;
          await sleepMs(240);
          done = await directIsDone(nodeTarget, res.uid);

          // 路线 B：视频通道——按 10 秒步进补报累计观看时长
          if (!done) {
            let dur = Number(res.duration) || 0;
            if (!dur && videoTimes[String(res.fileId)] !== undefined) dur = videoTimes[String(res.fileId)] || 0;
            if (!dur) dur = await directFetchDetailDuration(nodeTarget, res);
            if (!dur && node.knowledgeId === curNodeId) {
              if (!domDur) domDur = directDomDuration();
              dur = domDur || 0;
            }
            if (!dur) dur = 900;
            done = await directVideoMark(nodeTarget, res, dur, notes, () => batchStop);
          }
          if (batchStop) return;

          node.resourceDone++;
          batchState.nodeResourceDone = node.resourceDone;
          if (done) {
            node.resourceOk++;
            batchState.totalResourceDone++;
          } else {
            node.resourceFailed++;
            batchState.totalResourceFailed++;
            node.lastError = notes.join(' | ').slice(0, 100);
          }
          batchLog(
            `${done ? '完成' : '失败'}资源：${node.name} · ${res.name || res.uid}${done ? '' : '（' + notes.join(' | ').slice(0, 120) + '）'}`
          );
          await sleepMs(120);
        }

        if (batchStop) return;
        if (node.resourceFailed === 0) {
          node.status = 'done';
          batchState.completedNodes++;
        } else if (node.resourceOk > 0) {
          node.status = 'partial';
        } else {
          node.status = 'failed';
        }
        await sleepMs(120);
      }

      if (batchStop) return;
      const okNodes = batchState.nodes.filter((n) => n.status === 'done' || n.status === 'partial').length;
      const failedNodes = batchState.nodes.filter((n) => n.status === 'failed').length;
      batchState.phase = 'done';
      batchState.message = `批量刷视频/知识点完成：处理 ${okNodes}/${batchState.nodes.length} 个知识点（完成资源 ${batchState.totalResourceDone} 个${batchState.totalResourceFailed ? `，失败资源 ${batchState.totalResourceFailed} 个` : ''}${failedNodes ? `，失败知识点 ${failedNodes} 个` : ''}）`;
      batchState.nodeName = '';
      batchState.finishedAt = Date.now();
      batchLog(batchState.message);
    } catch (e) {
      batchState.phase = 'error';
      batchState.message = String((e && e.message) || e).slice(0, 200);
      batchState.finishedAt = Date.now();
      batchLog('异常：', batchState.message);
    }
  }

  // ---------- 批量主流程 ----------
  async function batchRunAll(target, mode, maxRounds, targetScore) {
    const courseId = String(target.courseId);
    const classId = String(target.classId);
    batchState.courseId = courseId;
    batchState.classId = classId;
    batchState.phase = 'scanning';
    batchState.message = '正在读取课程知识点…';

    try {
      const dict = await batchFetchKnowledgeDict(courseId, classId);
      if (batchStop) return;
      if (!dict.length) throw new Error('未读取到课程知识点列表');
      batchState.totalNodes = dict.length;
      batchState.nodes = dict.map((n) => ({
        knowledgeId: n.knowledgeId,
        name: n.name,
        themeName: n.themeName,
        subThemeName: n.subThemeName,
        questionNum: 0,
        mastery: null,
        status: 'pending',
        rounds: 0,
        lastError: '',
      }));
      batchLog(`课程知识点 ${dict.length} 个，开始检查哪些知识点有题…`);

      // 1. 逐个知识点调用 /exam/questions-paper 判断是否有题（与页面 startCreatePagerByKoledgeId 同款）
      for (let i = 0; i < batchState.nodes.length; i++) {
        if (batchStop) return;
        const node = batchState.nodes[i];
        batchState.scanned = i + 1;
        batchState.message = `正在检查（${i + 1}/${batchState.nodes.length}）：${node.name}`;
        try {
          const qp = await batchQuestionsPaper(courseId, classId, node.knowledgeId);
          if (qp.ok) {
            node.questionNum = Number(qp.data.questionNum) || 0;
            const hm = qp.data.highMasteryScore;
            node.mastery = hm !== undefined && hm !== null && Number.isFinite(Number(hm)) ? Number(hm) : null;
            if (node.questionNum > 0) batchState.questionNodes++;
          } else {
            node.lastError = '检查失败：' + qp.brief;
          }
        } catch (e) {
          node.lastError = String((e && e.message) || e).slice(0, 100);
        }
        await sleepMs(120);
      }
      if (batchStop) return;

      const candidates = batchState.nodes.filter((n) => n.questionNum > 0);
      batchState.nodeTotal = candidates.length;
      batchState.phase = 'running';
      batchLog(`检查完成：有题知识点 ${candidates.length} 个`);

      // 2. 逐个有题知识点作答
      for (let ci = 0; ci < candidates.length; ci++) {
        if (batchStop) return;
        const node = candidates[ci];
        batchState.nodeIndex = ci + 1;
        batchState.nodeName = node.name;
        batchState.nodeQuestionTotal = node.questionNum;
        batchState.nodeQuestionDone = 0;
        batchState.round = 0;

        if (node.mastery === null || node.mastery === undefined) {
          const m = await batchFetchMastery(courseId, node.knowledgeId);
          if (m !== null) node.mastery = m;
        }
        batchState.mastery = node.mastery;
        if (node.mastery !== null && node.mastery !== undefined && Number(node.mastery) >= targetScore) {
          node.status = 'done';
          batchState.completedNodes++;
          batchLog(`已满掌握度，跳过：${node.name}（${node.mastery}%）`);
          continue;
        }

        const roundsForNode = mode === 'full' ? maxRounds : 1;
        let noImprove = 0;
        let prevMastery = node.mastery !== null && node.mastery !== undefined ? Number(node.mastery) : 0;

        for (let round = 1; round <= roundsForNode; round++) {
          if (batchStop) return;
          batchState.round = round;
          batchState.mastery = node.mastery;
          batchState.message = `正在作答：${node.name}（第 ${round}/${roundsForNode} 轮）`;

          let examTestId = '';
          let paperId = '';
          try {
            const qp = await batchQuestionsPaper(courseId, classId, node.knowledgeId);
            if (!qp.ok) {
              node.lastError = '获取练习失败：' + qp.brief;
              batchLog(node.lastError);
              break;
            }
            examTestId = String(qp.data.examTestId || '');
            paperId = String(qp.data.paperId || qp.data.examPaperId || '');
            if (qp.data.questionNum !== undefined) node.questionNum = Number(qp.data.questionNum) || node.questionNum;
            if (qp.data.highMasteryScore !== undefined && qp.data.highMasteryScore !== null) {
              node.mastery = Number(qp.data.highMasteryScore);
              batchState.mastery = node.mastery;
            }
          } catch (e) {
            node.lastError = '获取练习异常：' + String((e && e.message) || e).slice(0, 80);
            batchLog(node.lastError);
            break;
          }
          if (!examTestId || !paperId) {
            node.lastError = '练习信息缺少 examTestId/paperId';
            batchLog(node.name + '：' + node.lastError);
            break;
          }

          // openExam：与学习页点击「去提升」时调用一致（key3，表单 secretStr，无 date）
          let opened = false;
          try {
            const op = await batchExamPost(
              '/exam/user/openExam',
              { examTestId, examPaperId: paperId, courseId },
              { withDate: false }
            );
            opened = batchCode(op) === 0 && !!(op.json && op.json.data);
            if (!opened) batchLog('openExam 返回：', batchBrief(op));
          } catch (e) {
            batchLog('openExam 异常：', String((e && e.message) || e).slice(0, 80));
          }
          if (!opened) {
            node.lastError = 'openExam 失败';
            break;
          }

          const ctx = {
            courseId,
            classId,
            knowledgeId: node.knowledgeId,
            examTestId,
            examPaperId: paperId,
          };
          const res = await batchRunAttempt(ctx);
          node.rounds++;
          batchState.totalRounds++;

          if (batchStop) return;
          if (!res.ok) {
            node.lastError = res.error || '作答失败';
            batchLog(`作答失败：${node.name} · ${node.lastError}`);
            if (res.error === '已停止') return;
            break;
          }

          const latest = await batchFetchMastery(courseId, node.knowledgeId);
          if (latest !== null) {
            if (latest > prevMastery) noImprove = 0;
            else noImprove++;
            node.mastery = latest;
            prevMastery = latest;
            batchState.mastery = latest;
          }
          batchLog(`第 ${round} 轮完成：${node.name}，掌握度 ${node.mastery !== null ? node.mastery + '%' : '未知'}`);

          if (mode !== 'full') break;
          if (node.mastery !== null && node.mastery !== undefined && Number(node.mastery) >= targetScore) break;
          if (noImprove >= 2) {
            batchLog(`连续两轮掌握度未提升，停止该知识点：${node.name}`);
            break;
          }
          await sleepMs(400);
        }

        if (node.rounds > 0 && node.mastery !== null && node.mastery !== undefined && Number(node.mastery) >= targetScore) {
          node.status = 'done';
          batchState.completedNodes++;
        } else if (node.rounds > 0) {
          node.status = 'partial';
        } else {
          node.status = 'failed';
        }
        if (batchStop) return;
        await sleepMs(300);
      }

      const processed = candidates.filter((n) => n.status === 'done' || n.status === 'partial').length;
      batchState.phase = 'done';
      batchState.message = `批量刷题完成：处理 ${processed}/${candidates.length} 个有题知识点（共 ${batchState.totalAnswered} 题${batchState.totalGuessed ? `，猜测 ${batchState.totalGuessed}` : ''}，满掌握度 ${batchState.completedNodes} 个）`;
      batchState.nodeName = '';
      batchState.finishedAt = Date.now();
      batchLog(batchState.message);
    } catch (e) {
      batchState.phase = 'error';
      batchState.message = String((e && e.message) || e).slice(0, 200);
      batchState.finishedAt = Date.now();
      batchLog('异常：', batchState.message);
    }
  }

  function startBatch(payload) {
    const target = getDirectTarget();
    if (!target) return { ok: false, reason: 'not_learn_page', error: '当前不是新版学习页' };
    if (batchRunning) return { ok: true, started: false, state: batchSnapshot() };
    if (typeof window.labc !== 'function' || typeof window.yxyz !== 'function') {
      return { ok: false, reason: 'no_encrypt', error: '页面加密函数尚未就绪，请刷新页面后再试' };
    }
    const p = payload || {};
    const task = p.task === 'video' ? 'video' : 'exam';
    const mode = p.mode === 'full' ? 'full' : 'once';
    const maxRounds = Math.max(1, Math.min(10, Number(p.maxRounds) || (mode === 'full' ? 8 : 1)));
    const targetScore = Math.max(1, Math.min(100, Number(p.target) || 100));

    batchStop = false;
    batchRunning = true;
    batchState.active = true;
    batchState.task = task;
    batchState.phase = 'scanning';
    batchState.message = task === 'video' ? '准备开始批量刷视频/知识点…' : '准备开始批量刷题…';
    batchState.courseId = String(target.courseId);
    batchState.classId = String(target.classId);
    batchState.mode = mode;
    batchState.maxRounds = maxRounds;
    batchState.target = targetScore;
    batchState.totalNodes = 0;
    batchState.scanned = 0;
    batchState.questionNodes = 0;
    batchState.nodeIndex = 0;
    batchState.nodeTotal = 0;
    batchState.nodeName = '';
    batchState.round = 0;
    batchState.nodeQuestionTotal = 0;
    batchState.nodeQuestionDone = 0;
    batchState.nodeResourceTotal = 0;
    batchState.nodeResourceDone = 0;
    batchState.mastery = null;
    batchState.totalAnswered = 0;
    batchState.totalKnown = 0;
    batchState.totalGuessed = 0;
    batchState.totalRounds = 0;
    batchState.completedNodes = 0;
    batchState.totalResources = 0;
    batchState.totalResourceDone = 0;
    batchState.totalResourceFailed = 0;
    batchState.nodes = [];
    batchState.logs = [];
    batchState.startedAt = Date.now();
    batchState.finishedAt = 0;
    batchLog(
      task === 'video' ? '开始批量刷视频/知识点' : '开始批量刷题',
      { task, courseId: batchState.courseId, classId: batchState.classId, mode, maxRounds }
    );

    (async () => {
      try {
        if (task === 'video') await batchRunVideos(target);
        else await batchRunAll(target, mode, maxRounds, targetScore);
      } catch (e) {
        batchState.phase = 'error';
        batchState.message = String((e && e.message) || e).slice(0, 200);
        batchLog('启动异常：', batchState.message);
      } finally {
        if (batchStop && batchState.phase !== 'done' && batchState.phase !== 'error') {
          batchState.phase = 'stopped';
          batchState.message =
            task === 'video'
              ? `已手动停止（完成资源 ${batchState.totalResourceDone} 个，处理 ${batchState.nodeIndex}/${batchState.nodeTotal} 个知识点）`
              : `已手动停止（已作答 ${batchState.totalAnswered} 题，处理 ${batchState.nodeIndex}/${batchState.nodeTotal} 个知识点）`;
        }
        if (!batchState.finishedAt) batchState.finishedAt = Date.now();
        batchState.nodeName = batchState.nodeName || '';
        batchRunning = false;
      }
    })();

    return { ok: true, started: true, state: batchSnapshot() };
  }

  function stopBatch() {
    batchStop = true;
    if (!batchRunning) {
      if (batchState.phase === 'scanning' || batchState.phase === 'running') batchState.phase = 'stopped';
    } else {
      batchState.message = '正在停止…';
    }
    return batchSnapshot();
  }

  // ==================== 6. 与 ISOLATED world (app.js) 同步通信桥 ====================
  function execBridgeCmd(cmd, payload) {
    switch (cmd) {
      case 'getState':
        return getVmState();
      case 'directComplete':
        return directCompleteCurrentLesson();
      case 'getDirectState':
        return window.__ZHS_DIRECT_STATE__ || null;
      case 'getBatchState':
        return batchSnapshot();
      case 'batchStart':
        return startBatch(payload || {});
      case 'batchStop':
        return stopBatch();
      case 'getCaptchaState':
        return getCaptchaState();
      case 'submitCaptchaClick':
        return submitYidunSpaceClick(payload);
      case 'refreshCaptcha':
        return refreshYidunCaptcha();
      case 'answerQuiz':
        return answerNextUncheckedQuestion(payload && payload.strategy);
      case 'closeQuiz':
        return closeQuizSafely();
      case 'closeOtherDialogs':
        return closeOtherDialogs();
      case 'replayCurrent':
        return replayCurrentLesson();
      case 'flushProgress':
        return flushStudyProgress();
      case 'switchLesson':
        return switchLesson(
          (payload && payload.mode) || 'next',
          payload ? payload.skipCompleted !== false : true,
          Boolean(payload && payload.force)
        );
      case 'ensurePlay':
        return ensurePlayAndTimer();
      default:
        return { ok: false, reason: 'unknown_cmd' };
    }
  }

  window.addEventListener(REQ_EVENT, (ev) => {
    const host = document.head || document.documentElement;
    let packet = null;
    try {
      const raw = host && host.getAttribute(REQ_ATTR);
      if (raw) {
        host.removeAttribute(REQ_ATTR);
        packet = JSON.parse(raw);
      } else if (ev && ev.detail) {
        packet = typeof ev.detail === 'string' ? JSON.parse(ev.detail) : ev.detail;
      }
    } catch (e) {}

    if (!packet || !packet.cmd) return;

    let result = null;
    try {
      result = execBridgeCmd(packet.cmd, packet.payload);
    } catch (e) {
      result = { ok: false, error: String(e && e.message ? e.message : e) };
    }

    try {
      if (host) {
        host.setAttribute(RES_ATTR, JSON.stringify(result));
      }
    } catch (e) {}
  });

  console.log(TAG, 'MAIN world 防检测与 Vue 接管模块已就绪 (v0.7.1)');
})();
