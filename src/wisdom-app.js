/**
 * 智慧树 H5 学习页（studywisdomh5.zhihuishu.com/study/...）ISOLATED world 脚本（v0.9.2）。
 * 负责：HUD 进度面板、与弹窗通信（状态查询 / 启动 / 停止）、同步 MAIN world 状态。
 */
(() => {
  'use strict';
  if (window.__ZHS_WISDOM_APP__) return;
  window.__ZHS_WISDOM_APP__ = true;

  const REQ_EVENT = '__zhs_wisdom_req__';
  const REQ_ATTR = 'data-zhs-wisdom-req';
  const RES_ATTR = 'data-zhs-wisdom-res';

  const W = {
    settings: { enabled: true },
    state: null,
    dismissed: false,
    hud: null,
    hudText: null,
    hudTitle: null,
    hudStop: null,
    hudClose: null,
    syncAt: 0,
    autoTried: false,
  };

  function now() {
    return Date.now();
  }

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

  function batchBusy(w) {
    return Boolean(w && (w.phase === 'scanning' || w.phase === 'running'));
  }

  function statusPayload() {
    const raw = callWorld('getState');
    const has = raw && raw.phase && raw.phase !== 'idle';
    const wisdom = has
      ? {
          phase: raw.phase,
          message: raw.message || '',
          totalLessons: raw.totalLessons || 0,
          todoLessons: raw.todoLessons || 0,
          videoTotal: raw.videoTotal || 0,
          videoIndex: raw.videoIndex || 0,
          lessonName: raw.lessonName || '',
          videoSec: raw.videoSec || 0,
          watched: raw.watched || 0,
          percent: raw.percent || 0,
          blockIndex: raw.blockIndex || 0,
          blockTotal: raw.blockTotal || 0,
          popupAnswered: raw.popupAnswered || 0,
          totalPopupAnswered: raw.totalPopupAnswered || 0,
          doneVideos: raw.doneVideos || 0,
          failedVideos: raw.failedVideos || 0,
          skippedVideos: raw.skippedVideos || 0,
          speed: raw.speed || 0,
          span: raw.span || 0,
          startedAt: raw.startedAt || 0,
          finishedAt: raw.finishedAt || 0,
          logs: Array.isArray(raw.logs) ? raw.logs.slice(-8) : [],
        }
      : null;
    return {
      ok: true,
      platform: 'wisdom',
      href: location.href,
      enabled: W.settings.enabled !== false,
      wisdom,
    };
  }

  // ==================== HUD ====================
  function ensureHud() {
    if (W.hud && W.hud.isConnected) return W.hud;
    const el = document.createElement('div');
    el.id = 'zhs-wisdom-hud';
    el.style.cssText = [
      'position:fixed',
      'right:14px',
      'bottom:14px',
      'z-index:2147483646',
      'width:310px',
      'max-width:calc(100vw - 28px)',
      'background:rgba(17,24,39,.95)',
      'color:#e5e7eb',
      'border:1px solid rgba(34,211,238,.45)',
      'border-radius:10px',
      'padding:10px 12px',
      'font:12px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif',
      'box-shadow:0 8px 24px rgba(0,0,0,.35)',
    ].join(';');

    const head = document.createElement('div');
    head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;';
    const title = document.createElement('strong');
    title.textContent = '智慧树助手 · H5 刷课';
    title.style.cssText = 'font-size:12px;color:#67e8f9;font-weight:600;';
    const btns = document.createElement('div');
    btns.style.cssText = 'display:flex;gap:6px;';
    const stop = document.createElement('button');
    stop.type = 'button';
    stop.dataset.wisdomAct = 'stop';
    stop.textContent = '停止';
    stop.style.cssText =
      'border:0;border-radius:6px;padding:2px 8px;background:#b91c1c;color:#fff;font-size:11px;cursor:pointer;';
    const close = document.createElement('button');
    close.type = 'button';
    close.dataset.wisdomAct = 'close';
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
      const t = ev.target && ev.target.closest ? ev.target.closest('[data-wisdom-act]') : null;
      if (!t) return;
      const act = t.getAttribute('data-wisdom-act');
      if (act === 'stop') {
        callWorld('stop');
        syncState(true);
      } else if (act === 'close') {
        W.dismissed = true;
        renderHud();
      }
    });
    (document.body || document.documentElement).appendChild(el);
    W.hud = el;
    W.hudTitle = title;
    W.hudText = text;
    W.hudStop = stop;
    W.hudClose = close;
    return el;
  }

  function fmtTime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, '0')}`;
  }

  function hudLines(b) {
    const lines = [];
    if (b.phase === 'scanning') {
      lines.push(b.message || '正在读取课程视频与学习进度…');
      if (b.totalLessons) lines.push(`已读取 ${b.totalLessons} 个视频`);
    } else if (b.phase === 'running') {
      lines.push(`视频进度：${b.videoIndex || 0}/${b.videoTotal || 0}${b.doneVideos ? ` · 完成 ${b.doneVideos}` : ''}${b.failedVideos ? ` · 失败 ${b.failedVideos}` : ''}`);
      if (b.lessonName) lines.push(`当前：${String(b.lessonName).slice(0, 34)}`);
      if (b.videoSec) {
        lines.push(`本视频：${fmtTime(b.watched)}/${fmtTime(b.videoSec)}（${b.percent || 0}%）${b.blockTotal ? ` · 第 ${b.blockIndex || 0}/${b.blockTotal} 段` : ''}`);
      }
      lines.push(`弹题：本视频 ${b.popupAnswered || 0} 道 · 累计 ${b.totalPopupAnswered || 0} 道`);
    } else if (b.phase === 'done') {
      lines.push(`已完成 ✓ ${b.message || ''}`);
      if (b.totalPopupAnswered) lines.push(`累计提交弹题 ${b.totalPopupAnswered} 道`);
    } else if (b.phase === 'stopped') {
      lines.push(b.message || '已停止');
    } else if (b.phase === 'error') {
      lines.push(`失败：${b.message || '未知错误'}`);
    }
    return lines;
  }

  function renderHud() {
    const b = W.state;
    const show =
      isWisdomPage() &&
      b &&
      b.phase &&
      b.phase !== 'idle' &&
      (!W.dismissed || batchBusy(b));
    const el = ensureHud();
    if (!show) {
      el.style.display = 'none';
      return;
    }
    W.dismissed = false;
    el.style.display = 'block';
    const busy = batchBusy(b);
    W.hudStop.style.display = busy ? '' : 'none';
    W.hudClose.style.display = busy ? 'none' : '';
    W.hudText.textContent = hudLines(b).join('\n');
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

  // 设置里勾选了「进入 H5 学习页自动刷视频+弹题」时，页面加载后自动开始一次
  function maybeAutoStart() {
    if (W.autoTried) return;
    if (W.settings.enabled === false || W.settings.autoWisdom !== true) return;
    if (!isWisdomPage()) return;
    const st = callWorld('getState');
    if (!st || !st.phase) return;
    if (st.phase !== 'idle') {
      W.autoTried = true;
      return;
    }
    const ping = callWorld('ping');
    if (!ping || !ping.ok) return;
    W.autoTried = true;
    W.dismissed = false;
    callWorld('start', { speed: 6, span: 10 });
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

  function bindMessaging() {
    try {
      chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
        if (!msg) return false;
        if (msg.type === 'ZHS_GET_STATUS') {
          syncState(true);
          sendResponse(statusPayload());
          return false;
        }
        if (msg.type === 'ZHS_WISDOM_START' || msg.type === 'ZHS_WISDOM_STOP') {
          if (!isWisdomPage()) {
            sendResponse({ ok: false, error: '当前不是智慧树 H5 学习页（studywisdomh5.zhihuishu.com/study/...）' });
            return false;
          }
          if (msg.type === 'ZHS_WISDOM_START') {
            if (W.settings.enabled === false) {
              sendResponse({ ok: false, error: '总开关已关闭', status: statusPayload() });
              return false;
            }
            W.dismissed = false;
            const res = callWorld('start', {
              speed: msg.speed || 6,
              span: msg.span || 10,
            });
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
  bindMessaging();
  try {
    window.__ZHS_WISDOM_STATUS__ = () => statusPayload();
  } catch (e) {}
  setInterval(tick, 900);
  tick();
})();
