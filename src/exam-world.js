/**
 * 智慧树「知识点练习」H5 自动作答（MAIN world，v0.8.3）。
 *
 * 适用页面：
 *   https://studentexamcomh5.zhihuishu.com/studentReviewTestOrExam/:examTestId/:examType/:examState/:recruitId/:name/...
 *     ?foAiRun=1&point=1&classId=...&pointId=...&paperId=...&examPaperId=...
 *   即学习页「知识点掌握度 → 去提升」进入的 AI 知识点练习页（非正式考试）。
 *
 * 思路：
 *   1. 复用页面自带的接口层 Vue.prototype.$api（优先）或加密函数 window.labc/yxyz 调同款接口；
 *   2. 拉取试卷（getExamSheetInfo）→ 逐题拉取题目（getExamQuestionInfo）；
 *   3. 正确答案来源优先级：
 *        ① getExamQuestionInfo 返回的 optionVos[].isCorrect / result（练习页实测为 null，不下发答案）；
 *        ② 本地答案题库（提交后从解析页 questions-paper-result-page 学到的正确答案）；
 *        ③ 知识点「测试题推荐」接口 mastery-statistics/get-test-question（含 optionVos[].isCorrect）；
 *        ④ 学习页「试卷结果」接口 questions-paper-result-page；
 *        ⑤ 仍拿不到则兜底选第一项（会记入「猜测」，保证整卷可提交）；
 *   4. 逐题 saveAnswer，最后 submit（courseType=8，携带 aiKnlowledgeId=pointId）；
 *   5. 提交后查询掌握度、从解析页学习正确答案存入本地题库，并在 examState=5/6 时跳回知识点提升页，
 *      与页面原生流程一致（下次练习遇到同题可直接答对）。
 *
 * 仅对 foAiRun=1 && point=1 的练习页生效，其它页面保持静默。
 */
