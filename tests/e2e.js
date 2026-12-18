'use strict';

/**
 * RefPod 실제 브라우저 E2E 검증 스크립트
 * 실행: npm run test:ui
 * Chrome 또는 Edge가 설치되어 있어야 합니다. (YouTube 수집 테스트 1건은 인터넷 연결 필요)
 */

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const AdmZip = require('adm-zip');
const { chromium } = require('playwright-core');
const { createApp } = require('../server/app');

const ROOT = path.join(__dirname, '..');
const TMP = path.join(__dirname, '.tmp');
const DATA_DIR = path.join(TMP, 'e2e-data');
const SHOT_DIR = path.join(TMP, 'e2e-screens');
const FIXTURE_VIDEO = path.join(__dirname, 'fixtures', 'test-clip.mp4');

const MOCK_REPORT = `# 모의 레퍼런스 6축 분석

- 제목: Mock Neon Reference
- 출처: Local Test
- 사양: 16:9 · 4K (추정)
- 컨셉: 모의 네온 · 젖은 노면
- 분석일: 2026-12-17

## 컷 구조표

| # | TC | 내용 | 샷타입 |
|---|---|---|---|
| 1 | 00:00–00:02 | 네온이 반사되는 젖은 도로 | 와이드 |
| 2 | 00:02–00:04 | 인물 실루엣 클로즈업 | 미디엄 |

## ① 라이팅
- 측면 네온 실용광이 키 라이트 역할을 한다.
- 딥 블루 앰비언트가 섀도우를 채운다.
- 지평선 부근에 보랏빛 헤이즈를 깐다.
- 재현 키워드: neon backlight, wet reflection

## ② 재질·텍스처
- 젖은 아스팔트의 입자와 얇은 수막이 반사된다.
- 재현 키워드: wet asphalt texture, film grain

## ③ 구도·카메라
- 낮은 수평선과 로우 앵글 구도.
- 재현 키워드: low angle, wide lens

## ④ VFX
- 노면 반사 시뮬레이션 레이어.
- 재현 키워드: neon reflection simulation

## ⑤ 컬러 그레이드
- 딥 네이비 섀도우와 마젠타 포인트.
- 시안과 앰버를 보조 포인트로 배치한다.
- 하이라이트 롤오프를 완만하게 유지한다.
- 재현 키워드: deep navy shadows, magenta accents

## ⑥ 텍스트·CG
- 절제된 엔드카드 타이포.
- 재현 키워드: minimal typography

## 한 줄 총평
모의 네온 · 젖은 노면 · 시네마틱 대비를 핵심 자산으로 고정한다.`;

const MANUAL_REPORT = MOCK_REPORT.replace('- 컨셉: 모의 네온 · 젖은 노면', '- 컨셉: 수동 정리 키워드 · 테스트').replace(
  '모의 네온 · 젖은 노면 · 시네마틱 대비를 핵심 자산으로 고정한다.',
  '수동 정리 이유가 핵심이다. 수동 정리 키워드 · 테스트 · 시네마틱 대비를 자산으로 고정한다.'
);

const MOCK_ANALYSIS = {
  axes: ['vfx', 'color'],
  keywords: '모의 네온 · 젖은 노면',
  why: '자동 분석이 제안한 선정 이유',
  prompt_directive: 'mock neon backlight, wet asphalt reflection, cinematic',
  report: MOCK_REPORT,
};

let mockServer;
let mockBase;
let instance;
let server;
let baseUrl;
let browser;
let context;
let page;
const consoleErrors = [];
const pageErrors = [];
const badResponses = [];

function log(msg) {
  console.log(`\n[E2E] ${msg}`);
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

function startMockServer() {
  return new Promise((resolve) => {
    mockServer = http.createServer(async (req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      try {
        if (u.pathname.endsWith('/chat/completions') && req.method === 'POST') {
          const body = JSON.parse((await readBody(req)) || '{}');
          const systemText = body.messages && body.messages[0] ? String(body.messages[0].content || '') : '';
          const isTest = /connection test/i.test(systemText);
          const content = isTest ? 'OK' : JSON.stringify(MOCK_ANALYSIS);
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }], usage: { total_tokens: 50 } }));
          return;
        }
        if (u.pathname === '/page') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`<!doctype html><html><head><title>Fallback</title>
            <meta property="og:title" content="Mock OG Page">
            <meta property="og:description" content="E2E OG description">
            <meta property="og:image" content="/og.png">
          </head><body>ok</body></html>`);
          return;
        }
        if (u.pathname === '/og.png') {
          const p = path.join(DATA_DIR, 'media', 'seed_shotdeck.png');
          res.writeHead(200, { 'Content-Type': 'image/png' });
          res.end(fs.existsSync(p) ? fs.readFileSync(p) : Buffer.alloc(0));
          return;
        }
        if (u.pathname === '/page-blocked') {
          res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<html><head><title>Forbidden</title></head><body>blocked</body></html>');
          return;
        }
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end('{"error":"mock not found"}');
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: String(err) }));
      }
    });
    mockServer.listen(0, '127.0.0.1', () => {
      mockBase = `http://127.0.0.1:${mockServer.address().port}`;
      resolve();
    });
  });
}

