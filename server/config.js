'use strict';

const fs = require('fs');
const path = require('path');

const PROVIDERS = {
  openai: {
    key: 'openai',
    label: 'OpenAI',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1',
    oauth: {
      label: 'ChatGPT 계정 로그인 (Codex OAuth)',
      defaultModel: 'gpt-6.1-terra',
      models: [
        'gpt-6.3-astra',
        'gpt-6.2-astra',
        'gpt-6.2-sol',
        'gpt-6.1-terra',
        'gpt-6.1-sol',
        'gpt-5.6-sol',
        'gpt-5.6-terra',
        'gpt-5.6-luna',
      ],
      defaultUrl: 'https://chatgpt.com/backend-api/codex/responses',
    },
  },
  anthropic: {
    key: 'anthropic',
    label: 'Anthropic (Claude)',
    defaultBaseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-5',
  },
  google: {
    key: 'google',
    label: 'Google (Gemini)',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com',
    defaultModel: 'gemini-2.5-flash',
    oauth: {
      label: 'Google 계정 로그인 (Antigravity CLI)',
      defaultModel: 'gemini-4-neon',
      models: [
        'gemini-4-neon',
        'gemini-4-neon-high',
        'gemini-4-carbon',
        'gemini-4-carbon-high',
        'gemini-4-hydrogen',
        'gemini-4-hydrogen-high',
      ],
      defaultUrl: '',
    },
  },
  xai: {
    key: 'xai',
    label: 'xAI (Grok)',
    defaultBaseUrl: 'https://api.x.ai/v1',
    defaultModel: 'grok-4.7',
    oauth: {
      label: 'xAI 계정 로그인 (Grok OAuth)',
      defaultModel: 'grok-4.7',
      models: ['grok-4.7'],
      defaultUrl: 'https://cli-chat-proxy.grok.com/v1/chat/completions',
    },
  },
  openrouter: {
    key: 'openrouter',
    label: 'OpenRouter',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-4o',
  },
};

const PROVIDER_KEYS = Object.keys(PROVIDERS);

function emptyOAuth() {
  return {
    accessToken: '',
    refreshToken: '',
    idToken: '',
    expiresAt: 0,
    accountId: '',
    email: '',
    plan: '',
    source: '',
    hasSession: false,
    needsReauth: false,
    updatedAt: '',
  };
}

function mergeOAuth(src) {
  const base = emptyOAuth();
  if (!src || typeof src !== 'object') return base;
  base.accessToken = typeof src.accessToken === 'string' ? src.accessToken : '';
  base.refreshToken = typeof src.refreshToken === 'string' ? src.refreshToken : '';
  base.idToken = typeof src.idToken === 'string' ? src.idToken : '';
  base.expiresAt = Number.isFinite(Number(src.expiresAt)) ? Number(src.expiresAt) : 0;
  base.accountId = typeof src.accountId === 'string' ? src.accountId : '';
  base.email = typeof src.email === 'string' ? src.email : '';
  base.plan = typeof src.plan === 'string' ? src.plan : '';
  base.source = typeof src.source === 'string' ? src.source : '';
  base.hasSession = Boolean(src.hasSession);
  base.needsReauth = Boolean(src.needsReauth);
  base.updatedAt = typeof src.updatedAt === 'string' ? src.updatedAt : '';
  return base;
}

function defaultAuthType(key) {
  return PROVIDERS[key].oauth ? 'oauth' : 'apiKey';
}

function defaultConfig(defaultMode = 'auto') {
  const providers = {};
  for (const key of PROVIDER_KEYS) {
    providers[key] = {
      apiKey: '',
      model: PROVIDERS[key].defaultModel,
      baseUrl: '',
      oauthBaseUrl: '',
      authType: defaultAuthType(key),
      oauth: emptyOAuth(),
    };
  }
  return {
    mode: defaultMode === 'manual' ? 'manual' : 'auto',
    provider: 'openai',
    providers,
  };
}

