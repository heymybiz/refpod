import {
  SOURCES,
  SOURCE_MAP,
  AXES,
  AXIS_MAP,
  PROVIDER_ORDER,
  PROVIDER_META,
  sourceLabel,
  axisLabel,
  parseYouTubeId,
  detectSourceClient,
  hostOf,
} from './constants.js';
import { escapeHtml, renderMarkdown, stripMarkdown } from './markdown.js';

/* ==========================================================================
   Helpers & State
   ========================================================================== */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const icon = (name, cls = '') => `<svg class="icon ${cls}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;

const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.gif'];
const VIDEO_EXTS = ['.mp4', '.mov', '.webm', '.m4v'];
const ALLOWED_EXTS = [...IMAGE_EXTS, ...VIDEO_EXTS];
const MAX_UPLOAD_MB = 400;

const state = {
  items: [],
  facets: { total: 0, favorites: 0, analyzed: 0, sources: {}, axes: {} },
  filters: { search: '', source: 'all', axis: 'all', favorite: false, sort: 'newest' },
  view: localStorage.getItem('refpod-view') === 'sheet' ? 'sheet' : 'wallet',
  settings: null,
  health: null,
  loading: false,
  initialLoaded: false,
  loadSeq: 0,
  detail: null,
  modal: null,
  collecting: false,
  quickBusy: false,
  exportOpen: false,
  dragDepth: 0,
  pendingSheetRefresh: false,
};

let detailSaveChain = Promise.resolve();
let quietRefreshTimer = null;
let searchDebounceTimer = null;
let axisPopoverState = null;
let toastCounter = 0;

function pad2(n) {
  return String(n).padStart(2, '0');
}

function extOf(name) {
  const s = String(name || '');
  const i = s.lastIndexOf('.');
  return i >= 0 ? s.slice(i).toLowerCase() : '';
}

function fileKind(file) {
  const ext = extOf(file && file.name);
  if (IMAGE_EXTS.includes(ext)) return 'image';
  if (VIDEO_EXTS.includes(ext)) return 'video';
  if (file && typeof file.type === 'string') {
    if (file.type.startsWith('image/') && file.type !== 'image/svg+xml') return 'image';
    if (file.type.startsWith('video/')) return 'video';
  }
  return null;
}

function formatCardDate(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  if (d.getFullYear() === now.getFullYear()) return `${pad2(d.getMonth() + 1)}.${pad2(d.getDate())}`;
  return `${d.getFullYear()}.${pad2(d.getMonth() + 1)}.${pad2(d.getDate())}`;
}

function formatFullDate(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.getFullYear()}.${pad2(d.getMonth() + 1)}.${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function timestampForFile() {
  const d = new Date();
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}_${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
}

function sanitizeFilename(name) {
  return (
    String(name || '')
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 64) || 'RefPod_report'
  );
}

function findRef(id) {
  const num = Number(id);
  return state.items.find((r) => r.id === num) || null;
}

async function api(path, options = {}) {
  const { method = 'GET', body, formData } = options;
  const init = { method, headers: {} };
  if (formData) init.body = formData;
  else if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(path, init);
  } catch {
    const err = new Error('로컬 RefPod 서버에 연결하지 못했어요. 서버가 실행 중인지 확인해 주세요.');
    err.code = 'NETWORK_ERROR';
    throw err;
  }
  const ct = res.headers.get('content-type') || '';
  let data = null;
  if (ct.includes('application/json')) {
    try {
      data = await res.json();
    } catch {
      data = null;
    }
  } else {
    data = await res.text();
  }
  if (!res.ok) {
    const err = new Error((data && data.error) || `요청을 처리하지 못했어요. (HTTP ${res.status})`);
    err.code = data && data.code;
    err.status = res.status;
    err.detail = data && data.detail;
    throw err;
  }
  return data;
}

async function copyText(text) {
  const value = String(text === null || text === undefined ? '' : text);
  if (!value) return false;
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      // fall through to legacy fallback
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, value.length);
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/* ==========================================================================
   Toast
   ========================================================================== */

function toast(message, type = 'info', duration = 2800) {
  const root = $('#toastRoot');
  if (!root) return;
  const id = ++toastCounter;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.dataset.toastId = String(id);
  while (root.children.length >= 3) root.firstElementChild.remove();
  const ic = type === 'success' ? 'check' : type === 'error' || type === 'warning' ? 'alert' : 'info';
  el.innerHTML = `${icon(ic, 'toast-icon')}<span class="toast-msg"></span>`;
  el.querySelector('.toast-msg').textContent = String(message || '');
  root.appendChild(el);
  const ttl = type === 'error' ? 4600 : duration;
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 240);
  }, ttl);
}

/* ==========================================================================
   Theme
   ========================================================================== */

function getTheme() {
  return localStorage.getItem('refpod-theme') === 'dark' ? 'dark' : 'light';
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const use = $('#themeIconUse');
  if (use) use.setAttribute('href', theme === 'dark' ? '#i-sun' : '#i-moon');
  const btn = $('#themeToggle');
  if (btn) {
    btn.title = theme === 'dark' ? '라이트 모드로 전환' : '다크 모드로 전환';
    btn.setAttribute('aria-label', btn.title);
  }
}

/* ==========================================================================
   List Loading & Rendering
   ========================================================================== */

function filterQueryString() {
  const params = new URLSearchParams();
  if (state.filters.search) params.set('search', state.filters.search);
  if (state.filters.source !== 'all') params.set('source', state.filters.source);
  if (state.filters.axis !== 'all') params.set('axis', state.filters.axis);
  if (state.filters.favorite) params.set('favorite', '1');
  params.set('sort', state.filters.sort);
  return params.toString();
}

function renderSkeletons() {
  const grid = $('#walletView');
  grid.hidden = false;
  grid.innerHTML = Array.from({ length: 4 })
    .map(
      () => `
      <div class="skeleton-card" aria-hidden="true">
        <div class="sk sk-media"></div>
        <div class="sk-body">
          <div class="sk sk-line w40"></div>
          <div class="sk sk-line w90"></div>
          <div class="sk sk-line w70"></div>
          <div class="sk sk-line box"></div>
        </div>
      </div>`
    )
    .join('');
}

function setListLoading(loading) {
  state.loading = loading;
  if (state.initialLoaded) {
    if (state.view === 'wallet') $('#walletView').classList.toggle('is-loading', loading);
    else $('#sheetBody').style.opacity = loading ? '0.55' : '';
  }
  const countEl = $('#resultCount');
  if (countEl && loading) countEl.textContent = '불러오는 중…';
}

async function loadReferences({ initial = false, silent = false } = {}) {
  const seq = ++state.loadSeq;
  if (initial && !state.initialLoaded) renderSkeletons();
  if (!silent) setListLoading(true);
  try {
    const data = await api(`/api/references?${filterQueryString()}`);
    if (seq !== state.loadSeq) return;
    state.items = Array.isArray(data.items) ? data.items : [];
    state.facets = data.facets || state.facets;
    state.initialLoaded = true;
    renderAll();
  } catch (err) {
    if (seq !== state.loadSeq) return;
    if (initial && !state.initialLoaded) {
      state.initialLoaded = true;
      state.items = [];
      renderAll();
      const empty = $('#emptyState');
      empty.hidden = false;
      empty.innerHTML = `
        <div class="empty-ic">${icon('alert')}</div>
        <h3>레퍼런스를 불러오지 못했어요</h3>
        <p>${escapeHtml(err.message)}</p>
        <div class="empty-actions"><button class="btn btn-primary" id="retryLoadBtn" type="button">${icon('refresh')} 다시 시도</button></div>`;
      const retry = $('#retryLoadBtn');
      if (retry) retry.addEventListener('click', () => loadReferences({ initial: true }));
    } else if (!silent) {
      toast(err.message, 'error');
    }
  } finally {
    if (seq === state.loadSeq && !silent) setListLoading(false);
  }
}

function hasActiveInlineEdit() {
  return Boolean(document.querySelector('#sheetBody .inline-input, #sheetBody .inline-textarea'));
}

function scheduleQuietRefresh(delay = 240) {
  clearTimeout(quietRefreshTimer);
  quietRefreshTimer = setTimeout(() => {
    if (hasActiveInlineEdit()) {
      state.pendingSheetRefresh = true;
      return;
    }
    loadReferences({ silent: true });
  }, delay);
}

function renderAll() {
  renderStats();
  renderChips();
  updateModePill();
  const scroll = captureSheetScroll();
  renderContentHead();
  renderView();
  restoreSheetScroll(scroll);
}

function captureSheetScroll() {
  const el = $('#sheetScroll');
  return el ? { left: el.scrollLeft, top: el.scrollTop } : null;
}

function restoreSheetScroll(scroll) {
  if (!scroll || state.view !== 'sheet') return;
  const el = $('#sheetScroll');
  if (!el) return;
  el.scrollLeft = scroll.left;
  el.scrollTop = scroll.top;
}

function renderStats() {
  const f = state.facets || {};
  const total = $('#totalStat');
  const fav = $('#favStat');
  const analyzed = $('#analyzedStat');
  if (total) total.textContent = f.total ?? 0;
  if (fav) fav.textContent = f.favorites ?? 0;
  if (analyzed) analyzed.textContent = f.analyzed ?? 0;
}

function updateModePill() {
  const pill = $('#modePill');
  const text = $('#modePillText');
  if (!pill || !text) return;
  const manual = state.settings && state.settings.mode === 'manual';
  pill.classList.toggle('manual', Boolean(manual));
  text.textContent = manual ? '무료 수동 모드' : 'AI 자동 분석';
  const active = state.settings && state.settings.providers && state.settings.providers[state.settings.provider];
  pill.title = manual
    ? '무료 수동 모드 · 클릭해서 분석 방식 변경'
    : `AI 자동 분석 · ${active ? active.label + ' / ' + active.model : ''} · 클릭해서 설정`;
}

function chipHtml({ label, count, active, attr, dot, zero, title }) {
  return `<button type="button" class="chip ${active ? 'active' : ''} ${zero ? 'zero' : ''}" ${attr} title="${escapeHtml(title || label)}">
    ${dot ? `<span class="src-dot src-${dot}"></span>` : ''}
    <span>${escapeHtml(label)}</span><span class="cnt">${count}</span>
  </button>`;
}

function renderChips() {
  const f = state.facets || { sources: {}, axes: {}, total: 0 };
  const sources = f.sources || {};
  const axes = f.axes || {};
  const total = f.total || 0;

  const sourceChips = [
    chipHtml({
      label: '전체',
      count: total,
      active: state.filters.source === 'all',
      attr: 'data-source-filter="all"',
      zero: total === 0,
    }),
    ...SOURCES.map((s) =>
      chipHtml({
        label: s.label,
        count: sources[s.key] || 0,
        active: state.filters.source === s.key,
        attr: `data-source-filter="${s.key}"`,
        dot: s.key,
        zero: !(sources[s.key] || 0),
      })
    ),
  ];
  const sourceWrap = $('#sourceChips');
  if (sourceWrap) sourceWrap.innerHTML = sourceChips.join('');

  const axisChips = [
    chipHtml({
      label: '전체',
      count: total,
      active: state.filters.axis === 'all',
      attr: 'data-axis-filter="all"',
      zero: total === 0,
    }),
    ...AXES.map((a) =>
      chipHtml({
        label: a.full,
        count: axes[a.key] || 0,
        active: state.filters.axis === a.key,
        attr: `data-axis-filter="${a.key}"`,
        zero: !(axes[a.key] || 0),
        title: a.desc,
      })
    ),
  ];
  const axisWrap = $('#axisChips');
  if (axisWrap) axisWrap.innerHTML = axisChips.join('');

  const favBtn = $('#favFilter');
  if (favBtn) {
    favBtn.classList.toggle('active', state.filters.favorite);
    const use = favBtn.querySelector('use');
    if (use) use.setAttribute('href', state.filters.favorite ? '#i-star-fill' : '#i-star');
  }
  const searchInput = $('#searchInput');
  if (searchInput && searchInput.value !== state.filters.search) searchInput.value = state.filters.search;
  const clearBtn = $('#searchClear');
  if (clearBtn) clearBtn.hidden = !state.filters.search;
  const sortSelect = $('#sortSelect');
  if (sortSelect && sortSelect.value !== state.filters.sort) sortSelect.value = state.filters.sort;
}

function hasActiveFilters() {
  return Boolean(
    state.filters.search ||
      state.filters.source !== 'all' ||
      state.filters.axis !== 'all' ||
      state.filters.favorite
  );
}

function renderContentHead() {
  const titleEl = $('#listTitle');
  const countEl = $('#resultCount');
  const total = state.facets.total || 0;
  const count = state.items.length;
  let title = '레퍼런스 지갑';
  if (state.filters.search) title = `“${state.filters.search}” 검색 결과`;
  else if (state.filters.favorite) title = '즐겨찾기';
  else if (state.filters.source !== 'all') title = `${sourceLabel(state.filters.source)} 레퍼런스`;
  else if (state.filters.axis !== 'all') title = `${axisLabel(state.filters.axis)} 레퍼런스`;
  if (titleEl) titleEl.textContent = title;
  if (countEl) {
    countEl.innerHTML =
      count === total
        ? `<b>${count}</b>개의 레퍼런스`
        : `<b>${count}</b>개 표시 중 · 전체 ${total}개`;
  }
  $$('.view-btn').forEach((btn) => {
    const active = btn.dataset.view === state.view;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });
}

function renderView() {
  const wallet = $('#walletView');
  const sheet = $('#sheetView');
  const empty = $('#emptyState');
  if (!state.initialLoaded) return;
  if (!state.items.length) {
    wallet.hidden = true;
    wallet.innerHTML = '';
    sheet.hidden = true;
    empty.hidden = false;
    renderEmptyState();
    return;
  }
  empty.hidden = true;
  if (state.view === 'wallet') {
    sheet.hidden = true;
    wallet.hidden = false;
    renderWallet();
  } else {
    wallet.hidden = true;
    sheet.hidden = false;
    renderSheet();
  }
}

function renderEmptyState() {
  const empty = $('#emptyState');
  const total = state.facets.total || 0;
  if (!total) {
    empty.innerHTML = `
      <div class="empty-ic">${icon('wallet')}</div>
      <h3>지갑이 비어 있어요</h3>
      <p>URL을 붙여넣거나, 캡처 이미지를 <b>Ctrl+V</b>로 붙여넣어 첫 레퍼런스를 담아보세요.<br>이미지·영상 파일을 끌어다 놓아도 바로 저장됩니다.</p>
      <div class="empty-actions">
        <button class="btn btn-primary" type="button" data-empty-action="focus-url">${icon('link')} URL 입력하기</button>
        <button class="btn btn-outline" type="button" data-empty-action="pick-files">${icon('upload')} 파일 추가</button>
      </div>`;
  } else {
    empty.innerHTML = `
      <div class="empty-ic">${icon('search')}</div>
      <h3>조건에 맞는 레퍼런스가 없어요</h3>
      <p>검색어나 출처·6축 필터를 바꿔서 다시 찾아보세요.<br>전체 ${total}개의 레퍼런스가 지갑에 담겨 있어요.</p>
      <div class="empty-actions">
        <button class="btn btn-primary" type="button" data-empty-action="reset-filters">${icon('refresh')} 필터 초기화</button>
        <button class="btn btn-outline" type="button" data-empty-action="focus-url">${icon('plus')} 새 레퍼런스 수집</button>
      </div>`;
  }
}

function axisBadgesHtml(axes, mutedPlaceholder = '축 미지정') {
  const keys = Array.isArray(axes) ? axes : [];
  if (!keys.length) return `<span class="axis-badge muted">${escapeHtml(mutedPlaceholder)}</span>`;
  return keys.map((k) => `<span class="axis-badge">${escapeHtml(axisLabel(k))}</span>`).join('');
}

/* --------------------------------- Wallet -------------------------------- */

function renderWallet() {
  const grid = $('#walletView');
  const cards = state.items.map((ref, i) => {
    const displayTitle = ref.title || ref.keywords || '제목 없는 레퍼런스';
    const keywordsLine = ref.title ? ref.keywords || '' : '';
    const whyLine = ref.why || '왜 골랐는지 한 줄을 적어보세요';
    const hasThumb = Boolean(ref.thumbnail);
    const captureCount = (ref.captures || []).length;
    const hasVideo = (ref.captures || []).some((c) => c.type === 'video');
    const prompt = (ref.prompt_directive || '').trim();
    const tags = (ref.tags || []).map((t) => `#${t}`).join(' ');
    const placeholderText = ref.source === 'local' ? '이미지를 붙여넣어 보세요' : '미리보기 이미지가 없어요';
    return `
      <article class="ref-card" data-id="${ref.id}" tabindex="0" role="button" aria-label="${escapeHtml(displayTitle)} 상세 보기" style="--i:${Math.min(i, 12)}">
        <div class="card-media">
          <div class="card-placeholder">${icon(hasVideo ? 'video' : 'image')}<span>${escapeHtml(placeholderText)}</span></div>
          ${hasThumb ? `<img class="card-img" src="${escapeHtml(ref.thumbnail)}" alt="" loading="lazy">` : ''}
          <div class="card-shade"></div>
          <span class="badge source-badge"><span class="src-dot src-${ref.source}"></span>${escapeHtml(sourceLabel(ref.source))}</span>
          <button type="button" class="fav-btn ${ref.favorite ? 'active' : ''}" data-action="favorite" data-id="${ref.id}" title="${ref.favorite ? '즐겨찾기 해제' : '즐겨찾기 추가'}" aria-label="즐겨찾기" aria-pressed="${ref.favorite ? 'true' : 'false'}">${icon(ref.favorite ? 'star-fill' : 'star')}</button>
          <span class="no-tag">No. ${pad2(ref.no ?? ref.id)}</span>
          ${captureCount ? `<span class="media-count">${icon(hasVideo ? 'video' : 'image')}${captureCount}</span>` : ''}
        </div>
        <div class="card-body">
          <div class="card-axes">${axisBadgesHtml(ref.axes)}</div>
          <h3 class="card-title">${escapeHtml(displayTitle)}</h3>
          ${keywordsLine ? `<p class="card-keywords">${escapeHtml(keywordsLine)}</p>` : ''}
          <p class="card-why ${ref.why ? '' : 'empty'}">${escapeHtml(whyLine)}</p>
          <div class="prompt-box">
            <span class="prompt-label">PROMPT</span>
            <p class="prompt-text ${prompt ? '' : 'empty'}" title="${escapeHtml(prompt)}">${escapeHtml(prompt || '프롬프트 지시어 없음')}</p>
            <button type="button" class="copy-mini" data-action="copy-prompt" data-id="${ref.id}" title="프롬프트 지시어 복사" aria-label="프롬프트 지시어 복사">${icon('copy')}</button>
          </div>
        </div>
        <div class="card-foot">
          <span class="card-tags">${escapeHtml(tags || '태그 없음')}</span>
          <span class="card-date">${escapeHtml(formatCardDate(ref.created_at))}</span>
        </div>
      </article>`;
  });
  grid.innerHTML = cards.join('');
}