async function apiGet(p) {
  const res = await fetch(baseUrl + p);
  return res.json();
}

async function getRefs() {
  return (await apiGet('/api/references?sort=no')).items;
}

async function waitForRefCount(expected, timeout = 12000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const refs = await getRefs();
    if (refs.length === expected) return refs;
    await new Promise((r) => setTimeout(r, 200));
  }
  const refs = await getRefs();
  throw new Error(`Expected ${expected} refs, got ${refs.length}`);
}

async function waitForRefMatch(predicate, timeout = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const refs = await getRefs();
    const found = refs.find(predicate);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Timed out waiting for reference match');
}

async function closeDrawerIfOpen() {
  const open = await page.locator('#drawerRoot').evaluate((el) => !el.hidden);
  if (!open) return;
  await page.locator('.drawer-head [data-daction="close-drawer"]').click();
  await page.waitForFunction(() => document.getElementById('drawerRoot').hidden, null, { timeout: 10000 });
  await page.waitForTimeout(250);
}

async function openCardByText(text) {
  await page.locator('.ref-card', { hasText: text }).first().click();
  await page.waitForSelector('.drawer', { timeout: 10000 });
  await page.waitForTimeout(350);
}

async function openSettings() {
  await page.locator('#settingsBtn').click();
  await page.waitForSelector('#modalRoot .modal', { timeout: 6000 });
  await page.waitForTimeout(250);
}

async function saveSettingsModal() {
  await page.locator('[data-maction="save-settings"]').click();
  await page.waitForFunction(() => document.getElementById('modalRoot').hidden, null, { timeout: 10000 });
  await page.waitForTimeout(300);
}

async function downloadFromMenu(type) {
  await page.locator('#exportBtn').click();
  await page.waitForSelector('#exportMenu:not([hidden])');
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 30000 }),
    page.locator(`[data-export="${type}"]`).click(),
  ]);
  const name = download.suggestedFilename();
  const target = path.join(TMP, `e2e-${type}-${Date.now()}-${name.replace(/[^\w.\-가-힣]/g, '_')}`);
  await download.saveAs(target);
  return { path: target, name };
}

