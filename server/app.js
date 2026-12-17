'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const express = require('express');
const multer = require('multer');

const pkg = require('../package.json');
const { createConfigStore } = require('./config');
const { createDatabase } = require('./db');
const { seedIfNeeded } = require('./seed');
const {
  SOURCE_KEYS,
  sourceLabel,
  normalizeUrl,
  detectSource,
  parseYouTubeId,
} = require('./sources');
const { AXES, AXIS_MAP, buildManualPrompt } = require('./prompt');
const { parseAnalysisText } = require('./parser');
const { enrichReference, BLOCKED_MESSAGE } = require('./metadata');
const {
  uploadKind,
  extOf,
  isLocalMediaUrl,
  removeMediaFiles,
  getMediaStats,
} = require('./media');
const { runAnalysis, testConnection, LLMError } = require('./llm');
const { createOAuthManager } = require('./oauth');
const {
  buildXlsx,
  toCsv,
  toTsv,
  buildBackupZip,
  restoreBackupZip,
  stampForFile,
} = require('./exporter');

const ROOT_DIR = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

function httpError(status, message, code = 'ERROR') {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isAllowedMediaUrl(value) {
  if (typeof value !== 'string') return false;
  if (value === '') return true;
  if (/^\/media\/[A-Za-z0-9._-]+$/.test(value)) return true;
  if (/^https?:\/\//i.test(value)) {
    try {
      const u = new URL(value);
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
      return false;
    }
  }
  return false;
}

function fixOriginalName(name) {
  const raw = String(name || '').trim();
  if (!raw) return '';
  if (/[\uAC00-\uD7A3\u3130-\u318F]/.test(raw)) return raw.slice(0, 200);
  try {
    const decoded = Buffer.from(raw, 'latin1').toString('utf8');
    if (decoded && !decoded.includes('\uFFFD') && decoded !== raw) return decoded.slice(0, 200);
  } catch {
    // ignore
  }
  return raw.slice(0, 200);
}

function createApp(options = {}) {
  const dataDir = path.resolve(options.dataDir || process.env.REFPOD_DATA_DIR || path.join(ROOT_DIR, 'data'));
  fs.mkdirSync(dataDir, { recursive: true });
  const mediaDir = path.join(dataDir, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });

  const configStore = createConfigStore(dataDir);
  const oauthManager = createOAuthManager({ configStore, ...(options.oauthOptions || {}) });
  const db = createDatabase(dataDir);
  if (!options.skipSeed) seedIfNeeded(db, mediaDir);

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '4mb' }));

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  const startedAt = new Date().toISOString();

  function pruneUnusedMedia(candidates) {
    const list = (candidates || []).filter((u) => isLocalMediaUrl(u));
    if (!list.length) return;
    const used = new Set();
    for (const ref of db.listAllRefs()) {
      if (ref.thumbnail) used.add(ref.thumbnail);
      for (const c of ref.captures || []) if (c && c.url) used.add(c.url);
    }
    const toDelete = [...new Set(list)].filter((u) => !used.has(u));
    if (toDelete.length) removeMediaFiles(toDelete, mediaDir);
  }

  function getRefOr404(id) {
    const ref = db.getRef(id);
    if (!ref) throw httpError(404, '레퍼런스를 찾을 수 없어요. 이미 삭제되었을 수 있어요.', 'NOT_FOUND');
    return ref;
  }

  /* ------------------------------- Health ------------------------------- */

  app.get('/api/health', (req, res) => {
    const facets = db.getFacets();
    const media = getMediaStats(mediaDir);
    const pub = configStore.getPublic();
    const active = pub.providers[pub.provider];
    res.json({
      ok: true,
      name: 'RefPod',
      version: pkg.version,
      dataDir,
      mediaDir,
      startedAt,
      mode: pub.mode,
      apiConfigured: Boolean(active && active.configured),
      counts: {
        references: facets.total,
        favorites: facets.favorites,
        analyzed: facets.analyzed,
        mediaFiles: media.files,
        mediaBytes: media.bytes,
      },
    });
  });

  /* ----------------------------- References ----------------------------- */

  app.get('/api/references', (req, res) => {
    const result = db.listRefs({
      search: req.query.search || '',
      source: req.query.source || 'all',
      axis: req.query.axis || 'all',
      favorite: req.query.favorite,
      sort: req.query.sort || 'newest',
    });
    res.json(result);
  });

  app.get('/api/references/:id', (req, res) => {
    const ref = getRefOr404(req.params.id);
    res.json({ reference: ref });
  });

  app.post('/api/references', async (req, res) => {
    const body = isPlainObject(req.body) ? req.body : {};
    const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
    const url = rawUrl ? normalizeUrl(rawUrl) : '';
    let source = SOURCE_KEYS.includes(body.source) ? body.source : url ? detectSource(url) : 'local';
    if (!url && !SOURCE_KEYS.includes(body.source)) source = 'local';
    const ytId = url ? parseYouTubeId(url) : null;

    if (url) {
      const duplicate = db.findByUrlOrYouTube(url, ytId);
      if (duplicate) {
        return res.json({
          reference: duplicate,
          duplicate: true,
          notice: { type: 'info', message: '이미 수집한 레퍼런스예요. 기존 항목을 열었어요.' },
        });
      }
    }

    let ref = db.createRef({
      source,
      url,
      title: '',
      thumbnail: '',
      meta: {},
    });
    let notice = null;

    if (url) {
      try {
        const enrich = await enrichReference(ref, { mediaDir, overwrite: false });
        if (enrich.updates && Object.keys(enrich.updates).length) {
          ref = db.updateRef(ref.id, enrich.updates);
        }
        notice = enrich.notice || null;
      } catch {
        ref = db.updateRef(ref.id, {
          title: ref.title || (url ? new URL(url).hostname.replace(/^www\./, '') : ''),
          meta: {
            ...ref.meta,
            fetchStatus: 'blocked',
            fetchMessage: BLOCKED_MESSAGE,
            fetchedAt: new Date().toISOString(),
          },
        });
        notice = { type: 'warning', message: BLOCKED_MESSAGE };
      }
    }

    res.status(201).json({ reference: ref, duplicate: false, notice });
  });

  app.post('/api/references/:id/refetch', async (req, res) => {
    const ref = getRefOr404(req.params.id);
    if (!ref.url) {
      return res.json({
        reference: ref,
        notice: { type: 'info', message: 'URL이 없어 새로 불러올 정보가 없어요. URL을 입력한 뒤 다시 시도해 주세요.' },
      });
    }
    if (ref.source === 'local') {
      return res.json({
        reference: ref,
        notice: { type: 'info', message: 'Local File 레퍼런스는 새로 불러올 페이지 정보가 없어요.' },
      });
    }
    const oldThumb = ref.thumbnail;
    const enrich = await enrichReference(ref, { mediaDir, overwrite: true });
    const updated = db.updateRef(ref.id, enrich.updates || {});
    if (oldThumb && oldThumb !== updated.thumbnail) pruneUnusedMedia([oldThumb]);
    res.json({
      reference: updated,
      notice: enrich.notice || { type: 'success', message: '레퍼런스 정보를 새로 불러왔어요.' },
    });
  });

  app.patch('/api/references/:id', (req, res) => {
    const ref = getRefOr404(req.params.id);
    const body = isPlainObject(req.body) ? req.body : {};
    const patch = {};

    if ('source' in body) {
      if (!SOURCE_KEYS.includes(body.source)) throw httpError(400, '지원하지 않는 출처예요.', 'VALIDATION_ERROR');
      patch.source = body.source;
    }
    if ('url' in body) {
      const raw = typeof body.url === 'string' ? body.url.trim() : '';
      if (raw.length > 2000) throw httpError(400, 'URL이 너무 길어요.', 'VALIDATION_ERROR');
      patch.url = raw ? normalizeUrl(raw) : '';
    }
    if ('title' in body) {
      if (typeof body.title !== 'string') throw httpError(400, '제목은 문자열이어야 해요.', 'VALIDATION_ERROR');
      patch.title = body.title.trim().slice(0, 300);
    }
    if ('thumbnail' in body) {
      if (!isAllowedMediaUrl(body.thumbnail)) throw httpError(400, '썸네일 주소 형식이 올바르지 않아요.', 'VALIDATION_ERROR');
      patch.thumbnail = body.thumbnail || '';
    }
    if ('captures' in body) {
      if (!Array.isArray(body.captures)) throw httpError(400, '캡처 목록은 배열이어야 해요.', 'VALIDATION_ERROR');
      if (body.captures.length > 40) throw httpError(400, '캡처는 최대 40개까지 저장할 수 있어요.', 'VALIDATION_ERROR');
      patch.captures = body.captures.map((c) => {
        if (!c || typeof c !== 'object') throw httpError(400, '캡처 항목 형식이 올바르지 않아요.', 'VALIDATION_ERROR');
        if (!isAllowedMediaUrl(c.url) || !c.url) throw httpError(400, '캡처 주소 형식이 올바르지 않아요.', 'VALIDATION_ERROR');
        return {
          id: typeof c.id === 'string' && c.id ? c.id : 'cap_' + crypto.randomUUID().slice(0, 10),
          url: c.url,
          type: c.type === 'video' ? 'video' : 'image',
          name: typeof c.name === 'string' ? c.name.slice(0, 300) : '',
          addedAt: typeof c.addedAt === 'string' ? c.addedAt : new Date().toISOString(),
        };
      });
    }
    if ('axes' in body) {
      if (!Array.isArray(body.axes)) throw httpError(400, '축은 배열이어야 해요.', 'VALIDATION_ERROR');
      const keys = [];
      for (const raw of body.axes) {
        if (!AXIS_MAP[raw]) throw httpError(400, '지원하지 않는 축이에요.', 'VALIDATION_ERROR');
        if (!keys.includes(raw)) keys.push(raw);
      }
      if (keys.length > 2) throw httpError(400, '대표 축은 최대 2개까지 선택할 수 있어요.', 'VALIDATION_ERROR');
      patch.axes = keys;
    }
    const stringFields = [
      ['keywords', 300],
      ['why', 600],
      ['prompt_directive', 2000],
      ['report', 150000],
      ['memo', 12000],
      ['analysis_model', 240],
      ['analyzed_at', 80],
    ];
    for (const [field, max] of stringFields) {
      if (field in body) {
        if (typeof body[field] !== 'string') throw httpError(400, `${field} 값은 문자열이어야 해요.`, 'VALIDATION_ERROR');
        if (body[field].length > max) throw httpError(400, `입력 길이가 너무 길어요. (${field})`, 'VALIDATION_ERROR');
        patch[field] = field === 'report' || field === 'memo' ? body[field].trim() : body[field].trim();
      }
    }
    if ('tags' in body) {
      if (!Array.isArray(body.tags)) throw httpError(400, '태그는 배열이어야 해요.', 'VALIDATION_ERROR');
      const tags = [];
      for (const t of body.tags) {
        if (typeof t !== 'string') continue;
        const tag = t.replace(/^#+/, '').trim().slice(0, 40);
        if (tag && !tags.includes(tag)) tags.push(tag);
        if (tags.length >= 24) break;
      }
      patch.tags = tags;
    }
    if ('favorite' in body) {
      patch.favorite = Boolean(body.favorite);
    }
    if ('analysis_mode' in body) {
      if (!['', 'ai', 'manual', 'seed'].includes(body.analysis_mode)) {
        throw httpError(400, '분석 방식 값이 올바르지 않아요.', 'VALIDATION_ERROR');
      }
      patch.analysis_mode = body.analysis_mode;
    }
    if ('meta' in body) {
      if (!isPlainObject(body.meta)) throw httpError(400, 'meta는 객체여야 해요.', 'VALIDATION_ERROR');
      patch.meta = { ...ref.meta, ...body.meta };
    }
    if ('thumbnail' in patch && patch.thumbnail !== ref.thumbnail) {
      patch.meta = { ...(patch.meta || ref.meta), thumbnailAuto: false };
    }

    if (!Object.keys(patch).length) {
      throw httpError(400, '수정할 필드가 없어요.', 'VALIDATION_ERROR');
    }

    const updated = db.updateRef(ref.id, patch);
    const oldUrls = [ref.thumbnail, ...(ref.captures || []).map((c) => c.url)];
    pruneUnusedMedia(oldUrls);
    res.json({ reference: updated });
  });

  app.delete('/api/references/:id', (req, res) => {
    const ref = getRefOr404(req.params.id);
    const deleted = db.deleteRef(ref.id);
    pruneUnusedMedia([ref.thumbnail, ...(ref.captures || []).map((c) => c.url)]);
    res.json({ ok: true, deletedId: deleted.id });
  });

  /* ------------------------------- Media -------------------------------- */

  const mediaStorage = multer.diskStorage({
    destination(req, file, cb) {
      try {
        fs.mkdirSync(mediaDir, { recursive: true });
        cb(null, mediaDir);
      } catch (err) {
        cb(err);
      }
    },
    filename(req, file, cb) {
      const kind = uploadKind(file.originalname, file.mimetype);
      const ext = extOf(file.originalname);
      const allowed = kind === 'video' ? ['.mp4', '.mov', '.webm', '.m4v'] : ['.png', '.jpg', '.jpeg', '.webp', '.gif'];
      const safeExt = allowed.includes(ext) ? ext : kind === 'video' ? '.mp4' : '.png';
      cb(null, `${Date.now()}_${crypto.randomUUID().slice(0, 8)}${safeExt}`);
    },
  });

  const mediaUpload = multer({
    storage: mediaStorage,
    limits: { fileSize: 400 * 1024 * 1024, files: 12 },
    fileFilter(req, file, cb) {
      if (!uploadKind(file.originalname, file.mimetype)) {
        const err = new Error(
          '지원하지 않는 파일 형식이에요. 이미지는 PNG·JPG·WEBP·GIF, 영상은 MP4·MOV·WEBM만 추가할 수 있어요.'
        );
        err.code = 'INVALID_FILE_TYPE';
        err.status = 400;
        return cb(err);
      }
      cb(null, true);
    },
  });

  app.post(
    '/api/references/:id/media',
    (req, res, next) => {
      try {
        req.refpodRef = getRefOr404(req.params.id);
        next();
      } catch (err) {
        next(err);
      }
    },
    mediaUpload.array('files', 12),
    (req, res, next) => {
      try {
        const ref = req.refpodRef;
        const files = Array.isArray(req.files) ? req.files : [];
        if (!files.length) throw httpError(400, '추가할 파일이 없어요.', 'VALIDATION_ERROR');

        const captures = [...(ref.captures || [])];
        const added = [];
        const meta = { ...(ref.meta || {}) };
        let thumbnail = ref.thumbnail || '';
        let autoThumb = !thumbnail || meta.thumbnailAuto === true;
        let thumbnailSet = false;
        const now = new Date().toISOString();

        for (const file of files) {
          const kind = uploadKind(file.originalname, file.mimetype);
          if (!kind) continue;
          const url = '/media/' + file.filename;
          const capture = {
            id: 'cap_' + crypto.randomUUID().slice(0, 10),
            url,
            type: kind,
            name: fixOriginalName(file.originalname) || file.filename,
            addedAt: now,
          };
          captures.push(capture);
          added.push(capture);
          if (kind === 'image' && autoThumb) {
            thumbnail = url;
            autoThumb = false;
            meta.thumbnailAuto = false;
            thumbnailSet = true;
          }
        }
        if (!added.length) throw httpError(400, '추가할 수 있는 파일이 없어요.', 'VALIDATION_ERROR');

        const updated = db.updateRef(ref.id, { captures, thumbnail, meta });
        res.locals.filesCommitted = true;
        if (thumbnailSet && ref.thumbnail && ref.thumbnail !== thumbnail) pruneUnusedMedia([ref.thumbnail]);
        res.status(201).json({ reference: updated, added, thumbnailSet });
      } catch (err) {
        next(err);
      }
    }
  );

  app.delete('/api/references/:id/captures/:captureId', (req, res) => {
    const ref = getRefOr404(req.params.id);
    const captures = ref.captures || [];
    const target = captures.find((c) => c.id === req.params.captureId);
    if (!target) throw httpError(404, '캡처를 찾을 수 없어요.', 'NOT_FOUND');
    const remaining = captures.filter((c) => c.id !== req.params.captureId);
    let thumbnail = ref.thumbnail;
    const meta = { ...(ref.meta || {}) };
    if (thumbnail === target.url) {
      const nextImage = remaining.find((c) => c.type === 'image');
      thumbnail = nextImage ? nextImage.url : '';
      meta.thumbnailAuto = false;
    }
    const updated = db.updateRef(ref.id, { captures: remaining, thumbnail, meta });
    pruneUnusedMedia([target.url, ref.thumbnail]);
    res.json({ reference: updated, removed: target.id });
  });

  /* --------------------------- Prompt & Analysis ------------------------ */

  app.get('/api/references/:id/prompt', (req, res) => {
    const ref = getRefOr404(req.params.id);
    const images = [];
    if (ref.thumbnail) images.push({ url: ref.thumbnail, label: '대표 썸네일', type: 'image' });
    for (const c of ref.captures || []) {
      if (c.type === 'image') images.push({ url: c.url, label: c.name || '캡처', type: 'image' });
    }
    res.json({ prompt: buildManualPrompt(ref), images });
  });

  app.post('/api/tools/parse-analysis', (req, res) => {
    const body = isPlainObject(req.body) ? req.body : {};
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text) throw httpError(400, '붙여넣은 분석 결과가 비어 있어요.', 'VALIDATION_ERROR');
    if (text.length > 200000) throw httpError(400, '분석 결과가 너무 길어요. (최대 20만 자)', 'VALIDATION_ERROR');
    const parsed = parseAnalysisText(text);
    if (!parsed.report) throw httpError(400, '분석 내용을 해석하지 못했어요.', 'PARSE_ERROR');
    res.json(parsed);
  });

  app.post('/api/references/:id/analyze', async (req, res) => {
    const ref = getRefOr404(req.params.id);
    const result = await runAnalysis({ ref, configStore, mediaDir, oauthManager });
    const updated = db.updateRef(ref.id, result.fields);
    res.json({
      reference: updated,
      meta: {
        provider: result.provider,
        model: result.model,
        imageCount: result.imageCount,
        fallback: result.fallback,
      },
    });
  });

  /* ------------------------------ Settings ------------------------------ */

  app.get('/api/settings', (req, res) => {
    res.json(configStore.getPublic());
  });

  app.put('/api/settings', (req, res) => {
    const updated = configStore.update(isPlainObject(req.body) ? req.body : {});
    res.json(updated);
  });

  app.post('/api/settings/test', async (req, res) => {
    const body = isPlainObject(req.body) ? req.body : {};
    const raw = configStore.getRaw();
    const provider = typeof body.provider === 'string' ? body.provider : raw.provider;
    const result = await testConnection(
      configStore,
      provider,
      {
        apiKey: typeof body.apiKey === 'string' ? body.apiKey : '',
        model: typeof body.model === 'string' ? body.model : '',
        baseUrl: body.baseUrl !== undefined ? body.baseUrl : undefined,
        oauthBaseUrl: body.oauthBaseUrl !== undefined ? body.oauthBaseUrl : undefined,
        authType: body.authType === 'apiKey' || body.authType === 'oauth' ? body.authType : undefined,
      },
      oauthManager
    );
    res.json(result);
  });

  /* ------------------------------- OAuth -------------------------------- */

  app.get('/api/oauth/status', async (req, res) => {
    res.json(await oauthManager.getStatus());
  });

  app.post('/api/oauth/:provider/login/start', async (req, res) => {
    const result = await oauthManager.startLogin(req.params.provider);
    res.json(result);
  });

  app.get('/api/oauth/:provider/login/:flowId', async (req, res) => {
    const result = await oauthManager.pollLogin(req.params.provider, req.params.flowId);
    res.json(result);
  });

  app.post('/api/oauth/:provider/login/:flowId/cancel', (req, res) => {
    res.json(oauthManager.cancelLogin(req.params.provider, req.params.flowId));
  });

  app.post('/api/oauth/:provider/import-cli', (req, res) => {
    const result = oauthManager.importCli(req.params.provider);
    res.json({ ok: true, ...result, settings: configStore.getPublic() });
  });

  app.post('/api/oauth/:provider/logout', (req, res) => {
    const result = oauthManager.logout(req.params.provider);
    res.json({ ok: true, ...result, settings: configStore.getPublic() });
  });

  /* --------------------------- Export & Backup -------------------------- */

  function setDownloadHeaders(res, asciiName, utf8Name, contentType) {
    res.setHeader('Content-Type', contentType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(utf8Name)}`
    );
  }

  app.get('/api/export/xlsx', async (req, res) => {
    const refs = db.listAllRefs();
    const buffer = await buildXlsx(refs, { mediaDir });
    const stamp = stampForFile();
    setDownloadHeaders(
      res,
      `RefPod_reference_sheet_${stamp}.xlsx`,
      `RefPod_레퍼런스_시트_${stamp}.xlsx`,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.send(buffer);
  });

  app.get('/api/export/csv', (req, res) => {
    const refs = db.listAllRefs();
    const csv = toCsv(refs);
    const stamp = stampForFile();
    setDownloadHeaders(
      res,
      `RefPod_reference_sheet_${stamp}.csv`,
      `RefPod_레퍼런스_시트_${stamp}.csv`,
      'text/csv; charset=utf-8'
    );
    res.send(Buffer.from(csv, 'utf8'));
  });

  app.get('/api/export/tsv', (req, res) => {
    const refs = db.listAllRefs();
    res.setHeader('Content-Type', 'text/tab-separated-values; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(toTsv(refs));
  });

  app.get('/api/backup', (req, res) => {
    const { buffer } = buildBackupZip({ db, configStore, mediaDir });
    const stamp = stampForFile();
    setDownloadHeaders(
      res,
      `RefPod_backup_${stamp}.zip`,
      `RefPod_백업_${stamp}.zip`,
      'application/zip'
    );
    res.send(buffer);
  });

  const restoreUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 512 * 1024 * 1024, files: 1 },
  });

  app.post('/api/restore', restoreUpload.single('file'), (req, res) => {
    if (!req.file) throw httpError(400, '복원할 ZIP 백업 파일을 선택해 주세요.', 'VALIDATION_ERROR');
    const mode = req.query.mode === 'replace' ? 'replace' : 'merge';
    const result = restoreBackupZip(req.file.buffer, { db, mediaDir, mode });
    res.json({ ok: true, ...result });
  });

  app.post('/api/system/open-folder', (req, res) => {
    try {
      let cmd;
      let args;
      if (process.platform === 'win32') {
        cmd = 'explorer.exe';
        args = [dataDir];
      } else if (process.platform === 'darwin') {
        cmd = 'open';
        args = [dataDir];
      } else {
        cmd = 'xdg-open';
        args = [dataDir];
      }
      const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
      child.on('error', () => {});
      child.unref();
      res.json({ ok: true, dataDir });
    } catch {
      res.json({ ok: false, dataDir });
    }
  });

  /* ------------------------------- Static ------------------------------- */

  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'API 경로를 찾을 수 없어요.', code: 'NOT_FOUND' });
  });

  app.use(
    '/media',
    express.static(mediaDir, {
      fallthrough: true,
      maxAge: '1h',
      setHeaders(res) {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Accept-Ranges', 'bytes');
      },
    })
  );

  app.use(express.static(PUBLIC_DIR, { index: 'index.html', maxAge: 0, etag: true }));

  /* --------------------------- Error Handling --------------------------- */

  app.use((req, res) => {
    res.status(404).type('text/plain; charset=utf-8').send('404 · 페이지를 찾을 수 없어요.');
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);

    if (Array.isArray(req.files) && req.files.length && !res.locals.filesCommitted) {
      for (const file of req.files) {
        if (file && file.path && file.path.startsWith(path.resolve(mediaDir) + path.sep)) {
          try {
            fs.unlinkSync(file.path);
          } catch {
            // ignore
          }
        }
      }
    }

    let status = err.status || err.statusCode || 500;
    let code = err.code || 'ERROR';
    let message = err.message || '서버 오류가 발생했어요.';

    if (err instanceof multer.MulterError) {
      status = 400;
      code = err.code;
      if (err.code === 'LIMIT_FILE_SIZE') {
        message = '파일 크기가 허용 한도(영상 400MB, 백업 512MB)를 초과했어요.';
      } else if (err.code === 'LIMIT_FILE_COUNT') {
        message = '한 번에 추가할 수 있는 파일 개수를 초과했어요. (최대 12개)';
      } else {
        message = '파일 업로드 중 문제가 발생했어요: ' + err.message;
      }
    } else if (err.type === 'entity.too.large') {
      status = 413;
      code = 'PAYLOAD_TOO_LARGE';
      message = '요청 데이터가 너무 커요.';
    } else if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
      status = 400;
      code = 'INVALID_JSON';
      message = 'JSON 요청 형식이 올바르지 않아요.';
    } else if (err.code === 'INVALID_URL' || err.code === 'VALIDATION_ERROR' || err.code === 'INVALID_FILE_TYPE') {
      status = 400;
    }

    if (status >= 500 && !(err instanceof LLMError) && !err.code) {
      console.error('[RefPod] 서버 오류:', err);
    }

    const payload = { error: message, code };
    if (err instanceof LLMError && err.detail) payload.detail = err.detail;
    res.status(status).json(payload);
  });

  return {
    app,
    db,
    configStore,
    oauthManager,
    dataDir,
    mediaDir,
    close() {
      try {
        oauthManager.dispose();
      } catch {
        // ignore
      }
      db.close();
    },
  };
}

module.exports = { createApp, ROOT_DIR, PUBLIC_DIR };
