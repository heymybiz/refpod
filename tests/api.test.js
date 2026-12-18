'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const AdmZip = require('adm-zip');
const ExcelJS = require('exceljs');

const { createApp } = require('../server/app');
const { parseYouTubeId, detectSource, normalizeUrl } = require('../server/sources');
const { parseAnalysisText } = require('../server/parser');
const { parseCodexSse } = require('../server/llm');

const ROOT = path.join(__dirname, '..');
const TMP_DIR = path.join(__dirname, '.tmp', `api-test-${process.pid}`);
const FAKE_HOME = path.join(TMP_DIR, 'fake-home');
const OAUTH_CALLBACK_PORT = 15000 + (process.pid % 10000);
const realFetch = global.fetch.bind(global);

function makeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig`;
}

function futureSec(offsetSec = 3600) {
  return Math.floor(Date.now() / 1000) + offsetSec;
}

async function fakeRunAgy(args, opts) {
  if (args[0] === 'login' && args[1] === '--status') {
    if (mockState.agyLoggedIn) return { code: 0, stdout: 'Signed in (Google OAuth).\n', stderr: '' };
    return { code: 1, stdout: '', stderr: 'Not signed in\n' };
  }
  const modelIdx = args.indexOf('--model');
  const pIdx = args.indexOf('-p');
  const model = modelIdx >= 0 ? args[modelIdx + 1] : '';
  const prompt = pIdx >= 0 ? args[pIdx + 1] : '';
  const files = fs.existsSync(opts.cwd) ? fs.readdirSync(opts.cwd) : [];
  mockState.lastAgy = { args, model, prompt, cwd: opts.cwd, files };
  const isTest = /connection test/i.test(prompt);
  const response = isTest ? 'OK' : JSON.stringify(MOCK_ANALYSIS);
  return { code: 0, stdout: JSON.stringify({ status: 'SUCCESS', response, usage: { total_tokens: 77 } }), stderr: '' };
}

const MOCK_REPORT = `# 모의 레퍼런스 6축 분석

- 제목: Mock Neon Reference
- 출처: Local Test
- 사양: 16:9 · 4K (추정)
- 컨셉: 모의 네온 · 젖은 노면
- 분석일: 2026-12-17

## 컷 구조표

| # | TC | 내용 | 샷타입 |
|---|---|---|---|
| 1 | 00:00–00:02 | 네온이 반사되는 젖은 도로 | 와이드 |
| 2 | 00:02–00:04 | 인물 실루엣 클로즈업 | 미디엄 |

## ① 라이팅
- 측면 네온 실용광이 키 라이트 역할을 한다.
- 딥 블루 앰비언트가 섀도우를 채운다.
- 지평선 부근에 보랏빛 헤이즈를 깐다.
- 재현 키워드: neon backlight, wet reflection

## ② 재질·텍스처
- 젖은 아스팔트의 입자와 얇은 수막이 반사된다.
- 재현 키워드: wet asphalt texture, film grain

## ③ 구도·카메라
- 낮은 수평선과 로우 앵글 구도.
- 재현 키워드: low angle, wide lens

## ④ VFX
- 노면 반사 시뮬레이션 레이어.
- 재현 키워드: neon reflection simulation

## ⑤ 컬러 그레이드
- 딥 네이비 섀도우와 마젠타 포인트.
- 시안과 앰버를 보조 포인트로 배치한다.
- 하이라이트 롤오프를 완만하게 유지한다.
- 재현 키워드: deep navy shadows, magenta accents

## ⑥ 텍스트·CG
- 절제된 엔드카드 타이포.
- 재현 키워드: minimal typography

## 한 줄 총평
모의 네온 · 젖은 노면 · 시네마틱 대비를 핵심 자산으로 고정한다.`;

const MOCK_ANALYSIS = {
  axes: ['vfx', 'color'],
  keywords: '모의 네온 · 젖은 노면',
  why: '자동 분석이 제안한 선정 이유',
  prompt_directive: 'mock neon backlight, wet asphalt reflection, cinematic',
  report: MOCK_REPORT,
};

let tmpDir;
let instance;
let server;
let baseUrl;
let mockServer;
let mockBase;
let mockState;

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

function json(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

function startMockServer() {
  return new Promise((resolve) => {
    mockServer = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const pathname = url.pathname;
      try {
        if (pathname === '/page') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`<!doctype html><html><head>
            <title>Fallback Title</title>
            <meta property="og:title" content="Mock OG Page">
            <meta property="og:description" content="테스트용 OG 설명">
            <meta property="og:site_name" content="MockSite">
            <meta property="og:image" content="/og.png">
          </head><body>mock page</body></html>`);
          return;
        }
        if (pathname === '/page-fast') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`<!doctype html><html><head>
            <title>Fallback Fast Title</title>
            <meta property="og:title" content="Mock Fast Page">
            <meta property="og:description" content="빠른 수집 테스트용 페이지">
            <meta property="og:site_name" content="MockFast">
            <meta property="og:image" content="/og.png">
          </head><body>mock fast page</body></html>`);
          return;
        }
        if (pathname === '/page-noimg') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`<!doctype html><html><head><title>No Image Page</title></head><body>no image</body></html>`);
          return;
        }
        if (pathname === '/page-blocked') {
          res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<html><head><title>Forbidden</title></head><body>blocked</body></html>');
          return;
        }
        if (pathname === '/og.png') {
          const pngPath = path.join(tmpDir, 'media', 'seed_shotdeck.png');
          const buf = fs.existsSync(pngPath) ? fs.readFileSync(pngPath) : Buffer.alloc(0);
          res.writeHead(200, { 'Content-Type': 'image/png' });
          res.end(buf);
          return;
        }
        if (pathname === '/xai-device/code' && req.method === 'POST') {
          const raw = await readBody(req);
          mockState.lastXaiDevice = Object.fromEntries(new URLSearchParams(raw));
          return json(res, 200, {
            device_code: 'dev-123',
            user_code: 'ABCD-EFGH',
            verification_uri: 'https://accounts.x.ai/oauth2/device',
            verification_uri_complete: 'https://accounts.x.ai/oauth2/device?user_code=ABCD-EFGH',
            expires_in: 600,
            interval: 1,
          });
        }
        if (pathname === '/xai-token' && req.method === 'POST') {
          const raw = await readBody(req);
          const params = new URLSearchParams(raw);
          mockState.lastXaiToken = Object.fromEntries(params);
          const grant = params.get('grant_type');
          if (grant === 'urn:ietf:params:oauth:grant-type:device_code') {
            if (params.get('device_code') !== 'dev-123') return json(res, 400, { error: 'invalid_grant' });
            if (!mockState.deviceApproved) return json(res, 400, { error: 'authorization_pending', error_description: 'User has not yet authorized' });
            const access = makeJwt({ sub: 'xai-user-1', email: 'grok@example.com', exp: futureSec() });
            return json(res, 200, { access_token: access, refresh_token: 'grok-refresh-1', expires_in: 3600, token_type: 'Bearer' });
          }
          if (grant === 'refresh_token') {
            if (params.get('refresh_token') === 'grok-refresh-1') {
              const access = makeJwt({ sub: 'xai-user-1', email: 'grok@example.com', exp: futureSec() });
              return json(res, 200, { access_token: access, refresh_token: 'grok-refresh-2', expires_in: 3600 });
            }
            return json(res, 400, { error: 'invalid_grant' });
          }
          return json(res, 400, { error: 'unsupported_grant_type' });
        }
        if (pathname === '/openai-token' && req.method === 'POST') {
          const raw = await readBody(req);
          const body = JSON.parse(raw || '{}');
          mockState.lastOpenAIToken = { body, headers: req.headers };
          if (body.grant_type === 'authorization_code') {
            if (body.code !== 'mock-code' || !body.code_verifier) return json(res, 400, { error: 'invalid_grant' });
            const access = makeJwt({
              sub: 'openai-user-1',
              email: 'chatgpt@example.com',
              exp: futureSec(),
              'https://api.openai.com/auth': { chatgpt_account_id: 'acct-oauth-1', chatgpt_plan_type: 'plus' },
            });
            const idToken = makeJwt({
              email: 'chatgpt@example.com',
              'https://api.openai.com/auth': { chatgpt_account_id: 'acct-oauth-1', chatgpt_plan_type: 'plus' },
            });
            return json(res, 200, { access_token: access, refresh_token: 'openai-refresh-1', id_token: idToken, expires_in: 3600 });
          }
          if (body.grant_type === 'refresh_token') {
            if (body.refresh_token === 'openai-refresh-1') {
              const access = makeJwt({
                sub: 'openai-user-1',
                email: 'chatgpt@example.com',
                exp: futureSec(),
                'https://api.openai.com/auth': { chatgpt_account_id: 'acct-oauth-1', chatgpt_plan_type: 'plus' },
              });
              return json(res, 200, { access_token: access, refresh_token: 'openai-refresh-2', expires_in: 3600 });
            }
            return json(res, 400, { error: 'invalid_grant' });
          }
          return json(res, 400, { error: 'unsupported_grant_type' });
        }
        if (pathname === '/codex/responses' && req.method === 'POST') {
          const raw = await readBody(req);
          const body = JSON.parse(raw || '{}');
          mockState.lastCodex = { headers: req.headers, body };
          if (String(req.headers.authorization || '').includes('bad-oauth')) {
            return json(res, 401, { error: { message: 'invalid oauth token' } });
          }
          const instructions = String(body.instructions || '');
          const isTest = /connection test/i.test(instructions);
          const payloadText = isTest ? 'OK' : JSON.stringify(MOCK_ANALYSIS);
          const mid = Math.ceil(payloadText.length / 2);
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
          res.write(`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: payloadText.slice(0, mid) })}\n\n`);
          res.write(`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: payloadText.slice(mid) })}\n\n`);
          res.write(
            `data: ${JSON.stringify({
              type: 'response.completed',
              response: {
                output: [{ type: 'message', content: [{ type: 'output_text', text: payloadText }] }],
                usage: { total_tokens: 42 },
              },
            })}\n\n`
          );
          res.end('data: [DONE]\n\n');
          return;
        }
        if (pathname === '/xai-grok/v1/chat/completions' && req.method === 'POST') {
          const raw = await readBody(req);
          const body = JSON.parse(raw || '{}');
          mockState.lastGrok = { headers: req.headers, body, pathname };
          if (String(req.headers.authorization || '').includes('bad-oauth')) {
            return json(res, 401, { error: { message: 'bad oauth token' } });
          }
          const sys = body.messages && body.messages[0] ? String(body.messages[0].content || '') : '';
          const isTest = /connection test/i.test(sys);
          return json(res, 200, {
            choices: [{ message: { role: 'assistant', content: isTest ? 'OK' : JSON.stringify(MOCK_ANALYSIS) } }],
            usage: { total_tokens: 11 },
          });
        }
        if (pathname.endsWith('/chat/completions') && req.method === 'POST') {
          const raw = await readBody(req);
          const body = JSON.parse(raw || '{}');
          mockState.lastOpenAI = { headers: req.headers, body, pathname };
          const auth = String(req.headers.authorization || '');
          if (auth.includes('bad-key')) {
            return json(res, 401, { error: { message: 'Incorrect API key provided' } });
          }
          const systemText = body.messages && body.messages[0] ? String(body.messages[0].content || '') : '';
          const isTest = /connection test/i.test(systemText);
          const content = isTest
            ? 'OK'
            : body.model === 'plain-model'
            ? MOCK_REPORT
            : JSON.stringify(MOCK_ANALYSIS);
          return json(res, 200, {
            choices: [{ message: { role: 'assistant', content } }],
            usage: { total_tokens: 123 },
          });
        }
        if (pathname === '/anthropic/v1/messages' && req.method === 'POST') {
          const raw = await readBody(req);
          const body = JSON.parse(raw || '{}');
          mockState.lastAnthropic = { headers: req.headers, body };
          if (String(req.headers['x-api-key'] || '').includes('bad-key')) {
            return json(res, 401, { error: { message: 'invalid x-api-key' } });
          }
          const isTest = /connection test/i.test(String(body.system || ''));
          const text = isTest ? 'OK' : JSON.stringify(MOCK_ANALYSIS);
          return json(res, 200, { content: [{ type: 'text', text }], usage: { input_tokens: 10, output_tokens: 20 } });
        }
        if (pathname.startsWith('/google/v1beta/models/') && pathname.endsWith(':generateContent') && req.method === 'POST') {
          const raw = await readBody(req);
          const body = JSON.parse(raw || '{}');
          mockState.lastGoogle = { headers: req.headers, body, pathname };
          if (String(req.headers['x-goog-api-key'] || '').includes('bad-key')) {
            return json(res, 403, { error: { message: 'API key not valid' } });
          }
          const sys = body.system_instruction && body.system_instruction.parts ? String(body.system_instruction.parts[0].text || '') : '';
          const isTest = /connection test/i.test(sys);
          const text = isTest ? 'OK' : JSON.stringify(MOCK_ANALYSIS);
          return json(res, 200, { candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }] });
        }
        json(res, 404, { error: 'mock not found' });
      } catch (err) {
        json(res, 500, { error: String(err && err.message ? err.message : err) });
      }
    });
    mockServer.listen(0, '127.0.0.1', () => {
      mockBase = `http://127.0.0.1:${mockServer.address().port}`;
      resolve();
    });
  });
}

