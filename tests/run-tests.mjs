// 无浏览器环境下的可复现验证：manifest 完整性 + 纯逻辑单测 + 全量语法检查。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const results = [];

function test(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
  } catch (err) {
    results.push({ name, ok: false, err });
  }
}

const util = await import(pathToFileURL(path.join(root, 'lib/util.js')).href);
const summarize = await import(pathToFileURL(path.join(root, 'lib/summarize.js')).href);

const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));

test('manifest 是 MV3 且权限齐全', () => {
  assert.equal(manifest.manifest_version, 3);
  for (const p of ['tabs', 'storage', 'alarms', 'webNavigation']) assert.ok(manifest.permissions.includes(p), p);
});

test('manifest 引用的文件都存在', () => {
  const refs = [
    manifest.background?.service_worker,
    manifest.action?.default_popup,
    manifest.options_page,
    ...(manifest.content_scripts || []).flatMap((c) => c.js || [])
  ].filter(Boolean);
  for (const ref of refs) {
    assert.ok(fs.existsSync(path.join(root, ref)), `缺少 ${ref}`);
  }
});

test('所有 js 文件语法正确', () => {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) files.push(full);
    }
  };
  walk(root);
  for (const file of files) execFileSync(process.execPath, ['--check', file]);
  assert.ok(files.length >= 8, `只找到 ${files.length} 个 js 文件`);
});

test('dayKey 使用本地时区', () => {
  assert.equal(util.dayKey(new Date(2026, 10, 30, 23, 30).getTime()), '2026-11-30');
  assert.equal(util.dayKey(new Date(2026, 10, 30, 0, 5).getTime()), '2026-11-30');
});

test('domainOf 去掉 www', () => {
  assert.equal(util.domainOf('https://www.zhihu.com/question/1'), 'zhihu.com');
  assert.equal(util.domainOf('not a url'), '');
});

test('normalizeUrl 去掉 hash 和跟踪参数', () => {
  const out = util.normalizeUrl('https://a.com/p?id=3&utm_source=x&spm=1#top');
  assert.equal(out, 'https://a.com/p?id=3');
});

test('isRecordableUrl 过滤协议和黑名单子域', () => {
  assert.equal(util.isRecordableUrl('https://example.com/a'), true);
  assert.equal(util.isRecordableUrl('chrome://extensions'), false);
  assert.equal(util.isRecordableUrl('https://mail.google.com/mail/u/0', util.DEFAULT_BLACKLIST), false);
  assert.equal(util.isRecordableUrl('https://example.com/a', ['example.com']), false);
});

test('formatDuration 分档正确', () => {
  assert.equal(util.formatDuration(0), '0秒');
  assert.equal(util.formatDuration(999), '1秒');
  assert.equal(util.formatDuration(30 * 1000), '30秒');
  assert.equal(util.formatDuration(5 * 60 * 1000), '5分');
  assert.equal(util.formatDuration(2 * 3600 * 1000), '2小时');
});

const pages = [
  { host: 'zhihu.com', url: 'https://zhihu.com/1', title: 'AI 编程', firstSeen: 1000, durationMs: 6 * 60000, textLen: 3000, text: '正文一', visitCount: 2 },
  { host: 'zhihu.com', url: 'https://zhihu.com/2', title: '租房', firstSeen: 2000, durationMs: 2 * 60000, textLen: 500, text: '正文二' },
  { host: 'bilibili.com', url: 'https://bilibili.com/v/1', title: '视频', firstSeen: 3000, durationMs: 10 * 60000, textLen: 200 }
];
const events = [
  { host: 'zhihu.com', type: 'click', at: 1500 },
  { host: 'zhihu.com', type: 'scroll', depth: 70, at: 1600 },
  { host: 'bilibili.com', type: 'scroll', depth: 20, at: 3500 }
];

test('reportStats 汇总页面/站点/点击', () => {
  const stats = summarize.reportStats(pages, events);
  assert.equal(stats.pageCount, 3);
  assert.equal(stats.siteCount, 2);
  assert.equal(stats.totalMs, 18 * 60000);
  assert.equal(stats.clickCount, 1);
  assert.equal(stats.topSites[0].host, 'bilibili.com');
});

test('bucketByDomain 按停留排序并合并溢出', () => {
  const buckets = summarize.bucketByDomain(pages, events, 1);
  assert.equal(buckets.length, 2);
  assert.equal(buckets[0].domain, 'bilibili.com');
  assert.match(buckets[1].domain, /其他 1 个站点/);
  assert.equal(buckets[1].pages.length, 2);
});

