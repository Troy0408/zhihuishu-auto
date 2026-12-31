/**
 * 智慧树 H5 学习页（studywisdomh5.zhihuishu.com/study/index?recruitAndCourseId=...）
 * MAIN world 脚本（v0.9.2）：
 *   - 直接复用页面加载的加密函数 window.l0a1b2c / window.y9x8y7z 调用 studyservice-api 同款接口
 *   - 读取课程视频列表与学习进度，逐个未完成视频按 10 秒一段上报学时（ewssw / sdsew / zwsds）
 *   - 视频内的弹题（AI 随堂练习）由服务端下发 result=1 的正确选项，自动取题并提交
 *   - 全程串行（平台按账号判断同时播放窗口，多窗口会返回 code -10）
 *
 * 注意：该页面自己加载的播放器 autostart，报道前必须先暂停页面播放器，避免两个窗口同时上报。
 */
(() => {
  'use strict';
  if (window.__ZHS_WISDOM_WORLD__) return;
  window.__ZHS_WISDOM_WORLD__ = true;
  if (typeof window.fetch !== 'function') return;

  const TAG = '[ZHS-WISDOM]';
  const API_T = 'https://studyservice-api.zhihuishu.com/gateway/t/v1';
  const KEY_KIND = '11'; // studyservice-api 对应密钥编号
  const OBF_SALT = 'zzpttjd';

  const now = () => Date.now();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rand = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  function log(...args) {
    try {
      console.log('%c' + TAG, 'color:#1971c2;font-weight:700', ...args);
    } catch (e) {}
  }

  function brief(v) {
    try {
      if (!v) return '';
      if (typeof v === 'string') return v.slice(0, 160);
      return JSON.stringify(v).slice(0, 200);
    } catch (e) {
      return String(v).slice(0, 160);
    }
  }

  // ==================== 状态 ====================
  const state = {
    active: false,
    phase: 'idle', // idle | scanning | running | done | stopped | error
    message: '',
    recruitAndCourseId: '',
    courseId: '',
    recruitId: '',
    courseName: '',
    totalLessons: 0,
    todoLessons: 0,
    videoTotal: 0,
    videoIndex: 0,
    lessonName: '',
    videoSec: 0,
    watched: 0,
    percent: 0,
    blockIndex: 0,
    blockTotal: 0,
    popupPoints: 0,
    popupAnswered: 0,
    totalPopupAnswered: 0,
    doneVideos: 0,
    failedVideos: 0,
    skippedVideos: 0,
    span: 10,
    speed: 6,
    lessons: [],
    logs: [],
    startedAt: 0,
    finishedAt: 0,
  };
  window.__ZHS_WISDOM_STATE__ = state;

  let running = false;
  let stopFlag = false;
  const keyCache = new Map();
  let pauseTimer = null;

  function stateLog(msg) {
    const line = `${new Date().toLocaleTimeString('zh-CN', { hour12: false })} ${msg}`;
    state.logs.push(line);
    if (state.logs.length > 120) state.logs.splice(0, state.logs.length - 120);
    log(msg);
  }

  function snapshot() {
    return {
      active: state.active,
      phase: state.phase,
      message: state.message,
      recruitAndCourseId: state.recruitAndCourseId,
      courseId: state.courseId,
      recruitId: state.recruitId,
      courseName: state.courseName,
      totalLessons: state.totalLessons,
      todoLessons: state.todoLessons,
      videoTotal: state.videoTotal,
      videoIndex: state.videoIndex,
      lessonName: state.lessonName,
      videoSec: state.videoSec,
      watched: state.watched,
      percent: state.percent,
      blockIndex: state.blockIndex,
      blockTotal: state.blockTotal,
      popupPoints: state.popupPoints,
      popupAnswered: state.popupAnswered,
      totalPopupAnswered: state.totalPopupAnswered,
      doneVideos: state.doneVideos,
      failedVideos: state.failedVideos,
      skippedVideos: state.skippedVideos,
      span: state.span,
      speed: state.speed,
      lessons: state.lessons.slice(0, 200).map((l) => ({
        name: String(l.name || '').slice(0, 80),
        lessonId: l.lessonId,
        smallLessonId: l.smallLessonId || 0,
        videoSec: l.videoSec,
        watched: l.watched || 0,
        status: l.status || 'pending',
        error: l.error ? String(l.error).slice(0, 120) : '',
      })),
      logs: state.logs.slice(-25),
      startedAt: state.startedAt,
      finishedAt: state.finishedAt,
    };
  }

  // ==================== 基础工具 ====================
  function isWisdomPage() {
    try {
      return (
        /studywisdomh5\.zhihuishu\.com$/i.test(location.hostname) &&
        /^\/study(\/|$)/i.test(location.pathname || '')
      );
    } catch (e) {
      return false;
    }
  }

  function getQuery(name) {
    try {
      return new URLSearchParams(location.search).get(name) || '';
    } catch (e) {
      const m = String(location.search || '').match(new RegExp('[?&]' + name + '=([^&#]+)'));
      return m ? decodeURIComponent(m[1]) : '';
    }
  }

  function cookie(name) {
    try {
      const parts = String(document.cookie || '').split(';');
      for (const p of parts) {
        const i = p.indexOf('=');
        if (i < 0) continue;
        if (p.slice(0, i).trim() === name) {
          return decodeURIComponent(p.slice(i + 1).trim());
        }
      }
    } catch (e) {}
    return '';
  }

  function getCookieUuid() {
    try {
      const raw = cookie('CASLOGC');
      if (!raw) return '';
      const obj = JSON.parse(raw);
      return obj && obj.uuid ? String(obj.uuid) : '';
    } catch (e) {
      return '';
    }
  }

  function b64(str) {
    const s = String(str == null ? '' : str);
    try {
      return btoa(unescape(encodeURIComponent(s)));
    } catch (e) {}
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const bytes = [];
    for (let i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i) & 0xff);
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
      const b0 = bytes[i];
      const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
      const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
      out += chars[b0 >> 2] + chars[((b0 & 3) << 4) | (b1 >> 4)];
      out += i + 1 < bytes.length ? chars[((b1 & 15) << 2) | (b2 >> 6)] : '=';
      out += i + 2 < bytes.length ? chars[b2 & 63] : '=';
    }
    return out;
  }

  /** 秒 -> HH:MM:SS（与页面 Av/Fs 一致） */
  function clock(seconds) {
    const total = Math.max(0, Math.floor(Number(seconds) || 0));
    const h = String(Math.floor(total / 3600)).padStart(2, '0');
    const m = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
    const s = String(total % 60).padStart(2, '0');
    return `${h}:${m}:${s}`;
  }

  function obfChar(value) {
    let hex = Number(value).toString(16);
    if (hex.length < 2) hex = '0' + hex;
    return hex.slice(-4);
  }

  /** sdsew：把播放参数数组按 ';' 连接，逐字符与 zzpttjd 异或后转 hex（取末四位） */
  function playingEncrypt(values) {
    const text = values.map((v) => String(v)).join(';');
    let out = '';
    for (let i = 0; i < text.length; i++) {
      out += obfChar(text.charCodeAt(i) ^ OBF_SALT.charCodeAt(i % OBF_SALT.length));
    }
    return out;
  }

  /** ewssw：本段每一秒的采样点，固定以 0,1 开头，再按 round(秒数/5)+2 追加 */
  function watchPoint(totalSeconds, span) {
    const total = Math.max(0, Math.trunc(Number(totalSeconds) || 0));
    const sp = Math.max(1, Math.trunc(Number(span) || 10));
    const start = Math.max(0, total - sp);
    const items = ['0', '1'];
    for (let second = start; second < total; second++) {
      items.push(String(Math.round(second / 5) + 2));
    }
    return items.join(',');
  }

  // ==================== 加密与请求 ====================
  function getCrypto() {
    let keyFn = null;
    let encFn = null;
    try {
      if (typeof window.l0a1b2c === 'function') keyFn = window.l0a1b2c.bind(window);
      else if (typeof window.labc === 'function') keyFn = window.labc.bind(window);
      if (typeof window.y9x8y7z === 'function') encFn = window.y9x8y7z.bind(window);
      else if (typeof window.yxyz === 'function') encFn = window.yxyz.bind(window);
    } catch (e) {}
    return { keyFn, encFn };
  }

  function clearKey() {
    keyCache.clear();
  }

  async function getKey() {
    const { keyFn } = getCrypto();
    if (!keyFn) throw new Error('页面加密函数尚未就绪，请刷新页面后重试');
    if (!keyCache.has(KEY_KIND)) {
      const p = Promise.resolve()
        .then(() => keyFn(KEY_KIND))
        .then((k) => {
          if (!k) {
            keyCache.delete(KEY_KIND);
            throw new Error('获取页面加密密钥失败');
          }
          return k;
        })
        .catch((e) => {
          keyCache.delete(KEY_KIND);
          throw e;
        });
      keyCache.set(KEY_KIND, p);
    }
    return keyCache.get(KEY_KIND);
  }

  function isOk(resp) {
    if (!resp) return false;
    const code = resp.code;
    if (code === 0 || code === '0' || code === 200 || code === '200') return true;
    if (resp.status === true || resp.status === 200 || resp.status === '200') return true;
    const msg = String(resp.message || resp.msg || '').trim().toLowerCase();
    return msg === '成功' || msg === 'success' || msg === 'ok';
  }

  function errOf(resp) {
    if (!resp) return '空响应';
    const code = resp.code !== undefined ? resp.code : resp.status;
    const msg = resp.message || resp.msg || '';
    return `code=${code}${msg ? ' ' + msg : ''}`;
  }

  /**
   * 调用 studyservice-api 的 /gateway/t/v1 接口：
   * body 为 form-urlencoded: secretStr=<页面同款加密 JSON>&dateFormate=<毫秒时间戳>
   * 加密前的 JSON 里与页面一致带 dateFormate。
   */
  async function apiPost(path, data) {
    const { encFn } = getCrypto();
    if (!encFn) throw new Error('页面加密函数尚未就绪，请刷新页面后重试');
    const payload = Object.assign({ dateFormate: now() }, data || {});
    const key = await getKey();
    const secret = await Promise.resolve(encFn(payload, key));
    const secretStr = typeof secret === 'string' ? secret : String(secret);
    const form = new URLSearchParams();
    form.set('secretStr', secretStr);
    form.set('dateFormate', String(now()));
    let resp;
    try {
      resp = await window.fetch(`${API_T}${path}`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          Accept: 'application/json, text/plain, */*',
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        },
        body: form.toString(),
      });
    } catch (e) {
      throw new Error(`网络请求失败：${path}（${e && e.message ? e.message : e}）`);
    }
    if (resp.status === 401 || resp.status === 403) {
      clearKey();
      throw new Error('登录状态已失效，请刷新页面重新登录');
    }
    if (!resp.ok) throw new Error(`接口异常 HTTP ${resp.status}：${path}`);
    let json = null;
    try {
      json = await resp.json();
    } catch (e) {
      throw new Error(`接口返回不是 JSON：${path}`);
    }
    if (json && (json.code === 401 || json.code === 403)) {
      clearKey();
      throw new Error('登录状态已失效，请刷新页面重新登录');
    }
    return json;
  }

  // ==================== 页面播放器暂停（避免同时播放窗口 code -10） ====================
  function pausePageVideoOnce() {
    try {
      if (typeof window.ablePlayerX === 'function') {
        const p = window.ablePlayerX('container');
        if (p && typeof p.pause === 'function') p.pause();
      }
    } catch (e) {}
    try {
      const v = document.querySelector('#container video') || document.querySelector('video');
      if (v && !v.paused) v.pause();
    } catch (e) {}
  }

  function keepPagePaused() {
    pausePageVideoOnce();
    if (!pauseTimer) {
      pauseTimer = setInterval(() => {
        if (running) pausePageVideoOnce();
        else {
          clearInterval(pauseTimer);
          pauseTimer = null;
        }
      }, 1200);
    }
  }

  function releasePagePause() {
    if (pauseTimer) {
      clearInterval(pauseTimer);
      pauseTimer = null;
    }
  }

  async function sleepInterruptible(ms) {
    const until = now() + ms;
    while (now() < until) {
      if (stopFlag) return false;
      await sleep(Math.min(120, Math.max(0, until - now())));
    }
    return !stopFlag;
  }

  // ==================== 课程 / 视频列表 / 学习进度 ====================
  async function fetchCourse(recruitAndCourseId) {
    const r = await apiPost('/learning/queryCourse', { recruitAndCourseId });
    if (!isOk(r) || !r.data) throw new Error(`读取课程信息失败（${errOf(r)}）`);
    const d = r.data || {};
    const info = d.courseInfo || {};
    return {
      recruitAndCourseId,
      recruitId: d.recruitId != null ? d.recruitId : info.recruitId,
      courseId: info.courseId != null ? info.courseId : d.courseId,
      classId: info.classId != null ? info.classId : d.classId,
      schoolId: info.schoolId != null ? info.schoolId : d.schoolId,
      studyStatus: d.studyStatus,
      isApply: d.isApply != null ? d.isApply : 1,
      courseName: info.name || d.courseName || info.courseName || '',
      raw: d,
    };
  }

  function flattenLessons(chapters) {
    const out = [];
    const list = Array.isArray(chapters) ? chapters : [];
    for (const chapter of list) {
      if (!chapter) continue;
      const chapterName = String(chapter.name || '').trim();
      const lessons = Array.isArray(chapter.videoLessons) ? chapter.videoLessons : [];
      for (const big of lessons) {
        if (!big) continue;
        const bigName = String(big.name || '').trim();
        const bigChapterId = big.chapterId != null ? big.chapterId : chapter.id;
        const children = Array.isArray(big.videoSmallLessons) ? big.videoSmallLessons : [];
        if (Number(big.ishaveChildrenLesson) > 0 && children.length) {
          for (const small of children) {
            if (!small || !small.videoId) continue;
            const videoSec = Math.floor(Number(small.videoSec) || 0);
            const nameParts = [chapterName, bigName, String(small.name || '').trim()].filter(Boolean);
            out.push({
              name: nameParts.join(' / ') || `视频 ${small.videoId}`,
              lessonId: big.id,
              smallLessonId: small.id || 0,
              videoId: small.videoId,
              chapterId: bigChapterId,
              videoSec,
              raw: small,
              rawBig: big,
            });
          }
        } else if (big.videoId) {
          const videoSec = Math.floor(Number(big.videoSec) || 0);
          const nameParts = [chapterName, bigName].filter(Boolean);
          out.push({
            name: nameParts.join(' / ') || `视频 ${big.videoId}`,
            lessonId: big.id,
            smallLessonId: 0,
            videoId: big.videoId,
            chapterId: bigChapterId,
            videoSec,
            raw: big,
            rawBig: big,
          });
        }
      }
    }
    return out;
  }

  async function fetchVideoList(recruitAndCourseId) {
    const r = await apiPost('/learning/videolist', { recruitAndCourseId });
    if (!isOk(r) || !r.data) throw new Error(`读取视频列表失败（${errOf(r)}）`);
    const d = r.data || {};
    return {
      chapters: Array.isArray(d.videoChapterDtos) ? d.videoChapterDtos : [],
      recruitId: d.recruitId,
      courseId: d.courseId,
      raw: d,
    };
  }

  function stateBucket(data, key) {
    const b = data && data[key];
    if (!b) return {};
    if (Array.isArray(b)) {
      const m = {};
      for (const item of b) {
        if (!item) continue;
        const id = item.id != null ? item.id : item.lessonId != null ? item.lessonId : item.lessonVideoId;
        if (id != null) m[String(id)] = item;
      }
      return m;
    }
    return typeof b === 'object' ? b : {};
  }

  async function fetchStudyState(course, lessons) {
    const lessonIds = [];
    const smallIds = [];
    const seenBig = new Set();
    const seenSmall = new Set();
    for (const l of lessons) {
      if (l.lessonId != null && !seenBig.has(String(l.lessonId))) {
        seenBig.add(String(l.lessonId));
        lessonIds.push(l.lessonId);
      }
      if (l.smallLessonId && !seenSmall.has(String(l.smallLessonId))) {
        seenSmall.add(String(l.smallLessonId));
        smallIds.push(l.smallLessonId);
      }
    }
    const payload = {
      recruitId: course.recruitId,
      lessonIds,
      dateFormate: now(),
    };
    if (smallIds.length) payload.lessonVideoIds = smallIds;
    const r = await apiPost('/learning/queryStuyInfo', payload);
    if (!isOk(r) || !r.data) throw new Error(`读取学习进度失败（${errOf(r)}）`);
    return {
      lesson: stateBucket(r.data, 'lesson'),
      lv: stateBucket(r.data, 'lv'),
    };
  }

  function lookupStudyInfo(merged, lesson) {
    if (!merged) return {};
    if (lesson.smallLessonId) {
      const a = merged.lv[String(lesson.smallLessonId)];
      if (a) return a;
      return merged.lesson[String(lesson.lessonId)] || {};
    }
    const a = merged.lesson[String(lesson.lessonId)];
    if (a) return a;
    return merged.lv[String(lesson.smallLessonId)] || {};
  }

  function applyStudyState(merged, lessons) {
    for (const l of lessons) {
      const info = lookupStudyInfo(merged, l);
      l.watched = Math.max(0, Math.floor(Number(info.studyTotalTime) || 0));
      l.watchState = Number(info.watchState) || 0;
      l.finished =
        l.watchState === 1 || (l.videoSec > 0 && l.watched >= l.videoSec);
    }
  }

  async function resolveUuid() {
    const fromCookie = getCookieUuid();
    if (fromCookie) return fromCookie;
    try {
      const r = await apiPost('/login/getLoginUserInfo', {});
      const u = r && r.data && r.data.uuid;
      if (u) return String(u);
    } catch (e) {}
    return '';
  }

  // ==================== 弹题 ====================
  async function fetchPopupPoints(course, lesson) {
    const payload = {
      lessonId: lesson.lessonId,
      recruitId: course.recruitId,
      courseId: course.courseId,
      dateFormate: now(),
    };
    if (lesson.smallLessonId) payload.lessonVideoId = lesson.smallLessonId;
    const r = await apiPost('/popupAnswer/loadVideoPointerInfo', payload);
    if (!isOk(r)) throw new Error(errOf(r));
    const data = r.data || {};
    const pts = Array.isArray(data.questionPoint) ? data.questionPoint : [];
    const out = [];
    for (const p of pts) {
      if (!p) continue;
      const timeSec = Math.floor(Number(p.timeSec != null ? p.timeSec : p.time) || 0);
      if (timeSec <= 0) continue;
      const qids =
        p.questionIds != null
          ? p.questionIds
          : p.configData && p.configData.questionIds != null
            ? p.configData.questionIds
            : p.question_ids;
      if (qids === undefined || qids === null || qids === '') continue;
      out.push({ timeSec, questionIds: qids, raw: p });
    }
    out.sort((a, b) => a.timeSec - b.timeSec);
    return out;
  }

  function optionIdsOf(question, wrapper) {
    const opts = Array.isArray(question.questionOptions) ? question.questionOptions : [];
    const order = new Map();
    const right = [];
    for (let i = 0; i < opts.length; i++) {
      const o = opts[i];
      if (!o) continue;
      const id = String(o.id);
      order.set(id, i);
      if (String(o.result) === '1' || o.result === 1 || o.result === true) right.push(id);
    }
    let ids = right;
    if (!ids.length) {
      const qz = question && question.zAnswer && question.zAnswer.answer;
      const wz = wrapper && wrapper.zAnswer && wrapper.zAnswer.answer;
      const z = qz || wz;
      if (z) {
        ids = String(z)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      }
    }
    if (!ids.length && opts.length) ids = [String(opts[0].id)];
    ids = [...new Set(ids)];
    ids.sort((a, b) => (order.has(a) ? order.get(a) : 9999) - (order.has(b) ? order.get(b) : 9999));
    return ids;
  }

  function isAlreadyAnswered(wrapper, answerIds) {
    try {
      const z = wrapper && wrapper.zAnswer;
      if (!z || !z.answer) return false;
      const have = String(z.answer)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const want = answerIds.split(',').filter(Boolean);
      if (have.length !== want.length) return false;
      const a = [...have].sort().join(',');
      const b = [...want].sort().join(',');
      return a === b;
    } catch (e) {
      return false;
    }
  }

  async function answerPopupPoint(course, lesson, point) {
    const payload = {
      lessonId: lesson.lessonId,
      questionIds: point.questionIds,
      time: point.timeSec,
      date: now(),
      dateFormate: now(),
    };
    if (lesson.smallLessonId) payload.lessonVideoId = lesson.smallLessonId;
    const r = await apiPost('/popupAnswer/lessonPopupExam', payload);
    if (!isOk(r)) throw new Error(errOf(r));
    const data = r.data || {};
    const wrappers = Array.isArray(data.lessonTestQuestionUseInterfaceDtos)
      ? data.lessonTestQuestionUseInterfaceDtos
      : [];
    if (!wrappers.length) return 0;
    const items = [];
    let skipped = 0;
    for (const w of wrappers) {
      if (!w) continue;
      const q = w.testQuestion || {};
      const qid = q.questionId != null ? q.questionId : w.questionId != null ? w.questionId : w.testQuestionId;
      if (qid === undefined || qid === null) continue;
      const ids = optionIdsOf(q, w);
      if (!ids.length) continue;
      const answer = ids.join(',');
      if (isAlreadyAnswered(w, answer)) {
        skipped++;
        continue;
      }
      const item = {
        courseId: course.courseId,
        recruitId: course.recruitId,
        testQuestionId: qid,
        lessonId: lesson.lessonId,
        answer,
        isCurrent: 1,
      };
      if (lesson.smallLessonId) item.lessonVideoId = lesson.smallLessonId;
      items.push(item);
    }
    if (!items.length) return 0;
    let resp = null;
    try {
      resp = await apiPost('/popupAnswer/batchSaveLessonPopupExamSaveAnswer', {
        result: items,
        dateFormate: now(),
      });
    } catch (e) {
      resp = null;
    }
    if (isOk(resp)) return items.length;
    // 回退为单题接口（旧版共享课实测可用）
    let okCount = 0;
    for (const item of items) {
      try {
        const single = await apiPost('/popupAnswer/saveLessonPopupExamSaveAnswer', {
          courseId: item.courseId,
          recruitId: item.recruitId,
          testQuestionId: item.testQuestionId,
          isCurrent: '1',
          lessonId: item.lessonId,
          ...(item.lessonVideoId ? { lessonVideoId: item.lessonVideoId } : {}),
          answer: item.answer,
          testType: 0,
          dateFormate: now(),
        });
        if (isOk(single)) okCount++;
      } catch (e) {}
    }
    if (okCount === 0) throw new Error('弹题提交失败');
    return okCount;
  }

  async function processPopups(course, lesson, points, handled, logPrefix) {
    let count = 0;
    for (const pt of points) {
      if (!pt || handled.has(pt)) continue;
      if (stopFlag) break;
      handled.add(pt);
      try {
        const n = await answerPopupPoint(course, lesson, pt);
        if (n > 0) {
          count += n;
          state.totalPopupAnswered += n;
          stateLog(`${logPrefix || ''}弹题 ${pt.timeSec}s 已提交 ${n} 道`);
        }
      } catch (e) {
        stateLog(`${logPrefix || ''}弹题 ${pt.timeSec}s 处理失败：${String((e && e.message) || e).slice(0, 100)}`);
      }
    }
    return count;
  }

  // ==================== 视频上报 ====================
  async function preLearning(course, lesson) {
    const payload = {
      ccCourseId: course.courseId,
      chapterId: lesson.chapterId,
      isApply: course.isApply != null ? course.isApply : 1,
      lessonId: lesson.lessonId,
      recruitId: course.recruitId,
      videoId: lesson.videoId,
      dateFormate: now(),
    };
    if (lesson.smallLessonId) payload.lessonVideoId = lesson.smallLessonId;
    const r = await apiPost('/learning/prelearningNote', payload);
    if (!isOk(r) || !r.data) throw new Error(`prelearningNote 失败（${errOf(r)}）`);
    const dto = r.data.studiedLessonDto || {};
    if (dto.id === undefined || dto.id === null || dto.id === '') {
      throw new Error('prelearningNote 未返回学习令牌');
    }
    return { dto, raw: r.data };
  }

  function buildReport(course, lesson, tokenId, uuid, watchedBefore, end, span) {
    const delta = Math.max(1, end - watchedBefore);
    const payload = {
      ewssw: watchPoint(end, span),
      sdsew: playingEncrypt([
        course.recruitId,
        lesson.lessonId,
        lesson.smallLessonId || 0,
        lesson.videoId,
        lesson.chapterId,
        String(course.studyStatus != null ? course.studyStatus : 0),
        Math.min(span, delta),
        end,
        clock(end),
        `${uuid}zhs`,
      ]),
      zwsds: b64(String(tokenId)),
      courseId: course.courseId,
      dateFormate: now(),
    };
    return payload;
  }

  function fatalError(msg) {
    const e = new Error(msg);
    e.fatal = true;
    return e;
  }

  async function reportWithRetry(course, lesson, tokenId, uuid, watchedBefore, end, span) {
    const payload = buildReport(course, lesson, tokenId, uuid, watchedBefore, end, span);
    let attempt = 0;
    while (!stopFlag) {
      try {
        const r = await apiPost('/learning/saveDatabaseIntervalTimeV2', payload);
        if (isOk(r)) return { ok: true, resp: r };
        const code = Number(r && r.code);
        const msg = String((r && (r.message || r.msg)) || '');
        if (code === -10) throw fatalError('疑是多窗口观看：请先暂停/关闭其他播放中的智慧树页面后重试');
        if (code === -12) throw fatalError('触发平台安全验证（易盾），请在页面完成验证后重试');
        if (code === -9) throw fatalError('课程学习时间已结束');
        throw new Error(msg || `上报失败 ${errOf(r)}`);
      } catch (e) {
        if (e && e.fatal) throw e;
        if (stopFlag) return { ok: false, stopped: true };
        attempt++;
        if (attempt > 5) throw new Error(`上报失败：${String((e && e.message) || e).slice(0, 140)}`);
        const wait = Math.min(15000, 1200 * attempt + rand(0, 500));
        stateLog(`上报重试 ${attempt}/5（${String((e && e.message) || e).slice(0, 80)}）`);
        if (!(await sleepInterruptible(wait))) return { ok: false, stopped: true };
      }
    }
    return { ok: false, stopped: true };
  }

  async function watchLesson(course, lesson, uuid) {
    const { dto } = await preLearning(course, lesson);
    const tokenId = dto.id;
    let watched = Math.floor(Number(dto.studyTotalTime) || 0);
    if (!watched) watched = Math.floor(Number(lesson.watched) || 0);
    watched = clamp(watched, 0, lesson.videoSec);
    lesson.watched = watched;
    state.watched = watched;
    state.percent = lesson.videoSec ? Math.min(100, Math.round((watched / lesson.videoSec) * 100)) : 0;

    let points = [];
    try {
      points = await fetchPopupPoints(course, lesson);
    } catch (e) {
      stateLog(`读取弹题点失败（忽略）：${String((e && e.message) || e).slice(0, 80)}`);
    }
    points = points.filter((p) => p.timeSec > 0 && p.timeSec <= lesson.videoSec + 1);
    state.popupPoints = points.length;
    state.blockTotal = Math.max(0, Math.ceil((lesson.videoSec - watched) / state.span));
    state.blockIndex = 0;
    const handled = new Set();

    // 续播前已经跨过的弹题点（含视频已完成但弹题未做的情况）
    const crossed = points.filter((p) => p.timeSec <= watched);
    if (crossed.length) {
      state.popupAnswered += await processPopups(course, lesson, crossed, handled, `[${lesson.shortName || ''}] `);
    }

    while (watched < lesson.videoSec && !stopFlag) {
      pausePageVideoOnce();
      const end = Math.min(lesson.videoSec, watched + state.span);
      const res = await reportWithRetry(course, lesson, tokenId, uuid, watched, end, state.span);
      if (!res.ok) break;
      watched = end;
      state.blockIndex++;
      state.watched = watched;
      state.percent = lesson.videoSec ? Math.min(100, Math.round((watched / lesson.videoSec) * 100)) : 0;
      lesson.watched = watched;

      const due = points.filter((p) => p.timeSec <= watched && !handled.has(p));
      if (due.length) {
        state.popupAnswered += await processPopups(course, lesson, due, handled, `[${lesson.shortName || ''}] `);
      }

      if (watched < lesson.videoSec) {
        const wait = Math.max(250, (state.span / Math.max(1, state.speed)) * 1000 + rand(-120, 220));
        const okSleep = await sleepInterruptible(wait);
        if (!okSleep) break;
      }
    }

    if (stopFlag) {
      lesson.status = 'stopped';
      return false;
    }

    // 剩余弹题（如视频点超出 videoSec 的容差）也提交
    const rest = points.filter((p) => !handled.has(p));
    if (rest.length) {
      state.popupAnswered += await processPopups(course, lesson, rest, handled, `[${lesson.shortName || ''}] `);
    }

    // 以服务端 watchState 为准，不信任上报返回值
    let confirmed = false;
    let serverWatched = watched;
    let serverState = 0;
    try {
      const merged = await fetchStudyState(course, [lesson]);
      const info = lookupStudyInfo(merged, lesson);
      serverWatched = Math.floor(Number(info.studyTotalTime) || 0);
      serverState = Number(info.watchState) || 0;
      lesson.watched = serverWatched;
      confirmed =
        serverState === 1 || (lesson.videoSec > 0 && serverWatched >= lesson.videoSec);
    } catch (e) {
      stateLog(`确认学习进度失败：${String((e && e.message) || e).slice(0, 100)}`);
      confirmed = watched >= lesson.videoSec;
    }
    lesson.watchState = serverState;
    if (confirmed) {
      lesson.status = 'done';
      return true;
    }
    lesson.status = 'failed';
    lesson.error = `服务端未标记完成（已记录 ${serverWatched}/${lesson.videoSec}s）`;
    return false;
  }

  async function handleLessonPopupsOnly(course, lesson) {
    // 已完成视频：补做未作答/答错的弹题
    let points = [];
    try {
      points = await fetchPopupPoints(course, lesson);
    } catch (e) {
      return 0;
    }
    points = points.filter((p) => p.timeSec > 0);
    if (!points.length) return 0;
    state.popupPoints = points.length;
    const handled = new Set();
    return processPopups(course, lesson, points, handled, `[${lesson.shortName || ''}] `);
  }

  // ==================== 主流程 ====================
  async function runAll(opts) {
    const o = opts || {};
    const span = clamp(Math.round(Number(o.span) || 10), 2, 120);
    const speed = clamp(Number(o.speed) || 6, 1, 30);
    state.span = span;
    state.speed = speed;
    const recruitAndCourseId = getQuery('recruitAndCourseId') || String(o.recruitAndCourseId || '');
    if (!recruitAndCourseId) throw new Error('当前页面 URL 缺少 recruitAndCourseId，无法读取课程');
    state.recruitAndCourseId = recruitAndCourseId;

    keepPagePaused();
    state.phase = 'scanning';
    state.message = '正在读取课程信息…';
    stateLog('开始：读取课程信息');

    const course = await fetchCourse(recruitAndCourseId);
    state.courseId = course.courseId != null ? String(course.courseId) : '';
    state.recruitId = course.recruitId != null ? String(course.recruitId) : '';
    state.courseName = course.courseName || '';
    if (!course.recruitId || !course.courseId) {
      throw new Error('课程信息缺少 recruitId/courseId，无法继续');
    }
    stateLog(`课程：${course.courseName || course.courseId}（recruitId=${course.recruitId}）`);

    if (stopFlag) return;
    state.message = '正在读取视频列表与学习进度…';
    const videoRes = await fetchVideoList(recruitAndCourseId);
    if (!course.recruitId && videoRes.recruitId) course.recruitId = videoRes.recruitId;
    if (!course.courseId && videoRes.courseId) course.courseId = videoRes.courseId;
    const lessons = flattenLessons(videoRes.chapters);
    state.totalLessons = lessons.length;
    state.lessons = lessons.map((l) => ({
      name: l.name,
      lessonId: l.lessonId,
      smallLessonId: l.smallLessonId,
      videoSec: l.videoSec,
      watched: 0,
      status: 'pending',
      error: '',
    }));
    lessons.forEach((l, i) => {
      l.status = 'pending';
      l.error = '';
      l.shortName = String(l.name || '').split(' / ').pop().slice(0, 16);
      l._idx = i;
    });
    if (!lessons.length) throw new Error('课程中没有找到可播放视频');

    const merged = await fetchStudyState(course, lessons);
    applyStudyState(merged, lessons);

    const playable = lessons.filter((l) => l.videoSec > 0 && l.videoId);
    const todo = playable.filter((l) => !l.finished);
    state.todoLessons = todo.length;
    state.videoTotal = todo.length;
    state.doneVideos = 0;
    state.failedVideos = 0;
    state.skippedVideos = lessons.length - todo.length;
    for (const l of lessons) {
      if (l.videoSec > 0 && l.videoId && l.finished) {
        l.status = 'skipped';
      } else if (!l.videoSec || !l.videoId) {
        l.status = 'skipped';
      }
    }
    stateLog(`视频共 ${lessons.length} 个，未完成 ${todo.length} 个，已完成/跳过 ${state.skippedVideos} 个`);

    state.phase = 'running';
    state.message = todo.length ? `准备刷 ${todo.length} 个视频…` : '所有视频均已完成';

    const uuid = await resolveUuid();
    if (!uuid) stateLog('未从 CASLOGC 取到 uuid，将尝试使用空标识（可能影响上报校验）');

    // 已完成视频也尝试补做弹题（不影响进度，只补测试题）
    if (o.popups !== false) {
      const finishedPlayable = playable.filter((l) => l.finished);
      if (finishedPlayable.length) {
        state.phase = 'scanning';
        state.message = `补做已完成视频的弹题（${finishedPlayable.length} 个视频）…`;
        for (const l of finishedPlayable) {
          if (stopFlag) break;
          state.lessonName = l.name;
          state.videoSec = l.videoSec;
          state.watched = l.watched;
          state.percent = 100;
          const n = await handleLessonPopupsOnly(course, l);
          if (n > 0) stateLog(`[${l.shortName}] 补做弹题 ${n} 道`);
        }
        state.phase = 'running';
      }
    }

    for (let i = 0; i < todo.length; i++) {
      if (stopFlag) break;
      const lesson = todo[i];
      state.videoIndex = i + 1;
      state.lessonName = lesson.name;
      state.videoSec = lesson.videoSec;
      state.watched = lesson.watched || 0;
      state.percent = lesson.videoSec ? Math.min(100, Math.round(((lesson.watched || 0) / lesson.videoSec) * 100)) : 0;
      state.popupAnswered = 0;
      state.popupPoints = 0;
      state.blockIndex = 0;
      state.message = `正在刷视频 ${i + 1}/${todo.length}：${lesson.shortName}`;
      const rec = state.lessons[lesson._idx];
      stateLog(`开始视频 ${i + 1}/${todo.length}：${lesson.name}（${lesson.videoSec}s，已看 ${lesson.watched || 0}s）`);
      try {
        const ok = await watchLesson(course, lesson, uuid);
        if (lesson.status === 'stopped') break;
        if (ok) {
          state.doneVideos++;
          if (rec) {
            rec.status = 'done';
            rec.watched = lesson.watched;
          }
          stateLog(`完成视频：${lesson.name}（弹题 ${state.popupAnswered} 道）`);
        } else {
          state.failedVideos++;
          if (rec) {
            rec.status = 'failed';
            rec.watched = lesson.watched;
            rec.error = lesson.error || '';
          }
          stateLog(`视频未完成：${lesson.name}${lesson.error ? ' · ' + lesson.error : ''}`);
        }
      } catch (e) {
        const msg = String((e && e.message) || e).slice(0, 180);
        lesson.status = 'failed';
        lesson.error = msg;
        state.failedVideos++;
        if (rec) {
          rec.status = 'failed';
          rec.error = msg;
        }
        stateLog(`视频失败：${lesson.name} · ${msg}`);
        if (e && e.fatal) {
          // 多窗口/安全验证/学习结束：继续也没有意义，直接终止
          throw e;
        }
      }
      if (i < todo.length - 1 && !stopFlag) {
        const okRest = await sleepInterruptible(rand(800, 1600));
        if (!okRest) break;
      }
    }

    if (stopFlag) {
      state.phase = 'stopped';
      state.message = `已停止：完成 ${state.doneVideos}/${state.videoTotal} 个视频，弹题 ${state.totalPopupAnswered} 道`;
    } else {
      state.phase = 'done';
      state.message =
        `完成：视频 ${state.doneVideos}/${state.videoTotal}` +
        (state.failedVideos ? `（失败 ${state.failedVideos}）` : '') +
        ` · 弹题 ${state.totalPopupAnswered} 道`;
    }
    stateLog(state.message);
  }

  function resetState(span, speed) {
    state.active = true;
    state.phase = 'scanning';
    state.message = '准备开始…';
    state.recruitAndCourseId = '';
    state.courseId = '';
    state.recruitId = '';
    state.courseName = '';
    state.totalLessons = 0;
    state.todoLessons = 0;
    state.videoTotal = 0;
    state.videoIndex = 0;
    state.lessonName = '';
    state.videoSec = 0;
    state.watched = 0;
    state.percent = 0;
    state.blockIndex = 0;
    state.blockTotal = 0;
    state.popupPoints = 0;
    state.popupAnswered = 0;
    state.totalPopupAnswered = 0;
    state.doneVideos = 0;
    state.failedVideos = 0;
    state.skippedVideos = 0;
    state.span = span || 10;
    state.speed = speed || 6;
    state.lessons = [];
    state.logs = [];
    state.startedAt = now();
    state.finishedAt = 0;
  }

  function start(payload) {
    if (running) return { ok: true, started: false, state: snapshot() };
    if (!isWisdomPage()) {
      return { ok: false, reason: 'not_wisdom_page', error: '当前不是智慧树 H5 学习页（studywisdomh5.zhihuishu.com/study/...）' };
    }
    const { keyFn, encFn } = getCrypto();
    if (!keyFn || !encFn) {
      return { ok: false, reason: 'no_encrypt', error: '页面加密函数尚未就绪，请刷新页面后再试' };
    }
    const p = payload || {};
    const span = clamp(Math.round(Number(p.span) || 10), 2, 120);
    const speed = clamp(Number(p.speed) || 6, 1, 30);
    stopFlag = false;
    running = true;
    keyCache.clear();
    resetState(span, speed);
    stateLog(`启动：span=${span}s speed=${speed}x`);
    (async () => {
      try {
        await runAll(p);
      } catch (e) {
        state.phase = 'error';
        state.message = String((e && e.message) || e).slice(0, 200);
        stateLog(`异常终止：${state.message}`);
      } finally {
        if (stopFlag && state.phase !== 'done' && state.phase !== 'error') {
          state.phase = 'stopped';
          state.message = `已停止：完成 ${state.doneVideos}/${state.videoTotal} 个视频，弹题 ${state.totalPopupAnswered} 道`;
        }
        if (state.phase === 'scanning' || state.phase === 'running') {
          state.phase = stopFlag ? 'stopped' : 'done';
        }
        if (!state.finishedAt) state.finishedAt = now();
        state.active = false;
        running = false;
        releasePagePause();
      }
    })();
    return { ok: true, started: true, state: snapshot() };
  }

  function stop() {
    if (!running) return { ok: true, stopped: false, state: snapshot() };
    stopFlag = true;
    state.message = '正在停止…';
    return { ok: true, stopped: true, state: snapshot() };
  }

  // ==================== 与 ISOLATED world（wisdom-app.js）同步桥 ====================
  const REQ_EVENT = '__zhs_wisdom_req__';
  const REQ_ATTR = 'data-zhs-wisdom-req';
  const RES_ATTR = 'data-zhs-wisdom-res';

  function execCmd(cmd, payload) {
    switch (cmd) {
      case 'ping':
        return { ok: true, page: isWisdomPage() };
      case 'getState':
        return snapshot();
      case 'start':
        return start(payload || {});
      case 'stop':
        return stop();
      default:
        return { ok: false, error: 'unknown_cmd' };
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
      result = execCmd(packet.cmd, packet.payload);
    } catch (e) {
      result = { ok: false, error: String((e && e.message) || e) };
    }
    try {
      if (host) host.setAttribute(RES_ATTR, JSON.stringify(result));
    } catch (e) {}
  });

  log('H5 学习页刷课模块已就绪');
})();
