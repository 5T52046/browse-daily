// Service Worker：记录访问/停留，跑定时任务，代理 AI 请求。
import { dayKey, domainOf, isRecordableUrl, parseSearchQuery } from './lib/util.js';
import * as store from './lib/store.js';
import { chat, testConnection } from './lib/ai.js';
import {
  bucketByDomain,
  buildMapMessages,
  buildReduceMessages,
  parseJsonLoose,
  localReport,
  reportStats
} from './lib/summarize.js';

const ALARM_DAILY = 'bd-daily-report';
const IDLE_CAP_MS = 30 * 60 * 1000; // 单段连续停留上限，避免锁屏/挂机灌水

let active = null; // { url, day, since }
let windowFocused = true;
const tabTrail = new Map(); // tabId -> { url, host, at }，用于记录浏览路径
const generating = new Map();

/* ---------------- 停留时长 ---------------- */

async function flushActive() {
  if (!active) return;
  const { url, day, since } = active;
  active = null;
  const delta = Math.min(Math.max(Date.now() - since, 0), IDLE_CAP_MS);
  if (delta > 1500) {
    try {
      await store.addDuration(day, url, delta);
    } catch (err) {
      console.warn('[bd] 写入停留时长失败', err);
    }
  }
}

async function activateUrl(url) {
  await flushActive();
  if (!windowFocused || !url || !/^https?:/i.test(url)) return;
  const day = dayKey();
  try {
    const page = await store.getPage(day, url);
    if (page) active = { url: page.url, day, since: Date.now() };
  } catch (err) {
    console.warn('[bd] 激活页面失败', err);
  }
}

async function recordVisit(url, title = '', extra = {}) {
  const settings = await store.getSettings();
  if (!isRecordableUrl(url, store.blacklistArray(settings))) return null;
  try {
    const search = parseSearchQuery(url);
    return await store.upsertVisit({ url, title, searchQuery: search?.query || '', ...extra });
  } catch (err) {
    console.warn('[bd] 写入访问记录失败', err);
    return null;
  }
}

/* ---------------- 浏览器事件 ---------------- */

let navChain = Promise.resolve();
chrome.webNavigation.onCommitted.addListener((details) => {
  if (details.frameId !== 0 || !/^https?:/i.test(details.url)) return;
  const url = details.url;
  // 同一标签页 30 分钟内的上一个页面视为来源
  const prev = tabTrail.get(details.tabId);
  const recent = prev && Date.now() - prev.at < 30 * 60 * 1000 && prev.url !== url ? prev : null;
  tabTrail.set(details.tabId, { url, host: domainOf(url), at: Date.now() });
  navChain = navChain
    .then(async () => {
      await flushActive();
      const page = await recordVisit(url, '', {
        fromHost: recent?.host || '',
        fromUrl: recent?.url || ''
      });
      if (page && windowFocused) active = { url: page.url, day: page.day, since: Date.now() };
    })
    .catch((err) => console.warn('[bd] 导航处理失败', err));
});

chrome.tabs.onRemoved.addListener((tabId) => tabTrail.delete(tabId));

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const tab = await chrome.tabs.get(tabId);
    await activateUrl(tab?.url);
  } catch {
    /* tab 可能已关闭 */
  }
});

chrome.tabs.onUpdated.addListener(async (_tabId, info, tab) => {
  if (!info.title || !tab?.url) return;
  const settings = await store.getSettings();
  if (!isRecordableUrl(tab.url, store.blacklistArray(settings))) return;
  try {
    await store.updateTitle(dayKey(), tab.url, info.title);
  } catch (err) {
    console.warn('[bd] 更新标题失败', err);
  }
});

chrome.windows.onFocusChanged.addListener(async (winId) => {
  if (winId === chrome.windows.WINDOW_ID_NONE) {
    windowFocused = false;
    await flushActive();
    return;
  }
  windowFocused = true;
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab?.url) await activateUrl(tab.url);
  } catch {
    /* 忽略 */
  }
});

/* ---------------- 日报生成 ---------------- */

