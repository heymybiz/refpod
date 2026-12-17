'use strict';

const { AXES, axisLabel, normalizeAxes } = require('./prompt');

const AXIS_PATTERNS = {
  lighting: /라이팅|조명|광원|lighting/i,
  texture: /재질|텍스처|질감|texture/i,
  camera: /구도|카메라|앵글|프레이밍|camera/i,
  vfx: /\bvfx\b|합성|시뮬레이션/i,
  color: /컬러\s*그레이드|컬러|색보정|color\s*grade|color/i,
  textcg: /텍스트|타이포|자막|로고\s*모션|\bcg\b/i,
};

const AXIS_KEYS = AXES.map((a) => a.key);

function stripOuterFence(text) {
  const trimmed = String(text || '').trim();
  const fence = trimmed.match(/^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n```\s*$/);
  return fence ? fence[1].trim() : trimmed;
}

function cleanInline(value) {
  return String(value || '')
    .replace(/\r/g, '')
    .replace(/^\s*(?:[-*+•]\s+|\d+[.)]\s+)/, '')
    .replace(/^\s*#{1,6}\s*/, '')
    .replace(/^\s*>\s*/, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanValue(value) {
  return cleanInline(value)
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .replace(/\s*[,;]\s*$/, '')
    .trim();
}

function isHeading(rawLine) {
  const raw = rawLine.trim();
  if (!raw) return false;
  if (/^#{1,6}\s+/.test(raw)) return true;
  if (/^\*\*[^*]+\*\*\s*$/.test(raw)) return true;
  if (/^[①②③④⑤⑥]\s*[^:：]{0,32}$/.test(raw)) return true;
  return false;
}

function headingText(rawLine) {
  const raw = rawLine.trim();
  let m = raw.match(/^#{1,6}\s+(.+)$/);
  if (m) return cleanInline(m[1]);
  m = raw.match(/^\*\*(.+?)\*\*\s*$/);
  if (m) return cleanInline(m[1]);
  m = raw.match(/^([①②③④⑤⑥]\s*[^:：]{0,32})$/);
  if (m) return cleanInline(m[1]);
  return cleanInline(raw);
}

function axesInText(text) {
  const value = String(text || '');
  const found = [];
  for (const key of AXIS_KEYS) {
    const m = AXIS_PATTERNS[key].exec(value);
    if (m) found.push({ key, index: m.index });
  }
  found.sort((a, b) => a.index - b.index);
  const out = [];
  for (const item of found) {
    if (!out.includes(item.key)) out.push(item.key);
  }
  return out;
}

function findLabelValue(plainLines, labelRegex) {
  const re = new RegExp(`^(?:${labelRegex})\\s*[:：]\\s*(.+)$`, 'i');
  for (const plain of plainLines) {
    const m = plain.match(re);
    if (m && cleanValue(m[1])) return cleanValue(m[1]);
  }
  return '';
}

function extractSummary(rawLines, plainLines) {
  for (let i = 0; i < rawLines.length; i++) {
    const plain = plainLines[i];
    const inline = plain.match(/^(?:한\s*줄\s*총평|총평)\s*[:：]\s*(.+)$/);
    if (inline) return cleanValue(inline[1]);
    const isSummaryHeading =
      /^(?:한\s*줄\s*총평|총평)$/.test(plain) ||
      (isHeading(rawLines[i]) && /한\s*줄\s*총평|총평/.test(plain));
    if (isSummaryHeading) {
      const parts = [];
      for (let j = i + 1; j < rawLines.length; j++) {
        if (!rawLines[j].trim()) {
          if (parts.length) break;
          continue;
        }
        if (isHeading(rawLines[j])) break;
        parts.push(cleanInline(rawLines[j]));
        if (parts.join(' ').length > 400) break;
      }
      if (parts.length) return parts.join(' ').trim();
    }
  }
  return '';
}

function detectAxes(rawLines, plainLines) {
  const scores = Object.fromEntries(AXIS_KEYS.map((k) => [k, 0]));
  let current = null;
  let contentCount = 0;

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    const plain = plainLines[i];
    if (!plain) continue;

    if (isHeading(raw)) {
      const h = headingText(raw);
      const found = axesInText(h);
      if (found.length) {
        current = found[0];
        contentCount = 0;
        scores[current] += 3;
      } else {
        current = null;
      }
      continue;
    }

    // "① 라이팅: ..." 처럼 번호로 시작하는 본문도 축 섹션으로 인정
    const numbered = plain.match(/^([①②③④⑤⑥])\s*([^:：]{1,28})(?:[:：]|$)/);
    if (numbered) {
      const found = axesInText(numbered[2]);
      if (found.length) {
        current = found[0];
        contentCount = 0;
        scores[current] += 3;
        continue;
      }
    }

    if (current) {
      if (/^\s*\|/.test(raw) && /^\s*\|?\s*:?-{3,}/.test(raw)) continue;
      if (contentCount < 8) {
        scores[current] += 1;
        contentCount += 1;
      }
      if (/재현\s*키워드/.test(plain)) scores[current] += 2;
    }
  }

  let picked = AXIS_KEYS.filter((k) => scores[k] > 0).sort(
    (a, b) => scores[b] - scores[a] || AXIS_KEYS.indexOf(a) - AXIS_KEYS.indexOf(b)
  );

  if (!picked.length) {
    const counts = Object.fromEntries(AXIS_KEYS.map((k) => [k, 0]));
    for (const plain of plainLines) {
      for (const key of AXIS_KEYS) {
        const matches = plain.match(new RegExp(AXIS_PATTERNS[key].source, 'gi'));
        if (matches) counts[key] += matches.length;
      }
    }
    picked = AXIS_KEYS.filter((k) => counts[k] > 0).sort(
      (a, b) => counts[b] - counts[a] || AXIS_KEYS.indexOf(a) - AXIS_KEYS.indexOf(b)
    );
  }
  return picked.slice(0, 2);
}

function extractReproKeywords(plainLines) {
  const values = [];
  const seen = new Set();
  for (const plain of plainLines) {
    const m = plain.match(/^(?:재현\s*키워드|reproduction\s*keywords?)\s*[:：]\s*(.+)$/i);
    if (!m) continue;
    const value = cleanValue(m[1]).replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    values.push(value);
  }
  return values;
}

function looksLikeEnglishDirective(line) {
  const s = String(line || '').trim();
  if (!s || /^https?:\/\//i.test(s) || /^[|#>`]/.test(s)) return false;
  if (/[가-힣]/.test(s)) return false;
  const letters = (s.match(/[A-Za-z]/g) || []).length;
  const visible = s.replace(/\s/g, '').length;
  if (visible < 8 || letters / visible < 0.72) return false;
  return s.split(/\s+/).length >= 2;
}

