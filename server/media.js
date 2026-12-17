'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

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

module.exports = {
  IMAGE_EXT_MIME,
  VIDEO_EXT_MIME,
  BROWSER_HEADERS,
  extOf,
  mimeFromExt,
  uploadKind,
  isLocalMediaUrl,
  mediaUrlToFilePath,
  removeMediaFiles,
  getMediaStats,
  fetchWithTimeout,
  downloadImage,
  loadImageAsBase64,
  decodeHtmlEntities,
  sanitizeDownloadName,
};
