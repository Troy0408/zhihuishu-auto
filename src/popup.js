/**
 * 扩展弹窗：开关 + 选项 + AI 安全验证配置 + 当前页面状态 + 统计。
 */

const PROVIDER_PRESETS = {
  siliconflow: {
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'Qwen/Qwen2.5-VL-72B-Instruct',
  },
  deepseek: {
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-flash',
  },
  dashscope: {
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-vl-max',
  },
  zhipu: {
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4v-flash',
  },
};

const DEFAULTS = {
  enabled: true,
  directComplete: false,
  autoExam: true,
  batchMode: 'once',
  autoBatchExam: false,
  autoBatchVideo: false,
  autoWisdom: false,
  autoHomework: false,
  homeworkSubmit: true,
  homeworkNoAI: false,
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
  aiTextModel: '',
};

const CHECKBOX_FIELDS = [
  'enabled',
  'directComplete',
  'autoExam',
  'autoBatchExam',
  'autoBatchVideo',
  'autoWisdom',
  'autoHomework',
  'homeworkSubmit',
  'homeworkNoAI',
  'mute',
  'autoNext',
  'skipCompleted',
  'keepPlaying',
  'quiz',
  'showBadge',
  'autoCaptcha',
];
const EMPTY_STATS = {
  quizAnswered: 0,
  captchaSolved: 0,
  nextClicked: 0,
  resumeClicked: 0,
  since: Date.now(),
};

let settings = { ...DEFAULTS };
let refreshTimer = 0;

const $ = (id) => document.getElementById(id);

