'use strict';

const {
  BROWSER_HEADERS,
  fetchWithTimeout,
  downloadImage,
  decodeHtmlEntities,
} = require('./media');
const { parseYouTubeId, youtubeThumbUrls } = require('./sources');

const BLOCKED_MESSAGE =
  '이 사이트는 자동으로 미리보기를 가져오지 못했어요. 로그인·보안 정책으로 차단되었을 수 있어요. 캡처 이미지를 Ctrl+V로 붙여넣거나 파일로 추가해 주세요.';
const NO_IMAGE_MESSAGE =
  '페이지 제목은 가져왔지만 대표 이미지를 찾지 못했어요. 캡처 이미지를 직접 추가해 주세요.';

function parseTagAttributes(tag) {
  const attrs = {};
  const re = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let m;
  while ((m = re.exec(tag))) {
    attrs[m[1].toLowerCase()] = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4];
  }
  return attrs;
}

function parsePageHtml(html) {
  const meta = {};
  const metaRe = /<meta\b[^>]*>/gi;
  let m;
  while ((m = metaRe.exec(html))) {
    const attrs = parseTagAttributes(m[0]);
    const key = (attrs.property || attrs.name || attrs.itemprop || '').toLowerCase().trim();
    if (!key) continue;
    const content = attrs.content !== undefined ? attrs.content : attrs.value;
    if (content !== undefined && meta[key] === undefined) meta[key] = content;
  }

  let linkImage = '';
  const linkRe = /<link\b[^>]*>/gi;
  while ((m = linkRe.exec(html))) {
    const attrs = parseTagAttributes(m[0]);
    const rel = String(attrs.rel || '').toLowerCase();
    if ((rel === 'image_src' || rel.includes('preview')) && attrs.href) {
      linkImage = attrs.href;
      break;
    }
  }

  let title = '';
  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch) title = decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, ''));

  const ogTitle = decodeHtmlEntities(meta['og:title'] || meta['twitter:title'] || '');
  const description = decodeHtmlEntities(
    meta['og:description'] || meta['twitter:description'] || meta['description'] || ''
  );
  const image = decodeHtmlEntities(
    meta['og:image:secure_url'] ||
      meta['og:image:url'] ||
      meta['og:image'] ||
      meta['twitter:image'] ||
      meta['twitter:image:src'] ||
      linkImage ||
      ''
  );
  const siteName = decodeHtmlEntities(meta['og:site_name'] || '');
  return {
    title: ogTitle || title,
    description: description.slice(0, 600),
    image,
    siteName,
  };
}