(() => {
  'use strict';
  if (window.__ZHS_EXAM_WORLD__) return;
  window.__ZHS_EXAM_WORLD__ = true;

  const VERSION = '0.8.3';
  const TAG = '[ZHS-EXAM]';
  const API_EXAM = 'https://studentexamtest.zhihuishu.com/gateway/t/v1';
  const API_KG = 'https://kg-ai-run.zhihuishu.com/run/gateway/t/stu';
  const FILL_TYPES = [3, 4, 5, 6, 7, 8, 13, 15];
  // 该页面（studentReviewTestOrExam）提交后走 bjgongyepoint 的特殊课程（与页面源码一致）
  const SPECIAL_RECRUIT_IDS = ['1835979447547858944', '1858770242289930240'];

  const state = {
    v: VERSION,
    active: false,
    enabled: true,
    phase: 'idle', // idle | running | submitting | done | error | disabled | inactive | stopped
    message: '等待页面就绪…',
    examTestId: '',
    examPaperId: '',
    recruitId: '',
    pointId: '',
    classId: '',
    examName: '',
    examState: null,
    total: 0,
    processed: 0,
    answered: 0,
    known: 0,
    guessed: 0,
    saveFailed: 0,
    submitted: false,
    submitCode: null,
    mastery: null,
    masteryMax: null,
    learned: 0,
    logs: [],
    startedAt: 0,
    finishedAt: 0,
  };
  window.__ZHS_EXAM_STATE__ = state;

  let route = parseRoute();
  let running = false;
  let stopRequested = false;
  let startedTestId = '';
  const keyCache = { 3: { key: '', at: 0 }, 6: { key: '', at: 0 } };
  const resultPageCache = { at: 0, map: null, error: '' };
  let testQuestionIndex = null; // 知识点「测试题推荐」返回的题库索引（含答案）
  const BANK_KEY = 'zhs_exam_answer_bank_v1';

  // ==================== 诊断数据（用于排查答案字段） ====================
  // 记录接口原始返回，HUD「导出诊断」或控制台 __ZHS_EXAM_DUMP__() 可取出
  const debugData = {
    v: VERSION,
    collectedAt: 0,
    url: '',
    route: null,
    transport: '',
    apiKeys: [],
    userInfo: null,
    sheet: null,
    questions: [],
    resultPage: null,
    testQuestion: null,
    resultPageAfter: null,
    bankMisses: [],
    decisions: [],
    errors: [],
  };
  window.__ZHS_EXAM_DEBUG__ = debugData;

  function capValue(val, limit) {
    try {
      const s = JSON.stringify(val);
      if (s === undefined) return null;
      if (s.length <= limit) return JSON.parse(s);
      return { __truncated: true, __length: s.length, preview: s.slice(0, limit) };
    } catch (e) {
      return { __error: String((e && e.message) || e) };
    }
  }

  function buildDebugDump() {
    const dump = {
      v: VERSION,
      collectedAt: debugData.collectedAt || Date.now(),
      url: location.href,
      route: debugData.route || route,
      transport: debugData.transport,
      apiKeys: debugData.apiKeys,
      userInfo: debugData.userInfo,
      sheet: debugData.sheet,
      questions: debugData.questions,
      resultPage: debugData.resultPage,
      testQuestion: debugData.testQuestion,
      resultPageAfter: debugData.resultPageAfter,
      decisions: debugData.decisions,
      errors: debugData.errors,
      state: {
        active: state.active,
        phase: state.phase,
        examState: state.examState,
        total: state.total,
        answered: state.answered,
        known: state.known,
        guessed: state.guessed,
        learned: state.learned,
        submitted: state.submitted,
        mastery: state.mastery,
        message: state.message,
      },
      logs: state.logs.slice(-40),
    };
    try {
      window.__ZHS_EXAM_DEBUG__ = dump;
    } catch (e) {}
    return dump;
  }
  window.__ZHS_EXAM_DUMP__ = buildDebugDump;

  /** 把诊断 JSON 作为文件下载（文件名固定 zhs-exam-debug.json） */
  function downloadDebugFile(obj) {
    try {
      const text = JSON.stringify(obj);
      const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'zhs-exam-debug.json';
      a.style.display = 'none';
      (document.body || document.documentElement).appendChild(a);
      a.click();
      setTimeout(() => {
        try {
          a.remove();
        } catch (e) {}
        try {
          URL.revokeObjectURL(url);
        } catch (e) {}
      }, 2000);
      return true;
    } catch (e) {
      log('导出诊断文件失败：', String((e && e.message) || e));
      return false;
    }
  }

  /** 本次作答出现「猜测」或完全没抓到答案时，自动落一份诊断文件，方便排查答案字段 */
  function maybeAutoSaveDebug() {
    try {
      if (state.total > 0 && (state.guessed > 0 || state.known === 0)) {
        debugData.autoSaved = downloadDebugFile(buildDebugDump());
        if (debugData.autoSaved) log('未完全抓到答案，已自动导出诊断文件 zhs-exam-debug.json');
      }
    } catch (e) {}
  }

  // ==================== 基础工具 ====================

  function log(...args) {
    let text = '';
    try {
      text = args
        .map((a) => (typeof a === 'string' ? a : a instanceof Error ? a.message : JSON.stringify(a)))
        .join(' ');
    } catch (e) {
      text = String(args[0] || '');
    }
    try {
      console.log('%c' + TAG, 'color:#2563eb;font-weight:700', ...args);
    } catch (e) {}
    state.logs.push(`${new Date().toLocaleTimeString()} ${text}`.slice(0, 320));
    if (state.logs.length > 80) state.logs.shift();
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // 每题之间留一点随机间隔，避免请求过于密集触发风控（4003 校验页）
  function jitter(min, max) {
    const lo = min || 350;
    const hi = max || 750;
    return sleep(lo + Math.floor(Math.random() * Math.max(1, hi - lo)));
  }

  function snapshot() {
    return {
      v: state.v,
      active: state.active,
      enabled: state.enabled,
      phase: state.phase,
      message: state.message,
      examTestId: state.examTestId,
      examPaperId: state.examPaperId,
      recruitId: state.recruitId,
      pointId: state.pointId,
      classId: state.classId,
      examName: state.examName,
      examState: state.examState,
      total: state.total,
      processed: state.processed,
      answered: state.answered,
      known: state.known,
      guessed: state.guessed,
      learned: state.learned,
      saveFailed: state.saveFailed,
      submitted: state.submitted,
      submitCode: state.submitCode,
      mastery: state.mastery,
      masteryMax: state.masteryMax,
      logs: state.logs.slice(-20),
      startedAt: state.startedAt,
      finishedAt: state.finishedAt,
    };
  }

  function decodeExamName(enc) {
    if (!enc) return '';
    try {
      const raw = String(enc).replace(/-/g, '+').replace(/_/g, '/');
      const pad = raw + '='.repeat((4 - (raw.length % 4)) % 4);
      const val = JSON.parse(decodeURIComponent(atob(pad)));
      return typeof val === 'string' ? val : String(val == null ? '' : val);
    } catch (e) {
      try {
        return decodeURIComponent(atob(enc));
      } catch (e2) {}
      return '';
    }
  }

  function parseRoute() {
    const path = location.pathname || '';
    const m = path.match(
      /\/studentReviewTestOrExam\/([^/]+)\/([^/]+)\/([^/]+)\/([^/]+)\/([^/]+)\/([^/]+)\/([^/]+)\/([^/]+)\/([^/]+)\/([^/]+)/i
    );
    const q = new URLSearchParams(location.search || '');
    const r = {
      isExamPage: /\/studentReviewTestOrExam\//i.test(path),
      examTestId: m ? m[1] : '',
      examType: m ? m[2] : '',
      examState: m ? m[3] : '',
      recruitId: m ? m[4] : '',
      nameEnc: m ? m[5] : '',
      isExamsflag: m ? m[6] : '',
      withoutQFlag: m ? m[7] : '',
      isLookAnswer: m ? m[8] : '',
      isAllowCopy: m ? m[9] : '',
      activeName: m ? m[10] : '',
      mapUid: q.get('mapUid') || '',
      foAiRun: q.get('foAiRun') || '',
      point: q.get('point') || '',
      classId: q.get('classId') || '',
      pointId: q.get('pointId') || '',
      paperId: q.get('paperId') || '',
      examPaperId: q.get('examPaperId') || q.get('paperId') || '',
      reviewQ: q.get('reviewQ') || '',
      seedTaskId: q.get('seedTaskId') || '',
      taskId: q.get('taskId') || '',
      autoBack: q.get('autoBack') || '',
      isSpecial: q.get('isSpecial') || '',
    };
    r.examName = decodeExamName(r.nameEnc);
    return r;
  }

  function isTargetRoute(r) {
    return Boolean(r && r.isExamPage && r.examTestId && r.foAiRun === '1' && r.point === '1');
  }

  function getMapUid() {
    let v = '';
    try {
      v = sessionStorage.getItem('mapUid') || '';
    } catch (e) {}
    if (!v) v = route.mapUid || '';
    if (!v) {
      try {
        v = localStorage.getItem('mapUid') || '';
      } catch (e) {}
    }
    return v;
  }

  function getCookie(name) {
    try {
      const re = new RegExp('(?:^|;\\s*)' + name + '=([^;]*)');
      const m = document.cookie.match(re);
      return m ? m[1] : '';
    } catch (e) {
      return '';
    }
  }

  function getUuid() {
    try {
      const raw = getCookie('CASLOGC');
      if (!raw) return '';
      const j = JSON.parse(decodeURIComponent(raw));
      return (j && j.uuid) || '';
    } catch (e) {
      return '';
    }
  }

  function briefResp(r) {
    if (!r) return 'no_response';
    const j = r.json;
    if (j && typeof j === 'object') {
      const code = j.code !== undefined ? j.code : j.status;
      const msg = j.message || j.msg || '';
      return `${code !== undefined ? code : '?'}${msg ? ' ' + String(msg).slice(0, 80) : ''}`;
    }
    return `http ${r.httpStatus || '?'} ${String(r.text || '').slice(0, 80)}`.trim();
  }

  // ==================== 页面自带接口层 $api（参考 1-答题助手.js 取页面内部函数的思路） ====================
  // H5 在 app 入口把接口对象挂到了 Vue.prototype.$api 上（getExamTestUserInfo / getExamSheetInfo /
  // getExamQuestionInfo / saveAnswer / submitAI / questionsPaperMidPage），其内部 axios 已带加密与请求头。
  // 优先走它可完全绕开 window.labc / window.yxyz 是否存在的依赖；找不到时再回退到直连加密。
  const API_METHODS = {
    '/exam/user/getExamTestUserInfo': 'getExamTestUserInfo',
    '/exam/user/getExamSheetInfo': 'getExamSheetInfo',
    '/question/getExamQuestionInfo': 'getExamQuestionInfo',
    '/answer/saveAnswer': 'saveAnswer',
    '/exam/user/updateUserUsedTime': 'updateUserUsedTime',
    '/exam/questions-paper-mid-page': 'questionsPaperMidPage',
  };
  let apiCache = null;
  let apiCacheAt = 0;
  let apiCacheTtl = 1000;

  function findPageApi() {
    if (apiCache && Date.now() - apiCacheAt < apiCacheTtl) return apiCache;
    let found = null;
    try {
      const start = document.body || document.documentElement;
      const stack = start ? [start] : [];
      let guard = 0;
      while (stack.length && guard++ < 6000 && !found) {
        const el = stack.pop();
        if (!el) continue;
        const vm = el.__vue__;
        if (vm && vm.$api && typeof vm.$api === 'object') {
          found = vm.$api;
          break;
        }
        if (el.children && el.children.length) {
          for (let i = 0; i < el.children.length; i++) stack.push(el.children[i]);
        }
      }
    } catch (e) {}
    if (found) {
      const first = found.getExamTestUserInfo ? 'getExamTestUserInfo' : Object.keys(found)[0];
      apiCache = first ? found : null;
      apiCacheTtl = 5000;
    } else {
      apiCache = null;
      apiCacheTtl = 1000;
    }
    apiCacheAt = Date.now();
    return apiCache;
  }

  function hasCrypto() {
    return typeof window.labc === 'function' && typeof window.yxyz === 'function';
  }

  function isTransportReady() {
    if (hasCrypto()) return true;
    const api = findPageApi();
    return !!(api && typeof api.getExamTestUserInfo === 'function');
  }

  /** 通过页面 $api 调用；不可用时返回 null，调用方回退直连加密 */
  async function apiCall(path, arg) {
    const api = findPageApi();
    if (!api) return null;
    let name = API_METHODS[path];
    if (path === '/exam/user/submit') {
      name = typeof api.submitAI === 'function' ? 'submitAI' : typeof api.submit === 'function' ? 'submit' : '';
    }
    if (!name || typeof api[name] !== 'function') return null;
    try {
      const json = await api[name](arg);
      return { httpStatus: 200, json, text: '', via: 'api' };
    } catch (e) {
      log('$api 调用失败，改走直连：', path, String((e && (e.message || e.msg)) || e).slice(0, 120));
      return null;
    }
  }

  // ==================== 加密请求 ====================

  async function getKey(kind, force) {
    const slot = keyCache[kind] || (keyCache[kind] = { key: '', at: 0 });
    if (!force && slot.key && Date.now() - slot.at < 60000) return slot.key;
    if (typeof window.labc !== 'function') throw new Error('缺少加密函数 window.labc');
    const key = await window.labc(kind);
    if (!key) throw new Error(`获取加密 key(${kind}) 失败`);
    slot.key = key;
    slot.at = Date.now();
    return key;
  }

  async function examGet(path, params) {
    const viaApi = await apiCall(path, Object.assign({}, params || {}));
    if (viaApi) return viaApi;
    const url = API_EXAM + path;
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (typeof window.yxyz !== 'function') throw new Error('缺少加密函数 window.yxyz');
        const key = await getKey(3, attempt > 0);
        const secretStr = window.yxyz(Object.assign({}, params || {}), key);
        const resp = await fetch(`${url}?secretStr=${encodeURIComponent(secretStr)}&date=${Date.now()}`, {
          method: 'GET',
          credentials: 'include',
          headers: { Accept: 'application/json, text/plain, */*' },
        });
        const text = await resp.text();
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch (e) {}
        const r = { httpStatus: resp.status, json, text: text.slice(0, 200) };
        if (attempt === 0 && (resp.status === 401 || resp.status === 403)) {
          lastErr = new Error(`http ${resp.status}`);
          continue;
        }
        return r;
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error('request failed');
  }

  /**
   * 与页面一致：POST 到 studentexamtest 时，请求体为
   *   application/x-www-form-urlencoded 的 "secretStr=...&date=..."
   * 若服务端不识别表单（无 JSON 响应），自动退回 JSON 体重试一次。
   */
  async function examPost(path, data) {
    const viaApi = await apiCall(path, Object.assign({}, data || {}));
    if (viaApi) return viaApi;
    const url = API_EXAM + path;
    let lastErr = null;
    let useJson = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      let nextJson = useJson;
      try {
        if (typeof window.yxyz !== 'function') throw new Error('缺少加密函数 window.yxyz');
        const key = await getKey(3, attempt > 0);
        const secretStr = window.yxyz(Object.assign({}, data || {}), key);
        const now = Date.now();
        let headers;
        let body;
        if (useJson) {
          headers = { 'Content-Type': 'application/json;charset=UTF-8' };
          body = JSON.stringify({ secretStr, date: now });
        } else {
          headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
          body = `secretStr=${encodeURIComponent(secretStr)}&date=${now}`;
        }
        const resp = await fetch(url, {
          method: 'POST',
          credentials: 'include',
          headers,
          body,
        });
        const text = await resp.text();
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch (e) {}
        const r = { httpStatus: resp.status, json, text: text.slice(0, 200) };
        if (resp.status === 401 || resp.status === 403) {
          lastErr = new Error(`http ${resp.status}`);
          continue;
        }
        if (!json && !useJson && attempt < 2) {
          nextJson = true;
          lastErr = new Error('表单请求无 JSON 响应，改用 JSON 重试');
          continue;
        }
        return r;
      } catch (e) {
        lastErr = e;
      } finally {
        useJson = nextJson;
      }
    }
    throw lastErr || new Error('request failed');
  }

  /**
   * kg-ai-run 接口（H5 页面同款，用于 questions-paper-mid-page / 结果页 / 掌握度）：
   *   key 6，JSON body {secretStr, date}，不带 XQJZXHIZ（H5 的 axios 实例即如此）
   */
  async function kgPost(path, data, keyKind) {
    const viaApi = await apiCall(path, Object.assign({}, data || {}));
    if (viaApi) return viaApi;
    const kind = keyKind || 6;
    const url = API_KG + path;
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (typeof window.yxyz !== 'function') throw new Error('缺少加密函数 window.yxyz');
        const key = await getKey(kind, attempt > 0);
        const body = JSON.stringify({
          secretStr: window.yxyz(Object.assign({}, data || {}), key),
          date: Date.now(),
        });
        const resp = await fetch(url, {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json;charset=UTF-8',
            Accept: 'application/json, text/plain, */*',
          },
          body,
        });
        const text = await resp.text();
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch (e) {}
        const r = { httpStatus: resp.status, json, text: text.slice(0, 200) };
        if (attempt === 0 && (resp.status === 401 || resp.status === 403)) {
          lastErr = new Error(`http ${resp.status}`);
          continue;
        }
        return r;
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error('request failed');
  }

  function respCode(r) {
    if (!r || !r.json) return undefined;
    return r.json.code !== undefined ? r.json.code : r.json.status;
  }

  function codeIsOk(code, allow2017) {
    const c = Number(code);
    if (c === 0 || c === 200) return true;
    if (allow2017 && c === 2017) return true;
    return false;
  }

  // ==================== 题目 / 答案解析 ====================

  const CORRECT_KEYS = ['isCorrect', 'correct', 'isRight', 'right', 'isAnswer', 'isTrue', 'rightFlag'];

  function truthyFlag(v) {
    return v === 1 || v === '1' || v === true || v === 'true' || v === 'Y' || v === 'y';
  }

  function optionList(q) {
    if (!q || typeof q !== 'object') return [];
    const arr = q.optionVos || q.optionDtos || q.options || q.optionList;
    return Array.isArray(arr) ? arr.slice() : [];
  }

  function optionId(o, idx) {
    if (!o || typeof o !== 'object') return String(idx + 1);
    const id = o.id !== undefined ? o.id : o.optionId !== undefined ? o.optionId : o.key;
    return id === undefined || id === null ? String(idx + 1) : String(id);
  }

  // 页面按 optionVos 数组原始顺序对应 A/B/C…（topicSelect(index+1)），因此这里保持原顺序不重排
  function sortOptions(opts) {
    return Array.isArray(opts) ? opts.slice() : [];
  }

  function stripHtml(s) {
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

  function mapLettersToIds(text, opts, type) {
    const s = String(text == null ? '' : text).trim();
    if (!s) return '';
    const sorted = sortOptions(opts);
    const byId = sorted.find((o) => optionId(o) === s);
    if (byId) return optionId(byId);

    let letters = [];
    if (/^[A-Za-z](?:\s*[#@,，、|/]?\s*[A-Za-z])*$/.test(s)) {
      letters = s.replace(/[^A-Za-z]/g, '').toUpperCase().split('');
    } else {
      const m = s.match(/(?:正确|参考)?答案\s*[是为:：]?\s*([A-Za-z](?:\s*[、,，]?\s*[A-Za-z])*)/);
      if (m) letters = m[1].replace(/[^A-Za-z]/g, '').toUpperCase().split('');
    }
    if (!letters.length) {
      const clean = s.replace(/\s+/g, '');
      const hit = sorted.find((o) => {
        const c = stripHtml(o && (o.content !== undefined ? o.content : o.text)).replace(/\s+/g, '');
        return c && (clean === c || clean.includes(c) || c.includes(clean));
      });
      if (hit) return optionId(hit);
      return '';
    }
    const ids = [];
    for (const ch of letters) {
      const idx = ch.charCodeAt(0) - 65;
      if (idx >= 0 && idx < sorted.length) ids.push(optionId(sorted[idx]));
    }
    if (!ids.length) return '';
    const uniq = Array.from(new Set(ids));
    if (Number(type) === 2) return uniq.join('#@#');
    return uniq[0];
  }

  function extractFillAnswer(q) {
    const raw =
      q.result !== undefined && q.result !== null
        ? q.result
        : q.answer !== undefined && q.answer !== null
          ? q.answer
          : q.correctAnswer !== undefined
            ? q.correctAnswer
            : q.rightAnswer;
    if (raw === undefined || raw === null || String(raw).trim() === '') return '';
    const parts = String(raw)
      .split('#@#')
      .map((x) => stripHtml(x))
      .filter((x) => x !== '');
    return parts.join('#@#');
  }

  /**
   * 从题目对象（getExamQuestionInfo 的 data 或结果页的题目对象）推导答案。
   * @returns {{answer:string, source:string}|null}
   */
  function answerFromQuestionData(q) {
    if (!q || typeof q !== 'object') return null;
    const type = Number(q.questionType);
    const opts = optionList(q);

    // 填空题 / 主观题：优先取标准答案文本
    if (FILL_TYPES.includes(type)) {
      const fill = extractFillAnswer(q);
      if (fill) return { answer: fill, source: 'result' };
    }

    if (opts.length) {
      const sorted = sortOptions(opts);
      const marked = sorted.filter((o) => CORRECT_KEYS.some((k) => truthyFlag(o && o[k])));
      if (marked.length) {
        if (FILL_TYPES.includes(type)) {
          // 填空题：选项本身是各个空的正确答案，按 #@# 连接
          const txt = marked
            .map((o) => stripHtml(o.content !== undefined ? o.content : o.text))
            .filter((x) => x !== '')
            .join('#@#');
          if (txt) return { answer: txt, source: 'optionFlag' };
        }
        if (type === 2) {
          return { answer: marked.map((o) => optionId(o)).join('#@#'), source: 'optionFlag' };
        }
        return { answer: optionId(marked[0]), source: 'optionFlag' };
      }
    }

    // 标准答案字段（字母 / 文本 / 选项 id）
    const candidates = [q.result, q.answer, q.correctAnswer, q.rightAnswer, q.standardAnswer];
    for (const c of candidates) {
      if (c === undefined || c === null || String(c).trim() === '') continue;
      const txt = stripHtml(c);
      if (!txt) continue;
      if (opts.length) {
        const mapped = mapLettersToIds(txt, opts, type);
        if (mapped) return { answer: mapped, source: 'result' };
      } else if (!FILL_TYPES.includes(type)) {
        // 非填空又无选项：直接把文本当作答案
        return { answer: txt, source: 'result' };
      }
    }

    // 解析文本里找“答案：A”（H5 详情字段为 analysisVo，结果页字段为 analysisDto）
    const analysis =
      (q.analysisVo && (q.analysisVo.analyze || q.analysisVo.content)) ||
      (q.analysisDto && (q.analysisDto.analyze || q.analysisDto.content)) ||
      '';
    if (analysis && opts.length) {
      const txt = stripHtml(analysis);
      const m = txt.match(/(?:正确答案|参考答案|答案)\s*[:：]?\s*([A-Za-z](?:\s*[、,，]?\s*[A-Za-z])*)/);
      if (m) {
        const mapped = mapLettersToIds(m[1], opts, type);
        if (mapped) return { answer: mapped, source: 'analysis' };
      }
    }
    return null;
  }

  function guessAnswer(detail) {
    const type = Number(detail && detail.questionType);
    const opts = sortOptions(optionList(detail));
    if (opts.length) {
      if (FILL_TYPES.includes(type)) {
        const c = stripHtml(opts[0].content !== undefined ? opts[0].content : opts[0].text);
        if (c) return { answer: c, source: 'guess' };
      }
      if (type === 2) {
        return { answer: optionId(opts[0]), source: 'guess' };
      }
      return { answer: optionId(opts[0]), source: 'guess' };
    }
    return { answer: '略', source: 'guess' };
  }

  // ==================== 试卷结果页接口（答案兜底来源） ====================

  async function fetchResultMap(force) {
    if (!force) {
      if (resultPageCache.map && Date.now() - resultPageCache.at < 5 * 60 * 1000) return resultPageCache.map;
      if (resultPageCache.error && Date.now() - resultPageCache.at < 30 * 1000) return null;
    }
    try {
      const payload = {
        userAnswerVo: 0,
        examPaperId: route.examPaperId,
        knowledgeId: route.pointId,
        examTestId: route.examTestId,
        scMapId: route.recruitId,
        uuid: getUuid(),
        date: Date.now(),
      };
      const r = await kgPost('/exam/questions-paper-result-page', payload);
      const j = r.json;
      const code = respCode(r);
      if (!j || Number(code) !== 200 || !j.data) {
        resultPageCache.at = Date.now();
        resultPageCache.map = null;
        resultPageCache.error = briefResp(r);
        debugData.resultPage = {
          ok: false,
          code: code,
          transport: (r && r.via) || debugData.transport,
          resp: capValue((r && r.json) || { httpStatus: r && r.httpStatus, text: r && r.text }, 8000),
        };
        log('试卷结果接口暂不可用：', resultPageCache.error);
        return null;
      }
      const list = j.data.aiExamQuestionInfo || j.data.questionList || j.data.questionVos || [];
      const map = new Map();
      const add = (item) => {
        if (!item || typeof item !== 'object') return;
        const keys = [item.id, item.questionId, item.questionSheetId]
          .filter((v) => v !== undefined && v !== null && v !== '')
          .map(String);
        for (const k of keys) {
          if (!map.has(k)) map.set(k, item);
        }
        const children = item.childQuestionDtos || item.childQuestionVos || [];
        if (Array.isArray(children)) children.forEach(add);
      };
      if (Array.isArray(list)) list.forEach(add);
      resultPageCache.at = Date.now();
      resultPageCache.map = map;
      resultPageCache.error = '';
      debugData.resultPage = {
        ok: true,
        code: code,
        count: map.size,
        resp: capValue(j, 45000),
      };
      log('试卷结果接口已返回题目数据：', map.size);
      return map;
    } catch (e) {
      resultPageCache.at = Date.now();
      resultPageCache.map = null;
      resultPageCache.error = String((e && e.message) || e);
      debugData.resultPage = { ok: false, code: null, error: resultPageCache.error };
      if (debugData.errors.length < 20) debugData.errors.push('resultPage: ' + resultPageCache.error);
      log('试卷结果接口请求失败：', resultPageCache.error);
      return null;
    }
  }

  // ==================== 本地答案题库 + 测试题推荐（拿到真正正确答案） ====================
  // 背景（实测）：练习页 getExamQuestionInfo 返回的 result / analysisVo / optionVos[].isCorrect
  // 全为 null，即作答阶段接口不下发答案；但：
  //   1) 提交后，学习页「查看解析」所用 questions-paper-result-page 会返回 optionDtos[].isCorrect；
  //   2) 知识点页「测试题推荐」接口 mastery-statistics/get-test-question 返回的 questionList 含
  //      optionVos[].isCorrect（页面直接用它渲染参考答案）。
  // 因此把两处能拿到的正确答案写入 localStorage 题库（按 questionId 与题干 hash 索引），
  // 下次练习遇到同题直接答对；测试题推荐若已包含本次题目则当次即可答对。

  function hashText(s) {
    const t = String(s == null ? '' : stripHtml(s))
      .replace(/\s+/g, '')
      .toLowerCase();
    let h = 5381;
    for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) >>> 0;
    return t ? 'h' + h.toString(36) : '';
  }

  function emptyBank() {
    return { v: 1, ids: {}, hashes: {} };
  }

  function loadBank() {
    try {
      const raw = localStorage.getItem(BANK_KEY);
      const j = raw ? JSON.parse(raw) : null;
      if (j && typeof j === 'object' && j.ids && j.hashes) return j;
    } catch (e) {}
    return emptyBank();
  }

  function pruneBankMap(map, max) {
    try {
      const keys = Object.keys(map);
      if (keys.length <= max) return;
      keys.sort((a, b) => ((map[a] && map[a].ts) || 0) - ((map[b] && map[b].ts) || 0));
      keys.slice(0, keys.length - max).forEach((k) => delete map[k]);
    } catch (e) {}
  }

  function saveBank(bank) {
    try {
      pruneBankMap(bank.ids, 3000);
      pruneBankMap(bank.hashes, 3000);
      localStorage.setItem(BANK_KEY, JSON.stringify(bank));
    } catch (e) {}
  }

  /** 从带答案的题目对象（结果页 / 测试题推荐）提取与选项无关的标准答案 */
  function extractCanonical(q) {
    if (!q || typeof q !== 'object') return null;
    const type = Number(q.questionType);
    const opts = optionList(q).slice().sort((a, b) => Number(a.sort || 0) - Number(b.sort || 0));
    const marked = opts
      .map((o, i) => ({ o, i }))
      .filter((x) => CORRECT_KEYS.some((k) => truthyFlag(x.o && x.o[k])));
    if (FILL_TYPES.includes(type)) {
      const fromField = extractFillAnswer(q);
      if (fromField) return { type, letters: '', text: fromField, ids: '' };
      const txt = marked
        .map((x) => stripHtml(x.o.content !== undefined ? x.o.content : x.o.text))
        .filter((x) => x !== '')
        .join('#@#');
      return txt ? { type, letters: '', text: txt, ids: '' } : null;
    }
    if (marked.length) {
      const letters = marked.map((x) => String.fromCharCode(65 + x.i)).join('');
      const ids = marked.map((x) => optionId(x.o, x.i));
      return { type, letters, text: '', ids: type === 2 ? ids.join('#@#') : ids[0] };
    }
    const ans = answerFromQuestionData(q);
    if (ans && ans.answer) return { type, letters: '', text: String(ans.answer), ids: String(ans.answer) };
    return null;
  }

  /** 把带答案的题目列表学习进本地题库，返回学习条数 */
  function learnItemsToBank(list) {
    if (!Array.isArray(list) || !list.length) return 0;
    let n = 0;
    try {
      const bank = loadBank();
      const add = (item) => {
        if (!item || typeof item !== 'object') return;
        const canon = extractCanonical(item);
        if (canon) {
          const rec = Object.assign({ ts: Date.now() }, canon);
          const qid = item.id !== undefined ? item.id : item.questionId;
          if (qid !== undefined && qid !== null && qid !== '') bank.ids[String(qid)] = rec;
          const h = hashText(item.content || item.questionContent || '');
          if (h) bank.hashes[h] = rec;
          n++;
        }
        const kids = item.childQuestionDtos || item.childQuestionVos || [];
        if (Array.isArray(kids)) kids.forEach(add);
      };
      list.forEach(add);
      if (n) saveBank(bank);
    } catch (e) {}
    return n;
  }

  function bankLookup(key, detail) {
    let bank;
    try {
      bank = loadBank();
    } catch (e) {
      return null;
    }
    const ids = [key, detail && detail.id, detail && detail.questionId]
      .filter((v) => v !== undefined && v !== null && v !== '')
      .map(String);
    let ent = null;
    for (const id of ids) {
      if (bank.ids[id]) {
        ent = bank.ids[id];
        break;
      }
    }
    if (!ent && detail) {
      const h = hashText(detail.content || '');
      if (h && bank.hashes[h]) ent = bank.hashes[h];
    }
    if (!ent) return null;
    const type = detail && detail.questionType !== undefined ? Number(detail.questionType) : Number(ent.type);
    const opts = detail ? optionList(detail) : [];
    if (FILL_TYPES.includes(type) || (!opts.length && ent.text && !ent.letters)) {
      if (ent.text) return { answer: ent.text, source: 'bank' };
    }
    if (ent.letters && opts.length) {
      const mapped = mapLettersToIds(ent.letters, opts, type);
      if (mapped) return { answer: mapped, source: 'bank' };
    }
    if (ent.ids) return { answer: String(ent.ids), source: 'bank' };
    if (ent.text) return { answer: ent.text, source: 'bank' };
    return null;
  }

  function indexQuestionList(list) {
    const byId = new Map();
    const byHash = new Map();
    const add = (item) => {
      if (!item || typeof item !== 'object') return;
      const ids = [item.id, item.questionId]
        .filter((v) => v !== undefined && v !== null && v !== '')
        .map(String);
      ids.forEach((id) => {
        if (!byId.has(id)) byId.set(id, item);
      });
      const h = hashText(item.content || item.questionContent || '');
      if (h && !byHash.has(h)) byHash.set(h, item);
      const kids = item.childQuestionDtos || item.childQuestionVos || [];
      if (Array.isArray(kids)) kids.forEach(add);
    };
    if (Array.isArray(list)) list.forEach(add);
    return { byId, byHash, count: list && list.length };
  }

  function indexLookup(index, key, detail) {
    if (!index) return null;
    const ids = [key, detail && detail.id, detail && detail.questionId]
      .filter((v) => v !== undefined && v !== null && v !== '')
      .map(String);
    let ent = null;
    for (const id of ids) {
      if (index.byId.has(id)) {
        ent = index.byId.get(id);
        break;
      }
    }
    if (!ent && detail) {
      const h = hashText(detail.content || '');
      if (h && index.byHash.has(h)) ent = index.byHash.get(h);
    }
    return ent;
  }

  /** 用带答案的题目对象算出当前题目应填的 answer（选项 id / #@# / 文本） */
  function answerFromEntryItem(entry, detail) {
    if (!entry) return null;
    const et = Number(entry.questionType);
    const dt = detail && detail.questionType !== undefined ? Number(detail.questionType) : et;
    const eOpts = optionList(entry)
      .slice()
      .sort((a, b) => Number(a.sort || 0) - Number(b.sort || 0));
    const dOpts = detail ? optionList(detail) : [];
    const eMarked = eOpts
      .map((o, i) => ({ o, i }))
      .filter((x) => CORRECT_KEYS.some((k) => truthyFlag(x.o && x.o[k])));
    const dMarked = dOpts.filter((o) => CORRECT_KEYS.some((k) => truthyFlag(o && o[k])));

    const fillText =
      extractFillAnswer(entry) ||
      (eMarked.length
        ? eMarked
            .map((x) => stripHtml(x.o.content !== undefined ? x.o.content : x.o.text))
            .filter((x) => x !== '')
            .join('#@#')
        : '');
    if (FILL_TYPES.includes(dt) || FILL_TYPES.includes(et)) {
      if (fillText) return { answer: fillText, source: 'fill' };
      if (dMarked.length) {
        const t = dMarked
          .map((o) => stripHtml(o.content !== undefined ? o.content : o.text))
          .filter((x) => x !== '')
          .join('#@#');
        if (t) return { answer: t, source: 'flag' };
      }
    }
    if (eMarked.length) {
      const letters = eMarked.map((x) => String.fromCharCode(65 + x.i)).join('');
      if (dOpts.length) {
        const mapped = mapLettersToIds(letters, dOpts, dt);
        if (mapped) return { answer: mapped, source: 'flag' };
      }
      if (!FILL_TYPES.includes(dt)) {
        const ids = eMarked.map((x) => optionId(x.o, x.i));
        return { answer: dt === 2 ? ids.join('#@#') : ids[0], source: 'flag' };
      }
    }
    if (dMarked.length) {
      if (FILL_TYPES.includes(dt)) {
        const t = dMarked
          .map((o) => stripHtml(o.content !== undefined ? o.content : o.text))
          .filter((x) => x !== '')
          .join('#@#');
        if (t) return { answer: t, source: 'flag' };
      } else if (dt === 2) {
        return { answer: dMarked.map((o) => optionId(o)).join('#@#'), source: 'flag' };
      } else {
        return { answer: optionId(dMarked[0]), source: 'flag' };
      }
    }
    const plain = answerFromQuestionData(entry);
    if (plain && plain.answer) return { answer: plain.answer, source: plain.source };
    return null;
  }

  /** 预取知识点「测试题推荐」：返回的题库含 optionVos[].isCorrect，可能直接命中本次题目 */
  async function prefetchTestQuestion() {
    const paths = ['/mastery-statistics/get-test-question', '/mastery-statistics/bd/get-test-question'];
    for (const p of paths) {
      try {
        const r = await kgPost(p, {
          classId: route.classId,
          courseId: route.recruitId,
          knowledgeId: route.pointId,
          examTestId: route.examTestId,
          dateFormate: Date.now(),
        });
        const j = r && r.json;
        const code = respCode(r);
        const data = j && j.data;
        const list =
          data && (Array.isArray(data.questionList) ? data.questionList : Array.isArray(data.questionVos) ? data.questionVos : Array.isArray(data.list) ? data.list : null);
        const rec = {
          path: p,
          ok: Number(code) === 200 && !!(list && list.length),
          code: code,
          count: list ? list.length : 0,
          resp: capValue(j || { httpStatus: r && r.httpStatus, text: r && r.text }, 45000),
        };
        if (!debugData.testQuestion || (!debugData.testQuestion.ok && rec.ok)) debugData.testQuestion = rec;
        if (rec.ok) {
          testQuestionIndex = indexQuestionList(list);
          const learned = learnItemsToBank(list);
          if (learned) state.learned = Math.max(state.learned, learned);
          log(`测试题推荐：${list.length} 题（含答案标志，已记入题库 ${learned} 题）`);
          return;
        }
        log('测试题推荐接口未返回题目：', p, code);
      } catch (e) {
        if (!debugData.testQuestion) debugData.testQuestion = { path: p, ok: false, error: String((e && e.message) || e) };
        log('测试题推荐接口异常：', String((e && e.message) || e).slice(0, 120));
      }
    }
  }

  /** 提交后再次请求试卷结果页：此时试卷已完成，通常可返回 optionDtos[].isCorrect，学习进本地题库 */
  async function learnFromResultPageAfterSubmit() {
    try {
      const payload = {
        userAnswerVo: 0,
        examPaperId: route.examPaperId,
        knowledgeId: route.pointId,
        examTestId: route.examTestId,
        scMapId: route.recruitId,
        uuid: getUuid(),
        date: Date.now(),
      };
      const r = await kgPost('/exam/questions-paper-result-page', payload);
      const j = r && r.json;
      const code = respCode(r);
      const data = j && j.data;
      const list =
        data && (Array.isArray(data.aiExamQuestionInfo) ? data.aiExamQuestionInfo : Array.isArray(data.questionList) ? data.questionList : Array.isArray(data.questionVos) ? data.questionVos : null);
      const ok = Number(code) === 200 && Array.isArray(list);
      debugData.resultPageAfter = {
        ok: ok,
        code: code,
        count: list ? list.length : 0,
        resp: capValue(j || { httpStatus: r && r.httpStatus, text: r && r.text }, 45000),
      };
      if (ok && list.length) {
        const learned = learnItemsToBank(list);
        if (learned) state.learned = Math.max(state.learned, learned);
        log(`提交后解析页可用：${list.length} 题，已记住正确答案 ${learned} 题（下次遇到同题可直接答对）`);
      } else {
        log('提交后解析页仍不可用：', code, briefResp(r));
      }
    } catch (e) {
      debugData.resultPageAfter = { ok: false, error: String((e && e.message) || e) };
      log('提交后解析页请求异常：', String((e && e.message) || e).slice(0, 120));
    }
  }

  async function resolveAnswerWithFallback(detail, key, parentDetail) {
    const tagType = (a, q) => {
      if (a && a.type === undefined) a.type = q && q.questionType !== undefined ? q.questionType : '';
      return a;
    };
    let ans = answerFromQuestionData(detail);
    if (ans && ans.answer) return tagType(ans, detail);

    // 本地题库（历次提交后从解析页学到）
    ans = bankLookup(key, detail);
    if (ans && ans.answer) return tagType(ans, detail);

    // 知识点「测试题推荐」题库（含 isCorrect）
    const idxEntry = indexLookup(testQuestionIndex, key, detail);
    if (idxEntry) {
      ans = answerFromEntryItem(idxEntry, detail);
      if (ans && ans.answer) {
        ans.source = 'testQuestion:' + ans.source;
        return tagType(ans, detail);
      }
    }

    // 学习页「试卷结果」接口（作答中一般 500，提交后才可用）
    const rm = await fetchResultMap(false);
    if (rm) {
      const entry = rm.get(String(key)) || (detail && detail.id !== undefined && rm.get(String(detail.id)));
      if (entry) {
        ans = answerFromQuestionData(entry);
        if (ans && ans.answer) {
          ans.source = 'resultPage:' + ans.source;
          return tagType(ans, entry);
        }
      }
    }
    // 组合题：用父题的解析里再找一次
    if (parentDetail && parentDetail !== detail) {
      ans = answerFromQuestionData(parentDetail);
      if (ans && ans.answer) {
        ans.source = 'parent:' + ans.source;
        return tagType(ans, parentDetail);
      }
    }
    if (debugData.bankMisses.length < 30) {
      debugData.bankMisses.push({
        key: String(key),
        type: detail && detail.questionType,
        content: stripHtml((detail && detail.content) || '').slice(0, 60),
      });
    }
    return tagType(guessAnswer(detail), detail);
  }

  // ==================== 试卷结构 ====================

  function normalizeSheet(sheetData) {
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
          sort: row.sort,
          score: row.score,
          answerState: row.answerState,
          partName: part.name || '',
        });      }
    }
    return out;
  }

  function isComboType(t) {
    const n = Number(t);
    return n === 9 || n === 10 || n === 11;
  }

  // 与页面 submitAI 成功后的跳转逻辑保持一致（studentReviewTestOrExam 页面）
  function buildPointUrl(r) {
    const name = encodeURIComponent(r.examName || '');
    const paperId = r.paperId || r.examPaperId || '';
    if (SPECIAL_RECRUIT_IDS.includes(String(r.recruitId))) {
      return `//smartcoursestudent.zhihuishu.com/bjgongyepoint/${r.recruitId}/${paperId}/${r.examTestId}/${r.pointId}/${r.classId}?nodeName=${name}`;
    }
    if (r.seedTaskId) {
      return `//ai-smart-course-student-pro.zhihuishu.com/levelStatistics/${r.recruitId}/${r.classId}/${r.taskId}/${r.seedTaskId}`;
    }
    return `//ai-smart-course-student-pro.zhihuishu.com/point/${r.recruitId}/${paperId}/${r.examTestId}/${r.pointId}/${r.classId}?nodeName=${name}`;
  }

  function buildMidPointUrl(r) {
    const name = encodeURIComponent(r.examName || '');
    const paperId = r.paperId || r.examPaperId || '';
    return `//ai-smart-course-student-pro.zhihuishu.com/point/${r.recruitId}/${paperId}/${r.examTestId}/${r.pointId}/${r.classId}?nodeName=${name}`;
  }

  function doneKey(r) {
    return `zhs_exam_auto_done:${r.examTestId}`;
  }

  // ==================== 自动作答主流程 ====================

  async function saveOne(questionId, ans) {
    const payload = {
      recruitId: route.recruitId,
      examTestId: route.examTestId,
      examPaperId: route.examPaperId,
      questionId: String(questionId),
      dataVos: null,
      answer: String(ans.answer),
    };
    const r = await examPost('/answer/saveAnswer', payload);
    const code = respCode(r);
    const ok = codeIsOk(code, false) && r.json && r.json.data;
    if (!ok) {
      state.saveFailed++;
      log(`保存答案失败 q=${questionId}：`, briefResp(r));
    }
    return ok;
  }

  async function runAuto(force) {
    route = parseRoute();
    state.active = isTargetRoute(route);
    state.examTestId = route.examTestId || '';
    state.examPaperId = route.examPaperId || '';
    state.recruitId = route.recruitId || '';
    state.pointId = route.pointId || '';
    state.classId = route.classId || '';
    state.examName = route.examName || '';

    if (!state.active) {
      state.phase = 'inactive';
      state.message = route.isExamPage ? '当前不是 AI 知识点练习页，未启用自动作答' : '非练习页';
      return snapshot();
    }
    if (!state.enabled) {
      state.phase = 'disabled';
      state.message = '自动作答已关闭';
      return snapshot();
    }
    if (running) return snapshot();
    if (startedTestId === route.examTestId && state.startedAt && !force) return snapshot();

    if (!force) {
      let doneFlag = '';
      try {
        doneFlag = sessionStorage.getItem(doneKey(route)) || '';
      } catch (e) {}
      if (doneFlag) {
        state.phase = 'done';
        state.submitted = true;
        state.message = '本次练习已自动提交过；如需重做请点击「重新执行」';
        return snapshot();
      }
    }

    running = true;
    stopRequested = false;
    startedTestId = route.examTestId;
    state.startedAt = Date.now();
    state.finishedAt = 0;
    state.phase = 'running';
    state.message = '正在准备自动作答…';
    state.total = 0;
    state.processed = 0;
    state.answered = 0;
    state.known = 0;
    state.guessed = 0;
    state.saveFailed = 0;
    state.submitted = false;
    state.submitCode = null;
    state.mastery = null;
    state.masteryMax = null;
    state.examState = null;
    state.learned = 0;
    testQuestionIndex = null;
    debugData.collectedAt = Date.now();
    debugData.route = Object.assign({}, route);
    debugData.transport = '';
    debugData.apiKeys = [];
    debugData.userInfo = null;
    debugData.sheet = null;
    debugData.questions = [];
    debugData.resultPage = null;
    debugData.testQuestion = null;
    debugData.resultPageAfter = null;
    debugData.bankMisses = [];
    debugData.decisions = [];
    debugData.errors = [];

    log('开始自动作答：', {
      examTestId: route.examTestId,
      examPaperId: route.examPaperId,
      recruitId: route.recruitId,
      pointId: route.pointId,
      classId: route.classId,
      name: route.examName,
    });

    try {
      // 1. 等页面接口 / 加密函数就绪（优先 Vue.$api，回退 base2 的 labc/yxyz）
      const t0 = Date.now();
      while (Date.now() - t0 < 20000) {
        if (isTransportReady()) break;
        await sleep(200);
      }
      if (!isTransportReady()) {
        throw new Error('页面接口与加密函数均未就绪（$api / window.labc / window.yxyz）');
      }
      log('传输通道：', findPageApi() ? '页面 $api（Vue.prototype.$api）' : '直连加密（labc/yxyz）');
      try {
        const pApi = findPageApi();
        debugData.transport = pApi ? 'api' : 'crypto';
        debugData.apiKeys = pApi ? Object.keys(pApi) : [];
      } catch (e) {}

      // 2. 校验练习状态
      const infoResp = await examGet('/exam/user/getExamTestUserInfo', {
        examTestId: route.examTestId,
        examPaperId: route.examPaperId,
      });
      const infoCode = respCode(infoResp);
      if (!codeIsOk(infoCode, false)) {
        log('getExamTestUserInfo 失败：', briefResp(infoResp));
        throw new Error('获取练习信息失败：' + briefResp(infoResp));
      }
      const baseInfor = (infoResp.json && infoResp.json.data) || {};
      debugData.userInfo = capValue(infoResp.json, 6000);
      // 页面后续接口的 examPaperId 以 baseInfor 为准
      if (baseInfor.examPaperId) {
        route.examPaperId = String(baseInfor.examPaperId);
        state.examPaperId = route.examPaperId;
      }
      if (!route.examTestId && baseInfor.examTestId) route.examTestId = String(baseInfor.examTestId);
      const examStateNum = Number(baseInfor.examState);
      state.examState = isNaN(examStateNum) ? baseInfor.examState : examStateNum;
      log('练习状态 examState =', state.examState);
      if (state.examState && ![2, 3, 6, 7].includes(Number(state.examState))) {
        state.phase = 'done';
        state.message = `当前练习状态为 ${state.examState}，无需自动作答`;
        try {
          sessionStorage.setItem(doneKey(route), String(Date.now()));
        } catch (e) {}
        return snapshot();
      }

      // 3. 拉取试卷结构
      const sheetResp = await examGet('/exam/user/getExamSheetInfo', {
        examTestId: route.examTestId,
        examPaperId: route.examPaperId,
      });
      const sheetCode = respCode(sheetResp);
      if (!codeIsOk(sheetCode, false) || !sheetResp.json || !sheetResp.json.data) {
        log('getExamSheetInfo 失败：', briefResp(sheetResp));
        throw new Error('获取试卷结构失败：' + briefResp(sheetResp));
      }
      const sheet = sheetResp.json.data;
      debugData.sheet = capValue(sheet, 30000);
      const rows = normalizeSheet(sheet);
      if (!rows.length) throw new Error('试卷没有可作答的题目');
      state.total = rows.length;
      log('试卷题目数：', rows.length);

      // 3.5 先找正确答案：预取知识点「测试题推荐」（含 isCorrect），连同本地题库一起供作答使用
      state.message = '正在获取参考答案…';
      await prefetchTestQuestion();

      // 4. 逐行取答案并保存（与页面 initQusInfor / saveAnswer 的取值方式保持一致）
      const detailCache = new Map();
      let allRowsSaved = true;
      const tally = (qid, ans, ok) => {
        if (debugData.decisions.length < 80) {
          debugData.decisions.push({
            qid: String(qid),
            type: ans && ans.type !== undefined ? ans.type : undefined,
            source: (ans && ans.source) || '',
            answer: ans && ans.answer !== undefined ? String(ans.answer).slice(0, 120) : '',
            saved: !!ok,
          });
        }
        if (!ok) return;
        if (ans && ans.source === 'guess') state.guessed++;
        else state.known++;
      };

      for (let i = 0; i < rows.length; i++) {
        if (stopRequested) {
          state.phase = 'stopped';
          state.message = '已手动停止';
          return snapshot();
        }
        const row = rows[i];
        state.message = `正在作答第 ${i + 1}/${rows.length} 题…`;

        // 组合题（9/10/11）：表格行是子题，详情要按父题 parentId 拉取
        const comboChild = isComboType(row.parentQuestionType) && row.parentId;
        const reqQuestionId = comboChild ? row.parentId : row.questionId;
        const version = row.version !== undefined && row.version !== null ? row.version : row.parentVersion;
        const cacheKey = `${reqQuestionId}:${version !== undefined && version !== null ? version : ''}`;

        let detail = detailCache.has(cacheKey) ? detailCache.get(cacheKey) : undefined;
        if (detail === undefined) {
          detail = null;
          try {
            const params = {
              examTestId: route.examTestId,
              examPaperId: route.examPaperId,
              questionId: reqQuestionId,
            };
            if (version !== undefined && version !== null && version !== '') params.version = version;
            const qResp = await examGet('/question/getExamQuestionInfo', params);
            const qCode = respCode(qResp);
            if (debugData.questions.length < 12) {
              debugData.questions.push({
                req: Object.assign({}, params),
                code: qCode,
                transport: (qResp && qResp.via) || debugData.transport,
                resp: capValue(
                  (qResp && qResp.json) || { httpStatus: qResp && qResp.httpStatus, text: qResp && qResp.text },
                  45000
                ),
              });
            }
            if (codeIsOk(qCode, false) && qResp.json && qResp.json.data) {
              detail = qResp.json.data;
            } else {
              log(`第 ${i + 1} 题详情获取失败 (${reqQuestionId})：`, briefResp(qResp));
            }
          } catch (e) {
            log(`第 ${i + 1} 题详情请求异常：`, String((e && e.message) || e));
            if (debugData.errors.length < 20) debugData.errors.push('question ' + reqQuestionId + ': ' + String((e && e.message) || e));
          }
          detailCache.set(cacheKey, detail);
        }

        const kids =
          detail && (Array.isArray(detail.childQuestionVos) ? detail.childQuestionVos : Array.isArray(detail.childQuestionDtos) ? detail.childQuestionDtos : null);
        let savedAny = false;

        if (kids && kids.length && !comboChild) {
          // 表格行就是组合题父题：逐个子题作答
          for (const child of kids) {
            if (stopRequested) break;
            const childId = String(
              child && (child.id !== undefined ? child.id : child.questionId !== undefined ? child.questionId : '')
            );
            if (!childId) continue;
            const ans = await resolveAnswerWithFallback(child, childId, detail);
            const ok = await saveOne(childId, ans);
            if (ok) savedAny = true;
            tally(childId, ans, ok);
            await sleep(250 + Math.floor(Math.random() * 250));
          }
        } else {
          // 普通题，或组合题子题（从 childQuestionVos 中按 id 取对应子题）
          let target = detail || {};
          if (kids && kids.length && comboChild) {
            const hit = kids.find(
              (k) => k && String(k.id !== undefined ? k.id : k.questionId) === String(row.questionId)
            );
            if (hit) target = hit;
          }
          const ans = await resolveAnswerWithFallback(target, row.questionId, detail);
          const ok = await saveOne(row.questionId, ans);
          if (ok) savedAny = true;
          tally(row.questionId, ans, ok);
        }

        if (savedAny) state.answered++;
        else allRowsSaved = false;
        state.processed = i + 1;
        await jitter(350, 750);
      }

      log(`作答完成：已保存 ${state.answered}/${state.total}，有答案 ${state.known}，猜测 ${state.guessed}，保存失败 ${state.saveFailed}`);
      if (state.answered <= 0) throw new Error('没有任何题目作答成功，无法提交');

      // 5. 提交试卷（point=1 时带 aiKnlowledgeId，courseType=8，与页面 submitAI 一致）
      state.phase = 'submitting';
      state.message = '正在提交试卷…';
      const submitPayload = {
        examTestId: route.examTestId,
        courseId: route.recruitId,
        courseType: 8,
        examPaperId: route.examPaperId,
      };
      if (route.pointId) submitPayload.aiKnlowledgeId = route.pointId;
      const submitResp = await examPost('/exam/user/submit', submitPayload);
      state.submitCode = respCode(submitResp);
      log('提交返回：', briefResp(submitResp));
      if (!codeIsOk(state.submitCode, true)) {
        throw new Error('提交失败：' + briefResp(submitResp));
      }
      state.submitted = true;
      try {
        sessionStorage.setItem(doneKey(route), String(Date.now()));
        sessionStorage.removeItem('examTestId');
      } catch (e) {}

      // 5.5 提交成功后拉取解析页，把正确答案学进本地题库（下次练习可直接答对）
      state.message = '正在读取解析，记录正确答案…';
      await learnFromResultPageAfterSubmit();

      // 6. 查询掌握度（失败不影响主流程）；返回 data = { mastery: { mastery, masteryHigh, masteryChange } }
      try {
        const mResp = await kgPost('/mastery-statistics/get-knowledge-mastery-stat', {
          courseId: route.recruitId,
          knowledgeId: route.pointId,
          dateFormate: Date.now(),
        });
        const md = mResp.json && mResp.json.data;
        if (md && typeof md === 'object') {
          const core = md.mastery && typeof md.mastery === 'object' ? md.mastery : md;
          const val = core.mastery !== undefined ? core.mastery : core.masteryHigh !== undefined ? core.masteryHigh : null;
          if (val !== null && val !== undefined) state.mastery = val;
          const maxVal = core.masteryHigh !== undefined ? core.masteryHigh : md.masteryMax;
          if (maxVal !== undefined && maxVal !== null) state.masteryMax = maxVal;
          log('掌握度：', JSON.stringify(md).slice(0, 220));
        }
      } catch (e) {
        log('掌握度查询失败：', String((e && e.message) || e));
      }

      // 7. 模拟页面 submitAI 成功后的跳转：
      //    特殊课程 → bjgongyepoint；seedTaskId → levelStatistics；否则查 midPage，examState=5/6 回知识点页
      let midState = null;
      let targetUrl = '';
      const masteryText = state.mastery !== null ? `，掌握度 ${state.mastery}%` : '';
      const learnedText = state.learned ? `（已从解析页记住 ${state.learned} 题正确答案，下次遇到同题可直接答对）` : '';
      const useSpecialRoute = allRowsSaved && (SPECIAL_RECRUIT_IDS.includes(String(route.recruitId)) || Boolean(route.seedTaskId));
      if (route.autoBack !== '1' && useSpecialRoute) {
        targetUrl = buildPointUrl(route);
      } else if (route.autoBack !== '1') {
        try {
          const midResp = await kgPost('/exam/questions-paper-mid-page', {
            examPaperId: route.examPaperId,
            examTestId: route.examTestId,
            knowledgeId: route.pointId,
            scMapId: route.recruitId,
          });
          const md = midResp.json && midResp.json.data;
          if (md && md.examState !== undefined) midState = Number(md.examState);
          log('提交后试卷状态：', midState, briefResp(midResp));
        } catch (e) {
          log('查询试卷状态失败：', String((e && e.message) || e));
        }
        if (midState === 5 || midState === 6) targetUrl = buildMidPointUrl(route);
      }

      state.phase = 'done';
      state.finishedAt = Date.now();
      if (route.autoBack === '1') {
        state.message = `已提交${masteryText}，正在返回上一页…`;
        log('完成，history.back()');
        await sleep(1500);
        try {
          history.back();
        } catch (e) {}
      } else if (targetUrl) {
        state.message = `已提交${masteryText}${learnedText}，正在返回知识点提升页…`;
        log('完成，跳转：', targetUrl);
        await sleep(1500);
        try {
          location.href = targetUrl;
        } catch (e) {}
      } else {
        state.message = `已自动作答并提交${masteryText}${learnedText}（有答案 ${state.known}${state.guessed ? ` · 猜测 ${state.guessed}` : ''}）`;
      }
      log('自动作答结束：', state.message);
    } catch (e) {
      state.phase = 'error';
      state.message = '自动作答失败：' + String((e && e.message) || e);
      if (debugData.errors.length < 20) debugData.errors.push('run: ' + String((e && e.message) || e));
      log('异常：', state.message);
    } finally {
      running = false;
      if (!state.finishedAt) state.finishedAt = Date.now();
      maybeAutoSaveDebug();
    }
    return snapshot();
  }

  // ==================== 与 ISOLATED world 的桥 ====================

  window.addEventListener('message', (ev) => {
    if (!ev || ev.source !== window) return;
    const d = ev.data;
    if (!d || d.__zhs !== 'examRequest') return;
    const id = d.id;
    const reply = (result) => {
      try {
        window.postMessage({ __zhs: 'examResponse', id, result }, '*');
      } catch (e) {}
    };
    switch (d.cmd) {
      case 'ping':
      case 'getState':
        return reply(snapshot());
      case 'setEnabled': {
        state.enabled = !(d.payload && d.payload.enabled === false);
        if (!state.enabled) {
          stopRequested = true;
          if (state.phase !== 'done' && state.phase !== 'error') {
            state.phase = 'disabled';
            state.message = '自动作答已关闭';
          }
        } else if (state.phase === 'disabled') {
          state.phase = 'idle';
          state.message = '已开启，等待执行…';
        }
        return reply(snapshot());
      }
      case 'auto':
        runAuto(Boolean(d.payload && d.payload.force)).then(reply, (e) =>
          reply(Object.assign(snapshot(), { error: String((e && e.message) || e) }))
        );
        return;
      case 'stop':
        stopRequested = true;
        state.phase = 'stopped';
        state.message = '已手动停止';
        return reply(snapshot());
      case 'getDebug':
        return reply(buildDebugDump());
      default:
        return reply(snapshot());
    }
  });

  log('exams world ready', VERSION);
})();
