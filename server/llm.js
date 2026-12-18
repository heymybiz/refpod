'use strict';

const crypto = require('crypto');
const { loadImageAsBase64 } = require('./media');
const { buildSystemPrompt, buildUserMessage, normalizeAxes } = require('./prompt');
const { parseAnalysisText, stripOuterFence, cleanValue } = require('./parser');
const { LLMError } = require('./errors');

const CODEX_DEFAULT_URL = 'https://chatgpt.com/backend-api/codex/responses';
const GROK_DEFAULT_URL = 'https://cli-chat-proxy.grok.com/v1/chat/completions';
const GROK_CLIENT_VERSION = '1.0.112';

async function readErrorBody(res) {
  let raw = '';
  try {
    raw = await res.text();
  } catch {
    return '';
  }
  if (!raw) return '';
  try {
    const data = JSON.parse(raw);
    if (data && data.error) {
      if (typeof data.error === 'string') return data.error;
      if (typeof data.error.message === 'string') return data.error.message;
    }
    if (typeof data.message === 'string') return data.message;
    if (typeof data.detail === 'string') return data.detail;
  } catch {
    // not JSON
  }
  return raw.replace(/\s+/g, ' ').slice(0, 400);
}

function mapHttpError(status, providerMessage, authType = 'apiKey') {
  const detail = String(providerMessage || '').slice(0, 400);
  const oauth = authType === 'oauth';
  if (status === 401 || status === 403) {
    return new LLMError(
      oauth
        ? 'OAuth 로그인이 만료되었거나 이 모델에 접근할 권한이 없어요. 설정에서 다시 로그인하거나 다른 모델을 선택해 주세요.'
        : 'API 키가 올바르지 않거나 권한이 없어요. 설정에서 키를 다시 확인해 주세요.',
      'AUTH_ERROR',
      502,
      detail
    );
  }
  if (status === 404) {
    return new LLMError(
      '모델 이름을 찾을 수 없어요. 설정의 모델명을 확인해 주세요.',
      'MODEL_NOT_FOUND',
      502,
      detail
    );
  }
  if (status === 429) {
    return new LLMError(
      'API 호출 한도에 도달했어요. 잠시 후 다시 시도하거나 다른 모델을 선택해 주세요.',
      'RATE_LIMIT',
      502,
      detail
    );
  }
  if (status === 400) {
    if (/model/i.test(detail) && /(not|invalid|exist|support|found)/i.test(detail)) {
      return new LLMError('선택한 모델을 사용할 수 없어요. 설정의 모델명을 확인해 주세요.', 'MODEL_ERROR', 502, detail);
    }
    return new LLMError(
      'AI 제공사가 요청을 거부했어요. 모델명과 입력 이미지 크기를 확인해 주세요.' + (detail ? ` (${detail.slice(0, 160)})` : ''),
      'BAD_REQUEST',
      502,
      detail
    );
  }
  if (status >= 500) {
    return new LLMError('AI 서버가 일시적으로 응답하지 않아요. 잠시 후 다시 시도해 주세요.', 'PROVIDER_ERROR', 502, detail);
  }
  return new LLMError(`AI 요청에 실패했어요. (HTTP ${status})`, 'PROVIDER_ERROR', 502, detail);
}

async function requestJson(url, options, timeoutMs, providerLabel, authType = 'apiKey') {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    clearTimeout(timer);
    if (err && err.name === 'AbortError') {
      throw new LLMError(
        `${providerLabel} 응답 시간이 초과됐어요. 잠시 후 다시 시도하거나 더 빠른 모델을 선택해 주세요.`,
        'TIMEOUT',
        504
      );
    }
    throw new LLMError(
      `${providerLabel} 서버에 연결하지 못했어요. 인터넷 연결과 API Base URL을 확인해 주세요.`,
      'NETWORK_ERROR',
      502,
      String(err && err.message ? err.message : err)
    );
  }
  clearTimeout(timer);
  if (!res.ok) {
    const providerMessage = await readErrorBody(res);
    throw mapHttpError(res.status, providerMessage, authType);
  }
  try {
    return await res.json();
  } catch {
    throw new LLMError(`${providerLabel} 응답을 해석하지 못했어요.`, 'INVALID_RESPONSE', 502);
  }
}

function extractOpenAIContent(data) {
  const message = data && data.choices && data.choices[0] && data.choices[0].message;
  if (!message) return '';
  const content = message.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : part && (part.text || part.content) ? part.text || part.content : ''))
      .join('');
  }
  return '';
}

