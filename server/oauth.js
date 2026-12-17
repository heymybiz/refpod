'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { LLMError } = require('./errors');

const XAI = {
  clientId: 'b1a00492-073a-47ea-816f-4c329264a828',
  issuer: 'https://auth.x.ai',
  deviceCodeUrl: 'https://auth.x.ai/oauth2/device/code',
  tokenUrl: 'https://auth.x.ai/oauth2/token',
  scope: 'openid profile email offline_access grok-cli:access api:access',
  inferenceUrl: 'https://cli-chat-proxy.grok.com/v1/chat/completions',
  clientVersion: '1.0.112',
};

const OPENAI = {
  clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
  authorizeUrl: 'https://auth.openai.com/oauth/authorize',
  tokenUrl: 'https://auth.openai.com/oauth/token',
  redirectUri: 'http://localhost:1455/auth/callback',
  callbackPort: 1455,
  scope: 'openid profile email offline_access',
  inferenceUrl: 'https://chatgpt.com/backend-api/codex/responses',
};

const ACCESS_TOKEN_SKEW_MS = 90 * 1000;
const FLOW_TTL_MS = 10 * 60 * 1000;

function decodeJwt(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length < 2) return null;
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return payload && typeof payload === 'object' ? payload : null;
  } catch {
    return null;
  }
}

function jwtExpiryMs(token) {
  const payload = decodeJwt(token);
  return payload && payload.exp ? Number(payload.exp) * 1000 : 0;
}