/* ---------------------------------- Sheet -------------------------------- */

function capturesCellHtml(ref) {
  const caps = ref.captures || [];
  if (!caps.length) {
    return `<span class="capture-mini">${icon('plus')}</span><span class="cap-count">추가</span>`;
  }
  const preview = caps.slice(0, 2).map((c) => {
    if (c.type === 'video') return `<span class="capture-mini">${icon('video')}</span>`;
    return `<span class="capture-mini"><img src="${escapeHtml(c.url)}" alt="" loading="lazy"></span>`;
  });
  return `${preview.join('')}${caps.length > 2 ? `<span class="cap-count">+${caps.length - 2}</span>` : ''}<span class="cap-count">${caps.length}컷</span>`;
}

function renderSheet() {
  const body = $('#sheetBody');
  if (!body) return;
  const rows = state.items.map((ref) => {
    const reportPreview = ref.report ? stripMarkdown(ref.report).slice(0, 560) : '';
    const sourceOptions = SOURCES.map(
      (s) => `<option value="${s.key}" ${ref.source === s.key ? 'selected' : ''}>${escapeHtml(s.label)}</option>`
    ).join('');
    return `
      <tr data-id="${ref.id}">
        <td>
          <div class="no-cell">
            <button type="button" class="star-cell ${ref.favorite ? 'active' : ''}" data-action="favorite" data-id="${ref.id}" title="${ref.favorite ? '즐겨찾기 해제' : '즐겨찾기 추가'}" aria-label="즐겨찾기">${icon(ref.favorite ? 'star-fill' : 'star')}</button>
            <span class="no-num">${pad2(ref.no ?? ref.id)}</span>
          </div>
        </td>
        <td><select class="inline-source" data-source-select="${ref.id}" aria-label="출처 변경">${sourceOptions}</select></td>
        <td>
          <div class="cell-editable url-text ${ref.url ? '' : 'empty'}" data-field="url" data-id="${ref.id}" title="클릭해서 URL 수정">${escapeHtml(ref.url || 'URL 없음')}</div>
          ${ref.url ? `<div class="cell-tools"><a class="cell-icon-btn" href="${escapeHtml(ref.url)}" target="_blank" rel="noopener noreferrer" title="새 창에서 열기" aria-label="새 창에서 열기">${icon('external')}</a></div>` : ''}
        </td>
        <td>
          <button type="button" class="thumb-cell ${ref.thumbnail ? '' : 'empty'}" data-action="open" data-id="${ref.id}" title="상세 열기">
            ${ref.thumbnail ? `<img src="${escapeHtml(ref.thumbnail)}" alt="" loading="lazy">` : '이미지 없음'}
          </button>
        </td>
        <td>
          <button type="button" class="captures-cell" data-action="open" data-id="${ref.id}" title="상세에서 미디어 보기">
            ${capturesCellHtml(ref)}
          </button>
        </td>
        <td>
          <button type="button" class="axis-cell" data-action="edit-axes" data-id="${ref.id}" title="클릭해서 축 선택">
            ${(ref.axes || []).length ? axisBadgesHtml(ref.axes) : '<span class="placeholder">축 선택</span>'}
          </button>
        </td>
        <td><div class="cell-editable ${ref.keywords ? '' : 'empty'}" data-field="keywords" data-id="${ref.id}" title="클릭해서 수정">${escapeHtml(ref.keywords || '키워드 입력')}</div></td>
        <td><div class="cell-editable ${ref.why ? '' : 'empty'}" data-field="why" data-id="${ref.id}" title="클릭해서 수정">${escapeHtml(ref.why || '한 줄 이유 입력')}</div></td>
        <td>
          <div class="cell-editable prompt-text-cell ${ref.prompt_directive ? '' : 'empty'}" data-field="prompt_directive" data-id="${ref.id}" title="클릭해서 수정">${escapeHtml(ref.prompt_directive || '프롬프트 지시어 입력')}</div>
          <div class="cell-tools"><button type="button" class="cell-icon-btn" data-action="copy-prompt" data-id="${ref.id}" title="프롬프트 지시어 복사" aria-label="프롬프트 지시어 복사">${icon('copy')}</button></div>
        </td>
        <td>
          <div class="cell-editable report-text ${ref.report ? '' : 'empty'}" data-field="report" data-id="${ref.id}" title="클릭해서 리포트 원문 수정">${escapeHtml(reportPreview || '리포트 없음 · 클릭해서 입력')}</div>
          <div class="cell-tools"><button type="button" class="cell-icon-btn" data-action="open" data-id="${ref.id}" title="상세에서 리포트 보기" aria-label="상세에서 리포트 보기">${icon('external')}</button></div>
        </td>
      </tr>`;
  });
  body.innerHTML = rows.join('');
}

function markSheetSaved() {
  const el = $('#sheetSaved');
  if (!el) return;
  el.textContent = '✓ 저장됨';
  clearTimeout(markSheetSaved._timer);
  markSheetSaved._timer = setTimeout(() => {
    if (el) el.textContent = '';
  }, 1800);
}

function cellViewForField(ref, field) {
  const id = ref.id;
  if (field === 'url') {
    return `<div class="cell-editable url-text ${ref.url ? '' : 'empty'}" data-field="url" data-id="${id}" title="클릭해서 URL 수정">${escapeHtml(ref.url || 'URL 없음')}</div>`;
  }
  if (field === 'keywords') {
    return `<div class="cell-editable ${ref.keywords ? '' : 'empty'}" data-field="keywords" data-id="${id}" title="클릭해서 수정">${escapeHtml(ref.keywords || '키워드 입력')}</div>`;
  }
  if (field === 'why') {
    return `<div class="cell-editable ${ref.why ? '' : 'empty'}" data-field="why" data-id="${id}" title="클릭해서 수정">${escapeHtml(ref.why || '한 줄 이유 입력')}</div>`;
  }
  if (field === 'prompt_directive') {
    return `<div class="cell-editable prompt-text-cell ${ref.prompt_directive ? '' : 'empty'}" data-field="prompt_directive" data-id="${id}" title="클릭해서 수정">${escapeHtml(ref.prompt_directive || '프롬프트 지시어 입력')}</div>`;
  }
  if (field === 'report') {
    const preview = ref.report ? stripMarkdown(ref.report).slice(0, 560) : '';
    return `<div class="cell-editable report-text ${ref.report ? '' : 'empty'}" data-field="report" data-id="${id}" title="클릭해서 리포트 원문 수정">${escapeHtml(preview || '리포트 없음 · 클릭해서 입력')}</div>`;
  }
  return '';
}

function restoreInlineCell(input, ref, field) {
  if (!input || !input.isConnected) return;
  const html = cellViewForField(ref, field);
  if (!html) return;
  const tmp = document.createElement('div');
  tmp.innerHTML = html;
  const view = tmp.firstElementChild;
  const td = input.closest('td');
  input.replaceWith(view);
  if (field === 'url' && td) {
    let tools = td.querySelector('.cell-tools');
    if (ref.url) {
      if (!tools) {
        tools = document.createElement('div');
        tools.className = 'cell-tools';
        td.appendChild(tools);
      }
      tools.innerHTML = `<a class="cell-icon-btn" href="${escapeHtml(ref.url)}" target="_blank" rel="noopener noreferrer" title="새 창에서 열기" aria-label="새 창에서 열기">${icon('external')}</a>`;
    } else if (tools) {
      tools.remove();
    }
  }
}

function maybeRefreshAfterInlineEdit() {
  if (hasActiveInlineEdit()) {
    state.pendingSheetRefresh = true;
    return;
  }
  if (state.pendingSheetRefresh || hasActiveFilters()) {
    state.pendingSheetRefresh = false;
    loadReferences({ silent: true });
  } else {
    scheduleQuietRefresh(260);
  }
}

function beginInlineEdit(el) {
  if (!el || el.dataset.editing === '1') return;
  const tr = el.closest('tr');
  const id = Number(el.dataset.id || (tr && tr.dataset.id));
  const field = el.dataset.field;
  const ref = findRef(id);
  if (!ref || !field) return;
  const original = ref[field] || '';
  const multiline = field === 'report' || field === 'prompt_directive';
  const input = document.createElement(multiline ? 'textarea' : 'input');
  input.className = multiline ? 'inline-textarea' : 'inline-input';
  if (field === 'prompt_directive') input.classList.add('prompt-edit');
  input.value = original;
  input.dataset.editing = '1';
  input.dataset.id = String(id);
  input.dataset.field = field;
  if (field === 'report') input.rows = 8;
  if (field === 'prompt_directive') input.rows = 3;
  el.replaceWith(input);
  input.focus();
  try {
    input.setSelectionRange(input.value.length, input.value.length);
  } catch {
    // ignore
  }

  let finished = false;
  const cancel = () => {
    if (finished) return;
    finished = true;
    restoreInlineCell(input, findRef(id) || ref, field);
    maybeRefreshAfterInlineEdit();
  };
  const finish = async () => {
    if (finished) return;
    finished = true;
    const value = input.value.trim();
    if (value === original.trim()) {
      restoreInlineCell(input, findRef(id) || ref, field);
      maybeRefreshAfterInlineEdit();
      return;
    }
    try {
      const res = await api(`/api/references/${id}`, { method: 'PATCH', body: { [field]: value } });
      applyUpdatedRef(res.reference);
      markSheetSaved();
      restoreInlineCell(input, res.reference, field);
      maybeRefreshAfterInlineEdit();
    } catch (err) {
      toast(err.message, 'error');
      restoreInlineCell(input, findRef(id) || ref, field);
      maybeRefreshAfterInlineEdit();
    }
  };
  input.addEventListener('blur', finish);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    } else if (e.key === 'Enter') {
      if (!multiline || e.ctrlKey || e.metaKey) {
        e.preventDefault();
        input.blur();
      }
    }
  });
}

/* ---------------------------- Axis popover (sheet) ------------------------ */

function closeAxisPopover() {
  if (axisPopoverState && axisPopoverState.el) axisPopoverState.el.remove();
  axisPopoverState = null;
}

function openAxisPopover(anchor, ref) {
  closeAxisPopover();
  const selected = new Set(ref.axes || []);
  const el = document.createElement('div');
  el.className = 'axis-popover';
  el.innerHTML = `
    <p class="axis-popover-title">대표 축 선택 <span style="font-weight:600;color:var(--muted-2)">· 최대 2개</span></p>
    <div class="axis-popover-opts">
      ${AXES.map(
        (a) => `<button type="button" class="axis-opt ${selected.has(a.key) ? 'selected' : ''}" data-axis-opt="${a.key}">
          <span class="check">${icon('check')}</span><span>${escapeHtml(a.full)}</span>
        </button>`
      ).join('')}
    </div>
    <div class="axis-popover-foot">
      <button type="button" class="btn btn-ghost btn-sm" data-axis-cancel>취소</button>
      <button type="button" class="btn btn-primary btn-sm" data-axis-apply>적용</button>
    </div>`;
  document.body.appendChild(el);
  const rect = anchor.getBoundingClientRect();
  const pw = 252;
  const ph = el.offsetHeight || 320;
  let left = Math.min(rect.left, window.innerWidth - pw - 10);
  left = Math.max(10, left);
  let top = rect.bottom + 6;
  if (top + ph > window.innerHeight - 10) top = Math.max(10, rect.top - ph - 6);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  axisPopoverState = { el, refId: ref.id, selected, anchor };

  el.addEventListener('click', async (e) => {
    const opt = e.target.closest('[data-axis-opt]');
    if (opt) {
      const key = opt.dataset.axisOpt;
      if (selected.has(key)) selected.delete(key);
      else {
        if (selected.size >= 2) {
          toast('대표 축은 최대 2개까지 선택할 수 있어요.', 'info', 2000);
          return;
        }
        selected.add(key);
      }
      opt.classList.toggle('selected', selected.has(key));
      return;
    }
    if (e.target.closest('[data-axis-cancel]')) {
      closeAxisPopover();
      return;
    }
    if (e.target.closest('[data-axis-apply]')) {
      const axes = AXES.map((a) => a.key).filter((k) => selected.has(k));
      const refId = ref.id;
      closeAxisPopover();
      try {
        const res = await api(`/api/references/${refId}`, { method: 'PATCH', body: { axes } });
        applyUpdatedRef(res.reference);
        markSheetSaved();
        await loadReferences({ silent: true });
      } catch (err) {
        toast(err.message, 'error');
      }
    }
  });
}

/* ==========================================================================
   Quick Capture
   ========================================================================== */

function updateUrlBadge(raw) {
  const badge = $('#urlSourceBadge');
  const text = $('#urlSourceText');
  if (!badge || !text) return;
  const value = String(raw || '').trim();
  const src = detectSourceClient(value);
  if (!value) {
    badge.dataset.source = '';
    text.textContent = '자동 감지';
  } else if (src) {
    badge.dataset.source = src;
    text.textContent = sourceLabel(src);
  } else {
    badge.dataset.source = '';
    text.textContent = '자동 감지';
  }
}

async function collectFromUrl() {
  const input = $('#urlInput');
  const btn = $('#collectBtn');
  const btnText = $('#collectBtnText');
  const raw = input.value.trim();
  if (!raw) {
    input.focus();
    toast('URL을 입력하거나 이미지·영상을 추가해 주세요.', 'info');
    return;
  }
  if (state.collecting) return;
  state.collecting = true;
  btn.disabled = true;
  btnText.textContent = '수집 중…';
  btn.querySelector('.icon')?.classList.add('spin-anim');
  try {
    const res = await api('/api/references', { method: 'POST', body: { url: raw } });
    input.value = '';
    updateUrlBadge('');
    await loadReferences({ silent: true });
    const ref = res.reference;
    if (res.duplicate) {
      toast((res.notice && res.notice.message) || '이미 수집한 레퍼런스예요.', 'info');
    } else if (res.notice && res.notice.type === 'warning') {
      toast(res.notice.message, 'warning', 4200);
    } else if (res.notice && res.notice.type === 'info') {
      toast(res.notice.message, 'info', 3600);
    } else if (ref.source === 'youtube') {
      toast('YouTube 레퍼런스를 수집했어요. 플레이어와 썸네일을 준비했어요.', 'success');
    } else {
      toast('레퍼런스를 수집했어요.', 'success');
    }
    await openDetail(ref.id);
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    state.collecting = false;
    btn.disabled = false;
    btnText.textContent = '수집';
    btn.querySelector('.icon')?.classList.remove('spin-anim');
  }
}

async function optimizeImageFile(file) {
  if (!file || !file.type || !file.type.startsWith('image/')) return file;
  if (file.type === 'image/gif') return file;
  try {
    const bitmap = await createImageBitmap(file);
    const maxDim = 2000;
    const needsResize = Math.max(bitmap.width, bitmap.height) > maxDim;
    const needsCompress = file.size > 1.8 * 1024 * 1024;
    if (!needsResize && !needsCompress) {
      bitmap.close();
      return file;
    }
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
    if (!blob) return file;
    const base = (file.name || 'image').replace(/\.[^.]+$/, '');
    return new File([blob], `${base}.jpg`, { type: 'image/jpeg' });
  } catch {
    return file;
  }
}

async function prepareFilesForUpload(files, { renamePaste = false } = {}) {
  const out = [];
  let index = 0;
  for (const raw of Array.from(files || [])) {
    const kind = fileKind(raw);
    if (!kind) continue;
    let file = raw;
    if (kind === 'image') file = await optimizeImageFile(file);
    let name = raw.name || (kind === 'image' ? 'image.png' : 'video.mp4');
    if (renamePaste) {
      const ext = extOf(file.name) || extOf(name) || (kind === 'image' ? '.png' : '.mp4');
      name = `capture_${timestampForFile()}_${++index}${ext}`;
    }
    out.push({ file, name, kind });
  }
  return out;
}

async function createLocalFromFiles(files, { source = 'files' } = {}) {
  if (state.quickBusy) return;
  const rawFiles = Array.from(files || []);
  const valid = rawFiles.filter((f) => fileKind(f));
  if (!valid.length) {
    toast('지원하는 이미지(PNG·JPG·WEBP·GIF)나 영상(MP4·MOV·WEBM) 파일을 추가해 주세요.', 'error');
    return;
  }
  const tooBig = valid.find((f) => f.size > MAX_UPLOAD_MB * 1024 * 1024);
  if (tooBig) {
    toast(`“${tooBig.name}” 파일이 너무 커요. 한 파일당 최대 ${MAX_UPLOAD_MB}MB까지 추가할 수 있어요.`, 'error');
    return;
  }
  state.quickBusy = true;
  const pickBtn = $('#pickFilesBtn');
  if (pickBtn) pickBtn.disabled = true;
  let created = null;
  try {
    const prepared = await prepareFilesForUpload(valid, { renamePaste: source === 'paste' });
    if (!prepared.length) throw new Error('추가할 수 있는 파일이 없어요.');
    const createdRes = await api('/api/references', { method: 'POST', body: { url: '', source: 'local' } });
    created = createdRes.reference;
    const form = new FormData();
    for (const item of prepared) form.append('files', item.file, item.name);
    const up = await api(`/api/references/${created.id}/media`, { method: 'POST', formData: form });
    applyUpdatedRef(up.reference);
    await loadReferences({ silent: true });
    await openDetail(up.reference.id);
    if (source === 'paste') toast('붙여넣은 이미지를 새 레퍼런스로 저장했어요.', 'success');
    else if (source === 'drop') toast(`끌어다 놓은 파일 ${up.added.length}개를 새 레퍼런스로 저장했어요.`, 'success');
    else toast(`파일 ${up.added.length}개를 새 레퍼런스로 저장했어요.`, 'success');
  } catch (err) {
    if (created) {
      try {
        await api(`/api/references/${created.id}`, { method: 'DELETE' });
      } catch {
        // ignore cleanup failure
      }
    }
    toast(err.message, 'error');
    await loadReferences({ silent: true });
  } finally {
    state.quickBusy = false;
    if (pickBtn) pickBtn.disabled = false;
  }
}

/* ==========================================================================
   Detail Drawer
   ========================================================================== */

function getYouTubeId(ref) {
  const parsed = parseYouTubeId(ref.url);
  if (parsed) return parsed;
  if (ref.source === 'youtube' && ref.meta && ref.meta.videoId) return ref.meta.videoId;
  return null;
}

