'use strict';

const SOURCES = [
  { key: 'youtube', label: 'YouTube' },
  { key: 'instagram', label: 'Instagram' },
  { key: 'threads', label: 'Threads' },
  { key: 'xiaohongshu', label: 'Xiaohongshu' },
  { key: 'tiktok', label: 'TikTok' },
  { key: 'tvcf', label: 'TVCF' },
  { key: 'shotdeck', label: 'ShotDeck' },
  { key: 'local', label: 'Local File' },
  { key: 'other', label: '기타 URL' },
];

const SOURCE_KEYS = SOURCES.map((s) => s.key);
const SOURCE_LABEL_MAP = Object.fromEntries(SOURCES.map((s) => [s.key, s.label]));

function sourceLabel(key) {
  return SOURCE_LABEL_MAP[key] || SOURCE_LABEL_MAP.other;
}

function hostMatches(hostname, domain) {
  const h = String(hostname || '').toLowerCase();
  return h === domain || h.endsWith('.' + domain);
}

const BARE_YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

function isBareYouTubeId(value) {
  return BARE_YOUTUBE_ID.test(String(value || '').trim());
}

function safeParseUrl(value) {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/**
 * youtu.be/, watch?v=, shorts/, embed/, live/, v/ 및 순수 11자리 ID를 모두 처리한다.
 */
function parseYouTubeId(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;
  if (BARE_YOUTUBE_ID.test(raw)) return raw;

  let candidate = raw;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) candidate = 'https://' + candidate;
  const parsed = safeParseUrl(candidate);
  if (!parsed) return null;
  const host = parsed.hostname.toLowerCase();
  const isYtHost =
    hostMatches(host, 'youtube.com') ||
    hostMatches(host, 'youtu.be') ||
    hostMatches(host, 'youtube-nocookie.com');
  if (!isYtHost) return null;

  const m = candidate.match(
    /(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/|\/live\/|\/v\/)([A-Za-z0-9_-]{11})(?=[?&#/\s]|$)/
  );
  return m ? m[1] : null;
}

function normalizeUrl(input) {
  let raw = String(input || '').trim();
  if (!raw) return '';
  if (BARE_YOUTUBE_ID.test(raw)) return 'https://youtu.be/' + raw;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    if (/^[\w-]+(\.[\w-]+)+([/?#].*)?$/i.test(raw) || /^localhost(:\d+)?([/?#].*)?$/i.test(raw)) {
      raw = 'https://' + raw;
    } else {
      const err = new Error('올바른 URL 형식이 아니에요. http:// 또는 https://로 시작하는 주소를 입력해 주세요.');
      err.code = 'INVALID_URL';
      throw err;
    }
  }
  const parsed = safeParseUrl(raw);
  if (!parsed || !/^https?:$/i.test(parsed.protocol)) {
    const err = new Error('http:// 또는 https:// 주소만 저장할 수 있어요.');
    err.code = 'INVALID_URL';
    throw err;
  }
  return parsed.toString();
}

function detectSource(input) {
  const raw = String(input || '').trim();
  if (!raw) return 'local';
  if (isBareYouTubeId(raw)) return 'youtube';
  let parsed;
  try {
    parsed = new URL(normalizeUrl(raw));
  } catch {
    return 'other';
  }
  const host = parsed.hostname.toLowerCase();
  if (hostMatches(host, 'youtube.com') || hostMatches(host, 'youtu.be') || hostMatches(host, 'youtube-nocookie.com')) {
    return 'youtube';
  }
  if (hostMatches(host, 'instagram.com') || hostMatches(host, 'instagr.am')) return 'instagram';
  if (hostMatches(host, 'threads.net') || hostMatches(host, 'threads.com')) return 'threads';
  if (hostMatches(host, 'xiaohongshu.com') || hostMatches(host, 'xhslink.com')) return 'xiaohongshu';
  if (hostMatches(host, 'tiktok.com')) return 'tiktok';
  if (hostMatches(host, 'tvcf.co.kr')) return 'tvcf';
  if (hostMatches(host, 'shotdeck.com')) return 'shotdeck';
  return 'other';
}

function youtubeThumbUrls(videoId) {
  return {
    maxres: `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`,
    hq: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    embed: `https://www.youtube.com/embed/${videoId}`,
    watch: `https://www.youtube.com/watch?v=${videoId}`,
  };
}

module.exports = {
  SOURCES,
  SOURCE_KEYS,
  sourceLabel,
  isBareYouTubeId,
  parseYouTubeId,
  normalizeUrl,
  detectSource,
  youtubeThumbUrls,
  hostMatches,
};