function fmt(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function render() {
  for (const key of CHECKBOX_FIELDS) {
    const el = $(key);
    if (!el) continue;
    // directComplete 是默认关闭的实验功能，未设置过时应为未勾选
    el.checked = key === 'directComplete' ? settings[key] === true : settings[key] !== false;
  }
  const sel = $('answerStrategy');
  if (sel) sel.value = settings.answerStrategy || 'first';
  const bm = $('batchMode');
  if (bm) bm.value = settings.batchMode === 'full' ? 'full' : 'once';

  const prov = $('aiProvider');
  if (prov) prov.value = settings.aiProvider || 'siliconflow';
  const base = $('aiBaseUrl');
  if (base) base.value = settings.aiBaseUrl || DEFAULTS.aiBaseUrl;
  const model = $('aiModel');
  if (model) model.value = settings.aiModel || DEFAULTS.aiModel;
  const textModel = $('aiTextModel');
  if (textModel) textModel.value = settings.aiTextModel || '';
  const key = $('aiApiKey');
  if (key) key.value = settings.aiApiKey || '';

  const wrap = $('aiConfigWrap');
  if (wrap) {
    // AI 配置同时用于安全验证识别与作业/章节测试自动答题，始终展示
    wrap.style.display = 'flex';
  }
}

function readForm() {
  const next = { ...settings };
  for (const key of CHECKBOX_FIELDS) {
    const el = $(key);
    if (el) next[key] = el.checked;
  }
  const sel = $('answerStrategy');
  if (sel) next.answerStrategy = sel.value;
  const bm = $('batchMode');
  if (bm) next.batchMode = bm.value === 'full' ? 'full' : 'once';

  const prov = $('aiProvider');
  if (prov) next.aiProvider = prov.value;
  const base = $('aiBaseUrl');
  if (base) next.aiBaseUrl = base.value.trim();
  const model = $('aiModel');
  if (model) next.aiModel = model.value.trim();
  const textModel = $('aiTextModel');
  if (textModel) next.aiTextModel = textModel.value.trim();
  const key = $('aiApiKey');
  if (key) next.aiApiKey = key.value.trim();

  return next;
}

function persist() {
  settings = readForm();
  const wrap = $('aiConfigWrap');
  if (wrap) {
    wrap.style.display = 'flex';
  }
  const hr = $('homeworkRun');
  if (hr && !hr.disabled) {
    const willSubmit = settings.homeworkSubmit !== false;
    if (settings.homeworkNoAI === true) hr.textContent = willSubmit ? '一键抓答案并交卷' : '一键抓答案（仅保存）';
    else hr.textContent = willSubmit ? '一键作答并交卷' : '一键作答（仅保存）';
  }
  try {
    chrome.storage.local.set({ settings });
  } catch (e) {}
}

function setStatus(kind, text) {
  const dot = $('dot');
  const t = $('statusText');
  if (!dot || !t) return;
  dot.className = `dot ${kind}`;
  t.textContent = text;
  t.title = text;
}

function renderStats(stats) {
  $('quizAnswered').textContent = stats.quizAnswered || 0;
  if ($('captchaSolved')) $('captchaSolved').textContent = stats.captchaSolved || 0;
  $('nextClicked').textContent = stats.nextClicked || 0;
  $('resumeClicked').textContent = stats.resumeClicked || 0;
}

function updateBatchButtons(batch) {
  const busy = Boolean(batch && (batch.phase === 'scanning' || batch.phase === 'running'));
  const task = batch && batch.task === 'video' ? 'video' : 'exam';
  const run = $('batchRun');
  const videoRun = $('batchVideoRun');
  const stop = $('batchStop');
  if (run) {
    run.disabled = busy;
    run.textContent = busy && task === 'exam' ? '刷题中…' : '一键刷有题知识点';
  }
  if (videoRun) {
    videoRun.disabled = busy;
    videoRun.textContent = busy && task === 'video' ? '刷视频中…' : '一键刷视频/知识点';
  }
  if (stop) stop.disabled = !busy;
}

function updateWisdomUI(w) {
  const busy = Boolean(w && (w.phase === 'scanning' || w.phase === 'running'));
  const run = $('wisdomRun');
  const stop = $('wisdomStop');
  if (run) {
    run.disabled = busy;
    run.textContent = busy ? '刷课中…' : '一键刷 H5 视频+弹题';
  }
  if (stop) stop.disabled = !busy;
}

function wisdomStatusInfo(w) {
  const phase = w.phase || 'idle';
  if (phase === 'scanning') {
    return {
      kind: 'warn',
      text: w.totalLessons ? `读取 H5 课程视频：${w.totalLessons} 个…` : w.message || '正在读取课程视频与学习进度…',
    };
  }
  if (phase === 'running') {
    const parts = [`H5 刷视频 ${w.videoIndex || 0}/${w.videoTotal || 0}`];
    if (w.lessonName) parts.push(String(w.lessonName).slice(0, 12));
    if (w.videoSec) parts.push(`${fmt(w.watched)}/${fmt(w.videoSec)} ${w.percent || 0}%`);
    if (w.blockTotal) parts.push(`第${w.blockIndex || 0}/${w.blockTotal}段`);
    if (w.totalPopupAnswered) parts.push(`弹题 ${w.totalPopupAnswered}`);
    if (w.failedVideos) parts.push(`失败 ${w.failedVideos}`);
    return { kind: 'warn', text: parts.join(' · ') };
  }
  if (phase === 'done') {
    return { kind: 'on', text: w.message || 'H5 视频与弹题刷课完成 ✓' };
  }
  if (phase === 'stopped') return { kind: 'warn', text: w.message || 'H5 刷课任务已停止' };
  if (phase === 'error') return { kind: 'off', text: `H5 刷课失败：${w.message || ''}` };
  return null;
}

function batchStatusInfo(b) {
  const phase = b.phase || 'idle';
  const isVideo = b.task === 'video';
  if (phase === 'scanning') {
    if (isVideo) {
      return {
        kind: 'warn',
        text: b.totalNodes ? `读取课程知识点：${b.totalNodes} 个…` : '正在读取课程知识点…',
      };
    }
    return { kind: 'warn', text: `扫描有题知识点 ${b.scanned || 0}/${b.totalNodes || 0}…` };
  }
  if (phase === 'running') {
    if (isVideo) {
      const parts = [`刷视频/知识点 ${b.nodeIndex || 0}/${b.nodeTotal || 0}`];
      if (b.nodeName) parts.push(String(b.nodeName).slice(0, 12));
      if (b.nodeResourceTotal) parts.push(`资源 ${b.nodeResourceDone || 0}/${b.nodeResourceTotal}`);
      if (b.totalResourceDone) parts.push(`已完成 ${b.totalResourceDone}`);
      return { kind: 'warn', text: parts.join(' · ') };
    }
    const parts = [`批量刷题 ${b.nodeIndex || 0}/${b.nodeTotal || 0}`];
    if (b.round > 1) parts.push(`第${b.round}轮`);
    if (b.nodeName) parts.push(String(b.nodeName).slice(0, 12));
    if (b.mastery !== null && b.mastery !== undefined) parts.push(`掌握度 ${b.mastery}%`);
    return { kind: 'warn', text: parts.join(' · ') };
  }
  if (phase === 'done') return { kind: 'on', text: b.message || (isVideo ? '批量刷视频/知识点完成 ✓' : '批量刷题完成 ✓') };
  if (phase === 'stopped') return { kind: 'warn', text: b.message || '批量任务已停止' };
  if (phase === 'error') return { kind: 'off', text: `批量任务失败：${b.message || ''}` };
  return null;
}

function updateHomeworkUI(h) {
  const busy = Boolean(h && ['scanning', 'running', 'submitting', 'feedback'].includes(h.phase));
  const run = $('homeworkRun');
  const stop = $('homeworkStop');
  if (run) {
    run.disabled = busy;
    const willSubmit = h && h.phase && h.phase !== 'idle' && h.submitEnabled === false ? false : settings.homeworkSubmit !== false;
    const noAi = settings.homeworkNoAI === true;
    const idleLabel = noAi
      ? willSubmit
        ? '一键抓答案并交卷'
        : '一键抓答案（仅保存）'
      : willSubmit
        ? '一键作答并交卷'
        : '一键作答（仅保存）';
    if (busy) {
      run.textContent = h.phase === 'submitting' || h.phase === 'feedback' ? '交卷中…' : '作答中…';
    } else if (h && h.phase === 'captcha') {
      run.textContent = '继续作答';
    } else {
      run.textContent = idleLabel;
    }
  }
  if (stop) stop.disabled = !busy;
}

function homeworkStatusInfo(h) {
  const phase = h.phase || 'idle';
  if (phase === 'scanning') {
    return { kind: 'warn', text: h.message || '正在读取试卷题目…' };
  }
  if (phase === 'running') {
    const parts = [`作业作答 ${Math.min(h.index || 0, h.total || 0)}/${h.total || 0}`];
    if (h.currentType) parts.push(String(h.currentType).slice(0, 8));
    parts.push(`已保存 ${h.saved || 0}`);
    if (h.skipped) parts.push(`跳过已答 ${h.skipped}`);
    if (h.platformHits) parts.push(`平台答案 ${h.platformHits}`);
    if (h.usedAI) parts.push(`AI ${h.usedAI}`);
    if (h.bankHits) parts.push(`答案库 ${h.bankHits}`);
    if (h.unsupported) parts.push(`不支持 ${h.unsupported}`);
    if (h.failed) parts.push(`失败 ${h.failed}`);
    return { kind: 'warn', text: parts.join(' · ') };
  }
  if (phase === 'submitting') return { kind: 'warn', text: '正在交卷…' };
  if (phase === 'feedback') return { kind: 'warn', text: '已交卷，正在读取得分与对错…' };
  if (phase === 'captcha') return { kind: 'warn', text: h.message || '需要安全验证：请在页面完成验证后点「继续作答」' };
  if (phase === 'done') return { kind: 'on', text: h.message || '作业作答完成 ✓' };
  if (phase === 'stopped') return { kind: 'warn', text: h.message || '作业作答任务已停止' };
  if (phase === 'error') return { kind: 'off', text: `作业作答失败：${h.message || ''}` };
  return null;
}

function togglePlatformSections(platform) {
  const wa = $('wisdomActions');
  if (wa) wa.style.display = platform === 'wisdom' ? '' : 'none';
  const ha = $('homeworkActions');
  if (ha) ha.style.display = platform === 'homework' ? '' : 'none';
  const ba = document.querySelector('.actions-batch');
  if (ba) ba.style.display = platform === 'wisdom' || platform === 'exam' || platform === 'homework' ? 'none' : '';
}

function renderStatus(resp) {
  if (!resp || !resp.ok) {
    updateBatchButtons(null);
    updateWisdomUI(null);
    updateHomeworkUI(null);
    togglePlatformSections('');
    setStatus('warn', (resp && resp.error) || '当前标签页不是智慧树课程页');
    return;
  }
  if (resp.platform === 'homework') {
    updateBatchButtons(null);
    updateWisdomUI(null);
    togglePlatformSections('homework');
    const h = resp.homework || null;
    updateHomeworkUI(h);
    if (!resp.enabled) {
      setStatus('off', '总开关已关闭');
    } else if (!h || (h.phase === 'idle' && !h.page)) {
      setStatus('warn', '请在作业/章节测试做题页（webExamList/dohomework）使用');
    } else if (h.phase && h.phase !== 'idle') {
      const info = homeworkStatusInfo(h);
      if (info) setStatus(info.kind, info.text);
    } else {
      setStatus('on', '作业/章节测试做题页已连接，点击「一键作答」开始');
    }
    return;
  }
  if (resp.platform === 'wisdom') {
    updateBatchButtons(null);
    updateHomeworkUI(null);
    togglePlatformSections('wisdom');
    const w = resp.wisdom || null;
    updateWisdomUI(w);
    if (!resp.enabled) {
      setStatus('off', '总开关已关闭');
    } else if (w && w.phase && w.phase !== 'idle') {
      const info = wisdomStatusInfo(w);
      if (info) setStatus(info.kind, info.text);
    } else {
      setStatus('on', '智慧树 H5 学习页已连接，点击「一键刷 H5 视频+弹题」开始');
    }
    return;
  }
  updateWisdomUI(null);
  updateHomeworkUI(null);
  togglePlatformSections(resp.platform === 'exam' ? 'exam' : resp.platform === 'new' ? 'new' : 'old');
  if (resp.platform === 'exam') {
    updateBatchButtons(null);
    const ex = resp.exam || {};
    const phase = ex.phase || 'idle';
    if (!resp.enabled) {
      setStatus('off', '知识点练习自动作答已关闭');
    } else if (!ex.active) {
      setStatus('warn', '当前不是 AI 知识点练习页');
    } else if (phase === 'running') {
      setStatus('warn', `知识点练习自动作答中 ${ex.processed || 0}/${ex.total || 0}`);
    } else if (phase === 'submitting') {
      setStatus('warn', `正在提交练习 ${ex.answered || 0}/${ex.total || 0}${ex.guessed ? ` · 猜测 ${ex.guessed}` : ''}`);
    } else if (phase === 'done' || ex.submitted) {
      const msg = ex.message || '';
      const m = ex.mastery !== null && ex.mastery !== undefined && !/掌握度/.test(msg) ? ` · 掌握度 ${ex.mastery}%` : '';
      setStatus('on', `练习已完成 ✓${m}${msg ? ` · ${msg}` : ''}`);
    } else if (phase === 'error') {
      setStatus('off', ex.message || '自动作答失败');
    } else if (phase === 'disabled') {
      setStatus('off', '知识点练习自动作答已关闭');
    } else {
      setStatus('on', ex.message || '知识点练习页已连接，等待执行…');
    }
    return;
  }
  const batch = resp.platform === 'new' ? resp.batch : null;
  updateBatchButtons(batch);
  const batchInfo = batch && batch.phase && batch.phase !== 'idle' ? batchStatusInfo(batch) : null;
  const batchBusy = Boolean(batch && (batch.phase === 'scanning' || batch.phase === 'running'));
  if (batchInfo && (batchBusy || (batch.phase === 'done' || batch.phase === 'stopped' || batch.phase === 'error'))) {
    setStatus(batchInfo.kind, batchInfo.text);
    if (resp.stats) renderStats(resp.stats);
    return;
  }
  const progLabel = resp.platform === 'new' ? '知识点进度' : '结算进度';
  const direct = resp.direct;
  if (direct && direct.enabled && direct.running) {
    setStatus('warn', `直接完成接口调用中 ${direct.processed || 0}/${direct.total || 0}…`);
    if (resp.stats) renderStats(resp.stats);
    return;
  }
  const progTag = resp.curDone
    ? ' · 已完成✓'
    : typeof resp.curPercentage === 'number'
      ? ` · ${progLabel} ${resp.curPercentage}%${resp.replaying ? `(重播第${resp.replayCount || 1}次)` : ''}`
      : '';
  const directTag = direct && direct.enabled ? ' · 直接完成模式' : '';
  if (!resp.enabled) {
    setStatus('off', '总开关已关闭');
  } else if (resp.blocked) {
    setStatus('off', '检测到平台拦截，已停止；关闭插件并重新进入页面');
  } else if (resp.captchaOpen) {
    const tip = resp.captchaErrorHint
      ? `安全验证：${resp.captchaErrorHint}`
      : `正在自动识别安全验证（${resp.captchaPrompt || '点选字符'}）…`;
    setStatus('warn', tip);
  } else if (!resp.hasVideo) {
    setStatus('warn', '已连接页面，但还没找到视频（请进入课程并点播放）');
  } else if (resp.quizOpen) {
    setStatus('warn', `检测到弹题，正在作答… ${fmt(resp.time)} / ${fmt(resp.duration)}${progTag}${directTag}`);
  } else if (resp.paused) {
    setStatus('warn', `视频暂停中 ${fmt(resp.time)} / ${fmt(resp.duration)}${progTag}${directTag}`);
  } else {
    setStatus('on', `播放中 ${fmt(resp.time)} / ${fmt(resp.duration)}${progTag}${directTag}`);
  }
  if (resp.stats) renderStats(resp.stats);
}

async function refreshStatus() {
  let tab = null;
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    tab = tabs && tabs[0];
  } catch (e) {}
  if (!tab || !tab.id) {
    setStatus('off', '没有活动标签页');
    return;
  }
  try {
    const resp = await chrome.tabs.sendMessage(tab.id, { type: 'ZHS_GET_STATUS' });
    renderStatus(resp);
  } catch (e) {
    const url = String(tab.url || '');
    if (/zhihuishu\.com/i.test(url)) {
      setStatus('warn', '已打开智慧树页面，请刷新页面以加载/更新扩展');
    } else {
      setStatus('warn', '当前标签页不是智慧树课程页');
    }
  }
}

