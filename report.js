import { renderMarkdown } from './lib/summarize.js';
import { formatClock, formatDuration, isHttpUrl, truncate } from './lib/util.js';

const $ = (id) => document.getElementById(id);
const state = { day: '', bundle: null, report: null, busy: false };

function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'href') node.href = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null) node.setAttribute(k, v);
  }
  for (const c of [].concat(children)) {
    if (c) node.append(c);
  }
  return node;
}

function toast(text) {
  const node = $('toast');
  node.textContent = text;
  node.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => node.classList.remove('show'), 1800);
}

function send(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (res) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (!res?.ok) return reject(new Error(res?.error || '未知错误'));
      resolve(res);
    });
  });
}

function renderStats(stats) {
  const box = $('stats');
  box.replaceChildren(
    el('div', { class: 'stat' }, [el('div', { class: 'k', text: '页面' }), el('div', { class: 'v', text: String(stats.pageCount) })]),
    el('div', { class: 'stat' }, [el('div', { class: 'k', text: '站点' }), el('div', { class: 'v', text: String(stats.siteCount) })]),
    el('div', { class: 'stat' }, [el('div', { class: 'k', text: '累计停留' }), el('div', { class: 'v', text: formatDuration(stats.totalMs) })]),
    el('div', { class: 'stat' }, [el('div', { class: 'k', text: '点击' }), el('div', { class: 'v', text: String(stats.clickCount) })])
  );
}

function siteBars(stats) {
  const max = Math.max(1, ...stats.topSites.map((s) => s.ms));
  return el(
    'div',
    { class: 'site-bars' },
    stats.topSites.map((s) =>
      el('div', { class: 'site-bar' }, [
        el('span', { class: 'name', text: s.host, title: s.host }),
        el('span', { class: 'track' }, [el('span', { class: 'fill', style: `width:${Math.round((s.ms / max) * 100)}%` })]),
        el('span', { class: 'time', text: formatDuration(s.ms) })
      ])
    )
  );
}

function pageList(pages) {
  return el(
    'ul',
    { class: 'page-list' },
    pages.map((p) =>
      el('li', {}, [
        el('span', { class: 'time', text: formatClock(p.firstSeen) }),
        el('a', { class: 'title', href: p.url, target: '_blank', rel: 'noreferrer', title: p.title, text: p.title || p.url }),
        p.searchQuery
          ? el('span', { class: 'search-tag', title: `搜索：${p.searchQuery}`, text: `🔍 ${truncate(p.searchQuery, 12)}` })
          : null,
        p.visitCount > 1
          ? el('span', { class: 'visits', title: `打开 ${p.visitCount} 次`, text: `↻ ${p.visitCount}` })
          : null,
        el('span', { class: 'host', text: p.host })
      ])
    )
  );
}

function reportSections(report) {
  const frag = document.createDocumentFragment();
  if (report.summary) {
    frag.append(el('section', { class: 'card' }, [el('h2', { text: '今日总结' }), el('p', { class: 'summary', text: report.summary })]));
  }
  if (report.themes?.length) {
    frag.append(
      el('section', { class: 'card' }, [
        el('h2', { text: '今日主题' }),
        el(
          'div',
          { class: 'themes' },
          report.themes.map((t) =>
            el('div', { class: 'theme' }, [
              el('div', { class: 't', text: t.title }),
              t.detail ? el('div', { class: 'd', text: t.detail }) : null,
              t.sites?.length ? el('div', { class: 'tags' }, t.sites.map((s) => el('span', { class: 'tag', text: s }))) : null
            ])
          )
        )
      ])
    );
  }
  if (report.timeline?.length) {
    frag.append(
      el('section', { class: 'card' }, [
        el('h2', { text: '时间线' }),
        el(
          'ul',
          { class: 'timeline' },
          report.timeline.map((t) => el('li', {}, [el('span', { class: 'time', text: t.time }), document.createTextNode(t.text || '')]))
        )
      ])
    );
  }
  if (report.deepReads?.length) {
    frag.append(
      el('section', { class: 'card' }, [
        el('h2', { text: '值得回看' }),
        el(
          'ul',
          { class: 'links' },
          report.deepReads.map((d) => {
            const safeUrl = isHttpUrl(d.url);
            const title = d.title || d.url || '（无标题）';
            return el('li', {}, [
              safeUrl
                ? el('a', { href: d.url, target: '_blank', rel: 'noreferrer', text: title })
                : el('span', { text: title }),
              d.why ? el('span', { class: 'why', text: '— ' + d.why }) : null
            ]);
          })
        )
      ])
    );
  }
  if (report.followUps?.length) {
    frag.append(
      el('section', { class: 'card' }, [
        el('h2', { text: '明天可以关注' }),
        el('ul', { class: 'links' }, report.followUps.map((f) => el('li', { text: f })))
      ])
    );
  }
  return frag;
}