function mergeConfig(base, loaded, options = {}) {
  const defaultMode = options.defaultMode === 'manual' ? 'manual' : 'auto';
  const disableOAuth = Boolean(options.disableOAuth);
  const loadedMode = loaded && (loaded.mode === 'manual' || loaded.mode === 'auto') ? loaded.mode : null;
  const merged = {
    mode: loadedMode || defaultMode,
    provider: loaded && PROVIDER_KEYS.includes(loaded.provider) ? loaded.provider : base.provider,
    providers: {},
  };
  for (const key of PROVIDER_KEYS) {
    const meta = PROVIDERS[key];
    const src = loaded && loaded.providers && typeof loaded.providers[key] === 'object' ? loaded.providers[key] : {};
    const apiKey = typeof src.apiKey === 'string' ? src.apiKey.trim() : '';
    let authType = defaultAuthType(key);
    if (meta.oauth) {
      if (src.authType === 'apiKey' || src.authType === 'oauth') authType = src.authType;
      else if (apiKey) authType = 'apiKey'; // 예전 버전에서 API 키로 쓰던 설정은 그대로 유지
    }
    if (disableOAuth) authType = 'apiKey';
    let model = typeof src.model === 'string' && src.model.trim() ? src.model.trim() : '';
    if (!model) {
      model = authType === 'oauth' && meta.oauth ? meta.oauth.defaultModel : meta.defaultModel;
    } else if (authType === 'oauth' && meta.oauth && model === meta.defaultModel) {
      // 예전 API 키 기본 모델이 그대로 남아 있으면 OAuth 기본 모델로 자동 전환
      model = meta.oauth.defaultModel;
    }
    merged.providers[key] = {
      apiKey,
      model,
      baseUrl: typeof src.baseUrl === 'string' ? src.baseUrl.trim() : '',
      oauthBaseUrl: typeof src.oauthBaseUrl === 'string' ? src.oauthBaseUrl.trim() : '',
      authType,
      oauth: meta.oauth ? mergeOAuth(src.oauth) : emptyOAuth(),
    };
  }
  return merged;
}

function maskKey(key) {
  const value = String(key || '');
  if (!value) return '';
  if (value.length <= 4) return '••••';
  return '••••' + value.slice(-4);
}

function validateUrl(url) {
  if (url && !/^https?:\/\//i.test(url)) {
    const err = new Error('API Base URL은 http:// 또는 https://로 시작해야 해요.');
    err.code = 'VALIDATION_ERROR';
    throw err;
  }
}

