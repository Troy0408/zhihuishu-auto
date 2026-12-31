/**
 * 智慧树作业 / 章节测试 H5 做题页（onlineexamh5new.zhihuishu.com/stuExamWeb.html#/webExamList/dohomework/:recruitId/:stuExamId/:examId/:courseId/:schoolId/:meetCourseType）
 * MAIN world 脚本（v0.9.5 支持抓平台答案，不调用 AI）
 *
 * 流程（与页面同款接口，全部走 /studentExam/gateway/t/v1 + labc(3)/yxyz 加密）：
 *   1. student/doHomework 打开试卷（examBase.workExamParts[].questionDtos[]，接口不下发标准答案）
 *   2. answer/hasAnswer + answer/getStuAnswerInfoNew 回填已作答题目（已答的自动跳过，可断点续答）
 *   3. 每道题按题型求答案：
 *        - 本地答案库（zhs_homework_bank_v1，交卷后按对错回写）命中已确认正确的答案 → 直接复用
 *        - 否则通过桥（homework-app.js → background.js ZHS_AI_CHAT）调用 OpenAI 兼容大模型作答
 *        - 选项顺序每次加载随机，答案一律按「选项内容」→ 当前选项 id 映射，绝不按字母位置硬记
 *   4. 按页面同款 item 格式（单选/多选/判断为完整字段，填空/问答按页面分支）调 answer/saveStudentAnswer 逐题保存，
 *      并同步维护 localStorage：stuExamAnswer{stuExamId}（页面缓存数组）与 achieveCount{stuExamId}
 *   5. 全部作答完成后 answer/submit 交卷（可在弹窗设置里关闭，改为只保存）
 *   6. student/lookHomework + answer/getStuAnswerInfo 回查得分与每题对错，回写答案库（下次重做/同类题更准）
 *
 * 注意：做题页每 60 秒用缓存的原生函数自检（XHR/open/attachShadow/JSON.parse/Function.toString 等），
 *       触发会弹「检测到异常脚本」并 window.close()；本脚本绝不改写任何原生对象，只用自身 window.fetch 发请求。
 */
