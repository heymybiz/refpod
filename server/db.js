'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { SOURCE_KEYS, parseYouTubeId } = require('./sources');
const { AXES } = require('./prompt');

const JSON_FIELDS = ['captures', 'axes', 'tags', 'meta'];
const SCHEMA_VERSION = 1;
const UPDATABLE_FIELDS = [
  'source',
  'url',
  'title',
  'thumbnail',
  'captures',
  'axes',
  'keywords',
  'why',
  'prompt_directive',
  'report',
  'memo',
  'tags',
  'favorite',
  'analysis_mode',
  'analysis_model',
  'analyzed_at',
  'meta',
];

function parseJson(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  try {
    const parsed = JSON.parse(value);
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch {
    return fallback;
  }
}

function nowIso() {
  return new Date().toISOString();
}

function mapRef(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    no: row.no !== undefined ? Number(row.no) : undefined,
    source: row.source || 'other',
    url: row.url || '',
    title: row.title || '',
    thumbnail: row.thumbnail || '',
    captures: parseJson(row.captures, []),
    axes: parseJson(row.axes, []),
    keywords: row.keywords || '',
    why: row.why || '',
    prompt_directive: row.prompt_directive || '',
    report: row.report || '',
    memo: row.memo || '',
    tags: parseJson(row.tags, []),
    favorite: Boolean(row.favorite),
    analysis_mode: row.analysis_mode || '',
    analysis_model: row.analysis_model || '',
    analyzed_at: row.analyzed_at || '',
    meta: parseJson(row.meta, {}),
    created_at: row.created_at || '',
    updated_at: row.updated_at || '',
  };
}

function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, (m) => '\\' + m);
}

