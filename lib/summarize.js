// 日报的纯逻辑：统计 → 按站点分桶 → 构造 Map/Reduce 提示词 → 本地兜底报告 → Markdown 导出。
// 不依赖 chrome / DOM，方便单测。
import { formatClock, formatDuration, truncate } from './util.js';

export function reportStats(pages, events = []) {
  const byHost = new Map();
  let totalMs = 0;
  for (const p of pages) {
    const ms = p.durationMs || 0;
    totalMs += ms;
    const host = p.host || '未知站点';
    byHost.set(host, (byHost.get(host) || 0) + ms);
  }
  const topSites = [...byHost.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([host, ms]) => ({ host, ms }));
  return {
    pageCount: pages.length,
    siteCount: byHost.size,
    totalMs,
    clickCount: events.filter((e) => e.type === 'click').length,
    topSites
  };
}

/** 按站点分桶，按停留时长排序；超出的站点合并为「其他」。 */
export function bucketByDomain(pages, events = [], maxBuckets = 10) {
  const map = new Map();
  for (const p of pages) {
    const key = p.host || '未知站点';
    if (!map.has(key)) {
      map.set(key, { domain: key, pages: [], totalMs: 0, clicks: 0, scrollMax: 0 });
    }
    const bucket = map.get(key);
    bucket.pages.push(p);
    bucket.totalMs += p.durationMs || 0;
  }
  for (const ev of events) {
    const bucket = map.get(ev.host);
    if (!bucket) continue;
    if (ev.type === 'click') bucket.clicks += 1;
    if (ev.type === 'scroll') bucket.scrollMax = Math.max(bucket.scrollMax, Number(ev.depth) || 0);
  }
  const all = [...map.values()].sort((a, b) => b.totalMs - a.totalMs);
  for (const b of all) b.pages.sort((a, b2) => a.firstSeen - b2.firstSeen);
  const head = all.slice(0, Math.max(1, maxBuckets));
  const rest = all.slice(Math.max(1, maxBuckets));
  if (rest.length) {
    head.push({
      domain: `其他 ${rest.length} 个站点`,
      pages: rest.flatMap((r) => r.pages),
      totalMs: rest.reduce((s, r) => s + r.totalMs, 0),
      clicks: rest.reduce((s, r) => s + r.clicks, 0),
      scrollMax: Math.max(0, ...rest.map((r) => r.scrollMax)),
      merged: true
    });
  }
  return head;
}

export function bucketWindow(bucket) {
  const first = bucket.pages[0]?.firstSeen;
  const last = bucket.pages[bucket.pages.length - 1]?.lastSeen || first;
  if (!first) return '';
  return `${formatClock(first)}–${formatClock(last)}`;
}

/** 把一个站点桶压成给 AI 的紧凑文本（含时间窗与每条页面的 URL）。 */
export function buildBucketDigest(bucket, perPageChars = 200) {
  const lines = [];
  lines.push(
    `【${bucket.domain}】${bucketWindow(bucket)}｜停留 ${formatDuration(bucket.totalMs)}｜页面 ${bucket.pages.length} 个｜点击 ${bucket.clicks} 次｜最大滚动 ${bucket.scrollMax || 0}%`
  );
  for (const p of bucket.pages.slice(0, 25)) {
    const bits = [`${formatClock(p.firstSeen)} 《${truncate(p.title || p.url, 60)}》`, p.url];
    if (p.searchQuery) bits.push(`搜索「${truncate(p.searchQuery, 20)}」`);
    if (p.fromHost && p.fromHost !== bucket.domain) bits.push(`来自 ${p.fromHost}`);
    if (p.readDepth) bits.push(`阅读 ${p.readDepth}%`);
    if (p.videoPct) bits.push(`视频 ${p.videoPct}%`);
    if (p.durationMs) bits.push(`停留 ${formatDuration(p.durationMs)}`);
    if ((p.visitCount || 1) > 1) bits.push(`打开 ${p.visitCount} 次`);
    if (p.textLen) bits.push(`正文 ${p.textLen} 字`);
    lines.push('- ' + bits.join('｜'));
    if (p.text) lines.push('  正文摘要：' + truncate(p.text, perPageChars));
  }
  if (bucket.pages.length > 25) lines.push(`（另有 ${bucket.pages.length - 25} 个页面未列出）`);
  return lines.join('\n');
}

