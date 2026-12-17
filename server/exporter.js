'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ExcelJS = require('exceljs');
const AdmZip = require('adm-zip');
const { sourceLabel, SOURCE_KEYS } = require('./sources');
const { AXES, axisLabel, normalizeAxes } = require('./prompt');
const { mediaUrlToFilePath, IMAGE_EXT_MIME } = require('./media');

const BASE_COLUMNS = [
  { header: 'No.', key: 'no', width: 6 },
  { header: '출처', key: 'sourceLabel', width: 12 },
  { header: 'URL(레퍼런스 페이지)', key: 'url', width: 34 },
  { header: '썸네일(자동)', key: 'thumb', width: 25 },
  { header: '캡처(이미지 목록)', key: 'captures', width: 30 },
  { header: '축', key: 'axes', width: 19 },
  { header: '핵심 키워드', key: 'keywords', width: 26 },
  { header: '왜 골랐나 (한 줄)', key: 'why', width: 28 },
  { header: '프롬프트 지시어', key: 'prompt_directive', width: 38 },
  { header: 'AI 분석 리포트', key: 'report', width: 64 },
];

const EXTRA_COLUMNS = [
  { header: '제목', key: 'title', width: 30 },
  { header: '등록일', key: 'created_at', width: 18 },
  { header: '즐겨찾기', key: 'favorite_mark', width: 9 },
  { header: '태그', key: 'tags_text', width: 22 },
  { header: '메모', key: 'memo', width: 28 },
  { header: '분석 방식', key: 'analysis_mode_label', width: 12 },
  { header: '분석 모델', key: 'analysis_model', width: 26 },
  { header: '분석일', key: 'analyzed_at_text', width: 18 },
];