async function callOpenAICompatible(cfg, payload) {
  const { system, userText, images, maxTokens, json } = payload;
  const isOpenRouter = cfg.provider === 'openrouter';
  const base = cfg.baseUrl.replace(/\/+$/, '');
  const url = /\/chat\/completions$/i.test(base) ? base : `${base}/chat/completions`;
  const model = cfg.model;
  const reasoningModel = cfg.provider === 'openai' && /^(o1|o3|o4|gpt-5)/i.test(model);

  const userContent = images.length
    ? [
        { type: 'text', text: userText },
        ...images.map((img) => ({
          type: 'image_url',
          image_url: { url: `data:${img.mime};base64,${img.base64}` },
        })),
      ]
    : userText;

  const body = {
    model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: userContent },
    ],
  };
  if (reasoningModel) body.max_completion_tokens = maxTokens;
  else {
    body.max_tokens = maxTokens;
    body.temperature = 0.4;
  }

  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${cfg.apiKey}`,
  };
  if (isOpenRouter) {
    headers['HTTP-Referer'] = 'http://localhost:4310';
    headers['X-Title'] = 'RefPod';
  }

  const data = await requestJson(
    url,
    { method: 'POST', headers, body: JSON.stringify(body) },
    150000,
    cfg.label
  );
  const text = extractOpenAIContent(data).trim();
  if (!text) {
    throw new LLMError(`${cfg.label}가 빈 응답을 반환했어요. 모델명을 확인하거나 다시 시도해 주세요.`, 'EMPTY_RESPONSE', 502);
  }
  return {
    text,
    usage: data && data.usage ? data.usage : null,
    raw: data,
  };
}

async function callAnthropic(cfg, payload) {
  const { system, userText, images, maxTokens } = payload;
  let base = cfg.baseUrl.replace(/\/+$/, '');
  let url;
  if (/\/v1\/messages$/i.test(base)) url = base;
  else if (/\/v1$/i.test(base)) url = `${base}/messages`;
  else url = `${base}/v1/messages`;

  const content = [
    ...images.map((img) => ({
      type: 'image',
      source: { type: 'base64', media_type: img.mime, data: img.base64 },
    })),
    { type: 'text', text: userText },
  ];

  const body = {
    model: cfg.model,
    max_tokens: maxTokens,
    system,
    messages: [{ role: 'user', content }],
  };
  const data = await requestJson(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': cfg.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
    },
    150000,
    cfg.label
  );
  const text = Array.isArray(data.content)
    ? data.content
        .filter((part) => part && part.type === 'text')
        .map((part) => part.text || '')
        .join('\n')
        .trim()
    : '';
  if (!text) {
    throw new LLMError(`${cfg.label}가 빈 응답을 반환했어요. 모델명을 확인하거나 다시 시도해 주세요.`, 'EMPTY_RESPONSE', 502);
  }
  return { text, usage: data.usage || null, raw: data };
}

async function callGoogle(cfg, payload) {
  const { system, userText, images, maxTokens, json } = payload;
  const base = cfg.baseUrl.replace(/\/+$/, '');
  const model = cfg.model.replace(/^models\//, '');
  let url;
  if (/:generateContent$/i.test(base)) url = base;
  else if (/\/v1(beta)?$/i.test(base)) url = `${base}/models/${encodeURIComponent(model)}:generateContent`;
  else url = `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const parts = [
    ...images.map((img) => ({ inline_data: { mime_type: img.mime, data: img.base64 } })),
    { text: userText },
  ];
  const generationConfig = {
    temperature: 0.4,
    maxOutputTokens: maxTokens,
  };
  if (json) generationConfig.responseMimeType = 'application/json';

  const body = {
    system_instruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts }],
    generationConfig,
  };
  const data = await requestJson(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': cfg.apiKey,
      },
      body: JSON.stringify(body),
    },
    150000,
    cfg.label
  );
  if (data && data.promptFeedback && data.promptFeedback.blockReason) {
    throw new LLMError(
      `Gemini가 요청을 차단했어요. (${data.promptFeedback.blockReason})`,
      'BLOCKED',
      502
    );
  }
  const candidate = data && data.candidates && data.candidates[0];
  const text = candidate && candidate.content && Array.isArray(candidate.content.parts)
    ? candidate.content.parts
        .filter((part) => part && !part.thought && typeof part.text === 'string')
        .map((part) => part.text)
        .join('')
        .trim()
    : '';
  if (!text) {
    const finish = candidate && candidate.finishReason ? ` (${candidate.finishReason})` : '';
    throw new LLMError(`${cfg.label}가 빈 응답을 반환했어요${finish}. 모델명을 확인하거나 다시 시도해 주세요.`, 'EMPTY_RESPONSE', 502);
  }
  return { text, usage: data.usageMetadata || null, raw: data };
}