function pickDefaultPreview(ref) {
  const ytId = getYouTubeId(ref);
  if (ytId) {
    return { key: 'youtube', type: 'youtube', videoId: ytId, url: ref.thumbnail || '', captureId: null, name: 'YouTube 플레이어' };
  }
  if (ref.thumbnail) {
    const cap = (ref.captures || []).find((c) => c.url === ref.thumbnail && c.type === 'image');
    return { key: 'thumb', type: 'image', url: ref.thumbnail, captureId: cap ? cap.id : null, name: '대표 썸네일' };
  }
  const firstImage = (ref.captures || []).find((c) => c.type === 'image');
  if (firstImage) {
    return { key: `cap:${firstImage.id}`, type: 'image', url: firstImage.url, captureId: firstImage.id, name: firstImage.name || '캡처' };
  }
  const firstVideo = (ref.captures || []).find((c) => c.type === 'video');
  if (firstVideo) {
    return { key: `cap:${firstVideo.id}`, type: 'video', url: firstVideo.url, captureId: firstVideo.id, name: firstVideo.name || '영상' };
  }
  return { key: 'empty', type: 'empty', url: '', captureId: null, name: '' };
}

async function openDetail(id) {
  try {
    const res = await api(`/api/references/${id}`);
    const ref = res.reference;
    applyUpdatedRef(ref);
    state.detail = {
      id: ref.id,
      ref,
      preview: pickDefaultPreview(ref),
      reportTab: 'preview',
      reportDraft: ref.report || '',
      manualText: '',
      analyzing: false,
      analysisError: '',
      parsing: false,
      refetching: false,
      uploading: false,
      videoError: '',
    };
    renderDrawer();
  } catch (err) {
    toast(err.message, 'error');
  }
}

function renderDrawer({ preserveScroll = false } = {}) {
  const d = state.detail;
  if (!d) return;
  const root = $('#drawerRoot');
  const prevBody = $('#drawerBody');
  const prevScroll = preserveScroll && prevBody ? prevBody.scrollTop : 0;
  const ref = d.ref;
  root.hidden = false;
  root.innerHTML = `
    <div class="drawer-overlay" data-daction="close-drawer"></div>
    <aside class="drawer" role="dialog" aria-modal="true" aria-label="레퍼런스 상세">
      <header class="drawer-head">
        <div class="drawer-head-left">
          <span class="badge" id="dHeaderBadge"><span class="src-dot src-${ref.source}"></span><span id="dHeaderSource">${escapeHtml(sourceLabel(ref.source))}</span></span>
          <span class="drawer-no" id="dHeaderNo">No. ${pad2(ref.no ?? ref.id)}</span>
          <span class="save-state" id="saveState">저장됨</span>
        </div>
        <div class="drawer-head-actions">
          <button type="button" class="icon-btn ${ref.favorite ? 'is-active' : ''}" id="dHeaderFav" data-daction="toggle-favorite" title="즐겨찾기" aria-label="즐겨찾기">${icon(ref.favorite ? 'star-fill' : 'star')}</button>
          <button type="button" class="icon-btn danger" data-daction="delete-ref" title="레퍼런스 삭제" aria-label="레퍼런스 삭제">${icon('trash')}</button>
          <button type="button" class="icon-btn" data-daction="close-drawer" title="닫기 (Esc)" aria-label="닫기">${icon('x')}</button>
        </div>
      </header>
      <div class="drawer-body" id="drawerBody">
        <section class="media-section">
          <div id="stageWrap"></div>
          <div class="media-strip" id="stripWrap"></div>
        </section>
        <section class="panel" id="fieldsPanel"></section>
        <section class="panel analysis-panel" id="analysisPanel"></section>
        <section class="panel report-panel" id="reportPanel"></section>
        <footer class="drawer-foot" id="drawerFoot"></footer>
      </div>
    </aside>`;
  renderStageAndStrip();
  renderDetailPanels();
  renderDrawerFoot();
  syncBodyScroll();
  if (prevScroll) {
    requestAnimationFrame(() => {
      const body = $('#drawerBody');
      if (body) body.scrollTop = prevScroll;
    });
  }
}

function syncDrawerHeaderMeta() {
  const d = state.detail;
  if (!d) return;
  const ref = d.ref;
  const badge = $('#dHeaderBadge');
  if (badge) {
    badge.innerHTML = `<span class="src-dot src-${ref.source}"></span><span id="dHeaderSource">${escapeHtml(sourceLabel(ref.source))}</span>`;
  }
  const no = $('#dHeaderNo');
  if (no) no.textContent = `No. ${pad2(ref.no ?? ref.id)}`;
  const fav = $('#dHeaderFav');
  if (fav) {
    fav.classList.toggle('is-active', Boolean(ref.favorite));
    fav.innerHTML = icon(ref.favorite ? 'star-fill' : 'star');
    fav.title = ref.favorite ? '즐겨찾기 해제' : '즐겨찾기 추가';
  }
}

function renderStageHtml(d) {
  const p = d.preview;
  const ref = d.ref;
  if (p.type === 'youtube') {
    const id = p.videoId || getYouTubeId(ref);
    return `<div class="media-stage"><iframe src="https://www.youtube.com/embed/${encodeURIComponent(id)}?rel=0" title="YouTube 플레이어" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen loading="lazy"></iframe></div>`;
  }
  if (p.type === 'video') {
    return `<div class="media-stage"><video id="detailVideo" src="${escapeHtml(p.url)}" controls playsinline preload="metadata"></video></div>`;
  }
  if (p.type === 'image') {
    return `<div class="media-stage"><img id="detailImage" src="${escapeHtml(p.url)}" alt="${escapeHtml(p.name || '레퍼런스 이미지')}"></div>`;
  }
  const msg =
    (ref.meta && ref.meta.fetchMessage) ||
    'Ctrl+V로 캡처를 붙여넣거나, 이미지·영상 파일을 추가해 이 레퍼런스를 채워보세요.';
  return `<div class="media-stage">
    <div class="media-placeholder">
      <div class="mp-ic">${icon('image')}</div>
      <h4>아직 대표 이미지가 없어요</h4>
      <p>${escapeHtml(msg)}</p>
      <button type="button" class="btn btn-sm" data-daction="pick-files">${icon('plus')} 이미지·영상 추가</button>
    </div>
  </div>`;
}

function renderStageBarHtml(d) {
  const p = d.preview;
  const ref = d.ref;
  if (p.type === 'youtube') {
    const id = p.videoId || getYouTubeId(ref);
    const watch = (ref.meta && ref.meta.watchUrl) || `https://www.youtube.com/watch?v=${id}`;
    return `<div class="stage-bar">
      <a class="btn btn-outline btn-sm" href="${escapeHtml(watch)}" target="_blank" rel="noopener noreferrer">${icon('external')} YouTube에서 열기</a>
      <button type="button" class="btn btn-soft btn-sm" data-daction="copy-thumb-url">${icon('link')} 썸네일 주소 복사</button>
      <span class="stage-hint">임베드 플레이어로 바로 재생 · 프레임 캡처는 <b>로컬 영상</b>에서 지원돼요.</span>
    </div>`;
  }
  if (p.type === 'video') {
    return `<div class="stage-bar">
      <button type="button" class="btn btn-soft btn-sm" id="captureFrameBtn" data-daction="capture-frame">${icon('camera')} 현재 프레임 캡처</button>
      <span class="stage-hint">원하는 장면에서 <b>일시정지</b>한 뒤 버튼을 누르면 스틸 이미지가 캡처 목록에 추가돼요.</span>
    </div>`;
  }
  if (p.type === 'image') {
    const isThumb = p.url === ref.thumbnail;
    const capture = (ref.captures || []).find((c) => c.id === p.captureId);
    return `<div class="stage-bar">
      ${!isThumb ? `<button type="button" class="btn btn-soft btn-sm" data-daction="set-thumbnail">${icon('star')} 대표로 설정</button>` : `<span class="axis-badge">${icon('star')} 대표 이미지</span>`}
      <button type="button" class="btn btn-outline btn-sm" data-daction="copy-image">${icon('copy')} 이미지 복사</button>
      ${capture ? `<button type="button" class="btn btn-danger btn-sm" data-daction="delete-capture">${icon('trash')} 캡처 삭제</button>` : ''}
      <span class="stage-spacer"></span>
      <span class="stage-hint">${escapeHtml(p.name || '')}</span>
    </div>`;
  }
  return '';
}

function renderStageNoticeHtml(d) {
  const ref = d.ref;
  const notices = [];
  if (d.videoError) {
    notices.push(`<div class="media-notice">${icon('alert')}<span>${escapeHtml(d.videoError)}</span></div>`);
  }
  const hasMedia = ref.thumbnail || (ref.captures || []).length;
  if (ref.meta && ref.meta.fetchMessage && !hasMedia) {
    notices.push(`<div class="media-notice">${icon('alert')}<span>${escapeHtml(ref.meta.fetchMessage)}</span></div>`);
  }
  return notices.join('');
}

function renderStageAndStrip() {
  const d = state.detail;
  if (!d) return;
  const stageWrap = $('#stageWrap');
  if (stageWrap) {
    stageWrap.innerHTML = renderStageHtml(d) + renderStageBarHtml(d) + renderStageNoticeHtml(d);
    const video = $('#detailVideo');
    if (video) {
      video.addEventListener('error', () => {
        if (!state.detail) return;
        state.detail.videoError = '이 브라우저에서 이 영상을 재생할 수 없어요. MP4(H.264) 또는 WEBM 형식으로 변환해 주세요.';
        const notice = $('#stageWrap .video-error');
        if (!notice) {
          const div = document.createElement('div');
          div.className = 'media-notice video-error';
          div.innerHTML = `${icon('alert')}<span>${escapeHtml(state.detail.videoError)}</span>`;
          $('#stageWrap')?.appendChild(div);
        }
      });
    }
    const img = $('#detailImage');
    if (img) {
      img.addEventListener('error', () => {
        if (!state.detail) return;
        const notice = $('#stageWrap .image-error');
        if (!notice) {
          const div = document.createElement('div');
          div.className = 'media-notice image-error';
          div.innerHTML = `${icon('alert')}<span>이미지를 불러오지 못했어요. 파일이 삭제되었거나 주소가 만료되었을 수 있어요.</span>`;
          $('#stageWrap')?.appendChild(div);
        }
      });
    }
  }
  renderStrip();
}

function renderStrip() {
  const d = state.detail;
  const wrap = $('#stripWrap');
  if (!d || !wrap) return;
  const ref = d.ref;
  const activeKey = d.preview.key;
  const tiles = [];
  const ytId = getYouTubeId(ref);
  if (ytId) {
    const thumb = ref.thumbnail || (ref.meta && ref.meta.thumbnailRemote) || `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`;
    tiles.push(`<button type="button" class="strip-tile ${activeKey === 'youtube' ? 'active' : ''}" data-daction="preview" data-key="youtube" data-ptype="youtube" data-video-id="${escapeHtml(ytId)}" data-url="${escapeHtml(thumb)}" title="YouTube 플레이어">
      <img src="${escapeHtml(thumb)}" alt="" loading="lazy">
      <span class="tile-play">${icon('play')}</span>
      <span class="tile-badge">플레이어</span>
    </button>`);
  }
  if (ref.thumbnail) {
    const thumbCap = (ref.captures || []).find((c) => c.url === ref.thumbnail && c.type === 'image');
    tiles.push(`<button type="button" class="strip-tile ${activeKey === 'thumb' ? 'active' : ''}" data-daction="preview" data-key="thumb" data-ptype="image" data-url="${escapeHtml(ref.thumbnail)}" data-capture-id="${thumbCap ? escapeHtml(thumbCap.id) : ''}" data-name="대표 썸네일" title="대표 썸네일">
      <img src="${escapeHtml(ref.thumbnail)}" alt="" loading="lazy">
      <span class="tile-badge">대표</span>
    </button>`);
  }
  for (const c of ref.captures || []) {
    if (c.type === 'image' && ref.thumbnail && c.url === ref.thumbnail) continue;
    const key = `cap:${c.id}`;
    const active = activeKey === key ? 'active' : '';
    const name = escapeHtml(c.name || (c.type === 'video' ? '로컬 영상' : '캡처 이미지'));
    if (c.type === 'video') {
      tiles.push(`<button type="button" class="strip-tile ${active}" data-daction="preview" data-key="${escapeHtml(key)}" data-ptype="video" data-url="${escapeHtml(c.url)}" data-capture-id="${escapeHtml(c.id)}" data-name="${name}" title="${name}">
        <video src="${escapeHtml(c.url)}#t=0.1" muted playsinline preload="metadata"></video>
        <span class="tile-play">${icon('play')}</span>
        <span class="tile-badge">영상</span>
      </button>`);
    } else {
      tiles.push(`<button type="button" class="strip-tile ${active}" data-daction="preview" data-key="${escapeHtml(key)}" data-ptype="image" data-url="${escapeHtml(c.url)}" data-capture-id="${escapeHtml(c.id)}" data-name="${name}" title="${name}">
        <img src="${escapeHtml(c.url)}" alt="" loading="lazy">
      </button>`);
    }
  }
  tiles.push(`<button type="button" class="strip-add" data-daction="pick-files" title="이미지·영상 추가">${icon('plus')}<span>미디어 추가</span></button>`);
  if (tiles.length === 1) tiles.unshift('<span class="strip-note">아직 추가된 미디어가 없어요</span>');
  wrap.innerHTML = tiles.join('');
}

function axisPickerHtml(axes) {
  const current = Array.isArray(axes) ? axes : [];
  return AXES.map((a) => {
    const active = current.includes(a.key);
    return `<button type="button" class="axis-chip ${active ? 'active' : ''}" data-daction="toggle-axis" data-axis="${a.key}" title="${escapeHtml(a.desc)}" aria-pressed="${active ? 'true' : 'false'}"><span class="axis-no">${a.no}</span>${escapeHtml(a.label)}</button>`;
  }).join('');
}

function renderFieldsHtml(d) {
  const ref = d.ref;
  const sourceOptions = SOURCES.map(
    (s) => `<option value="${s.key}" ${ref.source === s.key ? 'selected' : ''}>${escapeHtml(s.selectLabel)}</option>`
  ).join('');
  const axisChips = axisPickerHtml(ref.axes);
  return `
    <div class="panel-head">
      <h3 class="panel-title">${icon('pencil')} 기본 정보</h3>
      <span class="panel-sub">입력 후 바깥을 클릭하면 자동 저장</span>
    </div>
    <input class="title-input" id="dTitle" data-dfield="title" value="${escapeHtml(ref.title)}" placeholder="레퍼런스 제목을 입력하세요" maxlength="300" aria-label="레퍼런스 제목">
    <div class="field-grid" style="margin-top:10px">
      <div class="field full">
        <label class="field-label" for="dUrl">출처 · URL <small>레퍼런스 페이지 주소</small></label>
        <div class="input-row">
          <div class="select-wrap">
            <select id="dSource" data-dfield="source" aria-label="출처 변경">${sourceOptions}</select>
            ${icon('chevron-down')}
          </div>
          <input class="input" id="dUrl" data-dfield="url" value="${escapeHtml(ref.url)}" placeholder="https://..." spellcheck="false" aria-label="URL">
          ${ref.url ? `<a class="input-icon-btn" href="${escapeHtml(ref.url)}" target="_blank" rel="noopener noreferrer" title="새 창에서 열기" aria-label="새 창에서 열기">${icon('external')}</a>` : ''}
          <button type="button" class="input-icon-btn" data-daction="refetch" title="URL에서 제목·썸네일 다시 불러오기" aria-label="메타데이터 새로고침" ${d.refetching ? 'disabled' : ''}>${icon('refresh', d.refetching ? 'spin-anim' : '')}</button>
        </div>
      </div>
      <div class="field full">
        <div class="field-label"><span>대표 축</span><small>핵심 1~2개 선택</small></div>
        <div class="axis-picker" id="dAxisPicker">${axisChips}</div>
      </div>
      <div class="field full">
        <label class="field-label" for="dKeywords">핵심 키워드 <small>한글 요약 키워드</small></label>
        <input class="input" id="dKeywords" data-dfield="keywords" value="${escapeHtml(ref.keywords)}" placeholder="예: 네온 백라이트 · 젖은 노면 반사" maxlength="300">
      </div>
      <div class="field full">
        <label class="field-label" for="dWhy">왜 골랐나 (한 줄)</label>
        <input class="input" id="dWhy" data-dfield="why" value="${escapeHtml(ref.why)}" placeholder="이 레퍼런스를 고른 이유를 한 줄로" maxlength="600">
      </div>
      <div class="field full">
        <label class="field-label" for="dPrompt">프롬프트 지시어 <small>생성형 AI에 바로 붙여넣기</small></label>
        <div class="prompt-wrap">
          <textarea class="textarea" id="dPrompt" data-dfield="prompt_directive" placeholder="예: blue hour, neon backlight, wet asphalt reflection" maxlength="2000">${escapeHtml(ref.prompt_directive)}</textarea>
          <button type="button" class="prompt-copy-btn" data-daction="copy-prompt" title="프롬프트 지시어 복사" aria-label="프롬프트 지시어 복사">${icon('copy')}</button>
        </div>
      </div>
      <div class="field">
        <label class="field-label" for="dTags">태그 <small>쉼표로 구분</small></label>
        <input class="input" id="dTags" data-dfield="tags" value="${escapeHtml((ref.tags || []).join(', '))}" placeholder="예: 야간, 네온, TVC">
      </div>
      <div class="field">
        <label class="field-label" for="dMemo">메모</label>
        <textarea class="textarea" id="dMemo" data-dfield="memo" rows="3" style="min-height:78px" placeholder="참고할 점이나 아이디어를 자유롭게">${escapeHtml(ref.memo)}</textarea>
      </div>
    </div>`;
}