async function main() {
  if (!fs.existsSync(FIXTURE_VIDEO)) {
    throw new Error('테스트용 영상이 없습니다: ' + FIXTURE_VIDEO + ' (ffmpeg로 생성 필요)');
  }
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(SHOT_DIR, { recursive: true });

  await startMockServer();
  instance = createApp({ dataDir: DATA_DIR });
  await new Promise((resolve) => {
    server = instance.app.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });

  const executablePath = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ].find((p) => fs.existsSync(p));
  if (!executablePath) throw new Error('Chrome 또는 Edge 브라우저를 찾지 못했어요.');

  browser = await chromium.launch({ executablePath, headless: true, args: ['--no-proxy-server', '--proxy-bypass-list=*'] });
  context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    acceptDownloads: true,
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseUrl });
  page = await context.newPage();
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const where = msg.location().url || '';
    // YouTube 임베드 내부의 외부 광고 스크립트 오류는 RefPod 자체 오류가 아니므로 제외
    if (/doubleclick\.net|googlevideo\.com|youtube\.com\/embed|youtube\.com\/s\//i.test(where)) return;
    if (/doubleclick\.net|googlevideo\.com/i.test(msg.text())) return;
    consoleErrors.push(`${msg.text()} @ ${where || 'unknown'}`);
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('response', (res) => {
    if (res.status() >= 400 && res.url().startsWith(baseUrl)) badResponses.push({ status: res.status(), url: res.url() });
  });

  /* ------------------------------ 1. 홈 ------------------------------ */
  log('1. 홈 화면 로드 및 시드 3건 확인');
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.ref-card', { timeout: 15000 });
  await page.waitForTimeout(500);
  assert.equal(await page.title(), '레프팟 RefPod — 나만의 레퍼런스 지갑');
  assert.equal(await page.locator('.ref-card').count(), 3);
  assert.equal(await page.locator('#totalStat').textContent(), '3');
  assert.equal(await page.locator('#favStat').textContent(), '1');
  assert.equal(await page.locator('#analyzedStat').textContent(), '3');
  await page.screenshot({ path: path.join(SHOT_DIR, '01-home.png'), fullPage: true });

  /* --------------------------- 2. URL 수집(YouTube) --------------------------- */
  log('2. 빠른 수집 바에서 실제 YouTube URL 수집 → 저장하고 계속(포커스 유지) → 카드에서 상세 열기');
  await page.locator('#urlInput').fill('https://youtu.be/dQw4w9WgXcQ');
  assert.equal(await page.locator('#urlSourceText').textContent(), 'YouTube');
  await page.locator('#urlInput').press('Enter');
  // 기본은 "저장하고 계속": 저장 즉시 응답하고 상세를 자동으로 열지 않으며 입력 포커스를 유지한다.
  const refs4 = await waitForRefCount(4);
  await page.waitForFunction(() => document.querySelectorAll('.ref-card').length === 4, null, { timeout: 8000 });
  assert.equal(await page.locator('#drawerRoot').evaluate((el) => el.hidden), true, 'quick capture keeps drawer closed');
  assert.equal(await page.locator('#urlInput').inputValue(), '');
  assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'urlInput');
  // 미리보기(제목·썸네일)는 백그라운드에서 준비된다.
  let ytRef = refs4.find((r) => r.source === 'youtube' && String(r.url).includes('dQw4w9WgXcQ'));
  assert.ok(ytRef, 'youtube ref saved immediately');
  for (let i = 0; i < 100 && !(ytRef && ytRef.thumbnail); i++) {
    await new Promise((r) => setTimeout(r, 250));
    ytRef = (await getRefs()).find((r) => r.id === ytRef.id);
  }
  assert.ok(ytRef && ytRef.thumbnail, 'background preview prepared');
  // 저장된 카드(최신 = 맨 앞)를 열어 플레이어·썸네일 확인
  await page.locator('.ref-card').first().click();
  await page.waitForSelector('.drawer', { timeout: 10000 });
  await page.waitForSelector('.drawer iframe', { timeout: 15000 });
  const iframeSrc = await page.locator('.drawer iframe').getAttribute('src');
  assert.ok(iframeSrc.includes('youtube.com/embed/dQw4w9WgXcQ'), 'iframe embeds video');
  const ytTitle = await page.locator('#dTitle').inputValue();
  assert.ok(ytTitle.length > 0, 'YouTube title fetched');
  assert.ok((await page.locator('.strip-tile').count()) >= 2, 'thumbnail + add tiles');
  await page.screenshot({ path: path.join(SHOT_DIR, '02-youtube-detail.png') });
  await closeDrawerIfOpen();
  await waitForRefCount(4);
  assert.equal(await page.locator('.ref-card').count(), 4);

  /* --------------------------- 3. Ctrl+V 이미지 저장 --------------------------- */
  log('3. Ctrl+V 이미지 붙여넣기 → 새 Local File 레퍼런스 즉시 저장 + 필드 자동 저장');
  const pasted = await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 640;
    c.height = 360;
    const ctx = c.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, 640, 360);
    g.addColorStop(0, '#6020ff');
    g.addColorStop(1, '#ff5db1');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 640, 360);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 44px sans-serif';
    ctx.fillText('CLIPBOARD PASTE', 110, 200);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const file = new File([blob], 'clipboard.png', { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(file);
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    return { files: dt.files.length };
  });
  assert.equal(pasted.files, 1);
  await page.waitForSelector('.drawer', { timeout: 10000 });
  await page.waitForSelector('#detailImage');
  assert.equal(await page.locator('#dSource').inputValue(), 'local');
  assert.equal(await page.locator('.strip-tile').count(), 1, 'thumbnail and capture tile deduped');
  await page.locator('#dTitle').fill('붙여넣은 캡처 테스트');
  await page.locator('#dTitle').press('Tab');
  await page.waitForFunction(() => document.getElementById('saveState')?.textContent === '저장됨', null, { timeout: 5000 });
  await page.locator('#dKeywords').fill('네온 테스트 · 붙여넣기');
  await page.locator('#dKeywords').press('Tab');
  await page.waitForTimeout(500);
  await page.locator('#dTags').fill('붙여넣기, 테스트');
  await page.locator('#dTags').press('Tab');
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(SHOT_DIR, '03-pasted-detail.png') });
  await closeDrawerIfOpen();
  const refs5 = await waitForRefCount(5);
  const pastedRef = refs5.find((r) => r.title === '붙여넣은 캡처 테스트');
  assert.ok(pastedRef, 'pasted ref saved with title');
  assert.equal(pastedRef.keywords, '네온 테스트 · 붙여넣기');
  assert.deepEqual(pastedRef.tags, ['붙여넣기', '테스트']);
  assert.equal(pastedRef.captures.length, 1);
  assert.equal(pastedRef.thumbnail, pastedRef.captures[0].url);
  assert.ok(pastedRef.thumbnail.startsWith('/media/capture_') || pastedRef.thumbnail.startsWith('/media/'));
  assert.ok((await page.locator('.ref-card', { hasText: '붙여넣은 캡처 테스트' }).count()) === 1);

  /* ---------------------- 4. 로컬 영상 업로드 + 프레임 캡처 ---------------------- */
  log('4. 로컬 영상(MP4) 추가 → 현재 프레임 캡처 → 캡처 목록·대표 썸네일 자동 저장');
  await page.locator('#quickFiles').setInputFiles(FIXTURE_VIDEO);
  await page.waitForSelector('.drawer', { timeout: 15000 });
  await page.waitForSelector('#detailVideo', { timeout: 10000 });
  await page.waitForFunction(
    () => {
      const v = document.getElementById('detailVideo');
      return v && v.readyState >= 2 && v.videoWidth > 0;
    },
    null,
    { timeout: 15000 }
  );
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        const v = document.getElementById('detailVideo');
        v.currentTime = 0.8;
        v.addEventListener('seeked', () => resolve(true), { once: true });
        setTimeout(() => resolve(false), 3000);
      })
  );
  await page.waitForTimeout(300);
  await page.locator('#captureFrameBtn').click();
  await page.waitForFunction(() => document.querySelectorAll('#stripWrap .strip-tile').length >= 2, null, { timeout: 10000 });
  await page.waitForTimeout(600);

  // 캡처한 스틸에 원본 영상·시점이 저장되고, 스틸에서 원본 영상의 정확한 장면으로 이동한다.
  const refsAfterFrame = await getRefs();
  const videoRefNow = refsAfterFrame.find((r) => r.source === 'local' && r.captures.some((c) => c.type === 'video'));
  const frameCapNow = videoRefNow.captures.find((c) => c.type === 'image');
  const videoCapNow = videoRefNow.captures.find((c) => c.type === 'video');
  assert.equal(frameCapNow.sourceVideoId, videoCapNow.id, 'still records its source video');
  assert.ok(Math.abs(frameCapNow.timeMs - 800) <= 250, `still records capture time (~800ms, got ${frameCapNow.timeMs})`);
  await page.locator(`#stripWrap .strip-tile[data-capture-id="${frameCapNow.id}"]`).click();
  await page.waitForSelector('[data-daction="jump-source"]', { timeout: 5000 });
  assert.ok((await page.locator('[data-daction="jump-source"]').textContent()).includes('원본 장면 보기'));
  // 영상 시점을 0초로 옮긴 뒤 "원본 장면 보기"로 캡처 시점(0.8초)으로 되돌아오는지 확인
  await page.locator('#stripWrap .strip-tile[data-capture-id="' + videoCapNow.id + '"]').click();
  await page.waitForSelector('#detailVideo', { timeout: 10000 });
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        const v = document.getElementById('detailVideo');
        if (!v) return resolve(false);
        v.currentTime = 0;
        v.addEventListener('seeked', () => resolve(true), { once: true });
        setTimeout(() => resolve(false), 2500);
      })
  );
  await page.locator('#stripWrap .strip-tile[data-capture-id="' + frameCapNow.id + '"]').click();
  await page.waitForSelector('[data-daction="jump-source"]', { timeout: 5000 });
  await page.locator('[data-daction="jump-source"]').click();
  await page.waitForFunction(
    () => {
      const v = document.getElementById('detailVideo');
      return v && v.readyState >= 1 && Math.abs((v.currentTime || 0) - 0.8) <= 0.25;
    },
    null,
    { timeout: 10000 }
  );
  const jumpTime = await page.evaluate(() => document.getElementById('detailVideo')?.currentTime || 0);
  assert.ok(Math.abs(jumpTime - 0.8) <= 0.25, `jump lands within 0.25s (${jumpTime})`);
  await page.screenshot({ path: path.join(SHOT_DIR, '04b-jump-to-source.png') });

  await page.locator('#stripWrap .strip-tile[data-key="thumb"]').click();
  await page.waitForSelector('#detailImage');
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOT_DIR, '04-video-frame-capture.png') });
  await closeDrawerIfOpen();
  const refs6 = await waitForRefCount(6);
  const videoRef = refs6.find((r) => r.source === 'local' && r.captures.some((c) => c.type === 'video'));
  assert.ok(videoRef, 'local video ref exists');
  assert.equal(videoRef.captures.filter((c) => c.type === 'video').length, 1);
  assert.equal(videoRef.captures.filter((c) => c.type === 'image').length, 1);
  const frameCap = videoRef.captures.find((c) => c.type === 'image');
  assert.equal(videoRef.thumbnail, frameCap.url);
  assert.ok(frameCap.name.startsWith('frame_'));
  assert.ok(fs.existsSync(path.join(DATA_DIR, 'media', frameCap.url.slice('/media/'.length))));
  assert.ok(videoRef.captures.some((c) => c.type === 'video' && c.name.endsWith('.mp4')));

  /* ---------------------- 5. 지갑/시트 전환 + 인라인 편집 ---------------------- */
  log('5. 시트 뷰 전환, 10개 컬럼 표시, 셀 인라인 편집, 지갑 뷰 복귀');
  await page.locator('.view-btn[data-view="sheet"]').click();
  await page.waitForSelector('#sheetView:not([hidden])');
  await page.waitForTimeout(400);
  const headers = await page.locator('.ref-table thead th').allTextContents();
  assert.deepEqual(headers, [
    'No.',
    '출처',
    'URL(레퍼런스 페이지)',
    '썸네일',
    '캡처 이미지',
    '축',
    '핵심 키워드',
    '왜 골랐나 (한 줄)',
    '프롬프트 지시어',
    'AI 분석 리포트',
  ]);
  assert.equal(await page.locator('#sheetBody tr').count(), 6);
  const sheetDims = await page.locator('#sheetScroll').evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
  assert.ok(sheetDims.sw <= sheetDims.cw + 2, `sheet fits 1440 viewport (${JSON.stringify(sheetDims)})`);
  const kwCell = page.locator('#sheetBody tr[data-id="1"] .cell-editable[data-field="keywords"]');
  await kwCell.click();
  const inlineInput = page.locator('#sheetBody .inline-input');
  await inlineInput.fill('네온 백라이트 · 젖은 노면 반사 · 시트수정');
  await inlineInput.press('Enter');
  await page.waitForTimeout(700);
  assert.ok((await page.locator('#sheetBody tr[data-id="1"] .cell-editable[data-field="keywords"]').textContent()).includes('시트수정'));
  await page.screenshot({ path: path.join(SHOT_DIR, '05-sheet.png'), fullPage: true });
  await page.locator('.view-btn[data-view="wallet"]').click();
  await page.waitForSelector('#walletView:not([hidden])');
  await page.waitForTimeout(350);
  assert.ok((await apiGet('/api/references/1')).reference.keywords.includes('시트수정'));

  /* ------------------------- 6. 검색·필터 ------------------------- */
  log('6. 통합 검색, 즐겨찾기, 출처/6축 필터');
  await page.locator('#searchInput').fill('시트수정');
  await page.waitForFunction(() => document.querySelectorAll('.ref-card').length === 1, null, { timeout: 5000 });
  await page.locator('#searchClear').click();
  await page.waitForFunction(() => document.querySelectorAll('.ref-card').length === 6, null, { timeout: 5000 });
  await page.locator('#favFilter').click();
  await page.waitForFunction(() => document.querySelectorAll('.ref-card').length === 1, null, { timeout: 5000 });
  await page.locator('#favFilter').click();
  await page.waitForFunction(() => document.querySelectorAll('.ref-card').length === 6, null, { timeout: 5000 });
  await page.locator('[data-source-filter="youtube"]').click();
  await page.waitForFunction(() => document.querySelectorAll('.ref-card').length === 2, null, { timeout: 5000 });
  await page.locator('[data-source-filter="all"]').click();
  await page.waitForFunction(() => document.querySelectorAll('.ref-card').length === 6, null, { timeout: 5000 });
  await page.locator('[data-axis-filter="camera"]').click();
  await page.waitForFunction(() => document.querySelectorAll('.ref-card').length === 1, null, { timeout: 5000 });
  await page.locator('[data-axis-filter="all"]').click();
  await page.waitForFunction(() => document.querySelectorAll('.ref-card').length === 6, null, { timeout: 5000 });
  // 여러 단어 AND 검색 + #태그 정확 일치
  await page.locator('#searchInput').fill('붙여넣기 네온');
  await page.waitForFunction(() => document.querySelectorAll('.ref-card').length === 1, null, { timeout: 5000 });
  await page.locator('#searchInput').fill('#테스트');
  await page.waitForFunction(() => document.querySelectorAll('.ref-card').length === 1, null, { timeout: 5000 });
  await page.locator('#searchClear').click();
  await page.waitForFunction(() => document.querySelectorAll('.ref-card').length === 6, null, { timeout: 5000 });

  /* ---------------------- 7. 설정 UI: 방식 B + API 키 ---------------------- */
  log('7. 설정 모달에서 OpenAI 호환 API 키·Base URL 입력 → 연결 테스트 → 저장');
  await openSettings();
  await page.locator('.auth-tab[data-auth="apiKey"]').click();
  await page.waitForSelector('#sKey');
  await page.locator('#sKey').fill('sk-e2e-test-key');
  await page.locator('details.details-advanced summary').click();
  await page.locator('#sBaseUrl').fill(`${mockBase}/v1`);
  await page.locator('#sModel').fill('mock-model');
  await page.locator('[data-maction="test-connection"]').click();
  await page.waitForSelector('#testResult.ok', { timeout: 10000 });
  const testText = await page.locator('#testResult').textContent();
  assert.ok(testText.includes('연결 성공'), 'connection test success message');
  await page.screenshot({ path: path.join(SHOT_DIR, '06-settings-tested.png') });
  await saveSettingsModal();
  assert.equal(await page.locator('#modePillText').textContent(), 'AI 자동 분석');
  const settings1 = await apiGet('/api/settings');
  assert.equal(settings1.mode, 'auto');
  assert.equal(settings1.providers.openai.hasKey, true);
  assert.equal(JSON.stringify(settings1).includes('sk-e2e-test-key'), false, 'API key never sent back to browser');
  const configRaw = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'config.json'), 'utf8'));
  assert.equal(configRaw.providers.openai.apiKey, 'sk-e2e-test-key');
  assert.equal(configRaw.providers.openai.baseUrl, `${mockBase}/v1`);

  /* ---------------------- 8. 방식 B: 원클릭 AI 분석 ---------------------- */
  log('8. 방식 B: AI 6축 분석 실행 → 기존 값 보호(제안) → 모두 적용 → 자동 채움 확인');
  await openCardByText('35mm 로우 앵글');
  const beforeRef3 = (await apiGet('/api/references/3')).reference;
  await page.waitForSelector('[data-daction="run-ai"]', { timeout: 5000 });
  await page.locator('[data-daction="run-ai"]').click();
  // 기존 내용이 있는 레퍼런스는 자동으로 덮어쓰지 않고 제안 패널로 남긴다.
  await page.waitForSelector('.suggestions-panel', { timeout: 15000 });
  assert.equal(await page.locator('#dKeywords').inputValue(), beforeRef3.keywords, 'existing keywords preserved');
  assert.ok((await page.locator('.suggestions-panel').textContent()).includes('모의 네온 · 젖은 노면'));
  await page.locator('[data-daction="apply-all-suggestions"]').click();
  await page.waitForFunction(
    () => document.querySelector('#dKeywords')?.value === '모의 네온 · 젖은 노면',
    null,
    { timeout: 15000 }
  );
  await page.waitForTimeout(500);
  assert.equal(await page.locator('#dWhy').inputValue(), '자동 분석이 제안한 선정 이유');
  assert.ok((await page.locator('#dPrompt').inputValue()).includes('mock neon backlight'));
  assert.equal(await page.locator('#dAxisPicker .axis-chip.active').count(), 2);
  assert.ok((await page.locator('#reportPanel .report-md').count()) === 1);
  assert.ok((await page.locator('#reportPanel .report-md h2').count()) >= 6);
  const ref3 = (await apiGet('/api/references/3')).reference;
  assert.equal(ref3.analysis_mode, 'ai');
  assert.equal(ref3.keywords, '모의 네온 · 젖은 노면');
  assert.deepEqual(ref3.axes, ['vfx', 'color']);
  assert.ok(ref3.report.includes('한 줄 총평'));
  await page.locator('#reportPanel').scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOT_DIR, '07-mode-b-result.png') });
  await closeDrawerIfOpen();

  /* ---------------------- 9. 방식 A: 무료 수동 모드 ---------------------- */
  log('9. 방식 A 전환 → 6축 프롬프트/이미지 클립보드 복사 → 외부 AI 결과 자동 정리');
  await openSettings();
  await page.locator('[data-maction="set-mode"][data-mode="manual"]').click();
  await page.waitForSelector('.manual-note', { timeout: 5000 });
  await saveSettingsModal();
  assert.equal(await page.locator('#modePillText').textContent(), '무료 수동 모드');
  assert.equal((await apiGet('/api/settings')).mode, 'manual');
  await openCardByText('ShotDeck');
  assert.equal(await page.locator('[data-daction="run-ai"]').count(), 0, 'AI button hidden in manual mode');
  await page.waitForSelector('#manualResult');
  await page.locator('[data-daction="copy-full-prompt"]').click();
  await page.waitForTimeout(400);
  const clipPrompt = await page.evaluate(() => navigator.clipboard.readText());
  assert.ok(clipPrompt.includes('AInspire 레퍼런스 분석기'));
  assert.ok(clipPrompt.includes('shotdeck.com'));
  assert.ok(clipPrompt.includes('① 라이팅'));
  await page.locator('[data-daction="copy-image"]').first().click();
  await page.waitForFunction(
    () => Array.from(document.querySelectorAll('.toast')).some((t) => t.textContent.includes('이미지가 클립보드에 복사')),
    null,
    { timeout: 6000 }
  );
  const clipTypes = await page.evaluate(async () => {
    const items = await navigator.clipboard.read();
    return items.flatMap((i) => i.types);
  });
  assert.ok(clipTypes.includes('image/png'), `clipboard has image/png (${clipTypes.join(',')})`);
  await page.locator('#manualResult').fill(MANUAL_REPORT);
  await page.locator('[data-daction="auto-organize"]').click();
  // 기존 내용은 보호되고 제안 패널이 뜬다 → 모두 적용
  await page.waitForSelector('.suggestions-panel', { timeout: 10000 });
  await page.locator('[data-daction="apply-all-suggestions"]').click();
  await page.waitForFunction(
    () => document.querySelector('#dKeywords')?.value === '수동 정리 키워드 · 테스트',
    null,
    { timeout: 10000 }
  );
  await page.waitForTimeout(500);
  assert.ok((await page.locator('#dPrompt').inputValue()).includes('neon backlight'));
  assert.ok((await page.locator('#dWhy').inputValue()).includes('수동 정리 이유'));
  assert.equal(await page.locator('#dAxisPicker .axis-chip.active').count(), 2);
  assert.ok((await page.locator('#reportPanel .report-md').count()) === 1);
  const ref2 = (await apiGet('/api/references/2')).reference;
  assert.equal(ref2.analysis_mode, 'manual');
  assert.equal(ref2.keywords, '수동 정리 키워드 · 테스트');
  assert.equal(ref2.analysis_model, '직접 정리 (수동 모드)');
  assert.ok(ref2.prompt_directive.includes('neon backlight'));
  await page.locator('#reportPanel').scrollIntoViewIfNeeded();
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(SHOT_DIR, '08-mode-a-result.png') });
  await closeDrawerIfOpen();

  /* ---------------------- 10. 차단/OG URL 수집 UI ---------------------- */
  log('10. 차단된 사이트 안내 UI + OG 이미지 자동 수집 UI (저장하고 계속 → 카드 열기)');
  await page.locator('#urlInput').fill(`${mockBase}/page-blocked`);
  await page.locator('#urlInput').press('Enter');
  await waitForRefCount(7);
  const blockedRef = await waitForRefMatch((r) => r.url === `${mockBase}/page-blocked` && r.meta && r.meta.fetchStatus === 'blocked');
  assert.ok(blockedRef, 'blocked ref stored with guidance state');
  await page.waitForFunction(() => document.querySelectorAll('.ref-card').length === 7, null, { timeout: 8000 });
  await page.locator('.ref-card').first().click();
  await page.waitForSelector('.drawer .media-placeholder', { timeout: 15000 });
  const blockedText = await page.locator('#stageWrap').textContent();
  assert.ok(blockedText.includes('자동으로 미리보기를 가져오지 못했어요') || blockedText.includes('직접'));
  await closeDrawerIfOpen();
  await page.locator('#urlInput').fill(`${mockBase}/page`);
  await page.locator('#urlInput').press('Enter');
  await waitForRefCount(8);
  await waitForRefMatch((r) => r.url === `${mockBase}/page` && String(r.thumbnail).startsWith('/media/og_'));
  await page.waitForFunction(() => document.querySelectorAll('.ref-card').length === 8, null, { timeout: 8000 });
  await page.locator('.ref-card').first().click();
  await page.waitForSelector('.drawer #detailImage', { timeout: 15000 });
  assert.equal(await page.locator('#dTitle').inputValue(), 'Mock OG Page');
  await page.waitForFunction(() => {
    const img = document.getElementById('detailImage');
    return img && img.complete && img.naturalWidth > 0;
  });
  await closeDrawerIfOpen();
  const refs8 = await waitForRefCount(8);
  assert.ok(refs8.some((r) => r.title === 'Mock OG Page' && r.thumbnail.startsWith('/media/og_')));

  /* ---------------------- 11. 내보내기 (.xlsx/.csv/TSV/ZIP) ---------------------- */
  log('11. 엑셀(.xlsx)·CSV·Google Sheets TSV·전체 백업 ZIP 내보내기');
  const xlsx = await downloadFromMenu('xlsx');
  assert.ok(xlsx.name.endsWith('.xlsx'));
  assert.ok(fs.statSync(xlsx.path).size > 10000);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(fs.readFileSync(xlsx.path));
  assert.equal(wb.getWorksheet('레퍼런스 시트').rowCount, 8 + 4);
  assert.ok(wb.getWorksheet('레퍼런스 시트').getImages().length > 0, 'thumbnails embedded in xlsx');
  const csv = await downloadFromMenu('csv');
  assert.ok(csv.name.endsWith('.csv'));
  const csvBuf = fs.readFileSync(csv.path);
  assert.deepEqual([...csvBuf.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const csvText = csvBuf.toString('utf8');
  assert.ok(csvText.includes('TVCF · 비 오는 밤, 네온이 번지는 도심'));
  await page.locator('#exportBtn').click();
  await page.locator('[data-export="tsv"]').click();
  await page.waitForTimeout(500);
  const tsvText = await page.evaluate(() => navigator.clipboard.readText());
  const tsvLines = tsvText.split('\n');
  assert.equal(tsvLines.length, 8 + 1);
  assert.equal(tsvLines[0].split('\t').length, 18);
  assert.ok(tsvText.includes('붙여넣은 캡처 테스트'));
  const backup = await downloadFromMenu('backup');
  assert.ok(backup.name.endsWith('.zip'));
  const zip = new AdmZip(fs.readFileSync(backup.path));
  const manifest = JSON.parse(zip.getEntry('manifest.json').getData().toString('utf8'));
  assert.equal(manifest.referenceCount, 8);
  assert.ok(manifest.mediaBytes > 0);
  assert.equal(fs.readFileSync(backup.path).includes(Buffer.from('sk-e2e-test-key')), false, 'API key excluded from backup');

  // 검색 결과만 내보내기: 필터가 있으면 기본 범위가 "현재 결과"이고 그 1건만 내려받는다.
  await page.locator('#searchInput').fill('붙여넣은 캡처 테스트');
  await page.waitForFunction(() => document.querySelectorAll('.ref-card').length === 1, null, { timeout: 5000 });
  await page.locator('#exportBtn').click();
  await page.waitForSelector('#exportMenu:not([hidden])');
  assert.ok((await page.locator('[data-export-scope="filtered"]').textContent()).includes('현재 결과 1건'));
  assert.ok((await page.locator('[data-export-scope="all"]').textContent()).includes('전체 8건'));
  const [filteredDownload] = await Promise.all([
    page.waitForEvent('download', { timeout: 30000 }),
    page.locator('#exportMenu [data-export="csv"]').click(),
  ]);
  const filteredPath = path.join(TMP, `e2e-filtered-${Date.now()}.csv`);
  await filteredDownload.saveAs(filteredPath);
  const filteredCsvText = fs.readFileSync(filteredPath, 'utf8');
  assert.equal(filteredCsvText.split('\r\n').filter(Boolean).length, 2, 'filtered export has header + 1 row');
  assert.ok(filteredCsvText.includes('붙여넣은 캡처 테스트'));
  await page.locator('#searchClear').click();
  await page.waitForFunction(() => document.querySelectorAll('.ref-card').length === 8, null, { timeout: 5000 });

  /* ---------------------- 12. 백업 복원 UI (병합/전체 교체) ---------------------- */
  log('12. 백업 복원 UI: 기존 데이터에 병합(8→16) 후 전체 교체(16→8)');
  await page.locator('#exportBtn').click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('[data-export="restore"]').click()]);
  await chooser.setFiles(backup.path);
  await page.waitForSelector('#modalRoot .modal', { timeout: 6000 });
  assert.ok((await page.locator('#modalRoot').textContent()).includes('백업 복원'));
  await page.locator('[data-maction="run-restore"]').click();
  await waitForRefCount(16, 20000);
  await page.waitForFunction(() => document.getElementById('modalRoot').hidden, null, { timeout: 10000 });
  await page.waitForFunction(() => document.querySelectorAll('.ref-card').length === 16, null, { timeout: 10000 });
  await page.locator('#exportBtn').click();
  const [chooser2] = await Promise.all([page.waitForEvent('filechooser'), page.locator('[data-export="restore"]').click()]);
  await chooser2.setFiles(backup.path);
  await page.waitForSelector('#modalRoot .modal', { timeout: 6000 });
  await page.locator('[data-maction="restore-mode"][data-mode="replace"]').click();
  await page.waitForTimeout(200);
  await page.locator('[data-maction="run-restore"]').click();
  await waitForRefCount(8, 20000);
  await page.waitForFunction(() => document.getElementById('modalRoot').hidden, null, { timeout: 10000 });
  await page.waitForFunction(() => document.querySelectorAll('.ref-card').length === 8, null, { timeout: 10000 });
  assert.equal((await apiGet('/api/settings')).providers.openai.hasKey, true, 'settings preserved after restore');

  /* ---------------------- 13. 다크 모드 & 모바일 ---------------------- */
  log('13. 다크 모드 토글 및 모바일(390px) 레이아웃 확인');
  await page.locator('#themeToggle').click();
  await page.waitForTimeout(350);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await page.screenshot({ path: path.join(SHOT_DIR, '09-home-dark.png'), fullPage: true });
  await page.locator('#themeToggle').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(500);
  const overflow = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    iw: window.innerWidth,
  }));
  assert.ok(overflow.sw <= overflow.iw + 1, `no horizontal overflow on mobile (${JSON.stringify(overflow)})`);
  await page.screenshot({ path: path.join(SHOT_DIR, '10-mobile-home.png'), fullPage: true });
  await page.locator('.ref-card').first().click();
  await page.waitForSelector('.drawer');
  await page.waitForTimeout(500);
  const drawerOverflow = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    iw: window.innerWidth,
    dw: document.querySelector('.drawer')?.getBoundingClientRect().width,
  }));
  assert.ok(drawerOverflow.dw <= 390.5, 'drawer fits mobile viewport');
  await page.screenshot({ path: path.join(SHOT_DIR, '11-mobile-drawer.png') });
  await closeDrawerIfOpen();

  const fatalPageErrors = pageErrors.filter((e) => !/youtube|googlevideo|doubleclick/i.test(e));
  assert.equal(fatalPageErrors.length, 0, 'no page errors: ' + JSON.stringify(fatalPageErrors));
  assert.equal(consoleErrors.length, 0, 'no app console errors: ' + JSON.stringify(consoleErrors.slice(0, 5)));
  assert.equal(badResponses.length, 0, 'no failed local requests: ' + JSON.stringify(badResponses.slice(0, 5)));
  console.log('\n[E2E] 앱 콘솔 오류: 없음 · 실패한 로컬 요청: 없음');
  console.log('[E2E] 모든 브라우저 E2E 시나리오 통과 ✅');
}

main()
  .catch(async (err) => {
    console.error('\n[E2E] 실패:', err && err.stack ? err.stack : err);
    try {
      if (page) await page.screenshot({ path: path.join(SHOT_DIR, 'failure.png') });
    } catch {
      // ignore
    }
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      if (context) await context.close();
      if (browser) await browser.close();
      if (server) await new Promise((resolve) => server.close(resolve));
      if (mockServer) await new Promise((resolve) => mockServer.close(resolve));
      if (instance) instance.close();
    } catch {
      // ignore
    }
  });