const JSON_ONLY = '你是一名浏览行为分析助手。只输出合法 JSON，不要输出解释、不要用代码块标记。';

export function buildMapMessages(day, bucket) {
  return [
    { role: 'system', content: JSON_ONLY },
    {
      role: 'user',
      content: [
        `日期：${day}`,
        `下面是我在某一个站点上的浏览片段。请提炼我在这个站点看了什么、关注什么。`,
        ``,
        buildBucketDigest(bucket),
        ``,
        `只输出如下结构的 JSON：`,
        `{"domain":"站点域名","gist":"一句话概括我在这个站点做了什么（40字内）","topics":["关注主题，最多4个"],"highlights":[{"title":"值得回看的页面标题","url":"从材料中原样复制的完整链接（以 http 开头）","why":"为什么值得回看（20字内）"}]}`,
        `要求：不得编造材料里没有的标题或链接，url 必须原样复制材料中以 http 开头的链接；highlights 最多 3 条，可以为空数组。`
      ].join('\n')
    }
  ];
}

export function buildReduceMessages(day, stats, partials, buckets) {
  const byDomain = new Map(buckets.map((b) => [b.domain, b]));
  const digest = partials
    .map((p) => {
      const b = byDomain.get(p.domain);
      const meta = b ? `${bucketWindow(b)}，停留 ${formatDuration(b.totalMs)}，${b.pages.length} 页` : '';
      return `- ${p.domain}${meta ? `（${meta}）` : ''}：${p.gist || ''}${
        p.topics?.length ? `（主题：${p.topics.join('、')}）` : ''
      }`;
    })
    .join('\n');
  const sites = buckets
    .map(
      (b) => `${b.domain}｜${bucketWindow(b)}｜${formatDuration(b.totalMs)}｜${b.pages.length} 页｜点击 ${b.clicks} 次`
    )
    .join('\n');
  const searches = [...new Set(buckets.flatMap((b) => b.pages.map((p) => p.searchQuery)).filter(Boolean))].slice(0, 12);
  const timeRefs = buckets
    .flatMap((b) =>
      b.pages.slice(0, 6).map((p) => `${formatClock(p.firstSeen)} ${b.domain} 《${truncate(p.title || p.url, 40)}》`)
    )
    .slice(0, 40)
    .join('\n');
  return [
    { role: 'system', content: JSON_ONLY },
    {
      role: 'user',
      content: [
        `日期：${day}`,
        `今日总量：${stats.pageCount} 个页面，${stats.siteCount} 个站点，累计约 ${formatDuration(stats.totalMs)}，点击 ${stats.clickCount} 次。`,
        ``,
        `各站点用量（含时间范围）：`,
        sites,
        ``,
        `时间参考（timeline 的 time 只能从这里取）：`,
        timeRefs || '（无）',
        ``,
        `今日搜索（意图线索，可用于归纳主题）：`,
        searches.length ? searches.join('、') : '（无）',
        ``,
        `各站点摘要：`,
        digest,
        ``,
        `请把这些片段合成一份「兴趣摘要」式的浏览日报。只依据上面的材料，不要编造。`,
        `输出 JSON：`,
        `{"summary":"150-250字的总述：今天主要在关注什么、投入在哪、节奏如何","themes":[{"title":"主题名（简短）","detail":"这个主题下我看了什么（60字内）","sites":["涉及的站点"]}],"timeline":[{"time":"HH:MM","text":"按时间顺序的关键动作，最多8条"}],"deepReads":[{"title":"标题","url":"从材料原样复制的 http(s) 链接","why":"为什么值得回看"}],"followUps":["明天可以继续关注的方向，最多3条"]}`,
        `要求：themes 2-4 个；deepReads 最多 5 条且 url 必须原样复制材料中的 http(s) 链接；timeline 的 time 必须来自时间参考，不得输出"未知"。`
      ].join('\n')
    }
  ];
}

