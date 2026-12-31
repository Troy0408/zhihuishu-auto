/**
 * 智慧树作业/章节测试 H5 做题页（onlineexamh5new.zhihuishu.com/stuExamWeb.html#/webExamList/dohomework/...）
 * ISOLATED world 脚本（v0.9.5 支持抓平台答案，不调用 AI）。
 * 负责：右下角 HUD 进度面板、与弹窗通信（状态查询 / 开始 / 停止）、同步 MAIN world 状态、
 *       把 MAIN world 的 AI 请求转给 background（ZHS_AI_CHAT）并回传结果。
 */
(() => {
  'use strict';
  if (window.__ZHS_HOMEWORK_APP__) return;
  window.__ZHS_HOMEWORK_APP__ = true;

  const REQ_EVENT = '__zhs_homework_req__';
  const REQ_ATTR = 'data-zhs-homework-req';
  const RES_ATTR = 'data-zhs-homework-res';
  const AI_REQ_EVENT = '__zhs_homework_ai_req__';
  const AI_RES_EVENT = '__zhs_homework_ai_res__';
  const AI_REQ_ATTR = 'data-zhs-homework-ai-req';
  const AI_RES_ATTR = 'data-zhs-homework-ai-res';

  const W = {
    settings: { enabled: true },
    state: null,
    dismissed: false,
    hud: null,
    hudText: null,
    hudTitle: null,
    hudStop: null,
    hudResume: null,
    hudClose: null,
    syncAt: 0,
    autoTried: false,
  };

  function now() {
    return Date.now();
  }

  function isHomeworkPage() {
    try {
      if (!/(^|\.)onlineexamh5new\.zhihuishu\.com$/i.test(location.hostname)) return false;
      return /#\/webExamList\/dohomework\/[^/?#]+\/[^/?#]+\/[^/?#]+\/[^/?#]+\/[^/?#]+/.test(String(location.hash || ''));
    } catch (e) {
      return false;
    }
  }

  function callWorld(cmd, payload = {}) {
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

  function batchBusy(h) {
    return Boolean(h && (h.phase === 'scanning' || h.phase === 'running' || h.phase === 'submitting' || h.phase === 'feedback'));
  }

  function currentOpts() {
    return { submit: W.settings.homeworkSubmit !== false, noAi: W.settings.homeworkNoAI === true };
  }

  function statusPayload() {
    const raw = callWorld('getState');
    const page = isHomeworkPage();
    const has = raw && raw.phase && raw.phase !== 'idle';
    const homework =
      has || page
        ? {
            page,
            active: Boolean(raw && raw.active),
            phase: (raw && raw.phase) || 'idle',
            message: (raw && raw.message) || '',
            paperName: (raw && raw.paperName) || '',
            total: (raw && raw.total) || 0,
            index: (raw && raw.index) || 0,
            answered: (raw && raw.answered) || 0,
            saved: (raw && raw.saved) || 0,
            skipped: (raw && raw.skipped) || 0,
            failed: (raw && raw.failed) || 0,
            unsupported: (raw && raw.unsupported) || 0,
            currentIndex: (raw && raw.currentIndex) || 0,
            currentType: (raw && raw.currentType) || '',
            score: raw && raw.score !== undefined ? raw.score : null,
            submitted: Boolean(raw && raw.submitted),
            submitEnabled: !raw || raw.submitEnabled !== false,
            usedAI: (raw && raw.usedAI) || 0,
            bankHits: (raw && raw.bankHits) || 0,
            platformHits: (raw && raw.platformHits) || 0,
            noAi: Boolean(raw && raw.noAi),
            right: raw && raw.right !== undefined ? raw.right : null,
            wrong: raw && raw.wrong !== undefined ? raw.wrong : null,
            logs: raw && Array.isArray(raw.logs) ? raw.logs.slice(-8) : [],
            startedAt: (raw && raw.startedAt) || 0,
            finishedAt: (raw && raw.finishedAt) || 0,
          }
        : null;
    return {
      ok: true,
      platform: 'homework',
      href: location.href,
      enabled: W.settings.enabled !== false,
      onHomeworkPage: page,
      homework,
    };
  }

  // ==================== HUD ====================
  function ensureHud() {
    if (W.hud && W.hud.isConnected) return W.hud;
    const el = document.createElement('div');
    el.id = 'zhs-homework-hud';
    el.style.cssText = [
      'position:fixed',
      'right:14px',
      'bottom:14px',
      'z-index:2147483646',
      'width:320px',
      'max-width:calc(100vw - 28px)',
      'background:rgba(24,18,43,.95)',
      'color:#ede9fe',
      'border:1px solid rgba(167,139,250,.5)',
      'border-radius:10px',
      'padding:10px 12px',
      'font:12px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif',
      'box-shadow:0 8px 24px rgba(0,0,0,.35)',
    ].join(';');

    const head = document.createElement('div');
    head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;';
    const title = document.createElement('strong');
    title.textContent = '智慧树助手 · 作业作答';
    title.style.cssText = 'font-size:12px;color:#c4b5fd;font-weight:600;';
    const btns = document.createElement('div');
    btns.style.cssText = 'display:flex;gap:6px;';
    const resume = document.createElement('button');
    resume.type = 'button';
    resume.dataset.homeworkAct = 'resume';
    resume.textContent = '继续';
    resume.style.cssText =
      'border:0;border-radius:6px;padding:2px 8px;background:#6d28d9;color:#fff;font-size:11px;cursor:pointer;display:none;';
    const stop = document.createElement('button');
    stop.type = 'button';
    stop.dataset.homeworkAct = 'stop';
    stop.textContent = '停止';
    stop.style.cssText =
      'border:0;border-radius:6px;padding:2px 8px;background:#b91c1c;color:#fff;font-size:11px;cursor:pointer;';
    const close = document.createElement('button');
    close.type = 'button';
    close.dataset.homeworkAct = 'close';
    close.textContent = '关闭';
    close.style.cssText =
      'border:0;border-radius:6px;padding:2px 8px;background:#374151;color:#e5e7eb;font-size:11px;cursor:pointer;';
    btns.appendChild(resume);
    btns.appendChild(stop);
    btns.appendChild(close);
    head.appendChild(title);
    head.appendChild(btns);

    const text = document.createElement('div');
    text.dataset.role = 'text';
    text.style.cssText = 'white-space:pre-wrap;word-break:break-word;color:#ede9fe;font-size:12px;line-height:1.55;';
    el.appendChild(head);
    el.appendChild(text);
    el.addEventListener('click', (ev) => {
      const t = ev.target && ev.target.closest ? ev.target.closest('[data-homework-act]') : null;
      if (!t) return;
      const act = t.getAttribute('data-homework-act');
      if (act === 'stop') {
        callWorld('stop');
        syncState(true);
      } else if (act === 'close') {
        W.dismissed = true;
        renderHud();
      } else if (act === 'resume') {
        W.dismissed = false;
        callWorld('start', currentOpts());
        syncState(true);
      }
    });
    (document.body || document.documentElement).appendChild(el);
    W.hud = el;
    W.hudTitle = title;
    W.hudText = text;
    W.hudStop = stop;
    W.hudResume = resume;
    W.hudClose = close;
    return el;
  }

  function hudLines(h) {
    const lines = [];
    const total = h.total || 0;
    if (h.phase === 'scanning') {
      lines.push(h.message || '正在读取试卷题目…');
    } else if (h.phase === 'running') {
      lines.push(`作答进度：${Math.min(h.index || 0, total)}/${total} · 已保存 ${h.saved || 0}${h.skipped ? ` · 已答跳过 ${h.skipped}` : ''}`);
      if (h.paperName) lines.push(`试卷：${String(h.paperName).slice(0, 30)}`);
      if (h.currentType) lines.push(`当前：第 ${h.currentIndex || 0} 题（${h.currentType}）`);
      const extra = [];
      if (h.platformHits) extra.push(`平台答案 ${h.platformHits}`);
      if (h.bankHits) extra.push(`答案库命中 ${h.bankHits}`);
      if (h.usedAI) extra.push(`AI 作答 ${h.usedAI}`);
      if (h.noAi) extra.push('仅抓答案(不调用AI)');
      if (h.unsupported) extra.push(`不支持 ${h.unsupported}`);
      if (h.failed) extra.push(`失败 ${h.failed}`);
      if (extra.length) lines.push(extra.join(' · '));
    } else if (h.phase === 'submitting') {
      lines.push('正在交卷…');
    } else if (h.phase === 'feedback') {
      lines.push('已交卷，正在读取得分与对错…');
    } else if (h.phase === 'captcha') {
      lines.push('⚠ 需要安全验证');
      lines.push(String(h.message || '').slice(0, 160));
    } else if (h.phase === 'done') {
      lines.push(`已完成 ✓ ${h.message || ''}`);
    } else if (h.phase === 'stopped') {
      lines.push(h.message || '已停止');
    } else if (h.phase === 'error') {
      lines.push(`失败：${h.message || '未知错误'}`);
    }
    return lines;
  }

  function renderHud() {
    const h = W.state;
    const show = isHomeworkPage() && h && h.phase && h.phase !== 'idle' && (!W.dismissed || batchBusy(h));
    const el = ensureHud();
    if (!show) {
      el.style.display = 'none';
      return;
    }
    W.dismissed = false;
    el.style.display = 'block';
    const busy = batchBusy(h);
    const captcha = h.phase === 'captcha';
    W.hudStop.style.display = busy ? '' : 'none';
    W.hudResume.style.display = captcha && !busy ? '' : 'none';
    W.hudClose.style.display = busy ? 'none' : '';
    W.hudText.textContent = hudLines(h).join('\n');
  }

  function syncState(force) {
    if (!force && now() - W.syncAt < 600) return;
    W.syncAt = now();
    const st = callWorld('getState');
    if (st) W.state = st;
    renderHud();
  }

  // ==================== 设置与消息 ====================
  function loadSettings() {
    try {
      chrome.storage.local.get('settings', (res) => {
        if (res && res.settings) {
          W.settings = Object.assign({ enabled: true }, res.settings);
        }
        renderHud();
        maybeAutoStart();
      });
    } catch (e) {}
  }

  // 设置里勾选了「进入作业做题页自动作答」时，页面加载后自动开始一次
  function maybeAutoStart() {
    if (W.autoTried) return;
    if (W.settings.enabled === false || W.settings.autoHomework !== true) return;
    if (!isHomeworkPage()) return;
    const st = callWorld('getState');
    if (!st || !st.page) return;
    if (st.phase && st.phase !== 'idle') {
      W.autoTried = true;
      return;
    }
    const ping = callWorld('ping');
    if (!ping || !ping.ok) return;
    W.autoTried = true;
    W.dismissed = false;
    callWorld('start', currentOpts());
    syncState(true);
  }

  function bindStorage() {
    try {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !changes.settings) return;
        const next = changes.settings.newValue || {};
        W.settings = Object.assign({ enabled: true }, next);
        maybeAutoStart();
      });
    } catch (e) {}
  }

  function bindAiBridge() {
    window.addEventListener(AI_REQ_EVENT, () => {
      const host = document.documentElement || document.head || document.body;
      if (!host) return;
      let pkt = null;
      try {
        const raw = host.getAttribute(AI_REQ_ATTR);
        if (raw) {
          host.removeAttribute(AI_REQ_ATTR);
          pkt = JSON.parse(raw);
        }
      } catch (e) {}
      if (!pkt || pkt.id == null) return;
      const reply = (result) => {
        try {
          host.setAttribute(AI_RES_ATTR, JSON.stringify({ id: pkt.id, result: result || { ok: false, error: 'AI 无响应' } }));
          window.dispatchEvent(new Event(AI_RES_EVENT));
        } catch (e) {}
      };
      try {
        chrome.runtime.sendMessage({ type: 'ZHS_AI_CHAT', payload: pkt.payload || {} }, (res) => {
          const err = chrome.runtime.lastError;
          if (err) {
            reply({ ok: false, error: 'AI 后台无响应：' + String(err.message || err) });
          } else {
            reply(res || { ok: false, error: 'AI 无响应' });
          }
        });
      } catch (e) {
        reply({ ok: false, error: '无法连接后台：' + String((e && e.message) || e) });
      }
    });
  }

  function bindMessaging() {
    try {
      chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
        if (!msg) return false;
        if (msg.type === 'ZHS_GET_STATUS') {
          syncState(true);
          sendResponse(statusPayload());
          return false;
        }
        if (msg.type === 'ZHS_HOMEWORK_START' || msg.type === 'ZHS_HOMEWORK_STOP') {
          if (!isHomeworkPage()) {
            sendResponse({ ok: false, error: '当前不是作业/章节测试做题页（onlineexamh5new.zhihuishu.com/... #/webExamList/dohomework/...）' });
            return false;
          }
          if (msg.type === 'ZHS_HOMEWORK_START') {
            if (W.settings.enabled === false) {
              sendResponse({ ok: false, error: '总开关已关闭', status: statusPayload() });
              return false;
            }
            W.dismissed = false;
            const submit = msg.submit !== undefined ? Boolean(msg.submit) : W.settings.homeworkSubmit !== false;
            const noAi = msg.noAi !== undefined ? Boolean(msg.noAi) : W.settings.homeworkNoAI === true;
            const res = callWorld('start', { submit, noAi });
            syncState(true);
            sendResponse({
              ok: !!(res && res.ok !== false),
              result: res || null,
              error: res && res.error ? String(res.error) : '',
              status: statusPayload(),
            });
            return false;
          }
          const res = callWorld('stop');
          syncState(true);
          sendResponse({ ok: true, result: res || null, status: statusPayload() });
          return false;
        }
        return false;
      });
    } catch (e) {}
  }

  function tick() {
    syncState(false);
    maybeAutoStart();
  }

  loadSettings();
  bindStorage();
  bindAiBridge();
  bindMessaging();
  try {
    window.__ZHS_HOMEWORK_STATUS__ = () => statusPayload();
  } catch (e) {}
  setInterval(tick, 900);
  tick();
})();