function createDatabase(dataDir) {
  const mediaDir = path.join(dataDir, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  const dbPath = path.join(dataDir, 'refpod.db');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');

  const existingVersion = Number(db.prepare('PRAGMA user_version').get().user_version) || 0;
  if (existingVersion > SCHEMA_VERSION) {
    try {
      db.close();
    } catch {
      // ignore
    }
    const err = new Error(
      `데이터베이스 스키마 버전(${existingVersion})이 현재 앱(${SCHEMA_VERSION})보다 최신이에요. 데이터를 보호하기 위해 열지 않습니다.`
    );
    err.code = 'SCHEMA_TOO_NEW';
    throw err;
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS refs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vault_id TEXT NOT NULL DEFAULT 'local',
      source TEXT NOT NULL DEFAULT 'other',
      url TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      thumbnail TEXT NOT NULL DEFAULT '',
      captures TEXT NOT NULL DEFAULT '[]',
      axes TEXT NOT NULL DEFAULT '[]',
      keywords TEXT NOT NULL DEFAULT '',
      why TEXT NOT NULL DEFAULT '',
      prompt_directive TEXT NOT NULL DEFAULT '',
      report TEXT NOT NULL DEFAULT '',
      memo TEXT NOT NULL DEFAULT '',
      tags TEXT NOT NULL DEFAULT '[]',
      favorite INTEGER NOT NULL DEFAULT 0,
      analysis_mode TEXT NOT NULL DEFAULT '',
      analysis_model TEXT NOT NULL DEFAULT '',
      analyzed_at TEXT NOT NULL DEFAULT '',
      meta TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS app_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ref_revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ref_id INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT '',
      label TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      fields TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name TEXT NOT NULL DEFAULT '',
      picture TEXT NOT NULL DEFAULT '',
      is_admin INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      last_login_at TEXT NOT NULL DEFAULT '',
      revoked_at TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS invites (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL COLLATE NOCASE,
      token_hash TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT NOT NULL DEFAULT '',
      used_by TEXT NOT NULL DEFAULT '',
      revoked_at TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL DEFAULT ''
    );
  `);

  // 기존 로컬 DB(vault_id 없음) 마이그레이션
  const refColumns = db.prepare('PRAGMA table_info(refs)').all().map((r) => r.name);
  if (!refColumns.includes('vault_id')) {
    db.exec("ALTER TABLE refs ADD COLUMN vault_id TEXT NOT NULL DEFAULT 'local'");
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_refs_created ON refs(created_at);
    CREATE INDEX IF NOT EXISTS idx_refs_vault ON refs(vault_id, id);
    CREATE INDEX IF NOT EXISTS idx_ref_revisions_ref ON ref_revisions(ref_id, id DESC);
    CREATE INDEX IF NOT EXISTS idx_invites_email ON invites(email);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  `);

  if (existingVersion < SCHEMA_VERSION) {
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION};`);
  }

  const baseSelect =
    'SELECT r.*, (SELECT COUNT(*) FROM refs r2 WHERE r2.vault_id = r.vault_id AND r2.id <= r.id) AS no FROM refs r';

  function getRef(id, vaultId) {
    const numId = Number(id);
    if (!Number.isInteger(numId) || numId <= 0) return null;
    if (vaultId !== undefined && vaultId !== null) {
      const row = db.prepare(baseSelect + ' WHERE r.id = ? AND r.vault_id = ?').get(numId, String(vaultId));
      return mapRef(row);
    }
    const row = db.prepare(baseSelect + ' WHERE r.id = ?').get(numId);
    return mapRef(row);
  }

  function getFacets(vaultId) {
    const sources = Object.fromEntries(SOURCE_KEYS.map((k) => [k, 0]));
    const axes = Object.fromEntries(AXES.map((a) => [a.key, 0]));
    let total = 0;
    let favorites = 0;
    let analyzed = 0;
    const scoped = vaultId !== undefined && vaultId !== null;
    const rows = scoped
      ? db.prepare('SELECT source, axes, favorite, report FROM refs WHERE vault_id = ?').all(String(vaultId))
      : db.prepare('SELECT source, axes, favorite, report FROM refs').all();
    for (const row of rows) {
      total += 1;
      if (row.favorite) favorites += 1;
      if (row.report && String(row.report).trim()) analyzed += 1;
      if (sources[row.source] !== undefined) sources[row.source] += 1;
      else sources.other += 1;
      const refAxes = parseJson(row.axes, []);
      if (Array.isArray(refAxes)) {
        for (const a of refAxes) {
          if (axes[a] !== undefined) axes[a] += 1;
        }
      }
    }
    return { total, favorites, analyzed, sources, axes };
  }

  function listRefs(filters = {}, vaultId) {
    const where = [];
    const params = [];
    if (vaultId !== undefined && vaultId !== null) {
      where.push('r.vault_id = ?');
      params.push(String(vaultId));
    }
    const search = String(filters.search || '').trim();
    if (search) {
      // 여러 단어는 AND 조건: 모든 단어가 어느 한 필드에라도 포함되어야 함.
      // '#태그' 토큰은 태그 배열에서 정확히 일치하는 항목만 찾음.
      const tokens = search.split(/\s+/).filter(Boolean).slice(0, 8);
      const cols = [
        'r.title',
        'r.keywords',
        'r.memo',
        'r.prompt_directive',
        'r.report',
        'r.why',
        'r.tags',
        'r.url',
      ];
      for (const token of tokens) {
        if (token.startsWith('#') && token.replace(/^#+/, '').length > 0) {
          const tag = token.replace(/^#+/, '');
          where.push(
            "EXISTS (SELECT 1 FROM json_each(r.tags) WHERE json_each.value = ? COLLATE NOCASE)"
          );
          params.push(tag);
        } else {
          const like = `%${escapeLike(token)}%`;
          where.push('(' + cols.map((c) => `${c} LIKE ? ESCAPE '\\'`).join(' OR ') + ')');
          for (let i = 0; i < cols.length; i++) params.push(like);
        }
      }
    }
    if (filters.source && filters.source !== 'all') {
      if (!SOURCE_KEYS.includes(filters.source)) {
        const err = new Error('지원하지 않는 출처 필터예요.');
        err.code = 'VALIDATION_ERROR';
        throw err;
      }
      where.push('r.source = ?');
      params.push(filters.source);
    }
    if (filters.axis && filters.axis !== 'all') {
      if (!AXES.some((a) => a.key === filters.axis)) {
        const err = new Error('지원하지 않는 축 필터예요.');
        err.code = 'VALIDATION_ERROR';
        throw err;
      }
      where.push("EXISTS (SELECT 1 FROM json_each(r.axes) WHERE json_each.value = ?)");
      params.push(filters.axis);
    }
    if (filters.favorite === true || filters.favorite === '1' || filters.favorite === 'true') {
      where.push('r.favorite = 1');
    }
    if (filters.whyEmpty === true || filters.whyEmpty === '1' || filters.whyEmpty === 'true') {
      where.push("TRIM(COALESCE(r.why, '')) = ''");
    }

    const orderMap = {
      newest: 'r.created_at DESC, r.id DESC',
      oldest: 'r.created_at ASC, r.id ASC',
      no: 'r.id ASC',
      title: "(CASE WHEN r.title = '' THEN 1 ELSE 0 END) ASC, r.title COLLATE NOCASE ASC, r.id ASC",
    };
    const order = orderMap[filters.sort] || orderMap.newest;
    const sql =
      baseSelect +
      (where.length ? ' WHERE ' + where.join(' AND ') : '') +
      ' ORDER BY ' +
      order;
    const rows = db.prepare(sql).all(...params);
    return { items: rows.map(mapRef), facets: getFacets(vaultId) };
  }

  function listAllRefs(vaultId) {
    if (vaultId !== undefined && vaultId !== null) {
      return db
        .prepare(baseSelect + ' WHERE r.vault_id = ? ORDER BY r.id ASC')
        .all(String(vaultId))
        .map(mapRef);
    }
    return db.prepare(baseSelect + ' ORDER BY r.id ASC').all().map(mapRef);
  }

  function normalizeInsertData(data = {}) {
    const now = nowIso();
    return {
      vault_id: typeof data.vault_id === 'string' && data.vault_id ? data.vault_id : 'local',
      source: SOURCE_KEYS.includes(data.source) ? data.source : 'other',
      url: typeof data.url === 'string' ? data.url : '',
      title: typeof data.title === 'string' ? data.title : '',
      thumbnail: typeof data.thumbnail === 'string' ? data.thumbnail : '',
      captures: Array.isArray(data.captures) ? data.captures : [],
      axes: Array.isArray(data.axes) ? data.axes : [],
      keywords: typeof data.keywords === 'string' ? data.keywords : '',
      why: typeof data.why === 'string' ? data.why : '',
      prompt_directive: typeof data.prompt_directive === 'string' ? data.prompt_directive : '',
      report: typeof data.report === 'string' ? data.report : '',
      memo: typeof data.memo === 'string' ? data.memo : '',
      tags: Array.isArray(data.tags) ? data.tags : [],
      favorite: data.favorite ? 1 : 0,
      analysis_mode: typeof data.analysis_mode === 'string' ? data.analysis_mode : '',
      analysis_model: typeof data.analysis_model === 'string' ? data.analysis_model : '',
      analyzed_at: typeof data.analyzed_at === 'string' ? data.analyzed_at : '',
      meta: data.meta && typeof data.meta === 'object' && !Array.isArray(data.meta) ? data.meta : {},
      created_at: typeof data.created_at === 'string' && data.created_at ? data.created_at : now,
      updated_at: typeof data.updated_at === 'string' && data.updated_at ? data.updated_at : now,
    };
  }

  function createRef(data = {}, vaultId) {
    const d = normalizeInsertData(data);
    if (vaultId !== undefined && vaultId !== null) d.vault_id = String(vaultId);
    const info = db
      .prepare(
        `INSERT INTO refs (
          vault_id, source, url, title, thumbnail, captures, axes, keywords, why, prompt_directive,
          report, memo, tags, favorite, analysis_mode, analysis_model, analyzed_at, meta,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        d.vault_id,
        d.source,
        d.url,
        d.title,
        d.thumbnail,
        JSON.stringify(d.captures),
        JSON.stringify(d.axes),
        d.keywords,
        d.why,
        d.prompt_directive,
        d.report,
        d.memo,
        JSON.stringify(d.tags),
        d.favorite,
        d.analysis_mode,
        d.analysis_model,
        d.analyzed_at,
        JSON.stringify(d.meta),
        d.created_at,
        d.updated_at
      );
    return getRef(Number(info.lastInsertRowid), vaultId);
  }

  function updateRef(id, patch = {}, vaultId) {
    const numId = Number(id);
    const existing = getRef(numId, vaultId);
    if (!existing) return null;
    const sets = [];
    const params = [];
    for (const field of UPDATABLE_FIELDS) {
      if (!(field in patch)) continue;
      let value = patch[field];
      if (JSON_FIELDS.includes(field)) {
        value = JSON.stringify(value === undefined ? (field === 'meta' ? {} : []) : value);
      } else if (field === 'favorite') {
        value = value ? 1 : 0;
      } else if (value === null || value === undefined) {
        value = '';
      }
      sets.push(`${field} = ?`);
      params.push(value);
    }
    if (!sets.length) return existing;
    sets.push('updated_at = ?');
    params.push(nowIso());
    params.push(numId);
    if (vaultId !== undefined && vaultId !== null) {
      params.push(String(vaultId));
      db.prepare(`UPDATE refs SET ${sets.join(', ')} WHERE id = ? AND vault_id = ?`).run(...params);
    } else {
      db.prepare(`UPDATE refs SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    }
    return getRef(numId, vaultId);
  }

  function deleteRef(id, vaultId) {
    const existing = getRef(id, vaultId);
    if (!existing) return null;
    if (vaultId !== undefined && vaultId !== null) {
      db.prepare('DELETE FROM refs WHERE id = ? AND vault_id = ?').run(Number(id), String(vaultId));
    } else {
      db.prepare('DELETE FROM refs WHERE id = ?').run(Number(id));
    }
    return existing;
  }

  function deleteAllRefs() {
    db.exec('DELETE FROM refs;');
  }

  function findByUrlOrYouTube(url, videoId, vaultId) {
    const scoped = vaultId !== undefined && vaultId !== null;
    if (url) {
      const row = scoped
        ? db
            .prepare('SELECT id FROM refs WHERE url = ? AND vault_id = ? ORDER BY id ASC LIMIT 1')
            .get(url, String(vaultId))
        : db.prepare('SELECT id FROM refs WHERE url = ? ORDER BY id ASC LIMIT 1').get(url);
      if (row) return getRef(row.id, vaultId);
    }
    if (videoId) {
      const rows = scoped
        ? db.prepare('SELECT id, url FROM refs WHERE vault_id = ? ORDER BY id ASC').all(String(vaultId))
        : db.prepare('SELECT id, url FROM refs ORDER BY id ASC').all();
      for (const row of rows) {
        if (parseYouTubeId(row.url) === videoId) return getRef(row.id, vaultId);
      }
    }
    return null;
  }

  function getMeta(key) {
    const row = db.prepare('SELECT value FROM app_meta WHERE key = ?').get(String(key));
    return row ? row.value : null;
  }

  function setMeta(key, value) {
    db.prepare(
      'INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ).run(String(key), String(value));
  }

  function transaction(fn) {
    db.exec('BEGIN');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
  }

  function countRefs(vaultId) {
    if (vaultId !== undefined && vaultId !== null) {
      return Number(db.prepare('SELECT COUNT(*) AS c FROM refs WHERE vault_id = ?').get(String(vaultId)).c);
    }
    return Number(db.prepare('SELECT COUNT(*) AS c FROM refs').get().c);
  }

  function listPendingRefs() {
    const rows = db
      .prepare("SELECT * FROM refs WHERE meta LIKE '%\"fetchStatus\":\"pending\"%' ORDER BY id ASC")
      .all();
    return rows.map((row) => ({ ref: mapRef(row), vaultId: row.vault_id || 'local' }));
  }

  function findMediaVault(filename) {
    const name = String(filename || '');
    if (!/^[A-Za-z0-9._-]+$/.test(name) || name.includes('..')) return null;
    const url = '/media/' + name;
    const like = '%' + url.replace(/[\\%_]/g, (m) => '\\' + m) + '%';
    const rows = db
      .prepare("SELECT vault_id, thumbnail, captures FROM refs WHERE thumbnail = ? OR captures LIKE ? ESCAPE '\\'")
      .all(url, like);
    for (const row of rows) {
      if (row.thumbnail === url) return row.vault_id || 'local';
      const caps = parseJson(row.captures, []);
      if (Array.isArray(caps) && caps.some((c) => c && (c.url === url || c.previewUrl === url))) {
        return row.vault_id || 'local';
      }
    }
    return null;
  }

  /* ------------------------------- Accounts ------------------------------ */

  function mapUser(row) {
    if (!row) return null;
    return {
      id: row.id,
      email: row.email || '',
      name: row.name || '',
      picture: row.picture || '',
      isAdmin: Boolean(row.is_admin),
      createdAt: row.created_at || '',
      lastLoginAt: row.last_login_at || '',
      revokedAt: row.revoked_at || '',
    };
  }

  function findUserByEmail(email) {
    const row = db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE').get(String(email || ''));
    return mapUser(row);
  }

  function findUserById(id) {
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(String(id || ''));
    return mapUser(row);
  }

  function createUser({ email, name = '', picture = '', isAdmin = false } = {}) {
    const id = 'usr_' + require('crypto').randomUUID().replace(/-/g, '').slice(0, 20);
    const now = nowIso();
    db.prepare(
      'INSERT INTO users (id, email, name, picture, is_admin, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(id, String(email || '').trim(), String(name || ''), String(picture || ''), isAdmin ? 1 : 0, now, now);
    return findUserById(id);
  }

  function touchUserLogin(id, { name, picture } = {}) {
    const existing = findUserById(id);
    if (!existing) return null;
    db.prepare('UPDATE users SET last_login_at = ?, name = ?, picture = ? WHERE id = ?').run(
      nowIso(),
      typeof name === 'string' && name ? name.slice(0, 120) : existing.name,
      typeof picture === 'string' && picture ? picture.slice(0, 500) : existing.picture,
      String(id)
    );
    return findUserById(id);
  }

  function setUserAdmin(id, flag) {
    db.prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(flag ? 1 : 0, String(id));
    return findUserById(id);
  }

  function listUsers() {
    return db.prepare('SELECT * FROM users ORDER BY created_at ASC').all().map(mapUser);
  }

  function revokeUser(id, at = nowIso()) {
    db.prepare('UPDATE users SET revoked_at = ? WHERE id = ?').run(String(at), String(id));
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(String(id));
    return findUserById(id);
  }

  /* ------------------------------- Invites ------------------------------- */

  function mapInvite(row) {
    if (!row) return null;
    return {
      id: row.id,
      email: row.email || '',
      createdBy: row.created_by || '',
      createdAt: row.created_at || '',
      expiresAt: row.expires_at || '',
      usedAt: row.used_at || '',
      usedBy: row.used_by || '',
      revokedAt: row.revoked_at || '',
    };
  }

  function createInvite({ email, tokenHash = '', createdBy = '', ttlMs = 24 * 60 * 60 * 1000 } = {}) {
    const id = 'inv_' + require('crypto').randomUUID().replace(/-/g, '').slice(0, 16);
    const now = Date.now();
    const createdAt = new Date(now).toISOString();
    const expiresAt = new Date(now + Math.max(1000, Number(ttlMs) || 0)).toISOString();
    db.prepare(
      'INSERT INTO invites (id, email, token_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(id, String(email || '').trim().toLowerCase(), String(tokenHash || ''), String(createdBy || ''), createdAt, expiresAt);
    return mapInvite(db.prepare('SELECT * FROM invites WHERE id = ?').get(id));
  }

  function getInvite(id) {
    return mapInvite(db.prepare('SELECT * FROM invites WHERE id = ?').get(String(id || '')));
  }

  function listInvites() {
    return db.prepare('SELECT * FROM invites ORDER BY created_at DESC').all().map(mapInvite);
  }

  function revokeInvite(id) {
    db.prepare('UPDATE invites SET revoked_at = ? WHERE id = ? AND used_at = \'\' AND revoked_at = \'\'').run(
      nowIso(),
      String(id || '')
    );
    return getInvite(id);
  }

  function findValidInviteForEmail(email, tokenHash) {
    const now = nowIso();
    const normalized = String(email || '').trim().toLowerCase();
    if (tokenHash) {
      const row = db
        .prepare(
          "SELECT * FROM invites WHERE token_hash = ? AND email = ? COLLATE NOCASE AND used_at = '' AND revoked_at = '' AND expires_at > ? ORDER BY created_at DESC LIMIT 1"
        )
        .get(String(tokenHash), normalized, now);
      if (row) return mapInvite(row);
      // 토큰이 주어졌는데 일치하지 않으면 이메일만으로 허용하지 않는다.
      return null;
    }
    const row = db
      .prepare(
        "SELECT * FROM invites WHERE email = ? COLLATE NOCASE AND used_at = '' AND revoked_at = '' AND expires_at > ? ORDER BY created_at DESC LIMIT 1"
      )
      .get(normalized, now);
    return mapInvite(row);
  }

  function consumeInvite(id, userId) {
    db.prepare('UPDATE invites SET used_at = ?, used_by = ? WHERE id = ?').run(nowIso(), String(userId || ''), String(id || ''));
    return getInvite(id);
  }

  /* ------------------------------- Sessions ------------------------------ */

  function createSession({ idHash, userId, ttlMs = 14 * 24 * 60 * 60 * 1000 } = {}) {
    const now = Date.now();
    const createdAt = new Date(now).toISOString();
    const expiresAt = new Date(now + Math.max(1000, Number(ttlMs) || 0)).toISOString();
    db.prepare('INSERT INTO sessions (id_hash, user_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)').run(
      String(idHash),
      String(userId),
      createdAt,
      expiresAt,
      createdAt
    );
    return { idHash: String(idHash), userId: String(userId), createdAt, expiresAt };
  }

  function getSession(idHash) {
    const row = db.prepare('SELECT * FROM sessions WHERE id_hash = ?').get(String(idHash || ''));
    if (!row) return null;
    return {
      idHash: row.id_hash,
      userId: row.user_id,
      createdAt: row.created_at || '',
      expiresAt: row.expires_at || '',
      lastSeenAt: row.last_seen_at || '',
    };
  }

  function touchSession(idHash, at = nowIso()) {
    db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id_hash = ?').run(String(at), String(idHash));
  }

  function deleteSession(idHash) {
    db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(String(idHash || ''));
  }

  function deleteSessionsForUser(userId) {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(String(userId || ''));
  }

  function pruneSessions(at = nowIso()) {
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(String(at));
  }

  /* ------------------------------ Revisions ------------------------------ */

  const REVISION_FIELDS = [
    'axes',
    'keywords',
    'why',
    'prompt_directive',
    'report',
    'analysis_mode',
    'analysis_model',
    'analyzed_at',
  ];

  function pickRevisionFields(ref) {
    const fields = {};
    for (const key of REVISION_FIELDS) {
      if (key === 'axes') fields.axes = Array.isArray(ref.axes) ? [...ref.axes] : [];
      else fields[key] = ref[key] || '';
    }
    return fields;
  }

  function mapRevision(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      refId: Number(row.ref_id),
      createdAt: row.created_at || '',
      source: row.source || '',
      label: row.label || '',
      model: row.model || '',
      fields: parseJson(row.fields, {}),
    };
  }

  function addRevision(refId, options = {}, vaultId) {
    const numId = Number(refId);
    const existing = getRef(numId, vaultId);
    if (!existing) return null;
    const fields =
      options.fields && typeof options.fields === 'object' ? options.fields : pickRevisionFields(existing);
    const info = db
      .prepare(
        'INSERT INTO ref_revisions (ref_id, created_at, source, label, model, fields) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(
        numId,
        nowIso(),
        typeof options.source === 'string' ? options.source : '',
        typeof options.label === 'string' ? options.label : '',
        typeof options.model === 'string' ? options.model : '',
        JSON.stringify(fields)
      );
    const newId = Number(info.lastInsertRowid);
    try {
      db.prepare(
        'DELETE FROM ref_revisions WHERE ref_id = ? AND id NOT IN (SELECT id FROM ref_revisions WHERE ref_id = ? ORDER BY id DESC LIMIT 12)'
      ).run(numId, numId);
    } catch {
      // ignore pruning errors
    }
    const row = db.prepare('SELECT * FROM ref_revisions WHERE id = ?').get(newId);
    return mapRevision(row);
  }

  function listRevisions(refId, limit = 12) {
    const numId = Number(refId);
    const lim = Math.max(1, Math.min(50, Number(limit) || 12));
    const rows = db
      .prepare('SELECT * FROM ref_revisions WHERE ref_id = ? ORDER BY id DESC LIMIT ?')
      .all(numId, lim);
    return rows.map(mapRevision);
  }

  function getRevision(refId, revId) {
    const row = db
      .prepare('SELECT * FROM ref_revisions WHERE ref_id = ? AND id = ?')
      .get(Number(refId), Number(revId));
    return mapRevision(row);
  }

  function close() {
    try {
      db.close();
    } catch {
      // ignore
    }
  }

  return {
    db,
    dbPath,
    mediaDir,
    getRef,
    listRefs,
    listAllRefs,
    createRef,
    updateRef,
    deleteRef,
    deleteAllRefs,
    findByUrlOrYouTube,
    getMeta,
    setMeta,
    getFacets,
    transaction,
    countRefs,
    listPendingRefs,
    findMediaVault,
    pickRevisionFields,
    addRevision,
    listRevisions,
    getRevision,
    // accounts / invites / sessions
    findUserByEmail,
    findUserById,
    createUser,
    touchUserLogin,
    setUserAdmin,
    listUsers,
    revokeUser,
    createInvite,
    getInvite,
    listInvites,
    revokeInvite,
    findValidInviteForEmail,
    consumeInvite,
    createSession,
    getSession,
    touchSession,
    deleteSession,
    deleteSessionsForUser,
    pruneSessions,
    close,
  };
}

module.exports = {
  createDatabase,
  nowIso,
  SCHEMA_VERSION,
  REVISION_FIELDS: ['axes', 'keywords', 'why', 'prompt_directive', 'report', 'analysis_mode', 'analysis_model', 'analyzed_at'],
};
