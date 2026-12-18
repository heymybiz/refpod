'use strict';

/**
 * 서버 모드(M1) 검증 테스트
 * - 볼륨 표식/스키마, 자동 시드 없음
 * - Google OIDC(모의) + 이메일 초대(1회용·만료·회수) + 세션
 * - 보관함 격리(레퍼런스·검색·내보내기·미디어/Range)
 * - CSRF, 409 동시 수정, 64MiB 요청 한도, 미디어 12GB 한도(테스트에서는 축소)
 * - SSRF 가드, 서버 모드 비활성 라우트, 재시작 지속성, pending 재개, 레이트 리밋
 */

process.env.REFPOD_MODE = 'server';
process.env.REFPOD_MAX_REQUEST_BYTES = String(256 * 1024);
process.env.REFPOD_MEDIA_QUOTA_BYTES = String(300 * 1024);
process.env.REFPOD_MEDIA_WARN_BYTES = String(250 * 1024);

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const { createApp } = require('../server/app');
const { getLimits, DEFAULTS } = require('../server/settings');
const { isBlockedAddress, isBlockedHostname } = require('../server/ssrf');
const { MARKER_NAME } = require('../server/volume');

const TMP_ROOT = path.join(__dirname, '.tmp', `server-test-${process.pid}`);
const DATA_DIR = path.join(TMP_ROOT, 'volume');
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

const ctx = {
  instance: null,
  server: null,
  base: '',
  owner: null,
  alice: null,
  bob: null,
  aliceRefId: null,
  aliceMediaUrl: '',
  hits: 0,
  trapServer: null,
  trapBase: '',
};

function authOptions(extra = {}) {
  return {
    publicUrl: 'http://127.0.0.1',
    googleClientId: 'test-client-id',
    googleClientSecret: 'test-client-secret',
    adminEmails: 'owner@example.com',
    endpoints: {
      authorizeUrl: 'https://accounts.example.test/o/oauth2/v2/auth',
      tokenUrl: 'https://accounts.example.test/token',
      userinfoUrl: 'https://accounts.example.test/userinfo',
    },
    exchangeCode: async ({ code, codeVerifier }) => {
      assert.ok(codeVerifier && codeVerifier.length > 20, 'PKCE verifier 전달');
      return { access_token: 'at:' + code };
    },
    fetchUserInfo: async ({ accessToken }) => {
      const email = String(accessToken || '').startsWith('at:') ? accessToken.slice(3) : '';
      if (!email) throw new Error('bad token');
      return { email, email_verified: true, name: email.split('@')[0], picture: '' };
    },
    ...extra,
  };
}

