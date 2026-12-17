'use strict';

const { sourceLabel, parseYouTubeId } = require('./sources');

const AXES = [
  {
    key: 'lighting',
    no: '①',
    label: '라이팅',
    full: '① 라이팅',
    desc: '광원 방향·색온도·콘트라스트',
  },
  {
    key: 'texture',
    no: '②',
    label: '재질·텍스처',
    full: '② 재질·텍스처',
    desc: '피부·필름 그레인·렌즈 감성',
  },
  {
    key: 'camera',
    no: '③',
    label: '구도·카메라',
    full: '③ 구도·카메라',
    desc: '앵글·화각·심도·프레이밍',
  },
  {
    key: 'vfx',
    no: '④',
    label: 'VFX',
    full: '④ VFX',
    desc: '합성 소스·시뮬레이션',
  },
  {
    key: 'color',
    no: '⑤',
    label: '컬러 그레이드',
    full: '⑤ 컬러 그레이드',
    desc: '무드 톤·팔레트',
  },
  {
    key: 'textcg',
    no: '⑥',
    label: '텍스트·CG',
    full: '⑥ 텍스트·CG',
    desc: '자막·타이포·로고 모션',
  },
];

const AXIS_MAP = Object.fromEntries(AXES.map((a) => [a.key, a]));