function renderAnalysisHtml(d) {
  const mode = (state.settings && state.settings.mode) || 'auto';
  const settings = state.settings || { provider: 'openai', providers: {} };
  const active = settings.providers && settings.providers[settings.provider];
  const configured = Boolean(active && (active.configured !== undefined ? active.configured : active.hasKey));
  const errHtml = d.analysisError
    ? `<div class="analysis-error">${icon('alert')}<span>${escapeHtml(d.analysisError)}</span></div>`
    : '';
  const head = `
    <div class="panel-head">
      <h3 class="panel-title">${icon('sparkles')} AI 6축 분석</h3>
      <span class="mode-badge ${mode === 'manual' ? 'manual' : ''}">${mode === 'manual' ? '무료 수동 모드' : 'AI 자동 분석'}</span>
    </div>`;

  if (mode === 'auto') {
    if (!configured) {
      return `${head}
        <div class="callout">
          ${icon('alert')}
          <div class="callout-body">
            <b>아직 AI가 연결되지 않았어요.</b> 설정에서 AI를 연결(API 키 또는 OAuth 로그인)하면 원클릭으로 분석할 수 있어요. 연결 없이 무료로 쓰려면 수동 모드로 전환해 보세요.
            <div class="callout-actions">
              <button type="button" class="btn btn-outline btn-sm" data-daction="open-settings">${icon('key')} AI 설정 열기</button>
              <button type="button" class="btn btn-soft btn-sm" data-daction="switch-manual">${icon('wand')} 무료 수동 모드로 전환</button>
              <button type="button" class="btn btn-ghost btn-sm" data-daction="copy-full-prompt">${icon('clipboard')} 6축 프롬프트 복사</button>
            </div>
          </div>
        </div>${errHtml}`;
    }
    return `${head}
      <p class="ai-meta"><b>${escapeHtml(active.label)}</b> · ${escapeHtml(active.model)} 연결됨 (${active.authType === 'oauth' ? 'OAuth 로그인' : 'API 키'}) · 썸네일과 캡처를 읽어 6축 리포트와 필드를 자동으로 채워요.</p>
      <div class="ai-actions">
        <button type="button" class="btn-ai" data-daction="run-ai" ${d.analyzing ? 'disabled' : ''}>
          ${d.analyzing ? `<span class="spinner"></span><span>6축 분석 중…</span>` : `${icon('sparkles')}<span>AI 6축 분석 실행</span>`}
        </button>
        <button type="button" class="btn btn-outline btn-sm" data-daction="copy-full-prompt" ${d.analyzing ? 'disabled' : ''}>${icon('clipboard')} 6축 프롬프트 복사</button>
        <button type="button" class="btn btn-ghost btn-sm" data-daction="open-settings">${icon('settings')} 모델 변경</button>
      </div>
      ${d.analyzing ? '<p class="manual-hint">이미지와 캡처를 읽고 6축 리포트를 작성하는 중이에요. 보통 10~40초 정도 걸려요.</p>' : '<p class="manual-hint">분석이 끝나면 축·키워드·한 줄 이유·프롬프트 지시어·리포트가 자동 저장돼요. (최대 6장 이미지 전송)</p>'}
      ${errHtml}`;
  }

  const previewIsYt = d.preview.type === 'youtube';
  return `${head}
    <div class="callout info">
      ${icon('info')}
      <div class="callout-body"><b>API 비용 0원 · 무료 수동 모드</b> — 6축 프롬프트를 복사해 Claude·ChatGPT 웹에 이미지와 함께 붙여넣고, 받은 보고서를 아래에 붙여넣으면 자동으로 정리돼요.</div>
    </div>
    <div class="manual-steps">
      <div class="manual-step">
        <div class="manual-step-head"><span class="step-num">1</span> 프롬프트와 이미지 복사</div>
        <div class="ai-actions" style="margin-top:0">
          <button type="button" class="btn btn-soft btn-sm" data-daction="copy-full-prompt">${icon('clipboard')} 6축 프롬프트 복사</button>
          <button type="button" class="btn btn-outline btn-sm" data-daction="copy-image">${icon('image')} 현재 이미지 복사</button>
        </div>
        <p class="manual-hint">${previewIsYt ? '플레이어를 보고 있을 때는 <b>대표 썸네일</b>이 복사돼요. ' : ''}미디어 보관함에서 원하는 컷을 선택한 뒤 <b>현재 이미지 복사</b>를 누르면 그 이미지가 클립보드에 담겨요. 외부 AI 입력창에 <b>Ctrl+V</b>로 붙여넣으세요.</p>
      </div>
      <div class="manual-step">
        <div class="manual-step-head"><span class="step-num">2</span> 외부 AI 결과 붙여넣고 자동 정리</div>
        <textarea class="textarea manual-result" id="manualResult" data-dfield="manualText" placeholder="Claude·ChatGPT가 작성한 6축 분석 보고서를 통째로 붙여넣으세요.">${escapeHtml(d.manualText || '')}</textarea>
        <div class="manual-actions">
          <span class="manual-hint" style="margin:0">축 · 핵심 키워드 · 왜 골랐나 · 프롬프트 지시어 · 리포트로 자동 분배</span>
          <button type="button" class="btn btn-primary btn-sm" data-daction="auto-organize" ${d.parsing ? 'disabled' : ''}>
            ${d.parsing ? `<span class="spinner"></span> 정리 중…` : `${icon('wand')} 자동 정리`}
          </button>
        </div>
      </div>
    </div>
    ${errHtml}`;
}

function renderReportHtml(d) {
  const ref = d.ref;
  const report = ref.report || '';
  const isEdit = d.reportTab === 'edit';
  const modelLabel = ref.analysis_model || '아직 분석 전';
  const modeLabelText =
    ref.analysis_mode === 'ai'
      ? 'AI 자동 분석'
      : ref.analysis_mode === 'manual'
      ? '수동 정리'
      : ref.analysis_mode === 'seed'
      ? '시드 데이터'
      : '미분석';
  let bodyHtml = '';
  if (isEdit) {
    bodyHtml = `
      <textarea class="report-editor" id="reportEditor" data-dfield="report" spellcheck="false" placeholder="6축 분석 리포트를 마크다운으로 직접 작성하거나 붙여넣을 수 있어요.">${escapeHtml(d.reportDraft || '')}</textarea>
      <div class="report-edit-foot">
        <span class="report-edit-hint">마크다운 원문 편집 · Ctrl+Enter 저장 · 탭 전환/닫기 시 자동 저장</span>
        <button type="button" class="btn btn-soft btn-sm" data-daction="save-report">${icon('check')} 리포트 저장</button>
      </div>`;
  } else if (report) {
    bodyHtml = `<div class="report-md">${renderMarkdown(report)}</div>`;
  } else {
    const mode = (state.settings && state.settings.mode) || 'auto';
    bodyHtml = `
      <div class="report-empty">
        <div class="re-ic">${icon('sparkles')}</div>
        <div><b>아직 분석 리포트가 없어요.</b><br>${mode === 'auto' ? '위의 <b>AI 6축 분석 실행</b>을 누르면 6축 상세 리포트가 이곳에 표시되고 자동 저장돼요.' : '외부 AI 결과를 붙여넣고 <b>자동 정리</b>를 누르면 이곳에 리포트가 채워져요.'}</div>
      </div>`;
  }
  return `
    <div class="report-toolbar">
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
        <h3 class="panel-title">${icon('file')} AI 분석 리포트</h3>
        <div class="seg" role="tablist" aria-label="리포트 보기 방식">
          <button type="button" class="seg-btn ${!isEdit ? 'active' : ''}" data-daction="report-tab" data-tab="preview" role="tab" aria-selected="${!isEdit}">미리보기</button>
          <button type="button" class="seg-btn ${isEdit ? 'active' : ''}" data-daction="report-tab" data-tab="edit" role="tab" aria-selected="${isEdit}">원문 편집</button>
        </div>
      </div>
      <div class="report-actions">
        <button type="button" class="btn btn-outline btn-sm" data-daction="copy-report">${icon('copy')} 복사</button>
        <button type="button" class="btn btn-outline btn-sm" data-daction="download-report">${icon('download')} .md 다운로드</button>
      </div>
    </div>
    ${bodyHtml}
    <div class="report-meta">
      <span>분석 방식 <b>${escapeHtml(modeLabelText)}</b></span><span>·</span>
      <span>모델 <b>${escapeHtml(modelLabel)}</b></span><span>·</span>
      <span>분석일 <b>${escapeHtml(ref.analyzed_at ? formatFullDate(ref.analyzed_at) : '—')}</b></span>
    </div>`;
}

function renderDrawerFoot() {
  const d = state.detail;
  const el = $('#drawerFoot');
  if (!d || !el) return;
  const ref = d.ref;
  el.innerHTML = `
    <span>등록 ${escapeHtml(formatFullDate(ref.created_at))} · 수정 ${escapeHtml(formatFullDate(ref.updated_at))}</span>
    <div class="foot-actions">
      <button type="button" class="btn btn-ghost btn-sm" data-daction="close-drawer">닫기</button>
      <button type="button" class="btn btn-danger btn-sm" data-daction="delete-ref">${icon('trash')} 레퍼런스 삭제</button>
    </div>`;
}

function renderDetailPanels() {
  const d = state.detail;
  if (!d) return;
  const body = $('#drawerBody');
  const prevScroll = body ? body.scrollTop : 0;
  const fields = $('#fieldsPanel');
  const analysis = $('#analysisPanel');
  const report = $('#reportPanel');
  if (fields) fields.innerHTML = renderFieldsHtml(d);
  if (analysis) analysis.innerHTML = renderAnalysisHtml(d);
  if (report) report.innerHTML = renderReportHtml(d);
  renderDrawerFoot();
  syncDrawerHeaderMeta();
  if (body) {
    requestAnimationFrame(() => {
      const b = $('#drawerBody');
      if (b) b.scrollTop = prevScroll;
    });
  }
}

function renderAnalysisPanelOnly() {
  const d = state.detail;
  const el = $('#analysisPanel');
  if (d && el) el.innerHTML = renderAnalysisHtml(d);
}

function renderReportPanelOnly() {
  const d = state.detail;
  const el = $('#reportPanel');
  if (d && el) el.innerHTML = renderReportHtml(d);
}

function applyUpdatedRef(updated, opts = {}) {
  if (!updated) return;
  const idx = state.items.findIndex((r) => r.id === updated.id);
  if (idx >= 0) state.items[idx] = updated;
  if (state.detail && state.detail.id === updated.id) {
    state.detail.ref = updated;
    if (opts.reportUpdated) state.detail.reportDraft = updated.report || '';
    syncDrawerHeaderMeta();
  }
}

function setSaveState(mode) {
  const el = $('#saveState');
  if (!el) return;
  el.classList.remove('saving', 'error');
  if (mode === 'saving') {
    el.classList.add('saving');
    el.textContent = '저장 중…';
  } else if (mode === 'error') {
    el.classList.add('error');
    el.textContent = '저장 실패';
  } else {
    el.textContent = '저장됨';
  }
}

function queueDetailSave(id, fields, { silent = false } = {}) {
  detailSaveChain = detailSaveChain
    .then(async () => {
      setSaveState('saving');
      try {
        const res = await api(`/api/references/${id}`, { method: 'PATCH', body: fields });
        applyUpdatedRef(res.reference, { reportUpdated: 'report' in fields });
        setSaveState('saved');
        scheduleQuietRefresh();
        return res.reference;
      } catch (err) {
        setSaveState('error');
        if (!silent) toast(err.message, 'error');
        return null;
      }
    })
    .catch(() => null);
  return detailSaveChain;
}

