import { formatDuration } from './lib/util.js';

const $ = (id) => document.getElementById(id);

function send(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (res) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (!res?.ok) return reject(new Error(res?.error || '未知错误'));
      resolve(res);
    });
  });
}

function stat(k, v) {
  const node = document.createElement('div');
  node.className = 'stat';
  node.innerHTML = `<div class="k"></div><div class="v"></div>`;
  node.firstChild.textContent = k;
  node.lastChild.textContent = v;
  return node;
}

function renderSites(sites) {
  const box = $('sites');
  box.replaceChildren();
  if (!sites.length) {
    const p = document.createElement('div');
    p.className = 'muted';
    p.style.fontSize = '12px';
    p.textContent = '暂无记录';
    box.append(p);
    return;
  }
  const max = Math.max(1, ...sites.map((s) => s.ms));
  for (const s of sites.slice(0, 3)) {
    const row = document.createElement('div');
    row.className = 'site-bar';
    row.style.gridTemplateColumns = '96px 1fr 56px';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = s.host;
    const track = document.createElement('span');
    track.className = 'track';
    const fill = document.createElement('span');
    fill.className = 'fill';
    fill.style.width = `${Math.round((s.ms / max) * 100)}%`;
    track.append(fill);
    const time = document.createElement('span');
    time.className = 'time';
    time.textContent = formatDuration(s.ms);
    row.append(name, track, time);
    box.append(row);
  }
}

async function refresh() {
  try {
    const { stats } = await send({ type: 'BD_TODAY_STATS' });
    $('stats').replaceChildren(
      stat('页面', String(stats.pageCount)),
      stat('站点', String(stats.siteCount))
    );
    renderSites(stats.topSites);
    $('hint').textContent = stats.pageCount ? `累计 ${formatDuration(stats.totalMs)}` : '';
  } catch (err) {
    $('hint').textContent = err.message;
  }
}

$('open-report').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.tabs.create({ url: 'report.html' });
});

$('btn-gen').addEventListener('click', async () => {
  const btn = $('btn-gen');
  btn.disabled = true;
  btn.textContent = '已开始，稍后到日报页查看';
  try {
    await send({ type: 'BD_GENERATE' });
    btn.textContent = '生成完成，正在打开…';
    setTimeout(() => chrome.tabs.create({ url: 'report.html' }), 600);
  } catch (err) {
    btn.textContent = '生成今日报告';
    btn.disabled = false;
    $('hint').textContent = '失败：' + err.message;
  }
});

refresh();