test('buildBucketDigest 含域名、时长和正文摘要', () => {
  const [bucket] = summarize.bucketByDomain(pages, events, 10).filter((b) => b.domain === 'zhihu.com');
  assert.equal(bucket.clicks, 1);
  assert.equal(bucket.scrollMax, 70);
  const digest = summarize.buildBucketDigest(bucket);
  assert.match(digest, /zhihu\.com/);
  assert.match(digest, /点击 1 次/);
  assert.match(digest, /正文摘要/);
  assert.match(digest, /https:\/\/zhihu\.com\/1/, '摘要里要带页面 URL');
  assert.match(digest, /\d\d:\d\d–\d\d:\d\d/, '摘要里要带时间窗');
});

test('reduce 提示词包含时间参考', () => {
  const buckets = summarize.bucketByDomain(pages, events, 10);
  const partials = [{ domain: 'zhihu.com', gist: '看 AI 编程', topics: ['AI'], highlights: [] }];
  const stats = summarize.reportStats(pages, events);
  const [sys, user] = summarize.buildReduceMessages('2026-11-30', stats, partials, buckets);
  assert.equal(sys.role, 'system');
  assert.match(user.content, /时间参考/);
  assert.match(user.content, /今日搜索/);
  assert.match(user.content, /\d\d:\d\d zhihu\.com/);
  assert.match(user.content, /不得输出"未知"/);
});

test('parseSearchQuery 解析常见搜索页', () => {
  assert.equal(util.parseSearchQuery('https://www.google.com/search?q=chrome+extension&hl=zh').query, 'chrome extension');
  assert.equal(util.parseSearchQuery('https://www.baidu.com/s?wd=%E8%A7%86%E9%A2%91').query, '视频');
  assert.equal(util.parseSearchQuery('https://search.bilibili.com/all?keyword=AI').query, 'AI');
  assert.equal(util.parseSearchQuery('https://www.youtube.com/results?search_query=lofi').query, 'lofi');
  assert.equal(util.parseSearchQuery('https://github.com/search?q=react&type=repos').query, 'react');
  assert.equal(util.parseSearchQuery('https://www.google.com/maps?q=beijing'), null, '地图页不是搜索页');
  assert.equal(util.parseSearchQuery('https://zhihu.com/question/1'), null);
  assert.equal(util.parseSearchQuery('not a url'), null);
});

test('digest 包含搜索词、来源与阅读完成度', () => {
  const enriched = [{
    ...pages[0],
    searchQuery: 'AI 编程',
    readDepth: 85,
    videoPct: 60,
    fromHost: 'github.com'
  }];
  const [bucket] = summarize.bucketByDomain(enriched, [], 5);
  const digest = summarize.buildBucketDigest(bucket);
  assert.match(digest, /搜索「AI 编程」/);
  assert.match(digest, /阅读 85%/);
  assert.match(digest, /视频 60%/);
  assert.match(digest, /来自 github\.com/);
});

test('isHttpUrl 只放行 http/https', () => {
  assert.equal(util.isHttpUrl('https://example.com/a'), true);
  assert.equal(util.isHttpUrl('http://example.com'), true);
  assert.equal(util.isHttpUrl('example.com'), false);
  assert.equal(util.isHttpUrl('javascript:alert(1)'), false);
  assert.equal(util.isHttpUrl(''), false);
});

test('parseJsonLoose 容忍代码块包裹', () => {
  assert.deepEqual(summarize.parseJsonLoose('```json\n{"a":1}\n```'), { a: 1 });
  assert.equal(summarize.parseJsonLoose('抱歉，我不能'), null);
  assert.deepEqual(summarize.parseJsonLoose('好的，结果是 {"summary":"x"} 以上'), { summary: 'x' });
});

test('localReport 结构完整', () => {
  const report = summarize.localReport('2026-11-30', pages, events);
  assert.equal(report.mode, 'local');
  assert.ok(report.summary.includes('2 个站点'));
  assert.equal(report.themes.length, 2);
  assert.equal(report.timeline.length, 3);
  assert.ok(report.deepReads.some((d) => d.url === 'https://zhihu.com/1'));
});

test('renderMarkdown 输出主要章节和链接', () => {
  const md = summarize.renderMarkdown(summarize.localReport('2026-11-30', pages, events));
  for (const section of ['# 浏览日报', '## 今日总结', '## 今日主题', '## 时间线', '## 值得回看', '## 站点分布']) {
    assert.ok(md.includes(section), `缺少 ${section}`);
  }
  assert.ok(md.includes('](https://zhihu.com/1)'));
});

const failed = results.filter((r) => !r.ok);
for (const r of failed) {
  console.error(`✗ ${r.name}`);
  console.error(String(r.err?.stack || r.err).split('\n').slice(0, 4).join('\n'));
}
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
