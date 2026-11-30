// 页面脚本：抽正文 + 记录轻量交互（点击 / 滚动 / 复制字数）。不读取任何输入框内容。
(() => {
  if (window.top !== window) return; // 只在主框架运行

  const MAX_TEXT = 8000;
  const MAX_EVENTS = 80;
  const NOISE = 'script,style,noscript,svg,canvas,iframe,nav,footer,aside,form,[aria-hidden="true"],[role="navigation"],[role="banner"]';

  let sentForHref = '';
  let lastHref = location.href;
  let maxScroll = 0;
  const queue = [];

  function cleanText(raw) {
    return String(raw || '')
      .replace(/\u00a0/g, ' ')
      .replace(/[ \t]+/g, ' ')
      .replace(/\s*\n\s*/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function pickRoot() {
    const candidates = [
      'article',
      '[role="article"]',
      'main',
      '[role="main"]',
      '#content',
      '.article-content',
      '.post-content',
      '.markdown-body'
    ];
    for (const sel of candidates) {
      const el = document.querySelector(sel);
      if (el && (el.innerText || '').length > 300) return el;
    }
    return document.body;
  }

  function extractText() {
    const root = pickRoot();
    if (!root) return '';
    const clone = root.cloneNode(true);
    clone.querySelectorAll(NOISE).forEach((n) => n.remove());
    const text = cleanText(clone.innerText || clone.textContent || '');
    return text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text;
  }

  function send(message) {
    try {
      const p = chrome.runtime.sendMessage(message);
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch {
      /* 扩展被重载时忽略 */
    }
  }

  function sendPage(force = false) {
    if (!force && sentForHref === location.href) return;
    const text = extractText();
    if (text.length < 120) return; // 正文太少就只靠标题，不存噪声
    sentForHref = location.href;
    send({
      type: 'BD_PAGE',
      payload: { url: location.href, title: document.title || '', text }
    });
  }

  function push(ev) {
    if (queue.length >= MAX_EVENTS) return;
    queue.push(ev);
  }

  function flushEvents() {
    if (!queue.length) return;
    const events = queue.splice(0, queue.length);
    send({ type: 'BD_EVENTS', payload: { url: location.href, events } });
  }

  /* ---------- 交互采集 ---------- */

  document.addEventListener(
    'click',
    (e) => {
      const el = e.target?.closest?.('a,button,[role="button"],input[type="submit"]');
      if (!el) return;
      const label = (
        el.getAttribute('aria-label') ||
        el.innerText ||
        el.value ||
        el.getAttribute('title') ||
        ''
      )
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);
      if (!label) return;
      push({ type: 'click', label, at: Date.now() });
    },
    true
  );

  addEventListener(
    'scroll',
    () => {
      const doc = document.documentElement;
      const scrollable = doc.scrollHeight - doc.clientHeight;
      const percent = scrollable > 0 ? Math.round((doc.scrollTop / scrollable) * 100) : 100;
      if (percent > maxScroll + 5) {
        maxScroll = percent;
        push({ type: 'scroll', depth: percent, at: Date.now() });
      }
    },
    { passive: true }
  );

  document.addEventListener('copy', () => {
    const chars = String(window.getSelection?.() || '').trim().length;
    if (chars > 0) push({ type: 'copy', chars, at: Date.now() });
  });

  /* ---------- 生命周期 ---------- */

  let lastVideoPct = 0;

  // 视频观看进度：每 8 秒采样一次，涨幅 ≥10% 才记一条
  function sampleVideo() {
    const videos = [...document.querySelectorAll('video')].filter((v) => v.duration > 0 && isFinite(v.duration));
    if (!videos.length) return;
    const pct = Math.round(Math.max(...videos.map((v) => Math.min(1, v.currentTime / v.duration))) * 100);
    if (pct >= lastVideoPct + 10) {
      lastVideoPct = pct;
      push({ type: 'video', depth: pct, at: Date.now() });
    }
  }

  setInterval(() => {
    sampleVideo();
    flushEvents();
  }, 8000);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flushEvents();
  });
  addEventListener('pagehide', flushEvents);

  // SPA 路由变化后重新抽取正文
  setInterval(() => {
    if (location.href === lastHref) return;
    lastHref = location.href;
    maxScroll = 0;
    setTimeout(() => sendPage(true), 1200);
  }, 1500);

  if (document.readyState === 'complete') {
    sendPage();
  } else {
    addEventListener('load', () => sendPage());
  }
  // 部分站点正文异步渲染，再补一次
  setTimeout(() => sendPage(true), 3500);
})();