function createConfigStore(dataDir, options = {}) {
  const filePath = path.join(dataDir, 'config.json');
  const defaultMode = options.defaultMode === 'manual' ? 'manual' : 'auto';
  const disableOAuth = Boolean(options.disableOAuth);
  let config = defaultConfig(defaultMode);

  function save() {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = filePath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(config, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, filePath);
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      // Windows에서는 chmod가 제한적일 수 있음
    }
  }

  function load() {
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        config = mergeConfig(defaultConfig(defaultMode), parsed, { defaultMode, disableOAuth });
      } else {
        config = defaultConfig(defaultMode);
        save();
      }
    } catch {
      config = defaultConfig(defaultMode);
      try {
        save();
      } catch {
        // ignore
      }
    }
    return config;
  }

  load();

  function getRaw() {
    return JSON.parse(JSON.stringify(config));
  }

  function getOAuth(provider) {
    const meta = PROVIDERS[provider];
    if (!meta || !meta.oauth) return null;
    return mergeOAuth(config.providers[provider].oauth);
  }

  function setOAuth(provider, patch) {
    const meta = PROVIDERS[provider];
    if (!meta || !meta.oauth) {
      const err = new Error('이 제공사는 OAuth 로그인을 지원하지 않아요.');
      err.code = 'VALIDATION_ERROR';
      throw err;
    }
    const current = mergeOAuth(config.providers[provider].oauth);
    config.providers[provider].oauth = {
      ...current,
      ...(patch && typeof patch === 'object' ? patch : {}),
      updatedAt: new Date().toISOString(),
    };
    save();
    return getOAuth(provider);
  }

  function clearOAuth(provider) {
    const meta = PROVIDERS[provider];
    if (!meta || !meta.oauth) return;
    config.providers[provider].oauth = emptyOAuth();
    save();
  }

  function getPublic() {
    const providers = {};
    for (const key of PROVIDER_KEYS) {
      const p = config.providers[key];
      const meta = PROVIDERS[key];
      const hasKey = Boolean(p.apiKey);
      const connected = Boolean(p.oauth.accessToken || p.oauth.refreshToken || p.oauth.hasSession);
      providers[key] = {
        key,
        label: meta.label,
        hasKey,
        keyHint: maskKey(p.apiKey),
        model: p.model,
        baseUrl: p.baseUrl,
        defaultBaseUrl: meta.defaultBaseUrl,
        defaultModel: meta.defaultModel,
        authType: disableOAuth ? 'apiKey' : p.authType,
        configured: disableOAuth ? hasKey : p.authType === 'oauth' ? connected : hasKey,
        oauthSupported: disableOAuth ? false : Boolean(meta.oauth),
        oauthBaseUrl: p.oauthBaseUrl || '',
        oauthDefaultUrl: meta.oauth ? meta.oauth.defaultUrl : '',
        oauthDefaultModel: meta.oauth ? meta.oauth.defaultModel : '',
        oauthModels: meta.oauth ? meta.oauth.models.slice() : [],
        oauthLabel: meta.oauth ? meta.oauth.label : '',
        oauth: meta.oauth
          ? {
              connected,
              email: p.oauth.email || '',
              accountId: p.oauth.accountId || '',
              plan: p.oauth.plan || '',
              expiresAt: p.oauth.expiresAt || 0,
              expired: Boolean(p.oauth.expiresAt && p.oauth.expiresAt < Date.now()),
              source: p.oauth.source || '',
              needsReauth: Boolean(p.oauth.needsReauth),
              updatedAt: p.oauth.updatedAt || '',
            }
          : null,
      };
    }
    return {
      mode: config.mode,
      provider: config.provider,
      providers,
      providerOrder: PROVIDER_KEYS,
    };
  }

  function update(payload) {
    const input = payload && typeof payload === 'object' ? payload : {};
    if (input.mode !== undefined) {
      if (input.mode !== 'auto' && input.mode !== 'manual') {
        const err = new Error('분석 방식은 auto 또는 manual만 선택할 수 있어요.');
        err.code = 'VALIDATION_ERROR';
        throw err;
      }
      config.mode = input.mode;
    }
    if (input.provider !== undefined) {
      if (!PROVIDER_KEYS.includes(input.provider)) {
        const err = new Error('지원하지 않는 AI 제공사예요.');
        err.code = 'VALIDATION_ERROR';
        throw err;
      }
      config.provider = input.provider;
    }
    if (input.providers && typeof input.providers === 'object') {
      for (const key of PROVIDER_KEYS) {
        const src = input.providers[key];
        if (!src || typeof src !== 'object') continue;
        const meta = PROVIDERS[key];
        const target = config.providers[key];
        if (src.clearKey === true) target.apiKey = '';
        if (typeof src.apiKey === 'string') {
          const key = src.apiKey.trim();
          if (key && !/^•+/.test(key)) target.apiKey = key;
        }
        if (src.authType !== undefined) {
          if (src.authType !== 'apiKey' && src.authType !== 'oauth') {
            const err = new Error('연결 방식은 apiKey 또는 oauth만 선택할 수 있어요.');
            err.code = 'VALIDATION_ERROR';
            throw err;
          }
          if (src.authType === 'oauth' && disableOAuth) {
            const err = new Error('서버 모드에서는 OAuth 로그인 연결을 사용할 수 없어요. API 키를 사용해 주세요.');
            err.code = 'VALIDATION_ERROR';
            throw err;
          }
          if (src.authType === 'oauth' && !meta.oauth) {
            const err = new Error(`${meta.label}는 OAuth 로그인을 지원하지 않아요. API 키를 사용해 주세요.`);
            err.code = 'VALIDATION_ERROR';
            throw err;
          }
          const prevType = target.authType;
          target.authType = src.authType;
          if (prevType !== src.authType && (src.model === undefined || !String(src.model).trim())) {
            // 모델을 따로 보내지 않았다면 연결 방식에 맞는 기본 모델로 바꿔 준다.
            if (src.authType === 'oauth' && meta.oauth && target.model === meta.defaultModel) {
              target.model = meta.oauth.defaultModel;
            } else if (src.authType === 'apiKey' && meta.oauth && target.model === meta.oauth.defaultModel) {
              target.model = meta.defaultModel;
            }
          }
        }
        if (typeof src.model === 'string' && src.model.trim()) {
          target.model = src.model.trim().slice(0, 160);
        }
        if (src.baseUrl !== undefined) {
          const url = String(src.baseUrl || '').trim().replace(/\/+$/, '');
          validateUrl(url);
          target.baseUrl = url.slice(0, 500);
        }
        if (src.oauthBaseUrl !== undefined) {
          const url = String(src.oauthBaseUrl || '').trim().replace(/\/+$/, '');
          validateUrl(url);
          target.oauthBaseUrl = url.slice(0, 500);
        }
      }
    }
    save();
    return getPublic();
  }

  function resolveProvider(providerKey, overrides = {}) {
    const key = PROVIDER_KEYS.includes(providerKey) ? providerKey : config.provider;
    const saved = config.providers[key];
    const meta = PROVIDERS[key];
    const savedAuthType = disableOAuth ? 'apiKey' : saved.authType || 'apiKey';
    const authType =
      overrides.authType === 'apiKey' || overrides.authType === 'oauth' ? overrides.authType : savedAuthType;
    if (disableOAuth && authType === 'oauth') {
      const err = new Error('서버 모드에서는 OAuth 로그인 연결을 사용할 수 없어요. API 키를 사용해 주세요.');
      err.code = 'VALIDATION_ERROR';
      throw err;
    }
    if (authType === 'oauth' && !meta.oauth) {
      const err = new Error(`${meta.label}는 OAuth 로그인을 지원하지 않아요. API 키를 사용해 주세요.`);
      err.code = 'VALIDATION_ERROR';
      throw err;
    }
    const overrideKey =
      typeof overrides.apiKey === 'string' && overrides.apiKey.trim() && !/^•+/.test(overrides.apiKey.trim())
        ? overrides.apiKey.trim()
        : '';
    let model = (typeof overrides.model === 'string' && overrides.model.trim()) || saved.model || '';
    if (!model) model = authType === 'oauth' && meta.oauth ? meta.oauth.defaultModel : meta.defaultModel;
    if (authType === 'oauth' && meta.oauth && model === meta.defaultModel) model = meta.oauth.defaultModel;
    const baseUrlRaw = overrides.baseUrl !== undefined ? String(overrides.baseUrl || '').trim() : saved.baseUrl;
    const baseUrl = (baseUrlRaw || meta.defaultBaseUrl).replace(/\/+$/, '');
    const oauthUrlRaw =
      overrides.oauthBaseUrl !== undefined ? String(overrides.oauthBaseUrl || '').trim() : saved.oauthBaseUrl || '';
    const oauthBaseUrl = (oauthUrlRaw || (meta.oauth && meta.oauth.defaultUrl) || '').replace(/\/+$/, '');
    const oauth = meta.oauth ? getOAuth(key) : null;
    const connected = Boolean(oauth && (oauth.accessToken || oauth.refreshToken || oauth.hasSession));
    return {
      provider: key,
      label: meta.label,
      authType,
      apiKey: overrideKey || saved.apiKey,
      hasSavedKey: Boolean(saved.apiKey),
      oauth,
      oauthConnected: connected,
      configured: authType === 'oauth' ? connected : Boolean(overrideKey || saved.apiKey),
      model,
      baseUrl,
      baseUrlRaw: String(baseUrlRaw || '').trim(),
      oauthBaseUrl,
      oauthBaseUrlRaw: String(oauthUrlRaw || '').trim(),
      defaultBaseUrl: meta.defaultBaseUrl,
    };
  }

  return {
    filePath,
    load,
    getRaw,
    getPublic,
    update,
    resolveProvider,
    getOAuth,
    setOAuth,
    clearOAuth,
  };
}

module.exports = {
  PROVIDERS,
  PROVIDER_KEYS,
  createConfigStore,
  maskKey,
  emptyOAuth,
};