async function api(pathname, options = {}) {
  const { method = 'GET', body, formData } = options;
  const init = { method, headers: {} };
  if (formData) init.body = formData;
  else if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await realFetch(baseUrl + pathname, init);
  const ct = res.headers.get('content-type') || '';
  let data;
  if (ct.includes('application/json')) data = await res.json();
  else if (ct.includes('text/')) data = await res.text();
  else data = Buffer.from(await res.arrayBuffer());
  return { res, data };
}

async function uploadMedia(refId, files) {
  const form = new FormData();
  for (const f of files) {
    form.append('files', new Blob([f.buffer], { type: f.type }), f.name);
  }
  const res = await realFetch(`${baseUrl}/api/references/${refId}/media`, { method: 'POST', body: form });
  return { res, data: await res.json() };
}

test.before(async () => {
  tmpDir = TMP_DIR;
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
  fs.mkdirSync(TMP_DIR, { recursive: true });
  fs.mkdirSync(path.join(FAKE_HOME, '.codex'), { recursive: true });
  fs.mkdirSync(path.join(FAKE_HOME, '.grok'), { recursive: true });
  const cliOpenAiToken = makeJwt({ sub: 'openai-cli-user', email: 'codex-cli@example.com', exp: futureSec() });
  fs.writeFileSync(
    path.join(FAKE_HOME, '.codex', 'auth.json'),
    JSON.stringify({
      auth_mode: 'chatgpt',
      OPENAI_API_KEY: null,
      tokens: {
        access_token: cliOpenAiToken,
        refresh_token: 'openai-refresh-1',
        account_id: 'acct-cli-1',
      },
      last_refresh: new Date().toISOString(),
    })
  );
  const cliGrokToken = makeJwt({ sub: 'xai-cli-user', email: 'grok-cli@example.com', exp: futureSec() });
  fs.writeFileSync(
    path.join(FAKE_HOME, '.grok', 'auth.json'),
    JSON.stringify({
      'https://auth.x.ai::b1a00492-073a-47ea-816f-4c329264a828': {
        key: cliGrokToken,
        auth_mode: 'oidc',
        user_id: 'xai-cli-user',
        email: 'grok-cli@example.com',
        refresh_token: 'grok-refresh-cli',
        expires_at: new Date(Date.now() + 3600 * 1000).toISOString(),
      },
    })
  );
  mockState = {
    lastOpenAI: null,
    lastAnthropic: null,
    lastGoogle: null,
    lastCodex: null,
    lastGrok: null,
    lastXaiToken: null,
    lastXaiDevice: null,
    lastOpenAIToken: null,
    lastAgy: null,
    deviceApproved: false,
    agyLoggedIn: false,
    cliOpenAiToken,
    cliGrokToken,
  };
  await startMockServer();
  instance = createApp({
    dataDir: TMP_DIR,
    oauthOptions: {
      endpoints: {
        xaiDeviceCodeUrl: `${mockBase}/xai-device/code`,
        xaiTokenUrl: `${mockBase}/xai-token`,
        openaiAuthorizeUrl: 'https://auth.openai.com/oauth/authorize',
        openaiTokenUrl: `${mockBase}/openai-token`,
        openaiCallbackPort: OAUTH_CALLBACK_PORT,
      },
      cliPaths: {
        codexAuth: path.join(FAKE_HOME, '.codex', 'auth.json'),
        grokAuth: path.join(FAKE_HOME, '.grok', 'auth.json'),
      },
      runAgy: fakeRunAgy,
    },
  });
  await new Promise((resolve) => {
    server = instance.app.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });

  // 외부 YouTube 호출은 오프라인에서도 결정적으로 동작하도록 가로챈다.
  global.fetch = async (url, opts) => {
    const u = String(url);
    if (u.startsWith('https://www.youtube.com/oembed')) {
      return new Response(
        JSON.stringify({
          title: 'Mock YouTube Title',
          author_name: 'Mock Channel',
          thumbnail_url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (u.startsWith('https://i.ytimg.com/') || u.startsWith('https://img.youtube.com/')) {
      const png = fs.readFileSync(path.join(TMP_DIR, 'media', 'seed_shotdeck.png'));
      return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
    }
    return realFetch(url, opts);
  };
});

test.after(async () => {
  global.fetch = realFetch;
  if (server) await new Promise((resolve) => server.close(resolve));
  if (mockServer) await new Promise((resolve) => mockServer.close(resolve));
  if (instance) instance.close();
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

test('1. 초기 시드 3건과 10개 컬럼 데이터가 준비된다', async () => {
  const { res, data } = await api('/api/references?sort=no');
  assert.equal(res.status, 200);
  assert.equal(data.items.length, 3);
  assert.deepEqual(data.items.map((r) => r.no), [1, 2, 3]);
  assert.deepEqual(data.items.map((r) => r.source), ['tvcf', 'shotdeck', 'youtube']);
  assert.equal(data.facets.total, 3);
  assert.equal(data.facets.favorites, 1);
  assert.equal(data.facets.analyzed, 3);
  assert.equal(data.facets.sources.youtube, 1);
  assert.equal(data.facets.axes.color, 2);
  for (const ref of data.items) {
    for (const field of ['url', 'thumbnail', 'axes', 'keywords', 'why', 'prompt_directive', 'report']) {
      assert.ok(ref[field] !== undefined && ref[field] !== null, `${field} exists`);
    }
    assert.ok(ref.thumbnail.startsWith('/media/seed_'));
    assert.ok(fs.existsSync(path.join(TMP_DIR, 'media', ref.thumbnail.slice('/media/'.length))));
    assert.ok(ref.captures.length >= 2);
    assert.ok(ref.report.includes('재현 키워드:'));
    assert.ok(ref.report.includes('한 줄 총평'));
  }
  const { data: health } = await api('/api/health');
  assert.equal(health.ok, true);
  assert.equal(health.name, 'RefPod');
  assert.equal(health.counts.references, 3);
  assert.equal(health.counts.mediaFiles, 9);
  assert.equal(health.mode, 'auto');
});

test('2. 출처 자동 분류와 YouTube ID 파싱이 모든 패턴을 처리한다', () => {
  assert.equal(parseYouTubeId('https://youtu.be/khcK6ZPtp9o?si=abc'), 'khcK6ZPtp9o');
  assert.equal(parseYouTubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10s'), 'dQw4w9WgXcQ');
  assert.equal(parseYouTubeId('https://youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(parseYouTubeId('https://www.youtube.com/embed/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(parseYouTubeId('dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(parseYouTubeId('https://example.com/watch?v=dQw4w9WgXcQ'), null);
  assert.equal(parseYouTubeId('not-a-valid-id'), null);

  assert.equal(detectSource('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'youtube');
  assert.equal(detectSource('https://www.instagram.com/reel/abc/'), 'instagram');
  assert.equal(detectSource('https://www.threads.net/@user/post/abc'), 'threads');
  assert.equal(detectSource('https://www.xiaohongshu.com/explore/123'), 'xiaohongshu');
  assert.equal(detectSource('https://xhslink.com/a/b'), 'xiaohongshu');
  assert.equal(detectSource('https://www.tiktok.com/@user/video/123'), 'tiktok');
  assert.equal(detectSource('https://tvcf.co.kr/'), 'tvcf');
  assert.equal(detectSource('https://shotdeck.com/'), 'shotdeck');
  assert.equal(detectSource(''), 'local');
  assert.equal(detectSource('https://example.com/ref'), 'other');
  assert.equal(normalizeUrl('tvcf.co.kr'), 'https://tvcf.co.kr/');
  assert.throws(() => normalizeUrl('not a url'), /URL/);
});

test('3. URL 수집: YouTube(자동 썸네일/임베드), OG 페이지, 차단 사이트 안내', async () => {
  // 중복 YouTube URL은 기존 항목 반환
  const dup = await api('/api/references', { method: 'POST', body: { url: 'https://youtu.be/khcK6ZPtp9o?si=test' } });
  assert.equal(dup.res.status, 200);
  assert.equal(dup.data.duplicate, true);
  assert.equal(dup.data.reference.source, 'youtube');

  // 순수 11자리 ID로 새 YouTube 수집 (fetch 가로채기 사용)
  const yt = await api('/api/references', { method: 'POST', body: { url: 'dQw4w9WgXcQ' } });
  assert.equal(yt.res.status, 201);
  const ytRef = yt.data.reference;
  assert.equal(yt.data.duplicate, false);
  assert.equal(ytRef.source, 'youtube');
  assert.equal(ytRef.url, 'https://youtu.be/dQw4w9WgXcQ');
  assert.equal(ytRef.title, 'Mock YouTube Title');
  assert.equal(ytRef.meta.videoId, 'dQw4w9WgXcQ');
  assert.equal(ytRef.meta.embedUrl, 'https://www.youtube.com/embed/dQw4w9WgXcQ');
  assert.ok(ytRef.thumbnail.startsWith('/media/yt_dQw4w9WgXcQ_'));
  assert.ok(fs.existsSync(path.join(TMP_DIR, 'media', ytRef.thumbnail.slice('/media/'.length))));
  assert.equal(ytRef.meta.thumbnailAuto, true);

  // 같은 YouTube ID는 다른 URL 형태여도 중복 처리
  const dup2 = await api('/api/references', { method: 'POST', body: { url: 'https://www.youtube.com/shorts/dQw4w9WgXcQ' } });
  assert.equal(dup2.data.duplicate, true);
  assert.equal(dup2.data.reference.id, ytRef.id);

  // OG 메타데이터가 있는 일반 페이지
  const og = await api('/api/references', { method: 'POST', body: { url: `${mockBase}/page` } });
  assert.equal(og.res.status, 201);
  assert.equal(og.data.reference.source, 'other');
  assert.equal(og.data.reference.title, 'Mock OG Page');
  assert.ok(og.data.reference.thumbnail.startsWith('/media/og_'));
  assert.equal(og.data.reference.meta.fetchStatus, 'ok');
  assert.equal(og.data.reference.meta.siteName, 'MockSite');

  // OG 이미지가 없는 페이지
  const noimg = await api('/api/references', { method: 'POST', body: { url: `${mockBase}/page-noimg` } });
  assert.equal(noimg.res.status, 201);
  assert.equal(noimg.data.reference.title, 'No Image Page');
  assert.equal(noimg.data.reference.meta.fetchStatus, 'no_image');
  assert.equal(noimg.data.notice.type, 'info');
  assert.match(noimg.data.notice.message, /대표 이미지를 찾지 못했어요/);

  // 차단된 페이지도 오류 대신 저장 + 안내
  const blocked = await api('/api/references', { method: 'POST', body: { url: `${mockBase}/page-blocked` } });
  assert.equal(blocked.res.status, 201);
  assert.equal(blocked.data.reference.meta.fetchStatus, 'blocked');
  assert.equal(blocked.data.reference.thumbnail, '');
  assert.equal(blocked.data.notice.type, 'warning');
  assert.match(blocked.data.notice.message, /Ctrl\+V/);

  // 잘못된 URL은 400
  const bad = await api('/api/references', { method: 'POST', body: { url: 'not a valid url' } });
  assert.equal(bad.res.status, 400);
  assert.equal(bad.data.code, 'INVALID_URL');
});

test('4. 미디어 업로드·자동 썸네일·캡처 삭제·파일 정리', async () => {
  const pngA = fs.readFileSync(path.join(TMP_DIR, 'media', 'seed_tvcf.png'));
  const pngB = fs.readFileSync(path.join(TMP_DIR, 'media', 'seed_shotdeck.png'));

  const created = await api('/api/references', { method: 'POST', body: { url: '', source: 'local' } });
  const id = created.data.reference.id;
  assert.equal(created.data.reference.source, 'local');

  // 영상 먼저 업로드: 썸네일은 아직 없음
  const videoUp = await uploadMedia(id, [{ name: 'clip.mp4', type: 'video/mp4', buffer: Buffer.from('fake-mp4-data-for-api-test') }]);
  assert.equal(videoUp.res.status, 201);
  assert.equal(videoUp.data.added.length, 1);
  assert.equal(videoUp.data.added[0].type, 'video');
  assert.equal(videoUp.data.reference.thumbnail, '');
  assert.equal(videoUp.data.reference.captures.length, 1);
  assert.ok(videoUp.data.reference.captures[0].url.endsWith('.mp4'));

  // 이미지 업로드: 첫 이미지가 자동으로 대표 썸네일이 됨
  const imgUp = await uploadMedia(id, [{ name: 'capture-1.png', type: 'image/png', buffer: pngA }]);
  assert.equal(imgUp.res.status, 201);
  assert.equal(imgUp.data.thumbnailSet, true);
  const firstImageUrl = imgUp.data.added[0].url;
  assert.equal(imgUp.data.reference.thumbnail, firstImageUrl);
  assert.equal(imgUp.data.reference.meta.thumbnailAuto, false);
  assert.equal(imgUp.data.reference.captures.length, 2);

  // 두 번째 이미지: 이미 수동/자동 썸네일이 확정됐으므로 썸네일은 유지, 캡처만 추가
  const img2Up = await uploadMedia(id, [{ name: 'capture-2.png', type: 'image/png', buffer: pngB }]);
  assert.equal(img2Up.data.thumbnailSet, false);
  assert.equal(img2Up.data.reference.thumbnail, firstImageUrl);
  const secondCapture = img2Up.data.added[0];
  assert.equal(img2Up.data.reference.captures.length, 3);

  // 잘못된 파일 형식 거부
  const badUp = await uploadMedia(id, [{ name: 'evil.exe', type: 'application/octet-stream', buffer: Buffer.from('x') }]);
  assert.equal(badUp.res.status, 400);
  assert.equal(badUp.data.code, 'INVALID_FILE_TYPE');
  assert.equal(badUp.data.reference, undefined);
  const afterBad = await api(`/api/references/${id}`);
  assert.equal(afterBad.data.reference.captures.length, 3);

  // 썸네일을 두 번째 이미지로 변경
  const setThumb = await api(`/api/references/${id}`, { method: 'PATCH', body: { thumbnail: secondCapture.url } });
  assert.equal(setThumb.res.status, 200);
  assert.equal(setThumb.data.reference.thumbnail, secondCapture.url);

  // 대표 썸네일이던 캡처 삭제 -> 남은 이미지로 자동 변경 + 파일 정리
  const delCap = await api(`/api/references/${id}/captures/${secondCapture.id}`, { method: 'DELETE' });
  assert.equal(delCap.res.status, 200);
  assert.equal(delCap.data.reference.captures.length, 2);
  assert.equal(delCap.data.reference.thumbnail, firstImageUrl);
  assert.equal(fs.existsSync(path.join(TMP_DIR, 'media', secondCapture.url.slice('/media/'.length))), false);

  // PATCH 검증
  const tooManyAxes = await api(`/api/references/${id}`, { method: 'PATCH', body: { axes: ['vfx', 'color', 'camera'] } });
  assert.equal(tooManyAxes.res.status, 400);
  assert.match(tooManyAxes.data.error, /최대 2개/);
  const badAxis = await api(`/api/references/${id}`, { method: 'PATCH', body: { axes: ['unknown'] } });
  assert.equal(badAxis.res.status, 400);
  const okPatch = await api(`/api/references/${id}`, {
    method: 'PATCH',
    body: { axes: ['lighting', 'camera'], keywords: '업로드 테스트 키워드', why: '한 줄 이유', tags: ['#테스트', '업로드', '테스트'], favorite: true, memo: '메모 내용' },
  });
  assert.equal(okPatch.res.status, 200);
  assert.deepEqual(okPatch.data.reference.axes, ['lighting', 'camera']);
  assert.deepEqual(okPatch.data.reference.tags, ['테스트', '업로드']);
  assert.equal(okPatch.data.reference.favorite, true);

  // 검색/필터
  const search = await api('/api/references?search=' + encodeURIComponent('업로드 테스트'));
  assert.equal(search.data.items.length, 1);
  assert.equal(search.data.items[0].id, id);
  const favFilter = await api('/api/references?favorite=1&sort=no');
  assert.ok(favFilter.data.items.some((r) => r.id === id));
  const axisFilter = await api('/api/references?axis=camera&sort=no');
  assert.ok(axisFilter.data.items.some((r) => r.id === id));
  const localFilter = await api('/api/references?source=local&sort=no');
  assert.ok(localFilter.data.items.every((r) => r.source === 'local'));

  // 레퍼런스 삭제 시 미디어 파일 정리
  const mediaUrls = [okPatch.data.reference.thumbnail, ...okPatch.data.reference.captures.map((c) => c.url)];
  const delRef = await api(`/api/references/${id}`, { method: 'DELETE' });
  assert.equal(delRef.res.status, 200);
  for (const u of mediaUrls) {
    assert.equal(fs.existsSync(path.join(TMP_DIR, 'media', u.slice('/media/'.length))), false, `removed ${u}`);
  }
  const missing = await api(`/api/references/${id}`);
  assert.equal(missing.res.status, 404);
});

test('5. 6축 프롬프트와 수동 분석 텍스트 자동 정리', async () => {
  const ref = (await api('/api/references/1')).data.reference;
  const promptRes = await api(`/api/references/${ref.id}/prompt`);
  assert.equal(promptRes.res.status, 200);
  const prompt = promptRes.data.prompt;
  assert.match(prompt, /AInspire 레퍼런스 분석기/);
  for (const token of ['① 라이팅', '② 재질·텍스처', '③ 구도·카메라', '④ VFX', '⑤ 컬러 그레이드', '⑥ 텍스트·CG', '재현 키워드', '한 줄 총평', '(추정)', '컷 구조표']) {
    assert.ok(prompt.includes(token), `prompt includes ${token}`);
  }
  assert.ok(prompt.includes(ref.url));
  assert.ok(promptRes.data.images.length >= 1);

  // 자유 형식 보고서 파싱
  const parsed = parseAnalysisText(MOCK_REPORT);
  assert.deepEqual(parsed.axes, ['lighting', 'color']);
  assert.equal(parsed.keywords, '모의 네온 · 젖은 노면');
  assert.match(parsed.why, /모의 네온/);
  assert.match(parsed.prompt_directive, /neon backlight/);
  assert.match(parsed.prompt_directive, /deep navy shadows/);
  assert.equal(parsed.report, MOCK_REPORT);

  // 명시 라벨이 있는 텍스트
  const labeled = parseAnalysisText(
    '대표 축: VFX, 컬러 그레이드\n핵심 키워드: 네온 반사 · 젖은 도로\n왜 골랐나: 야간 무드 참고\n프롬프트 지시어: neon reflection, wet road\n\n리포트 본문입니다.'
  );
  assert.deepEqual(labeled.axes, ['vfx', 'color']);
  assert.equal(labeled.keywords, '네온 반사 · 젖은 도로');
  assert.equal(labeled.why, '야간 무드 참고');
  assert.equal(labeled.prompt_directive, 'neon reflection, wet road');
  assert.equal(labeled.report, '대표 축: VFX, 컬러 그레이드\n핵심 키워드: 네온 반사 · 젖은 도로\n왜 골랐나: 야간 무드 참고\n프롬프트 지시어: neon reflection, wet road\n\n리포트 본문입니다.');

  // JSON 입력도 지원
  const jsonParsed = parseAnalysisText(JSON.stringify({ ...MOCK_ANALYSIS, report: '```markdown\n' + MOCK_REPORT + '\n```' }));
  assert.deepEqual(jsonParsed.axes, ['vfx', 'color']);
  assert.equal(jsonParsed.report, MOCK_REPORT);

  // API 자동 정리 + 저장
  const res = await api('/api/tools/parse-analysis', { method: 'POST', body: { text: MOCK_REPORT } });
  assert.equal(res.res.status, 200);
  assert.deepEqual(res.data.axes, ['lighting', 'color']);
  assert.equal(res.data.keywords, '모의 네온 · 젖은 노면');
  assert.ok(res.data.prompt_directive.includes('neon backlight'));

  const empty = await api('/api/tools/parse-analysis', { method: 'POST', body: { text: '   ' } });
  assert.equal(empty.res.status, 400);
});

test('6. 설정: 방식 A/B 전환, API 키 비노출, 제공사별 연결 테스트', async () => {
  const initial = await api('/api/settings');
  assert.equal(initial.data.mode, 'auto');
  assert.equal(initial.data.provider, 'openai');
  assert.equal(JSON.stringify(initial.data).includes('"apiKey":'), false);

  const secret = 'sk-test-secret-1234';
  const saved = await api('/api/settings', {
    method: 'PUT',
    body: {
      mode: 'auto',
      provider: 'openai',
      providers: {
        openai: { authType: 'apiKey', apiKey: secret, model: 'mock-model', baseUrl: `${mockBase}/v1` },
        anthropic: { authType: 'apiKey', apiKey: 'ant-secret-9999', model: 'claude-mock', baseUrl: `${mockBase}/anthropic` },
        google: { authType: 'apiKey', apiKey: 'gem-secret-8888', model: 'gemini-mock', baseUrl: `${mockBase}/google` },
        xai: { authType: 'apiKey', apiKey: 'xai-secret-6666', model: 'grok-mock', baseUrl: `${mockBase}/xai/v1` },
        openrouter: { authType: 'apiKey', apiKey: 'or-secret-7777', model: 'openai/mock', baseUrl: `${mockBase}/openrouter/v1` },
      },
    },
  });
  assert.equal(saved.res.status, 200);
  assert.equal(saved.data.providers.openai.hasKey, true);
  assert.equal(saved.data.providers.openai.keyHint, '••••1234');
  assert.equal(JSON.stringify(saved.data).includes(secret), false);
  assert.equal(JSON.stringify(saved.data).includes('ant-secret'), false);
  // 원본 config.json에만 키가 저장된다
  const configRaw = JSON.parse(fs.readFileSync(path.join(TMP_DIR, 'config.json'), 'utf8'));
  assert.equal(configRaw.providers.openai.apiKey, secret);

  // 방식 A 전환 시 AI 분석 호출은 409
  const manual = await api('/api/settings', { method: 'PUT', body: { mode: 'manual' } });
  assert.equal(manual.data.mode, 'manual');
  assert.equal(manual.data.providers.openai.hasKey, true);
  const manualAnalyze = await api('/api/references/1/analyze', { method: 'POST' });
  assert.equal(manualAnalyze.res.status, 409);
  assert.equal(manualAnalyze.data.code, 'MANUAL_MODE');
  await api('/api/settings', { method: 'PUT', body: { mode: 'auto' } });

  // OpenAI 계열 연결 테스트
  const testOpenAI = await api('/api/settings/test', { method: 'POST', body: { provider: 'openai' } });
  assert.equal(testOpenAI.data.ok, true);
  assert.equal(testOpenAI.data.model, 'mock-model');
  assert.equal(mockState.lastOpenAI.headers.authorization, `Bearer ${secret}`);

  // Anthropic
  const testAnthropic = await api('/api/settings/test', { method: 'POST', body: { provider: 'anthropic' } });
  assert.equal(testAnthropic.data.ok, true);
  assert.equal(mockState.lastAnthropic.headers['x-api-key'], 'ant-secret-9999');
  assert.ok(Array.isArray(mockState.lastAnthropic.body.messages));

  // Google
  const testGoogle = await api('/api/settings/test', { method: 'POST', body: { provider: 'google' } });
  assert.equal(testGoogle.data.ok, true);
  assert.equal(mockState.lastGoogle.headers['x-goog-api-key'], 'gem-secret-8888');
  assert.ok(mockState.lastGoogle.pathname.includes('gemini-mock'));

  // xAI (Grok) — OpenAI 호환 Chat Completions 경로 사용
  const testXai = await api('/api/settings/test', { method: 'POST', body: { provider: 'xai' } });
  assert.equal(testXai.data.ok, true);
  assert.equal(mockState.lastOpenAI.headers.authorization, 'Bearer xai-secret-6666');
  assert.equal(mockState.lastOpenAI.pathname, '/xai/v1/chat/completions');
  assert.equal(mockState.lastOpenAI.body.model, 'grok-mock');

  // OpenRouter
  const testOR = await api('/api/settings/test', { method: 'POST', body: { provider: 'openrouter' } });
  assert.equal(testOR.data.ok, true);
  assert.equal(mockState.lastOpenAI.headers.authorization, 'Bearer or-secret-7777');
  assert.ok(mockState.lastOpenAI.headers['x-title'] === 'RefPod');

  // 잘못된 키 -> 친절한 오류
  const badTest = await api('/api/settings/test', { method: 'POST', body: { provider: 'openai', apiKey: 'bad-key-0000', baseUrl: `${mockBase}/v1`, model: 'mock-model' } });
  assert.equal(badTest.data.ok, false);
  assert.match(badTest.data.error, /API 키/);

  // 키 삭제
  const cleared = await api('/api/settings', { method: 'PUT', body: { providers: { openrouter: { clearKey: true } } } });
  assert.equal(cleared.data.providers.openrouter.hasKey, false);
  assert.equal(cleared.data.providers.openai.hasKey, true);
  // 다시 복구
  await api('/api/settings', { method: 'PUT', body: { providers: { openrouter: { apiKey: 'or-secret-7777' } } } });
});

test('7. 방식 B: AI 6축 분석 자동 채움(빈 필드만), 기존 값 보호·제안·되돌리기, 이미지 전송, 텍스트 폴백', async () => {
  // 빈 로컬 레퍼런스에 이미지를 붙이고 mock AI 분석 실행 (썸네일+캡처 이미지가 함께 전송돼야 함)
  const created = await api('/api/references', { method: 'POST', body: { url: '', source: 'local' } });
  const targetId = created.data.reference.id;
  const pngA = fs.readFileSync(path.join(TMP_DIR, 'media', 'seed_tvcf.png'));
  const pngB = fs.readFileSync(path.join(TMP_DIR, 'media', 'seed_shotdeck.png'));
  const up = await uploadMedia(targetId, [
    { name: 'shot-1.png', type: 'image/png', buffer: pngA },
    { name: 'shot-2.png', type: 'image/png', buffer: pngB },
  ]);
  assert.equal(up.res.status, 201);

  const analyze = await api(`/api/references/${targetId}/analyze`, { method: 'POST' });
  assert.equal(analyze.res.status, 200);
  const ref = analyze.data.reference;
  assert.deepEqual(ref.axes, ['vfx', 'color']);
  assert.equal(ref.keywords, '모의 네온 · 젖은 노면');
  assert.equal(ref.why, '자동 분석이 제안한 선정 이유');
  assert.equal(ref.prompt_directive, 'mock neon backlight, wet asphalt reflection, cinematic');
  assert.equal(ref.report, MOCK_REPORT);
  assert.equal(ref.analysis_mode, 'ai');
  assert.match(ref.analysis_model, /OpenAI · mock-model/);
  assert.ok(ref.analyzed_at);
  assert.equal(analyze.data.meta.fallback, false);
  assert.ok(analyze.data.meta.imageCount >= 2);
  assert.ok(analyze.data.meta.images.sent.length >= 2);
  assert.ok(ref.meta.lastAnalysis.sent.length >= 2);
  assert.equal(analyze.data.kept.length, 0);

  const sent = mockState.lastOpenAI.body;
  assert.equal(sent.model, 'mock-model');
  const userContent = sent.messages[1].content;
  assert.ok(Array.isArray(userContent));
  assert.ok(userContent[0].type === 'text' && userContent[0].text.includes('출처:'));
  const imageParts = userContent.filter((p) => p.type === 'image_url');
  assert.ok(imageParts.length >= 2);
  assert.ok(imageParts[0].image_url.url.startsWith('data:image/'));

  // 사람이 직접 수정한 필드는 AI 재분석이 덮어쓰지 않고 제안(suggestions)으로만 돌려준다.
  const humanEdit = await api(`/api/references/${targetId}`, {
    method: 'PATCH',
    body: { keywords: '사람이 고친 키워드', why: '사람이 적은 이유' },
  });
  assert.equal(humanEdit.res.status, 200);
  const reanalyze = await api(`/api/references/${targetId}/analyze`, { method: 'POST' });
  assert.equal(reanalyze.res.status, 200);
  assert.deepEqual(reanalyze.data.applied, {});
  assert.equal(reanalyze.data.reference.keywords, '사람이 고친 키워드');
  assert.equal(reanalyze.data.reference.why, '사람이 적은 이유');
  assert.equal(reanalyze.data.suggestions.keywords, '모의 네온 · 젖은 노면');
  assert.equal(reanalyze.data.suggestions.why, '자동 분석이 제안한 선정 이유');
  assert.ok(reanalyze.data.kept.includes('keywords'));
  assert.ok(reanalyze.data.kept.includes('why'));

  // 제안을 명시적으로 적용(overwrite)하면 이전 값 스냅샷이 남고, 되돌리기로 복구할 수 있다.
  const applied = await api(`/api/references/${targetId}/apply-analysis`, {
    method: 'POST',
    body: {
      fields: { keywords: reanalyze.data.suggestions.keywords, why: reanalyze.data.suggestions.why },
      source: 'ai',
      mode: 'overwrite',
    },
  });
  assert.equal(applied.res.status, 200);
  assert.equal(applied.data.reference.keywords, '모의 네온 · 젖은 노면');
  assert.ok(applied.data.revision && applied.data.revision.id);
  const revs = await api(`/api/references/${targetId}/revisions`);
  assert.ok(revs.data.revisions.length >= 2);
  const humanSnapshot = revs.data.revisions.find((r) => r.fields && r.fields.keywords === '사람이 고친 키워드');
  assert.ok(humanSnapshot, 'human edit snapshot saved');
  const restored = await api(`/api/references/${targetId}/revisions/${humanSnapshot.id}/restore`, { method: 'POST' });
  assert.equal(restored.res.status, 200);
  assert.equal(restored.data.reference.keywords, '사람이 고친 키워드');
  assert.equal(restored.data.reference.why, '사람이 적은 이유');
  assert.ok(restored.data.revisions.some((r) => r.label === '되돌리기 전'));

  // 명시적 overwrite 분석은 덮어쓰되 스냅샷을 남긴다.
  const overwrite = await api(`/api/references/${targetId}/analyze`, { method: 'POST', body: { mode: 'overwrite' } });
  assert.equal(overwrite.res.status, 200);
  assert.equal(overwrite.data.reference.keywords, '모의 네온 · 젖은 노면');
  assert.ok(overwrite.data.revision && overwrite.data.revision.id);

  // JSON을 무시하는 모델도 텍스트 파서로 폴백 (이미지 없는 빈 레퍼런스 -> 메타데이터만 전송)
  const created2 = await api('/api/references', { method: 'POST', body: { url: '', source: 'local' } });
  const targetId2 = created2.data.reference.id;
  await api('/api/settings', { method: 'PUT', body: { providers: { openai: { model: 'plain-model' } } } });
  const fallback = await api(`/api/references/${targetId2}/analyze`, { method: 'POST' });
  assert.equal(fallback.res.status, 200);
  assert.equal(fallback.data.meta.fallback, true);
  assert.equal(fallback.data.meta.imageCount, 0);
  assert.deepEqual(fallback.data.meta.images.sent, []);
  assert.equal(fallback.data.reference.report, MOCK_REPORT);
  assert.equal(fallback.data.reference.analysis_mode, 'ai');
  assert.deepEqual(fallback.data.reference.axes, ['lighting', 'color']);
  assert.ok(fallback.data.reference.prompt_directive.includes('neon backlight'));
  const fbContent = mockState.lastOpenAI.body.messages[1].content;
  const fbImages = Array.isArray(fbContent) ? fbContent.filter((p) => p.type === 'image_url') : [];
  assert.equal(fbImages.length, 0);

  // 모델 복구
  await api('/api/settings', { method: 'PUT', body: { providers: { openai: { model: 'mock-model' } } } });
});

test('8. 내보내기: XLSX(썸네일 삽입)·CSV·TSV', async () => {
  const list = (await api('/api/references?sort=no')).data.items;
  assert.ok(list.length >= 6);

  const xlsxRes = await realFetch(baseUrl + '/api/export/xlsx');
  assert.equal(xlsxRes.status, 200);
  assert.match(xlsxRes.headers.get('content-type'), /spreadsheetml/);
  const xlsxBuf = Buffer.from(await xlsxRes.arrayBuffer());
  assert.ok(xlsxBuf.length > 10000);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(xlsxBuf);
  assert.deepEqual(wb.worksheets.map((ws) => ws.name), ['레퍼런스 시트', '6축 가이드']);
  const ws = wb.getWorksheet('레퍼런스 시트');
  const headers = [];
  for (let c = 1; c <= 18; c++) headers.push(ws.getRow(4).getCell(c).value);
  assert.deepEqual(headers.slice(0, 10), [
    'No.',
    '출처',
    'URL(레퍼런스 페이지)',
    '썸네일(자동)',
    '캡처(이미지 목록)',
    '축',
    '핵심 키워드',
    '왜 골랐나 (한 줄)',
    '프롬프트 지시어',
    'AI 분석 리포트',
  ]);
  assert.equal(headers.length, 18);
  assert.equal(ws.rowCount, list.length + 4);
  assert.equal(ws.getRow(5).getCell(1).value, 1);
  assert.equal(ws.getRow(5).getCell(2).value, 'TVCF');
  assert.ok(ws.getImages().length > 0, 'thumbnail images embedded');
  assert.equal(ws.getRow(5).getCell(3).value.hyperlink, 'https://tvcf.co.kr/');

  const csvRes = await realFetch(baseUrl + '/api/export/csv');
  assert.equal(csvRes.status, 200);
  const csvBuf = Buffer.from(await csvRes.arrayBuffer());
  assert.deepEqual([...csvBuf.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const csvText = csvBuf.toString('utf8');
  assert.ok(csvText.includes('No.,출처,URL(레퍼런스 페이지),썸네일(자동),캡처(이미지 목록),축,핵심 키워드,왜 골랐나 (한 줄),프롬프트 지시어,AI 분석 리포트'));
  assert.ok(csvText.includes('TVCF · 비 오는 밤, 네온이 번지는 도심'));
  assert.ok(csvText.split('\r\n')[0].includes('AI 분석 리포트'));
  assert.ok(csvText.includes('"TVCF · 비 오는 밤, 네온이 번지는 도심"'));

  const tsvRes = await realFetch(baseUrl + '/api/export/tsv');
  assert.equal(tsvRes.status, 200);
  const tsvText = await tsvRes.text();
  const lines = tsvText.split('\n');
  assert.equal(lines.length, list.length + 1);
  assert.equal(lines[0].split('\t').length, 18);
  for (const line of lines) assert.equal(line.split('\t').length, 18);
  assert.ok(lines[0].startsWith('No.\t출처\tURL(레퍼런스 페이지)'));
  assert.ok(tsvText.includes('\\n'));
});

test('9. ZIP 백업·복원(병합/전체 교체)과 API 키 제외', async () => {
  const before = (await api('/api/references?sort=no')).data.items;
  const backupRes = await realFetch(baseUrl + '/api/backup');
  assert.equal(backupRes.status, 200);
  const zipBuf = Buffer.from(await backupRes.arrayBuffer());
  assert.ok(zipBuf.length > 100000);
  assert.equal(zipBuf.includes(Buffer.from('sk-test-secret-1234')), false, 'API key must not be in backup');

  const zip = new AdmZip(zipBuf);
  const names = zip.getEntries().map((e) => e.entryName);
  assert.ok(names.includes('manifest.json'));
  assert.ok(names.includes('references.json'));
  assert.ok(names.includes('settings-public.json'));
  const manifest = JSON.parse(zip.getEntry('manifest.json').getData().toString('utf8'));
  assert.equal(manifest.referenceCount, before.length);
  assert.equal(manifest.includesApiKeys, false);
  const mediaEntries = names.filter((n) => n.startsWith('media/') && !n.endsWith('/'));
  assert.ok(mediaEntries.length >= 9);
  const backupRefs = JSON.parse(zip.getEntry('references.json').getData().toString('utf8'));
  assert.equal(backupRefs.length, before.length);

  // 병합 복원: 기존 항목 유지 + 백업 항목 추가
  const form1 = new FormData();
  form1.append('file', new Blob([zipBuf], { type: 'application/zip' }), 'refpod-backup.zip');
  const mergeRes = await realFetch(baseUrl + '/api/restore?mode=merge', { method: 'POST', body: form1 });
  const mergeData = await mergeRes.json();
  assert.equal(mergeRes.status, 200);
  assert.equal(mergeData.mode, 'merge');
  assert.equal(mergeData.imported, before.length);
  assert.equal(mergeData.total, before.length * 2);

  // 전체 교체 복원: 원래 개수로 되돌아가고 미디어/설정 유지
  const form2 = new FormData();
  form2.append('file', new Blob([zipBuf], { type: 'application/zip' }), 'refpod-backup.zip');
  const replaceRes = await realFetch(baseUrl + '/api/restore?mode=replace', { method: 'POST', body: form2 });
  const replaceData = await replaceRes.json();
  assert.equal(replaceRes.status, 200);
  assert.equal(replaceData.mode, 'replace');
  assert.equal(replaceData.imported, before.length);
  assert.equal(replaceData.total, before.length);
  const after = (await api('/api/references?sort=no')).data.items;
  assert.equal(after.length, before.length);
  assert.equal(after[0].title, before[0].title);
  assert.ok(fs.existsSync(path.join(TMP_DIR, 'media', after[0].thumbnail.slice('/media/'.length))));
  const settingsAfter = (await api('/api/settings')).data;
  assert.equal(settingsAfter.providers.openai.hasKey, true);

  // 잘못된 백업 파일은 400
  const badForm = new FormData();
  badForm.append('file', new Blob([Buffer.from('not a zip')], { type: 'application/zip' }), 'bad.zip');
  const badRes = await realFetch(baseUrl + '/api/restore?mode=merge', { method: 'POST', body: badForm });
  assert.equal(badRes.status, 400);
});

test('10. OAuth 연결: Grok(디바이스 코드), ChatGPT(루프백 PKCE), Gemini(Antigravity CLI), 토큰 갱신·가져오기·백업 제외', async () => {
  const s0 = await api('/api/settings');
  assert.equal(s0.data.providers.openai.oauthSupported, true);
  assert.equal(s0.data.providers.google.oauthSupported, true);
  assert.equal(s0.data.providers.xai.oauthSupported, true);
  assert.equal(s0.data.providers.anthropic.oauthSupported, false);
  assert.equal(s0.data.providers.xai.authType, 'apiKey');
  assert.equal(JSON.stringify(s0.data).includes('accessToken'), false);

  // OAuth 미지원 제공사는 authType 검증 오류
  const badAuth = await api('/api/settings', { method: 'PUT', body: { providers: { anthropic: { authType: 'oauth' } } } });
  assert.equal(badAuth.res.status, 400);

  // ---------- xAI (Grok) 디바이스 코드 로그인 ----------
  const xaiCfg = await api('/api/settings', {
    method: 'PUT',
    body: {
      provider: 'xai',
      providers: { xai: { authType: 'oauth', model: 'grok-4.7', oauthBaseUrl: `${mockBase}/xai-grok/v1/chat/completions` } },
    },
  });
  assert.equal(xaiCfg.res.status, 200);
  assert.equal(xaiCfg.data.providers.xai.authType, 'oauth');
  assert.equal(xaiCfg.data.providers.xai.oauth.connected, false);

  // 로그인 전 연결 테스트는 친절한 안내
  const xaiNoLogin = await api('/api/settings/test', { method: 'POST', body: { provider: 'xai' } });
  assert.equal(xaiNoLogin.data.ok, false);
  assert.match(xaiNoLogin.data.error, /OAuth 로그인/);

  mockState.deviceApproved = true;
  const xaiStart = await api('/api/oauth/xai/login/start', { method: 'POST' });
  assert.equal(xaiStart.res.status, 200);
  assert.equal(xaiStart.data.method, 'device');
  assert.equal(xaiStart.data.userCode, 'ABCD-EFGH');
  assert.match(xaiStart.data.verificationUriComplete, /user_code=ABCD-EFGH/);
  assert.equal(mockState.lastXaiDevice.client_id, 'b1a00492-073a-47ea-816f-4c329264a828');
  assert.match(mockState.lastXaiDevice.scope, /grok-cli:access/);

  const xaiPoll = await api(`/api/oauth/xai/login/${xaiStart.data.flowId}`);
  assert.equal(xaiPoll.data.status, 'complete');
  assert.equal(xaiPoll.data.oauth.connected, true);
  assert.equal(xaiPoll.data.oauth.email, 'grok@example.com');
  assert.equal(xaiPoll.data.oauth.source, 'login');
  assert.equal(JSON.stringify(xaiPoll.data).includes('eyJ'), false);

  const xaiSettings = (await api('/api/settings')).data;
  assert.equal(xaiSettings.providers.xai.configured, true);
  assert.equal(xaiSettings.providers.xai.oauth.connected, true);
  assert.equal(JSON.stringify(xaiSettings).includes('accessToken'), false);

  // Grok OAuth 추론 호출 (CLI 프록시 + 필수 헤더)
  const xaiTest = await api('/api/settings/test', { method: 'POST', body: { provider: 'xai' } });
  assert.equal(xaiTest.data.ok, true);
  assert.equal(xaiTest.data.reply, 'OK');
  assert.equal(xaiTest.data.authType, 'oauth');
  assert.equal(mockState.lastGrok.pathname, '/xai-grok/v1/chat/completions');
  assert.equal(mockState.lastGrok.headers['x-xai-token-auth'], 'xai-grok-cli');
  assert.equal(mockState.lastGrok.headers['x-grok-model-override'], 'grok-4.7');
  assert.equal(mockState.lastGrok.headers['x-grok-client-version'], '1.0.112');
  assert.match(mockState.lastGrok.headers['user-agent'], /^grok\/1\.0\.112/);
  assert.equal(mockState.lastGrok.body.model, 'grok-4.7');
  assert.match(mockState.lastGrok.headers.authorization, /^Bearer eyJ/);

  // 만료 토큰 자동 갱신 (refresh_token 회전 저장)
  instance.configStore.setOAuth('xai', {
    accessToken: makeJwt({ sub: 'xai-user-1', exp: futureSec(-120) }),
    refreshToken: 'grok-refresh-1',
    expiresAt: Date.now() - 1000,
    accountId: 'xai-user-1',
    email: 'grok@example.com',
    source: 'login',
    hasSession: true,
  });
  const xaiRefresh = await api('/api/settings/test', { method: 'POST', body: { provider: 'xai' } });
  assert.equal(xaiRefresh.data.ok, true);
  assert.equal(mockState.lastXaiToken.grant_type, 'refresh_token');
  assert.equal(mockState.lastXaiToken.client_id, 'b1a00492-073a-47ea-816f-4c329264a828');
  assert.equal(mockState.lastXaiToken.refresh_token, 'grok-refresh-1');
  const xaiStored = instance.configStore.getOAuth('xai');
  assert.equal(xaiStored.refreshToken, 'grok-refresh-2');
  assert.ok(xaiStored.expiresAt > Date.now());
  assert.equal(xaiStored.needsReauth, false);

  // 갱신 실패(만료) 시 재로그인 안내 + needsReauth 표시
  instance.configStore.setOAuth('xai', {
    accessToken: makeJwt({ sub: 'xai-user-1', exp: futureSec(-120) }),
    refreshToken: 'grok-refresh-invalid',
    expiresAt: Date.now() - 1000,
    source: 'login',
    hasSession: true,
  });
  const xaiExpired = await api('/api/settings/test', { method: 'POST', body: { provider: 'xai' } });
  assert.equal(xaiExpired.data.ok, false);
  assert.match(xaiExpired.data.error, /만료/);
  assert.equal(instance.configStore.getOAuth('xai').needsReauth, true);

  // Grok CLI 로그인 가져오기
  const xaiImport = await api('/api/oauth/xai/import-cli', { method: 'POST' });
  assert.equal(xaiImport.res.status, 200);
  assert.equal(xaiImport.data.oauth.connected, true);
  assert.equal(xaiImport.data.oauth.email, 'grok-cli@example.com');
  assert.equal(xaiImport.data.oauth.source, 'cli');
  assert.equal(xaiImport.data.oauth.needsReauth, false);

  // ---------- OpenAI (ChatGPT) 루프백 PKCE 로그인 ----------
  await api('/api/settings', {
    method: 'PUT',
    body: {
      provider: 'openai',
      providers: { openai: { authType: 'oauth', model: 'gpt-6.1-terra', oauthBaseUrl: `${mockBase}/codex/responses` } },
    },
  });
  const oaiStart = await api('/api/oauth/openai/login/start', { method: 'POST' });
  assert.equal(oaiStart.res.status, 200);
  assert.equal(oaiStart.data.method, 'loopback');
  const authUrl = new URL(oaiStart.data.authUrl);
  assert.equal(authUrl.origin + authUrl.pathname, 'https://auth.openai.com/oauth/authorize');
  assert.equal(authUrl.searchParams.get('client_id'), 'app_EMoamEEZ73f0CkXaXp7hrann');
  assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(authUrl.searchParams.get('redirect_uri'), `http://localhost:${OAUTH_CALLBACK_PORT}/auth/callback`);
  const stateParam = authUrl.searchParams.get('state');
  assert.ok(stateParam);

  const cbRes = await realFetch(
    `http://127.0.0.1:${OAUTH_CALLBACK_PORT}/auth/callback?code=mock-code&state=${encodeURIComponent(stateParam)}`
  );
  assert.equal(cbRes.status, 200);
  const cbHtml = await cbRes.text();
  assert.match(cbHtml, /ChatGPT 연결 완료/);
  assert.equal(mockState.lastOpenAIToken.body.grant_type, 'authorization_code');
  assert.equal(mockState.lastOpenAIToken.body.code, 'mock-code');
  assert.equal(mockState.lastOpenAIToken.body.client_id, 'app_EMoamEEZ73f0CkXaXp7hrann');
  assert.ok(mockState.lastOpenAIToken.body.code_verifier.length > 20);

  const oaiPoll = await api(`/api/oauth/openai/login/${oaiStart.data.flowId}`);
  assert.equal(oaiPoll.data.status, 'complete');
  assert.equal(oaiPoll.data.oauth.connected, true);
  assert.equal(oaiPoll.data.oauth.email, 'chatgpt@example.com');
  assert.equal(oaiPoll.data.oauth.plan, 'plus');

  const oaiTest = await api('/api/settings/test', { method: 'POST', body: { provider: 'openai' } });
  assert.equal(oaiTest.data.ok, true);
  assert.equal(oaiTest.data.reply, 'OK');
  assert.equal(mockState.lastCodex.headers['chatgpt-account-id'], 'acct-oauth-1');
  assert.equal(mockState.lastCodex.headers['openai-beta'], 'responses=experimental');
  assert.equal(mockState.lastCodex.headers.originator, 'codex_cli_rs');
  assert.match(mockState.lastCodex.headers['user-agent'], /^codex_cli_rs\//);
  assert.equal(mockState.lastCodex.body.model, 'gpt-6.1-terra');
  assert.equal(mockState.lastCodex.body.stream, true);
  assert.equal(mockState.lastCodex.body.input[0].content[0].type, 'input_text');

  // Codex OAuth 로 분석: SSE 델타 결합 + 이미지(input_image) 전송 (빈 레퍼런스 대상)
  const codexCreated = await api('/api/references', { method: 'POST', body: { url: '', source: 'local' } });
  const codexTarget = codexCreated.data.reference;
  const codexPng = fs.readFileSync(path.join(TMP_DIR, 'media', 'seed_tvcf.png'));
  const codexUp = await uploadMedia(codexTarget.id, [
    { name: 'codex-shot.png', type: 'image/png', buffer: codexPng },
  ]);
  assert.equal(codexUp.res.status, 201);
  const oaiAnalyze = await api(`/api/references/${codexTarget.id}/analyze`, { method: 'POST' });
  assert.equal(oaiAnalyze.res.status, 200);
  assert.equal(oaiAnalyze.data.reference.keywords, '모의 네온 · 젖은 노면');
  assert.equal(oaiAnalyze.data.meta.fallback, false);
  assert.match(oaiAnalyze.data.reference.analysis_model, /OpenAI · gpt-6\.1-terra/);
  const codexContent = mockState.lastCodex.body.input[0].content;
  assert.equal(codexContent[0].type, 'input_text');
  const codexImages = codexContent.filter((p) => p.type === 'input_image');
  assert.ok(codexImages.length >= 1);
  assert.ok(codexImages[0].image_url.startsWith('data:image/'));

  // OpenAI 토큰 갱신
  instance.configStore.setOAuth('openai', {
    accessToken: makeJwt({ sub: 'openai-user-1', exp: futureSec(-120) }),
    refreshToken: 'openai-refresh-1',
    expiresAt: Date.now() - 1000,
    accountId: 'acct-oauth-1',
    email: 'chatgpt@example.com',
    plan: 'plus',
    source: 'login',
    hasSession: true,
  });
  const oaiRefresh = await api('/api/settings/test', { method: 'POST', body: { provider: 'openai' } });
  assert.equal(oaiRefresh.data.ok, true);
  assert.equal(mockState.lastOpenAIToken.body.grant_type, 'refresh_token');
  assert.equal(mockState.lastOpenAIToken.body.client_id, 'app_EMoamEEZ73f0CkXaXp7hrann');
  assert.equal(mockState.lastOpenAIToken.body.refresh_reason, 'proactive_expiry');
  assert.equal(instance.configStore.getOAuth('openai').refreshToken, 'openai-refresh-2');

  // Codex CLI 로그인 가져오기 + CLI 파일 동기화(갱신 시 CLI auth.json에도 반영)
  const oaiImport = await api('/api/oauth/openai/import-cli', { method: 'POST' });
  assert.equal(oaiImport.res.status, 200);
  assert.equal(oaiImport.data.oauth.source, 'cli');
  assert.equal(oaiImport.data.oauth.accountId, 'acct-cli-1');
  assert.equal(instance.configStore.getOAuth('openai').accessToken, mockState.cliOpenAiToken);
  instance.configStore.setOAuth('openai', {
    accessToken: mockState.cliOpenAiToken,
    refreshToken: 'openai-refresh-1',
    expiresAt: Date.now() - 1000,
    accountId: 'acct-cli-1',
    source: 'cli',
    hasSession: true,
  });
  const oaiCliRefresh = await api('/api/settings/test', { method: 'POST', body: { provider: 'openai' } });
  assert.equal(oaiCliRefresh.data.ok, true);
  const codexFileAfter = JSON.parse(fs.readFileSync(path.join(FAKE_HOME, '.codex', 'auth.json'), 'utf8'));
  assert.notEqual(codexFileAfter.tokens.access_token, mockState.cliOpenAiToken);
  assert.equal(codexFileAfter.tokens.refresh_token, 'openai-refresh-2');
  assert.ok(fs.readdirSync(path.join(FAKE_HOME, '.codex')).some((n) => n.startsWith('auth.json.refpod-backup-')));

  // ---------- Google (Gemini) — Antigravity CLI 브리지 ----------
  await api('/api/settings', {
    method: 'PUT',
    body: { provider: 'google', providers: { google: { authType: 'oauth', model: 'gemini-4-neon' } } },
  });
  mockState.agyLoggedIn = false;
  const gStart = await api('/api/oauth/google/login/start', { method: 'POST' });
  assert.equal(gStart.data.method, 'cli');
  assert.equal(gStart.data.status, 'pending');
  const gPollPending = await api(`/api/oauth/google/login/${gStart.data.flowId}`);
  assert.equal(gPollPending.data.status, 'pending');
  mockState.agyLoggedIn = true;
  const gPollDone = await api(`/api/oauth/google/login/${gStart.data.flowId}`);
  assert.equal(gPollDone.data.status, 'complete');
  assert.equal(gPollDone.data.oauth.connected, true);

  const gTest = await api('/api/settings/test', { method: 'POST', body: { provider: 'google' } });
  assert.equal(gTest.data.ok, true);
  assert.equal(gTest.data.reply, 'OK');
  assert.equal(mockState.lastAgy.model, 'gemini-4-neon');
  assert.ok(mockState.lastAgy.args.includes('--output-format'));
  assert.equal(mockState.lastAgy.args[mockState.lastAgy.args.indexOf('--output-format') + 1], 'json');
  assert.deepEqual(mockState.lastAgy.files, []);

  // Gemini 분석도 빈 레퍼런스에 이미지를 붙여 실행 (기존 값 보호 동작과 무관하게 채움 검증)
  const agyCreated = await api('/api/references', { method: 'POST', body: { url: '', source: 'local' } });
  const agyTarget = agyCreated.data.reference;
  const agyUp = await uploadMedia(agyTarget.id, [
    { name: 'agy-shot.png', type: 'image/png', buffer: fs.readFileSync(path.join(TMP_DIR, 'media', 'seed_shotdeck.png')) },
  ]);
  assert.equal(agyUp.res.status, 201);
  const gAnalyze = await api(`/api/references/${agyTarget.id}/analyze`, { method: 'POST' });
  assert.equal(gAnalyze.res.status, 200);
  assert.equal(gAnalyze.data.reference.keywords, '모의 네온 · 젖은 노면');
  assert.equal(gAnalyze.data.meta.fallback, false);
  assert.ok(gAnalyze.data.meta.imageCount >= 1);
  assert.equal(mockState.lastAgy.files.length, gAnalyze.data.meta.imageCount);
  assert.ok(mockState.lastAgy.files.includes('ref-1.png'));
  assert.match(mockState.lastAgy.prompt, /첨부 이미지/);
  assert.match(mockState.lastAgy.prompt, /ref-1\.png/);
  // 임시 작업 폴더는 호출 후 정리된다
  assert.equal(fs.existsSync(mockState.lastAgy.cwd), false);

  // 연결 끊기 후에는 로그인 안내 오류
  const gLogout = await api('/api/oauth/google/logout', { method: 'POST' });
  assert.equal(gLogout.data.ok, true);
  assert.equal(gLogout.data.oauth.connected, false);
  const gAfterLogout = await api('/api/settings/test', { method: 'POST', body: { provider: 'google' } });
  assert.equal(gAfterLogout.data.ok, false);
  assert.match(gAfterLogout.data.error, /로그인|연결/);

  // ---------- 상태 API · 백업 제외 ----------
  const status = await api('/api/oauth/status');
  assert.equal(status.data.providers.openai.cli.available, true);
  assert.equal(status.data.providers.xai.cli.available, true);
  assert.equal(status.data.providers.google.cli.available, true);
  assert.equal(status.data.providers.google.cli.loggedIn, true);

  const rawConfig = JSON.parse(fs.readFileSync(path.join(TMP_DIR, 'config.json'), 'utf8'));
  const secretTokens = [
    rawConfig.providers.openai.oauth.accessToken,
    rawConfig.providers.openai.oauth.refreshToken,
    rawConfig.providers.xai.oauth.accessToken,
    rawConfig.providers.xai.oauth.refreshToken,
  ].filter(Boolean);
  assert.ok(secretTokens.length >= 2);
  const backupRes = await realFetch(baseUrl + '/api/backup');
  const backupBuf = Buffer.from(await backupRes.arrayBuffer());
  for (const token of secretTokens) {
    assert.equal(backupBuf.includes(Buffer.from(token)), false, 'OAuth token must not be in backup');
  }
  const publicSettings = JSON.stringify((await api('/api/settings')).data);
  for (const token of secretTokens) assert.equal(publicSettings.includes(token), false);

  // 로그아웃으로 저장된 토큰 삭제 확인
  const oaiLogout = await api('/api/oauth/openai/logout', { method: 'POST' });
  assert.equal(oaiLogout.data.oauth.connected, false);
  assert.equal(instance.configStore.getOAuth('openai').accessToken, '');
  await api('/api/oauth/xai/logout', { method: 'POST' });

  // SSE 파서 단독 검증: 완료 이벤트만 있는 경우와 오류 이벤트
  const completedOnly = parseCodexSse(
    `data: ${JSON.stringify({
      type: 'response.completed',
      response: { output: [{ type: 'message', content: [{ type: 'output_text', text: 'DONE' }] }] },
    })}\n\n`
  );
  assert.equal(completedOnly.text, 'DONE');
  const failed = parseCodexSse(
    `data: ${JSON.stringify({ type: 'response.failed', response: { error: { message: 'quota exceeded' } } })}\n\n`
  );
  assert.equal(failed.text, '');
  assert.equal(failed.errorMessage, 'quota exceeded');
});

test('11. 업그레이드: 원본 보존·빠른 수집·검색/필터 내보내기·캡처 원본 이동·복원 안전성', async () => {
  const crypto = require('node:crypto');

  // (a) 원본 이미지 보존: 원본 PNG + 미리보기 JPEG를 함께 업로드
  const created = await api('/api/references', { method: 'POST', body: { url: '', source: 'local' } });
  const refId = created.data.reference.id;
  const originalPng = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('refpod-original-png-alpha-\x00\x01\x02\xff', 'latin1'),
  ]);
  const previewJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Buffer.from('preview-jpeg-data'), 0xff, 0xd9]);
  const form = new FormData();
  form.append('files', new Blob([originalPng], { type: 'image/png' }), 'alpha-original.png');
  form.append('preview_0', new Blob([previewJpg], { type: 'image/jpeg' }), 'alpha-original.preview.jpg');
  const upRes = await realFetch(`${baseUrl}/api/references/${refId}/media`, { method: 'POST', body: form });
  const upData = await upRes.json();
  assert.equal(upRes.status, 201);
  const cap = upData.added[0];
  assert.equal(cap.type, 'image');
  assert.equal(cap.sha256, crypto.createHash('sha256').update(originalPng).digest('hex'));
  assert.equal(cap.size, originalPng.length);
  assert.equal(cap.mime, 'image/png');
  assert.ok(cap.previewUrl && cap.previewUrl !== cap.url);
  const originalPath = path.join(TMP_DIR, 'media', cap.url.slice('/media/'.length));
  const previewPath = path.join(TMP_DIR, 'media', cap.previewUrl.slice('/media/'.length));
  assert.ok(fs.readFileSync(originalPath).equals(originalPng), 'original bytes preserved (no JPEG flattening)');
  assert.ok(fs.existsSync(previewPath), 'preview stored separately');

  // 미리보기·원본 파일은 캡처 삭제 시 함께 정리된다
  const tmpRef = await api('/api/references', { method: 'POST', body: { url: '', source: 'local' } });
  const tmpId = tmpRef.data.reference.id;
  const tmpForm = new FormData();
  tmpForm.append('files', new Blob([originalPng], { type: 'image/png' }), 'tmp-original.png');
  tmpForm.append('preview_0', new Blob([previewJpg], { type: 'image/jpeg' }), 'tmp-original.preview.jpg');
  const tmpUp = await (await realFetch(`${baseUrl}/api/references/${tmpId}/media`, { method: 'POST', body: tmpForm })).json();
  const tmpCap = tmpUp.added[0];
  const tmpUrlFile = path.join(TMP_DIR, 'media', tmpCap.url.slice('/media/'.length));
  const tmpPreviewFile = path.join(TMP_DIR, 'media', tmpCap.previewUrl.slice('/media/'.length));
  assert.ok(fs.existsSync(tmpUrlFile) && fs.existsSync(tmpPreviewFile));
  const tmpDel = await api(`/api/references/${tmpId}/captures/${tmpCap.id}`, { method: 'DELETE' });
  assert.equal(tmpDel.res.status, 200);
  assert.equal(fs.existsSync(tmpUrlFile), false);
  assert.equal(fs.existsSync(tmpPreviewFile), false);
  await api(`/api/references/${tmpId}`, { method: 'DELETE' });

  // (b) 원본 영상 장면 이동 메타데이터: 영상 업로드 후 프레임 캡처에 sourceVideoId/timeMs 기록
  const videoUp = await uploadMedia(refId, [
    { name: 'scene.mp4', type: 'video/mp4', buffer: Buffer.from('fake-mp4-data-for-upgrade-test') },
  ]);
  assert.equal(videoUp.res.status, 201);
  const videoCap = videoUp.data.added[0];
  assert.equal(videoCap.type, 'video');

  const frameForm = new FormData();
  frameForm.append('files', new Blob([originalPng], { type: 'image/png' }), 'frame_12_4s.png');
  frameForm.append('captureMeta', JSON.stringify({ sourceVideoId: videoCap.id, timeMs: 12400 }));
  const frameRes = await realFetch(`${baseUrl}/api/references/${refId}/media`, { method: 'POST', body: frameForm });
  const frameData = await frameRes.json();
  assert.equal(frameRes.status, 201);
  const frameCap = frameData.added[0];
  assert.equal(frameCap.sourceVideoId, videoCap.id);
  assert.equal(frameCap.timeMs, 12400);

  // 존재하지 않는 원본 영상 ID는 무시된다
  const bogusForm = new FormData();
  bogusForm.append('files', new Blob([originalPng], { type: 'image/png' }), 'frame_bogus.png');
  bogusForm.append('captureMeta', JSON.stringify({ sourceVideoId: 'cap_missing', timeMs: 500 }));
  const bogusData = await (await realFetch(`${baseUrl}/api/references/${refId}/media`, { method: 'POST', body: bogusForm })).json();
  assert.equal(bogusData.added[0].sourceVideoId, undefined);
  assert.equal(bogusData.added[0].timeMs, undefined);

  // PATCH로 캡처 목록을 저장해도 원본 메타·장면 이동 정보가 유지된다
  const current = (await api(`/api/references/${refId}`)).data.reference;
  const patchCaps = await api(`/api/references/${refId}`, { method: 'PATCH', body: { captures: current.captures } });
  assert.equal(patchCaps.res.status, 200);
  const patchedFrame = patchCaps.data.reference.captures.find((c) => c.id === frameCap.id);
  assert.equal(patchedFrame.sourceVideoId, videoCap.id);
  assert.equal(patchedFrame.timeMs, 12400);
  const patchedImage = patchCaps.data.reference.captures.find((c) => c.id === cap.id);
  assert.equal(patchedImage.sha256, cap.sha256);
  assert.equal(patchedImage.previewUrl, cap.previewUrl);

  // (c) 빠른 수집: background=true는 즉시 응답하고 제목·썸네일은 뒤에서 보완
  const t0 = Date.now();
  const fast = await api('/api/references', { method: 'POST', body: { url: `${mockBase}/page-fast`, background: true } });
  assert.equal(fast.res.status, 201);
  assert.equal(fast.data.pending, true);
  assert.equal(fast.data.duplicate, false);
  assert.ok(Date.now() - t0 < 1000);
  const fastId = fast.data.reference.id;
  let fastRef = fast.data.reference;
  for (let i = 0; i < 60 && fastRef.title !== 'Mock Fast Page'; i++) {
    await new Promise((r) => setTimeout(r, 50));
    fastRef = (await api(`/api/references/${fastId}`)).data.reference;
  }
  assert.equal(fastRef.title, 'Mock Fast Page');
  assert.ok(fastRef.thumbnail.startsWith('/media/og_'));

  // 중복 링크는 상세를 강제로 열지 않고 기존 항목 번호만 안내
  const dupFast = await api('/api/references', { method: 'POST', body: { url: `${mockBase}/page-fast`, background: true } });
  assert.equal(dupFast.data.duplicate, true);
  assert.match(dupFast.data.notice.message, /이미 수집한 레퍼런스예요\. \(No\. \d+\)/);
  assert.doesNotMatch(dupFast.data.notice.message, /열었어요/);

  // (d) 검색: 여러 단어 AND, #태그 정확 일치, 선정 이유 없음 필터
  const a = await api('/api/references', { method: 'POST', body: { url: '', source: 'local' } });
  const idA = a.data.reference.id;
  await api(`/api/references/${idA}`, {
    method: 'PATCH',
    body: { title: '골목 역광 테스트', keywords: '도시', tags: ['역광', '골목'], why: '' },
  });
  const b = await api('/api/references', { method: 'POST', body: { url: '', source: 'local' } });
  const idB = b.data.reference.id;
  await api(`/api/references/${idB}`, {
    method: 'PATCH',
    body: { title: '역광만 있는 항목', keywords: '역광', tags: ['야간'], why: '이유 있음' },
  });

  const multi = await api('/api/references?search=' + encodeURIComponent('골목 역광'));
  assert.deepEqual(multi.data.items.map((r) => r.id), [idA]);
  const tagSearch = await api('/api/references?search=' + encodeURIComponent('#역광'));
  assert.ok(tagSearch.data.items.some((r) => r.id === idA));
  assert.equal(tagSearch.data.items.some((r) => r.id === idB), false);
  assert.ok(tagSearch.data.items.every((r) => (r.tags || []).includes('역광')));
  const whyEmpty = await api('/api/references?whyEmpty=1&sort=no');
  assert.ok(whyEmpty.data.items.some((r) => r.id === idA));
  assert.equal(whyEmpty.data.items.some((r) => r.id === idB), false);
  assert.ok(whyEmpty.data.items.every((r) => !String(r.why || '').trim()));

  // (e) 내보내기 범위: 검색 결과만 vs 전체
  const filteredCsvRes = await realFetch(
    baseUrl + '/api/export/csv?scope=filtered&search=' + encodeURIComponent('골목 역광')
  );
  assert.equal(filteredCsvRes.status, 200);
  const filteredCsv = Buffer.from(await filteredCsvRes.arrayBuffer()).toString('utf8');
  const filteredLines = filteredCsv.split('\r\n').filter(Boolean);
  assert.equal(filteredLines.length, 2);
  assert.ok(filteredCsv.includes('골목 역광 테스트'));
  assert.equal(filteredCsv.includes('역광만 있는 항목'), false);

  const allCsvRes = await realFetch(baseUrl + '/api/export/csv?scope=all');
  const allCsv = Buffer.from(await allCsvRes.arrayBuffer()).toString('utf8');
  assert.ok(allCsv.split('\r\n').filter(Boolean).length > 2);
  assert.ok(allCsv.includes('역광만 있는 항목'));

  const filteredTsvRes = await realFetch(
    baseUrl + '/api/export/tsv?scope=filtered&search=' + encodeURIComponent('골목 역광')
  );
  const filteredTsv = await filteredTsvRes.text();
  assert.equal(filteredTsv.split('\n').filter(Boolean).length, 2);

  const filteredXlsxRes = await realFetch(
    baseUrl + '/api/export/xlsx?scope=filtered&search=' + encodeURIComponent('골목 역광')
  );
  const filteredXlsx = Buffer.from(await filteredXlsxRes.arrayBuffer());
  const filteredWb = new ExcelJS.Workbook();
  await filteredWb.xlsx.load(filteredXlsx);
  assert.equal(filteredWb.getWorksheet('레퍼런스 시트').rowCount, 5);

  // (f) 백업/복원: 원본 메타·장면 이동 정보가 ZIP 왕복 후에도 유지, 손상된 ZIP은 기존 데이터를 건드리지 않음
  const backupRes = await realFetch(baseUrl + '/api/backup');
  const backupBuf = Buffer.from(await backupRes.arrayBuffer());
  const zip = new AdmZip(backupBuf);
  const manifest = JSON.parse(zip.getEntry('manifest.json').getData().toString('utf8'));
  assert.ok(manifest.mediaBytes > 0);
  assert.ok(manifest.mediaCount > 0);
  const beforeCount = (await api('/api/health')).data.counts.references;

  const badForm = new FormData();
  badForm.append('file', new Blob([Buffer.from('not-a-zip')], { type: 'application/zip' }), 'bad.zip');
  const badRestore = await realFetch(baseUrl + '/api/restore?mode=replace', { method: 'POST', body: badForm });
  assert.equal(badRestore.status, 400);
  assert.equal((await api('/api/health')).data.counts.references, beforeCount);
  const stillThere = await api(`/api/references/${refId}`);
  assert.equal(stillThere.res.status, 200);
  assert.ok(fs.existsSync(originalPath), 'existing media intact after failed restore');

  const badZip = new AdmZip();
  badZip.addFile('references.json', Buffer.from(JSON.stringify({ nope: true }), 'utf8'));
  const badForm2 = new FormData();
  badForm2.append('file', new Blob([badZip.toBuffer()], { type: 'application/zip' }), 'bad-refs.zip');
  const badRestore2 = await realFetch(baseUrl + '/api/restore?mode=replace', { method: 'POST', body: badForm2 });
  assert.equal(badRestore2.status, 400);
  assert.equal((await api('/api/health')).data.counts.references, beforeCount);

  const mergeForm = new FormData();
  mergeForm.append('file', new Blob([backupBuf], { type: 'application/zip' }), 'refpod-backup.zip');
  const mergeRes = await realFetch(baseUrl + '/api/restore?mode=merge', { method: 'POST', body: mergeForm });
  assert.equal(mergeRes.status, 200);
  const mergeData = await mergeRes.json();
  assert.equal(mergeData.ok, true);
  const restoredList = (await api('/api/references?sort=no')).data.items;
  assert.equal(restoredList.length, beforeCount * 2);
  const restoredFrameRef = restoredList.find((r) => (r.captures || []).some((c) => c.id === frameCap.id));
  assert.ok(restoredFrameRef, 'restored reference with frame capture exists');
  const restoredFrame = restoredFrameRef.captures.find((c) => c.id === frameCap.id);
  const restoredVideo = restoredFrameRef.captures.find((c) => c.id === videoCap.id);
  assert.ok(restoredVideo, 'restored source video capture exists');
  assert.equal(restoredFrame.sourceVideoId, videoCap.id);
  assert.equal(restoredFrame.timeMs, 12400);
  const restoredImage = restoredFrameRef.captures.find((c) => c.id === cap.id);
  assert.ok(restoredImage, 'restored original image capture exists');
  assert.equal(restoredImage.sha256, cap.sha256);
  assert.equal(restoredImage.previewUrl, cap.previewUrl);
  assert.equal(restoredImage.size, originalPng.length);
});