async function startInstance(dataDir, { auth = {}, rateLimits } = {}) {
  const instance = createApp({
    mode: 'server',
    dataDir,
    authOptions: authOptions(auth),
    rateLimits: rateLimits || { authPerMinute: 1000, apiPerMinute: 100000 },
  });
  const server = await new Promise((resolve) => {
    const s = instance.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  return { instance, server, base: `http://127.0.0.1:${server.address().port}` };
}

async function stopInstance(target) {
  if (!target) return;
  if (target.server) await new Promise((resolve) => target.server.close(resolve));
  if (target.instance) target.instance.close();
}

async function login(base, email, inviteToken) {
  const startPath = '/api/auth/google/start' + (inviteToken ? `?invite=${encodeURIComponent(inviteToken)}` : '');
  const r1 = await fetch(base + startPath, { redirect: 'manual' });
  assert.equal(r1.status, 302, 'start redirects to Google');
  const loc = new URL(r1.headers.get('location'));
  assert.equal(loc.origin + loc.pathname, 'https://accounts.example.test/o/oauth2/v2/auth');
  assert.equal(loc.searchParams.get('response_type'), 'code');
  assert.equal(loc.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(loc.searchParams.get('scope'), 'openid email profile');
  assert.equal(loc.searchParams.get('access_type'), 'online');
  assert.ok(loc.searchParams.get('state'));
  const state = loc.searchParams.get('state');
  const r2 = await fetch(
    `${base}/api/auth/google/callback?state=${encodeURIComponent(state)}&code=${encodeURIComponent(email)}`,
    { redirect: 'manual' }
  );
  const setCookie = r2.headers.get('set-cookie') || '';
  const m = /refpod_session=([^;]+)/.exec(setCookie);
  return {
    status: r2.status,
    cookie: m ? `refpod_session=${m[1]}` : '',
    location: r2.headers.get('location') || '',
    setCookie,
  };
}

async function call(base, cookie, method, apiPath, { body, headers = {}, form } = {}) {
  const h = { ...headers };
  if (cookie) h.Cookie = cookie;
  if (method !== 'GET' && !('X-RefPod-CSRF' in h)) h['X-RefPod-CSRF'] = '1';
  let payload;
  if (form) payload = form;
  else if (body !== undefined) {
    h['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(base + apiPath, { method, headers: h, body: payload, redirect: 'manual' });
  const ct = res.headers.get('content-type') || '';
  let data = null;
  if (ct.includes('application/json')) data = await res.json();
  else data = await res.text();
  return { res, data, status: res.status };
}

function mediaForm(buffer, name, type = 'image/png') {
  const form = new FormData();
  form.append('files', new Blob([buffer], { type }), name);
  return form;
}

test.before(async () => {
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  fs.mkdirSync(TMP_ROOT, { recursive: true });
  // SSRF 트랩 서버(서버 모드에서 절대 호출되면 안 됨)
  ctx.trapServer = http.createServer((req, res) => {
    ctx.hits += 1;
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<title>SECRET</title>');
  });
  await new Promise((resolve) => ctx.trapServer.listen(0, '127.0.0.1', resolve));
  ctx.trapBase = `http://127.0.0.1:${ctx.trapServer.address().port}`;

  const started = await startInstance(DATA_DIR);
  ctx.instance = started.instance;
  ctx.server = started.server;
  ctx.base = started.base;
});

test.after(async () => {
  await stopInstance(ctx);
  if (ctx.trapServer) await new Promise((resolve) => ctx.trapServer.close(resolve));
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
});

test('S1. 빈 볼륨에서 표식 생성·자동 시드 없음·비인증 차단', async () => {
  const marker = JSON.parse(fs.readFileSync(path.join(DATA_DIR, MARKER_NAME), 'utf8'));
  assert.equal(marker.app, 'RefPod');
  assert.equal(marker.kind, 'server-volume');
  assert.equal(marker.schemaVersion, 1);
  assert.ok(marker.volumeId);

  const health = await call(ctx.base, '', 'GET', '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.ok, true);
  assert.equal(health.data.mode, 'server');
  assert.equal(health.data.ready, true);
  assert.equal(health.data.dataDir, undefined, '비인증 health는 경로를 노출하지 않음');
  assert.equal(health.data.counts, undefined);

  assert.equal((await call(ctx.base, '', 'GET', '/api/references')).status, 401);
  assert.equal((await call(ctx.base, '', 'GET', '/api/settings')).status, 401);
  assert.equal((await call(ctx.base, '', 'GET', '/media/whatever.png')).status, 401);

  const me = await call(ctx.base, '', 'GET', '/api/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.data.authenticated, false);
  assert.equal(me.data.oidcConfigured, true);
  assert.equal(me.data.mode, 'server');

  const version = ctx.instance.db.db.prepare('PRAGMA user_version').get().user_version;
  assert.equal(Number(version), 1);
  assert.equal(ctx.instance.db.countRefs(), 0, '자동 시드 없음');
});

test('S2. 표식 없는 기존 폴더/스키마 불일치는 시작 거부', () => {
  const legacyDir = path.join(TMP_ROOT, 'legacy');
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.writeFileSync(path.join(legacyDir, 'refpod.db'), 'not-a-real-db');
  assert.throws(
    () => createApp({ mode: 'server', dataDir: legacyDir, authOptions: authOptions() }),
    (err) => err.code === 'VOLUME_NOT_INITIALIZED'
  );

  const badSchemaDir = path.join(TMP_ROOT, 'bad-schema');
  fs.mkdirSync(badSchemaDir, { recursive: true });
  fs.writeFileSync(
    path.join(badSchemaDir, MARKER_NAME),
    JSON.stringify({ app: 'RefPod', kind: 'server-volume', schemaVersion: 99 })
  );
  fs.writeFileSync(path.join(badSchemaDir, 'refpod.db'), 'x');
  assert.throws(
    () => createApp({ mode: 'server', dataDir: badSchemaDir, authOptions: authOptions() }),
    (err) => err.code === 'VOLUME_SCHEMA_MISMATCH'
  );

  const missingDbDir = path.join(TMP_ROOT, 'missing-db');
  fs.mkdirSync(missingDbDir, { recursive: true });
  fs.writeFileSync(
    path.join(missingDbDir, MARKER_NAME),
    JSON.stringify({ app: 'RefPod', kind: 'server-volume', schemaVersion: 1 })
  );
  assert.throws(
    () => createApp({ mode: 'server', dataDir: missingDbDir, authOptions: authOptions() }),
    (err) => err.code === 'VOLUME_DB_MISSING'
  );
});

test('S3. 관리자 로그인 + 초대 발급/1회용/만료/회수', async () => {
  const ownerLogin = await login(ctx.base, 'owner@example.com');
  assert.equal(ownerLogin.status, 302);
  assert.equal(ownerLogin.location, '/');
  assert.ok(ownerLogin.cookie);
  assert.match(ownerLogin.setCookie, /HttpOnly/);
  assert.match(ownerLogin.setCookie, /SameSite=Lax/);
  ctx.owner = { cookie: ownerLogin.cookie };

  const me = await call(ctx.base, ctx.owner.cookie, 'GET', '/api/auth/me');
  assert.equal(me.data.authenticated, true);
  assert.equal(me.data.user.email, 'owner@example.com');
  assert.equal(me.data.user.isAdmin, true);

  // 초대 발급
  const invA = await call(ctx.base, ctx.owner.cookie, 'POST', '/api/auth/invites', {
    body: { email: 'alice@example.com' },
  });
  assert.equal(invA.status, 201);
  assert.match(invA.data.inviteUrl, /\?invite=/);
  const aliceToken = new URL(invA.data.inviteUrl).searchParams.get('invite');

  const invB = await call(ctx.base, ctx.owner.cookie, 'POST', '/api/auth/invites', {
    body: { email: 'bob@example.com' },
  });
  assert.equal(invB.status, 201);
  const bobToken = new URL(invB.data.inviteUrl).searchParams.get('invite');

  // 잘못된 이메일/중복 계정
  assert.equal((await call(ctx.base, ctx.owner.cookie, 'POST', '/api/auth/invites', { body: { email: 'nope' } })).status, 400);
  assert.equal(
    (await call(ctx.base, ctx.owner.cookie, 'POST', '/api/auth/invites', { body: { email: 'owner@example.com' } })).status,
    400
  );

  // 초대 없는 계정은 거부
  const stranger = await login(ctx.base, 'stranger@example.com');
  assert.equal(stranger.status, 302);
  assert.equal(stranger.location, '/?auth=invited');
  assert.equal(stranger.cookie, '');

  // 토큰 이메일 불일치 거부
  const mismatch = await login(ctx.base, 'mallory@example.com', aliceToken);
  assert.equal(mismatch.location, '/?auth=invited');

  // 초대 수락
  const aliceLogin = await login(ctx.base, 'alice@example.com', aliceToken);
  assert.equal(aliceLogin.location, '/');
  assert.ok(aliceLogin.cookie);
  ctx.alice = { cookie: aliceLogin.cookie };

  const bobLogin = await login(ctx.base, 'bob@example.com', bobToken);
  assert.equal(bobLogin.location, '/');
  ctx.bob = { cookie: bobLogin.cookie };

  const aliceMe = await call(ctx.base, ctx.alice.cookie, 'GET', '/api/auth/me');
  assert.equal(aliceMe.data.user.email, 'alice@example.com');
  assert.equal(aliceMe.data.user.isAdmin, false);
  ctx.alice.id = aliceMe.data.user.id;

  // 1회용: 사용된 초대는 목록에서 used
  const list = await call(ctx.base, ctx.owner.cookie, 'GET', '/api/auth/invites');
  assert.equal(list.status, 200);
  const usedInvite = list.data.invites.find((i) => i.id === invA.data.invite.id);
  assert.equal(usedInvite.status, 'used');
  assert.ok(usedInvite.usedAt);
  assert.equal(usedInvite.tokenHash, undefined, '토큰 해시는 노출하지 않음');

  // 비관리자 권한 거부
  assert.equal((await call(ctx.base, ctx.alice.cookie, 'GET', '/api/auth/invites')).status, 403);
  assert.equal(
    (await call(ctx.base, ctx.alice.cookie, 'POST', '/api/auth/invites', { body: { email: 'x@example.com' } })).status,
    403
  );
  assert.equal((await call(ctx.base, ctx.alice.cookie, 'PUT', '/api/settings', { body: { mode: 'manual' } })).status, 403);
  assert.equal((await call(ctx.base, ctx.owner.cookie, 'PUT', '/api/settings', { body: { mode: 'manual' } })).status, 200);

  // 초대 만료
  const invExp = await call(ctx.base, ctx.owner.cookie, 'POST', '/api/auth/invites', {
    body: { email: 'expired@example.com' },
  });
  const expToken = new URL(invExp.data.inviteUrl).searchParams.get('invite');
  ctx.instance.db.db
    .prepare('UPDATE invites SET expires_at = ? WHERE id = ?')
    .run('2020-01-01T00:00:00.000Z', invExp.data.invite.id);
  const expLogin = await login(ctx.base, 'expired@example.com', expToken);
  assert.equal(expLogin.location, '/?auth=invited');

  // 초대 회수
  const invRev = await call(ctx.base, ctx.owner.cookie, 'POST', '/api/auth/invites', {
    body: { email: 'revoked-invite@example.com' },
  });
  const revToken = new URL(invRev.data.inviteUrl).searchParams.get('invite');
  const revokeRes = await call(ctx.base, ctx.owner.cookie, 'DELETE', `/api/auth/invites/${invRev.data.invite.id}`);
  assert.equal(revokeRes.status, 200);
  assert.equal(revokeRes.data.invite.status, 'revoked');
  const revLogin = await login(ctx.base, 'revoked-invite@example.com', revToken);
  assert.equal(revLogin.location, '/?auth=invited');

  // 잘못된 state
  const badState = await fetch(`${ctx.base}/api/auth/google/callback?state=bogus&code=x`, { redirect: 'manual' });
  assert.equal(badState.status, 302);
  assert.equal(badState.headers.get('location'), '/?auth=state');
});

test('S4. CSRF 보호(커스텀 헤더 + Origin 검사)', async () => {
  const noHeader = await fetch(`${ctx.base}/api/references`, {
    method: 'POST',
    headers: { Cookie: ctx.alice.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: '', source: 'local' }),
  });
  assert.equal(noHeader.status, 403);
  assert.equal((await noHeader.json()).code, 'CSRF_REQUIRED');

  const badOrigin = await fetch(`${ctx.base}/api/references`, {
    method: 'POST',
    headers: {
      Cookie: ctx.alice.cookie,
      'Content-Type': 'application/json',
      'X-RefPod-CSRF': '1',
      Origin: 'https://evil.example',
    },
    body: JSON.stringify({ url: '', source: 'local' }),
  });
  assert.equal(badOrigin.status, 403);
  assert.equal((await badOrigin.json()).code, 'CSRF_ORIGIN');

  const ok = await call(ctx.base, ctx.alice.cookie, 'POST', '/api/references', {
    body: { url: '', source: 'local' },
    headers: { Origin: 'http://127.0.0.1' },
  });
  assert.equal(ok.status, 201);
  ctx.aliceRefId = ok.data.reference.id;
});

test('S5. 보관함 격리: 레퍼런스·검색·내보내기·미디어/Range', async () => {
  // 앨리스: 제목/미디어 추가
  const patched = await call(ctx.base, ctx.alice.cookie, 'PATCH', `/api/references/${ctx.aliceRefId}`, {
    body: { title: 'Alice Secret Title', tags: ['alice-only'] },
  });
  assert.equal(patched.status, 200);

  const up = await call(ctx.base, ctx.alice.cookie, 'POST', `/api/references/${ctx.aliceRefId}/media`, {
    form: mediaForm(PNG_1X1, 'shot.png'),
  });
  assert.equal(up.status, 201);
  assert.equal(up.data.added.length, 1);
  ctx.aliceMediaUrl = up.data.added[0].url;
  assert.match(ctx.aliceMediaUrl, /^\/media\/[A-Za-z0-9._-]+\.png$/);

  // 앨리스 조회
  const aliceList = await call(ctx.base, ctx.alice.cookie, 'GET', '/api/references?search=Alice');
  assert.equal(aliceList.data.items.length, 1);
  assert.equal(aliceList.data.facets.total, 1);

  // 밥: 목록/검색/패싯 비어 있음
  const bobList = await call(ctx.base, ctx.bob.cookie, 'GET', '/api/references?search=Alice');
  assert.equal(bobList.status, 200);
  assert.equal(bobList.data.items.length, 0);
  assert.equal(bobList.data.facets.total, 0);

  // 밥: 앨리스 ID 직접 접근 모두 404
  for (const [method, p, body] of [
    ['GET', `/api/references/${ctx.aliceRefId}`],
    ['PATCH', `/api/references/${ctx.aliceRefId}`, { title: 'hacked' }],
    ['DELETE', `/api/references/${ctx.aliceRefId}`],
    ['GET', `/api/references/${ctx.aliceRefId}/prompt`],
    ['GET', `/api/references/${ctx.aliceRefId}/revisions`],
    ['POST', `/api/references/${ctx.aliceRefId}/refetch`],
    ['POST', `/api/references/${ctx.aliceRefId}/apply-analysis`, { fields: { why: 'x' } }],
  ]) {
    const r = await call(ctx.base, ctx.bob.cookie, method, p, body ? { body } : {});
    assert.equal(r.status, 404, `${method} ${p} → 404`);
  }

  // 밥: 앨리스 미디어 404, 앨리스: 200 + Range 206
  const bobMedia = await call(ctx.base, ctx.bob.cookie, 'GET', ctx.aliceMediaUrl);
  assert.equal(bobMedia.status, 404);
  const aliceMedia = await fetch(ctx.base + ctx.aliceMediaUrl, { headers: { Cookie: ctx.alice.cookie } });
  assert.equal(aliceMedia.status, 200);
  assert.match(aliceMedia.headers.get('content-type') || '', /image\/png/);
  const range = await fetch(ctx.base + ctx.aliceMediaUrl, {
    headers: { Cookie: ctx.alice.cookie, Range: 'bytes=0-9' },
  });
  assert.equal(range.status, 206);
  assert.match(range.headers.get('content-range') || '', /^bytes 0-9\//);

  // 경로 순회 시도
  const traversal = await fetch(`${ctx.base}/media/..%2F..%2Frefpod.db`, { headers: { Cookie: ctx.alice.cookie } });
  assert.equal(traversal.status, 404);

  // 내보내기 격리
  const bobCsv = await call(ctx.base, ctx.bob.cookie, 'GET', '/api/export/csv');
  assert.equal(bobCsv.status, 200);
  assert.equal(bobCsv.data.includes('Alice Secret Title'), false);
  const aliceCsv = await call(ctx.base, ctx.alice.cookie, 'GET', '/api/export/csv');
  assert.equal(aliceCsv.data.includes('Alice Secret Title'), true);

  // health는 본인 보관함 기준
  const bobHealth = await call(ctx.base, ctx.bob.cookie, 'GET', '/api/health');
  assert.equal(bobHealth.data.counts.references, 0);
  const aliceHealth = await call(ctx.base, ctx.alice.cookie, 'GET', '/api/health');
  assert.equal(aliceHealth.data.counts.references, 1);
  assert.ok(aliceHealth.data.counts.mediaBytes > 0);
});

test('S6. 동시 수정 409(optimistic locking)', async () => {
  const current = await call(ctx.base, ctx.alice.cookie, 'GET', `/api/references/${ctx.aliceRefId}`);
  const baseUpdatedAt = current.data.reference.updated_at;

  const ok = await call(ctx.base, ctx.alice.cookie, 'PATCH', `/api/references/${ctx.aliceRefId}`, {
    body: { title: 'Alice v2', base_updated_at: baseUpdatedAt },
  });
  assert.equal(ok.status, 200);
  const fresh = ok.data.reference.updated_at;
  assert.notEqual(fresh, baseUpdatedAt);

  const stale = await call(ctx.base, ctx.alice.cookie, 'PATCH', `/api/references/${ctx.aliceRefId}`, {
    body: { title: 'Alice stale', base_updated_at: baseUpdatedAt },
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.code, 'CONFLICT');
  assert.equal(stale.data.reference.title, 'Alice v2');
  assert.equal(stale.data.reference.updated_at, fresh);

  const withoutBase = await call(ctx.base, ctx.alice.cookie, 'PATCH', `/api/references/${ctx.aliceRefId}`, {
    body: { title: 'Alice v3' },
  });
  assert.equal(withoutBase.status, 200);
});

test('S7. 업로드 한도(요청 64MiB 상당)와 미디어 저장 한도', async () => {
  const defaults = getLimits({});
  assert.equal(defaults.maxRequestBytes, DEFAULTS.maxRequestBytes);
  assert.equal(defaults.maxRequestBytes, 64 * 1024 * 1024);
  assert.equal(defaults.mediaQuotaBytes, DEFAULTS.mediaQuotaBytes);
  assert.equal(defaults.mediaQuotaBytes, 12 * 1024 * 1024 * 1024);

  // 요청 한도 초과(테스트 환경에서는 256KiB)
  const big = Buffer.alloc(300 * 1024, 1);
  const tooBig = await call(ctx.base, ctx.alice.cookie, 'POST', `/api/references/${ctx.aliceRefId}/media`, {
    form: mediaForm(big, 'big.png'),
  });
  assert.equal(tooBig.status, 413);
  assert.equal(tooBig.data.code, 'PAYLOAD_TOO_LARGE');

  // 미디어 한도(테스트 환경 300KiB): 200KiB 허용 후 다음 업로드 차단
  const chunk = Buffer.alloc(200 * 1024, 2);
  const first = await call(ctx.base, ctx.alice.cookie, 'POST', `/api/references/${ctx.aliceRefId}/media`, {
    form: mediaForm(chunk, 'chunk1.png'),
  });
  assert.equal(first.status, 201);

  const second = await call(ctx.base, ctx.alice.cookie, 'POST', `/api/references/${ctx.aliceRefId}/media`, {
    form: mediaForm(chunk, 'chunk2.png'),
  });
  assert.equal(second.status, 413);
  assert.equal(second.data.code, 'MEDIA_QUOTA_EXCEEDED');

  // 기존 자료는 보존
  const still = await call(ctx.base, ctx.alice.cookie, 'GET', `/api/references/${ctx.aliceRefId}`);
  assert.equal(still.status, 200);
  assert.ok((await fetch(ctx.base + ctx.aliceMediaUrl, { headers: { Cookie: ctx.alice.cookie } })).ok);
});

test('S8. SSRF 가드: 사설/루프백/메타데이터 주소 차단', async () => {
  assert.equal(isBlockedAddress('127.0.0.1'), true);
  assert.equal(isBlockedAddress('10.0.0.5'), true);
  assert.equal(isBlockedAddress('172.16.0.1'), true);
  assert.equal(isBlockedAddress('192.168.1.1'), true);
  assert.equal(isBlockedAddress('169.254.169.254'), true);
  assert.equal(isBlockedAddress('100.64.0.1'), true);
  assert.equal(isBlockedAddress('::1'), true);
  assert.equal(isBlockedAddress('::ffff:127.0.0.1'), true);
  assert.equal(isBlockedAddress('fe80::1'), true);
  assert.equal(isBlockedAddress('fd00::1'), true);
  assert.equal(isBlockedAddress('8.8.8.8'), false);
  assert.equal(isBlockedAddress('2606:4700:4700::1111'), false);
  assert.equal(isBlockedHostname('localhost'), true);
  assert.equal(isBlockedHostname('metadata.google.internal'), true);
  assert.equal(isBlockedHostname('example.com'), false);

  const before = ctx.hits;
  const created = await call(ctx.base, ctx.alice.cookie, 'POST', '/api/references', {
    body: { url: `${ctx.trapBase}/secret` },
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.reference.meta.fetchStatus, 'blocked');
  assert.equal(created.data.reference.meta.fetchReason, 'SSRF_BLOCKED');
  assert.equal(ctx.hits, before, '트랩 서버로 요청이 나가면 안 됨');

  const metadata = await call(ctx.base, ctx.alice.cookie, 'POST', '/api/references', {
    body: { url: 'http://169.254.169.254/latest/meta-data/' },
  });
  assert.equal(metadata.status, 201);
  assert.equal(metadata.data.reference.meta.fetchStatus, 'blocked');
});

test('S9. 서버 모드 비활성 라우트', async () => {
  assert.equal((await call(ctx.base, ctx.alice.cookie, 'GET', '/api/backup')).status, 403);
  assert.equal((await call(ctx.base, ctx.alice.cookie, 'POST', '/api/restore')).status, 403);
  assert.equal((await call(ctx.base, ctx.alice.cookie, 'POST', '/api/system/open-folder')).status, 403);
  const oauth = await call(ctx.base, ctx.alice.cookie, 'GET', '/api/oauth/status');
  assert.equal(oauth.status, 403);
  assert.equal(oauth.data.code, 'DISABLED_IN_SERVER_MODE');
  // 비활성 라우트라도 미인증이면 401
  assert.equal((await call(ctx.base, '', 'GET', '/api/backup')).status, 401);
});

test('S10. 재시작 지속성 + pending 미리보기 재개', async () => {
  // pending 상태 레퍼런스를 심어 두고 재시작
  const pendingRef = ctx.instance.db.createRef(
    { source: 'other', url: `${ctx.trapBase}/pending`, title: 'pending-test', meta: { fetchStatus: 'pending' } },
    ctx.alice.id
  );
  assert.equal(pendingRef.meta.fetchStatus, 'pending');
  const hitsBefore = ctx.hits;

  await stopInstance(ctx);
  const restarted = await startInstance(DATA_DIR);
  ctx.instance = restarted.instance;
  ctx.server = restarted.server;
  ctx.base = restarted.base;

  // 세션은 DB에 저장되므로 재시작 후에도 유효
  const me = await call(ctx.base, ctx.owner.cookie, 'GET', '/api/auth/me');
  assert.equal(me.data.authenticated, true);
  assert.equal(me.data.user.email, 'owner@example.com');

  const aliceList = await call(ctx.base, ctx.alice.cookie, 'GET', '/api/references?search=Alice');
  assert.equal(aliceList.status, 200);
  assert.equal(aliceList.data.items.length >= 1, true);
  const media = await fetch(ctx.base + ctx.aliceMediaUrl, { headers: { Cookie: ctx.alice.cookie } });
  assert.equal(media.status, 200);

  // pending 재개: SSRF 차단 주소이므로 blocked로 전환되어야 함
  let finalRef = null;
  for (let i = 0; i < 40; i++) {
    const r = await call(ctx.base, ctx.alice.cookie, 'GET', `/api/references/${pendingRef.id}`);
    if (r.status === 200 && r.data.reference.meta.fetchStatus !== 'pending') {
      finalRef = r.data.reference;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(finalRef, 'pending 항목이 재개되어 상태가 바뀜');
  assert.equal(finalRef.meta.fetchStatus, 'blocked');
  assert.equal(ctx.hits, hitsBefore, '재개 과정에서도 트랩 서버 호출 없음');
});

test('S11. 사용자 회수: 다음 보호 요청부터 차단 + 재로그인 거부', async () => {
  const bobId = (await call(ctx.base, ctx.bob.cookie, 'GET', '/api/auth/me')).data.user.id;
  const revoke = await call(ctx.base, ctx.owner.cookie, 'POST', `/api/auth/users/${bobId}/revoke`);
  assert.equal(revoke.status, 200);
  assert.equal(revoke.data.user.status, 'revoked');

  const blocked = await call(ctx.base, ctx.bob.cookie, 'GET', '/api/references');
  assert.equal(blocked.status, 401);
  assert.equal(blocked.data.code, 'UNAUTHENTICATED');

  const relogin = await login(ctx.base, 'bob@example.com');
  assert.equal(relogin.location, '/?auth=revoked');
  assert.equal(relogin.cookie, '');

  // 앨리스는 계속 정상
  assert.equal((await call(ctx.base, ctx.alice.cookie, 'GET', '/api/references')).status, 200);
  // 본인 회수 불가
  const ownerId = (await call(ctx.base, ctx.owner.cookie, 'GET', '/api/auth/me')).data.user.id;
  assert.equal((await call(ctx.base, ctx.owner.cookie, 'POST', `/api/auth/users/${ownerId}/revoke`)).status, 400);
});

test('S12. 로그아웃·레이트 리밋·OIDC 미설정 처리', async () => {
  const logout = await call(ctx.base, ctx.owner.cookie, 'POST', '/api/auth/logout');
  assert.equal(logout.status, 200);
  assert.equal((await call(ctx.base, ctx.owner.cookie, 'GET', '/api/auth/me')).data.authenticated, false);

  // 레이트 리밋(별도 볼륨)
  const rlDir = path.join(TMP_ROOT, 'rate-limit');
  const rl = await startInstance(rlDir, { rateLimits: { authPerMinute: 2, apiPerMinute: 1000 } });
  try {
    assert.equal((await fetch(`${rl.base}/api/auth/google/start`, { redirect: 'manual' })).status, 302);
    assert.equal((await fetch(`${rl.base}/api/auth/google/start`, { redirect: 'manual' })).status, 302);
    const third = await fetch(`${rl.base}/api/auth/google/start`, { redirect: 'manual' });
    assert.equal(third.status, 429);
    assert.equal((await third.json()).code, 'RATE_LIMITED');
  } finally {
    await stopInstance(rl);
  }

  // OIDC 미설정
  const noOidcDir = path.join(TMP_ROOT, 'no-oidc');
  const noOidc = await startInstance(noOidcDir, { auth: { googleClientId: '', googleClientSecret: '' } });
  try {
    const me = await call(noOidc.base, '', 'GET', '/api/auth/me');
    assert.equal(me.data.oidcConfigured, false);
    const start = await call(noOidc.base, '', 'GET', '/api/auth/google/start');
    assert.equal(start.status, 503);
    assert.equal(start.data.code, 'OIDC_NOT_CONFIGURED');
  } finally {
    await stopInstance(noOidc);
  }
});
