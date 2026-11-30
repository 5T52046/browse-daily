// IndexedDB 存储 + 设置读写。pages 主键为 "day|url"，同一天同一 URL 只占一条。
import { dayKey, domainOf, normalizeUrl, DEFAULT_BLACKLIST } from './util.js';

const DB_NAME = 'browse-daily';
const DB_VERSION = 1;
const MERGE_GAP_MS = 5 * 60 * 1000; // 5 分钟内重新打开视为同一次访问

export const DEFAULT_SETTINGS = {
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  apiKey: '',
  scheduleTime: '23:30',
  autoGenerate: true,
  maxChars: 4000,
  maxBuckets: 10,
  keepDays: 120,
  blacklist: DEFAULT_BLACKLIST.join('\n')
};

let dbPromise = null;

export function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('pages')) {
          const pages = db.createObjectStore('pages', { keyPath: 'id' });
          pages.createIndex('day', 'day');
        }
        if (!db.objectStoreNames.contains('events')) {
          const events = db.createObjectStore('events', { keyPath: 'id', autoIncrement: true });
          events.createIndex('day', 'day');
        }
        if (!db.objectStoreNames.contains('reports')) {
          db.createObjectStore('reports', { keyPath: 'day' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  return dbPromise;
}

function req(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('transaction aborted'));
  });
}

function pageId(day, url) {
  return `${day}|${normalizeUrl(url)}`;
}

/** 记录一次页面访问。同一天同一 URL 复用一条记录。 */
export async function upsertVisit({ url, title = '', ts = Date.now(), searchQuery = '', fromHost = '', fromUrl = '' }) {
  const norm = normalizeUrl(url);
  const day = dayKey(ts);
  const id = pageId(day, norm);
  const db = await openDb();
  const tx = db.transaction('pages', 'readwrite');
  const st = tx.objectStore('pages');
  const getReq = st.get(id);
  let saved = null;
  getReq.onsuccess = () => {
    const prev = getReq.result;
    if (prev) {
      const newVisit = ts - (prev.lastSeen || 0) > MERGE_GAP_MS;
      saved = {
        ...prev,
        lastSeen: Math.max(prev.lastSeen || 0, ts),
        visitCount: (prev.visitCount || 1) + (newVisit ? 1 : 0),
        title: title || prev.title,
        searchQuery: searchQuery || prev.searchQuery || '',
        fromHost: fromHost || prev.fromHost || '',
        fromUrl: fromUrl || prev.fromUrl || ''
      };
    } else {
      saved = {
        id,
        day,
        url: norm,
        host: domainOf(norm),
        title: title || norm,
        firstSeen: ts,
        lastSeen: ts,
        visitCount: 1,
        durationMs: 0,
        text: '',
        textLen: 0,
        searchQuery,
        fromHost,
        fromUrl,
        readDepth: 0,
        videoPct: 0
      };
    }
    st.put(saved);
  };
  await txDone(tx);
  return saved;
}

export async function getPage(day, url) {
  const db = await openDb();
  return req(db.transaction('pages', 'readonly').objectStore('pages').get(pageId(day, url)));
}

export async function updateTitle(day, url, title) {
  if (!title) return;
  const page = await getPage(day, url);
  if (!page) return;
  page.title = title;
  const db = await openDb();
  const tx = db.transaction('pages', 'readwrite');
  tx.objectStore('pages').put(page);
  await txDone(tx);
}

/** 累加停留时长；页面记录不存在时直接忽略，避免产生只有时长的空记录。 */
export async function addDuration(day, url, ms) {
  const delta = Math.max(0, Math.min(Number(ms) || 0, 30 * 60 * 1000));
  if (delta < 1000) return;
  const page = await getPage(day, url);
  if (!page) return;
  page.durationMs = (page.durationMs || 0) + delta;
  const db = await openDb();
  const tx = db.transaction('pages', 'readwrite');
  tx.objectStore('pages').put(page);
  await txDone(tx);
}

/** 保存正文；只保留更长的一份（SPA 后加载的内容更完整）。 */
export async function attachContent(day, url, { title = '', text = '', maxChars = 4000 }) {
  const page = await getPage(day, url);
  if (!page) return null;
  const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, maxChars);
  if (clean.length > (page.textLen || 0)) {
    page.text = clean;
    page.textLen = clean.length;
  }
  if (title) page.title = title;
  const db = await openDb();
  const tx = db.transaction('pages', 'readwrite');
  tx.objectStore('pages').put(page);
  await txDone(tx);
  return page;
}

/** 更新单页进度：阅读深度、视频观看比例（只增不减）。 */
export async function updateProgress(day, url, { readDepth = null, videoPct = null } = {}) {
  const page = await getPage(day, url);
  if (!page) return null;
  if (readDepth != null) page.readDepth = Math.max(page.readDepth || 0, readDepth);
  if (videoPct != null) page.videoPct = Math.max(page.videoPct || 0, videoPct);
  const db = await openDb();
  const tx = db.transaction('pages', 'readwrite');
  tx.objectStore('pages').put(page);
  await txDone(tx);
  return page;
}

/** 批量写入交互事件（点击 / 滚动 / 复制字数 / 视频进度）。 */
export async function addEvents(events) {
  if (!events?.length) return 0;
  const db = await openDb();
  const tx = db.transaction('events', 'readwrite');
  const st = tx.objectStore('events');
  for (const ev of events.slice(0, 100)) st.add(ev);
  await txDone(tx);
  return events.length;
}

export async function getPagesByDay(day) {
  const db = await openDb();
  const list = await req(db.transaction('pages', 'readonly').objectStore('pages').index('day').getAll(day));
  return list.sort((a, b) => a.firstSeen - b.firstSeen);
}

export async function getEventsByDay(day) {
  const db = await openDb();
  return req(db.transaction('events', 'readonly').objectStore('events').index('day').getAll(day));
}

export async function saveReport(report) {
  const db = await openDb();
  const tx = db.transaction('reports', 'readwrite');
  tx.objectStore('reports').put(report);
  await txDone(tx);
}

export async function getReport(day) {
  const db = await openDb();
  return req(db.transaction('reports', 'readonly').objectStore('reports').get(day));
}

export async function getReportDays() {
  const db = await openDb();
  return req(db.transaction('reports', 'readonly').objectStore('reports').getAllKeys());
}

/** 清理超过保留天数的原始记录（报告保留）。 */
export async function pruneOld(keepDays = 120) {
  const cutoff = dayKey(Date.now() - Math.max(7, keepDays) * 86400000);
  const db = await openDb();
  for (const name of ['pages', 'events']) {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(name, 'readwrite');
      const cursorReq = tx.objectStore(name).index('day').openCursor(IDBKeyRange.upperBound(cutoff, true));
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) { cursor.delete(); cursor.continue(); }
      };
      cursorReq.onerror = () => reject(cursorReq.error);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
}

export async function getSettings() {
  const stored = await chrome.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...(stored.settings || {}) };
}

export async function saveSettings(patch) {
  const current = await getSettings();
  const next = { ...current, ...patch };
  await chrome.storage.local.set({ settings: next });
  return next;
}

export function blacklistArray(settings) {
  return String(settings?.blacklist || '')
    .split('\n')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}