async function mapPool(items, limit, fn) {
  const out = new Array(items.length);
  let index = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const i = index++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

export async function generateReport(day) {
  if (generating.has(day)) return generating.get(day);
  const task = (async () => {
    const settings = await store.getSettings();
    const blacklist = store.blacklistArray(settings);
    const pages = (await store.getPagesByDay(day)).filter((p) => isRecordableUrl(p.url, blacklist));
    const events = await store.getEventsByDay(day);
    const stats = reportStats(pages, events);
    const canUseAi = Boolean(settings.apiKey && settings.model && settings.baseUrl);

    let report;
    if (canUseAi && pages.length) {
      const buckets = bucketByDomain(pages, events, settings.maxBuckets || 10);
      const partials = await mapPool(buckets, 3, async (bucket) => {
        const res = await chat({
          baseUrl: settings.baseUrl,
          apiKey: settings.apiKey,
          model: settings.model,
          messages: buildMapMessages(day, bucket),
          maxTokens: 1200
        });
        const parsed = parseJsonLoose(res.content);
        return parsed
          ? { domain: bucket.domain, ...parsed, url: parsed.url || '' }
          : { domain: bucket.domain, gist: res.content.slice(0, 120), topics: [], highlights: [] };
      });
      const res = await chat({
        baseUrl: settings.baseUrl,
        apiKey: settings.apiKey,
        model: settings.model,
        messages: buildReduceMessages(day, stats, partials, buckets),
        maxTokens: 3000
      });
      const parsed = parseJsonLoose(res.content);
      if (!parsed) throw new Error('AI 返回的不是合法 JSON，换个模型或稍后重试');
      report = {
        day,
        generatedAt: Date.now(),
        mode: 'ai',
        model: settings.model,
        stats,
        summary: parsed.summary || '',
        themes: Array.isArray(parsed.themes) ? parsed.themes : [],
        timeline: Array.isArray(parsed.timeline) ? parsed.timeline : [],
        deepReads: Array.isArray(parsed.deepReads) ? parsed.deepReads : [],
        followUps: Array.isArray(parsed.followUps) ? parsed.followUps : []
      };
    } else {
      report = localReport(day, pages, events);
    }

    await store.saveReport(report);
    return report;
  })().finally(() => generating.delete(day));
  generating.set(day, task);
  return task;
}

/* ---------------- 定时任务 ---------------- */

async function scheduleAlarm() {
  const settings = await store.getSettings();
  await chrome.alarms.clear(ALARM_DAILY);
  if (!settings.autoGenerate) return;
  const [h, m] = String(settings.scheduleTime || '23:30')
    .split(':')
    .map((n) => Number(n) || 0);
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  chrome.alarms.create(ALARM_DAILY, { when: next.getTime(), periodInMinutes: 1440 });
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== ALARM_DAILY) return;
  try {
    await generateReport(dayKey());
  } catch (err) {
    console.warn('[bd] 自动生成日报失败', err);
  }
});

/** 启动时补生成昨天（如果昨天有记录但还没报告）。 */
async function catchUp() {
  try {
    const settings = await store.getSettings();
    const yesterday = dayKey(Date.now() - 86400000);
    const pages = await store.getPagesByDay(yesterday);
    if (!pages.length) return;
    const existing = await store.getReport(yesterday);
    if (existing) return;
    await generateReport(yesterday);
  } catch (err) {
    console.warn('[bd] 补生成失败', err);
  }
}

async function bootstrap() {
  await scheduleAlarm();
  try {
    const settings = await store.getSettings();
    if (settings.keepDays) await store.pruneOld(settings.keepDays);
  } catch (err) {
    console.warn('[bd] 清理旧数据失败', err);
  }
  catchUp();
}

chrome.runtime.onInstalled.addListener(async (details) => {
  await bootstrap();
  if (details.reason === 'install') chrome.runtime.openOptionsPage();
});

chrome.runtime.onStartup.addListener(bootstrap);

/* ---------------- 消息路由 ---------------- */