(() => {
  'use strict';
  if (window.__ZHS_HOMEWORK_WORLD__) return;
  window.__ZHS_HOMEWORK_WORLD__ = true;
  if (typeof window.fetch !== 'function') return;

  const TAG = '[ZHS-HOMEWORK]';
  const API_T = 'https://studentexam-api.zhihuishu.com/studentExam/gateway/t/v1';
  const KEY_KIND = '3'; // studentexam-api 对应密钥编号：getKey() = labc(3)
  const BANK_KEY = 'zhs_homework_bank_v1';
  const BANK_MAX = 1500;

  const now = () => Date.now();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rand = (a, b) => a + Math.random() * (b - a);
  const clip = (s, n) => {
    const t = String(s == null ? '' : s);
    return t.length > n ? t.slice(0, n) + '…' : t;
  };

  function log(...args) {
    try {
      console.log('%c' + TAG, 'color:#7c3aed;font-weight:700', ...args);
    } catch (e) {}
  }

  // ==================== 状态 ====================
  const state = {
    active: false,
    phase: 'idle', // idle | scanning | running | submitting | feedback | done | stopped | error | captcha
    message: '',
    paperName: '',
    total: 0,
    index: 0,
    answered: 0,
    saved: 0,
    skipped: 0,
    failed: 0,
    unsupported: 0,
    currentIndex: 0,
    currentType: '',
    score: null,
    submitted: false,
    submitEnabled: true,
    usedAI: 0,
    bankHits: 0,
    platformHits: 0,
    noAi: false,
    right: null,
    wrong: null,
    logs: [],
    startedAt: 0,
    finishedAt: 0,
  };
  try {
    window.__ZHS_HOMEWORK_STATE__ = state;
  } catch (e) {}

  let running = false;
  let stopFlag = false;
  let keyCache = null;
  let lastRouteKey = '';

  function stateLog(msg) {
    const line = `${new Date().toLocaleTimeString('zh-CN', { hour12: false })} ${msg}`;
    state.logs.push(line);
    if (state.logs.length > 120) state.logs.splice(0, state.logs.length - 120);
    log(msg);
  }

  function snapshot() {
    return {
      ok: true,
      page: !!parseRoute(),
      active: state.active,
      phase: state.phase,
      message: state.message,
      paperName: state.paperName,
      total: state.total,
      index: state.index,
      answered: state.answered,
      alreadyAnswered: state.answered,
      saved: state.saved,
      skipped: state.skipped,
      failed: state.failed,
      unsupported: state.unsupported,
      currentIndex: state.currentIndex,
      currentType: state.currentType,
      score: state.score,
      submitted: state.submitted,
      submitEnabled: state.submitEnabled,
      usedAI: state.usedAI,
      bankHits: state.bankHits,
      platformHits: state.platformHits,
      noAi: state.noAi,
      right: state.right,
      wrong: state.wrong,
      logs: state.logs.slice(-8),
      startedAt: state.startedAt,
      finishedAt: state.finishedAt,
    };
  }

  function setPhase(phase, message) {
    state.phase = phase;
    if (message !== undefined) state.message = message;
    if (message) stateLog(message);
  }

  // ==================== 路由 / 页面判定 ====================
  function isHomeworkHost() {
    try {
      return /(^|\.)onlineexamh5new\.zhihuishu\.com$/i.test(location.hostname);
    } catch (e) {
      return false;
    }
  }

  function parseRoute() {
    if (!isHomeworkHost()) return null;
    try {
      const hash = String(location.hash || '');
      const m = hash.match(/#\/webExamList\/dohomework\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)(?:\/([^/?#]+))?/);
      if (!m) return null;
      const dec = (s) => {
        try {
          return decodeURIComponent(s);
        } catch (e) {
          return s;
        }
      };
      return {
        recruitId: dec(m[1]),
        stuExamId: dec(m[2]),
        examId: dec(m[3]),
        courseId: dec(m[4]),
        schoolId: dec(m[5]),
        meetCourseType: dec(m[6] || ''),
      };
    } catch (e) {
      return null;
    }
  }

  function routeKey(r) {
    return r ? [r.recruitId, r.stuExamId, r.examId, r.courseId, r.schoolId].join('/') : '';
  }

  // ==================== 加密与接口 ====================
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
    keyCache = null;
  }

  async function getKey() {
    const { keyFn } = getCrypto();
    if (!keyFn) throw new Error('页面加密函数尚未就绪，请刷新页面后再试');
    if (!keyCache) {
      const p = Promise.resolve()
        .then(() => keyFn(KEY_KIND))
        .then((k) => {
          if (!k) {
            keyCache = null;
            throw new Error('获取页面加密密钥失败');
          }
          return k;
        })
        .catch((e) => {
          keyCache = null;
          throw e;
        });
      keyCache = p;
    }
    try {
      return await keyCache;
    } catch (e) {
      keyCache = null;
      throw e;
    }
  }

  /**
   * 调用 studentexam-api 接口：POST form-urlencoded  body: secretStr=yxyz(payload, key)
   * 返回解析后的 JSON；网络/HTTP 异常抛出带标记的 Error（auth / fatal 不再重试）
   */
  async function apiPost(path, data) {
    const { encFn } = getCrypto();
    if (!encFn) throw new Error('页面加密函数尚未就绪，请刷新页面后再试');
    const key = await getKey();
    const secret = await Promise.resolve(encFn(data || {}, key));
    const secretStr = typeof secret === 'string' ? secret : String(secret);
    const form = new URLSearchParams();
    form.set('secretStr', secretStr);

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
      const err = new Error(`网络请求失败：${path}`);
      err.network = true;
      throw err;
    }
    if (resp.status === 401 || resp.status === 403) {
      clearKey();
      const err = new Error('登录状态已失效，请刷新页面重新登录');
      err.auth = true;
      throw err;
    }
    if (resp.status === 422) {
      const err = new Error('平台返回 422（可能触发异常行为/黑名单限制），已停止');
      err.fatal = true;
      throw err;
    }
    if (!resp.ok) {
      const err = new Error(`接口异常 HTTP ${resp.status}：${path}`);
      err.network = resp.status >= 500;
      throw err;
    }
    let json = null;
    try {
      json = await resp.json();
    } catch (e) {
      const err = new Error(`接口返回不是 JSON：${path}`);
      err.network = true;
      throw err;
    }
    if (json && typeof json === 'object' && (Number(json.code) === 401 || Number(json.code) === 403)) {
      clearKey();
      const err = new Error('登录状态已失效，请刷新页面重新登录');
      err.auth = true;
      throw err;
    }
    return json;
  }

  // ==================== 文本处理 ====================
  const TRUE_WORDS = /^(对|正确|√|✓|是|true|t|yes|y)$/i;
  const FALSE_WORDS = /^(错|错误|×|✗|x|否|不对|false|f|no|n)$/i;

  function decodeEntities(s) {
    return String(s == null ? '' : s)
      .replace(/&nbsp;/gi, ' ')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&#x([0-9a-f]+);/gi, (m, h) => {
        try {
          return String.fromCodePoint(parseInt(h, 16));
        } catch (e) {
          return m;
        }
      })
      .replace(/&#(\d+);/g, (m, d) => {
        try {
          return String.fromCodePoint(Number(d));
        } catch (e) {
          return m;
        }
      })
      .replace(/&amp;/gi, '&');
  }

  function stripHtml(input) {
    let s = String(input == null ? '' : input);
    s = s.replace(/<\s*script[^>]*>[\s\S]*?<\s*\/\s*script>/gi, ' ');
    s = s.replace(/<\s*style[^>]*>[\s\S]*?<\s*\/\s*style>/gi, ' ');
    s = s.replace(/<\s*br\s*\/?>/gi, '\n');
    s = s.replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n');
    s = s.replace(/<\s*li[^>]*>/gi, '\n- ');
    s = s.replace(/<\s*(img|video|audio|iframe)[^>]*>/gi, '[附件] ');
    s = s.replace(/<[^>]+>/g, ' ');
    s = decodeEntities(s);
    s = s.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"');
    return s.replace(/[ \t\u00a0]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  }

  function normText(s) {
    return stripHtml(s).replace(/\s+/g, '').toLowerCase();
  }

  function normLoose(s) {
    try {
      return normText(s).replace(/[^\p{L}\p{N}]/gu, '');
    } catch (e) {
      return normText(s).replace(/[^\w\u4e00-\u9fa5]/g, '');
    }
  }

  function hashStr(s) {
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = Math.imul(h2 + c + ((i + 1) << 2), 0x85ebca6b) >>> 0;
    }
    return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
  }

  // ==================== 题型 / 试卷展开 ====================
  function isChoice(t) {
    return t === 1 || t === 2 || t === 14;
  }
  function isFill(t) {
    return t === 3 || t === 5 || t === 7 || t === 8;
  }
  function isEssay(t) {
    return t === 4 || t === 6 || t === 13;
  }
  function isSupported(t) {
    return isChoice(t) || isFill(t) || isEssay(t);
  }
  function typeLabel(t) {
    if (t === 1) return '单选题';
    if (t === 2) return '多选题';
    if (t === 14) return '判断题';
    if (isFill(t)) return '填空题';
    if (isEssay(t)) return '简答题';
    if (t === 9) return '完形填空';
    if (t === 10) return '听力题';
    if (t === 11) return '自定义题';
    return t ? `题型${t}` : '未知题型';
  }
  function typeOf(q) {
    const t = q && q.questionType;
    const id = t && typeof t === 'object' ? t.id : t;
    return Number(id) || 0;
  }

  // ==================== 平台标准答案抓取（试卷自带字段 / 查看解析接口） ====================
  const ANSWER_FIELD_KEYS = [
    'rightAnswer', 'correctAnswer', 'standardAnswer', 'rightAnswerStr', 'correctAnswerStr', 'standardAnswerStr',
    'answerStr', 'answerKey', 'correctKey', 'rightKey', 'correctOption', 'rightOption', 'correctOptions', 'rightOptions',
    'answerText', 'correctAnswerText', 'standardAnswerText', 'answerContent', 'correctContent', 'rightContent',
  ];

  /** 从对象里尽力提取「标准答案」原始值：字符串 / 字符串数组 / 选项对象数组 */
  function pickRawAnswer(obj) {
    if (obj == null) return null;
    if (typeof obj === 'string' || typeof obj === 'number') {
      const s = String(obj).trim();
      return s ? s : null;
    }
    if (Array.isArray(obj)) {
      const arr = obj.map((x) => pickRawAnswer(x)).filter((x) => x != null && x !== '');
      return arr.length ? arr : null;
    }
    if (typeof obj !== 'object') return null;
    for (const k of ANSWER_FIELD_KEYS) {
      const v = obj[k];
      if (v == null || v === '') continue;
      if (typeof v === 'string' || typeof v === 'number') {
        const t = stripHtml(v).trim();
        if (t) return t;
      } else if (Array.isArray(v) && v.length) {
        const r = pickRawAnswer(v);
        if (r != null) return r;
      } else if (v && typeof v === 'object') {
        const r = pickRawAnswer(v);
        if (r != null) return r;
      }
    }
    for (const k of ['answer', 'answers', 'result', 'right', 'correct']) {
      const v = obj[k];
      if (v == null || v === '') continue;
      if (typeof v === 'string' || typeof v === 'number') {
        const t = stripHtml(v).trim();
        if (!t || t === '0' || t === 'null') continue;
        return t;
      }
      if (Array.isArray(v) && v.length) {
        const r = pickRawAnswer(v);
        if (r != null) return r;
      } else if (v && typeof v === 'object') {
        const r = pickRawAnswer(v);
        if (r != null) return r;
      }
    }
    return null;
  }

  function platformChoiceIds(raw, leaf) {
    const tokens = [];
    const pushTok = (x) => {
      if (x == null) return;
      if (typeof x === 'object') {
        if (x.id != null) tokens.push(String(x.id));
        if (x.content != null) tokens.push(stripHtml(x.content));
        if (x.answer != null) pushTok(x.answer);
        return;
      }
      const s = String(x).trim();
      if (!s) return;
      // 可能是 JSON 数组 / 对象字符串
      if (/^[\[{]/.test(s)) {
        try {
          const j = JSON.parse(s);
          if (Array.isArray(j)) {
            j.forEach(pushTok);
            if (tokens.length) return;
          } else if (j && typeof j === 'object') {
            const before = tokens.length;
            const v = pickRawAnswer(j);
            if (v != null) pushTok(v);
            if (tokens.length > before) return;
          }
        } catch (e) {}
      }
      // 先保留整串（选项内容本身可能带逗号），再按分隔符拆开
      tokens.push(s);
      const parts = s.split(/[,，、;；|/\n]+/).map((t) => t.trim()).filter(Boolean);
      if (parts.length > 1) parts.forEach((t) => tokens.push(t));
    };
    if (Array.isArray(raw)) raw.forEach(pushTok);
    else pushTok(raw);

    const picked = [];
    const add = (id) => {
      if (id && !picked.includes(id)) picked.push(id);
    };
    for (const tok of tokens) {
      const clean = tok.replace(/^(?:正确|标准|参考)?答案\s*[:：]?\s*/i, '').replace(/^[（(\[]+/, '').replace(/[）)\]]+$/, '').trim();
      if (!clean) continue;
      // 1) 与选项 id 完全一致（选项 id 跨加载稳定，最可靠）
      const byId = leaf.options.find((o) => o.id === clean);
      if (byId) {
        add(byId.id);
        continue;
      }
      // 2) 与选项内容一致（忽略空白与大小写）
      const nt = normText(clean);
      let contentHit = '';
      if (nt) {
        for (const o of leaf.options) {
          if (normText(o.content) === nt) {
            contentHit = o.id;
            break;
          }
        }
      }
      if (!contentHit) {
        const nl = normLoose(clean);
        if (nl) {
          for (const o of leaf.options) {
            if (normLoose(o.content) === nl) {
              contentHit = o.id;
              break;
            }
          }
        }
      }
      if (contentHit) {
        add(contentHit);
        continue;
      }
      // 3) 交给统一映射：字母 / 字母串 / 数字序号 / 判断题词 / 部分内容匹配
      const ids = mapChoiceTokens(clean, leaf.options);
      if (ids.length) {
        ids.forEach(add);
        continue;
      }
      // 4) 整串包含
      const nl2 = normLoose(clean);
      if (nl2.length >= 2) {
        for (const o of leaf.options) {
          const c = normLoose(o.content);
          if (c && (c.includes(nl2) || nl2.includes(c))) {
            add(o.id);
            break;
          }
        }
      }
    }
    return picked;
  }

  function parseRawForLeaf(raw, leaf, analysisText) {
    if (raw == null || raw === '') return null;
    if (isChoice(leaf.type)) {
      if (!leaf.options.length) return null;
      let ids = platformChoiceIds(raw, leaf);
      if (!ids.length && analysisText) {
        const m = String(analysisText).match(/(?:正确|标准|参考)?答案\s*[:：]?\s*[【\[]?\s*([A-Ha-h](?:\s*[,，、;；]\s*[A-Ha-h])*)/);
        if (m) ids = mapChoiceTokens(m[1], leaf.options);
      }
      if (!ids.length) return null;
      if (leaf.type !== 2) ids = [ids[0]];
      return { kind: 'choice', optionIds: ids };
    }
    let text = '';
    if (Array.isArray(raw)) text = raw.map((x) => stripHtml(x == null ? '' : x)).filter(Boolean).join('\n');
    else text = stripHtml(raw == null ? '' : raw);
    text = text.replace(/^(?:正确|标准|参考)?答案\s*[:：]\s*/i, '').trim();
    if (!text && analysisText) {
      const m = String(analysisText).match(/(?:正确|标准|参考)?答案\s*[:：]\s*([\s\S]{1,200}?)(?:\n|解析|$)/);
      if (m) text = m[1].trim();
    }
    if (!text) return null;
    return { kind: 'text', text };
  }

  function parsePlatformEntry(obj, leaf) {
    if (obj == null) return null;
    if (typeof obj === 'string') return parseRawForLeaf(obj, leaf, '');
    if (typeof obj !== 'object') return null;
    const analysisText = stripHtml(
      obj.analysis || obj.answerAnalysis || obj.analysisContent || obj.analysisText || obj.explain || obj.parse || obj.jiexi || ''
    );
    const raw = pickRawAnswer(obj);
    if (raw == null) return analysisText ? parseRawForLeaf(analysisText, leaf, '') : null;
    const parsed = parseRawForLeaf(raw, leaf, analysisText);
    if (parsed) return parsed;
    if (analysisText) return parseRawForLeaf(analysisText, leaf, '');
    return null;
  }

  /** 调平台「查看解析」同款接口 /exam/getAllQuesitonAnalysis，尝试在作答前抓到标准答案（能拿到就无需 AI） */
  async function fetchPlatformAnswers(route, leaves) {
    const out = { map: {}, rawMap: {}, count: 0 };
    if (!leaves || !leaves.length) return out;
    let rt = null;
    let rawRes = null;
    try {
      const res = await apiPost('/exam/getAllQuesitonAnalysis', { examId: route.examId });
      rawRes = res;
      if (res && Number(res.status) === 200 && res.rt) rt = res.rt;
    } catch (e) {
      if (e && (e.auth || e.fatal)) throw e;
      log('getAllQuesitonAnalysis 请求失败：' + String((e && e.message) || e));
      return out;
    }
    if (!rt || typeof rt !== 'object') return out;
    const byKey = {};
    const put = (key, obj) => {
      if (key == null || key === '' || obj == null) return;
      const k = String(key);
      if (byKey[k] == null) byKey[k] = obj;
    };
    const scanContainer = (cont, depth) => {
      if (!cont || (depth || 0) > 2) return;
      if (Array.isArray(cont)) {
        for (const v of cont) {
          if (!v || typeof v !== 'object') continue;
          put(v.eid, v);
          put(v.questionId, v);
          put(v.qid, v);
          put(v.id, v);
        }
        return;
      }
      if (typeof cont === 'object') {
        for (const k of Object.keys(cont)) {
          const v = cont[k];
          if (v == null) continue;
          put(k, v);
          if (v && typeof v === 'object' && !Array.isArray(v)) {
            put(v.eid, v);
            put(v.questionId, v);
            put(v.qid, v);
            put(v.id, v);
          }
        }
      }
    };
    scanContainer(rt, 0);
    if (!Array.isArray(rt)) {
      for (const k of ['questionList', 'list', 'questions', 'analysisList', 'questionAnalysisList', 'data', 'questionAnalysisVos', 'analysisVos']) {
        const v = rt[k];
        if (v && typeof v === 'object') scanContainer(v, 1);
      }
    }
    for (const leaf of leaves) {
      if (!isSupported(leaf.type)) continue;
      const keys = [leaf.qid, leaf.eid].filter(Boolean);
      for (const key of keys) {
        const cand = byKey[key];
        if (cand == null) continue;
        out.rawMap[key] = cand;
        const parsed = parsePlatformEntry(cand, leaf);
        if (parsed) {
          out.map[leaf.eid] = parsed;
          out.count++;
          break;
        }
      }
    }
    return out;
  }

  function flattenPaper(examBase) {
    const out = [];
    const parts = examBase && Array.isArray(examBase.workExamParts) ? examBase.workExamParts : [];
    for (const part of parts) {
      if (!part) continue;
      const list = Array.isArray(part.questionDtos) ? part.questionDtos : [];
      for (const q of list) collectLeaves(q, '', 0, 0, out);
    }
    return out;
  }

  function collectLeaves(q, parentStem, parentType, depth, out) {
    if (!q || depth > 5) return;
    const children = Array.isArray(q.questionChildrens) ? q.questionChildrens.filter(Boolean) : [];
    const myStem = stripHtml(q.name);
    if (children.length) {
      // 材料题 / 完形填空 / 阅读 / 多空填空：子题各自作为独立题目保存，父题干作为共享上下文
      const ctx = [parentStem, myStem].filter(Boolean).join('\n');
      const pType = typeOf(q) || parentType;
      for (const ch of children) collectLeaves(ch, ctx, pType, depth + 1, out);
      return;
    }
    const type = typeOf(q) || parentType || 0;
    const eid = q.eid != null ? String(q.eid) : q.id != null ? String(q.id) : '';
    if (!eid) return;
    const qopts = Array.isArray(q.questionOptions) ? q.questionOptions : [];
    const options = qopts
      .map((o) => ({
        id: o && o.id != null ? String(o.id) : '',
        content: stripHtml(o && (o.content != null ? o.content : o.text)),
      }))
      .filter((o) => o.id !== '');
    // 试卷数据里若自带标准答案字段（isCorrect / isAnswer / result / answer 等），直接收集为提示答案
    const optHints = [];
    for (const o of qopts) {
      if (!o || o.id == null) continue;
      const id = String(o.id);
      const mark =
        o.isCorrect === true || o.isCorrect === 1 || o.isCorrect === '1' ||
        o.isAnswer === true || o.isAnswer === 1 || o.isAnswer === '1' ||
        o.result === 1 || o.result === '1' || o.right === true || o.correct === true;
      if (mark && !optHints.includes(id)) optHints.push(id);
    }
    const leaf = {
      eid,
      qid: q.id != null ? String(q.id) : q.strId != null ? String(q.strId) : '',
      type,
      typeName: (q.questionType && typeof q.questionType === 'object' && q.questionType.name) || '',
      stem: myStem,
      parentStem: parentStem || '',
      parentType: parentType || 0,
      child: depth > 0,
      options,
      datas: Array.isArray(q.questionDatas) ? q.questionDatas.length : 0,
      score: q.questionScore,
      hintRaw: optHints.length ? optHints : pickRawAnswer(q),
    };
    out.push(leaf);
  }

  // ==================== 答案库（localStorage，跨试卷/跨次复用） ====================
  function loadBank() {
    try {
      const raw = localStorage.getItem(BANK_KEY);
      const obj = raw ? JSON.parse(raw) : {};
      return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
    } catch (e) {
      return {};
    }
  }

  function saveBank(bank) {
    try {
      const keys = Object.keys(bank);
      if (keys.length > BANK_MAX) {
        keys.sort((a, b) => Number((bank[a] && bank[a].at) || 0) - Number((bank[b] && bank[b].at) || 0));
        for (const k of keys.slice(0, keys.length - BANK_MAX)) delete bank[k];
      }
      localStorage.setItem(BANK_KEY, JSON.stringify(bank));
    } catch (e) {}
  }

  function qKeyOf(leaf) {
    const opts = leaf.options.map((o) => normText(o.content)).sort().join('|');
    return hashStr(`t${leaf.type}#${normText(leaf.stem)}#${normText(leaf.parentStem)}#${opts}`);
  }

  function contentOfOption(leaf, id) {
    const o = leaf.options.find((x) => x.id === String(id));
    return o ? o.content : '';
  }

  /** 把解析结果转成「与选项顺序无关」的答案内容签名，用于答案库 */
  function contentsOf(leaf, parsed) {
    if (parsed && parsed.kind === 'choice') {
      return parsed.optionIds.map((id) => contentOfOption(leaf, id)).filter(Boolean);
    }
    return parsed && parsed.text ? [String(parsed.text)] : [];
  }

  /** 用答案库中已确认正确的答案内容反查当前题目的选项 id（选项顺序随机） */
  function answerFromBank(entry, leaf) {
    if (!entry || entry.ok !== true || !Array.isArray(entry.c) || !entry.c.length) return null;
    if (isChoice(leaf.type)) {
      if (!leaf.options.length) return null;
      const ids = [];
      for (const content of entry.c) {
        let hit = '';
        const target = normLoose(content);
        for (const o of leaf.options) {
          if (normLoose(o.content) === target && target) {
            hit = o.id;
            break;
          }
        }
        if (!hit && target.length >= 2) {
          for (const o of leaf.options) {
            const c = normLoose(o.content);
            if (c && (c.includes(target) || target.includes(c))) {
              hit = o.id;
              break;
            }
          }
        }
        if (!hit) return null;
        if (!ids.includes(hit)) ids.push(hit);
      }
      if (!ids.length) return null;
      if (leaf.type !== 2 && ids.length > 1) return { kind: 'choice', optionIds: [ids[0]] };
      return { kind: 'choice', optionIds: ids };
    }
    const text = String(entry.c[0] == null ? '' : entry.c[0]).trim();
    if (!text) return null;
    return { kind: 'text', text };
  }

  function appendWrong(list, contents) {
    const arr = Array.isArray(list) ? list.slice() : [];
    const sig = JSON.stringify((contents || []).map((x) => normText(x)));
    if (!contents || !contents.length) return arr;
    if (!arr.some((w) => JSON.stringify((w || []).map((x) => normText(x))) === sig)) arr.push(contents.slice(0, 8));
    return arr.slice(-4);
  }

  // ==================== AI 调用（经 ISOLATED 桥接 background ZHS_AI_CHAT） ====================
  const AI_REQ_EVENT = '__zhs_homework_ai_req__';
  const AI_RES_EVENT = '__zhs_homework_ai_res__';
  const AI_REQ_ATTR = 'data-zhs-homework-ai-req';
  const AI_RES_ATTR = 'data-zhs-homework-ai-res';

  const aiPending = new Map();
  let aiSeq = 0;

  function aiHost() {
    return document.documentElement || document.head || document.body;
  }

  function aiChat(payload, timeoutMs) {
    return new Promise((resolve) => {
      const host = aiHost();
      if (!host) {
        resolve({ ok: false, error: '页面尚未就绪' });
        return;
      }
      const id = ++aiSeq;
      const timer = setTimeout(() => {
        if (aiPending.has(id)) {
          aiPending.delete(id);
          resolve({ ok: false, error: 'AI 请求超时（90 秒），请检查网络或更换模型' });
        }
      }, timeoutMs || 90000);
      aiPending.set(id, (res) => {
        clearTimeout(timer);
        resolve(res && typeof res === 'object' ? res : { ok: false, error: 'AI 无响应' });
      });
      try {
        host.setAttribute(AI_REQ_ATTR, JSON.stringify({ id, payload: payload || {} }));
        window.dispatchEvent(new Event(AI_REQ_EVENT));
      } catch (e) {
        clearTimeout(timer);
        aiPending.delete(id);
        resolve({ ok: false, error: '无法发送 AI 请求' });
      }
    });
  }

  window.addEventListener(AI_RES_EVENT, (ev) => {
    const host = aiHost();
    let packet = null;
    try {
      const raw = host && host.getAttribute(AI_RES_ATTR);
      if (raw) {
        host.removeAttribute(AI_RES_ATTR);
        packet = JSON.parse(raw);
      } else if (ev && ev.detail) {
        packet = typeof ev.detail === 'string' ? JSON.parse(ev.detail) : ev.detail;
      }
    } catch (e) {}
    if (!packet) return;
    const cb = aiPending.get(packet.id);
    if (cb) {
      aiPending.delete(packet.id);
      cb(packet.result || { ok: false, error: 'AI 空响应' });
    }
  });

  const SYSTEM_PROMPT =
    '你是一名严谨的大学课程作业/章节测试答题专家。请根据题目与选项独立作答，只输出一行严格合法的 JSON，不要输出 JSON 以外的任何文字、解释或 Markdown 代码块。\n' +
    '输出约定：\n' +
    '1) 单选题/判断题：{"answer":"B"}，answer 为所选选项的字母（必须来自题目给出的选项字母）；\n' +
    '2) 多选题：{"answer":["A","C"]}，answer 为所有正确选项的字母数组（至少两个）；\n' +
    '3) 填空题/简答题：{"answer":"..."}，纯文本答案；填空题如果有多个空，用 {"answers":["空1","空2"]} 按空顺序给出。';

  function buildPrompt(leaf, bankEntry, retryHint) {
    const choice = isChoice(leaf.type);
    let user = '';
    if (leaf.parentStem) user += `【材料/上下文】\n${clip(leaf.parentStem, 3500)}\n\n`;
    if (choice) {
      const isMulti = leaf.type === 2;
      const letters = leaf.options.map((o, i) => String.fromCharCode(65 + i));
      const opts = leaf.options.map((o, i) => `${letters[i]}. ${o.content}`).join('\n');
      const zh = leaf.type === 14 ? '判断题（在给出的选项中选择正确的一项）' : isMulti ? '多选题（选出所有正确选项）' : '单选题（选出唯一正确选项）';
      user += `【题型】${zh}\n`;
      user += `【题干】\n${clip(leaf.stem, 3500)}\n`;
      if (leaf.datas) user += '（本题含图片/音视频附件，文字描述可能不完整，请结合题干文字合理推断）\n';
      user += `【选项】（每次加载选项顺序随机排列，请只依据选项内容判断，不要凭字母习惯猜测）\n${opts}\n\n`;
      const wrongHints = Array.isArray(bankEntry && bankEntry.wrong) ? bankEntry.wrong.slice(-2) : [];
      if (wrongHints.length) {
        const txt = wrongHints.map((w) => `「${(w || []).join(' + ')}」`).join('、');
        user += `注意：之前有人选择 ${txt} 被判错，请重新独立作答，不要重复相同选择。\n`;
      }
      user += isMulti
        ? '请只输出一行 JSON，例如 {"answer":["A","C"]}，answer 为正确选项的字母数组。'
        : '请只输出一行 JSON，例如 {"answer":"B"}，answer 为正确选项的字母。';
    } else {
      const fill = isFill(leaf.type);
      user += `【题型】${fill ? '填空题' : '简答题/问答题'}\n`;
      user += `【题目】\n${clip(leaf.stem, 3500)}\n`;
      if (leaf.datas) user += '（本题含图片/音视频附件，文字描述可能不完整，请结合题干文字合理推断）\n';
      user += fill
        ? '\n请直接给出应填入空白处的内容（只填答案本身，不要复述题干）。只有一个空时输出 {"answer":"..."}；多个空时输出 {"answers":["空1","空2"]}。只输出 JSON。'
        : '\n请给出简洁、准确、条理清晰的参考答案（直接给答案内容，不要复述题目）。输出 {"answer":"..."}，只输出 JSON。';
    }
    if (retryHint) user += '\n\n【重要】上一次回复无法解析为合法 JSON，请务必只输出一行类似 {"answer":"..."} 的合法 JSON，不要输出任何其他内容。';
    return { system: SYSTEM_PROMPT, user };
  }

  function tryJSON(text) {
    try {
      const o = JSON.parse(text);
      return o && typeof o === 'object' ? o : null;
    } catch (e) {
      return null;
    }
  }

  function extractJsonObject(text) {
    const s = String(text || '').trim();
    const direct = tryJSON(s);
    if (direct) return direct;
    const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) {
      const o = tryJSON(fence[1].trim());
      if (o) return o;
    }
    const a = s.indexOf('{');
    const b = s.lastIndexOf('}');
    if (a >= 0 && b > a) {
      const o = tryJSON(s.slice(a, b + 1));
      if (o) return o;
    }
    if (a >= 0) {
      for (let i = a + 1; i <= s.length; i++) {
        if (s[i - 1] === '}') {
          const o = tryJSON(s.slice(a, i));
          if (o) return o;
        }
      }
    }
    const arrM = s.match(/\[[\s\S]*?\]/);
    if (arrM) {
      const o = tryJSON(arrM[0]);
      if (Array.isArray(o)) return { answer: o };
    }
    return null;
  }

  function findJudgeOptionId(word, options) {
    const isTrue = TRUE_WORDS.test(String(word).trim());
    const isFalse = FALSE_WORDS.test(String(word).trim());
    if (!isTrue && !isFalse) return '';
    const re = isTrue ? TRUE_WORDS : FALSE_WORDS;
    for (const o of options) {
      const c = normText(o.content);
      if (!c) continue;
      if (re.test(c)) return o.id;
      const first = c.slice(0, 1);
      if (isTrue && (first === '对' || first === '正' || first === '√' || first === '是' || first === 't' || first === 'y')) return o.id;
      if (isFalse && (first === '错' || first === '×' || first === '否' || first === '不' || first === 'f' || first === 'n')) return o.id;
    }
    return '';
  }

  function mapChoiceTokens(raw, options) {
    const picked = [];
    if (!options || !options.length) return picked;
    const push = (id) => {
      if (id && !picked.includes(id)) picked.push(id);
    };
    const byIndex = (i) => (i >= 0 && i < options.length ? options[i].id : '');
    const matchContent = (token) => {
      const t = normText(token);
      if (!t) return '';
      const judge = findJudgeOptionId(token, options);
      if (judge) return judge;
      for (const o of options) if (normText(o.content) === t) return o.id;
      const loose = normLoose(token);
      if (loose) {
        for (const o of options) if (normLoose(o.content) === loose) return o.id;
      }
      if (t.length >= 2) {
        for (const o of options) {
          const c = normText(o.content);
          if (c && (c.includes(t) || t.includes(c))) return o.id;
        }
      }
      return '';
    };
    const single = (tok) => {
      let t = String(tok == null ? '' : tok).trim();
      if (!t) return;
      t = t
        .replace(/^(选项|选择|答案|option|answer)\s*[:：]?\s*/i, '')
        .replace(/^[（(\[]+/, '')
        .replace(/[）)\]]+$/, '')
        .replace(/[.。、,，;；:：\s]+$/, '')
        .trim();
      if (!t) return;
      const m = t.match(/^([A-Ha-h])$/);
      if (m) {
        push(byIndex(m[1].toUpperCase().charCodeAt(0) - 65));
        return;
      }
      if (/^[A-Ha-h]{2,6}$/.test(t)) {
        const letters = t.toUpperCase().split('');
        const allIn = letters.every((ch) => ch.charCodeAt(0) - 65 < options.length);
        if (allIn) {
          letters.forEach((ch) => push(byIndex(ch.charCodeAt(0) - 65)));
          return;
        }
      }
      if (/^\d+$/.test(t)) {
        const n = Number(t);
        if (n >= 1 && n <= options.length) {
          push(byIndex(n - 1));
          return;
        }
      }
      const id = matchContent(t);
      if (id) push(id);
    };

    if (Array.isArray(raw)) {
      raw.forEach(single);
      return picked;
    }
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return picked;
    // 整体可能就是某个选项原文（例如 "A" 选项内容为一句带逗号的话）
    const wholeIsLetterList = /^[A-Ha-h](?:\s*[,，、;；]\s*[A-Ha-h])*$/.test(s);
    if (!wholeIsLetterList) {
      const wholeId = matchContent(s);
      if (wholeId) {
        push(wholeId);
        return picked;
      }
    }
    const tokens = s.split(/[\s,，、;；|/\n]+/).filter(Boolean);
    tokens.forEach(single);
    if (!picked.length) single(s);
    return picked;
  }

  function parseAiAnswer(content, leaf) {
    const text = String(content || '').trim();
    const obj = extractJsonObject(text);
    if (isChoice(leaf.type)) {
      let raw = null;
      if (obj) {
        if (obj.answer != null) raw = obj.answer;
        else if (obj.answers != null) raw = obj.answers;
        else if (obj.choices != null) raw = obj.choices;
        else if (obj.result != null) raw = obj.result;
      }
      if (raw == null) {
        const m = text.match(/(?:答案|answer|选项)\s*[:：]?\s*["'“]?([A-Ha-h](?:\s*[,，、]\s*[A-Ha-h])*)/);
        raw = m ? m[1] : text;
      }
      let ids = mapChoiceTokens(raw, leaf.options);
      if (!ids.length) throw new Error(`AI 回复无法对应到选项: ${clip(text, 80)}`);
      if (leaf.type !== 2) ids = [ids[0]];
      return { kind: 'choice', optionIds: ids };
    }
    let raw = null;
    if (obj) {
      if (Array.isArray(obj.answers)) raw = obj.answers;
      else if (obj.answer != null) raw = obj.answer;
      else if (obj.text != null) raw = obj.text;
      else if (obj.result != null) raw = obj.result;
    }
    if (raw == null) {
      let t = text.replace(/^```[a-z]*\s*/i, '').replace(/```\s*$/, '').trim();
      t = t.replace(/^(答案|answer|答)\s*[:：]\s*/i, '').trim();
      raw = t;
    }
    if (Array.isArray(raw)) {
      const arr = raw.map((x) => String(x == null ? '' : x).trim()).filter(Boolean);
      if (!arr.length) throw new Error('AI 填空答案为空');
      return { kind: 'text', text: arr.join('\n') };
    }
    const t = String(raw == null ? '' : raw).trim();
    if (!t) throw new Error('AI 未给出有效答案');
    return { kind: 'text', text: t };
  }

  async function solveLeaf(leaf, bankEntry) {
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const prompt = buildPrompt(leaf, bankEntry, attempt > 0);
      const res = await aiChat({
        messages: [
          { role: 'system', content: prompt.system },
          { role: 'user', content: prompt.user },
        ],
        temperature: 0.1,
        maxTokens: 1200,
      });
      if (!res || !res.ok) {
        const err = new Error((res && res.error) || 'AI 调用失败');
        err.ai = true;
        throw err;
      }
      try {
        return parseAiAnswer(res.content, leaf);
      } catch (e) {
        lastErr = e;
      }
    }
    const err = new Error((lastErr && lastErr.message) || 'AI 回复无法解析');
    err.parse = true;
    throw err;
  }

  // ==================== 保存 item 构造（与页面 chunk1 完全一致） ====================
  function readLS(key) {
    try {
      return localStorage.getItem(key);
    } catch (e) {
      return null;
    }
  }

  function deviceId() {
    try {
      const obj = JSON.parse(readLS('DEVICE_CODE') || '{}') || {};
      return obj.deviceId || '';
    } catch (e) {
      return '';
    }
  }

  function deviceExamType() {
    try {
      const obj = JSON.parse(readLS('setGoErweimaObj') || '{}') || {};
      return obj.examType === undefined || obj.examType === null ? '' : obj.examType;
    } catch (e) {
      return '';
    }
  }

  function choiceItem(route, leaf, answer) {
    return {
      examId: route.examId,
      recruitId: route.recruitId,
      stuExamId: route.stuExamId,
      eid: leaf.eid,
      answer,
      schoolId: route.schoolId,
      deviceId: deviceId(),
      examType: deviceExamType(),
      fromType: 3,
      dataIds: '',
      questionType: leaf.type,
    };
  }

  function fillItem(route, leaf, answer) {
    return {
      examId: route.examId,
      recruitId: route.recruitId,
      stuExamId: route.stuExamId,
      eid: leaf.eid,
      answer,
      schoolId: route.schoolId,
      deviceId: deviceId(),
      examType: deviceExamType(),
      fromType: 3,
      dataIds: '',
      questionType: 3,
    };
  }

  function textItemSimple(route, leaf, answer) {
    return {
      recruitId: route.recruitId,
      examId: route.examId,
      stuExamId: route.stuExamId,
      eid: leaf.eid,
      answer,
      dataIds: '',
      questionType: 3,
    };
  }

  function buildSaveItem(route, leaf, parsed) {
    if (!parsed) return null;
    let answer = '';
    if (parsed.kind === 'choice') {
      answer = (parsed.optionIds || []).join(',');
    } else {
      answer = String(parsed.text == null ? '' : parsed.text).trim();
    }
    if (!answer) return null;
    if (isChoice(leaf.type)) return choiceItem(route, leaf, answer);
    if (isFill(leaf.type)) {
      // 顶层单空填空：页面带完整字段；子空/子题：页面用精简字段（getUploadDatas）
      if (leaf.child) return textItemSimple(route, leaf, answer);
      return fillItem(route, leaf, answer);
    }
    if (isEssay(leaf.type)) return textItemSimple(route, leaf, answer);
    return null;
  }

  // ==================== 本地缓存（与页面 localStorage 保持一致） ====================
  function readCachedList(stuExamId) {
    try {
      const raw = readLS('stuExamAnswer' + stuExamId);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr.filter((x) => x && x.eid != null) : [];
    } catch (e) {
      return [];
    }
  }

  function writeCachedList(stuExamId, list) {
    try {
      localStorage.setItem('stuExamAnswer' + stuExamId, JSON.stringify(list));
    } catch (e) {}
  }

  function writeAchieveCount(stuExamId, n) {
    try {
      localStorage.setItem('achieveCount' + stuExamId, String(Math.max(0, Number(n) || 0)));
    } catch (e) {}
  }

  function upsertItem(list, item) {
    const i = list.findIndex((x) => x && String(x.eid) === String(item.eid));
    if (i >= 0) list[i] = item;
    else list.push(item);
    return list;
  }

  // ==================== 接口结果判定 ====================
  function classifyOpenResponse(res) {
    if (!res || typeof res !== 'object') return { kind: 'error', message: '打开试卷返回为空' };
    const status = Number(res.status);
    const rt = res.rt && typeof res.rt === 'object' ? res.rt : null;
    const msg = String(res.msg || res.message || (rt && rt.msg) || '');
    if (res.code !== undefined && Number(res.code) === -12) return { kind: 'captcha', message: msg || '需要安全验证(code -12)' };
    if (status === 200 && rt && rt.examBase) {
      const st = Number(rt.state);
      if (st === 3 || st === 4) return { kind: 'closed', message: '该作业/测试已提交，不能继续作答' };
      return { kind: 'ok', rt };
    }
    if (status === 401 || status === -3) return { kind: 'auth', message: '登录状态已失效，请刷新页面重新登录' };
    if (/滑块|验证/.test(msg)) return { kind: 'captcha', message: msg };
    if (/已提交|已截止|已结束|不能再作答/.test(msg)) return { kind: 'closed', message: msg };
    if (status === 200 && rt && !rt.examBase) return { kind: 'error', message: msg || '试卷数据为空（examBase 缺失）' };
    return { kind: 'error', message: msg || `打开试卷失败(status=${res && res.status})` };
  }

  function classifySaveResponse(res) {
    if (!res || typeof res !== 'object') return { kind: 'error', message: '保存返回为空' };
    const status = Number(res.status);
    const rt = res.rt && typeof res.rt === 'object' ? res.rt : null;
    const msg = String(res.msg || res.message || (rt && rt.msg) || '');
    if (res.code !== undefined && Number(res.code) === -12) return { kind: 'captcha', message: msg || '需要安全验证(code -12)' };
    if (status === 200 && rt) {
      const statu = Number(rt.statu);
      if (statu === 1) return { kind: 'ok' };
      if (statu === -10) return { kind: 'captcha', message: msg || '需要安全验证（滑块/点选）' };
      if (statu === -20) return { kind: 'captcha', message: msg || '答题已被限制，需要在页面完成安全验证' };
      return { kind: 'captcha', message: msg || `保存未确认(rt.statu=${rt.statu})` };
    }
    if (/试卷已提交/.test(msg)) return { kind: 'submitted', message: msg };
    if (/滑块|验证/.test(msg)) return { kind: 'captcha', message: msg };
    if (status === 401 || status === -3 || Number(res.code) === 401) return { kind: 'auth', message: msg || '登录状态已失效' };
    if (status === -1 && Number(res.msg) === 2) return { kind: 'backoff', message: '平台提示操作异常（需退避）' };
    return { kind: 'error', message: msg || `保存失败(status=${res.status})` };
  }

  function classifySubmitResponse(res) {
    if (!res || typeof res !== 'object') return { kind: 'error', message: '交卷返回为空' };
    const status = Number(res.status);
    const rt = res.rt && typeof res.rt === 'object' ? res.rt : null;
    const msg = String(res.msg || res.message || '');
    if (status === 200 && rt) {
      const statu = Number(rt.statu);
      const score = rt.score !== undefined && rt.score !== null && rt.score !== '' ? rt.score : null;
      if (statu === 1) return { kind: 'ok', score };
      if (statu === 0) return { kind: 'ok', score };
      if (statu === -1) return { kind: 'already', message: msg || '作业已提交，不可重复提交' };
      return { kind: 'error', message: msg || `交卷未成功(rt.statu=${rt.statu})` };
    }
    if (/已提交|不可重复/.test(msg)) return { kind: 'already', message: msg };
    if (status === 401 || status === -3) return { kind: 'auth', message: '登录状态已失效，请刷新页面重新登录' };
    if (/滑块|验证/.test(msg)) return { kind: 'captcha', message: msg };
    return { kind: 'error', message: msg || `交卷失败(status=${res.status})` };
  }

  async function saveAnswer(route, listJson) {
    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (stopFlag) {
        const e = new Error('已停止');
        e.stopped = true;
        throw e;
      }
      try {
        return await apiPost('/answer/saveStudentAnswer', { stuExamAnswer: listJson, recruitId: route.recruitId });
      } catch (e) {
        if (e && (e.auth || e.fatal)) throw e;
        lastErr = e;
        if (attempt < 2) {
          const okWait = await sleepInterruptible(600 * (attempt + 1) + Math.floor(rand(0, 400)));
          if (!okWait) {
            const se = new Error('已停止');
            se.stopped = true;
            throw se;
          }
        }
      }
    }
    throw lastErr || new Error('保存答案失败');
  }

  async function sleepInterruptible(ms) {
    const until = now() + ms;
    while (now() < until) {
      if (stopFlag) return false;
      await sleep(Math.min(120, Math.max(0, until - now())));
    }
    return !stopFlag;
  }

  // ==================== 已作答回填 ====================
  async function loadExistingAnswers(route, leaves) {
    const map = {};
    let has = null;
    try {
      has = await apiPost('/answer/hasAnswer', { recruitId: route.recruitId, examId: route.examId, stuExamId: route.stuExamId });
    } catch (e) {
      if (e && (e.auth || e.fatal)) throw e;
      return map;
    }
    const rt0 = has && has.rt;
    if (!(Number(rt0) === 1 || rt0 === true)) return map;
    try {
      const ids = leaves.map((l) => l.eid).join(',');
      const ans = await apiPost('/answer/getStuAnswerInfoNew', {
        recruitId: route.recruitId,
        examId: route.examId,
        stuExamId: route.stuExamId,
        schoolId: route.schoolId,
        courseId: route.courseId,
        questionIds: ids,
      });
      const rt = ans && ans.rt && typeof ans.rt === 'object' ? ans.rt : null;
      if (!rt) return map;
      // rt 可能是 {eid: {...}} 映射，也可能是数组（元素带 questionId/eid）
      if (Array.isArray(rt)) {
        for (const it of rt) {
          if (!it || typeof it !== 'object') continue;
          const eid = it.eid != null ? it.eid : it.questionId != null ? it.questionId : it.id;
          if (eid == null) continue;
          if (it.answer != null && String(it.answer) !== '') map[String(eid)] = it;
        }
      } else {
        for (const key of Object.keys(rt)) {
          const it = rt[key];
          if (!it || typeof it !== 'object') continue;
          const eid = it.eid != null ? it.eid : it.questionId != null ? it.questionId : key;
          if (eid == null) continue;
          if (it.answer != null && String(it.answer) !== '') map[String(eid)] = it;
        }
      }
    } catch (e) {
      if (e && (e.auth || e.fatal)) throw e;
    }
    return map;
  }

  function hasExisting(entry) {
    return !!(entry && entry.answer != null && String(entry.answer) !== '');
  }

  // ==================== 交卷后回查（得分 + 每题对错） ====================
  async function fetchFeedback(route) {
    const out = { score: null, map: {} };
    try {
      const look = await apiPost('/student/lookHomework', {
        recruitId: route.recruitId,
        studentExamId: route.stuExamId,
        examId: route.examId,
        schoolId: route.schoolId,
        courseId: route.courseId,
      });
      if (!look || !look.rt) return out;
      if (look.rt.score !== undefined && look.rt.score !== null && look.rt.score !== '') out.score = look.rt.score;
      if (look.rt.examEndTime) out.examEndTime = look.rt.examEndTime;
      const base = look.rt.examBase || null;
      const leaves = base ? flattenPaper(base) : [];
      const ids = leaves.map((l) => l.eid).filter(Boolean).join(',');
      if (!ids) return out;
      const ans = await apiPost('/answer/getStuAnswerInfo', {
        recruitId: route.recruitId,
        stuExamId: route.stuExamId,
        examId: route.examId,
        schoolId: route.schoolId,
        courseId: route.courseId,
        questionIds: ids,
      });
      const rt = ans && ans.rt && typeof ans.rt === 'object' ? ans.rt : null;
      if (rt) {
        const put = (it, keyEid) => {
          if (!it || typeof it !== 'object') return;
          const eid = it.eid != null ? it.eid : it.questionId != null ? it.questionId : it.id != null ? it.id : keyEid;
          if (eid == null) return;
          out.map[String(eid)] = { info: it, leaf: leaves.find((l) => l.eid === String(eid)) || null };
        };
        if (Array.isArray(rt)) rt.forEach((it) => put(it, null));
        else Object.keys(rt).forEach((k) => put(rt[k], k));
      }
    } catch (e) {
      if (e && (e.auth || e.fatal)) throw e;
      out.error = String((e && e.message) || e);
    }
    return out;
  }

  // ==================== 主流程 ====================
  async function runAll(payload) {
    const route = parseRoute();
    if (!route) throw new Error('当前不是作业/章节测试做题页');
    lastRouteKey = routeKey(route);
    const submitEnabled = !(payload && payload.submit === false);
    state.submitEnabled = submitEnabled;

    setPhase('scanning', '正在打开试卷…');
    try {
      sessionStorage.setItem('recruitId', String(route.recruitId));
    } catch (e) {}

    const open = await apiPost('/student/doHomework', {
      recruitId: route.recruitId,
      examId: route.examId,
      studentExamId: route.stuExamId,
      schoolId: route.schoolId,
      courseId: route.courseId,
    });
    const ov = classifyOpenResponse(open);
    if (ov.kind === 'captcha') {
      setPhase('captcha', `打开试卷需要安全验证：${ov.message}。请在页面刷新或完成验证后再点「一键作答」`);
      return;
    }
    if (ov.kind === 'closed') {
      state.submitted = true;
      setPhase('done', ov.message);
      return;
    }
    if (ov.kind === 'auth') throw new Error(ov.message);
    if (ov.kind !== 'ok') throw new Error(ov.message);

    const examBase = ov.rt.examBase;
    state.paperName = stripHtml(examBase.name || '') || '作业';
    const leaves = flattenPaper(examBase);
    state.total = leaves.length;
    if (!leaves.length) throw new Error('试卷中没有可作答的题目');
    stateLog(`已读取试卷「${clip(state.paperName, 30)}」共 ${leaves.length} 题`);

    const existing = await loadExistingAnswers(route, leaves);
    state.skipped = leaves.filter((l) => hasExisting(existing[l.eid])).length;
    state.answered = state.skipped;
    if (state.skipped) stateLog(`检测到 ${state.skipped} 题已作答，将自动跳过`);

    const list = readCachedList(route.stuExamId);
    const bank = loadBank();
    const answeredNow = [];
    const total = leaves.length;
    const noAi = state.noAi;

    // 先尝试“直接抓答案”：① 试卷数据自带的标准答案字段；② 平台查看解析接口 getAllQuesitonAnalysis
    const platformMap = {};
    let platHintCount = 0;
    for (const leaf of leaves) {
      if (!leaf.hintRaw) continue;
      const p = parseRawForLeaf(leaf.hintRaw, leaf, '');
      if (p) {
        platformMap[leaf.eid] = p;
        platHintCount++;
      }
    }
    if (platHintCount) stateLog(`试卷数据自带 ${platHintCount} 题答案，优先直接使用`);
    let platFromApi = { map: {}, count: 0 };
    if (leaves.some((l) => isSupported(l.type))) {
      try {
        platFromApi = await fetchPlatformAnswers(route, leaves);
      } catch (e) {
        if (e && (e.auth || e.fatal)) throw e;
      }
    }
    if (platFromApi.count) {
      let added = 0;
      for (const k of Object.keys(platFromApi.map)) {
        if (!platformMap[k]) {
          platformMap[k] = platFromApi.map[k];
          added++;
        }
      }
      if (added) stateLog(`平台解析接口抓到 ${added} 题标准答案，将直接使用（不调用 AI）`);
      else log('平台解析接口返回答案，但本卷题目已由试卷自带答案覆盖');
    } else {
      log('平台解析接口未返回可用标准答案（首做未提交的试卷通常不返回解析），将使用答案库 / AI');
    }

    if (state.skipped < total) setPhase('running', '正在作答…');

    for (let i = 0; i < leaves.length; i++) {
      const leaf = leaves[i];
      const idx = i + 1;
      state.index = idx;
      if (stopFlag) break;
      if (hasExisting(existing[leaf.eid])) continue;

      if (!isSupported(leaf.type)) {
        state.unsupported++;
        stateLog(`第 ${idx} 题题型「${leaf.typeName || typeLabel(leaf.type)}」暂不支持自动作答，已跳过`);
        continue;
      }
      if (isChoice(leaf.type) && !leaf.options.length) {
        state.failed++;
        stateLog(`第 ${idx} 题（${typeLabel(leaf.type)}）缺少选项数据，已跳过`);
        continue;
      }

      state.currentIndex = idx;
      state.currentType = leaf.typeName || typeLabel(leaf.type);
      state.message = `正在作答第 ${idx}/${total} 题（${state.currentType}）`;

      const qkey = qKeyOf(leaf);
      let parsed = null;
      let fromBank = false;
      let fromPlatform = false;
      if (platformMap[leaf.eid]) {
        parsed = platformMap[leaf.eid];
        fromPlatform = true;
        state.platformHits++;
      } else {
        parsed = answerFromBank(bank[qkey], leaf);
        if (parsed) {
          fromBank = true;
          state.bankHits++;
        }
      }
      if (!parsed) {
        if (noAi) {
          state.failed++;
          stateLog(`第 ${idx} 题未抓到答案（已开启「仅抓答案不调用 AI」），已跳过`);
          continue;
        }
        try {
          parsed = await solveLeaf(leaf, bank[qkey] || null);
        } catch (e) {
          if (e && e.parse) {
            state.failed++;
            stateLog(`第 ${idx} 题 AI 回复无法解析，已跳过：${clip(e.message, 60)}`);
            continue;
          }
          throw e;
        }
        state.usedAI++;
      }
      if (stopFlag) break;

      const item = buildSaveItem(route, leaf, parsed);
      if (!item) {
        state.failed++;
        stateLog(`第 ${idx} 题未能生成有效答案，已跳过`);
        continue;
      }

      upsertItem(list, item);
      writeCachedList(route.stuExamId, list);

      let res = null;
      try {
        // 注意：saveStudentAnswer 只允许单题保存（数组长度 > 1 会被平台拒绝：「禁止批量保存答案」），
        // 本地缓存 stuExamAnswer 仍保存累计数组供页面回显，但请求体只提交当前这一题
        res = await saveAnswer(route, JSON.stringify([item]));
      } catch (e) {
        if (e && e.stopped) break;
        throw e;
      }
      const sv = classifySaveResponse(res);
      if (sv.kind === 'ok') {
        state.saved++;
        state.answered++;
        writeAchieveCount(route.stuExamId, state.answered);
        answeredNow.push({ leaf, parsed, qkey });
        const entry = bank[qkey] || { t: leaf.type, stem: clip(leaf.stem, 80), wrong: [] };
        entry.t = leaf.type;
        entry.stem = clip(leaf.stem, 80);
        entry.c = contentsOf(leaf, parsed);
        entry.at = now();
        if (fromPlatform) entry.ok = true;
        if (fromPlatform && Array.isArray(entry.wrong) && entry.wrong.length) entry.wrong = [];
        if (entry.ok === undefined) entry.ok = null;
        if (!Array.isArray(entry.wrong)) entry.wrong = [];
        bank[qkey] = entry;
        saveBank(bank);
        stateLog(`第 ${idx}/${total} 题已保存${fromPlatform ? '（平台答案 ✓）' : fromBank ? '（答案库命中 ✓）' : ''}`);
        if (i < leaves.length - 1) {
          const okWait = await sleepInterruptible(rand(900, 2000));
          if (!okWait) break;
        }
      } else if (sv.kind === 'captcha') {
        setPhase(
          'captcha',
          `第 ${idx} 题保存被安全验证拦截：${sv.message}。请在页面点击任意题目选项触发并完成滑块/点选验证（或刷新页面），然后点「继续」/「一键作答」，已保存的题目会自动跳过`
        );
        return;
      } else if (sv.kind === 'submitted') {
        state.submitted = true;
        setPhase('done', '试卷已提交，不能继续答题');
        return;
      } else if (sv.kind === 'backoff') {
        setPhase('error', '平台提示操作异常（需退避），请稍等一段时间后再试');
        return;
      } else if (sv.kind === 'auth') {
        setPhase('error', '登录状态已失效，请刷新页面重新登录');
        return;
      } else {
        setPhase('error', `第 ${idx} 题保存失败：${sv.message}`);
        return;
      }
    }

    if (stopFlag) {
      setPhase('stopped', `已停止：已作答并保存 ${state.answered}/${total} 题${submitEnabled ? '，未交卷' : ''}`);
      return;
    }

    if (!submitEnabled) {
      setPhase(
        'done',
        `已完成作答并保存 ${state.answered}/${total} 题（按设置只保存不交卷，请在页面核对后手动提交）` +
          (state.unsupported ? `；${state.unsupported} 题题型不支持已跳过` : '')
      );
      return;
    }
    if (state.answered <= 0 || (noAi && state.saved === 0)) {
      setPhase('error', noAi ? '未抓到任何答案（已开启「仅抓答案不调用 AI」），未交卷' : '没有已作答的题目可提交');
      return;
    }

    setPhase('submitting', '正在交卷…');
    // 每题已单独保存成功，这里直接交卷（平台禁止批量保存多题答案，不能再整体保存累计数组）
    let score = null;
    {
      let sres = null;
      try {
        sres = await apiPost('/answer/submit', {
          recruitId: route.recruitId,
          examId: route.examId,
          stuExamId: route.stuExamId,
          achieveCount: state.answered,
        });
      } catch (e) {
        if (e && e.fatal) throw e;
        setPhase('error', `交卷失败：${(e && e.message) || e}`);
        return;
      }
      const sv = classifySubmitResponse(sres);
      if (sv.kind === 'ok') {
        state.submitted = true;
        score = sv.score;
        stateLog(`交卷成功${score != null ? '，得分 ' + score : ''}`);
      } else if (sv.kind === 'already') {
        state.submitted = true;
        stateLog('试卷此前已提交，改为读取已有成绩');
      } else if (sv.kind === 'captcha') {
        setPhase('captcha', `交卷被安全验证拦截：${sv.message}。请在页面完成验证后再点「继续」`);
        return;
      } else {
        setPhase('error', `交卷失败：${sv.message}`);
        return;
      }
    }

    // 回查得分与每题对错，回写答案库
    setPhase('feedback', '已交卷，正在读取得分与对错…');
    const fb = await fetchFeedback(route);
    if (fb.score != null) score = fb.score;
    state.score = score;
    let right = 0;
    let wrong = 0;
    for (const a of answeredNow) {
      const info = fb.map[a.leaf.eid] && fb.map[a.leaf.eid].info;
      if (!info) continue;
      const cur = info.isCurrent;
      const isRight = cur === 1 || cur === '1' || (cur == null && Number(info.score) > 0);
      const isWrong = cur === 0 || cur === '0' || (cur == null && info.score != null && Number(info.score) === 0);
      const entry = bank[a.qkey];
      if (!entry) continue;
      if (isRight) {
        right++;
        entry.ok = true;
        entry.c = contentsOf(a.leaf, a.parsed);
        entry.at = now();
      } else if (isWrong) {
        wrong++;
        entry.ok = false;
        entry.wrong = appendWrong(entry.wrong, contentsOf(a.leaf, a.parsed));
        entry.at = now();
      }
    }
    // 交卷后再试一次平台解析接口：已提交/可查看解析的卷子通常能拿到全部标准答案，用来补全答案库
    try {
      const platAfter = await fetchPlatformAnswers(route, leaves);
      if (platAfter.count) {
        let filled = 0;
        for (const leaf of leaves) {
          const p = platAfter.map[leaf.eid];
          if (!p) continue;
          const qk = qKeyOf(leaf);
          const c = contentsOf(leaf, p);
          if (!c.length) continue;
          const entry = bank[qk] || { t: leaf.type, stem: clip(leaf.stem, 80), wrong: [] };
          entry.t = leaf.type;
          entry.stem = clip(leaf.stem, 80);
          entry.c = c;
          entry.ok = true;
          entry.at = now();
          if (!Array.isArray(entry.wrong)) entry.wrong = [];
          bank[qk] = entry;
          filled++;
        }
        if (filled) {
          saveBank(bank);
          stateLog(`平台解析接口回填答案库 ${filled} 题标准答案（下次可直接命中）`);
        }
      }
    } catch (e) {
      if (e && (e.auth || e.fatal)) throw e;
    }
    saveBank(bank);
    state.right = right;
    state.wrong = wrong;

    const scoreText = state.score != null && state.score !== '' ? `，得分 ${state.score}` : '';
    const fbText = right || wrong ? `，回查：对 ${right} 题 / 错 ${wrong} 题` : '';
    const skipText = state.unsupported ? `（${state.unsupported} 题题型不支持已跳过）` : '';
    const failedText = state.failed ? (noAi ? `（${state.failed} 题未抓到答案）` : `（${state.failed} 题失败）`) : '';
    setPhase('done', `完成：作答 ${state.answered}/${total} 题${skipText}${failedText}，已交卷${scoreText}${fbText}`);
  }

  // ==================== 状态重置 / 启动 / 停止 ====================
  function resetState(payload) {
    state.active = true;
    state.phase = 'scanning';
    state.message = '准备开始…';
    state.paperName = '';
    state.total = 0;
    state.index = 0;
    state.answered = 0;
    state.saved = 0;
    state.skipped = 0;
    state.failed = 0;
    state.unsupported = 0;
    state.currentIndex = 0;
    state.currentType = '';
    state.score = null;
    state.submitted = false;
    state.submitEnabled = !(payload && payload.submit === false);
    state.usedAI = 0;
    state.bankHits = 0;
    state.platformHits = 0;
    state.noAi = Boolean(payload && payload.noAi);
    state.right = null;
    state.wrong = null;
    state.logs = [];
    state.startedAt = now();
    state.finishedAt = 0;
  }

  function resetToIdle() {
    state.active = false;
    state.phase = 'idle';
    state.message = '';
    state.paperName = '';
    state.total = 0;
    state.index = 0;
    state.answered = 0;
    state.saved = 0;
    state.skipped = 0;
    state.failed = 0;
    state.unsupported = 0;
    state.currentIndex = 0;
    state.currentType = '';
    state.score = null;
    state.submitted = false;
    state.usedAI = 0;
    state.bankHits = 0;
    state.platformHits = 0;
    state.noAi = false;
    state.right = null;
    state.wrong = null;
    state.logs = [];
    state.startedAt = 0;
    state.finishedAt = 0;
  }

  function start(payload) {
    if (running) return { ok: true, started: false, state: snapshot() };
    const route = parseRoute();
    if (!route) {
      return { ok: false, reason: 'not_homework_page', error: '当前不是作业/章节测试做题页（onlineexamh5new.zhihuishu.com/stuExamWeb.html#/webExamList/dohomework/...）' };
    }
    const { keyFn, encFn } = getCrypto();
    if (!keyFn || !encFn) {
      return { ok: false, reason: 'no_encrypt', error: '页面加密函数尚未就绪，请刷新页面后再试' };
    }
    const p = payload || {};
    stopFlag = false;
    running = true;
    keyCache = null;
    resetState(p);
    stateLog(`启动：${state.submitEnabled ? '作答后自动交卷' : '只保存不交卷'}`);
    (async () => {
      try {
        await runAll(p);
      } catch (e) {
        if (e && e.stopped) {
          setPhase('stopped', `已停止：已作答并保存 ${state.answered}/${state.total} 题`);
        } else if (e && e.auth) {
          setPhase('error', e.message || '登录状态已失效，请刷新页面重新登录');
        } else if (e && e.fatal) {
          setPhase('error', String(e.message || e));
        } else if (e && e.ai) {
          setPhase('error', `AI 答题失败：${String((e && e.message) || e).slice(0, 160)}`);
        } else {
          setPhase('error', String((e && e.message) || e).slice(0, 200));
        }
      } finally {
        if (state.phase === 'scanning' || state.phase === 'running' || state.phase === 'submitting' || state.phase === 'feedback') {
          if (stopFlag) setPhase('stopped', `已停止：已作答并保存 ${state.answered}/${state.total} 题`);
          else setPhase('done', state.message || '完成');
        }
        if (!state.finishedAt) state.finishedAt = now();
        state.active = false;
        running = false;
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

  // 路由切换（换了一份作业/退出做题页）时，若当前无任务则把旧状态清空
  window.addEventListener('hashchange', () => {
    const k = routeKey(parseRoute());
    if (k !== lastRouteKey) {
      lastRouteKey = k;
      if (!running) resetToIdle();
    }
  });

  // ==================== 与 ISOLATED world（homework-app.js）同步桥 ====================
  const REQ_EVENT = '__zhs_homework_req__';
  const REQ_ATTR = 'data-zhs-homework-req';
  const RES_ATTR = 'data-zhs-homework-res';

  function execCmd(cmd, payload) {
    switch (cmd) {
      case 'ping':
        return { ok: true, page: !!parseRoute() };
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

  lastRouteKey = routeKey(parseRoute());
  log('作业/章节测试做题页作答模块已就绪');
})();