/* ------------------------------ OAuth 호출부 ------------------------------ */

function resolveCodexUrl(cfg) {
  const raw = String(cfg.oauthBaseUrlRaw || '').replace(/\/+$/, '');
  if (!raw) return CODEX_DEFAULT_URL;
  return /\/responses$/i.test(raw) ? raw : `${raw}/responses`;
}

function resolveGrokUrl(cfg) {
  const raw = String(cfg.oauthBaseUrlRaw || '').replace(/\/+$/, '');
  if (!raw) return GROK_DEFAULT_URL;
  return /\/chat\/completions$/i.test(raw) ? raw : `${raw}/chat/completions`;
}

function extractResponsesOutputText(output) {
  if (!Array.isArray(output)) return '';
  const parts = [];
  for (const item of output) {
    if (!item || !Array.isArray(item.content)) continue;
    for (const part of item.content) {
      if (!part) continue;
      if (part.type === 'output_text' && typeof part.text === 'string') parts.push(part.text);
      else if (part.type === 'text' && typeof part.text === 'string') parts.push(part.text);
    }
  }
  return parts.join('');
}

function parseCodexSse(raw) {
  let deltaText = '';
  let doneText = '';
  let completedText = '';
  let errorMessage = '';
  let usage = null;
  const lines = String(raw || '').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const dataStr = trimmed.slice(5).trim();
    if (!dataStr || dataStr === '[DONE]') continue;
    let evt;
    try {
      evt = JSON.parse(dataStr);
    } catch {
      continue;
    }
    const type = String(evt.type || (evt.response && evt.response.type) || '');
    if (type === 'response.output_text.delta' && typeof evt.delta === 'string') {
      deltaText += evt.delta;
    } else if (type === 'response.output_text.done' && typeof evt.text === 'string') {
      doneText = evt.text;
    } else if (type === 'response.completed' || type === 'response.done') {
      const resp = evt.response || evt;
      if (resp && resp.usage) usage = resp.usage;
      const outText = extractResponsesOutputText(resp && resp.output);
      if (outText) completedText = outText;
      if (resp && resp.error && resp.error.message) errorMessage = resp.error.message;
    } else if (type === 'response.failed' || type === 'error') {
      const resp = evt.response || {};
      errorMessage =
        (resp.error && (resp.error.message || resp.error.code)) ||
        evt.message ||
        (evt.error && (evt.error.message || evt.error.code)) ||
        'ChatGPT 응답이 실패했어요.';
    }
  }
  const text = (deltaText || doneText || completedText).trim();
  return { text, errorMessage: String(errorMessage || ''), usage };
}