const ALL_COLUMNS = [...BASE_COLUMNS, ...EXTRA_COLUMNS];

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatDateTime(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function formatDateOnly(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function stampForFile(date = new Date()) {
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}_${pad2(date.getHours())}${pad2(date.getMinutes())}`;
}

function modeLabel(mode) {
  if (mode === 'ai') return 'AI 자동';
  if (mode === 'manual') return '수동 정리';
  if (mode === 'seed') return '시드';
  return '';
}

function capturesToText(ref) {
  const list = Array.isArray(ref.captures) ? ref.captures : [];
  return list
    .map((c, i) => {
      const kind = c.type === 'video' ? '영상' : '이미지';
      return `${i + 1}. [${kind}] ${c.name || '캡처'} (${c.url})`;
    })
    .join('\n');
}

function refToRow(ref) {
  return {
    no: ref.no !== undefined ? ref.no : ref.id,
    sourceLabel: sourceLabel(ref.source),
    url: ref.url || '',
    thumb: ref.thumbnail || '',
    captures: capturesToText(ref),
    axes: (ref.axes || []).map(axisLabel).join(', '),
    keywords: ref.keywords || '',
    why: ref.why || '',
    prompt_directive: ref.prompt_directive || '',
    report: ref.report || '',
    title: ref.title || '',
    created_at: formatDateTime(ref.created_at),
    favorite_mark: ref.favorite ? '★' : '',
    tags_text: (ref.tags || []).map((t) => '#' + t).join(' '),
    memo: ref.memo || '',
    analysis_mode_label: modeLabel(ref.analysis_mode),
    analysis_model: ref.analysis_model || '',
    analyzed_at_text: formatDateTime(ref.analyzed_at),
  };
}

function escapeCsvCell(value) {
  const s = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

function toCsv(refs) {
  const lines = [];
  lines.push(ALL_COLUMNS.map((c) => escapeCsvCell(c.header)).join(','));
  for (const ref of refs) {
    const row = refToRow(ref);
    lines.push(ALL_COLUMNS.map((c) => escapeCsvCell(row[c.key])).join(','));
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

function tsvCell(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/\t/g, ' ')
    .trim();
}

function toTsv(refs) {
  const lines = [];
  lines.push(ALL_COLUMNS.map((c) => tsvCell(c.header)).join('\t'));
  for (const ref of refs) {
    const row = refToRow(ref);
    lines.push(ALL_COLUMNS.map((c) => tsvCell(row[c.key])).join('\t'));
  }
  return lines.join('\n');
}

function argb(hex) {
  return 'FF' + hex.replace('#', '').toUpperCase();
}

async function buildXlsx(refs, options = {}) {
  const { mediaDir } = options;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'RefPod';
  workbook.lastModifiedBy = 'RefPod';
  workbook.created = new Date();
  workbook.modified = new Date();
  workbook.title = 'RefPod 레퍼런스 시트';

  const ws = workbook.addWorksheet('레퍼런스 시트', {
    views: [{ state: 'frozen', ySplit: 4, activeCell: 'A5' }],
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 },
    properties: { defaultRowHeight: 18 },
  });

  const lastColLetter = ws.getColumn(ALL_COLUMNS.length).letter;
  ws.columns = ALL_COLUMNS.map((c) => ({ key: c.key, width: c.width }));

  // 타이틀
  ws.mergeCells(`A1:${lastColLetter}1`);
  const titleCell = ws.getCell('A1');
  titleCell.value = 'AInspire × RefPod 레퍼런스 시트';
  titleCell.font = { name: 'Malgun Gothic', size: 16, bold: true, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb('1A1530') } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(1).height = 34;

  ws.mergeCells(`A2:${lastColLetter}2`);
  const noteCell = ws.getCell('A2');
  noteCell.value = `총 ${refs.length}개 · 내보낸 시각 ${formatDateTime(new Date())} · 원본 10개 컬럼 + 확장 8개 컬럼 · 로컬 썸네일은 이미지로 삽입됩니다`;
  noteCell.font = { name: 'Malgun Gothic', size: 9.5, color: { argb: argb('6A6388') } };
  noteCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb('F6F3FC') } };
  noteCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(2).height = 22;
  ws.getRow(3).height = 6;

  // 헤더
  const headerRow = ws.getRow(4);
  ALL_COLUMNS.forEach((col, idx) => {
    const cell = headerRow.getCell(idx + 1);
    cell.value = col.header;
    cell.font = { name: 'Malgun Gothic', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb('6020FF') } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: argb('7A45FF') } },
      left: { style: 'thin', color: { argb: argb('7A45FF') } },
      bottom: { style: 'medium', color: { argb: argb('1A1530') } },
      right: { style: 'thin', color: { argb: argb('7A45FF') } },
    };
  });
  headerRow.height = 32;

  const border = {
    top: { style: 'thin', color: { argb: argb('E7E1F3') } },
    left: { style: 'thin', color: { argb: argb('E7E1F3') } },
    bottom: { style: 'thin', color: { argb: argb('E7E1F3') } },
    right: { style: 'thin', color: { argb: argb('E7E1F3') } },
  };

  for (let i = 0; i < refs.length; i++) {
    const ref = refs[i];
    const rowData = refToRow(ref);
    const rowNumber = 5 + i;
    const row = ws.getRow(rowNumber);
    const hasReport = Boolean(ref.report && ref.report.trim());
    row.height = hasReport ? 112 : 84;
    const zebra = i % 2 === 1;

    ALL_COLUMNS.forEach((col, idx) => {
      const cell = row.getCell(idx + 1);
      let value = rowData[col.key];
      if (col.key === 'thumb') {
        value = '';
      } else if (col.key === 'url' && /^https?:\/\//i.test(rowData.url)) {
        value = { text: rowData.url, hyperlink: rowData.url, tooltip: '레퍼런스 페이지 열기' };
      }
      cell.value = value === undefined ? '' : value;
      cell.font = {
        name: col.key === 'prompt_directive' ? 'Consolas' : 'Malgun Gothic',
        size: col.key === 'report' ? 9 : 9.5,
        color: { argb: argb(col.key === 'url' ? '4F17E0' : '2A2345') },
        underline: col.key === 'url' && /^https?:\/\//i.test(rowData.url) ? true : undefined,
      };
      cell.alignment = {
        vertical: 'top',
        horizontal: ['no', 'favorite_mark', 'analysis_mode_label'].includes(col.key) ? 'center' : 'left',
        wrapText: true,
      };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(zebra ? 'FAF8FF' : 'FFFFFF') } };
      cell.border = border;
    });

    // 로컬 썸네일 이미지 삽입
    const thumbUrl = ref.thumbnail || '';
    const thumbPath = mediaDir && thumbUrl.startsWith('/media/') ? mediaUrlToFilePath(thumbUrl, mediaDir) : null;
    const ext = thumbPath ? path.extname(thumbPath).toLowerCase() : '';
    if (thumbPath && fs.existsSync(thumbPath) && IMAGE_EXT_MIME[ext]) {
      try {
        const extension = ext === '.jpg' || ext === '.jpeg' ? 'jpeg' : ext.slice(1);
        const imageId = workbook.addImage({ filename: thumbPath, extension });
        ws.addImage(imageId, {
          tl: { col: 3 + 0.1, row: rowNumber - 1 + 0.07 },
          ext: { width: 164, height: 92 },
          editAs: 'oneCell',
        });
        const thumbCell = row.getCell(4);
        thumbCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb('1A1530') } };
      } catch {
        row.getCell(4).value = thumbUrl;
      }
    } else if (thumbUrl) {
      row.getCell(4).value = thumbUrl;
    }
  }

  const lastRow = Math.max(4, 4 + refs.length);
  ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: lastRow, column: ALL_COLUMNS.length } };

  // 6축 가이드 시트
  const guide = workbook.addWorksheet('6축 가이드');
  guide.columns = [{ width: 24 }, { width: 34 }, { width: 20 }, { width: 44 }];
  guide.mergeCells('A1:D1');
  const gTitle = guide.getCell('A1');
  gTitle.value = 'RefPod 6축 분석 프레임워크';
  gTitle.font = { name: 'Malgun Gothic', size: 15, bold: true, color: { argb: 'FFFFFFFF' } };
  gTitle.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb('1A1530') } };
  gTitle.alignment = { vertical: 'middle', indent: 1 };
  guide.getRow(1).height = 32;
  const guideHeader = ['축', '무엇을 보는가', '영문 키', '재현 키워드 예시'];
  guideHeader.forEach((h, idx) => {
    const c = guide.getRow(3).getCell(idx + 1);
    c.value = h;
    c.font = { name: 'Malgun Gothic', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb('6020FF') } };
    c.alignment = { vertical: 'middle', horizontal: 'center' };
  });
  guide.getRow(3).height = 24;
  const examples = {
    lighting: 'blue hour, neon backlight, volumetric haze',
    texture: 'wet asphalt texture, 35mm film grain, soft halation',
    camera: 'low angle, 35mm shallow depth of field, negative space',
    vfx: 'neon reflection simulation, layered rain streaks',
    color: 'teal & orange grade, deep navy shadows',
    textcg: 'thin wide-tracked sans serif, subtle neon text glow',
  };
  AXES.forEach((a, idx) => {
    const r = guide.getRow(4 + idx);
    r.getCell(1).value = a.full;
    r.getCell(2).value = a.desc;
    r.getCell(3).value = a.key;
    r.getCell(4).value = examples[a.key] || '';
    r.height = 24;
    r.eachCell((cell) => {
      cell.font = { name: 'Malgun Gothic', size: 10, color: { argb: argb('2A2345') } };
      cell.alignment = { vertical: 'middle', wrapText: true };
      cell.border = border;
    });
  });
  guide.getCell('A11').value = '작성 원칙';
  guide.getCell('A11').font = { name: 'Malgun Gothic', size: 11, bold: true, color: { argb: argb('6020FF') } };
  const principles = [
    '감상문 금지 — 생성형 AI 프롬프트에 바로 이식할 지시어 중심으로 작성',
    '리포트 순서: 헤더 메타 → 컷 구조표 → ①~⑥ (불릿 + 재현 키워드) → 한 줄 총평(핵심 자산 3개)',
    '화면에서 확인되지 않은 디테일은 (추정) 표기 · 한국어 보고서 + 영문 재현 키워드 유지',
  ];
  principles.forEach((p, idx) => {
    const c = guide.getCell(12 + idx, 1);
    c.value = `• ${p}`;
    guide.mergeCells(12 + idx, 1, 12 + idx, 4);
    c.font = { name: 'Malgun Gothic', size: 10, color: { argb: argb('2A2345') } };
    c.alignment = { vertical: 'middle', wrapText: true };
    guide.getRow(12 + idx).height = 22;
  });

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
}

function buildBackupZip({ db, configStore, mediaDir }) {
  const zip = new AdmZip();
  const refs = db.listAllRefs();
  const exportedAt = new Date().toISOString();
  const manifest = {
    app: 'RefPod',
    formatVersion: 1,
    exportedAt,
    referenceCount: refs.length,
    includesApiKeys: false,
    note: 'API 키는 보안상 백업에 포함되지 않습니다. 복원 후 설정에서 다시 입력해 주세요.',
  };
  zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'));
  zip.addFile('references.json', Buffer.from(JSON.stringify(refs, null, 2), 'utf8'));
  zip.addFile(
    'settings-public.json',
    Buffer.from(JSON.stringify(configStore.getPublic(), null, 2), 'utf8')
  );

  let mediaCount = 0;
  try {
    for (const name of fs.readdirSync(mediaDir)) {
      if (name.startsWith('.')) continue;
      const filePath = path.join(mediaDir, name);
      try {
        const stat = fs.statSync(filePath);
        if (!stat.isFile()) continue;
        zip.addLocalFile(filePath, 'media', name);
        mediaCount += 1;
      } catch {
        // ignore
      }
    }
  } catch {
    // media dir may be empty
  }
  manifest.mediaCount = mediaCount;
  zip.updateFile('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'));
  return { buffer: zip.toBuffer(), manifest };
}

function restoreBackupZip(buffer, options) {
  const { db, mediaDir, mode = 'merge' } = options;
  if (mode !== 'merge' && mode !== 'replace') {
    const err = new Error('복원 방식은 merge 또는 replace만 가능해요.');
    err.code = 'VALIDATION_ERROR';
    err.status = 400;
    throw err;
  }
  let zip;
  try {
    zip = new AdmZip(buffer);
  } catch {
    const err = new Error('ZIP 파일을 읽지 못했어요. RefPod에서 내려받은 백업 파일인지 확인해 주세요.');
    err.code = 'INVALID_BACKUP';
    err.status = 400;
    throw err;
  }
  const refEntry = zip.getEntry('references.json');
  if (!refEntry) {
    const err = new Error('백업 파일 안에 references.json이 없어요. RefPod 백업 ZIP인지 확인해 주세요.');
    err.code = 'INVALID_BACKUP';
    err.status = 400;
    throw err;
  }
  let rawRefs;
  try {
    rawRefs = JSON.parse(refEntry.getData().toString('utf8'));
  } catch {
    const err = new Error('백업의 references.json을 해석하지 못했어요.');
    err.code = 'INVALID_BACKUP';
    err.status = 400;
    throw err;
  }
  if (!Array.isArray(rawRefs)) {
    const err = new Error('백업 데이터 형식이 올바르지 않아요.');
    err.code = 'INVALID_BACKUP';
    err.status = 400;
    throw err;
  }
  if (rawRefs.length > 10000) {
    const err = new Error('한 번에 복원할 수 있는 레퍼런스 수(10,000개)를 초과했어요.');
    err.code = 'VALIDATION_ERROR';
    err.status = 400;
    throw err;
  }

  const mediaEntries = zip.getEntries().filter((entry) => {
    if (entry.isDirectory) return false;
    const m = entry.entryName.match(/^media\/([A-Za-z0-9._-]+)$/);
    return Boolean(m) && m[1] !== '.' && m[1] !== '..';
  });

  fs.mkdirSync(mediaDir, { recursive: true });
  let mediaRestored = 0;
  const restored = db.transaction(() => {
    if (mode === 'replace') {
      db.deleteAllRefs();
      try {
        for (const name of fs.readdirSync(mediaDir)) {
          const fp = path.join(mediaDir, name);
          try {
            if (fs.statSync(fp).isFile()) fs.unlinkSync(fp);
          } catch {
            // ignore
          }
        }
      } catch {
        // ignore
      }
    }
    for (const entry of mediaEntries) {
      const name = entry.entryName.slice('media/'.length);
      const target = path.resolve(mediaDir, name);
      const root = path.resolve(mediaDir) + path.sep;
      if (!target.startsWith(root)) continue;
      fs.writeFileSync(target, entry.getData());
      mediaRestored += 1;
    }

    // 백업의 references.json은 원래 No. 순서(id 오름차순)로 저장되어 있으므로 그 순서를 그대로 보존한다.
    const ordered = rawRefs
      .map((raw, index) => ({ raw, index }))
      .sort((a, b) => {
        const na = a.raw && Number.isFinite(Number(a.raw.no)) ? Number(a.raw.no) : a.index + 1;
        const nb = b.raw && Number.isFinite(Number(b.raw.no)) ? Number(b.raw.no) : b.index + 1;
        return na - nb || a.index - b.index;
      })
      .map((item) => item.raw);
    const isSafeHttp = (u) => /^https?:\/\//i.test(String(u || ''));
    const isSafeMedia = (u) => /^\/media\/[A-Za-z0-9._-]+$/.test(String(u || '')) || isSafeHttp(u);
    let imported = 0;
    for (const raw of ordered) {
      if (!raw || typeof raw !== 'object') continue;
      const captures = Array.isArray(raw.captures)
        ? raw.captures
            .filter((c) => c && typeof c === 'object' && typeof c.url === 'string' && c.url && isSafeMedia(c.url))
            .map((c) => ({
              id: typeof c.id === 'string' && c.id ? c.id : 'cap_' + crypto.randomUUID().slice(0, 10),
              url: c.url,
              type: c.type === 'video' ? 'video' : 'image',
              name: typeof c.name === 'string' ? c.name.slice(0, 300) : '',
              addedAt: typeof c.addedAt === 'string' ? c.addedAt : new Date().toISOString(),
            }))
        : [];
      const localExists = (u) => {
        if (!u.startsWith('/media/')) return isSafeHttp(u);
        const fp = mediaUrlToFilePath(u, mediaDir);
        return Boolean(fp) && fs.existsSync(fp);
      };
      const validCaptures = captures.filter((c) => localExists(c.url));
      let thumbnail = typeof raw.thumbnail === 'string' && isSafeMedia(raw.thumbnail) ? raw.thumbnail : '';
      if (thumbnail.startsWith('/media/') && !localExists(thumbnail)) thumbnail = '';

      db.createRef({
        source: SOURCE_KEYS.includes(raw.source) ? raw.source : 'other',
        url: isSafeHttp(raw.url) ? raw.url : '',
        title: typeof raw.title === 'string' ? raw.title : '',
        thumbnail,
        captures: validCaptures,
        axes: normalizeAxes(raw.axes || []),
        keywords: typeof raw.keywords === 'string' ? raw.keywords : '',
        why: typeof raw.why === 'string' ? raw.why : '',
        prompt_directive: typeof raw.prompt_directive === 'string' ? raw.prompt_directive : '',
        report: typeof raw.report === 'string' ? raw.report : '',
        memo: typeof raw.memo === 'string' ? raw.memo : '',
        tags: Array.isArray(raw.tags) ? raw.tags.filter((t) => typeof t === 'string').slice(0, 30) : [],
        favorite: Boolean(raw.favorite),
        analysis_mode: typeof raw.analysis_mode === 'string' ? raw.analysis_mode : '',
        analysis_model: typeof raw.analysis_model === 'string' ? raw.analysis_model : '',
        analyzed_at: typeof raw.analyzed_at === 'string' ? raw.analyzed_at : '',
        meta: raw.meta && typeof raw.meta === 'object' && !Array.isArray(raw.meta) ? raw.meta : {},
        created_at: typeof raw.created_at === 'string' ? raw.created_at : new Date().toISOString(),
        updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : new Date().toISOString(),
      });
      imported += 1;
    }
    return imported;
  });

  db.setMeta('seeded', '1');
  return {
    mode,
    imported: restored,
    mediaRestored,
    total: db.countRefs(),
  };
}

module.exports = {
  BASE_COLUMNS,
  EXTRA_COLUMNS,
  ALL_COLUMNS,
  formatDateTime,
  formatDateOnly,
  stampForFile,
  refToRow,
  toCsv,
  toTsv,
  buildXlsx,
  buildBackupZip,
  restoreBackupZip,
};
