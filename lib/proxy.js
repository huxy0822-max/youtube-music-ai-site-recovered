const { parseJsonLoose, withTimeout } = require('./http-utils');

const DEFAULT_CHAT_TIMEOUT = 45000;
const IMAGE_TIMEOUT = 70000;
const GATEWAY_TIMEOUT = 120000;

function toModelsUrl(baseUrl, provider) {
  const clean = String(baseUrl || '').trim().replace(/\/$/, '');
  if (provider === 'anthropic') {
    return [clean.replace(/\/messages(?:\?.*)?$/i, '/models'), `${clean}/models`];
  }
  if (provider === 'gemini') {
    const root = clean.replace(/\/models(?:\?.*)?$/i, '');
    return [`${root}/models`];
  }
  const urls = new Set();
  urls.add(clean.replace(/\/chat\/completions(?:\?.*)?$/i, '/models'));
  urls.add(clean.replace(/\/responses(?:\?.*)?$/i, '/models'));
  urls.add(clean.replace(/\/completions(?:\?.*)?$/i, '/models'));
  urls.add(`${clean}/models`);
  urls.add(`${clean}/v1/models`);
  if (/\/v\d+/i.test(clean)) urls.add(clean.replace(/(\/v\d+).*/, '$1/models'));
  try {
    const u = new URL(clean);
    urls.add(`${u.origin}/v1/models`);
    urls.add(`${u.origin}/models`);
  } catch {}
  return [...urls];
}

