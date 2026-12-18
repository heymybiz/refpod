'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { isServerMode } = require('./settings');
const { safeFetch } = require('./ssrf');

const IMAGE_EXT_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const VIDEO_EXT_MIME = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.m4v': 'video/mp4',
};

const MIME_EXT = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Accept-Language': 'ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7',
};

function extOf(filename) {
  return path.extname(String(filename || '')).toLowerCase();
}

function mimeFromExt(ext) {
  const e = String(ext || '').toLowerCase();
  return IMAGE_EXT_MIME[e] || VIDEO_EXT_MIME[e] || 'application/octet-stream';
}

function uploadKind(filename, mimetype) {
  const ext = extOf(filename);
  if (IMAGE_EXT_MIME[ext]) return 'image';
  if (VIDEO_EXT_MIME[ext]) return 'video';
  // 확장자가 없더라도 명확한 MIME이면 허용하지 않음 (안전한 확장자만 저장)
  void mimetype;
  return null;
}

function isLocalMediaUrl(url) {
  return typeof url === 'string' && url.startsWith('/media/');
}

function mediaUrlToFilePath(url, mediaDir) {
  if (!isLocalMediaUrl(url)) return null;
  const name = url.slice('/media/'.length);
  if (!name || !/^[A-Za-z0-9._-]+$/.test(name) || name.includes('..')) return null;
  const resolved = path.resolve(mediaDir, name);
  const root = path.resolve(mediaDir) + path.sep;
  if (!resolved.startsWith(root)) return null;
  return resolved;
}

function removeMediaFiles(urls, mediaDir) {
  const seen = new Set();
  let removed = 0;
  for (const url of urls || []) {
    if (!isLocalMediaUrl(url)) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    const filePath = mediaUrlToFilePath(url, mediaDir);
    if (!filePath) continue;
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
        removed += 1;
      }
    } catch {
      // 파일이 사용 중이거나 이미 없으면 무시
    }
  }
  return removed;
}

function getMediaStats(mediaDir) {
  let files = 0;
  let bytes = 0;
  try {
    for (const name of fs.readdirSync(mediaDir)) {
      if (name.startsWith('.')) continue;
      try {
        const stat = fs.statSync(path.join(mediaDir, name));
        if (stat.isFile()) {
          files += 1;
          bytes += stat.size;
        }
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
  return { files, bytes };
}

function fetchWithTimeout(url, options = {}, timeoutMs = 10000) {
  // 서버 모드에서는 SSRF 가드를 거쳐 아웃바운드 요청을 보낸다.
  if (isServerMode()) {
    const { headers = {}, maxBytes } = options || {};
    return safeFetch(url, {
      headers,
      timeoutMs,
      ...(maxBytes ? { maxBytes } : {}),
    });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...options, signal: controller.signal, redirect: 'follow' }).finally(() =>
    clearTimeout(timer)
  );
}

async function downloadImage(imageUrl, options = {}) {
  const { mediaDir, prefix = 'img', maxBytes = 8 * 1024 * 1024, timeoutMs = 10000 } = options;
  let parsed;
  try {
    parsed = new URL(imageUrl);
  } catch {
    return { ok: false, reason: 'INVALID_URL' };
  }
  if (!/^https?:$/i.test(parsed.protocol)) return { ok: false, reason: 'INVALID_URL' };
  try {
    const res = await fetchWithTimeout(
      parsed.toString(),
      {
        headers: {
          ...BROWSER_HEADERS,
          Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        },
      },
      timeoutMs
    );
    if (!res.ok) return { ok: false, reason: `HTTP_${res.status}` };
    const contentType = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!contentType.startsWith('image/') || contentType.includes('svg')) {
      return { ok: false, reason: 'NOT_RASTER_IMAGE' };
    }
    const ext = MIME_EXT[contentType];
    if (!ext) return { ok: false, reason: 'UNSUPPORTED_IMAGE_TYPE' };
    const contentLength = Number(res.headers.get('content-length') || 0);
    if (contentLength && contentLength > maxBytes) return { ok: false, reason: 'TOO_LARGE' };
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length < 100) return { ok: false, reason: 'EMPTY_IMAGE' };
    if (buffer.length > maxBytes) return { ok: false, reason: 'TOO_LARGE' };
    const filename = `${prefix}_${Date.now()}_${crypto.randomUUID().slice(0, 8)}${ext}`;
    fs.mkdirSync(mediaDir, { recursive: true });
    const filePath = path.join(mediaDir, filename);
    fs.writeFileSync(filePath, buffer);
    return {
      ok: true,
      url: '/media/' + filename,
      filePath,
      bytes: buffer.length,
      mime: contentType,
      ext,
    };
  } catch (err) {
    return { ok: false, reason: err && err.name === 'AbortError' ? 'TIMEOUT' : 'FETCH_FAILED' };
  }
}