function parseTagsInput(value) {
  const tags = [];
  for (const raw of String(value || '').split(/[,，]/)) {
    const t = raw.replace(/^#+/, '').trim().slice(0, 40);
    if (t && !tags.includes(t)) tags.push(t);
    if (tags.length >= 24) break;
  }
  return tags;
}

async function saveReportDraft({ showToast = false } = {}) {
  const d = state.detail;
  if (!d) return true;
  const editor = $('#reportEditor');
  const draft = (editor ? editor.value : d.reportDraft || '').trim();
  d.reportDraft = draft;
  if (draft === (d.ref.report || '').trim()) {
    if (showToast) toast('변경된 리포트 내용이 없어요.', 'info', 1500);
    return true;
  }
  const updated = await queueDetailSave(d.id, { report: draft });
  if (updated) {
    d.reportDraft = updated.report || '';
    if (showToast) toast('리포트를 저장했어요.', 'success', 1600);
    return true;
  }
  return false;
}

async function switchReportTab(tab) {
  const d = state.detail;
  if (!d || d.reportTab === tab) return;
  if (d.reportTab === 'edit') {
    const ok = await saveReportDraft();
    if (!ok) return;
  }
  if (tab === 'edit') d.reportDraft = d.ref.report || '';
  d.reportTab = tab;
  renderReportPanelOnly();
}

async function flushDetailFields() {
  const d = state.detail;
  if (!d) return;
  const ref = d.ref;
  const patch = {};
  const titleEl = $('#dTitle');
  if (titleEl && titleEl.value.trim() !== (ref.title || '')) patch.title = titleEl.value.trim();
  const urlEl = $('#dUrl');
  if (urlEl && urlEl.value.trim() !== (ref.url || '')) patch.url = urlEl.value.trim();
  const srcEl = $('#dSource');
  if (srcEl && srcEl.value !== ref.source) patch.source = srcEl.value;
  const kwEl = $('#dKeywords');
  if (kwEl && kwEl.value.trim() !== (ref.keywords || '')) patch.keywords = kwEl.value.trim();
  const whyEl = $('#dWhy');
  if (whyEl && whyEl.value.trim() !== (ref.why || '')) patch.why = whyEl.value.trim();
  const promptEl = $('#dPrompt');
  if (promptEl && promptEl.value.trim() !== (ref.prompt_directive || '')) patch.prompt_directive = promptEl.value.trim();
  const memoEl = $('#dMemo');
  if (memoEl && memoEl.value.trim() !== (ref.memo || '')) patch.memo = memoEl.value.trim();
  const tagsEl = $('#dTags');
  if (tagsEl) {
    const tags = parseTagsInput(tagsEl.value);
    if (JSON.stringify(tags) !== JSON.stringify(ref.tags || [])) patch.tags = tags;
  }
  const reportEditor = $('#reportEditor');
  const draft = (reportEditor ? reportEditor.value : d.reportDraft || '').trim();
  if (draft !== (ref.report || '').trim()) patch.report = draft;
  if (Object.keys(patch).length) {
    const updated = await queueDetailSave(d.id, patch);
    return Boolean(updated);
  }
  return true;
}

async function closeDrawer() {
  if (!state.detail) return;
  const saved = await flushDetailFields();
  if (!saved) return;
  state.detail = null;
  const root = $('#drawerRoot');
  root.hidden = true;
  root.innerHTML = '';
  syncBodyScroll();
  await loadReferences({ silent: true });
}

async function toggleFavorite(id) {
  const ref =
    (state.detail && state.detail.id === Number(id) ? state.detail.ref : null) || findRef(id);
  if (!ref) return;
  const next = !ref.favorite;
  try {
    const res = await api(`/api/references/${id}`, { method: 'PATCH', body: { favorite: next } });
    applyUpdatedRef(res.reference);
    scheduleQuietRefresh(80);
    toast(next ? '즐겨찾기에 추가했어요.' : '즐겨찾기에서 해제했어요.', 'success', 1500);
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function deleteReference(id) {
  const ref =
    (state.detail && state.detail.id === Number(id) ? state.detail.ref : null) || findRef(id);
  if (!ref) return;
  const label = ref.title || ref.keywords || `No. ${pad2(ref.no ?? ref.id)}`;
  const ok = await confirmDialog({
    title: '레퍼런스를 삭제할까요?',
    messageHtml: `<b>${escapeHtml(label)}</b> 레퍼런스와 연결된 로컬 캡처 파일이 함께 정리됩니다.<br>이 작업은 되돌릴 수 없어요.`,
    confirmText: '삭제',
    danger: true,
    iconName: 'trash',
  });
  if (!ok) return;
  try {
    await api(`/api/references/${id}`, { method: 'DELETE' });
    if (state.detail && state.detail.id === Number(id)) {
      state.detail = null;
      const root = $('#drawerRoot');
      root.hidden = true;
      root.innerHTML = '';
      syncBodyScroll();
    }
    await loadReferences({ silent: true });
    toast('레퍼런스를 삭제했어요.', 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
}

/* ----------------------------- Drawer actions ---------------------------- */

async function copyDirective(ref, btn) {
  const text = ((ref && ref.prompt_directive) || '').trim();
  if (!text) {
    toast('복사할 프롬프트 지시어가 없어요. 먼저 입력해 주세요.', 'info');
    return;
  }
  const ok = await copyText(text);
  if (!ok) {
    toast('클립보드에 복사하지 못했어요.', 'error');
    return;
  }
  toast('프롬프트 지시어를 복사했어요.', 'success', 1700);
  if (btn) {
    const old = btn.innerHTML;
    btn.classList.add('copied');
    btn.innerHTML = icon('check');
    setTimeout(() => {
      if (btn.isConnected) {
        btn.classList.remove('copied');
        btn.innerHTML = old;
      }
    }, 1400);
  }
}

async function copyFullPrompt() {
  const d = state.detail;
  if (!d) return;
  try {
    const res = await api(`/api/references/${d.id}/prompt`);
    const ok = await copyText(res.prompt);
    if (ok) toast('6축 분석 프롬프트가 복사됐어요. 외부 AI에 이미지와 함께 붙여넣으세요.', 'success');
    else toast('클립보드에 복사하지 못했어요.', 'error');
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function copyImageFromUrl(url) {
  if (!url) return false;
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error('이미지를 불러오지 못했어요.');
  const blob = await res.blob();
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const pngBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!pngBlob) throw new Error('이미지를 변환하지 못했어요.');
  if (!navigator.clipboard || typeof window.ClipboardItem === 'undefined') {
    throw new Error('이 브라우저는 이미지 클립보드 복사를 지원하지 않아요.');
  }
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
  return true;
}

async function copyCurrentImage() {
  const d = state.detail;
  if (!d) return;
  const p = d.preview;
  const ref = d.ref;
  let url = '';
  if (p.type === 'image') url = p.url;
  else if (p.type === 'youtube') url = ref.thumbnail || (ref.meta && ref.meta.thumbnailRemote) || '';
  else if (p.type === 'video') {
    const thumb = (ref.captures || []).find((c) => c.url === ref.thumbnail && c.type === 'image');
    url = ref.thumbnail || '';
    if (!url && thumb) url = thumb.url;
  }
  if (!url) {
    toast('복사할 이미지가 없어요. 먼저 이미지를 추가하거나 썸네일을 설정해 주세요.', 'info');
    return;
  }
  try {
    await copyImageFromUrl(url);
    toast('이미지가 클립보드에 복사됐어요. 외부 AI에 Ctrl+V로 붙여넣으세요.', 'success');
  } catch (err) {
    try {
      window.open(url, '_blank', 'noopener');
      toast('이미지를 새 창으로 열었어요. 이미지를 우클릭해 복사해 주세요.', 'info', 3800);
    } catch {
      toast((err && err.message) || '이미지를 복사하지 못했어요.', 'error');
    }
  }
}

async function runAiAnalysis() {
  const d = state.detail;
  if (!d || d.analyzing) return;
  d.analyzing = true;
  d.analysisError = '';
  renderAnalysisPanelOnly();
  try {
    await detailSaveChain;
    const res = await api(`/api/references/${d.id}/analyze`, { method: 'POST' });
    d.analyzing = false;
    if (state.detail !== d) {
      applyUpdatedRef(res.reference, { reportUpdated: true });
      scheduleQuietRefresh();
      toast('AI 6축 분석이 완료되어 자동 저장됐어요.', 'success');
      return;
    }
    applyUpdatedRef(res.reference, { reportUpdated: true });
    d.reportTab = 'preview';
    d.reportDraft = res.reference.report || '';
    renderDetailPanels();
    scheduleQuietRefresh();
    toast('AI 6축 분석이 완료되어 필드와 리포트에 자동 저장됐어요.', 'success');
  } catch (err) {
    d.analyzing = false;
    d.analysisError = err.message;
    if (err.code === 'NO_API_KEY' || err.code === 'MANUAL_MODE') {
      try {
        state.settings = await api('/api/settings');
        updateModePill();
      } catch {
        // ignore
      }
    }
    renderAnalysisPanelOnly();
    toast(err.message, 'error');
  }
}

async function toggleDetailAxis(key) {
  const d = state.detail;
  if (!d || !AXIS_MAP[key]) return;
  const current = Array.isArray(d.ref.axes) ? d.ref.axes : [];
  let next;
  if (current.includes(key)) next = current.filter((k) => k !== key);
  else {
    if (current.length >= 2) {
      toast('대표 축은 최대 2개까지 선택할 수 있어요.', 'info', 2000);
      return;
    }
    next = [...current, key];
  }
  const updated = await queueDetailSave(d.id, { axes: next });
  if (updated && state.detail === d) {
    const picker = $('#dAxisPicker');
    if (picker) picker.innerHTML = axisPickerHtml(updated.axes || []);
  }
}

async function switchToManualMode() {
  const d = state.detail;
  try {
    const updated = await api('/api/settings', { method: 'PUT', body: { mode: 'manual' } });
    state.settings = updated;
    updateModePill();
    if (d && state.detail === d) {
      d.analysisError = '';
      renderAnalysisPanelOnly();
    }
    toast('무료 수동 모드로 전환했어요. API 키 없이 프롬프트를 복사해 사용할 수 있어요.', 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function autoOrganize() {
  const d = state.detail;
  if (!d || d.parsing) return;
  const ta = $('#manualResult');
  const text = (ta ? ta.value : d.manualText || '').trim();
  d.manualText = text;
  if (!text) {
    toast('외부 AI가 작성한 분석 결과를 먼저 붙여넣어 주세요.', 'info');
    if (ta) ta.focus();
    return;
  }
  d.parsing = true;
  d.analysisError = '';
  renderAnalysisPanelOnly();
  try {
    const parsed = await api('/api/tools/parse-analysis', { method: 'POST', body: { text } });
    const fields = {
      axes: parsed.axes || [],
      keywords: parsed.keywords || '',
      why: parsed.why || '',
      prompt_directive: parsed.prompt_directive || '',
      report: parsed.report || text,
      analysis_mode: 'manual',
      analysis_model: '직접 정리 (수동 모드)',
      analyzed_at: new Date().toISOString(),
    };
    const updated = await queueDetailSave(d.id, fields, { silent: true });
    d.parsing = false;
    if (!updated) {
      renderAnalysisPanelOnly();
      return;
    }
    if (state.detail === d) {
      d.reportDraft = updated.report || '';
      d.reportTab = 'preview';
      d.manualText = '';
      d.analysisError = '';
      renderDetailPanels();
    }
    const filled = [];
    if ((updated.axes || []).length) filled.push('대표 축');
    if (updated.keywords) filled.push('핵심 키워드');
    if (updated.why) filled.push('왜 골랐나');
    if (updated.prompt_directive) filled.push('프롬프트 지시어');
    filled.push('리포트');
    toast(`${filled.join(' · ')}를 자동으로 정리했어요.`, 'success');
    scheduleQuietRefresh();
  } catch (err) {
    d.parsing = false;
    d.analysisError = err.message;
    if (state.detail === d) renderAnalysisPanelOnly();
    toast(err.message, 'error');
  }
}

async function refetchCurrent() {
  const d = state.detail;
  if (!d || d.refetching) return;
  d.refetching = true;
  d.analysisError = '';
  renderFieldsPanelOnly();
  try {
    const res = await api(`/api/references/${d.id}/refetch`, { method: 'POST' });
    d.refetching = false;
    applyUpdatedRef(res.reference);
    d.preview = pickDefaultPreview(res.reference);
    d.reportDraft = res.reference.report || '';
    d.videoError = '';
    if (state.detail === d) {
      renderDrawer({ preserveScroll: true });
      renderStrip();
    }
    const notice = res.notice;
    if (notice && notice.type === 'warning') toast(notice.message, 'warning', 4200);
    else toast((notice && notice.message) || '레퍼런스 정보를 새로 불러왔어요.', 'success');
    scheduleQuietRefresh();
  } catch (err) {
    d.refetching = false;
    if (state.detail === d) renderFieldsPanelOnly();
    toast(err.message, 'error');
  }
}

function renderFieldsPanelOnly() {
  const d = state.detail;
  const el = $('#fieldsPanel');
  if (d && el) el.innerHTML = renderFieldsHtml(d);
}

async function setPreviewAsThumbnail() {
  const d = state.detail;
  if (!d) return;
  const url = d.preview.url;
  if (!url || url === d.ref.thumbnail) return;
  try {
    const res = await api(`/api/references/${d.id}`, { method: 'PATCH', body: { thumbnail: url } });
    applyUpdatedRef(res.reference);
    const matched = (res.reference.captures || []).find((c) => c.url === url && c.type === 'image');
    d.preview = { ...d.preview, key: 'thumb', type: 'image', url, captureId: matched ? matched.id : d.preview.captureId || null };
    renderStageAndStrip();
    scheduleQuietRefresh();
    toast('대표 썸네일로 설정했어요.', 'success', 1600);
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function deleteCapture(captureId) {
  const d = state.detail;
  if (!d || !captureId) return;
  const cap = (d.ref.captures || []).find((c) => c.id === captureId);
  if (!cap) return;
  const ok = await confirmDialog({
    title: '이 캡처를 삭제할까요?',
    messageHtml: `<b>${escapeHtml(cap.name || '캡처')}</b> 파일이 로컬 media 폴더에서 삭제됩니다.<br>대표 썸네일로 쓰이는 캡처라면 다음 이미지로 자동 변경돼요.`,
    confirmText: '캡처 삭제',
    danger: true,
    iconName: 'trash',
  });
  if (!ok) return;
  try {
    const res = await api(`/api/references/${d.id}/captures/${encodeURIComponent(captureId)}`, { method: 'DELETE' });
    applyUpdatedRef(res.reference);
    if (d.preview.captureId === captureId) d.preview = pickDefaultPreview(res.reference);
    d.videoError = '';
    renderStageAndStrip();
    scheduleQuietRefresh();
    toast('캡처를 삭제했어요.', 'success', 1600);
  } catch (err) {
    toast(err.message, 'error');
  }
}

/* ------------------------------ Media uploads ----------------------------- */

function setStripUploading(busy) {
  const add = $('#stripWrap .strip-add');
  if (!add) return;
  add.disabled = busy;
  add.style.opacity = busy ? '0.55' : '';
}

async function uploadFilesToCurrent(files, { source = 'files', keepStage = false } = {}) {
  const d = state.detail;
  if (!d || d.uploading) return;
  const rawFiles = Array.from(files || []);
  const valid = rawFiles.filter((f) => fileKind(f));
  if (!valid.length) {
    toast('지원하는 이미지(PNG·JPG·WEBP·GIF)나 영상(MP4·MOV·WEBM) 파일을 추가해 주세요.', 'error');
    return;
  }
  const tooBig = valid.find((f) => f.size > MAX_UPLOAD_MB * 1024 * 1024);
  if (tooBig) {
    toast(`“${tooBig.name}” 파일이 너무 커요. 한 파일당 최대 ${MAX_UPLOAD_MB}MB까지 추가할 수 있어요.`, 'error');
    return;
  }
  d.uploading = true;
  setSaveState('saving');
  setStripUploading(true);
  try {
    const prepared = await prepareFilesForUpload(valid, { renamePaste: source === 'paste' });
    if (!prepared.length) throw new Error('추가할 수 있는 파일이 없어요.');
    const form = new FormData();
    for (const item of prepared) form.append('files', item.file, item.name);
    const res = await api(`/api/references/${d.id}/media`, { method: 'POST', formData: form });
    d.uploading = false;
    d.videoError = '';
    applyUpdatedRef(res.reference);
    setSaveState('saved');
    if (state.detail !== d) {
      scheduleQuietRefresh();
      return;
    }
    if (keepStage) {
      renderStrip();
      const btn = $('#captureFrameBtn');
      if (btn) btn.disabled = false;
    } else {
      const first = res.added && res.added[0];
      if (first) {
        const isThumb = res.thumbnailSet && first.type === 'image' && res.reference.thumbnail === first.url;
        d.preview = {
          key: isThumb ? 'thumb' : `cap:${first.id}`,
          type: first.type,
          url: first.url,
          captureId: first.id,
          name: first.name || '',
          videoId: null,
        };
      }
      renderStageAndStrip();
    }
    scheduleQuietRefresh();
    if (source === 'paste') {
      toast(res.thumbnailSet ? '붙여넣은 이미지를 캡처로 저장하고 대표 썸네일로 설정했어요.' : '붙여넣은 이미지를 캡처로 저장했어요.', 'success');
    } else if (source === 'frame') {
      toast(res.thumbnailSet ? '현재 프레임을 캡처하고 대표 썸네일로 설정했어요.' : '현재 프레임을 캡처 목록에 추가했어요.', 'success', 2000);
    } else {
      toast(
        res.thumbnailSet
          ? `미디어 ${res.added.length}개를 추가하고 대표 썸네일을 새 이미지로 바꿨어요.`
          : `미디어 ${res.added.length}개를 추가했어요.`,
        'success'
      );
    }
  } catch (err) {
    d.uploading = false;
    setSaveState('error');
    if (state.detail === d) renderStrip();
    toast(err.message, 'error');
  }
}

async function captureVideoFrame() {
  const d = state.detail;
  if (!d || d.uploading) return;
  const video = $('#detailVideo');
  const btn = $('#captureFrameBtn');
  if (!video) return;
  if (!video.videoWidth || video.readyState < 2) {
    toast('영상을 먼저 재생해 프레임을 불러온 뒤 다시 시도해 주세요.', 'info');
    return;
  }
  try {
    video.pause();
    const maxW = 1600;
    const scale = Math.min(1, maxW / video.videoWidth);
    const w = Math.max(1, Math.round(video.videoWidth * scale));
    const h = Math.max(1, Math.round(video.videoHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, w, h);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
    if (!blob) throw new Error('프레임을 이미지로 변환하지 못했어요.');
    const tc = Number(video.currentTime || 0).toFixed(1).replace('.', '_');
    const file = new File([blob], `frame_${tc}s.jpg`, { type: 'image/jpeg' });
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner dark"></span> 캡처 중…';
    }
    await uploadFilesToCurrent([file], { source: 'frame', keepStage: true });
    if (btn && btn.isConnected) {
      btn.disabled = false;
      btn.innerHTML = `${icon('camera')} 현재 프레임 캡처`;
    }
  } catch (err) {
    if (btn && btn.isConnected) {
      btn.disabled = false;
      btn.innerHTML = `${icon('camera')} 현재 프레임 캡처`;
    }
    toast(err.message || '프레임 캡처에 실패했어요.', 'error');
  }
}

/* ----------------------------- Report actions ---------------------------- */

async function copyReport() {
  const d = state.detail;
  if (!d) return;
  const report = d.ref.report || '';
  if (!report.trim()) {
    toast('복사할 분석 리포트가 없어요.', 'info');
    return;
  }
  const ok = await copyText(report);
  if (ok) toast('분석 리포트를 복사했어요.', 'success', 1700);
  else toast('클립보드에 복사하지 못했어요.', 'error');
}

function downloadReport() {
  const d = state.detail;
  if (!d) return;
  const report = d.ref.report || '';
  if (!report.trim()) {
    toast('다운로드할 분석 리포트가 없어요.', 'info');
    return;
  }
  const base = sanitizeFilename(d.ref.title || d.ref.keywords || 'RefPod_report');
  const blob = new Blob([report], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${base}.md`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  toast('분석 리포트를 .md 파일로 다운로드했어요.', 'success', 1800);
}

function downloadFrom(url, fallbackName, successMsg) {
  return (async () => {
    try {
      const res = await fetch(url);
      if (!res.ok) {
        let message = `다운로드에 실패했어요. (HTTP ${res.status})`;
        try {
          const data = await res.json();
          if (data && data.error) message = data.error;
        } catch {
          // ignore
        }
        throw new Error(message);
      }
      const blob = await res.blob();
      const cd = res.headers.get('content-disposition') || '';
      const m = cd.match(/filename\*=UTF-8''([^;]+)/i);
      const name = m ? decodeURIComponent(m[1]) : fallbackName;
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 6000);
      toast(successMsg || '다운로드를 시작했어요.', 'success', 2000);
    } catch (err) {
      toast(err.message, 'error');
    }
  })();
}

/* ==========================================================================
   Modals (Settings / Confirm / Restore)
   ========================================================================== */

function syncBodyScroll() {
  document.body.classList.toggle('no-scroll', Boolean(state.detail || state.modal));
}

function renderModal({ preserveScroll = false } = {}) {
  const root = $('#modalRoot');
  const prevScroll = preserveScroll && root.querySelector('.modal-body') ? root.querySelector('.modal-body').scrollTop : 0;
  if (!state.modal) {
    root.hidden = true;
    root.classList.remove('no-anim');
    root.innerHTML = '';
    syncBodyScroll();
    return;
  }
  root.hidden = false;
  root.classList.toggle('no-anim', preserveScroll);
  if (state.modal.type === 'settings') root.innerHTML = settingsModalHtml();
  else if (state.modal.type === 'confirm') root.innerHTML = confirmModalHtml();
  else if (state.modal.type === 'restore') root.innerHTML = restoreModalHtml();
  syncBodyScroll();
  if (prevScroll) {
    requestAnimationFrame(() => {
      const body = root.querySelector('.modal-body');
      if (body) body.scrollTop = prevScroll;
    });
  }
}

function closeModal({ force = false, skipResolve = false } = {}) {
  const m = state.modal;
  if (!m) return;
  if (!force && (m.busy || m.saving)) return;
  state.modal = null;
  renderModal();
  if (m.type === 'confirm' && !skipResolve && typeof m.resolve === 'function') m.resolve(false);
  if (typeof m.onClose === 'function') m.onClose();
}

function confirmDialog({ title, messageHtml, confirmText = '확인', cancelText = '취소', danger = false, iconName = 'alert' }) {
  return new Promise((resolve) => {
    state.modal = { type: 'confirm', title, messageHtml, confirmText, cancelText, danger, iconName, resolve };
    renderModal();
  });
}

function confirmModalHtml() {
  const m = state.modal;
  return `
    <div class="modal-overlay" data-maction="modal-cancel"></div>
    <div class="modal narrow" role="alertdialog" aria-modal="true" aria-label="${escapeHtml(m.title)}">
      <div class="confirm-body">
        <div class="confirm-ic ${m.danger ? '' : 'info'}">${icon(m.iconName || 'alert')}</div>
        <h3>${escapeHtml(m.title)}</h3>
        <p>${m.messageHtml || ''}</p>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn btn-ghost" data-maction="modal-cancel">${escapeHtml(m.cancelText)}</button>
        <button type="button" class="btn ${m.danger ? 'btn-danger-solid' : 'btn-primary'}" data-maction="modal-confirm">${escapeHtml(m.confirmText)}</button>
      </div>
    </div>`;
}

/* -------------------------------- Settings ------------------------------- */

function openSettingsModal() {
  Promise.all([api('/api/settings'), api('/api/health'), api('/api/oauth/status').catch(() => null)])
    .then(([settings, health, oauthStatus]) => {
      state.settings = settings;
      state.health = health;
      const draft = { mode: settings.mode, provider: settings.provider, providers: {} };
      for (const key of PROVIDER_ORDER) {
        const p = settings.providers[key];
        draft.providers[key] = {
          model: p.model,
          baseUrl: p.baseUrl || '',
          oauthBaseUrl: p.oauthBaseUrl || '',
          apiKey: '',
          clearKey: false,
          hasKey: p.hasKey,
          keyHint: p.keyHint,
          label: p.label,
          defaultBaseUrl: p.defaultBaseUrl,
          defaultModel: p.defaultModel,
          authType: p.authType || (p.oauthSupported ? 'oauth' : 'apiKey'),
          oauthSupported: Boolean(p.oauthSupported),
          oauth: p.oauth || null,
          oauthDefaultUrl: p.oauthDefaultUrl || '',
          oauthDefaultModel: p.oauthDefaultModel || '',
          oauthModels: p.oauthModels || [],
          oauthLabel: p.oauthLabel || '',
        };
      }
      const modal = {
        type: 'settings',
        draft,
        activeProvider: settings.provider,
        testing: false,
        testResult: null,
        saving: false,
        health,
        advancedOpen: false,
        oauthFlow: null,
        oauthBusy: false,
        oauthError: '',
        oauthStatus: oauthStatus || null,
        onClose: () => {
          cleanupOAuthFlow(modal);
          if (state.detail) renderDetailPanels();
        },
      };
      state.modal = modal;
      renderModal();
    })
    .catch((err) => toast(err.message, 'error'));
}

function cleanupOAuthFlow(m) {
  if (!m || !m.oauthFlow) return;
  const flow = m.oauthFlow;
  m.oauthFlow = null;
  if (flow.timer) clearTimeout(flow.timer);
  if (flow.flowId) {
    api(`/api/oauth/${flow.provider}/login/${flow.flowId}/cancel`, { method: 'POST' }).catch(() => {});
  }
}

function formatOAuthExpiry(ts) {
  if (!ts) return '';
  try {
    const d = new Date(ts);
    return `${d.getMonth() + 1}월 ${d.getDate()}일 ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  } catch {
    return '';
  }
}

function oauthRiskText(provider) {
  if (provider === 'openai') {
    return 'ChatGPT 구독(Plus/Pro 등)의 Codex OAuth 흐름을 이용하는 비공식 연결이에요. OpenAI 정책이 바뀌면 차단될 수 있고, API 키와 달리 구독 사용 한도를 함께 써요.';
  }
  if (provider === 'xai') {
    return 'xAI Grok CLI의 OAuth(디바이스 코드) 흐름을 이용하는 비공식 연결이에요. 액세스 토큰은 약 6시간마다 자동 갱신되며, xAI 정책 변경 시 중단될 수 있어요.';
  }
  if (provider === 'google') {
    return 'Google은 소비자 계정 OAuth를 외부 앱에 공식 제공하지 않아요. RefPod은 이 PC에 설치된 Antigravity CLI(agy)의 Google 로그인 세션을 대신 호출하는 방식이며, Google 약관·정책에 따라 제한되거나 계정에 불이익이 있을 수 있어요. (공식 API 키 사용을 권장)';
  }
  return 'OAuth 연결은 각 사의 CLI 로그인 흐름을 이용하는 비공식 방식이에요. 정책 변경 시 차단될 수 있어요.';
}

function oauthLoginLabel(provider) {
  if (provider === 'openai') return '브라우저로 ChatGPT 로그인';
  if (provider === 'xai') return 'Grok 계정으로 로그인';
  if (provider === 'google') return 'Google 계정 연결';
  return 'OAuth 로그인';
}

function oauthImportLabel(provider) {
  if (provider === 'openai') return 'Codex CLI 로그인 가져오기';
  if (provider === 'xai') return 'Grok CLI 로그인 가져오기';
  return 'CLI 로그인 가져오기';
}

function oauthPanelHtml(p, m, provider) {
  const status = m.oauthStatus && m.oauthStatus.providers ? m.oauthStatus.providers[provider] : null;
  const cli = status && status.cli ? status.cli : null;
  const oauth = p.oauth || { connected: false };
  const connected = Boolean(oauth.connected);
  const flow = m.oauthFlow && m.oauthFlow.provider === provider ? m.oauthFlow : null;
  const parts = [];

  if (connected) {
    const who = oauth.email || (provider === 'google' ? 'Antigravity CLI Google 로그인' : '') || (oauth.accountId ? `계정 ${String(oauth.accountId).slice(0, 12)}…` : '연결됨');
    const exp = oauth.expiresAt ? ` · 토큰 만료 ${formatOAuthExpiry(oauth.expiresAt)}${oauth.expired ? ' (만료됨 · 사용 시 자동 갱신)' : ''}` : '';
    const sourceNote = oauth.source === 'cli' ? ' · CLI 로그인 가져옴' : '';
    parts.push(`
      <div class="oauth-status connected">
        <span class="key-dot on"></span>
        <div class="oauth-status-body">
          <b>연결됨</b>
          <span>${escapeHtml(who)}${escapeHtml(exp)}${escapeHtml(sourceNote)}</span>
        </div>
        <button type="button" class="link-btn" data-maction="oauth-logout">연결 끊기</button>
      </div>`);
  } else if (flow) {
    if (flow.method === 'device') {
      parts.push(`
        <div class="oauth-flow">
          <div class="oauth-flow-title"><span class="spinner dark"></span><span>브라우저에서 아래 코드를 입력해 승인해 주세요.</span></div>
          <div class="oauth-code-row">
            <code class="oauth-code" id="oauthUserCode">${escapeHtml(flow.userCode || '')}</code>
            <a class="btn btn-primary btn-sm" href="${escapeHtml(flow.verificationUriComplete || flow.verificationUri || '#')}" target="_blank" rel="noopener">승인 페이지 열기 ${icon('link')}</a>
          </div>
          <p class="field-hint">${escapeHtml(flow.verificationUri || '')} 에 접속해 코드를 붙여넣어도 돼요. 승인하면 자동으로 연결됩니다.</p>
          <div class="oauth-flow-foot">
            <button type="button" class="btn btn-ghost btn-sm" data-maction="oauth-cancel">로그인 취소</button>
          </div>
        </div>`);
    } else if (flow.method === 'loopback') {
      parts.push(`
        <div class="oauth-flow">
          <div class="oauth-flow-title"><span class="spinner dark"></span><span>브라우저에서 ChatGPT 로그인을 완료해 주세요…</span></div>
          <p class="field-hint">로그인 창이 열리지 않았다면 아래 버튼으로 다시 열 수 있어요. 완료되면 이 화면이 자동으로 바뀝니다.</p>
          <div class="oauth-flow-foot">
            <a class="btn btn-outline btn-sm" href="${escapeHtml(flow.authUrl || '#')}" target="_blank" rel="noopener">로그인 페이지 다시 열기 ${icon('link')}</a>
            <button type="button" class="btn btn-ghost btn-sm" data-maction="oauth-cancel">로그인 취소</button>
          </div>
        </div>`);
    } else {
      parts.push(`
        <div class="oauth-flow">
          <div class="oauth-flow-title"><span class="spinner dark"></span><span>${escapeHtml(flow.message || '브라우저에서 Google 로그인을 완료해 주세요…')}</span></div>
          <p class="field-hint">Antigravity CLI(agy) 로그인 창이 열리면 Google 계정으로 로그인하세요. 완료되면 자동으로 연결됩니다.</p>
          <div class="oauth-flow-foot">
            <button type="button" class="btn btn-ghost btn-sm" data-maction="oauth-cancel">로그인 취소</button>
          </div>
        </div>`);
    }
  } else {
    const actions = [];
    actions.push(
      `<button type="button" class="btn btn-primary btn-sm" data-maction="oauth-login" ${m.oauthBusy ? 'disabled' : ''}>${
        m.oauthBusy ? '<span class="spinner"></span> 준비 중…' : `${icon('key')} ${escapeHtml(oauthLoginLabel(provider))}`
      }</button>`
    );
    if (provider !== 'google' && cli && cli.available) {
      actions.push(
        `<button type="button" class="btn btn-outline btn-sm" data-maction="oauth-import" ${m.oauthBusy ? 'disabled' : ''}>${icon('download')} ${escapeHtml(cli.label || oauthImportLabel(provider))}</button>`
      );
    }
    if (provider === 'google' && cli) {
      if (!cli.available) {
        parts.push(`<div class="oauth-cli-note">${icon('alert')}<span>${escapeHtml(cli.message || 'Antigravity CLI(agy)가 설치되어 있지 않아요.')}</span></div>`);
      } else if (!cli.loggedIn) {
        parts.push(`<div class="oauth-cli-note">${icon('info')}<span>${escapeHtml(cli.message || 'Antigravity CLI Google 로그인이 필요해요.')} “Google 계정 연결”을 누르면 로그인 창을 열어 드려요.</span></div>`);
      }
    }
    parts.push(`<div class="oauth-actions">${actions.join('')}</div>`);
  }

  if (m.oauthError) {
    parts.push(`<div class="test-result fail" id="testResult">${icon('alert')}<span>${escapeHtml(m.oauthError)}</span></div>`);
  }

  parts.push(`<div class="oauth-warn">${icon('shield')}<span>${escapeHtml(oauthRiskText(provider))}</span></div>`);
  return `<div class="oauth-panel">${parts.join('')}</div>`;
}

function keyStatusHtml(p) {
  if (p.clearKey) {
    return `<span class="key-dot"></span><span>저장 시 저장된 키가 삭제됩니다.</span><button type="button" class="link-btn" data-maction="undo-clear-key">삭제 취소</button>`;
  }
  if (String(p.apiKey || '').trim()) {
    return `<span class="key-dot on"></span><span>새 키 입력됨 · 설정을 저장하면 적용됩니다.</span><button type="button" class="link-btn" data-maction="discard-new-key">입력 취소</button>`;
  }
  if (p.hasKey) {
    return `<span class="key-dot on"></span><span>저장된 키 있음 (${escapeHtml(p.keyHint || '••••')})</span><button type="button" class="link-btn" data-maction="clear-key">키 삭제</button>`;
  }
  return `<span class="key-dot"></span><span>저장된 키 없음 · API 키를 입력해 주세요.</span>`;
}

function settingsModalHtml() {
  const m = state.modal;
  const d = m.draft;
  const health = m.health || state.health || {};
  const activeKey = m.activeProvider;
  const p = d.providers[activeKey];
  const meta = PROVIDER_META[activeKey];
  const keyPlaceholder = String(p.apiKey || '').trim()
    ? '새 키가 입력됐어요 — 설정을 저장하면 적용됩니다'
    : p.hasKey && !p.clearKey
    ? `저장된 키 사용 중 (${p.keyHint}) — 새 키를 입력하면 교체`
    : meta.keyPlaceholder;

  const modeSection = `
    <section class="settings-section">
      <h4 class="section-title"><span class="section-ic">${icon('sparkles')}</span> 분석 방식</h4>
      <p class="section-desc">레퍼런스를 분석하는 방식을 선택하세요. 언제든 바꿀 수 있어요.</p>
      <div class="mode-grid" role="radiogroup" aria-label="분석 방식">
        <button type="button" class="mode-card ${d.mode === 'auto' ? 'selected' : ''}" data-maction="set-mode" data-mode="auto" role="radio" aria-checked="${d.mode === 'auto'}">
          <span class="mode-radio"></span>
          <span class="mode-card-body">
            <h4>방식 B · AI 자동 분석 <span class="mini-badge">추천</span></h4>
            <p>버튼 한 번으로 6축 분석과 필드 자동 채움, 프롬프트 추출까지 처리합니다. 연결된 LLM(API 키 또는 OAuth 로그인)이 필요해요.</p>
          </span>
        </button>
        <button type="button" class="mode-card ${d.mode === 'manual' ? 'selected' : ''}" data-maction="set-mode" data-mode="manual" role="radio" aria-checked="${d.mode === 'manual'}">
          <span class="mode-radio"></span>
          <span class="mode-card-body">
            <h4>방식 A · 무료 수동 모드 <span class="mini-badge free">API 비용 0원</span></h4>
            <p>6축 프롬프트와 이미지를 복사해 Claude·ChatGPT 웹에 붙여넣고, 받은 보고서를 붙여넣으면 자동으로 정리합니다.</p>
          </span>
        </button>
      </div>
    </section>`;

  let aiSection = '';
  if (d.mode === 'manual') {
    aiSection = `
      <section class="settings-section">
        <h4 class="section-title"><span class="section-ic">${icon('key')}</span> AI 연결</h4>
        <div class="manual-note">${icon('info')}<span><b>무료 수동 모드</b>가 선택되어 API 키 없이 동작합니다. AI 자동 분석을 사용하려면 위에서 <b>방식 B</b>로 바꿔 주세요.</span></div>
      </section>`;
  } else {
    const providerTabs = PROVIDER_ORDER.map(
      (key) =>
        `<button type="button" class="provider-tab ${key === activeKey ? 'active' : ''}" data-maction="provider-tab" data-provider="${key}">${escapeHtml(PROVIDER_META[key].short)}</button>`
    ).join('');
    const isOAuth = p.authType === 'oauth';
    const modelList = isOAuth ? p.oauthModels || [] : meta.models;
    const datalist = modelList.map((mod) => `<option value="${escapeHtml(mod)}"></option>`).join('');
    const modelPlaceholder = isOAuth ? p.oauthDefaultModel || p.defaultModel : p.defaultModel;
    const authToggle = p.oauthSupported
      ? `<div class="auth-toggle" role="tablist" aria-label="연결 방식">
          <button type="button" class="auth-tab ${isOAuth ? 'active' : ''}" data-maction="auth-type" data-auth="oauth">OAuth 로그인</button>
          <button type="button" class="auth-tab ${!isOAuth ? 'active' : ''}" data-maction="auth-type" data-auth="apiKey">API 키</button>
        </div>`
      : '';
    const keyBlock = isOAuth
      ? oauthPanelHtml(p, m, activeKey)
      : `<div class="field" style="margin-top:11px">
          <label class="field-label" for="sKey">API 키 <small>이 PC의 data/config.json에만 저장</small></label>
          <input class="input" id="sKey" type="password" data-sfield="apiKey" value="" placeholder="${escapeHtml(keyPlaceholder)}" autocomplete="new-password" spellcheck="false">
          <div class="key-status" id="keyStatus">${keyStatusHtml(p)}</div>
        </div>`;
    const test = m.testResult;
    const testHtml = test
      ? `<div class="test-result ${test.status}" id="testResult">${
          test.status === 'loading' ? '<span class="spinner dark"></span>' : icon(test.status === 'ok' ? 'check' : 'alert')
        }<span>${escapeHtml(test.message)}</span></div>`
      : `<div class="test-result" id="testResult"></div>`;
    const baseFieldValue = isOAuth ? p.oauthBaseUrl || '' : p.baseUrl || '';
    const baseFieldPlaceholder = isOAuth ? p.oauthDefaultUrl || '기본 엔드포인트 사용' : p.defaultBaseUrl || '';
    const advancedHtml = isOAuth && activeKey === 'google'
      ? ''
      : `<details class="details-advanced" ${m.advancedOpen ? 'open' : ''}>
          <summary>${isOAuth ? '고급 설정 · OAuth 엔드포인트 재정의' : '고급 설정 · API Base URL'}</summary>
          <div class="field">
            <label class="field-label" for="sBaseUrl">${isOAuth ? 'OAuth 엔드포인트' : 'Base URL'} <small>비워두면 기본 주소 사용</small></label>
            <input class="input" id="sBaseUrl" data-sfield="${isOAuth ? 'oauthBaseUrl' : 'baseUrl'}" value="${escapeHtml(baseFieldValue)}" placeholder="${escapeHtml(baseFieldPlaceholder)}" autocomplete="off" spellcheck="false">
          </div>
          <p class="field-hint">${
            isOAuth
              ? '일반적으로 비워두면 됩니다. 사내 프록시 등으로 OAuth 추론 주소를 바꿀 때만 입력하세요.'
              : 'OpenAI 호환 로컬 LLM이나 프록시를 쓸 때 주소를 바꿀 수 있어요. (예: http://127.0.0.1:11434/v1)'
          }</p>
        </details>`;
    const testHint = isOAuth ? '현재 OAuth 연결과 모델로 가볍게 응답을 확인해요.' : '현재 입력값으로 가볍게 응답을 확인해요.';
    const securityText = isOAuth
      ? 'OAuth 토큰은 이 PC의 <b>data/config.json</b>에만 저장되며, 화면·내보내기 파일·ZIP 백업에 포함되지 않아요.'
      : 'API 키는 이 PC의 <b>data/config.json</b>에만 저장되며, 화면·내보내기 파일·ZIP 백업에 포함되지 않아요.';
    aiSection = `
      <section class="settings-section">
        <h4 class="section-title"><span class="section-ic">${icon('key')}</span> AI 연결</h4>
        <p class="section-desc">API 키 없이 계정 OAuth 로그인으로 연결하거나, API 키를 직접 입력할 수 있어요. 멀티모달(비전)을 지원하는 모델을 선택하세요.</p>
        <div class="provider-tabs" role="tablist" aria-label="AI 제공사">${providerTabs}</div>
        ${authToggle}
        <div class="field">
          <label class="field-label" for="sModel">모델명 <small>목록에서 선택하거나 직접 입력</small></label>
          <input class="input" id="sModel" data-sfield="model" list="sModelList" value="${escapeHtml(p.model)}" placeholder="${escapeHtml(modelPlaceholder)}" autocomplete="off" spellcheck="false">
          <datalist id="sModelList">${datalist}</datalist>
        </div>
        ${keyBlock}
        ${advancedHtml}
        <div class="ai-form-actions">
          <button type="button" class="btn btn-outline btn-sm" data-maction="test-connection" ${m.testing ? 'disabled' : ''}>${m.testing ? '<span class="spinner dark"></span> 확인 중…' : `${icon('link')} 연결 테스트`}</button>
          <span class="panel-sub">${testHint}</span>
        </div>
        ${testHtml}
        <div class="security-note">${icon('shield')}<span>${securityText}</span></div>
      </section>`;
  }

  const storageSection = `
    <section class="settings-section">
      <h4 class="section-title"><span class="section-ic">${icon('database')}</span> 저장 공간 &amp; 백업</h4>
      <div class="path-row">
        <div class="path-box" id="dataPathBox">${escapeHtml(health.dataDir || '')}</div>
        <button type="button" class="icon-btn" data-maction="copy-path" title="저장 경로 복사" aria-label="저장 경로 복사">${icon('copy')}</button>
        <button type="button" class="btn btn-outline btn-sm" data-maction="open-folder" title="저장 폴더 열기">${icon('folder')} 폴더 열기</button>
      </div>
      <div class="storage-stats">
        <span class="stat-chip">레퍼런스 <b>${health.counts ? health.counts.references : '—'}</b></span>
        <span class="stat-chip">미디어 파일 <b>${health.counts ? health.counts.mediaFiles : '—'}</b></span>
        <span class="stat-chip">미디어 용량 <b>${health.counts ? formatBytes(health.counts.mediaBytes) : '—'}</b></span>
        <span class="stat-chip">분석 리포트 <b>${health.counts ? health.counts.analyzed : '—'}</b></span>
      </div>
      <div class="storage-actions">
        <button type="button" class="btn btn-outline btn-sm" data-maction="backup-now">${icon('download')} ZIP 백업 다운로드</button>
        <button type="button" class="btn btn-outline btn-sm" data-maction="restore-now">${icon('upload')} 백업 복원</button>
      </div>
      <p class="field-hint">모든 입력은 로컬 SQLite(<b>data/refpod.db</b>)에 즉시 자동 저장됩니다. 백업 ZIP에는 데이터와 <b>media/</b> 폴더가 함께 담기며 API 키는 포함되지 않아요.</p>
    </section>`;

  return `
    <div class="modal-overlay" data-maction="modal-close"></div>
    <div class="modal" role="dialog" aria-modal="true" aria-label="RefPod 설정">
      <div class="modal-head">
        <h3>${icon('settings')} 설정</h3>
        <button type="button" class="icon-btn" data-maction="modal-close" aria-label="설정 닫기">${icon('x')}</button>
      </div>
      <div class="modal-body">
        ${modeSection}
        ${aiSection}
        ${storageSection}
      </div>
      <div class="modal-foot">
        <button type="button" class="btn btn-ghost" data-maction="modal-close">닫기</button>
        <button type="button" class="btn btn-primary" data-maction="save-settings" ${m.saving ? 'disabled' : ''}>${m.saving ? '<span class="spinner"></span> 저장 중…' : `${icon('check')} 설정 저장`}</button>
      </div>
    </div>`;
}

function syncSettingsFieldsFromDom() {
  const m = state.modal;
  if (!m || m.type !== 'settings' || m.draft.mode === 'manual') return;
  const p = m.draft.providers[m.activeProvider];
  if (!p) return;
  const modelEl = $('#sModel');
  const keyEl = $('#sKey');
  const baseEl = $('#sBaseUrl');
  if (modelEl) p.model = modelEl.value;
  if (keyEl) {
    const typed = keyEl.value.trim();
    if (typed) {
      p.apiKey = keyEl.value;
      p.clearKey = false;
    } else if (p.clearKey) {
      p.apiKey = '';
    }
    // 화면에는 보안상 키를 다시 표시하지 않으므로, 테스트/탭 전환 후 빈 입력값으로 기존 draft 키를 지우지 않는다.
  }
  if (baseEl) {
    if (p.authType === 'oauth') p.oauthBaseUrl = baseEl.value;
    else p.baseUrl = baseEl.value;
  }
}

function syncSettingsField(el) {
  const m = state.modal;
  if (!m || m.type !== 'settings') return;
  const p = m.draft.providers[m.activeProvider];
  if (!p) return;
  const field = el.dataset.sfield;
  if (field === 'model') p.model = el.value;
  else if (field === 'baseUrl') p.baseUrl = el.value;
  else if (field === 'oauthBaseUrl') p.oauthBaseUrl = el.value;
  else if (field === 'apiKey') {
    p.apiKey = el.value;
    if (p.apiKey.trim()) p.clearKey = false;
    const ks = $('#keyStatus');
    if (ks) ks.innerHTML = keyStatusHtml(p);
    const tr = $('#testResult');
    if (tr) {
      tr.className = 'test-result';
      tr.innerHTML = '';
      m.testResult = null;
    }
  }
}

function settingsPayload() {
  const m = state.modal;
  const d = m.draft;
  const payload = { mode: d.mode, provider: d.provider, providers: {} };
  for (const key of PROVIDER_ORDER) {
    const p = d.providers[key];
    const fallbackModel = p.authType === 'oauth' ? p.oauthDefaultModel || p.defaultModel : p.defaultModel;
    const item = {
      model: String(p.model || '').trim() || fallbackModel,
      baseUrl: String(p.baseUrl || '').trim(),
      oauthBaseUrl: String(p.oauthBaseUrl || '').trim(),
    };
    if (p.oauthSupported) item.authType = p.authType === 'oauth' ? 'oauth' : 'apiKey';
    if (p.clearKey) item.clearKey = true;
    if (String(p.apiKey || '').trim()) item.apiKey = p.apiKey.trim();
    payload.providers[key] = item;
  }
  return payload;
}

async function startOAuthLogin() {
  const m = state.modal;
  if (!m || m.type !== 'settings' || m.oauthBusy) return;
  syncSettingsFieldsFromDom();
  const provider = m.activeProvider;
  cleanupOAuthFlow(m);
  m.oauthBusy = true;
  m.oauthError = '';
  m.testResult = null;
  renderModal({ preserveScroll: true });
  try {
    const res = await api(`/api/oauth/${provider}/login/start`, { method: 'POST' });
    m.oauthBusy = false;
    if (state.modal !== m) return;
    if (res.status === 'complete') {
      await refreshSettingsAfterOAuth(provider);
      toast(res.message || 'OAuth 연결이 완료됐어요.', 'success');
      return;
    }
    if (res.status === 'unavailable') {
      m.oauthError = res.message || '이 PC에서는 로그인을 시작할 수 없어요.';
      renderModal({ preserveScroll: true });
      return;
    }
    const interval = Math.max(2000, (Number(res.interval) || 2) * 1000);
    m.oauthFlow = {
      provider,
      flowId: res.flowId,
      method: res.method,
      userCode: res.userCode || '',
      verificationUri: res.verificationUri || '',
      verificationUriComplete: res.verificationUriComplete || '',
      authUrl: res.authUrl || '',
      message: res.message || '',
      interval,
      timer: null,
    };
    renderModal({ preserveScroll: true });
    if (res.method === 'loopback' && res.authUrl) {
      try {
        window.open(res.authUrl, '_blank', 'noopener');
      } catch {
        // 팝업 차단 시 화면의 링크 버튼 사용
      }
    }
    scheduleOAuthPoll(provider);
  } catch (err) {
    m.oauthBusy = false;
    m.oauthError = err.message || 'OAuth 로그인을 시작하지 못했어요.';
    renderModal({ preserveScroll: true });
  }
}

function scheduleOAuthPoll(provider) {
  const m = state.modal;
  if (!m || m.type !== 'settings' || !m.oauthFlow) return;
  const flow = m.oauthFlow;
  flow.timer = setTimeout(() => pollOAuthFlow(provider, flow), flow.interval || 2000);
}

async function pollOAuthFlow(provider, flow) {
  const m = state.modal;
  if (!m || m.type !== 'settings' || m.oauthFlow !== flow) return;
  try {
    const res = await api(`/api/oauth/${provider}/login/${flow.flowId}`);
    if (state.modal !== m || m.oauthFlow !== flow) return;
    if (res.status === 'complete') {
      m.oauthFlow = null;
      if (flow.timer) clearTimeout(flow.timer);
      await refreshSettingsAfterOAuth(provider);
      toast('OAuth 연결이 완료됐어요.', 'success');
      return;
    }
    if (res.status === 'pending') {
      if (res.interval) flow.interval = Math.max(2000, Number(res.interval) * 1000);
      scheduleOAuthPoll(provider);
      return;
    }
    m.oauthFlow = null;
    if (flow.timer) clearTimeout(flow.timer);
    m.oauthError = res.error || (res.status === 'expired' ? '로그인 시간이 만료됐어요. 다시 시도해 주세요.' : '로그인에 실패했어요.');
    renderModal({ preserveScroll: true });
  } catch (err) {
    if (state.modal !== m || m.oauthFlow !== flow) return;
    m.oauthFlow = null;
    if (flow.timer) clearTimeout(flow.timer);
    m.oauthError = err.message || '로그인 상태를 확인하지 못했어요.';
    renderModal({ preserveScroll: true });
  }
}

async function refreshSettingsAfterOAuth(provider) {
  const m = state.modal;
  try {
    const fresh = await api('/api/settings');
    state.settings = fresh;
    updateModePill();
    if (m && m.type === 'settings') {
      const fp = fresh.providers[provider];
      const dp = m.draft.providers[provider];
      if (fp && dp) {
        dp.oauth = fp.oauth;
        dp.hasKey = fp.hasKey;
        dp.keyHint = fp.keyHint;
      }
      m.oauthError = '';
      m.testResult = null;
      renderModal({ preserveScroll: true });
    }
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function importOAuthCli() {
  const m = state.modal;
  if (!m || m.type !== 'settings' || m.oauthBusy) return;
  const provider = m.activeProvider;
  m.oauthBusy = true;
  m.oauthError = '';
  renderModal({ preserveScroll: true });
  try {
    const res = await api(`/api/oauth/${provider}/import-cli`, { method: 'POST' });
    m.oauthBusy = false;
    await refreshSettingsAfterOAuth(provider);
    toast(res.message || 'CLI 로그인을 가져왔어요.', 'success');
  } catch (err) {
    m.oauthBusy = false;
    m.oauthError = err.message || 'CLI 로그인을 가져오지 못했어요.';
    renderModal({ preserveScroll: true });
  }
}

async function logoutOAuth() {
  const m = state.modal;
  if (!m || m.type !== 'settings') return;
  const provider = m.activeProvider;
  cleanupOAuthFlow(m);
  try {
    await api(`/api/oauth/${provider}/logout`, { method: 'POST' });
    await refreshSettingsAfterOAuth(provider);
    toast('OAuth 연결을 끊었어요.', 'success', 1800);
  } catch (err) {
    m.oauthError = err.message || '연결을 끊지 못했어요.';
    renderModal({ preserveScroll: true });
  }
}

async function testSettingsConnection() {
  const m = state.modal;
  if (!m || m.type !== 'settings' || m.testing) return;
  syncSettingsFieldsFromDom();
  const p = m.draft.providers[m.activeProvider];
  if (p.authType === 'oauth') {
    if (!p.oauth || !p.oauth.connected) {
      m.testResult = { status: 'fail', message: '먼저 OAuth 로그인을 완료해 주세요.' };
      renderModal({ preserveScroll: true });
      return;
    }
  } else if (p.clearKey && !String(p.apiKey || '').trim()) {
    m.testResult = { status: 'fail', message: '저장된 키를 삭제할 예정이에요. 새 키를 입력하거나 “삭제 취소”를 눌러 주세요.' };
    renderModal({ preserveScroll: true });
    return;
  }
  m.testing = true;
  m.testResult = { status: 'loading', message: '연결을 확인하는 중이에요…' };
  renderModal({ preserveScroll: true });
  try {
    const result = await api('/api/settings/test', {
      method: 'POST',
      body: {
        provider: m.activeProvider,
        apiKey: p.apiKey || '',
        model: p.model || '',
        baseUrl: p.baseUrl || '',
        oauthBaseUrl: p.oauthBaseUrl || '',
        authType: p.authType,
      },
    });
    m.testing = false;
    if (result.ok) {
      m.testResult = {
        status: 'ok',
        message: `연결 성공 · ${result.model} · ${result.latencyMs}ms${result.reply ? ` · 응답: ${result.reply}` : ''}`,
      };
    } else {
      m.testResult = {
        status: 'fail',
        message: `${result.error || '연결에 실패했어요.'}${result.detail ? ` (${String(result.detail).slice(0, 180)})` : ''}`,
      };
    }
  } catch (err) {
    m.testing = false;
    m.testResult = { status: 'fail', message: err.message };
  }
  if (state.modal === m) {
    renderModal({ preserveScroll: true });
    requestAnimationFrame(() => {
      const el = $('#testResult');
      if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
    });
  }
}

async function saveSettings() {
  const m = state.modal;
  if (!m || m.type !== 'settings' || m.saving) return;
  syncSettingsFieldsFromDom();
  m.saving = true;
  renderModal({ preserveScroll: true });
  try {
    const updated = await api('/api/settings', { method: 'PUT', body: settingsPayload() });
    state.settings = updated;
    updateModePill();
    m.saving = false;
    closeModal({ force: true });
    toast('설정이 저장됐어요.', 'success');
  } catch (err) {
    m.saving = false;
    renderModal({ preserveScroll: true });
    toast(err.message, 'error');
  }
}

/* --------------------------------- Restore ------------------------------- */

function openRestoreModal(file) {
  if (!file) return;
  if (!/\.zip$/i.test(file.name || '')) {
    toast('ZIP 백업 파일(.zip)만 복원할 수 있어요.', 'error');
    return;
  }
  state.modal = { type: 'restore', file, mode: 'merge', busy: false };
  renderModal();
}

function restoreModalHtml() {
  const m = state.modal;
  return `
    <div class="modal-overlay" data-maction="modal-close"></div>
    <div class="modal narrow" role="dialog" aria-modal="true" aria-label="백업 복원">
      <div class="modal-head">
        <h3>${icon('upload')} 백업 복원</h3>
        <button type="button" class="icon-btn" data-maction="modal-close" ${m.busy ? 'disabled' : ''} aria-label="복원 창 닫기">${icon('x')}</button>
      </div>
      <div class="modal-body">
        <div class="restore-file">
          ${icon('file')}
          <span><b>${escapeHtml(m.file.name)}</b><small>${formatBytes(m.file.size)} · RefPod 백업 ZIP</small></span>
        </div>
        <div class="callout info" style="margin-top:2px">
          ${icon('info')}
          <div class="callout-body">백업에 포함된 레퍼런스와 미디어를 복원합니다. API 키는 백업에 포함되지 않으므로 복원 후 필요하면 설정에서 다시 입력해 주세요.</div>
        </div>
        <div class="restore-options" role="radiogroup" aria-label="복원 방식">
          <label class="restore-option ${m.mode === 'merge' ? 'selected' : ''}" data-maction="restore-mode" data-mode="merge">
            <span class="mode-radio"></span>
            <span><b>기존 데이터에 병합 (추천)</b><span>현재 레퍼런스를 그대로 두고, 백업 항목을 새 레퍼런스로 추가합니다.</span></span>
          </label>
          <label class="restore-option danger ${m.mode === 'replace' ? 'selected' : ''}" data-maction="restore-mode" data-mode="replace">
            <span class="mode-radio"></span>
            <span><b>기존 데이터 전체 교체 (주의)</b><span>현재 레퍼런스와 로컬 미디어를 모두 지우고, 백업 내용으로 완전히 바꿉니다.</span></span>
          </label>
        </div>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn btn-ghost" data-maction="modal-close" ${m.busy ? 'disabled' : ''}>취소</button>
        <button type="button" class="btn ${m.mode === 'replace' ? 'btn-danger-solid' : 'btn-primary'}" data-maction="run-restore" ${m.busy ? 'disabled' : ''}>${m.busy ? '<span class="spinner"></span> 복원 중…' : m.mode === 'replace' ? '전체 교체로 복원' : '기존 데이터에 병합'}</button>
      </div>
    </div>`;
}

async function runRestore() {
  const m = state.modal;
  if (!m || m.type !== 'restore' || m.busy) return;
  m.busy = true;
  renderModal({ preserveScroll: true });
  try {
    const form = new FormData();
    form.append('file', m.file, m.file.name);
    const res = await api(`/api/restore?mode=${m.mode}`, { method: 'POST', formData: form });
    state.modal = null;
    renderModal();
    if (state.detail) {
      state.detail = null;
      const drawer = $('#drawerRoot');
      drawer.hidden = true;
      drawer.innerHTML = '';
    }
    resetFiltersState();
    state.initialLoaded = false;
    await loadReferences({ initial: true });
    if (state.health) {
      try {
        state.health = await api('/api/health');
      } catch {
        // ignore
      }
    }
    syncBodyScroll();
    toast(`${res.imported}개의 레퍼런스를 복원했어요.${res.mode === 'replace' ? ' 기존 데이터는 백업 내용으로 교체됐어요.' : ''}`, 'success', 3600);
  } catch (err) {
    m.busy = false;
    renderModal({ preserveScroll: true });
    toast(err.message, 'error');
  }
}

/* ==========================================================================
   Filters & View Controls
   ========================================================================== */

function resetFiltersState() {
  state.filters = { search: '', source: 'all', axis: 'all', favorite: false, sort: 'newest' };
  const searchInput = $('#searchInput');
  if (searchInput) searchInput.value = '';
  const clearBtn = $('#searchClear');
  if (clearBtn) clearBtn.hidden = true;
  const sortSelect = $('#sortSelect');
  if (sortSelect) sortSelect.value = 'newest';
}

function setFilter(patch, { debounce = false } = {}) {
  Object.assign(state.filters, patch);
  if (debounce) {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => loadReferences(), 220);
  } else {
    loadReferences();
  }
}

function setView(view) {
  state.view = view === 'sheet' ? 'sheet' : 'wallet';
  localStorage.setItem('refpod-view', state.view);
  renderContentHead();
  renderView();
}

/* ==========================================================================
   Export Menu
   ========================================================================== */

function setExportMenu(open) {
  state.exportOpen = open;
  const menu = $('#exportMenu');
  const btn = $('#exportBtn');
  if (menu) menu.hidden = !open;
  if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
}

async function handleExport(type) {
  setExportMenu(false);
  if (type === 'xlsx') {
    await downloadFrom('/api/export/xlsx', 'RefPod_reference_sheet.xlsx', '엑셀 시트(.xlsx)를 다운로드했어요. 썸네일 이미지도 함께 들어 있어요.');
  } else if (type === 'csv') {
    await downloadFrom('/api/export/csv', 'RefPod_reference_sheet.csv', 'CSV 파일을 다운로드했어요.');
  } else if (type === 'backup') {
    await downloadFrom('/api/backup', 'RefPod_backup.zip', '전체 백업(.zip)을 다운로드했어요.');
  } else if (type === 'tsv') {
    try {
      const res = await fetch('/api/export/tsv');
      if (!res.ok) throw new Error('TSV를 만들지 못했어요.');
      const text = await res.text();
      const ok = await copyText(text);
      if (ok) toast('Google Sheets용 TSV가 복사됐어요. 시트를 열고 Ctrl+V로 붙여넣으세요.', 'success', 3200);
      else toast('클립보드에 복사하지 못했어요.', 'error');
    } catch (err) {
      toast(err.message, 'error');
    }
  } else if (type === 'restore') {
    const input = $('#restoreFile');
    if (input) input.click();
  }
}

/* ==========================================================================
   Global Paste & Drag/Drop
   ========================================================================== */

function clipboardImageFiles(clipboardData) {
  if (!clipboardData) return [];
  const files = [];
  if (clipboardData.items && clipboardData.items.length) {
    for (const item of Array.from(clipboardData.items)) {
      if (item.kind === 'file' && String(item.type || '').startsWith('image/')) {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
  }
  if (!files.length && clipboardData.files && clipboardData.files.length) {
    for (const f of Array.from(clipboardData.files)) {
      if (String(f.type || '').startsWith('image/')) files.push(f);
    }
  }
  return files;
}

async function handleGlobalPaste(e) {
  if (state.modal) return;
  const files = clipboardImageFiles(e.clipboardData);
  if (!files.length) return;
  e.preventDefault();
  if (state.detail) {
    await uploadFilesToCurrent(files, { source: 'paste' });
  } else {
    await createLocalFromFiles(files, { source: 'paste' });
  }
}

function hasDraggedFiles(e) {
  const dt = e.dataTransfer;
  if (!dt) return false;
  if (dt.types) {
    for (const t of Array.from(dt.types)) {
      if (t === 'Files') return true;
    }
  }
  return false;
}

function showDropOverlay() {
  const overlay = $('#dropOverlay');
  const title = $('#dropTitle');
  const desc = $('#dropDesc');
  if (!overlay) return;
  if (state.detail) {
    const ref = state.detail.ref;
    const label = ref.title || ref.keywords || `No. ${pad2(ref.no ?? ref.id)}`;
    title.textContent = '현재 레퍼런스에 추가돼요';
    desc.textContent = `“${label}”에 이미지·영상을 추가합니다`;
  } else {
    title.textContent = '여기에 놓으면 새 레퍼런스로 저장돼요';
    desc.textContent = '이미지(PNG·JPG·WEBP)와 영상(MP4·MOV·WEBM)을 놓아 주세요';
  }
  overlay.hidden = false;
}

function hideDropOverlay() {
  const overlay = $('#dropOverlay');
  if (overlay) overlay.hidden = true;
}

async function handleGlobalDrop(e) {
  if (!hasDraggedFiles(e)) return;
  e.preventDefault();
  state.dragDepth = 0;
  hideDropOverlay();
  if (state.modal) {
    toast('열린 창을 닫고 파일을 다시 놓아 주세요.', 'info');
    return;
  }
  const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
  if (!files.length) return;
  if (state.detail) await uploadFilesToCurrent(files, { source: 'drop' });
  else await createLocalFromFiles(files, { source: 'drop' });
}

/* ==========================================================================
   Event Binding
   ========================================================================== */

function bindGlobalEvents() {
  /* Theme */
  $('#themeToggle').addEventListener('click', () => {
    const next = getTheme() === 'dark' ? 'light' : 'dark';
    localStorage.setItem('refpod-theme', next);
    applyTheme(next);
  });

  /* Topbar */
  $('#modePill').addEventListener('click', openSettingsModal);
  $('#settingsBtn').addEventListener('click', openSettingsModal);
  $('#exportBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    setExportMenu(!state.exportOpen);
  });
  $('#exportMenu').addEventListener('click', (e) => {
    const item = e.target.closest('[data-export]');
    if (item) handleExport(item.dataset.export);
  });
  document.addEventListener('click', (e) => {
    if (state.exportOpen && !e.target.closest('.export-wrap')) setExportMenu(false);
    if (axisPopoverState && !e.target.closest('.axis-popover') && !e.target.closest('[data-action="edit-axes"]')) {
      closeAxisPopover();
    }
  });

  /* Quick capture */
  $('#captureForm').addEventListener('submit', (e) => {
    e.preventDefault();
    collectFromUrl();
  });
  $('#urlInput').addEventListener('input', (e) => updateUrlBadge(e.target.value));
  $('#pickFilesBtn').addEventListener('click', () => $('#quickFiles').click());
  $('#quickFiles').addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length) await createLocalFromFiles(files, { source: 'files' });
  });
  $('#drawerFiles').addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length) await uploadFilesToCurrent(files, { source: 'files' });
  });
  $('#restoreFile').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (file) openRestoreModal(file);
  });

  /* Filters */
  $('#searchInput').addEventListener('input', (e) => {
    const value = e.target.value;
    state.filters.search = value;
    const clearBtn = $('#searchClear');
    if (clearBtn) clearBtn.hidden = !value;
    setFilter({}, { debounce: true });
  });
  $('#searchInput').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      if (e.target.value) {
        e.target.value = '';
        state.filters.search = '';
        const clearBtn = $('#searchClear');
        if (clearBtn) clearBtn.hidden = true;
        loadReferences();
      }
      e.target.blur();
    }
  });
  $('#searchClear').addEventListener('click', () => {
    const input = $('#searchInput');
    if (input) {
      input.value = '';
      input.focus();
    }
    state.filters.search = '';
    const clearBtn = $('#searchClear');
    if (clearBtn) clearBtn.hidden = true;
    loadReferences();
  });
  $('#favFilter').addEventListener('click', () => {
    state.filters.favorite = !state.filters.favorite;
    loadReferences();
  });
  $('#sourceChips').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-source-filter]');
    if (!chip) return;
    state.filters.source = chip.dataset.sourceFilter;
    loadReferences();
  });
  $('#axisChips').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-axis-filter]');
    if (!chip) return;
    state.filters.axis = chip.dataset.axisFilter;
    loadReferences();
  });
  $('#sortSelect').addEventListener('change', (e) => {
    state.filters.sort = e.target.value;
    loadReferences();
  });
  $$('.view-btn').forEach((btn) => {
    btn.addEventListener('click', () => setView(btn.dataset.view));
  });

  /* Empty state actions */
  $('#emptyState').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-empty-action]');
    if (!btn) return;
    const action = btn.dataset.emptyAction;
    if (action === 'focus-url') {
      const input = $('#urlInput');
      if (input) {
        input.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setTimeout(() => input.focus(), 260);
      }
    } else if (action === 'pick-files') {
      $('#quickFiles').click();
    } else if (action === 'reset-filters') {
      resetFiltersState();
      loadReferences();
    }
  });

  /* Wallet cards (delegated) */
  const wallet = $('#walletView');
  wallet.addEventListener('click', (e) => {
    const actionEl = e.target.closest('[data-action]');
    if (actionEl) {
      e.stopPropagation();
      const action = actionEl.dataset.action;
      const id = Number(actionEl.dataset.id);
      if (action === 'favorite') toggleFavorite(id);
      else if (action === 'copy-prompt') copyDirective(findRef(id), actionEl);
      return;
    }
    const card = e.target.closest('.ref-card');
    if (card) openDetail(Number(card.dataset.id));
  });
  wallet.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.target.closest('button, a, input, textarea, select')) return;
    const card = e.target.closest('.ref-card');
    if (card) {
      e.preventDefault();
      openDetail(Number(card.dataset.id));
    }
  });

  /* Sheet (delegated) */
  const sheetBody = $('#sheetBody');
  sheetBody.addEventListener('click', (e) => {
    const actionEl = e.target.closest('[data-action]');
    if (actionEl) {
      const action = actionEl.dataset.action;
      const id = Number(actionEl.dataset.id);
      if (action === 'favorite') {
        e.stopPropagation();
        toggleFavorite(id);
      } else if (action === 'open') {
        openDetail(id);
      } else if (action === 'copy-prompt') {
        e.stopPropagation();
        copyDirective(findRef(id), actionEl);
      } else if (action === 'edit-axes') {
        e.stopPropagation();
        const ref = findRef(id);
        if (ref) openAxisPopover(actionEl, ref);
      }
      return;
    }
    if (e.target.closest('a.cell-icon-btn')) return;
    const editable = e.target.closest('.cell-editable');
    if (editable) beginInlineEdit(editable);
  });
  sheetBody.addEventListener('change', async (e) => {
    const select = e.target.closest('[data-source-select]');
    if (!select) return;
    const id = Number(select.dataset.sourceSelect);
    const ref = findRef(id);
    if (!ref || ref.source === select.value) return;
    try {
      const res = await api(`/api/references/${id}`, { method: 'PATCH', body: { source: select.value } });
      applyUpdatedRef(res.reference);
      markSheetSaved();
      await loadReferences({ silent: true });
    } catch (err) {
      toast(err.message, 'error');
      select.value = ref.source;
    }
  });

  /* Drawer (delegated) */
  const drawerRoot = $('#drawerRoot');
  drawerRoot.addEventListener('click', async (e) => {
    const d = state.detail;
    if (!d) return;
    const target = e.target.closest('[data-daction]');
    if (!target) return;
    const action = target.dataset.daction;
    if (action === 'close-drawer') {
      closeDrawer();
    } else if (action === 'toggle-favorite') {
      await toggleFavorite(d.id);
    } else if (action === 'delete-ref') {
      await deleteReference(d.id);
    } else if (action === 'preview') {
      const ptype = target.dataset.ptype;
      d.videoError = '';
      d.preview = {
        key: target.dataset.key || '',
        type: ptype,
        url: target.dataset.url || '',
        captureId: target.dataset.captureId || null,
        videoId: target.dataset.videoId || null,
        name: target.dataset.name || '',
      };
      renderStageAndStrip();
    } else if (action === 'pick-files') {
      $('#drawerFiles').click();
    } else if (action === 'capture-frame') {
      await captureVideoFrame();
    } else if (action === 'copy-image') {
      await copyCurrentImage();
    } else if (action === 'copy-full-prompt') {
      await copyFullPrompt();
    } else if (action === 'copy-prompt') {
      await copyDirective(d.ref, target);
    } else if (action === 'copy-report') {
      await copyReport();
    } else if (action === 'download-report') {
      downloadReport();
    } else if (action === 'report-tab') {
      await switchReportTab(target.dataset.tab);
    } else if (action === 'save-report') {
      await saveReportDraft({ showToast: true });
    } else if (action === 'toggle-axis') {
      await toggleDetailAxis(target.dataset.axis);
    } else if (action === 'refetch') {
      await refetchCurrent();
    } else if (action === 'open-settings') {
      openSettingsModal();
    } else if (action === 'switch-manual') {
      await switchToManualMode();
    } else if (action === 'run-ai') {
      await runAiAnalysis();
    } else if (action === 'auto-organize') {
      await autoOrganize();
    } else if (action === 'set-thumbnail') {
      await setPreviewAsThumbnail();
    } else if (action === 'delete-capture') {
      await deleteCapture(d.preview.captureId);
    } else if (action === 'copy-thumb-url') {
      const ytId = d.preview.videoId || getYouTubeId(d.ref);
      const url = (d.ref.meta && d.ref.meta.thumbnailRemote) || (ytId ? `https://img.youtube.com/vi/${ytId}/hqdefault.jpg` : '');
      if (!url) {
        toast('복사할 썸네일 주소가 없어요.', 'info');
      } else {
        const ok = await copyText(url);
        toast(ok ? '썸네일 주소를 복사했어요.' : '클립보드에 복사하지 못했어요.', ok ? 'success' : 'error', 1800);
      }
    }
  });

  drawerRoot.addEventListener('change', async (e) => {
    const d = state.detail;
    const el = e.target.closest('[data-dfield]');
    if (!d || !el) return;
    const field = el.dataset.dfield;
    if (field === 'report') {
      await saveReportDraft();
      return;
    }
    if (field === 'manualText') return;
    const ref = d.ref;
    let value;
    if (field === 'source') value = el.value;
    else if (field === 'tags') value = parseTagsInput(el.value);
    else value = el.value.trim();

    if (field === 'tags') {
      if (JSON.stringify(value) === JSON.stringify(ref.tags || [])) {
        el.value = (ref.tags || []).join(', ');
        return;
      }
    } else if (value === (ref[field] || '')) {
      if (field !== 'source') el.value = ref[field] || '';
      return;
    }
    const updated = await queueDetailSave(d.id, { [field]: value });
    if (!updated) {
      if (!el.isConnected) return;
      if (field === 'tags') el.value = (ref.tags || []).join(', ');
      else if (field !== 'source') el.value = ref[field] || '';
      return;
    }
    if (el.isConnected) {
      if (field === 'tags') el.value = (updated.tags || []).join(', ');
      else if (field !== 'source') el.value = updated[field] || '';
    }
  });

  drawerRoot.addEventListener('input', (e) => {
    const d = state.detail;
    if (!d) return;
    if (e.target && e.target.id === 'manualResult') d.manualText = e.target.value;
    else if (e.target && e.target.id === 'reportEditor') d.reportDraft = e.target.value;
  });

  drawerRoot.addEventListener('keydown', (e) => {
    const d = state.detail;
    if (!d) return;
    if (e.target && e.target.id === 'reportEditor' && (e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      saveReportDraft({ showToast: true });
    } else if (e.target && e.target.id === 'manualResult' && (e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      autoOrganize();
    }
  });

  /* Modal (delegated) */
  const modalRoot = $('#modalRoot');
  modalRoot.addEventListener('click', async (e) => {
    const m = state.modal;
    if (!m) return;
    if (m.type === 'confirm') {
      if (e.target.closest('[data-maction="modal-confirm"]')) {
        const resolve = m.resolve;
        state.modal = null;
        renderModal();
        if (resolve) resolve(true);
      } else if (e.target.closest('[data-maction="modal-cancel"]') || e.target.classList.contains('modal-overlay')) {
        const resolve = m.resolve;
        state.modal = null;
        renderModal();
        if (resolve) resolve(false);
      }
      return;
    }
    if (m.type === 'restore') {
      const modeEl = e.target.closest('[data-maction="restore-mode"]');
      if (modeEl) {
        if (m.busy) return;
        m.mode = modeEl.dataset.mode === 'replace' ? 'replace' : 'merge';
        renderModal({ preserveScroll: true });
        return;
      }
      if (e.target.closest('[data-maction="run-restore"]')) {
        await runRestore();
        return;
      }
      if (e.target.closest('[data-maction="modal-close"]') || e.target.classList.contains('modal-overlay')) {
        closeModal();
      }
      return;
    }
    if (m.type === 'settings') {
      const actEl = e.target.closest('[data-maction]');
      if (!actEl) return;
      const action = actEl.dataset.maction;
      if (action === 'modal-close' || action === 'modal-cancel') {
        closeModal();
      } else if (action === 'set-mode') {
        syncSettingsFieldsFromDom();
        m.draft.mode = actEl.dataset.mode === 'manual' ? 'manual' : 'auto';
        m.testResult = null;
        renderModal({ preserveScroll: true });
      } else if (action === 'provider-tab') {
        syncSettingsFieldsFromDom();
        cleanupOAuthFlow(m);
        m.activeProvider = actEl.dataset.provider;
        m.testResult = null;
        m.oauthError = '';
        renderModal({ preserveScroll: true });
      } else if (action === 'auth-type') {
        syncSettingsFieldsFromDom();
        const p = m.draft.providers[m.activeProvider];
        const next = actEl.dataset.auth === 'apiKey' ? 'apiKey' : 'oauth';
        if (p.authType !== next) {
          cleanupOAuthFlow(m);
          p.authType = next;
          const model = String(p.model || '').trim();
          if (next === 'oauth') {
            const oauthModels = p.oauthModels || [];
            if (!oauthModels.includes(model)) p.model = p.oauthDefaultModel || oauthModels[0] || model;
          } else {
            const apiModels = (PROVIDER_META[m.activeProvider] && PROVIDER_META[m.activeProvider].models) || [];
            if (!apiModels.includes(model)) p.model = p.defaultModel;
          }
          m.testResult = null;
          m.oauthError = '';
        }
        renderModal({ preserveScroll: true });
      } else if (action === 'oauth-login') {
        await startOAuthLogin();
      } else if (action === 'oauth-cancel') {
        cleanupOAuthFlow(m);
        m.oauthError = '';
        renderModal({ preserveScroll: true });
      } else if (action === 'oauth-import') {
        await importOAuthCli();
      } else if (action === 'oauth-logout') {
        await logoutOAuth();
      } else if (action === 'clear-key') {
        syncSettingsFieldsFromDom();
        const p = m.draft.providers[m.activeProvider];
        p.apiKey = '';
        p.clearKey = true;
        renderModal({ preserveScroll: true });
      } else if (action === 'undo-clear-key') {
        syncSettingsFieldsFromDom();
        const p = m.draft.providers[m.activeProvider];
        p.clearKey = false;
        renderModal({ preserveScroll: true });
      } else if (action === 'discard-new-key') {
        syncSettingsFieldsFromDom();
        const p = m.draft.providers[m.activeProvider];
        p.apiKey = '';
        p.clearKey = false;
        m.testResult = null;
        renderModal({ preserveScroll: true });
      } else if (action === 'test-connection') {
        await testSettingsConnection();
      } else if (action === 'save-settings') {
        await saveSettings();
      } else if (action === 'copy-path') {
        const pathText = (m.health && m.health.dataDir) || '';
        const ok = await copyText(pathText);
        toast(ok ? '저장 경로를 복사했어요.' : '복사하지 못했어요.', ok ? 'success' : 'error', 1700);
      } else if (action === 'open-folder') {
        try {
          const res = await api('/api/system/open-folder', { method: 'POST' });
          toast(res.ok ? '저장 폴더를 열었어요.' : '폴더를 열지 못했어요.', res.ok ? 'success' : 'error', 1800);
        } catch (err) {
          toast(err.message, 'error');
        }
      } else if (action === 'backup-now') {
        await downloadFrom('/api/backup', 'RefPod_backup.zip', '전체 백업(.zip)을 다운로드했어요.');
      } else if (action === 'restore-now') {
        $('#restoreFile').click();
      }
    }
  });

  modalRoot.addEventListener('input', (e) => {
    const m = state.modal;
    if (!m || m.type !== 'settings') return;
    const el = e.target.closest('[data-sfield]');
    if (el) syncSettingsField(el);
  });

  modalRoot.addEventListener(
    'toggle',
    (e) => {
      const m = state.modal;
      if (m && m.type === 'settings' && e.target && e.target.matches('details.details-advanced')) {
        m.advancedOpen = e.target.open;
      }
    },
    true
  );

  /* Global paste & drag/drop */
  document.addEventListener('paste', handleGlobalPaste);

  window.addEventListener('dragenter', (e) => {
    if (!hasDraggedFiles(e) || state.modal) return;
    e.preventDefault();
    state.dragDepth += 1;
    showDropOverlay();
  });
  window.addEventListener('dragover', (e) => {
    if (!hasDraggedFiles(e) || state.modal) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasDraggedFiles(e) || state.modal) return;
    state.dragDepth = Math.max(0, state.dragDepth - 1);
    if (state.dragDepth === 0) hideDropOverlay();
  });
  window.addEventListener('drop', handleGlobalDrop);

  /* Image error fallback */
  document.addEventListener(
    'error',
    (e) => {
      const t = e.target;
      if (!t || t.tagName !== 'IMG') return;
      if (t.classList.contains('card-img')) t.classList.add('is-broken');
      else if (t.closest('.thumb-cell')) {
        const cell = t.closest('.thumb-cell');
        cell.classList.add('empty');
        cell.textContent = '이미지 오류';
      } else if (t.closest('.capture-mini')) {
        t.style.display = 'none';
      } else if (t.closest('.strip-tile')) {
        t.style.opacity = '0.25';
      }
    },
    true
  );

  /* Global keyboard shortcuts */
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (state.exportOpen) {
        setExportMenu(false);
        return;
      }
      if (axisPopoverState) {
        closeAxisPopover();
        return;
      }
      if (state.modal) {
        if (state.modal.type === 'confirm') {
          const resolve = state.modal.resolve;
          state.modal = null;
          renderModal();
          if (resolve) resolve(false);
        } else {
          closeModal();
        }
        return;
      }
      if (state.detail) {
        closeDrawer();
        return;
      }
    }
    if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const t = e.target;
      const tag = t && t.tagName ? t.tagName.toLowerCase() : '';
      const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || (t && t.isContentEditable);
      if (!typing && !state.modal && !state.detail) {
        e.preventDefault();
        const input = $('#searchInput');
        if (input) input.focus();
      }
    }
  });
}

/* ==========================================================================
   Boot
   ========================================================================== */

async function init() {
  applyTheme(getTheme());
  bindGlobalEvents();
  renderSkeletons();
  try {
    const [settings, health] = await Promise.all([api('/api/settings'), api('/api/health')]);
    state.settings = settings;
    state.health = health;
    updateModePill();
    await loadReferences({ initial: true });
  } catch (err) {
    toast(err.message, 'error');
    const empty = $('#emptyState');
    empty.hidden = false;
    empty.innerHTML = `
      <div class="empty-ic">${icon('alert')}</div>
      <h3>RefPod를 불러오지 못했어요</h3>
      <p>${escapeHtml(err.message)}</p>
      <div class="empty-actions"><button class="btn btn-primary" type="button" onclick="location.reload()">${icon('refresh')} 새로고침</button></div>`;
  }
}

init();