function fallbackPromptDirective(plainLines, summary) {
  const candidates = [];
  // 1) "프롬프트 상수:" 라벨
  for (const plain of plainLines) {
    const m = plain.match(/^(?:프롬프트\s*상수|prompt\s*constants?)\s*[:：]\s*(.+)$/i);
    if (m) {
      const english = m[1].match(/[A-Za-z][A-Za-z0-9\-'’&/ ]{2,}(?:,\s*[A-Za-z][A-Za-z0-9\-'’&/ ]{2,})*/g);
      if (english) candidates.push(...english.map((x) => x.trim()));
    }
  }
  // 2) 총평 안의 영문 세그먼트
  if (summary) {
    const english = summary.match(/[A-Za-z][A-Za-z0-9\-'’&/ ]{2,}(?:,\s*[A-Za-z][A-Za-z0-9\-'’&/ ]{2,})*/g);
    if (english) candidates.push(...english.map((x) => x.trim()));
  }
  // 3) 본문에서 영문 키워드 나열처럼 보이는 줄
  for (const plain of plainLines) {
    if (looksLikeEnglishDirective(plain) && /,/.test(plain)) {
      candidates.push(plain);
      if (candidates.length >= 4) break;
    }
  }
  const out = [];
  const seen = new Set();
  for (const c of candidates) {
    const value = cleanValue(c).slice(0, 220);
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
    if (out.length >= 2) break;
  }
  return out.join(', ').slice(0, 300);
}

