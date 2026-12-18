'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { SOURCE_KEYS, parseYouTubeId } = require('./sources');
const { AXES } = require('./prompt');

const JSON_FIELDS = ['captures', 'axes', 'tags', 'meta'];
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
  db.exec(`
    CREATE TABLE IF NOT EXISTS refs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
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
    CREATE INDEX IF NOT EXISTS idx_refs_created ON refs(created_at);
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
    CREATE INDEX IF NOT EXISTS idx_ref_revisions_ref ON ref_revisions(ref_id, id DESC);
  `);

  const baseSelect =
    'SELECT r.*, (SELECT COUNT(*) FROM refs r2 WHERE r2.id <= r.id) AS no FROM refs r';

  function getRef(id) {
    const numId = Number(id);
    if (!Number.isInteger(numId) || numId <= 0) return null;
    const row = db.prepare(baseSelect + ' WHERE r.id = ?').get(numId);
    return mapRef(row);
  }

  function getFacets() {
    const sources = Object.fromEntries(SOURCE_KEYS.map((k) => [k, 0]));
    const axes = Object.fromEntries(AXES.map((a) => [a.key, 0]));
    let total = 0;
    let favorites = 0;
    let analyzed = 0;
    const rows = db.prepare('SELECT source, axes, favorite, report FROM refs').all();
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

  function listRefs(filters = {}) {
    const where = [];
    const params = [];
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
    return { items: rows.map(mapRef), facets: getFacets() };
  }

  function listAllRefs() {
    return db.prepare(baseSelect + ' ORDER BY r.id ASC').all().map(mapRef);
  }

  function normalizeInsertData(data = {}) {
    const now = nowIso();
    return {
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

  function createRef(data = {}) {
    const d = normalizeInsertData(data);
    const info = db
      .prepare(
        `INSERT INTO refs (
          source, url, title, thumbnail, captures, axes, keywords, why, prompt_directive,
          report, memo, tags, favorite, analysis_mode, analysis_model, analyzed_at, meta,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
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
    return getRef(Number(info.lastInsertRowid));
  }

  function updateRef(id, patch = {}) {
    const numId = Number(id);
    const existing = getRef(numId);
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
    db.prepare(`UPDATE refs SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    return getRef(numId);
  }

  function deleteRef(id) {
    const existing = getRef(id);
    if (!existing) return null;
    db.prepare('DELETE FROM refs WHERE id = ?').run(Number(id));
    return existing;
  }

  function deleteAllRefs() {
    db.exec('DELETE FROM refs;');
  }

  function findByUrlOrYouTube(url, videoId) {
    if (url) {
      const row = db.prepare('SELECT id FROM refs WHERE url = ? ORDER BY id ASC LIMIT 1').get(url);
      if (row) return getRef(row.id);
    }
    if (videoId) {
      const rows = db.prepare('SELECT id, url FROM refs ORDER BY id ASC').all();
      for (const row of rows) {
        if (parseYouTubeId(row.url) === videoId) return getRef(row.id);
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

  function countRefs() {
    return Number(db.prepare('SELECT COUNT(*) AS c FROM refs').get().c);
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

  function addRevision(refId, options = {}) {
    const numId = Number(refId);
    const existing = getRef(numId);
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
    pickRevisionFields,
    addRevision,
    listRevisions,
    getRevision,
    close,
  };
}

module.exports = { createDatabase, nowIso, REVISION_FIELDS: ['axes', 'keywords', 'why', 'prompt_directive', 'report', 'analysis_mode', 'analysis_model', 'analyzed_at'] };