async function loadImageAsBase64(url, options = {}) {
  const { mediaDir, maxBytes = 4.5 * 1024 * 1024 } = options;
  try {
    if (isLocalMediaUrl(url)) {
      const filePath = mediaUrlToFilePath(url, mediaDir);
      if (!filePath || !fs.existsSync(filePath)) return { ok: false, reason: 'MISSING_FILE' };
      const mime = IMAGE_EXT_MIME[extOf(filePath)];
      if (!mime) return { ok: false, reason: 'UNSUPPORTED_TYPE' };
      const stat = fs.statSync(filePath);
      if (stat.size > maxBytes) return { ok: false, reason: 'TOO_LARGE' };
      const buffer = fs.readFileSync(filePath);
      return { ok: true, mime, base64: buffer.toString('base64'), bytes: buffer.length };
    }
    if (/^https?:\/\//i.test(url)) {
      const res = await fetchWithTimeout(
        url,
        {
          headers: {
            ...BROWSER_HEADERS,
            Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
          },
        },
        9000
      );
      if (!res.ok) return { ok: false, reason: `HTTP_${res.status}` };
      const contentType = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const mime = contentType === 'image/jpg' ? 'image/jpeg' : contentType;
      if (!MIME_EXT[mime]) return { ok: false, reason: 'UNSUPPORTED_TYPE' };
      const contentLength = Number(res.headers.get('content-length') || 0);
      if (contentLength && contentLength > maxBytes) return { ok: false, reason: 'TOO_LARGE' };
      const buffer = Buffer.from(await res.arrayBuffer());
      if (buffer.length > maxBytes || buffer.length < 100) return { ok: false, reason: 'INVALID_SIZE' };
      return { ok: true, mime, base64: buffer.toString('base64'), bytes: buffer.length };
    }
  } catch {
    return { ok: false, reason: 'FETCH_FAILED' };
  }
  return { ok: false, reason: 'INVALID_URL' };
}

function decodeHtmlEntities(value) {
  return String(value || '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      try {
        return String.fromCodePoint(parseInt(hex, 16));
      } catch {
        return '';
      }
    })
    .replace(/&#(\d+);/g, (_, num) => {
      try {
        return String.fromCodePoint(Number(num));
      } catch {
        return '';
      }
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function sanitizeDownloadName(name, fallback = 'refpod') {
  const cleaned = String(name || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 70);
  return cleaned || fallback;
}

function isAllowedMediaUrlValue(value) {
  if (typeof value !== 'string' || !value) return false;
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

/**
 * 캡처(스틸·영상) 레코드를 안전하게 정규화한다.
 * 원본 보존 메타데이터(해시·크기·미리보기)와 원본 영상 장면 이동 정보(sourceVideoId/timeMs)를 유지한다.
 */
function normalizeCapture(raw, options = {}) {
  if (!raw || typeof raw !== 'object') return null;
  if (!isAllowedMediaUrlValue(raw.url)) return null;
  const cap = {
    id:
      typeof raw.id === 'string' && raw.id
        ? raw.id.slice(0, 80)
        : 'cap_' + crypto.randomUUID().slice(0, 10),
    url: raw.url,
    type: raw.type === 'video' ? 'video' : 'image',
    name: typeof raw.name === 'string' ? raw.name.slice(0, 300) : '',
    addedAt:
      typeof raw.addedAt === 'string' && raw.addedAt ? raw.addedAt : new Date().toISOString(),
  };
  if (isAllowedMediaUrlValue(raw.previewUrl) && raw.previewUrl !== raw.url) {
    cap.previewUrl = raw.previewUrl;
  }
  if (typeof raw.size === 'number' && Number.isFinite(raw.size) && raw.size >= 0) {
    cap.size = Math.round(raw.size);
  }
  if (typeof raw.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(raw.sha256)) {
    cap.sha256 = raw.sha256.toLowerCase();
  }
  if (typeof raw.mime === 'string' && raw.mime) cap.mime = raw.mime.slice(0, 80);
  if (typeof raw.sourceVideoId === 'string' && raw.sourceVideoId) {
    cap.sourceVideoId = raw.sourceVideoId.slice(0, 80);
  }
  if (typeof raw.timeMs === 'number' && Number.isFinite(raw.timeMs) && raw.timeMs >= 0) {
    cap.timeMs = Math.round(raw.timeMs);
  }
  if (typeof raw.memo === 'string' && raw.memo.trim()) {
    cap.memo = raw.memo.trim().slice(0, 300);
  }
  void options;
  return cap;
}

module.exports = {
  IMAGE_EXT_MIME,
  VIDEO_EXT_MIME,
  BROWSER_HEADERS,
  extOf,
  mimeFromExt,
  uploadKind,
  isLocalMediaUrl,
  isAllowedMediaUrlValue,
  mediaUrlToFilePath,
  removeMediaFiles,
  getMediaStats,
  fetchWithTimeout,
  downloadImage,
  loadImageAsBase64,
  decodeHtmlEntities,
  sanitizeDownloadName,
  normalizeCapture,
};
