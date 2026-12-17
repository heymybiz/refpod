export const SOURCES = [
  { key: 'youtube', label: 'YouTube', selectLabel: 'YouTube' },
  { key: 'instagram', label: 'Instagram', selectLabel: 'Instagram' },
  { key: 'threads', label: 'Threads', selectLabel: 'Threads' },
  { key: 'xiaohongshu', label: 'Xiaohongshu', selectLabel: 'Xiaohongshu (샤오홍슈)' },
  { key: 'tiktok', label: 'TikTok', selectLabel: 'TikTok' },
  { key: 'tvcf', label: 'TVCF', selectLabel: 'TVCF' },
  { key: 'shotdeck', label: 'ShotDeck', selectLabel: 'ShotDeck' },
  { key: 'local', label: 'Local File', selectLabel: 'Local File (로컬 파일)' },
  { key: 'other', label: '기타 URL', selectLabel: '기타 URL' },
];

export const SOURCE_MAP = Object.fromEntries(SOURCES.map((s) => [s.key, s]));

export const AXES = [
  { key: 'lighting', no: '①', label: '라이팅', full: '① 라이팅', desc: '광원 방향·색온도·콘트라스트' },
  { key: 'texture', no: '②', label: '재질·텍스처', full: '② 재질·텍스처', desc: '피부·필름 그레인·렌즈 감성' },
  { key: 'camera', no: '③', label: '구도·카메라', full: '③ 구도·카메라', desc: '앵글·화각·심도·프레이밍' },
  { key: 'vfx', no: '④', label: 'VFX', full: '④ VFX', desc: '합성 소스·시뮬레이션' },
  { key: 'color', no: '⑤', label: '컬러 그레이드', full: '⑤ 컬러 그레이드', desc: '무드 톤·팔레트' },
  { key: 'textcg', no: '⑥', label: '텍스트·CG', full: '⑥ 텍스트·CG', desc: '자막·타이포·로고 모션' },
];

export const AXIS_MAP = Object.fromEntries(AXES.map((a) => [a.key, a]));

export const PROVIDER_ORDER = ['openai', 'anthropic', 'google', 'xai', 'openrouter'];

export const PROVIDER_META = {
  openai: {
    label: 'OpenAI',
    short: 'OpenAI',
    models: ['gpt-4.1', 'gpt-4o', 'gpt-5', 'gpt-5-mini', 'o4-mini'],
    keyPlaceholder: 'sk-...',
  },
  anthropic: {
    label: 'Anthropic (Claude)',
    short: 'Claude',
    models: ['claude-sonnet-4-5', 'claude-opus-4-1', 'claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest'],
    keyPlaceholder: 'sk-ant-...',
  },
  google: {
    label: 'Google (Gemini)',
    short: 'Gemini',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'],
    keyPlaceholder: 'AIza...',
  },
  xai: {
    label: 'xAI (Grok)',
    short: 'Grok',
    models: ['grok-4.7'],
    keyPlaceholder: 'xai-...',
  },
  openrouter: {
    label: 'OpenRouter',
    short: 'OpenRouter',
    models: ['openai/gpt-4o', 'anthropic/claude-sonnet-4.5', 'google/gemini-2.5-flash', 'openai/gpt-4.1'],
    keyPlaceholder: 'sk-or-v1-...',
  },
};

export function sourceLabel(key) {
  return (SOURCE_MAP[key] && SOURCE_MAP[key].label) || '기타 URL';
}

export function axisLabel(key) {
  return (AXIS_MAP[key] && AXIS_MAP[key].full) || key;
}

function hostMatches(hostname, domain) {
  const h = String(hostname || '').toLowerCase();
  return h === domain || h.endsWith('.' + domain);
}

export function parseYouTubeId(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;
  if (/^[A-Za-z0-9_-]{11}$/.test(raw)) return raw;
  let candidate = raw;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) candidate = 'https://' + candidate;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const isYt =
    hostMatches(host, 'youtube.com') || hostMatches(host, 'youtu.be') || hostMatches(host, 'youtube-nocookie.com');
  if (!isYt) return null;
  const m = candidate.match(/(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/|\/live\/|\/v\/)([A-Za-z0-9_-]{11})(?=[?&#/\s]|$)/);
  return m ? m[1] : null;
}

export function detectSourceClient(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;
  if (/^[A-Za-z0-9_-]{11}$/.test(raw)) return 'youtube';
  let candidate = raw;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) {
    if (!/^[\w-]+(\.[\w-]+)+([/?#].*)?$/i.test(candidate) && !/^localhost(:\d+)?/i.test(candidate)) return null;
    candidate = 'https://' + candidate;
  }
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (hostMatches(host, 'youtube.com') || hostMatches(host, 'youtu.be') || hostMatches(host, 'youtube-nocookie.com')) return 'youtube';
  if (hostMatches(host, 'instagram.com') || hostMatches(host, 'instagr.am')) return 'instagram';
  if (hostMatches(host, 'threads.net') || hostMatches(host, 'threads.com')) return 'threads';
  if (hostMatches(host, 'xiaohongshu.com') || hostMatches(host, 'xhslink.com')) return 'xiaohongshu';
  if (hostMatches(host, 'tiktok.com')) return 'tiktok';
  if (hostMatches(host, 'tvcf.co.kr')) return 'tvcf';
  if (hostMatches(host, 'shotdeck.com')) return 'shotdeck';
  return 'other';
}

export function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}
