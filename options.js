import { getSettings, saveSettings } from './lib/store.js';

const $ = (id) => document.getElementById(id);
const FIELDS = ['baseUrl', 'model', 'apiKey', 'scheduleTime', 'maxChars', 'keepDays', 'blacklist'];
let settings = null;

function toast(text) {
  const node = $('toast');
  node.textContent = text;
  node.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => node.classList.remove('show'), 2200);
}

function fill(data) {
  for (const key of FIELDS) $(key).value = data[key] ?? '';
  $('autoGenerate').checked = Boolean(data.autoGenerate);
}

function collect() {
  return {
    baseUrl: $('baseUrl').value.trim(),
    model: $('model').value.trim(),
    apiKey: $('apiKey').value.trim(),
    scheduleTime: $('scheduleTime').value || '23:30',
    maxChars: Number($('maxChars').value) || 4000,
    keepDays: Number($('keepDays').value) || 120,
    blacklist: $('blacklist').value,
    autoGenerate: $('autoGenerate').checked
  };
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

async function init() {
  settings = await getSettings();
  fill(settings);
}

$('btn-show').addEventListener('click', () => {
  const input = $('apiKey');
  const showing = input.type === 'text';
  input.type = showing ? 'password' : 'text';
  $('btn-show').textContent = showing ? '显示' : '隐藏';
});

$('btn-save').addEventListener('click', async () => {
  try {
    settings = await saveSettings(collect());
    await send({ type: 'BD_SETTINGS_CHANGED' });
    toast('已保存');
    $('save-hint').textContent = '已保存 ' + new Date().toLocaleTimeString('zh-CN');
  } catch (err) {
    toast('保存失败：' + err.message);
  }
});

$('btn-test').addEventListener('click', async () => {
  const btn = $('btn-test');
  btn.disabled = true;
  btn.textContent = '测试中…';
  try {
    const draft = collect();
    const res = await send({ type: 'BD_TEST_AI', baseUrl: draft.baseUrl, apiKey: draft.apiKey, model: draft.model });
    toast(`连接成功：${res.content.slice(0, 20)}`);
  } catch (err) {
    toast(`连接失败：${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = '测试连接';
  }
});

init().catch((err) => toast('读取设置失败：' + err.message));