function render() {
  const { bundle, report } = state;
  const content = $('content');
  content.replaceChildren();
  if (!bundle || !bundle.pages.length) {
    content.append(el('div', { class: 'empty', text: '这一天还没有浏览记录。' }));
    return;
  }

  const banner = $('banner');
  banner.replaceChildren();
  banner.classList.remove('show');
  if (!report) {
    banner.append(
      document.createTextNode('这一天还没有生成报告。'),
      el('button', { class: 'ghost', id: 'banner-gen', text: '现在生成', onclick: generate })
    );
    banner.classList.add('show');
  } else if (report.mode === 'local') {
    banner.append(document.createTextNode('当前为本地概览（未配置 AI）。'), el('a', { href: 'options.html', target: '_blank', text: '去设置 API' }));
    banner.classList.add('show');
  }

  if (report) {
    content.append(el('div', { class: 'muted', style: 'margin:0 0 12px', text: `报告生成于 ${new Date(report.generatedAt).toLocaleString('zh-CN')}${report.mode === 'ai' ? ` · ${report.model}` : ''}` }));
    content.append(reportSections(report));
  }

  const queries = [...new Set(bundle.pages.map((p) => p.searchQuery).filter(Boolean))];
  if (queries.length) {
    content.append(
      el('section', { class: 'card' }, [
        el('h2', {}, [document.createTextNode('今天的搜索'), el('span', { class: 'sub', text: `${queries.length} 个关键词` })]),
        el('ul', { class: 'links' }, queries.map((q) => el('li', { text: q })))
      ])
    );
  }

  content.append(el('section', { class: 'card' }, [el('h2', { text: '站点分布' }), siteBars(bundle.stats)]));
  content.append(
    el('section', { class: 'card' }, [
      el('h2', {}, [document.createTextNode('浏览明细'), el('span', { class: 'sub', text: `${bundle.pages.length} 个页面` })]),
      pageList(bundle.pages.slice().sort((a, b) => b.firstSeen - a.firstSeen))
    ])
  );
}

async function load(day) {
  state.day = day;
  state.bundle = null;
  state.report = null;
  $('day').value = day;
  try {
    const res = await send({ type: 'BD_GET_DAY', day });
    state.bundle = { pages: res.pages, stats: res.stats };
    state.report = res.report;
    renderStats(res.stats);
    render();
  } catch (err) {
    $('content').replaceChildren(el('div', { class: 'empty', text: `加载失败：${err.message}` }));
  }
}

async function generate() {
  if (state.busy) return;
  state.busy = true;
  const btn = $('btn-generate');
  btn.disabled = true;
  btn.textContent = '生成中…';
  try {
    const res = await send({ type: 'BD_GENERATE', day: state.day });
    state.report = res.report;
    if (state.bundle) state.bundle.stats = res.report.stats;
    renderStats(res.report.stats);
    render();
    toast('报告已生成');
  } catch (err) {
    toast(`生成失败：${err.message}`);
  } finally {
    state.busy = false;
    btn.disabled = false;
    btn.textContent = '生成报告';
  }
}

function markdown() {
  if (!state.report) {
    toast('先生成报告再导出');
    return '';
  }
  return renderMarkdown(state.report);
}

$('btn-generate').addEventListener('click', generate);
$('day').addEventListener('change', (e) => load(e.target.value || todayKey()));
$('btn-export').addEventListener('click', () => {
  const md = markdown();
  if (!md) return;
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  const a = el('a', { href: URL.createObjectURL(blob), download: `浏览日报-${state.day}.md` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
});
$('btn-copy').addEventListener('click', async () => {
  const md = markdown();
  if (!md) return;
  try {
    await navigator.clipboard.writeText(md);
    toast('已复制 Markdown');
  } catch {
    toast('复制失败，请手动导出');
  }
});

const initial = new URLSearchParams(location.search).get('day') || todayKey();
load(initial);