async function detectModels({ provider, baseUrl, apiKey }) {
  if (provider === 'gemini') {
    const [url] = toModelsUrl(baseUrl, provider);
    const res = await fetch(`${url}?key=${encodeURIComponent(apiKey)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || `Gemini models error ${res.status}`);
    return (data.models || []).map((x) => (x.name || '').replace(/^models\//, '')).filter(Boolean);
  }

  if (provider === 'anthropic') {
    const urls = toModelsUrl(baseUrl, provider);
    for (const url of urls) {
      try {
        const res = await fetch(url, {
          headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        });
        const data = await res.json();
        if (res.ok) {
          const models = (data.data || []).map((x) => x.id).filter(Boolean);
          if (models.length) return models;
        }
      } catch {}
    }
    return ['claude-3-5-sonnet-latest', 'claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest', 'claude-3-opus-latest'];
  }

  const urls = toModelsUrl(baseUrl, provider);
  let lastErr = '';
  for (const url of urls) {
    try {
      const res = await fetch(url, { headers: { Authorization: `Bearer ${apiKey}` } });
      const data = await res.json();
      if (!res.ok) {
        lastErr = data.error?.message || `HTTP ${res.status}`;
        continue;
      }
      const models = (data.data || []).map((x) => x.id || x.name).filter(Boolean);
      if (models.length) return models;
    } catch (e) {
      lastErr = e.message || String(e);
    }
  }
  throw new Error(`No models detected. ${lastErr}`);
}

function buildOpenAIChatUrls(baseUrl) {
  const clean = String(baseUrl || '').trim().replace(/\/$/, '');
  const urls = new Set();
  urls.add(clean);
  urls.add(`${clean}/chat/completions`);
  urls.add(`${clean}/v1/chat/completions`);
  if (clean.endsWith('/models')) {
    urls.add(clean.replace(/\/models$/, '/chat/completions'));
    urls.add(clean.replace(/\/models$/, '/v1/chat/completions'));
  }
  if (clean.endsWith('/v1')) urls.add(`${clean}/chat/completions`);
  return [...urls];
}

function buildAnthropicMessagesUrl(baseUrl) {
  const clean = String(baseUrl || '').trim().replace(/\/$/, '');
  if (/\/v1\/messages$/i.test(clean)) return clean;
  if (/\/v1$/i.test(clean)) return `${clean}/messages`;
  if (/\/o2a$/i.test(clean)) return `${clean}/v1/messages`;
  return `${clean}/v1/messages`;
}

function parseImageDataUrl(imageDataUrl) {
  if (!imageDataUrl) return null;
  const [meta, base64] = imageDataUrl.split(',');
  const mediaType = (meta.match(/data:(.*?);base64/) || [])[1] || 'image/png';
  return { mediaType, base64 };
}

function buildAnthropicContent(userPrompt, imageDataUrl) {
  const content = [{ type: 'text', text: userPrompt }];
  const parsed = parseImageDataUrl(imageDataUrl);
  if (parsed) {
    content.push({ type: 'image', source: { type: 'base64', media_type: parsed.mediaType, data: parsed.base64 } });
  }
  return content;
}

async function callAnthropic(url, apiKey, model, temperature, maxTokens, content, timeoutMs = DEFAULT_CHAT_TIMEOUT) {
  const res = await fetch(
    url,
    withTimeout(
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model, max_tokens: maxTokens, temperature, messages: [{ role: 'user', content }] }),
      },
      timeoutMs,
    ),
  );
  const raw = await res.text();
  const data = parseJsonLoose(raw) || {};
  if (!res.ok) throw new Error(data.error?.message || `Anthropic error ${res.status}`);
  return data.content?.find((x) => x.type === 'text')?.text || '';
}

async function callAnthropicWithBearer(url, apiKey, model, temperature, maxTokens, content, timeoutMs = GATEWAY_TIMEOUT) {
  const res = await fetch(
    url,
    withTimeout(
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({ model, max_tokens: maxTokens, temperature, messages: [{ role: 'user', content }] }),
      },
      timeoutMs,
    ),
  );
  const raw = await res.text();
  const data = parseJsonLoose(raw) || {};
  if (!res.ok) return { ok: false, error: data.error?.message || `HTTP ${res.status}` };
  const text = data.content?.find((x) => x.type === 'text')?.text || '';
  return { ok: true, text };
}

function extractDataUrlFromValue(value) {
  if (!value) return null;
  if (typeof value === 'string') {
    const m = value.match(/data:image\/[^;]+;base64,[A-Za-z0-9+/=\n\r]+/);
    if (m) return m[0].replace(/\s+/g, '');
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = extractDataUrlFromValue(item);
      if (found) return found;
    }
    return null;
  }
  if (typeof value === 'object') {
    if (typeof value.image_url === 'string' && value.image_url.startsWith('data:image/')) return value.image_url;
    if (typeof value.url === 'string' && value.url.startsWith('data:image/')) return value.url;
    for (const key of Object.keys(value)) {
      const found = extractDataUrlFromValue(value[key]);
      if (found) return found;
    }
  }
  return null;
}

async function runImage(payload) {
  const { baseUrl, apiKey, model, prompt } = payload;
  const cleanPrompt = String(prompt || '').trim();
  if (!baseUrl || !apiKey || !model || !cleanPrompt) throw new Error('[L2_PROXY_INVALID_INPUT] image 参数不完整');

  const body = { model, modalities: ['text', 'image'], messages: [{ role: 'user', content: cleanPrompt }] };

  let res;
  try {
    res = await fetch(
      baseUrl,
      withTimeout(
        { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` }, body: JSON.stringify(body) },
        IMAGE_TIMEOUT,
      ),
    );
  } catch (e) {
    throw new Error(`[L3_UPSTREAM_NETWORK] ${e.message || String(e)}`);
  }

  const rawText = await res.text();
  const contentType = res.headers.get('content-type') || '-';
  console.log(`[proxy/image upstream] status=${res.status} ct=${contentType} bytes=${rawText.length}`);

  if (!rawText?.trim()) throw new Error(`[L3_UPSTREAM_EMPTY] image 接口返回空响应 (${res.status})`);

  const data = parseJsonLoose(rawText);
  if (!data) throw new Error(`[L3_UPSTREAM_NON_JSON] image 接口返回非JSON (${res.status}) ct=${contentType} body=${rawText.slice(0, 160)}`);
  if (!res.ok) throw new Error(`[L3_UPSTREAM_HTTP_${res.status}] ${data.error?.message || data.error || 'upstream error'}`);

  const content = data.choices?.[0]?.message?.content;
  const dataUrl = extractDataUrlFromValue(content) || extractDataUrlFromValue(data);
  if (!dataUrl) return { dataUrl: null, text: typeof content === 'string' ? content : JSON.stringify(content || '') };
  return { dataUrl, text: typeof content === 'string' ? content : '' };
}

