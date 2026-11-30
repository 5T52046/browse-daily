// 通用 OpenAI 兼容接口封装：OpenAI / DeepSeek / Kimi / 通义 / Ollama 都能用。

export class AiError extends Error {
  constructor(message, { status = 0, body = '' } = {}) {
    super(message);
    this.name = 'AiError';
    this.status = status;
    this.body = body;
  }
}

export function chatUrl(baseUrl) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) throw new AiError('还没有填写 API 地址');
  if (/\/chat\/completions$/i.test(base)) return base;
  return `${base}/chat/completions`;
}

export async function chat({
  baseUrl,
  apiKey,
  model,
  messages,
  temperature = 0.3,
  maxTokens = 1200,
  timeoutMs = 90000
}) {
  if (!model) throw new AiError('还没有填写模型名');
  const url = chatUrl(baseUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {})
      },
      body: JSON.stringify({
        model,
        messages,
        temperature,
        max_tokens: maxTokens,
        stream: false
      }),
      signal: controller.signal
    });
    const raw = await res.text();
    if (!res.ok) {
      throw new AiError(`AI 接口返回 ${res.status}`, { status: res.status, body: raw.slice(0, 400) });
    }
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new AiError('AI 接口返回的不是 JSON', { body: raw.slice(0, 300) });
    }
    const choice = data?.choices?.[0];
    const content = choice?.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      // 推理模型会先花 token 思考，预算不够时正文为空且 finish_reason=length
      if (choice?.finish_reason === 'length') {
        throw new AiError('模型的思考过程占满了 token 预算，没来得及输出正文。请重试一次，或在设置里换一个非推理模型');
      }
      throw new AiError('AI 返回内容为空');
    }
    return { content: content.trim(), usage: data.usage || null };
  } catch (err) {
    if (err?.name === 'AbortError') throw new AiError('AI 请求超时（可在设置页换网络或稍后重试）');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function testConnection({ baseUrl, apiKey, model }) {
  const { content } = await chat({
    baseUrl,
    apiKey,
    model,
    messages: [{ role: 'user', content: '只回复两个字：可用' }],
    maxTokens: 512,
    timeoutMs: 40000
  });
  return content;
}