/** 容忍模型输出 ```json 包裹、前后寒暄。 */
export function parseJsonLoose(text) {
  if (!text) return null;
  const s = String(text).trim().replace(/^```(?:json)?/i, '').replace(/```\s*$/, '').trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(s.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** 没有配置 AI 时的兜底报告：纯统计 + 时间线，保证日报页永远有内容。 */
export function localReport(day, pages, events = []) {
  const stats = reportStats(pages, events);
  const sorted = [...pages].sort((a, b) => (b.durationMs || 0) - (a.durationMs || 0));
  const top = stats.topSites[0];
  const summary = pages.length
    ? `今天在 ${stats.siteCount} 个站点浏览了 ${stats.pageCount} 个页面，累计约 ${formatDuration(stats.totalMs)}。${
        top ? `停留最久的是 ${top.host}（${formatDuration(top.ms)}）。` : ''
      }`
    : '今天还没有可用的浏览记录。';
  const themes = stats.topSites.slice(0, 3).map((s) => ({
    title: s.host,
    detail: `停留 ${formatDuration(s.ms)}，${pages.filter((p) => p.host === s.host).length} 个页面`,
    sites: [s.host]
  }));
  const timeline = [...pages]
    .sort((a, b) => a.firstSeen - b.firstSeen)
    .slice(0, 20)
    .map((p) => ({
      time: formatClock(p.firstSeen),
      text: `浏览《${truncate(p.title || p.url, 50)}》（${p.host}）`
    }));
  const deepReads = sorted
    .filter((p) => (p.durationMs || 0) >= 3 * 60 * 1000 || (p.textLen || 0) > 2500)
    .slice(0, 6)
    .map((p) => ({ title: p.title || p.url, url: p.url, why: `停留 ${formatDuration(p.durationMs || 0)}` }));
  return {
    day,
    generatedAt: Date.now(),
    mode: 'local',
    model: '',
    stats,
    summary,
    themes,
    timeline,
    deepReads,
    followUps: []
  };
}

export function renderMarkdown(report) {
  const lines = [];
  const mode = report.mode === 'ai' ? `AI（${report.model || '自定义模型'}）` : '本地概览（未配置 AI）';
  lines.push(`# 浏览日报 · ${report.day}`, '');
  lines.push(
    `> ${mode} ｜ 生成于 ${new Date(report.generatedAt || Date.now()).toLocaleString('zh-CN')} ｜ ` +
      `${report.stats?.pageCount || 0} 个页面 / ${report.stats?.siteCount || 0} 个站点 / ${formatDuration(report.stats?.totalMs)}`
  );
  lines.push('');
  if (report.summary) lines.push('## 今日总结', '', report.summary, '');
  if (report.themes?.length) {
    lines.push('## 今日主题', '');
    report.themes.forEach((t, i) => {
      lines.push(`### ${i + 1}. ${t.title}`);
      if (t.detail) lines.push('', t.detail);
      if (t.sites?.length) lines.push('', `涉及：${t.sites.join('、')}`);
      lines.push('');
    });
  }
  if (report.timeline?.length) {
    lines.push('## 时间线', '');
    report.timeline.forEach((t) => lines.push(`- **${t.time}** ${t.text}`));
    lines.push('');
  }
  if (report.deepReads?.length) {
    lines.push('## 值得回看', '');
    report.deepReads.forEach((d) => lines.push(`- [${d.title}](${d.url})${d.why ? ` — ${d.why}` : ''}`));
    lines.push('');
  }
  if (report.followUps?.length) {
    lines.push('## 明天可以关注', '');
    report.followUps.forEach((f) => lines.push(`- ${f}`));
    lines.push('');
  }
  if (report.stats?.topSites?.length) {
    lines.push('## 站点分布', '', '| 站点 | 停留 |', '| --- | --- |');
    report.stats.topSites.forEach((s) => lines.push(`| ${s.host} | ${formatDuration(s.ms)} |`));
    lines.push('');
  }
  return lines.join('\n');
}