function deriveKeywords(explicit, concept, summary, axes) {
  if (explicit) return explicit.slice(0, 160);
  if (concept) return concept.slice(0, 160);
  if (summary) {
    let s = summary.replace(/^(?:핵심\s*자산\s*\d+\s*개?\s*(?:=|:)?\s*)/, '');
    const colon = s.match(/^[^:：]{1,24}[:：]\s*(.+)$/);
    if (colon) s = colon[1];
    const pieces = s
      .split(/[,，·•|/]/)
      .map((p) => cleanValue(p))
      .filter((p) => p.length >= 2 && p.length <= 28 && !/^(?:프롬프트|상수|핵심\s*자산)/.test(p));
    if (pieces.length) return pieces.slice(0, 3).join(' · ').slice(0, 160);
  }
  if (axes.length) return axes.map(axisLabel).join(' · ');
  return '';
}

function parseJsonAnalysis(text) {
  const stripped = stripOuterFence(text);
  if (!stripped.startsWith('{')) return null;
  try {
    const obj = JSON.parse(stripped);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
    if (!('report' in obj) && !('prompt_directive' in obj) && !('keywords' in obj)) return null;
    const axes = normalizeAxes(obj.axes || obj.axis || []);
    const report = stripOuterFence(String(obj.report || obj.analysis || stripped)).trim();
    return {
      axes: axes.length ? axes : detectAxes(report.split('\n'), report.split('\n').map(cleanInline)),
      keywords: cleanValue(obj.keywords || obj.keyword || '') || deriveKeywords('', '', '', axes),
      why: cleanValue(obj.why || obj.reason || ''),
      prompt_directive: cleanValue(obj.prompt_directive || obj.prompt || ''),
      report,
      parsed_as: 'json',
    };
  } catch {
    return null;
  }
}

/**
 * 외부 AI(Claude/ChatGPT 웹 등)가 반환한 자유 형식의 6축 분석 텍스트를
 * RefPod의 축 / 핵심 키워드 / 왜 골랐나 / 프롬프트 지시어 / 리포트로 분배한다.
 */
function parseAnalysisText(input) {
  const original = String(input || '').replace(/\r\n/g, '\n').trim();
  if (!original) {
    return {
      axes: [],
      keywords: '',
      why: '',
      prompt_directive: '',
      report: '',
      parsed_as: 'empty',
    };
  }

  const fromJson = parseJsonAnalysis(original);
  if (fromJson) return fromJson;

  const report = stripOuterFence(original);
  const rawLines = report.split('\n');
  const plainLines = rawLines.map(cleanInline);

  const explicitAxesRaw = findLabelValue(plainLines, '대표\\s*축|핵심\\s*축|선정\\s*축|축');
  let axes = explicitAxesRaw ? axesInText(explicitAxesRaw).slice(0, 2) : [];
  if (!axes.length) axes = detectAxes(rawLines, plainLines);

  const explicitKeywords = findLabelValue(plainLines, '핵심\\s*키워드|키워드');
  const concept = findLabelValue(plainLines, '컨셉|콘셉트|개념');
  const summary = extractSummary(rawLines, plainLines);
  const explicitWhy = findLabelValue(plainLines, '왜\\s*골랐나(?:\\s*\\(한\\s*줄\\))?|선정\\s*이유|선정\\s*포인트');
  const explicitPrompt = findLabelValue(plainLines, '프롬프트\\s*지시어|프롬프트\\s*키워드');

  const keywords = deriveKeywords(explicitKeywords, concept, summary, axes);

  let why = explicitWhy || summary;
  why = cleanValue(why).replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
  if (why.length > 160) why = why.slice(0, 157).trimEnd() + '…';

  let promptDirective = '';
  if (explicitPrompt) {
    promptDirective = explicitPrompt.replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim().slice(0, 320);
  }
  if (!promptDirective) {
    const repros = extractReproKeywords(plainLines);
    if (repros.length) {
      const parts = [];
      let total = 0;
      for (const r of repros) {
        if (parts.length >= 6) break;
        if (total + r.length > 420 && parts.length) break;
        parts.push(r);
        total += r.length;
      }
      promptDirective = parts.join(', ').slice(0, 460);
    }
  }
  if (!promptDirective) promptDirective = fallbackPromptDirective(plainLines, summary);

  return {
    axes,
    keywords,
    why,
    prompt_directive: promptDirective,
    report,
    parsed_as: 'text',
  };
}

module.exports = {
  parseAnalysisText,
  stripOuterFence,
  cleanInline,
  cleanValue,
};