async function callOpenAICodex(cfg, payload, token) {
  const { system, userText, images } = payload;
  const url = resolveCodexUrl(cfg);
  const body = {
    model: cfg.model,
    instructions: system,
    input: [
      {
        type: 'message',
        role: 'user',
        content: [
          { type: 'input_text', text: userText },
          ...images.map((img) => ({
            type: 'input_image',
            image_url: `data:${img.mime};base64,${img.base64}`,
          })),
        ],
      },
    ],
    tools: [],
    tool_choice: 'auto',
    parallel_tool_calls: false,
    reasoning: { effort: 'low', summary: 'auto' },
    store: false,
    stream: true,
    include: ['reasoning.encrypted_content'],
    prompt_cache_key: crypto.randomUUID(),
  };
  const accountId = token.accountId || (cfg.oauth && cfg.oauth.accountId) || '';
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
    Authorization: `Bearer ${token.accessToken}`,
    'OpenAI-Beta': 'responses=experimental',
    originator: 'codex_cli_rs',
    session_id: crypto.randomUUID(),
    'User-Agent': 'codex_cli_rs/0.171.0 (Windows)',
  };
  if (accountId) headers['chatgpt-account-id'] = accountId;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 180000);
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal });
  } catch (err) {
    clearTimeout(timer);
    if (err && err.name === 'AbortError') {
      throw new LLMError('ChatGPT 응답 시간이 초과됐어요. 잠시 후 다시 시도해 주세요.', 'TIMEOUT', 504);
    }
    throw new LLMError('ChatGPT 서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.', 'NETWORK_ERROR', 502, String(err && err.message ? err.message : err));
  }
  let raw = '';
  try {
    raw = await res.text();
  } catch (err) {
    clearTimeout(timer);
    throw new LLMError('ChatGPT 응답을 읽지 못했어요.', 'INVALID_RESPONSE', 502, String(err && err.message ? err.message : err));
  }
  clearTimeout(timer);
  if (!res.ok) {
    let providerMessage = raw;
    try {
      const parsed = JSON.parse(raw);
      providerMessage =
        (parsed && parsed.error && (parsed.error.message || parsed.error)) || parsed.message || parsed.detail || raw;
    } catch {
      // not JSON
    }
    throw mapHttpError(res.status, String(providerMessage).replace(/\s+/g, ' ').slice(0, 400), 'oauth');
  }

  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    let data = null;
    try {
      data = JSON.parse(trimmed);
    } catch {
      data = null;
    }
    if (data) {
      if (data.error && data.error.message) {
        throw new LLMError('ChatGPT 응답이 실패했어요. 잠시 후 다시 시도해 주세요.', 'PROVIDER_ERROR', 502, String(data.error.message));
      }
      const text = extractResponsesOutputText(data.output).trim();
      if (!text) {
        throw new LLMError('ChatGPT가 빈 응답을 반환했어요. 모델명을 확인하거나 다시 시도해 주세요.', 'EMPTY_RESPONSE', 502);
      }
      return { text, usage: data.usage || null, raw: data };
    }
  }

  const sse = parseCodexSse(raw);
  if (!sse.text) {
    if (sse.errorMessage) {
      throw new LLMError('ChatGPT 응답이 실패했어요. 잠시 후 다시 시도해 주세요.', 'PROVIDER_ERROR', 502, sse.errorMessage.slice(0, 400));
    }
    throw new LLMError('ChatGPT가 빈 응답을 반환했어요. 모델명을 확인하거나 다시 시도해 주세요.', 'EMPTY_RESPONSE', 502, raw.slice(0, 300));
  }
  return { text: sse.text, usage: sse.usage, raw: null };
}