async function dayBundle(day) {
  const pages = await store.getPagesByDay(day);
  const events = await store.getEventsByDay(day);
  const report = await store.getReport(day);
  return {
    day,
    report,
    stats: reportStats(pages, events),
    pages: pages.map((p) => ({
      id: p.id,
      url: p.url,
      host: p.host,
      title: p.title,
      firstSeen: p.firstSeen,
      lastSeen: p.lastSeen,
      visitCount: p.visitCount,
      durationMs: p.durationMs,
      textLen: p.textLen || 0,
      searchQuery: p.searchQuery || '',
      fromHost: p.fromHost || '',
      readDepth: p.readDepth || 0,
      videoPct: p.videoPct || 0,
      snippet: (p.text || '').slice(0, 160)
    }))
  };
}

async function handleMessage(msg, sender) {
  switch (msg?.type) {
    case 'BD_PAGE': {
      const payload = msg.payload || {};
      const url = sender?.url || payload.url;
      if (!url) return { ok: false, error: '缺少 url' };
      const settings = await store.getSettings();
      if (!isRecordableUrl(url, store.blacklistArray(settings))) return { ok: true, skipped: true };
      const day = dayKey();
      // 内容脚本可能比导航记录更早到达，先确保页面记录存在
      let page = await store.getPage(day, url);
      if (!page) page = await store.upsertVisit({ url, title: payload.title || '' });
      await store.attachContent(day, url, {
        title: payload.title || '',
        text: payload.text || '',
        maxChars: settings.maxChars || 4000
      });
      return { ok: true };
    }
    case 'BD_EVENTS': {
      const payload = msg.payload || {};
      const url = sender?.url || payload.url;
      const events = Array.isArray(payload.events) ? payload.events : [];
      if (!url || !events.length) return { ok: true, count: 0 };
      const day = dayKey();
      const page = await store.getPage(day, url);
      if (!page) return { ok: true, count: 0 };
      const rows = events
        .filter((e) => ['click', 'scroll', 'copy', 'video'].includes(e.type))
        .slice(0, 60)
        .map((e) => ({
          day,
          url: page.url,
          host: page.host,
          type: e.type,
          label: e.label ? String(e.label).slice(0, 80) : '',
          depth: Number(e.depth) || 0,
          chars: Number(e.chars) || 0,
          at: Number(e.at) || Date.now()
        }));
      await store.addEvents(rows);
      const scrolls = rows.filter((r) => r.type === 'scroll').map((r) => r.depth);
      const videos = rows.filter((r) => r.type === 'video').map((r) => r.depth);
      if (scrolls.length || videos.length) {
        await store.updateProgress(day, url, {
          readDepth: scrolls.length ? Math.max(...scrolls) : null,
          videoPct: videos.length ? Math.max(...videos) : null
        });
      }
      return { ok: true, count: rows.length };
    }
    case 'BD_GENERATE':
      return { ok: true, report: await generateReport(msg.day || dayKey()) };
    case 'BD_GET_DAY':
      return { ok: true, ...(await dayBundle(msg.day || dayKey())) };
    case 'BD_TODAY_STATS': {
      const bundle = await dayBundle(dayKey());
      return { ok: true, stats: bundle.stats, reportDay: bundle.report?.day || null };
    }
    case 'BD_TEST_AI': {
      const settings = await store.getSettings();
      const content = await testConnection({
        baseUrl: msg.baseUrl ?? settings.baseUrl,
        apiKey: msg.apiKey ?? settings.apiKey,
        model: msg.model ?? settings.model
      });
      return { ok: true, content };
    }
    case 'BD_SETTINGS_CHANGED':
      await scheduleAlarm();
      return { ok: true };
    case 'BD_OPEN_REPORT':
      await chrome.tabs.create({ url: chrome.runtime.getURL(`report.html?day=${msg.day || dayKey()}`) });
      return { ok: true };
    default:
      return { ok: false, error: `未知消息类型 ${msg?.type || ''}` };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handleMessage(msg, sender)
    .then(sendResponse)
    .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
  return true;
});
