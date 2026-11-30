// 纯函数工具层：不依赖 chrome / DOM，便于在 Node 里直接测试。

const TRACKING_PARAMS = new Set([
  'gclid', 'fbclid', 'msclkid', 'yclid', 'spm', 'scm',
  'share_source', 'share_medium', 'vd_source', 'mpshare', 'wfr', 'isappinstalled'
]);

// 默认排除的敏感站点：邮箱、支付、网银、政务。用户可在设置页增删。
export const DEFAULT_BLACKLIST = [
  'mail.google.com', 'outlook.live.com', 'outlook.office.com',
  'mail.qq.com', 'mail.163.com', 'mail.126.com',
  'web.whatsapp.com', 'web.telegram.org',
  'alipay.com', 'paypal.com',
  'icbc.com.cn', 'ccb.com', 'boc.cn', 'abchina.com', 'cmbchina.com', 'psbc.com',
  'chs.chsi.com.cn', '12306.cn'
];

export function dayKey(ts = Date.now()) {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function dayRange(day) {
  const [y, m, d] = String(day).split('-').map(Number);
  const start = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
  return [start, start + 24 * 60 * 60 * 1000];
}

export function formatClock(ts) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function formatDuration(ms) {
  const n = Math.max(0, Number(ms) || 0);
  if (n <= 0) return '0秒';
  if (n < 60 * 1000) return `${Math.max(1, Math.round(n / 1000))}秒`;
  const minutes = Math.round(n / 60000);
  if (minutes < 60) return `${minutes}分`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours}小时${rest}分` : `${hours}小时`;
}

export function prettyDate(day) {
  const [y, m, d] = String(day).split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return `${m}月${d}日 周${'日一二三四五六'[dt.getDay()]}`;
}

export function domainOf(url) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function normalizeUrl(raw) {
  try {
    const u = new URL(raw);
    u.hash = '';
    for (const key of [...u.searchParams.keys()]) {
      if (/^utm_/i.test(key) || TRACKING_PARAMS.has(key.toLowerCase())) u.searchParams.delete(key);
    }
    let s = u.toString();
    if (s.endsWith('?')) s = s.slice(0, -1);
    return s;
  } catch {
    return String(raw || '');
  }
}

export function isRecordableUrl(url, blacklist = []) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (!/^https?:$/.test(u.protocol)) return false;
  const host = u.hostname.toLowerCase();
  if (!host) return false;
  return !blacklist.some((b) => {
    const item = String(b || '').trim().toLowerCase();
    return item && (host === item || host.endsWith('.' + item));
  });
}

export function truncate(text, max = 200) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max) + '…' : s;
}

export function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, Number(n) || 0));
}

export function isHttpUrl(value) {
  return /^https?:\/\//i.test(String(value || ''));
}

// 常见搜索引擎/站内搜索的 URL 模式：host 正则 + 路径前缀 + 参数名
const SEARCH_ENGINES = [
  { host: /(^|\.)google\.[a-z.]+$/, path: '/search', param: 'q' },
  { host: /(^|\.)bing\.com$/, path: '/search', param: 'q' },
  { host: /(^|\.)baidu\.com$/, path: '/s', param: 'wd' },
  { host: /(^|\.)duckduckgo\.com$/, path: '', param: 'q' },
  { host: /(^|\.)sogou\.com$/, path: '/web', param: 'query' },
  { host: /^www\.so\.com$/, path: '/s', param: 'q' },
  { host: /(^|\.)yandex\.[a-z.]+$/, path: '/search', param: 'text' },
  { host: /(^|\.)search\.bilibili\.com$/, path: '', param: 'keyword' },
  { host: /(^|\.)zhihu\.com$/, path: '/search', param: 'q' },
  { host: /(^|\.)github\.com$/, path: '/search', param: 'q' },
  { host: /(^|\.)youtube\.com$/, path: '/results', param: 'search_query' },
  { host: /(^|\.)xiaohongshu\.com$/, path: '/search_result', param: 'keyword' },
  { host: /(^|\.)taobao\.com$/, path: '/search', param: 'q' },
  { host: /(^|\.)jd\.com$/, path: '/search', param: 'keyword' },
  { host: /(^|\.)douban\.com$/, path: '/search', param: 'q' },
  { host: /(^|\.)x\.com$/, path: '/search', param: 'q' },
  { host: /(^|\.)npmjs\.com$/, path: '/search', param: 'q' }
];

/** 从 URL 解析搜索词；不是搜索页时返回 null。 */
export function parseSearchQuery(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  const host = u.hostname.toLowerCase();
  const path = u.pathname.toLowerCase();
  for (const e of SEARCH_ENGINES) {
    if (!e.host.test(host)) continue;
    if (e.path && !path.startsWith(e.path)) continue;
    const raw = u.searchParams.get(e.param);
    if (!raw) continue;
    const query = raw.replace(/\+/g, ' ').trim().slice(0, 80);
    if (query) return { engine: host, query };
  }
  return null;
}