async function runChat(payload) {
  const { provider, baseUrl, apiKey, model, temperature, maxTokens, userPrompt, imageDataUrl } = payload;
  const isO2aGateway = /\/o2a(?:\/|$)/i.test(String(baseUrl || ''));

  if (provider === 'anthropic') {
    const content = buildAnthropicContent(userPrompt, imageDataUrl);
    return callAnthropic(baseUrl, apiKey, model, temperature, maxTokens, content);
  }

  if (provider === 'gemini') {
    const root = String(baseUrl || '').trim().replace(/\/$/, '').replace(/\/models(?:\?.*)?$/i, '');
    const endpoint = `${root}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const parts = [{ text: userPrompt }];
    const parsed = parseImageDataUrl(imageDataUrl);
    if (parsed) parts.push({ inlineData: { mimeType: parsed.mediaType, data: parsed.base64 } });
    const res = await fetch(
      endpoint,
      withTimeout(
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { temperature, maxOutputTokens: maxTokens } }),
        },
        DEFAULT_CHAT_TIMEOUT,
      ),
    );
    const raw = await res.text();
    const data = parseJsonLoose(raw) || {};
    if (!res.ok) throw new Error(data.error?.message || `Gemini error ${res.status}`);
    return data.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('\n') || '';
  }

  // OpenAI-compatible path
  const content = imageDataUrl
    ? [{ type: 'text', text: userPrompt + '\n\n以下是YouTube后台受众截图。' }, { type: 'image_url', image_url: { url: imageDataUrl } }]
    : [{ type: 'text', text: userPrompt }];

  const payloadOpenAI = {
    model,
    temperature,
    max_tokens: maxTokens,
    messages: [{ role: 'system', content: '你必须输出合法JSON，不要输出其他内容。' }, { role: 'user', content }],
  };

  let lastErr = '';

  // o2a gateway: try Anthropic messages endpoint first for image support
  if (imageDataUrl && isO2aGateway) {
    const anthropicUrl = buildAnthropicMessagesUrl(baseUrl);
    const anthropicContent = buildAnthropicContent(userPrompt, imageDataUrl);
    const result = await callAnthropicWithBearer(anthropicUrl, apiKey, model, temperature, maxTokens, anthropicContent);
    if (result.ok && result.text) return result.text;
    if (!result.ok) lastErr = result.error;
  }

  // Try OpenAI-compatible endpoints
  const candidates = buildOpenAIChatUrls(baseUrl);
  for (const chatUrl of candidates) {
    try {
      const res = await fetch(
        chatUrl,
        withTimeout(
          { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` }, body: JSON.stringify(payloadOpenAI) },
          DEFAULT_CHAT_TIMEOUT,
        ),
      );
      const text = await res.text();
      const data = parseJsonLoose(text);
      if (!data) {
        lastErr = `非JSON响应(${res.status}) from ${chatUrl}`;
        continue;
      }
      if (!res.ok) {
        lastErr = data.error?.message || `HTTP ${res.status} from ${chatUrl}`;
        continue;
      }
      const out = data.choices?.[0]?.message?.content || data.output_text || '';
      if (out) return out;
      lastErr = `空响应 from ${chatUrl}`;
    } catch (e) {
      lastErr = e.message || String(e);
    }
  }

  // Fallback: try Anthropic-style for o2a gateways
  if (isO2aGateway) {
    const anthropicUrl = buildAnthropicMessagesUrl(baseUrl);
    const anthropicContent = buildAnthropicContent(userPrompt, imageDataUrl);
    const result = await callAnthropicWithBearer(anthropicUrl, apiKey, model, temperature, maxTokens, anthropicContent);
    if (result.ok && result.text) return result.text;
    if (!result.ok) lastErr = result.error;
  }

  throw new Error(`OpenAI-compatible 调用失败: ${lastErr || 'unknown error'} | tried=${candidates.join(' ; ')}`);
}

module.exports = { detectModels, runChat, runImage };
