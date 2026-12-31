/**
 * 智慧树自动刷课 —— 内容脚本主体（v0.7.1）。
 *
 * 同时适配两套页面：
 *   A. 旧版共享课：studyvideoh5.zhihuishu.com/stuStudy
 *      - 通过同步桥接调用 main-world.js 接管的 stuStudy Vue 实例（vm）
 *      - 弹题作答 / 安全关闭 / 未完成重播 / 后台计时补偿
 *   B. 新版 AI 智慧课程：ai-smart-course-student-pro.zhihuishu.com/learnPage/:courseId/:nodeUid/:classId
 *      - Vue 3 + Element Plus，无 stuStudy 实例，改为纯 DOM/播放器驱动：
 *        自动播放静音、AI 随堂检测自动作答/跳过、资源级完成检测（.finished-icon / 80% 规则）、
 *        未完成自动重播、自动切换下一资源与下一知识点
 */
(() => {
  'use strict';
  if (window.__ZHS_APP__) return;
  window.__ZHS_APP__ = true;

  const CFG = window.ZHS_CONFIG || {};
  const SEL = CFG.selectors || {};
  const TXT = CFG.text || {};
  const NEW = CFG.newPlatform || {};

  function detectPlatform() {
    try {
      if (location.hostname === 'studyvideoh5.zhihuishu.com') return 'legacy';
      if (/\/learnPage\//i.test(location.pathname)) return 'new';
      if (/ai-smart-course/i.test(location.hostname)) return 'new';
    } catch (e) {}
    return 'legacy';
  }
  const PLATFORM = detectPlatform();
  const isNewSite = () => PLATFORM === 'new';

  const REQ_EVENT = '__zhs_mw_req__';
  const REQ_ATTR = 'data-zhs-req';
  const RES_ATTR = 'data-zhs-res';

  const DEFAULTS = {
    enabled: true,
    // 新版「直接完成」（实验性）：调用页面同款加密接口 /studyRecord/completed 把当前知识点资源直接标为已完成，失败自动回退正常播放
    directComplete: false,
    // 学习页「知识点批量刷题」：一键后台扫描整门课有题的知识点并自动作答提交
    batchMode: 'once', // once：每个有题知识点刷一轮；full：反复刷到满掌握度
    autoBatchExam: false, // 进入学习页后自动开始批量刷题
    autoBatchVideo: false, // 进入学习页后自动开始批量刷视频/知识点资源
    mute: true,
    speed: 1,
    autoNext: true,
    skipCompleted: true,
    keepPlaying: true,
    quiz: true,
    answerStrategy: 'first',
    showBadge: false,
    debug: true,
    autoCaptcha: true,
    aiProvider: 'siliconflow',
    aiBaseUrl: 'https://api.siliconflow.cn/v1',
    aiApiKey: '',
    aiModel: 'Qwen/Qwen2.5-VL-72B-Instruct',
  };

  const S = {
    settings: { ...DEFAULTS },
    stats: { quizAnswered: 0, nextClicked: 0, resumeClicked: 0, captchaSolved: 0, since: Date.now() },
    video: null,
    boundVideo: null,
    quizOpen: false,
    quizBusy: false,
    quiz: { q: '', clicks: 0 },
    captchaOpen: false,
    captchaBusy: false,
    lastCaptchaToken: '',
    lastCaptchaAttemptAt: 0,
    captchaErrorHint: '',
    advancePending: false,
    advanceTimer: 0,
    nextLockUntil: 0,
    lastHref: location.href,
    endedSrc: '',
    lastTime: 0,
    lastAdvanceAt: Date.now(),
    lastTimeupdateSyncAt: 0,
    replayingVideoId: '',
    replayCount: 0,
    replayDoneAdvancePending: false,
    resumeAt: 0,
    startAt: Date.now(),
    jumpTried: false,
    blocked: false,
    badge: null,
    // 新版页面专用状态
    newEndPending: false,
    newEndTimer: 0,
    newAdvancePending: false,
    newNonVideoClickAt: 0,
    newAllDoneKey: '',
    newLogKey: '',
    // 新版视频「真实观看进度」追踪：防止页面把续播点直接定位到末尾时被 80% 兜底误判为已完成
    newWatchKey: '',
    newWatchStart: 0,
    newWatchMax: 0,
    // 新版无视频/无片源时自动点资源卡片重试加载播放器
    newLoadKey: '',
    newLoadRetryAt: 0,
    newLoadRetryCount: 0,
    newNoSrcSince: 0,
    // 新版「直接完成」状态
    directKickAt: 0,
    directStatus: null,
    directDoneAt: 0,
    // 学习页「知识点批量刷题」状态
    batch: null,
    batchDismissed: false,
    batchHud: null,
    batchHudText: null,
    batchHudStop: null,
    batchHudClose: null,
    batchSyncAt: 0,
    batchAutoKey: '',
    batchAutoKickAt: 0,
    videoBatchAutoKey: '',
  };

  // ---------- 基础工具 ----------

  const now = () => Date.now();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rand = (a, b) => a + Math.random() * (b - a);
  const toArr = (v) => (Array.isArray(v) ? v : v ? [v] : []);

  function log(...args) {
    if (S.settings.debug) console.log('%c[ZHS]', 'color:#2f9e44;font-weight:700', ...args);
  }
  function warn(...args) {
    console.warn('[ZHS]', ...args);
  }
  function textOf(el) {
    if (!el) return '';
    return (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  }
  function isVisible(el) {
    if (!el || !el.isConnected || el.nodeType !== 1) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') return false;
    if (parseFloat(cs.opacity) === 0) return false;
    return true;
  }

  /**
   * 同步调用 MAIN world 的 Vue 桥接命令。
   */
  function callMainWorld(cmd, payload = {}) {
    const host = document.head || document.documentElement;
    if (!host) return null;
    try {
      host.setAttribute(REQ_ATTR, JSON.stringify({ cmd, payload }));
      window.dispatchEvent(new Event(REQ_EVENT));
      const raw = host.getAttribute(RES_ATTR);
      if (raw) {
        host.removeAttribute(RES_ATTR);
        return JSON.parse(raw);
      }
    } catch (e) {}
    return null;
  }

  /**
   * 兜底合成点击（仅当 Vue 实例不可用时使用）。
   */
  function clickEl(el) {
    if (!el || !el.isConnected) return false;
    const playerSel =
      toArr(SEL.playerContainer).join(', ') || '#container, #videoContStudy, #videoContainer';
    if (el.closest(playerSel)) return false;
    const r = el.getBoundingClientRect();
    const x = Math.round(r.left + r.width / 2) || 100;
    const y = Math.round(r.top + r.height / 2) || 100;
    const mouseInit = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: x,
      clientY: y,
      screenX: x,
      screenY: y,
      button: 0,
      buttons: 1,
    };
    try { el.dispatchEvent(new MouseEvent('mousedown', mouseInit)); } catch (e) {}
    try { el.dispatchEvent(new MouseEvent('mouseup', { ...mouseInit, buttons: 0 })); } catch (e) {}
    try { el.dispatchEvent(new MouseEvent('click', { ...mouseInit, buttons: 0 })); } catch (e) {}
    if (S.settings.debug) {
      log(`DOM 兜底点击 <${String(el.tagName).toLowerCase()}> "${textOf(el).slice(0, 24)}"`);
    }
    return true;
  }

  function queryFirst(selectors, root = document, mustVisible = true) {
    for (const sel of toArr(selectors)) {
      let nodes = [];
      try { nodes = root.querySelectorAll(sel); } catch (e) { continue; }
      for (const el of nodes) {
        if (!mustVisible || isVisible(el)) return el;
      }
    }
    return null;
  }

  // ---------- 配置 / 统计 ----------

  async function loadState() {
    try {
      const got = await chrome.storage.local.get(['settings', 'stats']);
      S.settings = { ...DEFAULTS, ...(got.settings || {}) };
      if (got.stats) S.stats = { ...S.stats, ...got.stats };
    } catch (e) {
      warn('读取配置失败，使用默认值', e);
    }
  }

  let saveTimer = 0;
  function saveStats() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try { chrome.storage.local.set({ stats: S.stats }); } catch (e) {}
    }, 800);
  }

  function bindStorage() {
    try {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !changes.settings) return;
        S.settings = { ...DEFAULTS, ...(changes.settings.newValue || {}) };
        log('设置已更新', S.settings);
      });
    } catch (e) {}
  }

  // ---------- 章节完成度判定 ----------

  function chapterItems() {
    for (const sel of toArr(SEL.chapterList)) {
      let nodes = [];
      try { nodes = [...document.querySelectorAll(sel)]; } catch (e) { continue; }
      if (nodes.length) return nodes;
    }
    return [];
  }

  function isActiveChapter(el) {
    return el.classList.contains(SEL.chapterActiveClass || 'current_play');
  }

  function isDoneChapter(el) {
    for (const sel of toArr(SEL.chapterDone)) {
      try { if (el.querySelector(sel)) return true; } catch (e) {}
    }
    return false;
  }

  function isCurrentChapterDoneInDom() {
    const items = chapterItems();
    const active = items.find(isActiveChapter);
    return active ? isDoneChapter(active) : false;
  }

  /**
   * 判断当前正在播放的小节是否真正结算为“已完成”（出现对勾 .time_icofinish 或 Vue isStudiedLesson === 1）。
   */
  function isCurrentLessonDone(st) {
    if (st && st.hasVm) {
      return Boolean(st.curDone);
    }
    return isCurrentChapterDoneInDom();
  }

  // ---------- 视频控制 ----------

  function ensureVideo() {
    if (S.video && S.video.isConnected) return S.video;
    for (const sel of toArr(SEL.video)) {
      let v = null;
      try { v = document.querySelector(sel); } catch (e) {}
      if (v) {
        S.video = v;
        S.boundVideo = null;
        S.lastTime = v.currentTime || 0;
        S.lastAdvanceAt = now();
        return v;
      }
    }
    S.video = null;
    return null;
  }

  function bindVideo(v) {
    if (S.boundVideo === v) return;
    S.boundVideo = v;

    v.addEventListener('ended', () => {
      S.endedSrc = v.currentSrc || v.src || '';
      if (isNewSite()) {
        scheduleNewEndCheck(rand(1800, 3000));
      } else {
        scheduleEndCheck(rand(2800, 4800));
      }
    });

    v.addEventListener('pause', () => {
      if (!S.settings.keepPlaying || !S.settings.enabled) return;
      setTimeout(() => {
        if (!S.video || S.video !== v) return;
        if (!v.paused) return;
        if (isNewSite()) {
          if (isNewQuizOpen()) return;
          const active = getNewActiveCard();
          if (active && active.done) return;
        }
        // 如果是在视频结尾处暂停（相当于播到底），走结尾完成度检测
        if (v.ended || (v.duration > 10 && v.currentTime >= v.duration - 1.5)) {
          if (isNewSite()) {
            scheduleNewEndCheck(rand(2000, 3200));
          } else {
            scheduleEndCheck(rand(2000, 3500));
          }
          return;
        }
        const st = isNewSite() ? null : callMainWorld('getState');
        if (
          S.quizOpen ||
          S.captchaOpen ||
          (st && (st.testDialog || st.captchaOpen || st.faceVisible)) ||
          (!isNewSite() && findQuizDialog()) ||
          (isNewSite() && isNewQuizOpen())
        ) {
          return;
        }
        tryPlay(v);
      }, 1200);
    });

    v.addEventListener('timeupdate', () => {
      S.lastTime = v.currentTime;
      S.lastAdvanceAt = now();
      // 利用媒体线程触发的 timeupdate 驱动后台标签页的计时器补偿（每秒最多检查一次）
      const t = now();
      if (S.settings.enabled && t - S.lastTimeupdateSyncAt >= 1000) {
        S.lastTimeupdateSyncAt = t;
        callMainWorld('ensurePlay');
        if (!isNewSite()) checkReplayCompletedMidway();
      }
    });

    v.addEventListener('waiting', () => {
      setTimeout(() => {
        if (S.video === v && v.paused && !S.quizOpen) tryPlay(v);
      }, 3000);
    });

    v.addEventListener('error', () => warn('video error', v.error));
    log('已绑定 video', v.currentSrc || v.src || '');
  }

  function tryPlay(v) {
    if (!v) return;
    if (S.settings.mute && !v.muted) {
      try { v.muted = true; } catch (e) {}
    }
    try {
      callMainWorld('ensurePlay');
    } catch (e) {}
    try {
      if (v.paused && !v.ended) {
        const p = v.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch (e) {}
  }

  function checkStall(v) {
    if (!v || v.paused || v.ended) return;
    const t = v.currentTime || 0;
    if (t > S.lastTime + 0.05) {
      S.lastTime = t;
      S.lastAdvanceAt = now();
      return;
    }
    const stuckFor = now() - S.lastAdvanceAt;
    if (stuckFor < 12000) return;

    S.lastAdvanceAt = now();
    warn(`视频 ${Math.round(stuckFor / 1000)}s 未前进，尝试恢复`);
    tryPlay(v);
    if (stuckFor > 25000) {
      try { v.currentTime = Math.min((v.duration || 1e9) - 0.5, t + 1); } catch (e) {}
    }
  }

  function clickResumePrompt() {
    if (!S.settings.keepPlaying) return false;
    if (now() - S.resumeAt < 2500) return false;
    S.resumeAt = now();

    const closed = callMainWorld('closeOtherDialogs');
    if (closed && Array.isArray(closed.closed) && closed.closed.length) {
      S.stats.resumeClicked++;
      saveStats();
      log('已通过 Vue 关闭拦截弹窗：', closed.closed.join(', '));
      return true;
    }

    const re = TXT.resumeRe || /^(继续观看|继续播放|继续学习|我知道了)$/;
    for (const el of document.querySelectorAll('button, a, [role="button"], [class*="btn"], [class*="button"]')) {
      if (!isVisible(el)) continue;
      if (el.closest('#container')) continue;
      if (el.closest('#playTopic-dialog')) continue;
      const t = textOf(el);
      if (!t || t.length > 8) continue;
      if (re.test(t)) {
        clickEl(el);
        S.stats.resumeClicked++;
        saveStats();
        log('点击提示：', t);
        return true;
      }
    }
    return false;
  }

  // ---------- 弹题处理 ----------

  function findQuizDialog() {
    for (const sel of toArr(SEL.quizDialog)) {
      let nodes = [];
      try { nodes = document.querySelectorAll(sel); } catch (e) { continue; }
      for (const el of nodes) {
        if (!isVisible(el)) continue;
        if (el.querySelector('li.topic-item, .topic-list')) return el;
      }
    }
    return null;
  }

  function isQuizActive() {
    const st = callMainWorld('getState');
    if (st && st.hasVm && st.testDialog) return true;
    return Boolean(findQuizDialog());
  }

  async function handleQuiz() {
    if (!S.settings.enabled || !S.settings.quiz) return;
    if (S.quizBusy) return;

    if (!isQuizActive()) {
      S.quizOpen = false;
      S.quiz = { q: '', clicks: 0 };
      return;
    }

    S.quizBusy = true;
    S.quizOpen = true;
    renderBadge();

    try {
      await sleep(rand(2500, 4800));

      for (let round = 0; round < 10; round++) {
        if (!S.settings.enabled || !S.settings.quiz) break;
        const st = callMainWorld('getState');
        const dialog = findQuizDialog();

        if ((!st || !st.testDialog) && !dialog) {
          break;
        }

        if (st && st.hasVm && st.testDialog) {
          if (st.allQuizChecked) {
            await sleep(rand(800, 1400));
            callMainWorld('closeQuiz');
            log('弹题已全部作答，安全关闭弹题窗口');
            await sleep(rand(700, 1200));
            if (S.video && S.settings.keepPlaying) tryPlay(S.video);
            break;
          }

          const ans = callMainWorld('answerQuiz', {
            strategy: S.settings.answerStrategy || 'first',
          });

          if (ans && ans.ok) {
            if (ans.answered) {
              S.stats.quizAnswered += ans.answered;
              saveStats();
              log(
                `弹题作答（第 ${ans.questionIndex || 1}/${ans.totalQuestions || 1} 题）：选 ${ans.label || '默认项'}`
              );
            }

            if (ans.done) {
              await sleep(rand(1200, 2000));
              callMainWorld('closeQuiz');
              log('已安全关闭弹题窗口');
              await sleep(rand(700, 1200));
              if (S.video && S.settings.keepPlaying) tryPlay(S.video);
              break;
            }

            await sleep(rand(1400, 2400));
            continue;
          }
        }

        if (!dialog || !dialog.isConnected || !isVisible(dialog)) break;
        const opts = [...dialog.querySelectorAll('li.topic-item, .topic-list li')].filter(isVisible);
        const ansEl = queryFirst(SEL.quizAnswer, dialog, false);
        const answered = Boolean(ansEl && isVisible(ansEl));

        if (!opts.length || answered || S.quiz.clicks >= 2) {
          await sleep(rand(800, 1300));
          const closeRes = callMainWorld('closeQuiz');
          if (!closeRes || !closeRes.ok) {
            const btn = dialog.querySelector('.dialog-footer .btn, .el-dialog__headerbtn');
            if (btn) clickEl(btn);
          }
          break;
        }

        const pick = opts[S.quiz.clicks % opts.length];
        S.quiz.clicks++;
        clickEl(pick);
        S.stats.quizAnswered++;
        saveStats();
        await sleep(rand(1200, 1800));
      }
    } catch (e) {
      warn('答题流程出错', e);
    } finally {
      S.quizBusy = false;
      S.quizOpen = isQuizActive();
      renderBadge();
    }
  }

  // ---------- 网易易盾安全验证（3D 空间文字/数字点选）处理 ----------

  function isCaptchaActive() {
    const cap = callMainWorld('getCaptchaState');
    if (cap && cap.open) return true;
    try {
      const pop = document.querySelector('.yidun_popup');
      if (pop && isVisible(pop)) return true;
    } catch (e) {}
    return false;
  }

  /**
   * 尝试将页面上的 .yidun_bg-img 转为 Base64 DataURL（若跨域污染则交由 background fetch）
   */
  function tryCaptureImgDataUrl(imgEl) {
    if (!imgEl || !imgEl.complete || !imgEl.naturalWidth) return '';
    try {
      const c = document.createElement('canvas');
      c.width = imgEl.naturalWidth || 320;
      c.height = imgEl.naturalHeight || 160;
      const ctx = c.getContext('2d');
      ctx.drawImage(imgEl, 0, 0);
      return c.toDataURL('image/jpeg', 0.92);
    } catch (e) {
      return '';
    }
  }

  async function handleCaptcha() {
    if (!S.settings.enabled || S.settings.autoCaptcha === false) return;
    if (S.captchaBusy) return;

    const cap = callMainWorld('getCaptchaState');
    if (!cap || !cap.open) {
      S.captchaOpen = false;
      S.captchaErrorHint = '';
      return;
    }

    S.captchaOpen = true;
    if (!String(S.settings.aiApiKey || '').trim()) {
      S.captchaErrorHint = '未配置 AI API Key';
      renderBadge();
      return;
    }

    // 避免对同一个正在验证中或刚点过的 token 重复并发请求
    if (cap.verifyStatus === 'verifying' || cap.verifyStatus === 'success') return;
    if (cap.loadStatus && cap.loadStatus !== 'done') return;
    if (!cap.bgUrl || !cap.promptText) return;

    const tokenKey = `${cap.token || ''}|${cap.bgUrl}|${cap.promptText}`;
    if (tokenKey === S.lastCaptchaToken) {
      const elapsed = now() - S.lastCaptchaAttemptAt;
      if (elapsed < 4500) return;
      // 若同一张图 5 秒后仍停留在弹窗中（例如 AI 解析失败或点击未触发刷新），主动刷新换一张新图再试
      if (elapsed >= 5000 && elapsed < 12000) {
        log('当前验证码图片停留超时，主动刷新换一张新图重试');
        callMainWorld('refreshCaptcha');
        S.lastCaptchaAttemptAt = now();
        return;
      }
    }

    S.captchaBusy = true;
    S.captchaErrorHint = '';
    renderBadge();

    try {
      await sleep(rand(700, 1200));

      const freshCap = callMainWorld('getCaptchaState');
      if (!freshCap || !freshCap.open) return;
      if (!freshCap.bgUrl || !freshCap.promptText) return;

      const bgImgEl = document.querySelector('.yidun_popup .yidun_bg-img, .yidun_bg-img');
      const imageDataUrl = tryCaptureImgDataUrl(bgImgEl);

      log(`检测到安全验证：「${freshCap.promptText}」，正在调用 AI 视觉定位 (${S.settings.aiModel})…`);
      S.lastCaptchaToken = `${freshCap.token || ''}|${freshCap.bgUrl}|${freshCap.promptText}`;
      S.lastCaptchaAttemptAt = now();

      const aiRes = await chrome.runtime.sendMessage({
        type: 'ZHS_SOLVE_CAPTCHA',
        payload: {
          imageUrl: freshCap.bgUrl,
          imageDataUrl: imageDataUrl || undefined,
          promptText: freshCap.promptText,
          width: freshCap.width || 320,
          height: freshCap.height || 160,
        },
      });

      if (!aiRes || !aiRes.ok) {
        const errMsg = (aiRes && aiRes.error) || 'AI 识别失败';
        S.captchaErrorHint = errMsg;
        warn('安全验证 AI 识别未成功：', errMsg);
        renderBadge();
        return;
      }

      log(`AI 识别坐标: (${aiRes.x}, ${aiRes.y})，原始回复: ${String(aiRes.raw || '').replace(/\s+/g, ' ')}`);
      await sleep(rand(250, 550));

      const clickRes = callMainWorld('submitCaptchaClick', { x: aiRes.x, y: aiRes.y });
      log('已提交安全验证点击:', clickRes);

      // 等待 1.8s 检查验证结果：若通过则自动恢复视频播放；若失败易盾将在 1.2s 后自动刷新下一张图
      await sleep(1800);
      const afterCap = callMainWorld('getCaptchaState');
      if (!afterCap || !afterCap.open || afterCap.verifyStatus === 'success') {
        S.stats.captchaSolved = (S.stats.captchaSolved || 0) + 1;
        saveStats();
        S.captchaOpen = false;
        S.captchaErrorHint = '';
        log('安全验证已通过！恢复视频播放与进度记录');
        await sleep(rand(600, 1000));
        const v = ensureVideo();
        if (v && S.settings.keepPlaying) tryPlay(v);
      } else {
        log('本次点击未通过验证，等待自动刷新后重试…');
      }
    } catch (e) {
      warn('安全验证处理异常:', e);
    } finally {
      S.captchaBusy = false;
      S.captchaOpen = isCaptchaActive();
      renderBadge();
    }
  }

  // ---------- 平台拦截检测 ----------

  function findBlockDialog() {
    try {
      for (const el of document.querySelectorAll('.el-message-box, .el-dialog__wrapper, .el-dialog')) {
        if (!isVisible(el)) continue;
        if (textOf(el).includes('异常脚本')) return el;
      }
    } catch (e) {}
    return null;
  }

  function checkBlocked() {
    if (S.blocked) return true;
    if (findBlockDialog()) {
      S.blocked = true;
      warn('检测到平台拦截弹窗，已暂停自动操作');
      return true;
    }
    return false;
  }

  // ---------- 视频结尾完成度检测、未完成重播与切集 ----------

  /**
   * 从头重新播放当前未完成的小节。
   */
  function replayCurrentVideo(st) {
    const vid = (st && st.lastViewVideoId) || 'current';
    if (S.replayingVideoId !== vid) {
      S.replayingVideoId = vid;
      S.replayCount = 1;
    } else {
      S.replayCount++;
    }
    S.replayDoneAdvancePending = false;
    S.nextLockUntil = now() + 8000;

    const pct = st && typeof st.curPercentage === 'number' ? `${st.curPercentage}%` : '未满';
    const name = (st && st.curName) || vid;
    log(`当前小节「${name}」播放完毕但尚未结算完成（进度 ${pct}，未出对勾），第 ${S.replayCount} 次从头重新播放直至完成`);

    const res = callMainWorld('replayCurrent');
    if (!res || !res.ok) {
      const v = ensureVideo();
      if (v) {
        try { v.currentTime = 0; } catch (e) {}
        tryPlay(v);
      }
    }
    S.stats.resumeClicked++;
    saveStats();
    renderBadge();
  }

  /**
   * 在重播补时长期间，一旦检测到当前小节已经变成“已完成”（出现对勾），
   * 先触发一次进度入库保存，随后自动切到下一集。
   */
  function checkReplayCompletedMidway() {
    if (!S.replayingVideoId || S.replayDoneAdvancePending) return;
    const st = callMainWorld('getState');
    if (st && st.lastViewVideoId && S.replayingVideoId !== 'current' && st.lastViewVideoId !== S.replayingVideoId) {
      S.replayingVideoId = '';
      S.replayCount = 0;
      return;
    }

    if (isCurrentLessonDone(st)) {
      S.replayDoneAdvancePending = true;
      callMainWorld('flushProgress');
      log(`重播补时长成功：当前小节「${(st && st.curName) || ''}」已显示完成对勾，即将切换下一集`);

      setTimeout(() => {
        S.replayingVideoId = '';
        S.replayCount = 0;
        S.replayDoneAdvancePending = false;
        renderBadge();
        if (S.settings.enabled && S.settings.autoNext) {
          advance();
        }
      }, rand(5000, 8000));
    }
  }

  function advance() {
    if (!S.settings.enabled || !S.settings.autoNext) return;
    if (now() < S.nextLockUntil) return;

    const st = callMainWorld('getState');
    // 切换下一集前再次确认当前集是否已完成；若仍未完成，改为从头重播当前集
    if (!isCurrentLessonDone(st)) {
      replayCurrentVideo(st);
      return;
    }

    S.replayingVideoId = '';
    S.replayCount = 0;

    // 1) 优先通过 Vue 实例切换章节（若前面有遗漏未完成的节如 3.1/3.2，会自动切回最早未完成的那一节）
    const res = callMainWorld('switchLesson', {
      mode: 'next',
      skipCompleted: S.settings.skipCompleted !== false,
    });

    if (res && res.ok) {
      S.nextLockUntil = now() + 18000;
      S.stats.nextClicked++;
      saveStats();
      log('已切换到下一未完成节：', res.name);
      setTimeout(() => {
        if (S.settings.enabled && S.settings.keepPlaying && !S.quizOpen) {
          const v = ensureVideo();
          if (v) tryPlay(v);
        }
      }, 3000);
      return;
    }

    if (res && res.reason === 'current_not_done') {
      replayCurrentVideo(st);
      return;
    }

    if (res && res.reason === 'all_finished') {
      log('全部章节均已完成！');
      return;
    }

    // 2) DOM 兜底
    const items = chapterItems();
    if (!items.length) return;
    const idx = items.findIndex(isActiveChapter);
    if (idx < 0) return;

    if (S.settings.skipCompleted !== false) {
      const firstUnfinishedDom = items.find((el, i) => i !== idx && !isDoneChapter(el));
      if (firstUnfinishedDom) {
        S.nextLockUntil = now() + 18000;
        clickEl(firstUnfinishedDom);
        S.stats.nextClicked++;
        saveStats();
        log('切到未完成节（DOM）：', (textOf(firstUnfinishedDom) || '').slice(0, 40));
        return;
      }
    }

    for (let i = idx + 1; i < items.length; i++) {
      if (S.settings.skipCompleted && isDoneChapter(items[i])) continue;
      S.nextLockUntil = now() + 18000;
      clickEl(items[i]);
      S.stats.nextClicked++;
      saveStats();
      log('切到下一节（DOM）：', (textOf(items[i]) || '').slice(0, 40));
      return;
    }
  }

  /**
   * 视频播放到末尾时的统一调度：
   *  - 若当前节未完成（如只算了 48%/61%/74% 没有对勾），无论是否开启 autoNext，都从 00:00 重新播放当前节直至完成
   *  - 若当前节已完成（有对勾）且开启了 autoNext，则切换到下一节
   */
  function scheduleEndCheck(delay) {
    if (S.advancePending) return;
    if (now() < S.nextLockUntil) return;
    S.advancePending = true;
    clearTimeout(S.advanceTimer);
    S.advanceTimer = setTimeout(() => {
      S.advancePending = false;
      if (!S.settings.enabled) return;

      const v = ensureVideo();
      if (!v) return;
      const atEnd = v.ended || (v.duration > 10 && v.currentTime >= v.duration - 2);
      if (!atEnd) return;

      const st = callMainWorld('getState');
      if (!isCurrentLessonDone(st)) {
        replayCurrentVideo(st);
        return;
      }

      const src = v.currentSrc || v.src || '';
      if (S.endedSrc && src && src !== S.endedSrc) return;
      if (S.settings.autoNext) {
        advance();
      }
    }, delay);
  }

  /**
   * 检查并跳转到最早未完成的章节：
   *  1. 打开页面时，若当前默认加载的那一节已完成（curDone === true），跳到第一个未完成节
   *  2. 若当前节之前存在尚未完成的小节（hasEarlierUnfinished === true，例如已在播 3.3 但 3.1/3.2 仍是 48%/61% 未出对勾），
   *     自动切回最早未完成的小节（3.1）按顺序补刷完毕
   */
  function maybeJumpToUnfinished() {
    if (!S.settings.enabled || !S.settings.skipCompleted) return;
    if (S.quizOpen || now() < S.nextLockUntil) return;
    const elapsed = now() - S.startAt;
    if (elapsed < 3500) return;

    const st = callMainWorld('getState');
    if (st && st.hasVm && st.lessonCount > 0) {
      if (!st.studyInfoReady && elapsed < 7500) return;

      const needJump =
        Boolean(st.hasEarlierUnfinished) || (!S.jumpTried && Boolean(st.curDone));

      if (!needJump) {
        if (!S.jumpTried) {
          S.jumpTried = true;
          log(`当前已在最早未完成章节：${st.curName || st.lastViewVideoId}（进度 ${st.curPercentage || 0}%）`);
        }
        return;
      }

      S.jumpTried = true;
      const res = callMainWorld('switchLesson', {
        mode: 'unfinished',
        skipCompleted: true,
      });
      if (res && res.ok) {
        S.nextLockUntil = now() + 15000;
        S.replayingVideoId = '';
        S.replayCount = 0;
        S.stats.nextClicked++;
        saveStats();
        if (st.hasEarlierUnfinished) {
          log(`检测到前面仍有未完成小节，自动切回补刷：${res.name}`);
        } else {
          log('当前章节已完成，自动跳转到未完成章节：', res.name);
        }
        setTimeout(() => {
          const v = ensureVideo();
          if (v && S.settings.keepPlaying) tryPlay(v);
        }, 3000);
      }
      return;
    }

    // DOM 兜底
    if (!S.jumpTried && elapsed >= 6500) {
      const items = chapterItems();
      if (items.length) {
        S.jumpTried = true;
        const activeIdx = items.findIndex(isActiveChapter);
        const firstUnfinishedIdx = items.findIndex((el) => !isDoneChapter(el));
        if (
          firstUnfinishedIdx >= 0 &&
          activeIdx >= 0 &&
          firstUnfinishedIdx !== activeIdx &&
          (isDoneChapter(items[activeIdx]) || activeIdx > firstUnfinishedIdx)
        ) {
          S.nextLockUntil = now() + 15000;
          clickEl(items[firstUnfinishedIdx]);
          S.stats.nextClicked++;
          saveStats();
          log('自动跳转到最早未完成章节（DOM）：', (textOf(items[firstUnfinishedIdx]) || '').slice(0, 40));
        }
      }
    }
  }

  // ==================== 新版 AI 智慧课程学习页适配 ====================
  // 页面：ai-smart-course-student-pro.zhihuishu.com/learnPage/:courseId/:nodeUid/:classId
  // 结构要点（来自页面脚本实测）：
  //   - 目录节点：.list-container .list-item[data-node-uid]（个性化）或 .section-item-collapse-info（章节）
  //     当前节点带 .is-selected / .active，节点进度文案「资源 x / y」或「必学 x / y」
  //   - 资源卡片：.basic-info-video-card-container，当前资源带 .active，已完成带 .finished-icon
  //   - 播放器：#videoContStudy（默认 idName）或 #videoContainer 内的 <video>
  //   - 页面自身每 10s 调用 /studyRecord/report 上报 studyTime，正常速度看满 80% 即视为该资源完成
  //   - 切换节点会 router.push 后 window.location.reload()，因此用点击目录节点触发即可

  function getNewRouteInfo() {
    try {
      const m = location.pathname.match(/\/learnPage\/([^/]+)\/([^/]+)\/([^/?#]+)/i);
      if (m) return { courseId: m[1], nodeUid: m[2], classId: m[3], key: `${m[1]}|${m[2]}|${m[3]}` };
    } catch (e) {}
    return { courseId: '', nodeUid: '', classId: '', key: location.pathname + location.search };
  }

  // ---------- 新版目录节点跳转安全层 ----------
  // 新版页面点击任意目录节点（哪怕是当前已选中的节点）都会 router.push 后 window.location.reload()。
  // 页面加载慢或状态误判时，插件若反复点击目录节点就会造成整页无限刷新。
  // 因此所有目录节点跳转必须经过这里：
  //   1) 绝不点击当前节点
  //   2) 跳转记录写入 sessionStorage（reload 后仍保留）：短冷却 + 「重复目标节点」回环熔断
  //      （只限制回环/重复，不限制正常的顺序向后推进，否则快速刷课时会被误熔断）
  const NEW_NAV_KEY = 'zhs_new_node_nav';

  function readNewNav() {
    try {
      const raw = sessionStorage.getItem(NEW_NAV_KEY);
      const data = raw ? JSON.parse(raw) : null;
      if (data && typeof data === 'object') {
        return {
          lockUntil: Number(data.lockUntil) || 0,
          history: Array.isArray(data.history) ? data.history.filter((x) => typeof x === 'number') : [],
          targets: Array.isArray(data.targets)
            ? data.targets.filter((x) => x && typeof x === 'object' && x.uid)
            : [],
          lastTargetUid: String(data.lastTargetUid || ''),
          lastAt: Number(data.lastAt) || 0,
          tripped: Boolean(data.tripped),
        };
      }
    } catch (e) {}
    return { lockUntil: 0, history: [], targets: [], lastTargetUid: '', lastAt: 0, tripped: false };
  }

  function writeNewNav(nav) {
    try {
      sessionStorage.setItem(NEW_NAV_KEY, JSON.stringify(nav));
    } catch (e) {}
  }

  function isNewNavLocked() {
    try {
      return readNewNav().lockUntil > now();
    } catch (e) {
      return false;
    }
  }

  /**
   * 安全点击目录节点（会触发页面切换知识点并 reload）。
   * 返回 true 表示已点击；false 表示被拦截（当前节点 / 冷却中 / 已熔断）。
   */
  function clickNewNodeSafely(el, targetUid, reason) {
    if (!el || !el.isConnected) return false;
    const route = getNewRouteInfo();
    const uid = String(targetUid || (el.getAttribute && el.getAttribute('data-node-uid')) || '');
    if (uid && route.nodeUid && uid === String(route.nodeUid)) {
      log('[新版] 目标节点就是当前节点，已取消跳转（避免整页刷新）');
      return false;
    }
    const t = now();
    const nav = readNewNav();
    nav.history = nav.history.filter((x) => t - x < 120000);
    nav.targets = nav.targets.filter((x) => t - (Number(x.at) || 0) < 600000);

    if (nav.tripped) {
      if (t - nav.lastAt < 180000) return false;
      nav.tripped = false;
      nav.history = [];
      nav.targets = [];
    }

    // 回环保护：10 分钟内已经跳过的目标节点再次成为目标，说明在节点之间来回跳（或点击未生效），熔断
    if (uid && nav.targets.some((x) => String(x.uid) === uid)) {
      nav.tripped = true;
      nav.lockUntil = t + 180000;
      nav.lastAt = t;
      writeNewNav(nav);
      warn('[新版] 检测到重复跳转到同一知识点，已暂停自动切换 3 分钟，避免页面反复刷新');
      return false;
    }
    // 速率保护：2 分钟内最多自动切 15 次（仅防失控；正常顺序刷课不会触发）
    if (nav.history.length >= 15) {
      nav.tripped = true;
      nav.lockUntil = t + 180000;
      nav.lastAt = t;
      writeNewNav(nav);
      warn('[新版] 短时间内目录节点跳转过频，已暂停自动切换 3 分钟，避免页面反复刷新');
      return false;
    }

    nav.history.push(t);
    if (uid) nav.targets.push({ uid, at: t });
    nav.lockUntil = t + 12000; // 页面 reload 后 12s 内不再切节点，留足加载时间
    nav.lastTargetUid = uid;
    nav.lastAt = t;
    writeNewNav(nav);

    if (S.settings.debug) {
      log(`[新版] 点击目录节点切换：${(textOf(el) || uid).slice(0, 40)}（${reason}）`);
    }
    return clickEl(el);
  }

  function getNewNodeItems() {
    let nodes = [];
    for (const sel of toArr(NEW.nodeItem)) {
      try {
        nodes = [...document.querySelectorAll(sel)];
      } catch (e) {
        nodes = [];
      }
      if (nodes.length) break;
    }
    const selectedClasses = toArr(NEW.nodeSelectedClass).length
      ? toArr(NEW.nodeSelectedClass)
      : ['is-selected', 'active'];
    const countRe = NEW.nodeCountRe || /(?:资源|必学|选学)\s*(\d+)\s*\/\s*(\d+)/;
    const fallbackRe = NEW.nodeCountFallbackRe || /(\d+)\s*\/\s*(\d+)/;
    const doneSelectors = toArr(NEW.nodeDoneIcon).length
      ? toArr(NEW.nodeDoneIcon)
      : ['.finished-icon'];
    const pendingSelectors = toArr(NEW.nodePendingIcon);

    return nodes.map((el, idx) => {
      const text = textOf(el);
      let finished = -1;
      let total = 0;
      let m = text.match(countRe) || text.match(fallbackRe);
      if (m) {
        finished = Number(m[1]);
        total = Number(m[2]);
      }
      let state = 'unknown';
      if (total > 0) {
        state = finished >= total ? 'done' : 'pending';
      } else {
        for (const sel of doneSelectors) {
          try {
            if (el.querySelector(sel)) {
              state = 'done';
              break;
            }
          } catch (e) {}
        }
        if (state !== 'done') {
          for (const sel of pendingSelectors) {
            try {
              if (el.querySelector(sel)) {
                state = 'pending';
                break;
              }
            } catch (e) {}
          }
        }
      }
      const selected = selectedClasses.some((c) => el.classList.contains(c));
      return {
        el,
        idx,
        text,
        finished,
        total,
        state,
        selected,
        uid: el.getAttribute('data-node-uid') || '',
      };
    });
  }

  function getCurrentNewNode(items) {
    const list = items || getNewNodeItems();
    const route = getNewRouteInfo();
    return (
      list.find((x) => x.selected) ||
      (route.nodeUid ? list.find((x) => x.uid === route.nodeUid) : null) ||
      null
    );
  }

  /**
   * 判断新版资源卡片是否「真正已完成」。
   * 关键：页面中「未完成的视频」卡片同样会渲染 .finished-icon（蓝色，内部是 "45%" 这样的学习进度），
   * 只有文案为「已完成」的 .finished-icon 才代表完成；若把百分比进度误判为完成，
   * 插件会认为当前资源全部完成、不再自动切换，表现为「视频能播但不会刷课」。
   * （非视频资源卡片只在 studyStatus===1 时才出现 .finished-icon，文案同样是「已完成」）
   */
  function isNewCardDone(el) {
    if (!el) return false;
    let icons = [];
    try {
      icons = [...el.querySelectorAll(NEW.resourceDone || '.finished-icon')];
    } catch (e) {
      return false;
    }
    if (!icons.length) return false;
    const doneRe = NEW.resourceDoneTextRe || /已完成/;
    const progressRe = NEW.resourceProgressRe || /%/;
    return icons.some((icon) => {
      const t = textOf(icon);
      if (doneRe.test(t)) return true;
      if (progressRe.test(t)) return false;
      // 仅含图标、没有文案的旧结构按完成处理
      return !t;
    });
  }

  /**
   * 读取当前知识点下的资源卡片列表（按 DOM 顺序）。
   * 自动排除「精选资源 / 推荐资源」等不计入进度区块。
   */
  function getNewResourceCards() {
    const cardSel = NEW.resourceCard || '.basic-info-video-card-container';
    const sectionSel = NEW.resourceSectionTitle || '.resources-detail-title0';
    const titleSel = NEW.resourceTitle || '.video-title';
    const activeClass = NEW.resourceActiveClass || 'active';
    const ignoreRe = NEW.resourceIgnoreSectionRe || /精选|推荐/;

    let nodes = [];
    try {
      nodes = [...document.querySelectorAll(`${sectionSel}, ${cardSel}`)];
    } catch (e) {
      nodes = [...document.querySelectorAll(cardSel)];
    }

    const cards = [];
    let section = '';
    for (const el of nodes) {
      try {
        if (el.matches(sectionSel)) {
          section = textOf(el);
          continue;
        }
        if (!el.matches(cardSel) || !isVisible(el)) continue;
        if (ignoreRe.test(section)) continue;
        const titleEl = el.querySelector(titleSel);
        cards.push({
          el,
          section,
          done: isNewCardDone(el),
          active: el.classList.contains(activeClass),
          name: textOf(titleEl || el).slice(0, 50),
        });
      } catch (e) {}
    }
    return cards;
  }

  function getNewActiveCard(cards) {
    const list = cards || getNewResourceCards();
    return list.find((c) => c.active) || null;
  }

  /**
   * 当前知识点是否已完成（用于切换到下一个知识点）。
   * 两个证据任一成立即可：
   *  1) 目录节点文案「资源 x / y」显示 x >= y（目录来自 listNodeDirectory 接口，刷新可能有延迟）；
   *  2) 当前知识点下的资源卡片全部显示「已完成」（本地实时证据，避免目录计数滞后时卡在原地）。
   */
  function isNewNodeDone(cur, cards) {
    if (cur && cur.state === 'done') return true;
    if (cards && cards.length && cards.every((c) => c.done)) return true;
    return false;
  }

  function isNewQuizOpen() {
    const sel = NEW.quizDialog || '.ai-classroom-quiz-dialog';
    try {
      return [...document.querySelectorAll(sel)].some(isVisible);
    } catch (e) {
      return false;
    }
  }

  function findNewQuizElement() {
    const sel = NEW.quizDialog || '.ai-classroom-quiz-dialog';
    try {
      return [...document.querySelectorAll(sel)].find(isVisible) || null;
    } catch (e) {
      return null;
    }
  }

  function findNewQuizAction(root, re) {
    if (!root) return null;
    let buttons = [];
    try {
      buttons = [...root.querySelectorAll('button')];
    } catch (e) {}
    for (const btn of buttons) {
      try {
        if (btn.disabled || !isVisible(btn)) continue;
        const label = textOf(btn);
        if (label && re.test(label)) return btn;
      } catch (e) {}
    }
    return null;
  }

  /**
   * 新版 AI 随堂检测弹窗：优先选择选项并提交，等待反馈后点「明白了，继续学习」；
   * 任何一步失败则退回「暂时跳过」/关闭按钮，确保视频恢复播放。
   */
  async function handleNewQuiz() {
    if (S.quizBusy) return;
    if (!isNewQuizOpen()) return;
    S.quizBusy = true;
    S.quizOpen = true;
    renderBadge();

    try {
      await sleep(rand(1100, 2000));
      for (let round = 0; round < 10; round++) {
        if (!S.settings.enabled) break;
        const dlg = findNewQuizElement();
        if (!dlg) break;

        // 若已出现结果区，等待「继续学习」按钮
        const contNow = findNewQuizAction(dlg, /继续学习/);
        if (contNow) {
          clickEl(contNow);
          log('[新版] AI 随堂检测已完成，点击继续学习');
          break;
        }

        const optionSel = NEW.quizOption || '.quiz-option';
        let options = [];
        try {
          options = [...dlg.querySelectorAll(optionSel)].filter(
            (el) => el.isConnected && !el.disabled && isVisible(el)
          );
        } catch (e) {}

        if (!options.length) {
          const skip = findNewQuizAction(dlg, /跳过/);
          if (skip) {
            clickEl(skip);
            log('[新版] AI 随堂检测暂无可选项，已跳过');
            break;
          }
          await sleep(600);
          continue;
        }

        const pick = options[Math.floor(Math.random() * options.length)];
        clickEl(pick);
        S.stats.quizAnswered++;
        saveStats();
        log('[新版] AI 随堂检测选择选项：', textOf(pick).slice(0, 30));
        await sleep(rand(650, 1100));

        const submit = findNewQuizAction(dlg, /提交/);
        if (submit) {
          clickEl(submit);
          log('[新版] 已提交 AI 随堂检测');
        }
        await sleep(rand(1400, 2200));

        // 等待结果返回：继续学习 / 重试 / 错误
        for (let i = 0; i < 36; i++) {
          const dd = findNewQuizElement();
          if (!dd) break;
          const cont = findNewQuizAction(dd, /继续学习/);
          if (cont) {
            clickEl(cont);
            log('[新版] AI 随堂检测反馈完成，点击继续学习');
            break;
          }
          const retry = findNewQuizAction(dd, /重试/);
          if (retry) {
            log('[新版] AI 随堂检测提交失败，稍后重试');
            break;
          }
          await sleep(500);
        }
        break;
      }

      // 兜底：弹窗仍存在则点「暂时跳过」或关闭按钮，避免阻塞视频
      await sleep(rand(400, 800));
      const still = findNewQuizElement();
      if (still) {
        const skip =
          findNewQuizAction(still, /跳过|继续学习/) ||
          (() => {
            try {
              const c = still.querySelector(NEW.quizClose || '.quiz-close');
              return c && !c.disabled ? c : null;
            } catch (e) {
              return null;
            }
          })();
        if (skip) {
          clickEl(skip);
          log('[新版] 已关闭 AI 随堂检测弹窗');
        }
      }

      await sleep(rand(600, 1100));
      const v = ensureVideo();
      if (v && S.settings.keepPlaying) tryPlay(v);
    } catch (e) {
      warn('[新版] AI 随堂检测处理异常:', e);
    } finally {
      S.quizBusy = false;
      S.quizOpen = isNewQuizOpen();
      renderBadge();
    }
  }

  function resetNewWatch(v, activeCard) {
    const route = getNewRouteInfo();
    S.newWatchKey = `${route.key}|${(activeCard && activeCard.name) || ''}|${(v && (v.currentSrc || v.src)) || ''}`;
    const t = v ? Number(v.currentTime) || 0 : 0;
    S.newWatchStart = t;
    S.newWatchMax = t;
  }

  /**
   * 追踪新版视频「本次会话真实观看到的进度」。
   * 页面打开/续播时可能通过 getKnowledgeVideoTime 把进度直接 seek 到上次观看位置（甚至接近末尾），
   * 若此时仅凭 currentTime >= 80% 就判定完成，会把没真正看过的视频直接切走。
   */
  function trackNewWatch(v, activeCard) {
    if (!v) return;
    const route = getNewRouteInfo();
    const key = `${route.key}|${(activeCard && activeCard.name) || ''}|${v.currentSrc || v.src || ''}`;
    if (S.newWatchKey !== key) {
      resetNewWatch(v, activeCard);
      return;
    }
    const t = Number(v.currentTime) || 0;
    if (t > S.newWatchMax) S.newWatchMax = t;

    const dur = Number(v.duration);
    if (
      activeCard &&
      !activeCard.done &&
      Number.isFinite(dur) &&
      dur > 10 &&
      S.newWatchStart >= dur * 0.8 &&
      t >= dur * 0.8 &&
      !S.replayingVideoId
    ) {
      log('[新版] 检测到视频续播点异常（一打开就接近末尾），改为从头重播');
      replayNewVideo(v, activeCard);
    }
  }

  /**
   * 本次播放是否真的从较低进度推进到了 80% 以上。
   * 必须同时满足：观察到 ≥80% 位置，且相对本次起始位置至少真实推进了 20%（最多按 30 秒计）。
   */
  function isNewWatchVerified(v) {
    const dur = v && Number(v.duration);
    if (!v || !Number.isFinite(dur) || dur <= 5) return false;
    const cur = Number(v.currentTime) || 0;
    const max = Math.max(S.newWatchMax, cur);
    const need = Math.min(dur * 0.2, 30);
    return max >= dur * 0.8 && max - S.newWatchStart >= need;
  }

  function isNonVideoCard(el) {
    if (!el) return false;
    try {
      const icon = el.querySelector('.icon-box');
      if (!icon) return false;
      return !icon.classList.contains('video-icon') && !icon.classList.contains('music-icon');
    } catch (e) {
      return false;
    }
  }

  /**
   * 没有找到视频播放器时：自动打开当前节点下未完成的资源卡片（点击卡片只是页面内切换预览，
   * 不会触发整页 reload），让页面初始化/重建播放器。带冷却与次数限制，避免反复点击。
   */
  function maybeAutoLoadNewResource(active, cards) {
    const list = cards || getNewResourceCards();
    const cur = active || getNewActiveCard(list);
    const target = cur || list.find((c) => !c.done) || null;
    if (!target || target.done) return;
    // 当前已选中的是明确的非视频资源（PPT/文档/图片等）：页面会自动标记完成，不要重复点击
    if (cur && isNonVideoCard(cur.el)) return;
    if (now() - S.startAt < 1800) return;

    const key = `${getNewRouteInfo().key}|${target.name}`;
    if (S.newLoadKey !== key) {
      S.newLoadKey = key;
      S.newLoadRetryAt = 0;
      S.newLoadRetryCount = 0;
    }
    if (S.newLoadRetryCount >= 4) return;
    const gap = cur ? 15000 : 5000;
    if (now() - S.newLoadRetryAt < gap) return;
    S.newLoadRetryAt = now();
    S.newLoadRetryCount++;
    log(
      `[新版] 未检测到视频播放器，尝试打开资源卡片「${target.name}」以加载播放器（第 ${S.newLoadRetryCount} 次）`
    );
    clickEl(target.el);
  }

  function replayNewVideo(v, activeCard) {
    const route = getNewRouteInfo();
    const vid = `${route.key}|${(activeCard && activeCard.name) || ''}`;
    if (S.replayingVideoId !== vid) {
      S.replayingVideoId = vid;
      S.replayCount = 1;
    } else {
      S.replayCount++;
    }
    S.replayDoneAdvancePending = false;
    S.nextLockUntil = now() + 5000;
    // 从头重播后重新开始记录观看进度
    S.newWatchKey = '';
    S.newWatchStart = 0;
    S.newWatchMax = 0;
    log(
      `[新版] 资源「${(activeCard && activeCard.name) || '当前视频'}」播放完毕但尚未完成，第 ${S.replayCount} 次从头重播`
    );

    const res = callMainWorld('replayCurrent');
    if (!res || !res.ok) {
      if (v) {
        try {
          v.currentTime = 0;
        } catch (e) {}
        tryPlay(v);
      }
    }
    S.stats.resumeClicked++;
    saveStats();
    renderBadge();
  }

  function scheduleNewEndCheck(delay) {
    if (!S.settings.enabled) return;
    if (S.newEndPending) return;
    S.newEndPending = true;
    clearTimeout(S.newEndTimer);
    S.newEndTimer = setTimeout(async () => {
      S.newEndPending = false;
      if (!S.settings.enabled) return;
      const v = ensureVideo();
      if (v) {
        const atEnd = v.ended || (v.duration > 10 && v.currentTime >= v.duration - 2);
        if (!atEnd) return;
      }

      const beforeCards = getNewResourceCards();
      const beforeActive = getNewActiveCard(beforeCards);

      // 等页面把最后一次 /studyRecord/report 与资源状态刷新结果落地
      await sleep(rand(2200, 3400));
      if (!S.settings.enabled) return;

      const cards = getNewResourceCards();
      const active = getNewActiveCard(cards) || beforeActive;

      if (active && active.done) {
        S.replayingVideoId = '';
        S.replayCount = 0;
        if (S.settings.autoNext) advanceNew();
        return;
      }

      // 页面资源状态刷新存在请求竞态（ya() 与 setReport 并发），若本次确实从头正常观看并推进到
      // 平台规则要求的 80% 以上，视为已完成并进入下一资源/知识点；
      // 若只是续播点被定位到末尾、并没有真实观看推进，则从头重播
      const watchedOk = isNewWatchVerified(v);
      if (watchedOk) {
        log('[新版] 视频已播放至 80% 以上，按平台规则视为已完成，切换下一资源/知识点');
        S.replayingVideoId = '';
        S.replayCount = 0;
        if (S.settings.autoNext) {
          S.nextLockUntil = 0;
          advanceNew(true);
        }
        return;
      }

      replayNewVideo(v, active);
    }, delay);
  }

  function advanceNew(forceNodeDone) {
    if (!S.settings.enabled) return;
    if (now() < S.nextLockUntil) return;

    const cards = getNewResourceCards();
    const active = getNewActiveCard(cards);
    const activeIdx = active ? cards.indexOf(active) : -1;
    const incomplete = cards.filter((c) => !c.done);
    const nextCard =
      incomplete.find((c) => cards.indexOf(c) > activeIdx) ||
      incomplete.find((c) => c !== active) ||
      null;

    if (nextCard) {
      S.nextLockUntil = now() + 14000;
      clickEl(nextCard.el);
      S.stats.nextClicked++;
      saveStats();
      log('[新版] 切换到下一未完成资源：', nextCard.name);
      return;
    }

    gotoNextUnfinishedNodeNew(forceNodeDone);
  }

  function gotoNextUnfinishedNodeNew(forceNodeDone) {
    if (now() < S.nextLockUntil) return false;
    if (isNewNavLocked()) return false;
    const items = getNewNodeItems();
    if (!items.length) return false;
    const route = getNewRouteInfo();
    const cur = getCurrentNewNode(items);
    const cards = getNewResourceCards();
    // 当前知识点无法识别时不做任何跳转；未完成时不跳走（视频可能只是加载慢）。
    // forceNodeDone：视频已按平台 80% 规则确认看完，即使页面资源状态尚未刷新也允许切到下一知识点。
    if (!cur || (!forceNodeDone && !isNewNodeDone(cur, cards))) return false;
    const curIdx = items.indexOf(cur);
    const candidates = items.filter((x) => x !== cur && x.state === 'pending' && x.idx > curIdx);
    if (!candidates.length) {
      if (S.newAllDoneKey !== route.key) {
        S.newAllDoneKey = route.key;
        log('[新版] 全部知识点已完成或无可继续节点');
      }
      return false;
    }
    const target = candidates[0];
    if (!clickNewNodeSafely(target.el, target.uid, '下一未完成知识点')) return false;
    S.nextLockUntil = now() + 14000;
    S.replayingVideoId = '';
    S.replayCount = 0;
    S.stats.nextClicked++;
    saveStats();
    log('[新版] 切换到下一未完成知识点：', target.text.slice(0, 48));
    return true;
  }

  function maybeJumpNew() {
    if (!S.settings.enabled || !S.settings.skipCompleted) return;
    if (S.quizOpen || now() < S.nextLockUntil) return;
    if (isNewNavLocked()) return;
    const elapsed = now() - S.startAt;
    if (elapsed < 6000) return;

    const items = getNewNodeItems();
    if (!items.length) return;
    const cards = getNewResourceCards();

    const cur = getCurrentNewNode(items);
    if (!cur) return;
    // 完成判定：目录文案显示已完成，或当前知识点下资源卡片已全部完成（目录计数可能滞后）
    if (!isNewNodeDone(cur, cards)) return;
    const idx = items.indexOf(cur);

    // 仅保留「当前知识点已完成 → 顺序切到后面下一个未完成知识点」的正向推进。
    // 不再自动回跳前面的节点：切节点必然触发整页 reload，一旦节点进度识别有偏差
    // （例如已完成节点仍显示 0/N），回跳就会变成在两个节点之间无限刷新。
    let next = items.slice(idx + 1).find((x) => x.state === 'pending') || null;
    if (!next) {
      // 当前知识点已完成，但前面还存在未完成知识点时，顺序切回最早未完成节点补刷
      // （经 clickNewNodeSafely 的冷却/熔断保护，不会形成刷新风暴）
      next = items.slice(0, idx).find((x) => x.state === 'pending') || null;
    }
    if (!next) {
      const route = getNewRouteInfo();
      if (S.newAllDoneKey !== route.key) {
        S.newAllDoneKey = route.key;
        log(
          '[新版] 全部知识点均已完成！',
          items
            .map((x) => `${x.state}:${x.text.slice(0, 10)}`)
            .join(' | ')
            .slice(0, 360)
        );
      }
      return;
    }
    if (!clickNewNodeSafely(next.el, next.uid, '当前知识点已完成')) return;
    S.nextLockUntil = now() + 14000;
    S.replayingVideoId = '';
    S.replayCount = 0;
    S.stats.nextClicked++;
    saveStats();
    log('[新版] 当前知识点已完成，自动跳到未完成知识点：', next.text.slice(0, 48));
  }

  // ---------- 学习页批量刷题 HUD / 自动启动 ----------
  function batchBusy(b) {
    return Boolean(b && (b.phase === 'scanning' || b.phase === 'running'));
  }

  function syncBatchState(force) {
    if (!isNewSite()) {
      S.batch = null;
      renderBatchHud();
      return null;
    }
    if (!force && now() - S.batchSyncAt < 600) return S.batch;
    S.batchSyncAt = now();
    const b = callMainWorld('getBatchState');
    if (b && typeof b === 'object' && b.phase) {
      const prev = S.batch && S.batch.phase;
      if (batchBusy(b) && prev !== 'scanning' && prev !== 'running') S.batchDismissed = false;
      S.batch = b;
    }
    renderBatchHud();
    return S.batch;
  }

  function ensureBatchHud() {
    if (S.batchHud && S.batchHud.isConnected) return S.batchHud;
    const el = document.createElement('div');
    el.id = 'zhs-batch-hud';
    el.style.cssText = [
      'position:fixed',
      'right:14px',
      'bottom:14px',
      'z-index:2147483646',
      'width:300px',
      'max-width:calc(100vw - 28px)',
      'background:rgba(17,24,39,.95)',
      'color:#e5e7eb',
      'border:1px solid rgba(96,165,250,.45)',
      'border-radius:10px',
      'padding:10px 12px',
      'font:12px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif',
      'box-shadow:0 8px 24px rgba(0,0,0,.35)',
    ].join(';');

    const head = document.createElement('div');
    head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;';
    const title = document.createElement('strong');
    title.textContent = '智慧树助手 · 批量刷题';
    title.style.cssText = 'font-size:12px;color:#93c5fd;font-weight:600;';
    const btns = document.createElement('div');
    btns.style.cssText = 'display:flex;gap:6px;';
    const stop = document.createElement('button');
    stop.type = 'button';
    stop.dataset.batchAct = 'stop';
    stop.textContent = '停止';
    stop.style.cssText =
      'border:0;border-radius:6px;padding:2px 8px;background:#b91c1c;color:#fff;font-size:11px;cursor:pointer;';
    const close = document.createElement('button');
    close.type = 'button';
    close.dataset.batchAct = 'close';
    close.textContent = '关闭';
    close.style.cssText =
      'border:0;border-radius:6px;padding:2px 8px;background:#374151;color:#e5e7eb;font-size:11px;cursor:pointer;';
    btns.appendChild(stop);
    btns.appendChild(close);
    head.appendChild(title);
    head.appendChild(btns);

    const text = document.createElement('div');
    text.dataset.role = 'text';
    text.style.cssText = 'white-space:pre-wrap;word-break:break-word;color:#e5e7eb;font-size:12px;line-height:1.55;';

    el.appendChild(head);
    el.appendChild(text);
    el.addEventListener('click', (ev) => {
      const t = ev.target && ev.target.closest ? ev.target.closest('[data-batch-act]') : null;
      if (!t) return;
      const act = t.getAttribute('data-batch-act');
      if (act === 'stop') {
        callMainWorld('batchStop');
        syncBatchState(true);
      } else if (act === 'close') {
        S.batchDismissed = true;
        renderBatchHud();
      }
    });
    (document.body || document.documentElement).appendChild(el);
    S.batchHud = el;
    S.batchHudText = text;
    S.batchHudStop = stop;
    S.batchHudClose = close;
    return el;
  }

  function renderBatchHud() {
    const b = S.batch;
    const show =
      isNewSite() &&
      b &&
      b.phase &&
      b.phase !== 'idle' &&
      !S.batchDismissed &&
      ['scanning', 'running', 'done', 'error', 'stopped'].includes(b.phase);
    if (!show) {
      if (S.batchHud) S.batchHud.style.display = 'none';
      return;
    }
    ensureBatchHud();
    S.batchHud.style.display = 'block';
    const busy = batchBusy(b);
    if (S.batchHudStop) S.batchHudStop.style.display = busy ? '' : 'none';
    if (S.batchHudClose) S.batchHudClose.style.display = busy ? 'none' : '';

    const lines = [];
    const isVideoTask = b.task === 'video';
    const titleEl = S.batchHud.querySelector('strong');
    if (titleEl) titleEl.textContent = isVideoTask ? '智慧树助手 · 刷视频/知识点' : '智慧树助手 · 批量刷题';
    if (b.phase === 'scanning') {
      if (isVideoTask) lines.push(b.totalNodes ? `读取课程知识点：${b.totalNodes} 个` : '正在读取课程知识点…');
      else lines.push(`扫描有题知识点：${b.scanned || 0}/${b.totalNodes || 0}`);
    } else if (b.phase === 'running') {
      lines.push(`进度：知识点 ${b.nodeIndex || 0}/${b.nodeTotal || 0}${!isVideoTask && b.round ? ` · 第 ${b.round}/${b.maxRounds || 1} 轮` : ''}`);
      if (b.nodeName) lines.push(`当前：${String(b.nodeName).slice(0, 26)}`);
      if (isVideoTask) {
        if (b.nodeResourceTotal) lines.push(`本知识点：资源 ${b.nodeResourceDone || 0}/${b.nodeResourceTotal} 个`);
        const ex = [];
        ex.push(`已完成资源 ${b.totalResourceDone || 0}`);
        if (b.totalResourceFailed) ex.push(`失败 ${b.totalResourceFailed}`);
        lines.push(ex.join(' · '));
      } else {
        if (b.nodeQuestionTotal) lines.push(`本知识点：${b.nodeQuestionDone || 0}/${b.nodeQuestionTotal} 题`);
        const ex = [];
        if (b.totalKnown) ex.push(`有答案 ${b.totalKnown}`);
        if (b.totalGuessed) ex.push(`猜测 ${b.totalGuessed}`);
        if (ex.length) lines.push(ex.join(' · '));
        if (b.mastery !== null && b.mastery !== undefined) lines.push(`当前掌握度：${b.mastery}%`);
      }
    } else if (b.phase === 'done') {
      lines.push(`已完成 ✓ ${b.message || ''}`);
      if (isVideoTask) {
        if (b.totalResourceDone || b.totalResourceFailed) {
          lines.push(`完成资源 ${b.totalResourceDone || 0} 个${b.totalResourceFailed ? ` · 失败 ${b.totalResourceFailed} 个` : ''} · 完成知识点 ${b.completedNodes || 0} 个`);
        }
      } else if (b.totalAnswered) {
        lines.push(`共作答 ${b.totalAnswered} 题${b.totalGuessed ? ` · 猜测 ${b.totalGuessed}` : ''} · 满掌握度 ${b.completedNodes || 0} 个`);
      }
    } else if (b.phase === 'stopped') {
      lines.push(b.message || '已手动停止');
    } else if (b.phase === 'error') {
      lines.push(`失败：${b.message || '未知错误'}`);
    }
    if (b.phase === 'running' && b.message) lines.push(b.message);
    if (S.batchHudText) S.batchHudText.textContent = lines.join('\n');
  }

  function batchAutoDoneKey(route) {
    return `${route.courseId}|${route.classId || ''}`;
  }
  function autoDoneRead(storageKey, route) {
    try {
      return sessionStorage.getItem(storageKey) === batchAutoDoneKey(route);
    } catch (e) {
      return false;
    }
  }
  function autoDoneMark(storageKey, route) {
    try {
      sessionStorage.setItem(storageKey, batchAutoDoneKey(route));
    } catch (e) {}
  }
  function batchAutoDoneRead(route) {
    return autoDoneRead('zhs_batch_auto_done', route);
  }
  function batchAutoDoneMark(route) {
    autoDoneMark('zhs_batch_auto_done', route);
  }

  function maybeAutoBatch() {
    if (!isNewSite() || !S.settings.enabled) return;
    if (batchBusy(S.batch)) return;
    if (now() - S.startAt < 6000) return;
    const route = getNewRouteInfo();
    if (!route.courseId) return;

    // 先视频/知识点、后刷题：两者都勾选时串行执行（视频批量完成后会自动继续刷题）
    if (S.settings.autoBatchVideo) {
      if (S.videoBatchAutoKey !== route.key && !autoDoneRead('zhs_video_batch_auto_done', route)) {
        if (now() - (S.batchAutoKickAt || 0) >= 10000) {
          S.batchAutoKickAt = now();
          const resV = callMainWorld('batchStart', { task: 'video' });
          if (resV && resV.ok) {
            S.videoBatchAutoKey = route.key;
            autoDoneMark('zhs_video_batch_auto_done', route);
            S.batchDismissed = false;
            log('[批量刷题] 进入学习页自动开始刷视频/知识点');
            syncBatchState(true);
          }
          return;
        }
        return;
      }
    }

    if (S.settings.autoBatchExam) {
      if (S.batchAutoKey === route.key) return;
      // 同一标签页会话内同一课程只自动触发一次（切换知识点会整页 reload，避免每次 reload 都重跑整门课）
      if (batchAutoDoneRead(route)) return;
      if (now() - (S.batchAutoKickAt || 0) < 10000) return;
      S.batchAutoKickAt = now();
      const mode = S.settings.batchMode === 'full' ? 'full' : 'once';
      const res = callMainWorld('batchStart', { task: 'exam', mode, maxRounds: mode === 'full' ? 8 : 1 });
      if (res && res.ok) {
        S.batchAutoKey = route.key;
        batchAutoDoneMark(route);
        S.batchDismissed = false;
        log('[批量刷题] 进入学习页自动开始', mode);
        syncBatchState(true);
      }
    }
  }

  function getNewSiteStatus() {
    const cards = getNewResourceCards();
    const active = getNewActiveCard(cards);
    const items = getNewNodeItems();
    const cur = getCurrentNewNode(items);
    const done = active ? active.done : cur ? cur.state === 'done' : false;
    let percentage = 0;
    if (cur && cur.total > 0) {
      percentage = Math.round((cur.finished / cur.total) * 100);
    } else if (cards.length) {
      percentage = Math.round((cards.filter((c) => c.done).length / cards.length) * 100);
    }
    return {
      curDone: done,
      curPercentage: percentage,
      curName: active ? active.name : cur ? cur.text.slice(0, 30) : '',
    };
  }

  // ---------- 新版「直接完成」（实验性） ----------
  // 思路参照「直接调接口把进度写满」：新版页面对非视频资源调用 /studyRecord/completed 标记完成；
  // 视频资源则必须复刻页面播放器每 10 秒一次的 /studyRecord/study + /studyRecord/report 累计上报。
  // 以上请求的加密由 MAIN world 使用页面自身的 window.labc / window.yxyz 完成（见 main-world.js）。
  // 调用完成后刷新页面确认；若刷新后知识点仍未完成，本知识点自动回退正常播放。
  const DIRECT_ATTEMPT_KEY = 'zhs_direct_attempt';

  function readDirectAttempt() {
    try {
      const raw = sessionStorage.getItem(DIRECT_ATTEMPT_KEY);
      const data = raw ? JSON.parse(raw) : null;
      if (data && typeof data === 'object') {
        const out = {};
        const t = now();
        for (const k of Object.keys(data)) {
          const rec = data[k];
          if (rec && typeof rec === 'object' && t - (Number(rec.at) || 0) < 6 * 3600 * 1000) {
            out[k] = rec;
          }
        }
        return out;
      }
    } catch (e) {}
    return {};
  }

  function writeDirectAttempt(map) {
    try {
      sessionStorage.setItem(DIRECT_ATTEMPT_KEY, JSON.stringify(map || {}));
    } catch (e) {}
  }

  /**
   * 返回 true 表示本 tick 已由「直接完成」流程接管（不要继续常规播放/切换逻辑）。
   */
  function tickDirectNewSite() {
    if (!S.settings.directComplete) {
      S.directStatus = null;
      return false;
    }
    const route = getNewRouteInfo();
    if (!route.nodeUid) return false;

    const items = getNewNodeItems();
    // 目录还没渲染出来：等待页面加载，不做任何判断；长时间仍未渲染则放弃直接完成，回退正常流程
    if (!items.length) return now() - S.startAt < 15000;
    const cur = getCurrentNewNode(items);
    if (!cur) return false;

    const cards = getNewResourceCards();
    if (isNewNodeDone(cur, cards)) {
      // 已完成：交给 maybeJumpNew 切到下一未完成知识点
      S.directStatus = null;
      return false;
    }

    // 页面刚加载时稍等，等资源列表/播放器状态稳定
    if (now() - S.startAt < 1800) return true;

    const attempts = readDirectAttempt();
    const rec = attempts[route.nodeUid];

    if (rec) {
      if (rec.stage === 'applied') {
        // 已调用接口并刷新过：给页面 12 秒拉取最新状态；仍显示未完成则判定接口未生效，回退正常播放
        const sinceLoad = now() - S.startAt;
        if (sinceLoad < 12000) return true;
        rec.stage = 'failed';
        rec.at = now();
        attempts[route.nodeUid] = rec;
        writeDirectAttempt(attempts);
        warn('[新版] 直接完成接口未生效（可能仅支持非视频资源），本知识点回退为正常播放');
        return false;
      }
      if (rec.stage === 'failed') return false;
    }

    const st = callMainWorld('getDirectState');
    if (st && st.nodeUid === route.nodeUid) {
      if (st.state === 'running') {
        S.directStatus = {
          processed: Number(st.processed) || 0,
          total: Number(st.total) || 0,
          okCount: Number(st.okCount) || 0,
          failed: Number(st.failed) || 0,
        };
        return true;
      }
      if (st.state === 'done') {
        S.directStatus = null;
        if (S.directDoneAt === st.startedAt) return false;
        S.directDoneAt = st.startedAt;
        const okCount = Number(st.okCount) || 0;
        const failed = Number(st.failed) || 0;
        if (okCount > 0 || st.nothingToDo) {
          attempts[route.nodeUid] = {
            stage: 'applied',
            at: now(),
            okCount,
            failed,
            nothingToDo: Boolean(st.nothingToDo),
          };
          writeDirectAttempt(attempts);
          log(
            `[新版] 直接完成请求已提交：成功 ${okCount} 个${failed ? `，失败 ${failed} 个` : ''}，刷新页面确认…`
          );
          if (Array.isArray(st.items)) {
            try {
              console.log('%c[ZHS] 直接完成明细', 'color:#2f9e44;font-weight:700', st.items);
            } catch (e) {}
          }
          setTimeout(() => {
            try {
              location.reload();
            } catch (e) {}
          }, 800);
          return true;
        }
        attempts[route.nodeUid] = {
          stage: 'failed',
          at: now(),
          okCount: 0,
          failed,
          message: '接口均未接受',
        };
        writeDirectAttempt(attempts);
        warn('[新版] 直接完成失败，回退为正常播放');
        return false;
      }
      if (st.state === 'error') {
        S.directStatus = null;
        if (S.directDoneAt === st.startedAt) return false;
        S.directDoneAt = st.startedAt;
        attempts[route.nodeUid] = {
          stage: 'failed',
          at: now(),
          message: String(st.message || '').slice(0, 140),
        };
        writeDirectAttempt(attempts);
        warn('[新版] 直接完成接口异常，回退为正常播放：', st.message || '');
        return false;
      }
    }

    // 尚未请求过：触发一次（带 15 秒重试间隔）
    if (!S.directKickAt || now() - S.directKickAt > 15000) {
      S.directKickAt = now();
      const started = callMainWorld('directComplete');
      if (started && started.ok) {
        log('[新版] 开始调用平台接口直接完成本知识点…');
        renderBadge();
        return true;
      }
      if (started && started.reason === 'no_encrypt') {
        attempts[route.nodeUid] = { stage: 'failed', at: now(), message: 'no_encrypt' };
        writeDirectAttempt(attempts);
        warn('[新版] 当前页面缺少加密函数（labc/yxyz），无法直接完成，回退正常播放');
        return false;
      }
      warn('[新版] 直接完成调用未启动，稍后重试');
    }
    return true;
  }

  /**
   * 新版页面主循环：只做新版需要的动作，避免旧版 stuStudy 逻辑干扰。
   */
  function tickNewSite() {
    if (!S.settings.enabled) {
      renderBadge();
      return;
    }
    if (checkBlocked()) {
      renderBadge();
      return;
    }

    // AI 随堂检测弹窗：自动作答/跳过，不打断它
    if (isNewQuizOpen()) {
      S.quizOpen = true;
      void handleNewQuiz();
      renderBadge();
      return;
    }
    S.quizOpen = false;

    // 批量任务（刷视频/知识点 或 刷题）执行中：暂停页面自动控制，避免切换资源/知识点触发整页 reload 打断后台任务
    if (batchBusy(S.batch)) {
      renderBadge();
      return;
    }

    // 「直接完成」模式：尝试调用平台接口直接标记当前知识点资源，失败自动回退到正常播放
    if (tickDirectNewSite()) {
      renderBadge();
      return;
    }

    maybeJumpNew();

    const cards = getNewResourceCards();
    const active = getNewActiveCard(cards);

    // 当前资源已完成（含页面加载时默认打开已完成资源）：稍后切到下一资源/知识点
    if (active && active.done) {
      if (S.settings.autoNext && now() >= S.nextLockUntil) {
        const items = getNewNodeItems();
        // 目录尚未加载完成时稍等，避免误判后处理选学资源
        if (!items.length && now() - S.startAt < 7000) {
          renderBadge();
          return;
        }
        const cur = getCurrentNewNode(items);
        // 当前知识点已完成（目录显示完成 或 本节点资源卡片已全部完成）：交给 maybeJumpNew 按目录跳转，
        // 不再处理当前知识点下可能存在的选学/选修资源；当前节点未完成则继续切本节点下一资源
        if (S.settings.skipCompleted && isNewNodeDone(cur, cards)) {
          renderBadge();
          return;
        }
        if (!S.newAdvancePending) {
          S.newAdvancePending = true;
          setTimeout(() => {
            S.newAdvancePending = false;
            if (!S.settings.enabled || !S.settings.autoNext) return;
            if (isNewQuizOpen()) return;
            const curActive = getNewActiveCard();
            if (curActive && curActive.done) advanceNew();
          }, rand(1500, 2500));
        }
      }
      renderBadge();
      return;
    }

    const v = ensureVideo();
    if (!v) {
      // 页面可能仍在加载资源/播放器：绝不点击目录节点（会整页 reload，加载慢时反复跳转会无限刷新），
      // 只尝试轻点未完成的资源卡片，让页面初始化出视频播放器
      maybeAutoLoadNewResource(active, cards);
      renderBadge();
      return;
    }

    bindVideo(v);
    trackNewWatch(v, active);

    // 视频元素存在但没有片源（播放器初始化失败/资源未真正选中）：重新打开当前资源卡片初始化播放器
    let hasSrc = false;
    try {
      hasSrc = Boolean(
        v.currentSrc ||
          v.src ||
          v.getAttribute('src') ||
          (v.querySelector && v.querySelector('source[src]'))
      );
    } catch (e) {}
    if (!hasSrc && v.readyState === 0) {
      if (!S.newNoSrcSince) S.newNoSrcSince = now();
      // 给播放器足够的初始化时间；持续 6 秒仍无片源才重新打开资源卡片
      if (now() - S.newNoSrcSince >= 6000) maybeAutoLoadNewResource(active, cards);
      renderBadge();
      return;
    }
    S.newNoSrcSince = 0;

    if (S.settings.mute && !v.muted) {
      try {
        v.muted = true;
      } catch (e) {}
    }

    const speed = Math.min(1.8, Math.max(0.5, Number(S.settings.speed) || 1));
    if (v.playbackRate !== speed) {
      try {
        v.playbackRate = speed;
      } catch (e) {}
    }

    const atEnd = v.ended || (v.duration > 10 && v.currentTime >= v.duration - 1.5 && v.paused);
    if (atEnd) {
      scheduleNewEndCheck(rand(1600, 2600));
      renderBadge();
      return;
    }

    if (v.paused) {
      if (!isNewQuizOpen()) tryPlay(v);
      renderBadge();
      return;
    }

    checkStall(v);
    renderBadge();
  }

  // ---------- MutationObserver 快速响应 ----------

  function fastTick() {
    if (!S.settings.enabled) return;
    if (checkBlocked()) return;

    if (isNewSite()) {
      if (isNewQuizOpen()) {
        S.quizOpen = true;
        void handleNewQuiz();
      }
      return;
    }

    if (isCaptchaActive()) {
      S.captchaOpen = true;
      void handleCaptcha();
      return;
    }

    if (isQuizActive()) {
      S.quizOpen = true;
      void handleQuiz();
    }
  }

  function bindObserver() {
    try {
      let last = 0;
      const mo = new MutationObserver(() => {
        const t = performance.now();
        if (t - last < 400) return;
        last = t;
        fastTick();
      });
      mo.observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) {}
  }

  // ---------- 右下角状态角标 ----------

  function renderBadge() {
    if (!S.settings.showBadge) {
      if (S.badge) { S.badge.remove(); S.badge = null; }
      return;
    }
    if (!S.badge) {
      S.badge = document.createElement('div');
      S.badge.id = 'zhs-badge';
      S.badge.style.cssText = [
        'position:fixed', 'right:14px', 'bottom:14px', 'z-index:2147483647',
        'background:rgba(33,37,41,.82)', 'color:#d3f9d8',
        'font:12px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif',
        'padding:4px 10px', 'border-radius:999px', 'pointer-events:none',
        'box-shadow:0 2px 8px rgba(0,0,0,.25)',
      ].join(';');
      document.documentElement.appendChild(S.badge);
    }
    let extra = '';
    if (S.captchaOpen) {
      extra = S.captchaErrorHint ? ` · 安全验证(${S.captchaErrorHint.slice(0, 14)})` : ' · 安全验证识别中';
    } else if (S.quizOpen) extra = ' · 答题中';
    else if (S.directStatus) {
      extra = ` · 直接完成 ${S.directStatus.processed || 0}/${S.directStatus.total || 0}`;
    } else if (S.replayingVideoId) extra = ` · 补播重刷中(第${S.replayCount}次)`;
    S.badge.textContent = S.blocked
      ? '智慧树助手 已暂停'
      : `智慧树助手 ON${extra}`;
  }

  // ---------- 主循环 ----------

  function tick() {
    if (!S.settings.enabled) {
      renderBadge();
      return;
    }
    if (checkBlocked()) {
      renderBadge();
      return;
    }

    if (location.href !== S.lastHref) {
      log('页面地址变化，重置状态');
      S.lastHref = location.href;
      S.video = null;
      S.boundVideo = null;
      S.quizOpen = false;
      S.quiz = { q: '', clicks: 0 };
      S.captchaOpen = false;
      S.captchaErrorHint = '';
      S.replayingVideoId = '';
      S.replayCount = 0;
      S.replayDoneAdvancePending = false;
      S.jumpTried = false;
      S.nextLockUntil = 0;
      S.newAdvancePending = false;
      S.newEndPending = false;
      clearTimeout(S.newEndTimer);
      S.newNonVideoClickAt = 0;
      S.newAllDoneKey = '';
      S.newLogKey = '';
      S.startAt = now();
    }

    if (isNewSite()) {
      syncBatchState(false);
      maybeAutoBatch();
      tickNewSite();
      return;
    }

    const st = callMainWorld('getState');
    if (st && (st.imgDialog || st.lookHabitDialog || st.readDialog || st.backDialog)) {
      clickResumePrompt();
    }

    const captchaActive = Boolean((st && st.captchaOpen) || isCaptchaActive());
    S.captchaOpen = captchaActive;
    if (captchaActive) {
      renderBadge();
      void handleCaptcha();
      return;
    }

    maybeJumpToUnfinished();
    checkReplayCompletedMidway();

    const v = ensureVideo();
    if (!v) {
      renderBadge();
      return;
    }
    bindVideo(v);

    if (S.settings.mute && !v.muted) {
      try { v.muted = true; } catch (e) {}
    }

    const speed = Math.min(1.8, Math.max(0.5, Number(S.settings.speed) || 1));
    if (v.playbackRate !== speed) {
      try { v.playbackRate = speed; } catch (e) {}
    }

    const quizActive = Boolean((st && st.testDialog) || findQuizDialog());
    S.quizOpen = quizActive;
    renderBadge();

    if (quizActive) {
      void handleQuiz();
      return;
    }

    if (st && st.faceVisible) {
      return;
    }

    // 视频播到底（或打开时就停在末尾）：检查是否真正完成，未完成则从 00:00 重播，已完成则切下一集
    const atEnd = v.ended || (v.duration > 10 && v.currentTime >= v.duration - 1.5 && v.paused);
    if (atEnd) {
      scheduleEndCheck(rand(2500, 4500));
      return;
    }

    if (v.paused) {
      clickResumePrompt();
      if (S.settings.keepPlaying) tryPlay(v);
      return;
    }

    callMainWorld('ensurePlay');
    checkStall(v);
  }

  function statusPayload() {
    const newSite = isNewSite();
    const st = newSite ? null : callMainWorld('getState');
    const ns = newSite ? getNewSiteStatus() : null;
    const batchRaw = newSite ? callMainWorld('getBatchState') : null;
    const batch =
      batchRaw && batchRaw.phase && batchRaw.phase !== 'idle'
        ? {
            task: batchRaw.task || 'exam',
            phase: batchRaw.phase,
            message: batchRaw.message || '',
            mode: batchRaw.mode || 'once',
            maxRounds: batchRaw.maxRounds || 1,
            totalNodes: batchRaw.totalNodes || 0,
            scanned: batchRaw.scanned || 0,
            questionNodes: batchRaw.questionNodes || 0,
            nodeIndex: batchRaw.nodeIndex || 0,
            nodeTotal: batchRaw.nodeTotal || 0,
            nodeName: batchRaw.nodeName || '',
            round: batchRaw.round || 0,
            nodeQuestionTotal: batchRaw.nodeQuestionTotal || 0,
            nodeQuestionDone: batchRaw.nodeQuestionDone || 0,
            nodeResourceTotal: batchRaw.nodeResourceTotal || 0,
            nodeResourceDone: batchRaw.nodeResourceDone || 0,
            mastery: batchRaw.mastery !== undefined ? batchRaw.mastery : null,
            totalAnswered: batchRaw.totalAnswered || 0,
            totalKnown: batchRaw.totalKnown || 0,
            totalGuessed: batchRaw.totalGuessed || 0,
            totalRounds: batchRaw.totalRounds || 0,
            completedNodes: batchRaw.completedNodes || 0,
            totalResources: batchRaw.totalResources || 0,
            totalResourceDone: batchRaw.totalResourceDone || 0,
            totalResourceFailed: batchRaw.totalResourceFailed || 0,
          }
        : null;
    return {
      ok: true,
      platform: PLATFORM,
      href: location.href,
      enabled: S.settings.enabled,
      hasVideo: newSite ? Boolean(ensureVideo()) : !!S.video,
      hasVm: Boolean(st && st.hasVm),
      paused: (newSite ? ensureVideo() : S.video) ? (newSite ? ensureVideo() : S.video).paused : null,
      time: Math.round(((newSite ? ensureVideo() : S.video) || {}).currentTime || 0),
      duration: (() => {
        const v = newSite ? ensureVideo() : S.video;
        return v && Number.isFinite(v.duration) ? Math.round(v.duration) : 0;
      })(),
      curPercentage: ns ? ns.curPercentage : st ? st.curPercentage : null,
      curDone: ns ? ns.curDone : st ? st.curDone : isCurrentChapterDoneInDom(),
      curName: ns ? ns.curName : st ? st.curName : '',
      replaying: Boolean(S.replayingVideoId),
      replayCount: S.replayCount || 0,
      quizOpen: S.quizOpen,
      captchaOpen: S.captchaOpen,
      captchaPrompt: st && st.captchaState ? st.captchaState.promptText : '',
      captchaErrorHint: S.captchaErrorHint || '',
      blocked: S.blocked,
      direct: newSite
        ? {
            enabled: Boolean(S.settings.directComplete),
            running: Boolean(S.directStatus),
            processed: (S.directStatus && S.directStatus.processed) || 0,
            total: (S.directStatus && S.directStatus.total) || 0,
          }
        : null,
      batch,
      stats: { ...S.stats },
    };
  }

  function bindMessaging() {
    try {
      chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
        if (!msg) return false;
        if (msg.type === 'ZHS_BATCH_START' || msg.type === 'ZHS_BATCH_STOP') {
          if (!isNewSite()) {
            sendResponse({ ok: false, error: '当前不是新版 AI 智慧课程学习页' });
            return false;
          }
          let res;
          if (msg.type === 'ZHS_BATCH_STOP') {
            res = callMainWorld('batchStop');
          } else if (msg.task === 'video') {
            S.batchDismissed = false;
            res = callMainWorld('batchStart', { task: 'video' });
          } else {
            S.batchDismissed = false;
            const mode = msg.mode === 'full' ? 'full' : msg.mode === 'once' ? 'once' : S.settings.batchMode === 'full' ? 'full' : 'once';
            res = callMainWorld('batchStart', { task: 'exam', mode, maxRounds: msg.maxRounds || (mode === 'full' ? 8 : 1) });
          }
          syncBatchState(true);
          const ok = !!(res && res.ok !== false);
          sendResponse({
            ok,
            result: res || null,
            error: res && res.error ? String(res.error) : '',
            status: statusPayload(),
          });
          return false;
        }
        if (msg.type === 'ZHS_GET_STATUS' || msg.type === 'ZHS_SCAN_NOW') {
          if (msg.type === 'ZHS_SCAN_NOW') tick();
          sendResponse(statusPayload());
          return false;
        }
        return false;
      });
    } catch (e) {}
  }

  /**
   * 与后台 Service Worker 建立长连接，接收每 2s 一次的不受后台节流影响的心跳，
   * 确保标签页在后台时依然能准时驱动计时补偿与状态检测。
   */
  function connectKeepAlivePort() {
    let port = null;
    function connect() {
      try {
        port = chrome.runtime.connect({ name: 'zhs-keepalive' });
        port.onMessage.addListener((msg) => {
          if (msg && msg.type === 'heartbeat') {
            tick();
          }
        });
        port.onDisconnect.addListener(() => {
          port = null;
          setTimeout(connect, 2000);
        });
      } catch (e) {
        setTimeout(connect, 5000);
      }
    }
    connect();
  }

  async function init() {
    await loadState();
    bindStorage();
    bindMessaging();
    connectKeepAlivePort();
    bindObserver();
    window.__ZHS_STATUS__ = () => statusPayload();
    setInterval(tick, 900);
    tick();
    log('已启动，enabled =', S.settings.enabled, 'version =', CFG.version);
  }

  init();
})();
