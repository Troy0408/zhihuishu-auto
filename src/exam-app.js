/**
 * 智慧树「知识点练习」H5 自动作答 —— ISOLATED world 适配层（v0.8.3）。
 *
 * 职责：
 *   - 读取 chrome.storage 设置（总开关 enabled + autoExam）
 *   - 通过 window.postMessage 与 exam-world.js（MAIN world）通信
 *   - 在页面右下角展示进度 HUD，并提供「重新执行」「导出诊断」按钮
 *   - 响应 popup 的 ZHS_GET_STATUS / ZHS_SCAN_NOW 消息
 */
(() => {
  'use strict';
  if (window.__ZHS_EXAM_APP__) return;
  window.__ZHS_EXAM_APP__ = true;

  const DEFAULTS = { enabled: true, autoExam: true };
  let settings = { ...DEFAULTS };
  let lastState = null;
  let hud = null;
  let seq = 0;
  let autoRequested = false;
  const pending = new Map();

  function isEnabled() {
    return settings.enabled !== false && settings.autoExam !== false;
  }

  window.addEventListener('message', (ev) => {
    if (!ev || ev.source !== window) return;
    const d = ev.data;
    if (!d || d.__zhs !== 'examResponse') return;
    const p = pending.get(d.id);
    if (p) {
      pending.delete(d.id);
      p(d.result);
    }
  });

  function request(cmd, payload, timeoutMs) {
    return new Promise((resolve) => {
      let id = 0;
      try {
        id = ++seq;
      } catch (e) {
        resolve(null);
        return;
      }
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve(null);
      }, timeoutMs || 3000);
      pending.set(id, (res) => {
        clearTimeout(timer);
        resolve(res);
      });
      try {
        window.postMessage({ __zhs: 'examRequest', id, cmd, payload }, '*');
      } catch (e) {
        clearTimeout(timer);
        pending.delete(id);
        resolve(null);
      }
    });
  }

  async function loadSettings() {
    try {
      const got = await chrome.storage.local.get(['settings']);
      settings = Object.assign({}, DEFAULTS, (got && got.settings) || {});
    } catch (e) {
      settings = { ...DEFAULTS };
    }
  }

  function bindStorage() {
    try {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !changes.settings) return;
        const prev = isEnabled();
        settings = Object.assign({}, DEFAULTS, changes.settings.newValue || {});
        const now = isEnabled();
        request('setEnabled', { enabled: now });
        if (now && !prev) {
          autoRequested = false;
          runAuto(false);
        }
        if (!now && hud) hud.style.display = 'none';
      });
    } catch (e) {}
  }

  // ==================== HUD ====================

  function ensureHud() {
    if (hud && document.documentElement.contains(hud)) return hud;
    const el = document.createElement('div');
    el.id = 'zhs-exam-hud';
    el.style.cssText =
      'position:fixed;right:14px;bottom:14px;z-index:2147483646;min-width:230px;max-width:340px;' +
      'padding:10px 12px;border-radius:10px;background:rgba(17,24,39,.93);color:#fff;' +
      'font:12px/1.6 -apple-system,BlinkMacSystemFont,"Microsoft YaHei",sans-serif;' +
      'box-shadow:0 8px 24px rgba(0,0,0,.3);backdrop-filter:blur(4px);box-sizing:border-box;';
    const head = document.createElement('div');
    head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;';
    const title = document.createElement('b');
    title.textContent = '智慧树助手 · 知识点练习';
    title.style.cssText = 'font-size:12px;color:#93c5fd;font-weight:700;';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.act = 'run';
    btn.textContent = '重新执行';
    btn.style.cssText =
      'border:0;border-radius:6px;padding:2px 8px;background:#2563eb;color:#fff;font-size:11px;cursor:pointer;flex-shrink:0;';
    const dbgBtn = document.createElement('button');
    dbgBtn.type = 'button';
    dbgBtn.dataset.act = 'debug';
    dbgBtn.textContent = '导出诊断';
    dbgBtn.title = '把已抓取到的题目/答案接口字段导出为 zhs-exam-debug.json，用于排查答案解析';
    dbgBtn.style.cssText =
      'border:0;border-radius:6px;padding:2px 8px;background:#374151;color:#e5e7eb;font-size:11px;cursor:pointer;flex-shrink:0;';
    const actions = document.createElement('span');
    actions.style.cssText = 'display:flex;gap:4px;flex-shrink:0;';
    actions.appendChild(dbgBtn);
    actions.appendChild(btn);
    head.appendChild(title);
    head.appendChild(actions);

    const body = document.createElement('div');
    body.dataset.role = 'text';
    body.style.cssText = 'white-space:pre-wrap;word-break:break-word;color:#e5e7eb;';

    el.appendChild(head);
    el.appendChild(body);
    el.addEventListener('click', (ev) => {
      const t = ev.target && ev.target.closest ? ev.target : null;
      if (!t) return;
      if (t.closest('[data-act="run"]')) {
        autoRequested = false;
        runAuto(true);
        return;
      }
      if (t.closest('[data-act="debug"]')) {
        exportDebug();
      }
    });
    (document.body || document.documentElement).appendChild(el);
    hud = el;
    return hud;
  }

  // ==================== 诊断导出 ====================

  function downloadText(name, text) {
    try {
      const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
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
      }, 1500);
      return true;
    } catch (e) {
      return false;
    }
  }

  let debugPanel = null;
  function showDebugPanel(text, downloaded) {
    try {
      if (debugPanel && debugPanel.parentNode) debugPanel.parentNode.removeChild(debugPanel);
    } catch (e) {}
    const wrap = document.createElement('div');
    wrap.id = 'zhs-exam-debug-panel';
    wrap.style.cssText =
      'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);z-index:2147483647;' +
      'width:min(760px,92vw);max-height:82vh;display:flex;flex-direction:column;gap:8px;padding:12px;' +
      'border-radius:10px;background:#111827;color:#e5e7eb;box-shadow:0 12px 40px rgba(0,0,0,.55);' +
      'font:12px/1.6 -apple-system,BlinkMacSystemFont,"Microsoft YaHei",sans-serif;box-sizing:border-box;';
    const tip = document.createElement('div');
    tip.textContent =
      (downloaded ? '已下载 zhs-exam-debug.json（在浏览器下载目录）。' : '') +
      '若没有下载到文件，请在下方文本框 Ctrl+A 全选后 Ctrl+C 复制，把内容发给作者分析：';
    const ta = document.createElement('textarea');
    ta.readOnly = true;
    ta.value = text;
    ta.style.cssText =
      'width:100%;height:300px;resize:vertical;border-radius:6px;border:1px solid #374151;' +
      'background:#0b1220;color:#e5e7eb;font:11px/1.4 Consolas,monospace;padding:6px;box-sizing:border-box;';
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;';
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.textContent = '复制';
    copyBtn.style.cssText =
      'border:0;border-radius:6px;padding:4px 12px;background:#2563eb;color:#fff;font-size:12px;cursor:pointer;';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '关闭';
    closeBtn.style.cssText =
      'border:0;border-radius:6px;padding:4px 12px;background:#374151;color:#e5e7eb;font-size:12px;cursor:pointer;';
    copyBtn.addEventListener('click', () => {
      try {
        ta.focus();
        ta.select();
        const ok = document.execCommand('copy');
        if (!ok && navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text);
        }
        copyBtn.textContent = '已复制';
      } catch (e) {
        try {
          ta.focus();
          ta.select();
        } catch (e2) {}
      }
    });
    closeBtn.addEventListener('click', () => {
      try {
        wrap.remove();
      } catch (e) {}
      debugPanel = null;
    });
    row.appendChild(copyBtn);
    row.appendChild(closeBtn);
    wrap.appendChild(tip);
    wrap.appendChild(ta);
    wrap.appendChild(row);
    (document.body || document.documentElement).appendChild(wrap);
    debugPanel = wrap;
    try {
      ta.focus();
      ta.select();
    } catch (e) {}
  }

  async function exportDebug() {
    const dump = await request('getDebug', null, 8000);
    let text = '';
    let downloaded = false;
    if (dump) {
      try {
        text = JSON.stringify(dump);
      } catch (e) {
        text = '';
      }
    }
    if (!text) {
      text = '未取到诊断数据：请先让自动作答跑一次（或点「重新执行」），再点「导出诊断」。';
    } else {
      downloaded = downloadText('zhs-exam-debug.json', text);
    }
    showDebugPanel(text, downloaded);
  }

  function renderHud(st) {
    if (!st || !st.active || !isEnabled()) {
      if (hud) hud.style.display = 'none';
      return;
    }
    const el = ensureHud();
    el.style.display = 'block';
    const text = el.querySelector('[data-role="text"]');
    if (!text) return;
    const lines = [];
    if (st.examName) lines.push(`知识点：${st.examName}`);
    let msg = st.message || '';
    if (st.phase === 'running' && st.total) msg += `（${st.processed || 0}/${st.total}）`;
    lines.push(msg);
    if (st.total) {
      const extra = [`已保存 ${st.answered || 0}/${st.total}`];
      if (st.known) extra.push(`有答案 ${st.known}`);
      if (st.guessed) extra.push(`猜测 ${st.guessed}`);
      lines.push(extra.join(' · '));
      if (st.guessed && st.guessed >= st.total) lines.push('⚠ 未抓到答案：可点「导出诊断」导出字段数据排查');
    }
    if (st.mastery !== null && st.mastery !== undefined) lines.push(`当前掌握度：${st.mastery}%`);
    if (st.learned) lines.push(`已记住 ${st.learned} 题正确答案（下次遇到同题直接答对）`);
    text.textContent = lines.join('\n');

    // 根据状态微调颜色提示
    try {
      if (st.phase === 'error') text.style.color = '#fca5a5';
      else if (st.phase === 'done') text.style.color = '#86efac';
      else text.style.color = '#e5e7eb';
    } catch (e) {}
  }

  // ==================== 执行 / 轮询 ====================

  async function runAuto(force) {
    if (!isEnabled()) return;
    autoRequested = true;
    const res = await request('auto', { force: Boolean(force) }, force ? 60000 : 8000);
    if (res) lastState = res;
    renderHud(lastState);
  }

  let pollBusy = false;
  async function poll() {
    if (pollBusy) return;
    pollBusy = true;
    try {
      const st = await request('getState', null, 1500);
      if (st) {
        lastState = st;
        renderHud(st);
      }
    } finally {
      pollBusy = false;
    }
  }

  function bindPopupMessages() {
    try {
      chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
        if (!msg) return false;
        if (msg.type === 'ZHS_GET_STATUS') {
          const st = lastState || {};
          sendResponse({
            ok: true,
            platform: 'exam',
            enabled: isEnabled(),
            exam: {
              active: Boolean(st.active),
              phase: st.phase || 'idle',
              message: st.message || '',
              total: st.total || 0,
              processed: st.processed || 0,
              answered: st.answered || 0,
              known: st.known || 0,
              guessed: st.guessed || 0,
              submitted: Boolean(st.submitted),
              mastery: st.mastery !== undefined ? st.mastery : null,
            },
          });
          return false;
        }
        if (msg.type === 'ZHS_SCAN_NOW') {
          poll();
          if (isEnabled() && (!lastState || lastState.phase === 'idle' || lastState.phase === 'error')) {
            runAuto(false);
          }
          sendResponse({ ok: true });
          return false;
        }
        return false;
      });
    } catch (e) {}
  }

  async function init() {
    await loadSettings();
    bindStorage();
    bindPopupMessages();
    await request('setEnabled', { enabled: isEnabled() });
    // 先取一次状态判断是否练习页
    const st0 = await request('getState', null, 2000);
    if (st0) {
      lastState = st0;
      renderHud(st0);
    }
    if (isEnabled()) runAuto(false);
    setInterval(poll, 900);
  }

  init();
})();
