'use strict';

/**
 * 서버 모드 인증: Google OIDC(Authorization Code + PKCE) + 이메일 초대 허용 목록 + 서버 세션.
 * - 초대: 이메일 지정, 1회용, 24시간 만료, 회수 가능
 * - 세션: HttpOnly·SameSite=Lax 쿠키, DB에는 해시만 저장
 * - 회수된 사용자는 다음 보호 요청부터 401
 */

const crypto = require('crypto');
const { nowIso } = require('./db');
const { getLimits } = require('./settings');

const GOOGLE_ENDPOINTS = {
  authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenUrl: 'https://oauth2.googleapis.com/token',
  userinfoUrl: 'https://openidconnect.googleapis.com/v1/userinfo',
};

const INVITE_TTL_MS = 24 * 60 * 60 * 1000;
const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_INVITE_HOURS = 168;
const COOKIE_NAME = 'refpod_session';

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function isValidEmail(value) {
  return typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function parseCookies(header) {
  const out = {};
  const raw = String(header || '');
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    if (!key) continue;
    let value = part.slice(idx + 1).trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      // ignore malformed encoding
    }
    if (!(key in out)) out[key] = value;
  }
  return out;
}

function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    email: user.email,
    name: user.name || '',
    picture: user.picture || '',
    isAdmin: Boolean(user.isAdmin),
  };
}

function splitEmails(raw) {
  return new Set(
    String(raw || '')
      .split(',')
      .map(normalizeEmail)
      .filter(Boolean)
  );
}