async function callGrokOAuth(cfg, payload, token) {
  const { system, userText, images, maxTokens } = payload;
  const url = resolveGrokUrl(cfg);
  const userContent = images.length
    ? [
        { type: 'text', text: userText },
        ...images.map((img) => ({
          type: 'image_url',
          image_url: { url: `data:${img.mime};base64,${img.base64}` },
        })),
      ]
    : userText;
  const body = {
    model: cfg.model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: userContent },
    ],
    max_tokens: maxTokens,
  };
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token.accessToken}`,
    'X-XAI-Token-Auth': 'xai-grok-cli',
    'x-grok-model-override': cfg.model,
    'x-grok-client-version': GROK_CLIENT_VERSION,
    'x-grok-client-identifier': 'grok-shell',
    'User-Agent': `grok/${GROK_CLIENT_VERSION}`,
  };
  const data = await requestJson(url, { method: 'POST', headers, body: JSON.stringify(body) }, 150000, cfg.label, 'oauth');
  const text = extractOpenAIContent(data).trim();
  if (!text) {
    throw new LLMError('xAI (Grok)가 빈 응답을 반환했어요. 모델명을 확인하거나 다시 시도해 주세요.', 'EMPTY_RESPONSE', 502);
  }
  return { text, usage: data && data.usage ? data.usage : null, raw: data };
}

async function callGoogleOAuth(cfg, payload, oauthManager) {
  const result = await oauthManager.runAntigravity({
    model: cfg.model,
    system: payload.system,
    userText: payload.userText,
    images: payload.images || [],
    timeoutMs: 180000,
  });
  return { text: result.text, usage: result.usage || null, raw: result.raw || null };
}

async function callOAuthProvider(cfg, payload, oauthManager) {
  if (!oauthManager) {
    throw new LLMError('OAuth 연결 처리기를 찾을 수 없어요. 서버를 다시 시작해 주세요.', 'OAUTH_ERROR', 500);
  }
  if (cfg.provider === 'google') {
    await oauthManager.ensureAccessToken('google');
    return callGoogleOAuth(cfg, payload, oauthManager);
  }
  if (cfg.provider !== 'openai' && cfg.provider !== 'xai') {
    throw new LLMError('이 제공사는 OAuth 로그인을 지원하지 않아요.', 'OAUTH_NOT_SUPPORTED', 400);
  }
  const callWithToken = async (force) => {
    const token = await oauthManager.ensureAccessToken(cfg.provider, { force });
    if (cfg.provider === 'openai') return callOpenAICodex(cfg, payload, token);
    return callGrokOAuth(cfg, payload, token);
  };
  try {
    return await callWithToken(false);
  } catch (err) {
    if (err instanceof LLMError && err.code === 'AUTH_ERROR') {
      // 액세스 토큰이 서버에서 조기 만료된 경우 한 번만 강제 갱신 후 재시도
      return callWithToken(true);
    }
    throw err;
  }
}

async function callProvider(cfg, payload, oauthManager) {
  if (cfg.authType === 'oauth') {
    return callOAuthProvider(cfg, payload, oauthManager);
  }
  if (!cfg.apiKey) {
    throw new LLMError('AI API 키가 설정되지 않았어요. 설정에서 API 키를 입력해 주세요.', 'NO_API_KEY', 400);
  }
  if (cfg.provider === 'anthropic') return callAnthropic(cfg, payload);
  if (cfg.provider === 'google') return callGoogle(cfg, payload);
  return callOpenAICompatible(cfg, payload);
}

async function testConnection(configStore, providerKey, overrides = {}, oauthManager = null) {
  const started = Date.now();
  let cfg;
  try {
    cfg = configStore.resolveProvider(providerKey, overrides);
  } catch (err) {
    return { ok: false, error: err.message, detail: '', latencyMs: Date.now() - started };
  }
  if (cfg.authType === 'oauth') {
    if (!cfg.configured) {
      return {
        ok: false,
        error: 'OAuth 로그인이 필요해요. 아래 OAuth 연결에서 먼저 로그인해 주세요.',
        detail: '',
        latencyMs: Date.now() - started,
      };
    }
  } else if (!cfg.apiKey) {
    return {
      ok: false,
      error: 'API 키를 먼저 입력하거나 저장해 주세요.',
      detail: '',
      latencyMs: Date.now() - started,
    };
  }
  try {
    const result = await callProvider(
      cfg,
      {
        system: 'You are a connection test for RefPod. Reply with exactly: OK',
        userText: 'This is a RefPod connection check. Please reply with OK.',
        images: [],
        maxTokens: 32,
        json: false,
      },
      oauthManager
    );
    return {
      ok: true,
      latencyMs: Date.now() - started,
      provider: cfg.provider,
      model: cfg.model,
      authType: cfg.authType,
      reply: String(result.text || '').slice(0, 80),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof LLMError ? err.message : '연결 테스트에 실패했어요.',
      detail: err instanceof LLMError ? err.detail : String(err && err.message ? err.message : err),
      latencyMs: Date.now() - started,
    };
  }
}

function tryParseModelJson(text) {
  const cleaned = stripOuterFence(text);
  const candidates = [cleaned];
  const first = cleaned.indexOf('{');
  const last = cleaned.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(cleaned.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      const obj = JSON.parse(candidate);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj;
    } catch {
      // try next
    }
  }
  return null;
}

function normalizeAnalysisFields(obj, rawText) {
  const reportRaw =
    obj && typeof obj.report === 'string' && obj.report.trim()
      ? obj.report.trim()
      : String(rawText || '').trim();
  const derived = parseAnalysisText(reportRaw);

  let axes = normalizeAxes(obj ? obj.axes || obj.axis || [] : []);
  if (!axes.length) axes = derived.axes;

  const keywords =
    cleanValue(obj && (obj.keywords || obj.keyword)) || derived.keywords || '';
  const why = cleanValue(obj && (obj.why || obj.reason)) || derived.why || '';
  const promptDirective =
    cleanValue(obj && (obj.prompt_directive || obj.prompt || obj.promptDirective)) ||
    derived.prompt_directive ||
    '';
  const report = reportRaw || derived.report || '';

  return {
    axes: axes.slice(0, 2),
    keywords: keywords.slice(0, 200),
    why: why.slice(0, 240),
    prompt_directive: promptDirective.slice(0, 500),
    report,
  };
}

async function collectImagesForRef(ref, mediaDir) {
  const candidates = [];
  const push = (url, label, previewUrl) => {
    if (typeof url !== 'string' || !url) return;
    if (candidates.some((c) => c.url === url)) return;
    candidates.push({
      url,
      label: label || '이미지',
      previewUrl: typeof previewUrl === 'string' && previewUrl ? previewUrl : '',
    });
  };
  const thumbCap = (ref.captures || []).find((c) => c.url === ref.thumbnail && c.type === 'image');
  push(ref.thumbnail, '대표 썸네일', thumbCap && thumbCap.previewUrl);
  for (const cap of ref.captures || []) {
    if (cap && cap.type === 'image') push(cap.url, cap.name || '캡처', cap.previewUrl);
  }
  const images = [];
  const sent = [];
  const skipped = [];
  let totalBytes = 0;
  const maxTotal = 13 * 1024 * 1024;
  const maxPerImage = 4.5 * 1024 * 1024;
  for (const cand of candidates) {
    if (images.length >= 6) {
      skipped.push({ url: cand.url, label: cand.label, reason: 'LIMIT_COUNT' });
      continue;
    }
    let usedPreview = false;
    let loaded = null;
    if (cand.previewUrl) {
      loaded = await loadImageAsBase64(cand.previewUrl, { mediaDir, maxBytes: maxPerImage });
      if (loaded.ok) usedPreview = true;
    }
    if (!loaded || !loaded.ok) {
      loaded = await loadImageAsBase64(cand.url, { mediaDir, maxBytes: maxPerImage });
      usedPreview = false;
    }
    if (!loaded.ok) {
      skipped.push({ url: cand.url, label: cand.label, reason: loaded.reason || 'LOAD_FAILED' });
      continue;
    }
    if (totalBytes + loaded.bytes > maxTotal && images.length > 0) {
      skipped.push({ url: cand.url, label: cand.label, reason: 'LIMIT_TOTAL_BYTES' });
      continue;
    }
    images.push({ mime: loaded.mime, base64: loaded.base64, bytes: loaded.bytes });
    sent.push({ url: cand.url, label: cand.label, bytes: loaded.bytes, usedPreview });
    totalBytes += loaded.bytes;
  }
  return { images, sent, skipped };
}

async function runAnalysis({ ref, configStore, mediaDir, oauthManager = null }) {
  const rawConfig = configStore.getRaw();
  if (rawConfig.mode !== 'auto') {
    throw new LLMError(
      '현재 무료 수동 모드로 설정되어 있어요. 설정에서 AI 자동 분석(방식 B)으로 전환하거나 수동 모드에서 프롬프트를 복사해 사용해 주세요.',
      'MANUAL_MODE',
      409
    );
  }
  const cfg = configStore.resolveProvider(rawConfig.provider);
  if (cfg.authType === 'oauth') {
    if (!cfg.configured) {
      throw new LLMError(
        'OAuth 로그인이 필요해요. 설정에서 계정으로 로그인하거나 무료 수동 모드로 전환해 주세요.',
        'NO_OAUTH',
        400
      );
    }
  } else if (!cfg.apiKey) {
    throw new LLMError(
      'AI API 키가 설정되지 않았어요. 설정에서 API 키를 입력하거나 무료 수동 모드로 전환해 주세요.',
      'NO_API_KEY',
      400
    );
  }

  const collected = await collectImagesForRef(ref, mediaDir);
  const images = collected.images;
  const result = await callProvider(
    cfg,
    {
      system: buildSystemPrompt(),
      userText: buildUserMessage(ref),
      images,
      maxTokens: 4096,
      json: true,
    },
    oauthManager
  );

  const parsedObj = tryParseModelJson(result.text);
  const fields = normalizeAnalysisFields(parsedObj, result.text);
  fields.analysis_mode = 'ai';
  fields.analysis_model = `${cfg.label} · ${cfg.model}`;
  fields.analyzed_at = new Date().toISOString();

  return {
    fields,
    provider: cfg.provider,
    model: cfg.model,
    imageCount: images.length,
    images: { sent: collected.sent, skipped: collected.skipped },
    fallback: !parsedObj,
    usage: result.usage || null,
  };
}

module.exports = {
  LLMError,
  callProvider,
  testConnection,
  runAnalysis,
  tryParseModelJson,
  normalizeAnalysisFields,
  parseCodexSse,
};