function localDateString(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function axisLabel(key) {
  return AXIS_MAP[key] ? AXIS_MAP[key].full : key;
}

/**
 * 키(key), 영문 라벨, 한국어 라벨, 번호(①~⑥)를 모두 축 key로 정규화한다.
 */
function normalizeAxisValue(value) {
  if (!value) return null;
  const raw = String(value).trim().toLowerCase().replace(/\s+/g, '');
  if (AXIS_MAP[raw]) return raw;
  if (/^(①|1|lighting|라이트|라이팅|조명)/.test(raw)) return 'lighting';
  if (/^(②|2|texture|재질|텍스처|질감)/.test(raw)) return 'texture';
  if (/^(③|3|camera|구도|카메라|앵글)/.test(raw)) return 'camera';
  if (/^(④|4|vfx|합성|시뮬레이션)/.test(raw)) return 'vfx';
  if (/^(⑤|5|color|컬러|그레이드|색보정)/.test(raw)) return 'color';
  if (/^(⑥|6|textcg|text|cg|텍스트|타이포|자막)/.test(raw)) return 'textcg';
  return null;
}

function normalizeAxes(values) {
  const arr = Array.isArray(values) ? values : values ? [values] : [];
  const out = [];
  for (const v of arr) {
    const key = normalizeAxisValue(v);
    if (key && !out.includes(key)) out.push(key);
    if (out.length >= 2) break;
  }
  return out;
}

function buildManualPrompt(ref) {
  const title = ref.title || ref.keywords || '제목 미정 레퍼런스';
  const source = sourceLabel(ref.source);
  const url = ref.url || '(로컬 파일)';
  const created = localDateString(ref.created_at || new Date());
  const images = (ref.captures || []).filter((c) => c.type === 'image').length;
  const videos = (ref.captures || []).filter((c) => c.type === 'video').length;
  const hasThumb = Boolean(ref.thumbnail);
  const today = localDateString(new Date());
  const ytId = parseYouTubeId(ref.url);

  const lines = [];
  lines.push('너는 AInspire 레퍼런스 분석기다. 아래 레퍼런스(와 함께 첨부한 대표 썸네일·캡처 이미지)를 분석해');
  lines.push("'레퍼런스 분석 보고서'를 작성하라. 각 축은 반드시 영문 '재현 키워드' 한 줄로 끝낸다.");
  lines.push('');
  lines.push('[레퍼런스 정보]');
  lines.push(`- 제목: ${title}`);
  lines.push(`- 출처: ${source}`);
  lines.push(`- URL: ${url}`);
  if (ytId) lines.push(`- YouTube Video ID: ${ytId}`);
  lines.push(`- 등록일: ${created}`);
  lines.push(
    `- 보유 미디어: ${hasThumb ? '대표 썸네일 1장' : '대표 썸네일 없음'} · 캡처 이미지 ${images}장 · 로컬 영상 ${videos}개`
  );
  if (ref.keywords) lines.push(`- 참고 키워드: ${ref.keywords}`);
  if (ref.why) lines.push(`- 참고 선정 이유: ${ref.why}`);
  if (ref.memo) lines.push(`- 메모: ${String(ref.memo).replace(/\s+/g, ' ').slice(0, 300)}`);
  lines.push('');
  lines.push('[6축 분석 프레임워크]');
  for (const a of AXES) lines.push(`${a.full} — ${a.desc}`);
  lines.push('');
  lines.push('[리포트 형식 — 반드시 이 순서와 구조를 지킬 것]');
  lines.push('1) 헤더 메타: 제목 · 출처 · 사양 · 컨셉 · 분석일');
  lines.push('   예) "- 제목: ...", "- 출처: ...", "- 사양: ...", "- 컨셉: ...", "- 분석일: YYYY-MM-DD"');
  lines.push('2) 컷 구조표: 마크다운 표 | # | TC | 내용 | 샷타입 |');
  lines.push('3) ①~⑥ 각 축: 불릿 2~4개로 구체적으로 서술하고, 마지막 줄에 "재현 키워드: <영문 한 줄>"');
  lines.push('4) 한 줄 총평: 핵심 자산 3개 = 프롬프트 상수로 정리');
  lines.push('');
  lines.push('[원칙]');
  lines.push('- 감상문 금지. 생성형 AI 프롬프트에 바로 이식할 수 있는 지시어 중심으로 작성.');
  lines.push('- 화면에서 확인되지 않은 디테일은 반드시 (추정) 표기.');
  lines.push('- 한국어 보고서 + 영문 재현 키워드 유지.');
  lines.push('- 이미지가 함께 첨부되지 않았다면 URL·제목·메타 정보만으로 추정 분석하고, 시각 디테일에 (추정)을 붙일 것.');
  lines.push(`- 분석일: ${today}`);
  lines.push('');
  lines.push('이제 위 형식에 맞춰 한국어 분석 보고서만 출력하라.');
  return lines.join('\n');
}

function buildSystemPrompt() {
  const today = localDateString(new Date());
  return `너는 'AInspire 레퍼런스 분석기'다. 첨부된 레퍼런스 이미지(대표 썸네일·캡처)와 메타 정보를 읽고, 생성형 AI 프롬프트 지시어 중심의 6축 분석 보고서를 작성한다.

[6축 분석 프레임워크]
① 라이팅 (lighting) — 광원 방향·색온도·콘트라스트
② 재질·텍스처 (texture) — 피부·필름 그레인·렌즈 감성
③ 구도·카메라 (camera) — 앵글·화각·심도·프레이밍
④ VFX (vfx) — 합성 소스·시뮬레이션
⑤ 컬러 그레이드 (color) — 무드 톤·팔레트
⑥ 텍스트·CG (textcg) — 자막·타이포·로고 모션

[리포트 형식 — 반드시 이 순서]
1) 헤더 메타: "- 제목: ...", "- 출처: ...", "- 사양: ...", "- 컨셉: ...", "- 분석일: ${today}" 형태의 불릿 5줄
2) 컷 구조표: 마크다운 표 | # | TC | 내용 | 샷타입 |
3) ①~⑥ 각 축: ## ① 라이팅 형태의 소제목 아래 불릿 2~4개, 마지막 불릿은 "- 재현 키워드: <영문 한 줄>"
4) ## 한 줄 총평: 핵심 자산 3개를 프롬프트 상수처럼 한 줄로 정리

[원칙]
- 감상문 금지. 생성 프롬프트 지시어 중심으로 구체적으로 작성한다.
- 화면에서 확인되지 않은 디테일은 반드시 (추정)을 붙인다.
- 한국어 보고서 + 영문 재현 키워드 유지.
- 이미지가 첨부되지 않았다면 URL·제목·메타만으로 추정 분석하고, 시각 디테일 전반에 (추정)을 표기한다.
- 컷 구조표의 TC는 이미지/영상에서 확인 가능한 범위에서 추정해 표기한다.

[출력 규칙]
반드시 아래 5개 키만 가진 유효한 JSON 객체 하나만 출력하라. 코드펜스(\`\`\`)나 설명 문장을 앞뒤에 붙이지 마라.
{
  "axes": ["vfx", "color"],
  "keywords": "한국어 핵심 키워드 2~3개를 ' · '로 연결한 한 줄",
  "why": "이 레퍼런스를 왜 골랐는지 한 줄 (한국어, 50자 내외)",
  "prompt_directive": "생성형 AI에 바로 붙여넣을 영문 프롬프트 키워드 한 줄 (쉼표 구분, 220자 이내)",
  "report": "위 리포트 형식을 따른 전체 마크다운 보고서 문자열"
}
- axes: 6축 중 핵심 1~2개만. 반드시 lighting, texture, camera, vfx, color, textcg 중에서 선택.
- keywords: 헤더 메타의 '컨셉'과 같은 핵심 키워드.
- report: 큰따옴표와 줄바꿈은 JSON 문자열 규칙에 맞게 이스케이프.
- 분석일은 ${today} 사용.`;
}

function buildUserMessage(ref) {
  const title = ref.title || ref.keywords || '제목 미정 레퍼런스';
  const imageCount = (ref.captures || []).filter((c) => c.type === 'image').length;
  const lines = [
    '[분석할 레퍼런스]',
    `- 제목: ${title}`,
    `- 출처: ${sourceLabel(ref.source)}`,
    `- URL: ${ref.url || '(로컬 파일)'}`,
  ];
  const ytId = parseYouTubeId(ref.url);
  if (ytId) lines.push(`- YouTube Video ID: ${ytId}`);
  lines.push(`- 대표 썸네일: ${ref.thumbnail ? '첨부됨' : '없음'}`);
  lines.push(`- 캡처 이미지: ${imageCount}장 (가능한 만큼 첨부됨)`);
  if (ref.keywords) lines.push(`- 사용자가 적은 참고 키워드: ${ref.keywords}`);
  if (ref.why) lines.push(`- 사용자가 적은 참고 선정 이유: ${ref.why}`);
  if (ref.memo) lines.push(`- 메모: ${String(ref.memo).replace(/\s+/g, ' ').slice(0, 500)}`);
  lines.push('');
  lines.push('첨부된 이미지와 위 정보를 근거로 6축 분석을 수행하고, 지정한 JSON 객체 하나만 출력하라.');
  if (imageCount === 0 && !ref.thumbnail) {
    lines.push('첨부 이미지가 없으므로 시각 디테일은 모두 (추정)으로 표기하라.');
  }
  return lines.join('\n');
}

module.exports = {
  AXES,
  AXIS_MAP,
  localDateString,
  axisLabel,
  normalizeAxisValue,
  normalizeAxes,
  buildManualPrompt,
  buildSystemPrompt,
  buildUserMessage,
};