function buildCookie(token, ttlMs, secure) {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(ttlMs / 1000))}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function clearCookie(secure) {
  const parts = [`${COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

async function defaultExchangeCode({ code, codeVerifier, redirectUri, clientId, clientSecret, tokenUrl, fetchImpl }) {
  const fetchFn = fetchImpl || global.fetch;
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: clientId,
    client_secret: clientSecret,
    code_verifier: codeVerifier,
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetchFn(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error('TOKEN_EXCHANGE_FAILED');
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function defaultFetchUserInfo({ accessToken, userinfoUrl, fetchImpl }) {
  const fetchFn = fetchImpl || global.fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetchFn(userinfoUrl, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error('USERINFO_FAILED');
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function createAuth({ db, options = {}, env = process.env } = {}) {
  const publicUrl = String(options.publicUrl !== undefined ? options.publicUrl : env.REFPOD_PUBLIC_URL || '').replace(
    /\/+$/,
    ''
  );
  const clientId =
    options.googleClientId !== undefined ? String(options.googleClientId || '') : String(env.GOOGLE_CLIENT_ID || '');
  const clientSecret =
    options.googleClientSecret !== undefined
      ? String(options.googleClientSecret || '')
      : String(env.GOOGLE_CLIENT_SECRET || '');
  const adminEmails = splitEmails(
    options.adminEmails !== undefined
      ? options.adminEmails
      : env.REFPOD_ADMIN_EMAILS || env.REFPOD_ADMIN_EMAIL || ''
  );
  const inviteTtlMs = Number(options.inviteTtlMs) > 0 ? Number(options.inviteTtlMs) : INVITE_TTL_MS;
  const sessionTtlMs = Number(options.sessionTtlMs) > 0 ? Number(options.sessionTtlMs) : SESSION_TTL_MS;
  const endpoints = { ...GOOGLE_ENDPOINTS, ...(options.endpoints || {}) };
  const cookieSecure =
    options.cookieSecure !== undefined ? Boolean(options.cookieSecure) : /^https:\/\//i.test(publicUrl);
  const fetchImpl = options.fetchImpl || null;
  const exchangeCode =
    typeof options.exchangeCode === 'function' ? options.exchangeCode : (args) => defaultExchangeCode({ ...args, fetchImpl });
  const fetchUserInfo =
    typeof options.fetchUserInfo === 'function' ? options.fetchUserInfo : (args) => defaultFetchUserInfo({ ...args, fetchImpl });
  const limits = getLimits();

  /** state -> { verifier, createdAt, inviteToken, redirectUri } (단일 프로세스 인메모리) */
  const states = new Map();

  function oidcConfigured() {
    return Boolean(clientId && clientSecret);
  }

  function originOf(req) {
    if (publicUrl) return publicUrl;
    const host = req.headers.host || `127.0.0.1:${process.env.PORT || 4310}`;
    const proto = req.protocol || 'http';
    return `${proto}://${host}`;
  }

  function redirectUriFor(req) {
    return `${originOf(req)}/api/auth/google/callback`;
  }

  function cleanupStates() {
    const cutoff = Date.now() - STATE_TTL_MS;
    for (const [key, value] of states) {
      if (!value || value.createdAt < cutoff) states.delete(key);
    }
    while (states.size > 500) {
      const oldest = states.keys().next().value;
      states.delete(oldest);
    }
  }

  function me(req) {
    return {
      authenticated: Boolean(req.user),
      mode: 'server',
      oidcConfigured: oidcConfigured(),
      user: req.user ? publicUser(req.user) : null,
      limits,
    };
  }

  function startLogin(req, res) {
    if (!oidcConfigured()) {
      res.status(503).json({
        error: 'Google 로그인이 아직 설정되지 않았어요. 운영자가 GOOGLE_CLIENT_ID/SECRET을 설정해야 합니다.',
        code: 'OIDC_NOT_CONFIGURED',
      });
      return;
    }
    cleanupStates();
    const state = randomToken(24);
    const verifier = randomToken(48);
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const inviteToken = typeof req.query.invite === 'string' ? req.query.invite.trim().slice(0, 200) : '';
    const redirectUri = redirectUriFor(req);
    states.set(state, { verifier, createdAt: Date.now(), inviteToken, redirectUri });
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      access_type: 'online',
      prompt: 'select_account',
    });
    res.redirect(302, `${endpoints.authorizeUrl}?${params.toString()}`);
  }

  async function handleCallback(req, res) {
    const fail = (reason) => res.redirect(302, `/?auth=${encodeURIComponent(reason)}`);
    if (req.query.error) {
      fail('denied');
      return;
    }
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const pending = states.get(state);
    states.delete(state);
    if (!pending || !code || Date.now() - pending.createdAt > STATE_TTL_MS) {
      fail('state');
      return;
    }
    let profile;
    try {
      const token = await exchangeCode({
        code,
        codeVerifier: pending.verifier,
        redirectUri: pending.redirectUri,
        clientId,
        clientSecret,
        tokenUrl: endpoints.tokenUrl,
      });
      if (!token || !token.access_token) throw new Error('NO_ACCESS_TOKEN');
      profile = await fetchUserInfo({ accessToken: token.access_token, userinfoUrl: endpoints.userinfoUrl });
    } catch {
      fail('exchange');
      return;
    }
    const email = normalizeEmail(profile && profile.email);
    const verified = profile && (profile.email_verified === true || profile.email_verified === 'true');
    if (!email || !verified) {
      fail('unverified');
      return;
    }
    let user = db.findUserByEmail(email);
    if (!user) {
      if (adminEmails.has(email)) {
        user = db.createUser({
          email,
          name: profile.name || '',
          picture: profile.picture || '',
          isAdmin: true,
        });
      } else {
        const inviteToken = pending.inviteToken || '';
        const invite = db.findValidInviteForEmail(email, inviteToken ? sha256(inviteToken) : null);
        if (!invite) {
          fail('invited');
          return;
        }
        user = db.createUser({
          email,
          name: profile.name || '',
          picture: profile.picture || '',
          isAdmin: false,
        });
        db.consumeInvite(invite.id, user.id);
      }
    } else {
      if (user.revokedAt) {
        fail('revoked');
        return;
      }
      if (adminEmails.has(email) && !user.isAdmin) user = db.setUserAdmin(user.id, true) || user;
      user = db.touchUserLogin(user.id, { name: profile.name || user.name, picture: profile.picture || user.picture }) || user;
    }
    const token = randomToken(32);
    db.pruneSessions();
    db.createSession({ idHash: sha256(token), userId: user.id, ttlMs: sessionTtlMs });
    res.setHeader('Set-Cookie', buildCookie(token, sessionTtlMs, cookieSecure));
    res.redirect(302, '/');
  }

  function attachUser(req, res, next) {
    const cookies = parseCookies(req.headers.cookie || '');
    const token = cookies[COOKIE_NAME];
    if (token) {
      const idHash = sha256(token);
      const session = db.getSession(idHash);
      if (session && session.expiresAt > nowIso()) {
        const user = db.findUserById(session.userId);
        if (user && !user.revokedAt) {
          req.user = publicUser(user);
          req.sessionIdHash = idHash;
          if (!session.lastSeenAt || Date.now() - Date.parse(session.lastSeenAt) > 5 * 60 * 1000) {
            try {
              db.touchSession(idHash, nowIso());
            } catch {
              // ignore
            }
          }
        } else if (user && user.revokedAt) {
          try {
            db.deleteSession(idHash);
          } catch {
            // ignore
          }
        }
      }
    }
    next();
  }

  function requireAuth(req, res, next) {
    if (!req.user) {
      res.status(401).json({ error: '로그인이 필요해요.', code: 'UNAUTHENTICATED' });
      return;
    }
    next();
  }

  function requireAdmin(req, res, next) {
    if (!req.user) {
      res.status(401).json({ error: '로그인이 필요해요.', code: 'UNAUTHENTICATED' });
      return;
    }
    if (!req.user.isAdmin) {
      res.status(403).json({ error: '관리자만 사용할 수 있어요.', code: 'FORBIDDEN' });
      return;
    }
    next();
  }

  function checkCsrf(req) {
    const method = String(req.method || 'GET').toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return null;
    if (String(req.headers['x-refpod-csrf'] || '') !== '1') {
      return { status: 403, error: '요청 출처를 확인할 수 없어요. 페이지를 새로고침한 뒤 다시 시도해 주세요.', code: 'CSRF_REQUIRED' };
    }
    const origin = req.headers.origin;
    if (origin) {
      let allowed = originOf(req);
      try {
        allowed = new URL(allowed).origin;
      } catch {
        // ignore
      }
      if (origin !== allowed) {
        return { status: 403, error: '허용되지 않은 출처의 요청이에요.', code: 'CSRF_ORIGIN' };
      }
    }
    const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (site && site !== 'same-origin' && site !== 'none') {
      return { status: 403, error: '허용되지 않은 출처의 요청이에요.', code: 'CSRF_ORIGIN' };
    }
    return null;
  }

  function logout(req, res) {
    const cookies = parseCookies(req.headers.cookie || '');
    const token = cookies[COOKIE_NAME];
    if (token) {
      try {
        db.deleteSession(sha256(token));
      } catch {
        // ignore
      }
    }
    res.setHeader('Set-Cookie', clearCookie(cookieSecure));
    res.json({ ok: true });
  }

  /* ------------------------------ Admin APIs ----------------------------- */

  function inviteStatus(invite) {
    if (invite.revokedAt) return 'revoked';
    if (invite.usedAt) return 'used';
    if (invite.expiresAt <= nowIso()) return 'expired';
    return 'pending';
  }

  function inviteUrlFor(token, req) {
    return `${originOf(req)}/?invite=${encodeURIComponent(token)}`;
  }

  function listInvitesHandler(req, res) {
    const invites = db.listInvites().map((inv) => ({ ...inv, status: inviteStatus(inv) }));
    res.json({ invites });
  }

  function createInviteHandler(req, res) {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const email = normalizeEmail(body.email);
    if (!isValidEmail(email)) {
      res.status(400).json({ error: '올바른 이메일 주소를 입력해 주세요.', code: 'VALIDATION_ERROR' });
      return;
    }
    const existingUser = db.findUserByEmail(email);
    if (existingUser && !existingUser.revokedAt) {
      res.status(400).json({ error: '이미 등록된 계정이에요.', code: 'ALREADY_REGISTERED' });
      return;
    }
    let ttlMs = inviteTtlMs;
    if (body.expiresInHours !== undefined) {
      const hours = Number(body.expiresInHours);
      if (!Number.isFinite(hours) || hours <= 0 || hours > MAX_INVITE_HOURS) {
        res.status(400).json({ error: `초대 유효 시간은 0보다 크고 ${MAX_INVITE_HOURS}시간 이하여야 해요.`, code: 'VALIDATION_ERROR' });
        return;
      }
      ttlMs = Math.round(hours * 60 * 60 * 1000);
    }
    const token = randomToken(24);
    const invite = db.createInvite({
      email,
      tokenHash: sha256(token),
      createdBy: req.user ? req.user.id : '',
      ttlMs,
    });
    res.status(201).json({
      invite: { ...invite, status: 'pending' },
      inviteUrl: inviteUrlFor(token, req),
    });
  }

  function revokeInviteHandler(req, res) {
    const invite = db.getInvite(req.params.id);
    if (!invite) {
      res.status(404).json({ error: '초대를 찾을 수 없어요.', code: 'NOT_FOUND' });
      return;
    }
    if (invite.usedAt || invite.revokedAt) {
      res.status(409).json({ error: '이미 사용됐거나 회수된 초대예요.', code: 'INVITE_NOT_ACTIVE' });
      return;
    }
    const updated = db.revokeInvite(invite.id);
    res.json({ invite: { ...updated, status: inviteStatus(updated) } });
  }

  function listUsersHandler(req, res) {
    res.json({ users: db.listUsers().map(publicUserWithState) });
  }

  function publicUserWithState(user) {
    return {
      ...publicUser(user),
      createdAt: user.createdAt,
      lastLoginAt: user.lastLoginAt,
      revokedAt: user.revokedAt,
      status: user.revokedAt ? 'revoked' : 'active',
    };
  }

  function revokeUserHandler(req, res) {
    const target = db.findUserById(req.params.id);
    if (!target) {
      res.status(404).json({ error: '사용자를 찾을 수 없어요.', code: 'NOT_FOUND' });
      return;
    }
    if (req.user && req.user.id === target.id) {
      res.status(400).json({ error: '본인 계정은 회수할 수 없어요.', code: 'VALIDATION_ERROR' });
      return;
    }
    const updated = db.revokeUser(target.id);
    res.json({ user: publicUserWithState(updated) });
  }

  return {
    COOKIE_NAME,
    oidcConfigured,
    me,
    startLogin,
    handleCallback,
    attachUser,
    requireAuth,
    requireAdmin,
    checkCsrf,
    logout,
    listInvitesHandler,
    createInviteHandler,
    revokeInviteHandler,
    listUsersHandler,
    revokeUserHandler,
    inviteStatus,
    _sha256: sha256,
  };
}

module.exports = {
  createAuth,
  parseCookies,
  normalizeEmail,
  isValidEmail,
  publicUser,
  sha256,
  COOKIE_NAME,
};