function oauthError(message, code = 'OAUTH_ERROR', status = 400, detail = '') {
  return new LLMError(message, code, status, detail);
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function atomicWriteJson(file, data) {
  const tmp = `${file}.refpod-tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

function backupFile(file) {
  try {
    const backup = `${file}.refpod-backup-${Date.now()}`;
    fs.copyFileSync(file, backup);
    return backup;
  } catch {
    return '';
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithTimeout(url, options, timeoutMs = 20000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data, text };
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw oauthError('인증 서버 응답 시간이 초과됐어요. 잠시 후 다시 시도해 주세요.', 'TIMEOUT', 504);
    }
    throw oauthError(
      '인증 서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.',
      'NETWORK_ERROR',
      502,
      String(err && err.message ? err.message : err)
    );
  } finally {
    clearTimeout(timer);
  }
}

function postForm(url, params, timeoutMs) {
  return fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams(params).toString(),
    },
    timeoutMs
  );
}

function postJson(url, obj, timeoutMs) {
  return fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(obj),
    },
    timeoutMs
  );
}

function openaiClaims(idToken, accessToken) {
  const claims = decodeJwt(idToken) || {};
  const accessClaims = decodeJwt(accessToken) || {};
  const auth = claims['https://api.openai.com/auth'] || accessClaims['https://api.openai.com/auth'] || {};
  return {
    accountId: auth.chatgpt_account_id || claims.sub || accessClaims.sub || '',
    email: claims.email || accessClaims.email || '',
    plan: auth.chatgpt_plan_type || '',
  };
}

function parseOpenAITokenResponse(data, prev = {}) {
  const accessToken = data.access_token || '';
  const refreshToken = data.refresh_token || prev.refreshToken || '';
  const idToken = data.id_token || prev.idToken || '';
  const claims = openaiClaims(idToken, accessToken);
  const expiresAt = data.expires_in
    ? Date.now() + Number(data.expires_in) * 1000
    : jwtExpiryMs(accessToken) || prev.expiresAt || 0;
  return {
    accessToken,
    refreshToken,
    idToken,
    expiresAt,
    accountId: claims.accountId || prev.accountId || '',
    email: claims.email || prev.email || '',
    plan: claims.plan || prev.plan || '',
    needsReauth: false,
  };
}

function parseXaiTokenResponse(data, prev = {}) {
  const accessToken = data.access_token || '';
  const refreshToken = data.refresh_token || prev.refreshToken || '';
  const payload = decodeJwt(accessToken) || {};
  const expiresAt = data.expires_in
    ? Date.now() + Number(data.expires_in) * 1000
    : jwtExpiryMs(accessToken) || prev.expiresAt || 0;
  return {
    accessToken,
    refreshToken,
    expiresAt,
    accountId: payload.sub || payload.user_id || prev.accountId || '',
    email: payload.email || prev.email || '',
    needsReauth: false,
  };
}

function loopbackHtml(ok, title, message) {
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${title}</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#101014;color:#f4f4f6;font-family:system-ui,'Segoe UI','Malgun Gothic',sans-serif}
.card{max-width:420px;padding:28px 30px;border-radius:18px;background:#1a1a21;border:1px solid #2c2c36;text-align:center}
h1{margin:0 0 10px;font-size:18px;color:${ok ? '#7ee2a8' : '#ff8f8f'}}
p{margin:0;font-size:13px;line-height:1.65;color:#b6b6c2}
small{display:block;margin-top:14px;color:#77778a;font-size:11.5px}
</style></head><body><div class="card"><h1>${title}</h1><p>${message}</p><small>이 창은 잠시 후 자동으로 닫힙니다. 닫아도 RefPod 설정 화면에서 계속 진행할 수 있어요.</small></div>
<script>setTimeout(function(){window.close();},1600);</script></body></html>`;
}

function createOAuthManager(options = {}) {
  const configStore = options.configStore;
  const homeDir = options.homeDir || os.homedir();
  const endpoints = {
    xaiDeviceCodeUrl: (options.endpoints && options.endpoints.xaiDeviceCodeUrl) || XAI.deviceCodeUrl,
    xaiTokenUrl: (options.endpoints && options.endpoints.xaiTokenUrl) || XAI.tokenUrl,
    openaiAuthorizeUrl: (options.endpoints && options.endpoints.openaiAuthorizeUrl) || OPENAI.authorizeUrl,
    openaiTokenUrl: (options.endpoints && options.endpoints.openaiTokenUrl) || OPENAI.tokenUrl,
    openaiCallbackPort:
      options.endpoints && Number(options.endpoints.openaiCallbackPort)
        ? Number(options.endpoints.openaiCallbackPort)
        : OPENAI.callbackPort,
  };
  const cliPaths = {
    codexAuth: (options.cliPaths && options.cliPaths.codexAuth) || path.join(homeDir, '.codex', 'auth.json'),
    grokAuth: (options.cliPaths && options.cliPaths.grokAuth) || path.join(homeDir, '.grok', 'auth.json'),
    agyBin: (options.cliPaths && options.cliPaths.agyBin) || '',
  };
  const runAgyOverride = typeof options.runAgy === 'function' ? options.runAgy : null;

  const flows = new Map();
  let agyCache = { at: 0, value: null };
  let agyLoginChild = null;

  function publicOAuth(provider) {
    const stored = configStore.getOAuth(provider);
    if (!stored) return null;
    return {
      connected: Boolean(stored.accessToken || stored.refreshToken || stored.hasSession),
      email: stored.email || '',
      accountId: stored.accountId || '',
      plan: stored.plan || '',
      expiresAt: stored.expiresAt || 0,
      expired: Boolean(stored.expiresAt && stored.expiresAt < Date.now()),
      source: stored.source || '',
      needsReauth: Boolean(stored.needsReauth),
      updatedAt: stored.updatedAt || '',
    };
  }

  /* --------------------------- CLI detection --------------------------- */

  function findAgyBin() {
    if (runAgyOverride) return 'mock-agy';
    if (cliPaths.agyBin && fs.existsSync(cliPaths.agyBin)) return cliPaths.agyBin;
    if (process.env.REFPOD_AGY_BIN && fs.existsSync(process.env.REFPOD_AGY_BIN)) return process.env.REFPOD_AGY_BIN;
    const names = process.platform === 'win32' ? ['agy.exe', 'agy.cmd'] : ['agy'];
    const candidates = [];
    if (process.platform === 'win32') {
      candidates.push(path.join(homeDir, 'AppData', 'Local', 'agy', 'bin', 'agy.exe'));
      candidates.push(path.join(homeDir, '.local', 'bin', 'agy.exe'));
    } else {
      candidates.push(path.join(homeDir, '.local', 'bin', 'agy'));
      candidates.push('/usr/local/bin/agy');
      candidates.push('/opt/homebrew/bin/agy');
    }
    const pathEnv = process.env.PATH || process.env.Path || '';
    for (const dir of pathEnv.split(path.delimiter)) {
      if (!dir) continue;
      for (const name of names) candidates.push(path.join(dir, name));
    }
    for (const candidate of candidates) {
      try {
        if (candidate && fs.existsSync(candidate)) return candidate;
      } catch {
        // ignore
      }
    }
    return '';
  }

  function spawnCapture(bin, args, { cwd, timeoutMs = 20000, input } = {}) {
    return new Promise((resolve) => {
      let child;
      try {
        child = spawn(bin, args, {
          cwd,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
          env: { ...process.env },
        });
      } catch (err) {
        resolve({ code: -1, stdout: '', stderr: String(err && err.message ? err.message : err), spawnError: true });
        return;
      }
      let stdout = '';
      let stderr = '';
      let settled = false;
      const finish = (code, extra = {}) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ code, stdout, stderr, ...extra });
      };
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // ignore
        }
        finish(-2, { timedOut: true });
      }, timeoutMs);
      if (timer.unref) timer.unref();
      child.stdout.on('data', (d) => {
        stdout += d.toString('utf8');
        if (stdout.length > 4 * 1024 * 1024) {
          try {
            child.kill();
          } catch {
            // ignore
          }
        }
      });
      child.stderr.on('data', (d) => {
        stderr += d.toString('utf8');
      });
      child.on('error', (err) => finish(-1, { spawnError: true, stderr: String(err && err.message ? err.message : err) }));
      child.on('close', (code) => finish(typeof code === 'number' ? code : -1));
      if (input !== undefined) {
        try {
          child.stdin.write(input);
          child.stdin.end();
        } catch {
          // ignore
        }
      } else {
        try {
          child.stdin.end();
        } catch {
          // ignore
        }
      }
    });
  }

  async function checkAgyStatus({ fresh = false } = {}) {
    const now = Date.now();
    if (!fresh && agyCache.value && now - agyCache.at < 15000) return agyCache.value;
    const bin = findAgyBin();
    let value;
    if (!bin) {
      value = {
        available: false,
        loggedIn: false,
        bin: '',
        message: 'Antigravity CLI(agy)가 설치되어 있지 않아요. agy를 설치하고 `agy login`으로 Google 계정에 로그인한 뒤 다시 시도해 주세요.',
      };
    } else if (runAgyOverride) {
      try {
        const res = await runAgyOverride(['login', '--status'], { cwd: homeDir, timeoutMs: 15000 });
        const out = `${res.stdout || ''}${res.stderr || ''}`.trim();
        value = {
          available: true,
          loggedIn: res.code === 0,
          bin,
          message: out || (res.code === 0 ? 'Signed in (Google OAuth).' : 'Google 로그인이 필요해요.'),
        };
      } catch (err) {
        value = { available: true, loggedIn: false, bin, message: String(err && err.message ? err.message : err) };
      }
    } else {
      const res = await spawnCapture(bin, ['login', '--status'], { timeoutMs: 15000, cwd: homeDir });
      const out = `${res.stdout || ''}${res.stderr || ''}`.trim();
      value = {
        available: true,
        loggedIn: res.code === 0,
        bin,
        message: out || (res.code === 0 ? 'Signed in (Google OAuth).' : 'Google 로그인이 필요해요.'),
      };
    }
    agyCache = { at: Date.now(), value };
    return value;
  }

  /* --------------------------- xAI device flow -------------------------- */

  function pruneFlows() {
    const now = Date.now();
    for (const [id, flow] of flows) {
      if (flow.provider === 'openai') {
        if (now - flow.createdAt > FLOW_TTL_MS) {
          try {
            if (flow.server) flow.server.close();
          } catch {
            // ignore
          }
          flows.delete(id);
        }
      } else if (now - flow.createdAt > FLOW_TTL_MS + 30 * 60 * 1000) {
        flows.delete(id);
      }
    }
  }

  async function startGrokLogin() {
    pruneFlows();
    const res = await postForm(endpoints.xaiDeviceCodeUrl, { client_id: XAI.clientId, scope: XAI.scope });
    if (!res.ok || !res.data || !res.data.device_code) {
      const detail = res.data ? res.data.error_description || res.data.error || res.text : res.text;
      throw oauthError('Grok 로그인 요청을 시작하지 못했어요. 잠시 후 다시 시도해 주세요.', 'OAUTH_START_FAILED', 502, String(detail || '').slice(0, 300));
    }
    const data = res.data;
    const flowId = 'flow_' + crypto.randomUUID();
    const interval = Math.max(2, Number(data.interval) || 5);
    flows.set(flowId, {
      provider: 'xai',
      deviceCode: data.device_code,
      interval,
      expiresAt: Date.now() + (Number(data.expires_in) || 900) * 1000,
      lastPollAt: 0,
      createdAt: Date.now(),
      status: 'pending',
    });
    return {
      flowId,
      method: 'device',
      userCode: data.user_code,
      verificationUri: data.verification_uri || 'https://accounts.x.ai/oauth2/device',
      verificationUriComplete: data.verification_uri_complete || data.verification_uri || 'https://accounts.x.ai/oauth2/device',
      expiresIn: Number(data.expires_in) || 900,
      interval,
    };
  }

  async function pollGrokLogin(flow) {
    const now = Date.now();
    if (now > flow.expiresAt) return { status: 'expired', error: '로그인 코드가 만료됐어요. 다시 시도해 주세요.' };
    if (flow.lastPollAt && now - flow.lastPollAt < flow.interval * 1000) {
      return { status: 'pending' };
    }
    flow.lastPollAt = now;
    const res = await postForm(endpoints.xaiTokenUrl, {
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      device_code: flow.deviceCode,
      client_id: XAI.clientId,
    });
    const data = res.data || {};
    if (res.ok && data.access_token) {
      const parsed = parseXaiTokenResponse(data, {});
      configStore.setOAuth('xai', { ...parsed, source: 'login', hasSession: true });
      flow.status = 'complete';
      flow.completedAt = Date.now();
      return { status: 'complete', oauth: publicOAuth('xai') };
    }
    const error = String(data.error || '');
    if (error === 'authorization_pending') return { status: 'pending' };
    if (error === 'slow_down') {
      flow.interval += 5;
      return { status: 'pending', interval: flow.interval };
    }
    if (error === 'access_denied') {
      flow.status = 'denied';
      return { status: 'denied', error: 'Grok 로그인이 거부됐어요.' };
    }
    if (error === 'expired_token') {
      flow.status = 'expired';
      return { status: 'expired', error: '로그인 코드가 만료됐어요. 다시 시도해 주세요.' };
    }
    flow.status = 'error';
    flow.error = String(data.error_description || error || '로그인 확인에 실패했어요.');
    return { status: 'error', error: flow.error };
  }

  async function refreshXai(stored) {
    if (!stored.refreshToken) {
      throw oauthError('Grok 로그인이 만료됐어요. 설정에서 다시 로그인해 주세요.', 'OAUTH_EXPIRED', 401);
    }
    const res = await postForm(endpoints.xaiTokenUrl, {
      grant_type: 'refresh_token',
      client_id: XAI.clientId,
      refresh_token: stored.refreshToken,
    });
    if (!res.ok || !res.data || !res.data.access_token) {
      const error = String((res.data && res.data.error) || '');
      if (res.status === 400 || res.status === 401 || error === 'invalid_grant') {
        throw oauthError('Grok 로그인이 만료됐어요. 설정에서 다시 로그인해 주세요.', 'OAUTH_EXPIRED', 401, error);
      }
      throw oauthError('Grok 토큰을 갱신하지 못했어요. 잠시 후 다시 시도해 주세요.', 'OAUTH_REFRESH_FAILED', 502, String(res.text || '').slice(0, 200));
    }
    return parseXaiTokenResponse(res.data, stored);
  }

  /* -------------------------- OpenAI loopback flow ----------------------- */

  function startOpenAILogin() {
    pruneFlows();
    // 이전 OpenAI 로그인 대기열 정리
    for (const [id, flow] of flows) {
      if (flow.provider === 'openai') {
        try {
          if (flow.server) flow.server.close();
        } catch {
          // ignore
        }
        flows.delete(id);
      }
    }
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const state = crypto.randomBytes(16).toString('base64url');
    const flowId = 'flow_' + crypto.randomUUID();
    const port = endpoints.openaiCallbackPort;
    const redirectUri = `http://localhost:${port}/auth/callback`;

    const authorize = new URL(endpoints.openaiAuthorizeUrl);
    authorize.searchParams.set('response_type', 'code');
    authorize.searchParams.set('client_id', OPENAI.clientId);
    authorize.searchParams.set('redirect_uri', redirectUri);
    authorize.searchParams.set('scope', OPENAI.scope);
    authorize.searchParams.set('code_challenge', challenge);
    authorize.searchParams.set('code_challenge_method', 'S256');
    authorize.searchParams.set('id_token_add_organizations', 'true');
    authorize.searchParams.set('codex_cli_simplified_flow', 'true');
    authorize.searchParams.set('state', state);
    authorize.searchParams.set('originator', 'codex_cli_rs');

    return new Promise((resolve, reject) => {
      const flow = {
        provider: 'openai',
        status: 'pending',
        createdAt: Date.now(),
        expiresAt: Date.now() + FLOW_TTL_MS,
        verifier,
        state,
        redirectUri,
        error: '',
        server: null,
      };
      const server = http.createServer(async (req, res) => {
        try {
          const reqUrl = new URL(req.url, `http://localhost:${port}`);
          if (reqUrl.pathname !== '/auth/callback') {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Not found');
            return;
          }
          const error = reqUrl.searchParams.get('error');
          const errorDesc = reqUrl.searchParams.get('error_description') || '';
          const code = reqUrl.searchParams.get('code') || '';
          const gotState = reqUrl.searchParams.get('state') || '';
          if (error) {
            flow.status = 'error';
            flow.error = errorDesc || error;
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(loopbackHtml(false, '로그인이 취소됐어요', '브라우저에서 로그인이 완료되지 않았어요. RefPod 설정으로 돌아가 다시 시도해 주세요.'));
            return;
          }
          if (!code || gotState !== flow.state) {
            flow.status = 'error';
            flow.error = '잘못된 로그인 응답이에요. (state 또는 code 불일치)';
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(loopbackHtml(false, '로그인 확인 실패', '보안 확인(state)이 일치하지 않아요. RefPod 설정에서 다시 시도해 주세요.'));
            return;
          }
          try {
            const tokenRes = await postJson(endpoints.openaiTokenUrl, {
              grant_type: 'authorization_code',
              code,
              redirect_uri: flow.redirectUri,
              client_id: OPENAI.clientId,
              code_verifier: flow.verifier,
            });
            if (!tokenRes.ok || !tokenRes.data || !tokenRes.data.access_token) {
              throw oauthError(
                'ChatGPT 로그인 토큰을 받지 못했어요. 다시 시도해 주세요.',
                'OAUTH_EXCHANGE_FAILED',
                502,
                String((tokenRes.data && (tokenRes.data.error_description || tokenRes.data.error)) || tokenRes.text || '').slice(0, 300)
              );
            }
            const parsed = parseOpenAITokenResponse(tokenRes.data, {});
            configStore.setOAuth('openai', { ...parsed, source: 'login', hasSession: true });
            flow.status = 'complete';
            flow.completedAt = Date.now();
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(loopbackHtml(true, 'ChatGPT 연결 완료', 'RefPod에 ChatGPT 계정이 연결됐어요. 설정 화면으로 돌아가 연결 테스트를 해 보세요.'));
          } catch (err) {
            flow.status = 'error';
            flow.error = err instanceof Error ? err.message : String(err);
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(loopbackHtml(false, '연결에 실패했어요', '토큰 교환 중 문제가 발생했어요. RefPod 설정에서 다시 시도해 주세요.'));
          }
        } catch (err) {
          try {
            res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('error');
          } catch {
            // ignore
          }
        }
      });
      flow.server = server;
      server.once('error', (err) => {
        flows.delete(flowId);
        if (err && err.code === 'EADDRINUSE') {
          reject(
            oauthError(
              `로컬 콜백 포트(${port})가 이미 사용 중이에요. Codex CLI를 종료한 뒤 다시 시도하거나 “Codex CLI 로그인 가져오기”를 사용해 주세요.`,
              'PORT_IN_USE',
              409
            )
          );
        } else {
          reject(oauthError('로컬 로그인 서버를 시작하지 못했어요.', 'OAUTH_START_FAILED', 500, String(err && err.message ? err.message : err)));
        }
      });
      server.listen(port, '127.0.0.1', () => {
        flows.set(flowId, flow);
        resolve({ flowId, method: 'loopback', authUrl: authorize.toString(), redirectUri });
      });
    });
  }

  function closeOpenAIFlow(flow) {
    if (!flow) return;
    try {
      if (flow.server) flow.server.close();
    } catch {
      // ignore
    }
  }

  async function refreshOpenAI(stored) {
    if (!stored.refreshToken) {
      throw oauthError('ChatGPT 로그인이 만료됐어요. 설정에서 다시 로그인해 주세요.', 'OAUTH_EXPIRED', 401);
    }
    const res = await postJson(endpoints.openaiTokenUrl, {
      grant_type: 'refresh_token',
      client_id: OPENAI.clientId,
      refresh_token: stored.refreshToken,
      refresh_reason: 'proactive_expiry',
    });
    if (!res.ok || !res.data || !res.data.access_token) {
      const error = String((res.data && res.data.error) || '');
      if (res.status === 400 || res.status === 401 || error === 'invalid_grant') {
        throw oauthError('ChatGPT 로그인이 만료됐어요. 설정에서 다시 로그인해 주세요.', 'OAUTH_EXPIRED', 401, error);
      }
      throw oauthError('ChatGPT 토큰을 갱신하지 못했어요. 잠시 후 다시 시도해 주세요.', 'OAUTH_REFRESH_FAILED', 502, String(res.text || '').slice(0, 200));
    }
    return parseOpenAITokenResponse(res.data, stored);
  }

  /* ----------------------- CLI login import / sync ----------------------- */

  function codexEntry() {
    const data = readJsonFile(cliPaths.codexAuth);
    if (!data || typeof data !== 'object') return null;
    const tokens = data.tokens && typeof data.tokens === 'object' ? data.tokens : null;
    if (!tokens || !tokens.access_token) return null;
    return { data, tokens };
  }

  function grokEntry() {
    const data = readJsonFile(cliPaths.grokAuth);
    if (!data || typeof data !== 'object') return null;
    const preferredKey = `${XAI.issuer}::${XAI.clientId}`;
    let key = data[preferredKey] ? preferredKey : '';
    if (!key) {
      for (const k of Object.keys(data)) {
        const v = data[k];
        if (v && typeof v === 'object' && typeof v.key === 'string' && v.key) {
          key = k;
          break;
        }
      }
    }
    if (!key) return null;
    return { data, key, entry: data[key] };
  }

  function tokensFromCodex(tokens, data) {
    const accessToken = tokens.access_token || '';
    const claims = openaiClaims(tokens.id_token || '', accessToken);
    return {
      accessToken,
      refreshToken: tokens.refresh_token || '',
      idToken: tokens.id_token || '',
      expiresAt: jwtExpiryMs(accessToken) || 0,
      accountId: tokens.account_id || claims.accountId || '',
      email: claims.email || '',
      plan: claims.plan || '',
      source: 'cli',
      hasSession: true,
      needsReauth: false,
    };
  }

  function tokensFromGrok(entry) {
    const accessToken = entry.key || '';
    const payload = decodeJwt(accessToken) || {};
    const expMs = entry.expires_at ? Date.parse(entry.expires_at) : 0;
    return {
      accessToken,
      refreshToken: entry.refresh_token || '',
      expiresAt: Number.isFinite(expMs) && expMs > 0 ? expMs : jwtExpiryMs(accessToken) || 0,
      accountId: entry.principal_id || entry.user_id || payload.sub || '',
      email: entry.email || payload.email || '',
      plan: '',
      source: 'cli',
      hasSession: true,
      needsReauth: false,
    };
  }

  function importCli(provider) {
    if (provider === 'openai') {
      const found = codexEntry();
      if (!found) {
        throw oauthError(
          'Codex CLI 로그인 정보를 찾을 수 없어요. Codex CLI에서 ChatGPT로 로그인했는지 확인하거나 “브라우저로 ChatGPT 로그인”을 사용해 주세요.',
          'CLI_NOT_FOUND',
          400
        );
      }
      if (found.data.auth_mode && found.data.auth_mode !== 'chatgpt') {
        throw oauthError(
          'Codex CLI가 ChatGPT 계정이 아닌 API 키 모드로 로그인되어 있어요. Codex CLI에서 `codex login`으로 ChatGPT 로그인 후 다시 시도해 주세요.',
          'CLI_NOT_CHATGPT',
          400
        );
      }
      const parsed = tokensFromCodex(found.tokens, found.data);
      configStore.setOAuth('openai', parsed);
      return { provider, oauth: publicOAuth('openai'), message: 'Codex CLI의 ChatGPT 로그인을 가져왔어요.' };
    }
    if (provider === 'xai') {
      const found = grokEntry();
      if (!found || !found.entry.key) {
        throw oauthError(
          'Grok CLI 로그인 정보를 찾을 수 없어요. Grok CLI에서 `grok login`으로 로그인했는지 확인하거나 “Grok 계정으로 로그인”을 사용해 주세요.',
          'CLI_NOT_FOUND',
          400
        );
      }
      const parsed = tokensFromGrok(found.entry);
      configStore.setOAuth('xai', parsed);
      return { provider, oauth: publicOAuth('xai'), message: 'Grok CLI의 로그인을 가져왔어요.' };
    }
    throw oauthError('이 제공사는 CLI 로그인 가져오기를 지원하지 않아요.', 'CLI_NOT_SUPPORTED', 400);
  }

  function syncCliIfNewer(provider, stored) {
    if (provider === 'openai') {
      const found = codexEntry();
      if (!found) return null;
      const fresh = tokensFromCodex(found.tokens, found.data);
      if (!fresh.accessToken || fresh.accessToken === stored.accessToken) return null;
      if (fresh.expiresAt && fresh.expiresAt > (stored.expiresAt || 0)) return fresh;
      return null;
    }
    if (provider === 'xai') {
      const found = grokEntry();
      if (!found || !found.entry.key) return null;
      const fresh = tokensFromGrok(found.entry);
      if (!fresh.accessToken || fresh.accessToken === stored.accessToken) return null;
      if (fresh.expiresAt && fresh.expiresAt > (stored.expiresAt || 0)) return fresh;
      return null;
    }
    return null;
  }

  function writeBackCli(provider, saved, previous) {
    try {
      if (provider === 'openai') {
        const found = codexEntry();
        if (!found) return false;
        // CLI가 그 사이 자체 갱신한 경우 덮어쓰지 않는다.
        if (found.tokens.access_token !== previous.accessToken) return false;
        const data = found.data;
        data.tokens = {
          ...found.tokens,
          access_token: saved.accessToken,
          refresh_token: saved.refreshToken || found.tokens.refresh_token,
          ...(saved.idToken ? { id_token: saved.idToken } : {}),
          ...(saved.accountId ? { account_id: saved.accountId } : {}),
        };
        data.last_refresh = new Date().toISOString();
        backupFile(cliPaths.codexAuth);
        atomicWriteJson(cliPaths.codexAuth, data);
        return true;
      }
      if (provider === 'xai') {
        const found = grokEntry();
        if (!found) return false;
        if (found.entry.key !== previous.accessToken) return false;
        found.entry.key = saved.accessToken;
        found.entry.refresh_token = saved.refreshToken || found.entry.refresh_token;
        if (saved.expiresAt) found.entry.expires_at = new Date(saved.expiresAt).toISOString();
        if (saved.email) found.entry.email = saved.email;
        backupFile(cliPaths.grokAuth);
        atomicWriteJson(cliPaths.grokAuth, found.data);
        return true;
      }
    } catch {
      // CLI 파일 동기화 실패는 치명적이지 않음 (RefPod 자체 토큰은 저장됨)
    }
    return false;
  }

  /* --------------------------- Token lifecycle -------------------------- */

  async function refreshProvider(provider, stored) {
    let fresh;
    if (provider === 'openai') fresh = await refreshOpenAI(stored);
    else if (provider === 'xai') fresh = await refreshXai(stored);
    else throw oauthError('이 제공사는 토큰 갱신이 필요하지 않아요.', 'OAUTH_NOT_SUPPORTED', 400);
    const previous = { ...stored };
    const saved = configStore.setOAuth(provider, {
      ...fresh,
      source: stored.source || 'login',
      hasSession: true,
    });
    if (saved.source === 'cli') writeBackCli(provider, saved, previous);
    return saved;
  }

  async function ensureAccessToken(provider, { force = false } = {}) {
    const stored = configStore.getOAuth(provider);
    if (!stored) throw oauthError('OAuth 로그인을 지원하지 않는 제공사예요.', 'OAUTH_NOT_SUPPORTED', 400);

    if (provider === 'google') {
      if (!stored.hasSession && !stored.accessToken) {
        throw oauthError(
          'Google 계정 OAuth 로그인이 필요해요. 설정 → Gemini 탭에서 “Google 계정 연결”을 눌러 주세요.',
          'NO_OAUTH',
          400
        );
      }
      const status = await checkAgyStatus();
      if (!status.available) throw oauthError(status.message, 'CLI_NOT_FOUND', 400);
      if (!status.loggedIn) {
        throw oauthError(
          'Antigravity CLI의 Google 로그인이 필요해요. 터미널에서 `agy login`을 실행하거나 설정에서 “Google 계정 연결”을 눌러 주세요.',
          'OAUTH_EXPIRED',
          401
        );
      }
      return { mode: 'cli', accessToken: '', accountId: stored.accountId || 'antigravity-cli', email: stored.email || '' };
    }

    if (!stored.accessToken && !stored.refreshToken) {
      throw oauthError(
        'OAuth 로그인이 필요해요. 설정 → AI 연결에서 계정으로 로그인해 주세요.',
        'NO_OAUTH',
        400
      );
    }

    // CLI에서 가져온 세션이라면 CLI가 그 사이 새 토큰으로 갱신했는지 먼저 확인
    if (stored.source === 'cli') {
      const newer = syncCliIfNewer(provider, stored);
      if (newer) {
        Object.assign(stored, newer);
        configStore.setOAuth(provider, newer);
      }
    }

    const now = Date.now();
    if (!force && stored.accessToken && stored.expiresAt && stored.expiresAt > now + ACCESS_TOKEN_SKEW_MS) {
      return { mode: 'token', accessToken: stored.accessToken, accountId: stored.accountId, email: stored.email };
    }
    if (!force && stored.accessToken && !stored.expiresAt) {
      return { mode: 'token', accessToken: stored.accessToken, accountId: stored.accountId, email: stored.email };
    }

    try {
      const saved = await refreshProvider(provider, stored);
      return { mode: 'token', accessToken: saved.accessToken, accountId: saved.accountId, email: saved.email, refreshed: true };
    } catch (err) {
      if (err instanceof LLMError && err.code === 'OAUTH_EXPIRED') {
        configStore.setOAuth(provider, { needsReauth: true });
      }
      throw err;
    }
  }

  async function forceRefresh(provider) {
    if (provider === 'google') return ensureAccessToken(provider);
    return ensureAccessToken(provider, { force: true });
  }

  /* ------------------------- Google (Antigravity) ------------------------ */

  async function startGoogleLogin() {
    const status = await checkAgyStatus({ fresh: true });
    if (!status.available) {
      return { method: 'cli', status: 'unavailable', message: status.message };
    }
    if (status.loggedIn) {
      configStore.setOAuth('google', { hasSession: true, source: 'cli', accountId: 'antigravity-cli', needsReauth: false });
      return { method: 'cli', status: 'complete', message: 'Antigravity CLI의 Google 로그인을 확인했어요.', oauth: publicOAuth('google') };
    }
    const flowId = 'flow_' + crypto.randomUUID();
    const flow = {
      provider: 'google',
      status: 'pending',
      createdAt: Date.now(),
      expiresAt: Date.now() + 5 * 60 * 1000,
      child: null,
      error: '',
    };
    flows.set(flowId, flow);
    if (!runAgyOverride) {
      try {
        const child = spawn(status.bin, ['login'], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'], env: { ...process.env } });
        flow.child = child;
        child.on('error', () => {});
        child.on('exit', (code) => {
          flow.childExited = true;
          flow.childCode = code;
        });
      } catch {
        flow.childExited = true;
        flow.childCode = -1;
      }
    }
    return {
      flowId,
      method: 'cli',
      status: 'pending',
      message: '브라우저에서 Google 계정 로그인을 완료해 주세요. 완료되면 자동으로 연결돼요.',
    };
  }

  async function pollGoogleLogin(flow) {
    const now = Date.now();
    if (now > flow.expiresAt) {
      try {
        if (flow.child) flow.child.kill();
      } catch {
        // ignore
      }
      return { status: 'expired', error: 'Google 로그인 대기 시간이 지났어요. 다시 시도하거나 터미널에서 `agy login`을 실행해 주세요.' };
    }
    const status = await checkAgyStatus({ fresh: true });
    if (status.loggedIn) {
      configStore.setOAuth('google', { hasSession: true, source: 'cli', accountId: 'antigravity-cli', needsReauth: false });
      return { status: 'complete', oauth: publicOAuth('google') };
    }
    if (flow.childExited && flow.childCode !== 0) {
      return {
        status: 'error',
        error: 'Antigravity CLI 로그인 창을 자동으로 열지 못했어요. 터미널에서 `agy login`을 직접 실행한 뒤 다시 확인해 주세요.',
      };
    }
    return { status: 'pending' };
  }

  async function runAntigravity({ model, system, userText, images = [], timeoutMs = 180000 }) {
    const status = await checkAgyStatus();
    if (!status.available) throw oauthError(status.message, 'CLI_NOT_FOUND', 400);
    if (!status.loggedIn) {
      throw oauthError(
        'Antigravity CLI의 Google 로그인이 필요해요. 설정 → Gemini 탭에서 “Google 계정 연결”을 누르거나 터미널에서 `agy login`을 실행해 주세요.',
        'OAUTH_EXPIRED',
        401
      );
    }
    const workDir = path.join(os.tmpdir(), `refpod-agy-${crypto.randomUUID().slice(0, 8)}`);
    fs.mkdirSync(workDir, { recursive: true });
    try {
      const fileNames = [];
      images.forEach((img, idx) => {
        const ext = img.mime === 'image/jpeg' ? 'jpg' : img.mime === 'image/webp' ? 'webp' : img.mime === 'image/gif' ? 'gif' : 'png';
        const name = `ref-${idx + 1}.${ext}`;
        fs.writeFileSync(path.join(workDir, name), Buffer.from(img.base64, 'base64'));
        fileNames.push(name);
      });
      let prompt = `${system}\n\n---\n\n${userText}`;
      if (fileNames.length) {
        prompt += `\n\n첨부 이미지: 이 작업 폴더에 있는 ${fileNames.join(', ')} 파일을 직접 읽어서 함께 분석하세요. (총 ${fileNames.length}장)`;
      }
      const args = ['--model', model, '--output-format', 'json', '--print-timeout', `${Math.ceil(timeoutMs / 1000)}s`, '-p', prompt];
      let res;
      if (runAgyOverride) {
        res = await runAgyOverride(args, { cwd: workDir, timeoutMs });
      } else {
        res = await spawnCapture(status.bin, args, { cwd: workDir, timeoutMs, input: '' });
      }
      if (res.timedOut) {
        throw new LLMError('Gemini(Antigravity CLI) 응답 시간이 초과됐어요. 잠시 후 다시 시도해 주세요.', 'TIMEOUT', 504);
      }
      const stdout = String(res.stdout || '').trim();
      const stderr = String(res.stderr || '').trim();
      let data = null;
      try {
        data = JSON.parse(stdout);
      } catch {
        data = null;
      }
      if (data && typeof data === 'object' && typeof data.response === 'string') {
        if (data.status && data.status !== 'SUCCESS' && !data.response.trim()) {
          throw new LLMError(
            `Gemini(Antigravity CLI)가 응답을 완료하지 못했어요. (${data.status})`,
            'PROVIDER_ERROR',
            502,
            stderr.slice(0, 300)
          );
        }
        const text = data.response.trim();
        if (!text) {
          throw new LLMError('Gemini(Antigravity CLI)가 빈 응답을 반환했어요. 모델명을 확인하거나 다시 시도해 주세요.', 'EMPTY_RESPONSE', 502, stderr.slice(0, 300));
        }
        return { text, usage: data.usage || null, raw: data };
      }
      if (res.code !== 0) {
        throw new LLMError(
          'Gemini(Antigravity CLI) 호출에 실패했어요. 설정의 모델명과 Google 로그인 상태를 확인해 주세요.',
          'PROVIDER_ERROR',
          502,
          (stderr || stdout).slice(0, 400)
        );
      }
      const text = stdout;
      if (!text) {
        throw new LLMError('Gemini(Antigravity CLI)가 빈 응답을 반환했어요.', 'EMPTY_RESPONSE', 502, stderr.slice(0, 300));
      }
      return { text, usage: null, raw: null };
    } finally {
      try {
        fs.rmSync(workDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }

  /* ------------------------------ Dispatch ------------------------------ */

  async function startLogin(provider) {
    if (provider === 'xai') return startGrokLogin();
    if (provider === 'openai') return startOpenAILogin();
    if (provider === 'google') return startGoogleLogin();
    throw oauthError('이 제공사는 OAuth 로그인을 지원하지 않아요.', 'OAUTH_NOT_SUPPORTED', 400);
  }

  async function pollLogin(provider, flowId) {
    pruneFlows();
    const flow = flows.get(flowId);
    if (!flow || flow.provider !== provider) {
      return { status: 'expired', error: '로그인 요청을 찾을 수 없어요. 다시 시도해 주세요.' };
    }
    let result;
    if (provider === 'xai') result = await pollGrokLogin(flow);
    else if (provider === 'google') result = await pollGoogleLogin(flow);
    else if (provider === 'openai') {
      if (flow.status === 'pending' && Date.now() > flow.expiresAt) {
        flow.status = 'expired';
        flow.error = '로그인 대기 시간이 지났어요. 다시 시도해 주세요.';
      }
      if (flow.status === 'complete') result = { status: 'complete', oauth: publicOAuth('openai') };
      else if (flow.status === 'error') result = { status: 'error', error: flow.error || '로그인에 실패했어요.' };
      else if (flow.status === 'expired') result = { status: 'expired', error: flow.error };
      else result = { status: 'pending' };
    } else {
      result = { status: 'error', error: '지원하지 않는 로그인 방식이에요.' };
    }
    if (result.status === 'complete' && flow.completedAt && Date.now() - flow.completedAt > 60000) {
      closeOpenAIFlow(flow);
      flows.delete(flowId);
    } else if (['error', 'expired', 'denied'].includes(result.status) && flow.provider !== 'openai') {
      flows.delete(flowId);
    } else if (['expired', 'denied'].includes(result.status)) {
      closeOpenAIFlow(flow);
      flows.delete(flowId);
    }
    return result;
  }

  function cancelLogin(provider, flowId) {
    const flow = flows.get(flowId);
    if (flow) {
      closeOpenAIFlow(flow);
      try {
        if (flow.child) flow.child.kill();
      } catch {
        // ignore
      }
      flows.delete(flowId);
    }
    if (!flowId) {
      for (const [id, f] of flows) {
        if (f.provider === provider) {
          closeOpenAIFlow(f);
          try {
            if (f.child) f.child.kill();
          } catch {
            // ignore
          }
          flows.delete(id);
        }
      }
    }
    return { ok: true };
  }

  function logout(provider) {
    cancelLogin(provider);
    configStore.clearOAuth(provider);
    return { ok: true, oauth: publicOAuth(provider) };
  }

  async function getStatus() {
    const agy = await checkAgyStatus();
    return {
      providers: {
        openai: {
          oauth: publicOAuth('openai'),
          cli: { available: Boolean(codexEntry()), label: 'Codex CLI 로그인 가져오기' },
        },
        google: {
          oauth: publicOAuth('google'),
          cli: { available: agy.available, loggedIn: agy.loggedIn, bin: agy.bin, message: agy.message },
        },
        xai: {
          oauth: publicOAuth('xai'),
          cli: { available: Boolean(grokEntry()), label: 'Grok CLI 로그인 가져오기' },
        },
      },
    };
  }

  function dispose() {
    for (const [id, flow] of flows) {
      closeOpenAIFlow(flow);
      try {
        if (flow.child) flow.child.kill();
      } catch {
        // ignore
      }
      flows.delete(id);
    }
  }

  return {
    startLogin,
    pollLogin,
    cancelLogin,
    importCli,
    logout,
    getStatus,
    ensureAccessToken,
    forceRefresh,
    checkAgyStatus,
    runAntigravity,
    publicOAuth,
    dispose,
    endpoints,
    clientIds: { xai: XAI.clientId, openai: OPENAI.clientId },
    inferenceUrls: { xai: XAI.inferenceUrl, openai: OPENAI.inferenceUrl, xaiVersion: XAI.clientVersion },
  };
}

module.exports = {
  createOAuthManager,
  XAI,
  OPENAI,
  decodeJwt,
  jwtExpiryMs,
};