async function loadStats() {
  try {
    const { stats } = await chrome.storage.local.get('stats');
    renderStats({ ...EMPTY_STATS, ...(stats || {}) });
  } catch (e) {}
}

function setAiHint(text, cls = '') {
  const hint = $('aiHint');
  if (!hint) return;
  hint.textContent = text;
  hint.className = `ai-hint ${cls}`.trim();
}

async function init() {
  try {
    const { settings: s } = await chrome.storage.local.get('settings');
    settings = { ...DEFAULTS, ...(s || {}) };
  } catch (e) {}

  render();
  await loadStats();
  await refreshStatus();

  for (const key of [...CHECKBOX_FIELDS, 'answerStrategy', 'batchMode']) {
    const el = $(key);
    if (!el) continue;
    el.addEventListener('change', persist);
  }

  $('aiProvider').addEventListener('change', (ev) => {
    const preset = PROVIDER_PRESETS[ev.target.value];
    if (preset) {
      $('aiBaseUrl').value = preset.baseUrl;
      $('aiModel').value = preset.model;
    }
    persist();
  });

  for (const id of ['aiBaseUrl', 'aiModel', 'aiTextModel', 'aiApiKey']) {
    const el = $(id);
    if (!el) continue;
    el.addEventListener('input', persist);
    el.addEventListener('change', persist);
  }

  $('testAi').addEventListener('click', async () => {
    persist();
    const btn = $('testAi');
    btn.disabled = true;
    btn.textContent = '测试中…';
    setAiHint('正在测试视觉模型连通性…');
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'ZHS_TEST_AI_KEY',
        payload: {
          aiBaseUrl: settings.aiBaseUrl,
          aiApiKey: settings.aiApiKey,
          aiModel: settings.aiModel,
        },
      });
      if (res && res.ok) {
        setAiHint(`✓ 连接成功！模型 ${settings.aiModel} 支持图像识别`, 'ok');
      } else {
        setAiHint(`✗ 失败：${(res && res.error) || '未知错误'}`, 'err');
      }
    } catch (e) {
      setAiHint(`✗ 调用异常：${String(e && e.message ? e.message : e)}`, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = '测试';
    }
  });

  async function sendBatchAction(type, extra) {
    let tab = null;
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      tab = tabs && tabs[0];
    } catch (e) {}
    if (!tab || !tab.id) {
      setStatus('warn', '当前标签页不是智慧树课程页');
      return;
    }
    try {
      const res = await chrome.tabs.sendMessage(tab.id, { type, ...(extra || {}) });
      if (res && res.ok) {
        if (type === 'ZHS_BATCH_START') {
          if (extra && extra.task === 'video') {
            setStatus('warn', '批量刷视频/知识点已启动…');
          } else {
            setStatus('warn', extra && extra.mode === 'full' ? '批量刷题已启动（刷到满掌握度）…' : '批量刷题已启动…');
          }
        }
      } else if (res && res.error) {
        setStatus('off', res.error);
      }
    } catch (e) {
      setStatus('warn', '无法连接当前页面，请刷新页面后重试');
    }
    await refreshStatus();
  }

  const batchVideoRunBtn = $('batchVideoRun');
  if (batchVideoRunBtn) {
    batchVideoRunBtn.addEventListener('click', () => {
      persist();
      sendBatchAction('ZHS_BATCH_START', { task: 'video' });
    });
  }
  const batchRunBtn = $('batchRun');
  if (batchRunBtn) {
    batchRunBtn.addEventListener('click', () => {
      persist();
      sendBatchAction('ZHS_BATCH_START', { task: 'exam', mode: settings.batchMode === 'full' ? 'full' : 'once' });
    });
  }
  const batchStopBtn = $('batchStop');
  if (batchStopBtn) {
    batchStopBtn.addEventListener('click', () => {
      sendBatchAction('ZHS_BATCH_STOP');
    });
  }

  async function sendWisdomAction(type, extra) {
    let tab = null;
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      tab = tabs && tabs[0];
    } catch (e) {}
    if (!tab || !tab.id) {
      setStatus('warn', '当前标签页不是智慧树 H5 学习页');
      return;
    }
    try {
      const res = await chrome.tabs.sendMessage(tab.id, { type, ...(extra || {}) });
      if (res && res.ok) {
        if (type === 'ZHS_WISDOM_START') setStatus('warn', 'H5 视频+弹题刷课已启动…');
      } else if (res && res.error) {
        setStatus('off', res.error);
      }
    } catch (e) {
      setStatus('warn', '无法连接当前页面，请刷新页面后重试');
    }
    await refreshStatus();
  }

  const wisdomRunBtn = $('wisdomRun');
  if (wisdomRunBtn) {
    wisdomRunBtn.addEventListener('click', () => {
      persist();
      sendWisdomAction('ZHS_WISDOM_START', { speed: 6, span: 10 });
    });
  }
  const wisdomStopBtn = $('wisdomStop');
  if (wisdomStopBtn) {
    wisdomStopBtn.addEventListener('click', () => {
      sendWisdomAction('ZHS_WISDOM_STOP');
    });
  }

  async function sendHomeworkAction(type, extra) {
    let tab = null;
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      tab = tabs && tabs[0];
    } catch (e) {}
    if (!tab || !tab.id) {
      setStatus('warn', '当前标签页不是作业/章节测试做题页');
      return;
    }
    try {
      const res = await chrome.tabs.sendMessage(tab.id, { type, ...(extra || {}) });
      if (res && res.ok) {
        if (type === 'ZHS_HOMEWORK_START') {
          setStatus('warn', extra && extra.submit === false ? '作业作答已启动（只保存不交卷）…' : '作业作答已启动（作答后自动交卷）…');
        }
      } else if (res && res.error) {
        setStatus('off', res.error);
      }
    } catch (e) {
      setStatus('warn', '无法连接当前页面，请刷新页面后重试');
    }
    await refreshStatus();
  }

  const homeworkRunBtn = $('homeworkRun');
  if (homeworkRunBtn) {
    homeworkRunBtn.addEventListener('click', () => {
      persist();
      sendHomeworkAction('ZHS_HOMEWORK_START', { submit: settings.homeworkSubmit !== false, noAi: settings.homeworkNoAI === true });
    });
  }
  const homeworkStopBtn = $('homeworkStop');
  if (homeworkStopBtn) {
    homeworkStopBtn.addEventListener('click', () => {
      sendHomeworkAction('ZHS_HOMEWORK_STOP');
    });
  }

  $('scan').addEventListener('click', async () => {
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const tab = tabs && tabs[0];
      if (tab && tab.id) await chrome.tabs.sendMessage(tab.id, { type: 'ZHS_SCAN_NOW' });
    } catch (e) {}
    await refreshStatus();
  });

  $('reset').addEventListener('click', async () => {
    try {
      await chrome.storage.local.set({ stats: { ...EMPTY_STATS, since: Date.now() } });
    } catch (e) {}
    renderStats(EMPTY_STATS);
  });

  refreshTimer = setInterval(refreshStatus, 1500);
  window.addEventListener('unload', () => clearInterval(refreshTimer));
}

init();