async function fetchHtmlLimited(url, timeoutMs = 9000, maxBytes = 900 * 1024) {
  const res = await fetchWithTimeout(
    url,
    {
      headers: {
        ...BROWSER_HEADERS,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Encoding': 'gzip, deflate, br',
      },
    },
    timeoutMs
  );
  if (!res.ok) {
    const err = new Error('HTTP_' + res.status);
    err.httpStatus = res.status;
    throw err;
  }
  const contentType = String(res.headers.get('content-type') || '').toLowerCase();
  if (contentType && !contentType.includes('html') && !contentType.includes('xml') && !contentType.includes('text/plain')) {
    const err = new Error('NOT_HTML');
    throw err;
  }
  const finalUrl = res.url || url;
  const chunks = [];
  let total = 0;
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const buf = Buffer.from(value);
      chunks.push(buf);
      total += buf.length;
      if (total >= maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // ignore
        }
        break;
      }
    }
  } else {
    const buf = Buffer.from(await res.arrayBuffer());
    chunks.push(buf.subarray(0, maxBytes));
  }
  const buffer = Buffer.concat(chunks).subarray(0, maxBytes);
  const head = buffer.subarray(0, 4096).toString('latin1');
  const charsetMatch =
    contentType.match(/charset=([\w-]+)/i) || head.match(/charset\s*=\s*["']?\s*([\w-]+)/i);
  let charset = charsetMatch ? charsetMatch[1].toLowerCase() : 'utf-8';
  if (charset === 'euc-kr' || charset === 'ks_c_5601-1987' || charset === 'cp949') charset = 'euc-kr';
  let html;
  try {
    html = new TextDecoder(charset).decode(buffer);
  } catch {
    html = buffer.toString('utf8');
  }
  return { html, finalUrl, contentType };
}

async function fetchYouTubeMeta(videoId, mediaDir, options = {}) {
  const urls = youtubeThumbUrls(videoId);
  let title = `YouTube · ${videoId}`;
  let author = '';
  let thumbnailRemote = urls.hq;
  let oembedOk = false;
  try {
    const res = await fetchWithTimeout(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(urls.watch)}&format=json`,
      { headers: { ...BROWSER_HEADERS, Accept: 'application/json' } },
      5500
    );
    if (res.ok) {
      const data = await res.json();
      if (data && data.title) {
        title = String(data.title).trim();
        oembedOk = true;
      }
      if (data && data.author_name) author = String(data.author_name).trim();
      if (data && typeof data.thumbnail_url === 'string' && /^https?:\/\//i.test(data.thumbnail_url)) {
        thumbnailRemote = data.thumbnail_url;
      }
    }
  } catch {
    // oEmbed 실패해도 임베드/썸네일은 사용 가능
  }

  let localThumb = '';
  const candidates = [urls.maxres, urls.hq];
  if (!candidates.includes(thumbnailRemote)) candidates.unshift(thumbnailRemote);
  for (const candidate of candidates) {
    const dl = await downloadImage(candidate, {
      mediaDir,
      prefix: `yt_${videoId}`,
      maxBytes: 6 * 1024 * 1024,
      timeoutMs: 6500,
    });
    if (dl.ok) {
      localThumb = dl.url;
      break;
    }
  }

  return {
    title,
    author,
    image: localThumb || thumbnailRemote,
    imageLocal: Boolean(localThumb),
    videoId,
    embedUrl: urls.embed,
    watchUrl: urls.watch,
    thumbnailRemote,
    oembedOk,
  };
}

async function fetchGenericMeta(url, mediaDir) {
  try {
    const { html, finalUrl } = await fetchHtmlLimited(url);
    const parsed = parsePageHtml(html);
    let image = '';
    let imageLocal = false;
    let imageRemote = '';
    if (parsed.image) {
      try {
        imageRemote = new URL(parsed.image, finalUrl).toString();
      } catch {
        imageRemote = '';
      }
      if (imageRemote) {
        const dl = await downloadImage(imageRemote, {
          mediaDir,
          prefix: 'og',
          maxBytes: 8 * 1024 * 1024,
          timeoutMs: 9000,
        });
        if (dl.ok) {
          image = dl.url;
          imageLocal = true;
        } else if (/^https?:\/\//i.test(imageRemote)) {
          image = imageRemote;
        }
      }
    }
    return {
      ok: true,
      finalUrl,
      title: parsed.title,
      description: parsed.description,
      siteName: parsed.siteName,
      image,
      imageLocal,
      imageRemote,
    };
  } catch (err) {
    let reason = 'FETCH_FAILED';
    if (err && err.name === 'AbortError') reason = 'TIMEOUT';
    else if (err && err.httpStatus) reason = 'HTTP_' + err.httpStatus;
    else if (err && err.message) reason = err.message;
    return { ok: false, reason };
  }
}

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'reference';
  }
}

/**
 * 레퍼런스 URL에서 제목·OG 이미지·YouTube 정보를 가져와 업데이트할 필드를 만든다.
 * 실패해도 예외를 던지지 않고 meta.fetchStatus='blocked'와 안내 메시지를 남긴다.
 */
async function enrichReference(ref, options = {}) {
  const { mediaDir, overwrite = false } = options;
  const now = new Date().toISOString();
  const oldMeta = ref.meta && typeof ref.meta === 'object' ? ref.meta : {};
  const url = ref.url || '';
  if (!url) return { updates: {}, notice: null };

  const ytId = parseYouTubeId(url);
  if (ytId && (ref.source === 'youtube' || /youtu\.?be/i.test(url))) {
    const yt = await fetchYouTubeMeta(ytId, mediaDir);
    const updates = {
      meta: {
        ...oldMeta,
        videoId: yt.videoId,
        embedUrl: yt.embedUrl,
        watchUrl: yt.watchUrl,
        thumbnailRemote: yt.thumbnailRemote,
        author: yt.author,
        fetchStatus: 'ok',
        fetchMessage: '',
        fetchedAt: now,
      },
    };
    if (yt.title && (!ref.title || overwrite)) updates.title = yt.title;
    if (yt.image && (!ref.thumbnail || overwrite || /img\.youtube\.com|i\.ytimg\.com/i.test(ref.thumbnail))) {
      updates.thumbnail = yt.image;
      updates.meta.thumbnailAuto = true;
    }
    return { updates, notice: null };
  }

  if (ref.source === 'local') return { updates: {}, notice: null };

  const meta = await fetchGenericMeta(url, mediaDir);
  if (!meta.ok) {
    return {
      updates: {
        title: ref.title || hostOf(url),
        meta: {
          ...oldMeta,
          fetchStatus: 'blocked',
          fetchMessage: BLOCKED_MESSAGE,
          fetchReason: meta.reason,
          fetchedAt: now,
        },
      },
      notice: { type: 'warning', message: BLOCKED_MESSAGE },
    };
  }

  const fallbackTitle = hostOf(url);
  const updates = {
    meta: {
      ...oldMeta,
      siteName: meta.siteName,
      description: meta.description,
      imageRemote: meta.imageRemote,
      finalUrl: meta.finalUrl,
      fetchStatus: meta.image ? 'ok' : 'no_image',
      fetchMessage: meta.image ? '' : NO_IMAGE_MESSAGE,
      fetchedAt: now,
    },
  };
  if (meta.title && (!ref.title || overwrite)) updates.title = meta.title;
  if (meta.image && (!ref.thumbnail || overwrite)) {
    updates.thumbnail = meta.image;
    updates.meta.thumbnailAuto = true;
  }
  if (!ref.title && !updates.title) updates.title = fallbackTitle;
  return {
    updates,
    notice: meta.image
      ? null
      : { type: 'info', message: NO_IMAGE_MESSAGE },
  };
}

module.exports = {
  BLOCKED_MESSAGE,
  NO_IMAGE_MESSAGE,
  parsePageHtml,
  fetchHtmlLimited,
  fetchYouTubeMeta,
  fetchGenericMeta,
  enrichReference,
};
