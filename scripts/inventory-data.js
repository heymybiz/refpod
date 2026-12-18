'use strict';

/**
 * RefPod 데이터 인벤토리 (읽기 전용)
 *
 * 사용법:
 *   node --disable-warning=ExperimentalWarning scripts/inventory-data.js
 *   node --disable-warning=ExperimentalWarning scripts/inventory-data.js --data-dir data --out docs/inventory.json
 *   node --disable-warning=ExperimentalWarning scripts/inventory-data.js --checksums docs/media-checksums.json
 *
 * - SQLite DB는 readOnly 모드로 열고, 미디어 폴더는 읽기만 한다. (어떤 파일도 수정/삭제하지 않음)
 * - 제목·리포트·키워드 등 자료 본문은 출력하지 않고 개수·용량·해시만 집계한다.
 * - 서버가 실행 중이어도 WAL 상태 그대로 읽을 수 있다.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

function parseArgs(argv) {
  const args = { dataDir: process.env.REFPOD_DATA_DIR || 'data', out: '', checksums: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--data-dir' && argv[i + 1]) args.dataDir = argv[++i];
    else if (a === '--out' && argv[i + 1]) args.out = argv[++i];
    else if (a === '--checksums' && argv[i + 1]) args.checksums = argv[++i];
  }
  return args;
}

function safeJson(value, fallback) {
  try {
    const parsed = JSON.parse(value);
    return parsed === undefined ? fallback : parsed;
  } catch {
    return fallback;
  }
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const dataDir = path.resolve(args.dataDir);
  const dbPath = path.join(dataDir, 'refpod.db');
  const mediaDir = path.join(dataDir, 'media');

  if (!fs.existsSync(dbPath)) {
    console.error(`DB 파일을 찾을 수 없어요: ${dbPath}`);
    process.exit(1);
  }

  const db = new DatabaseSync(dbPath, { readOnly: true });
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((r) => r.name);

  const refs = tables.includes('refs') ? db.prepare('SELECT * FROM refs ORDER BY id').all() : [];
  const revisionCount = tables.includes('ref_revisions')
    ? Number(db.prepare('SELECT COUNT(*) AS c FROM ref_revisions').get().c)
    : 0;

  const bySource = {};
  const byAnalysisMode = {};
  let withUrl = 0;
  let localOnly = 0;
  let favorites = 0;
  let analyzed = 0;
  let captureCount = 0;
  let imageCaptures = 0;
  let videoCaptures = 0;
  let capturesWithSourceVideo = 0;
  let capturesWithPreview = 0;
  let capturesWithMemo = 0;
  let reportChars = 0;
  let maxReportChars = 0;
  const referencedMedia = new Set();
  const externalThumbnails = [];
  const externalHosts = {};

  for (const ref of refs) {
    bySource[ref.source || 'unknown'] = (bySource[ref.source || 'unknown'] || 0) + 1;
    const mode = ref.analysis_mode || '(none)';
    byAnalysisMode[mode] = (byAnalysisMode[mode] || 0) + 1;
    if (ref.url) {
      withUrl += 1;
      try {
        const host = new URL(ref.url).hostname.replace(/^www\./, '');
        externalHosts[host] = (externalHosts[host] || 0) + 1;
      } catch {
        // ignore invalid URL
      }
    } else {
      localOnly += 1;
    }
    if (ref.favorite) favorites += 1;
    if (ref.analyzed_at) analyzed += 1;
    const report = String(ref.report || '');
    reportChars += report.length;
    maxReportChars = Math.max(maxReportChars, report.length);

    if (ref.thumbnail && String(ref.thumbnail).startsWith('/media/')) {
      referencedMedia.add(ref.thumbnail);
    } else if (ref.thumbnail && /^https?:\/\//i.test(ref.thumbnail)) {
      externalThumbnails.push(ref.thumbnail);
    }

    const caps = safeJson(ref.captures, []);
    if (Array.isArray(caps)) {
      captureCount += caps.length;
      for (const cap of caps) {
        if (!cap || typeof cap !== 'object') continue;
        if (cap.type === 'video') videoCaptures += 1;
        else imageCaptures += 1;
        if (cap.sourceVideoId && typeof cap.timeMs === 'number') capturesWithSourceVideo += 1;
        if (cap.previewUrl) capturesWithPreview += 1;
        if (cap.memo) capturesWithMemo += 1;
        if (cap.url && String(cap.url).startsWith('/media/')) referencedMedia.add(cap.url);
        if (cap.previewUrl && String(cap.previewUrl).startsWith('/media/')) referencedMedia.add(cap.previewUrl);
      }
    }
  }

  let mediaFiles = [];
  try {
    mediaFiles = fs.readdirSync(mediaDir).filter((name) => !name.startsWith('.'));
  } catch {
    mediaFiles = [];
  }
  let mediaBytes = 0;
  let maxFile = { name: '', bytes: 0 };
  const checksums = [];
  let referencedCount = 0;
  for (const name of mediaFiles.sort()) {
    const filePath = path.join(mediaDir, name);
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    mediaBytes += stat.size;
    if (stat.size > maxFile.bytes) maxFile = { name, bytes: stat.size };
    if (referencedMedia.has('/media/' + name)) referencedCount += 1;
    if (args.checksums) checksums.push({ name, bytes: stat.size, sha256: sha256File(filePath) });
  }

  const dbBytes = fs.statSync(dbPath).size;
  const walPath = dbPath + '-wal';
  const walBytes = fs.existsSync(walPath) ? fs.statSync(walPath).size : 0;
  const dbSha256 = args.checksums ? sha256File(dbPath) : undefined;

  const summary = {
    generatedAt: new Date().toISOString(),
    dataDir,
    schema: {
      tables,
      hasRevisionsTable: tables.includes('ref_revisions'),
    },
    references: {
      total: refs.length,
      withUrl,
      localOnly,
      favorites,
      analyzed,
      bySource,
      byAnalysisMode,
      reportChars,
      maxReportChars,
    },
    revisions: revisionCount,
    captures: {
      total: captureCount,
      images: imageCaptures,
      videos: videoCaptures,
      withSourceVideo: capturesWithSourceVideo,
      withPreview: capturesWithPreview,
      withMemo: capturesWithMemo,
    },
    media: {
      files: mediaFiles.length,
      bytes: mediaBytes,
      mb: Number((mediaBytes / (1024 * 1024)).toFixed(2)),
      maxFile,
      referencedFiles: referencedCount,
      unreferencedFiles: mediaFiles.length - referencedCount,
      externalThumbnails: externalThumbnails.length,
    },
    database: {
      fileBytes: dbBytes,
      walBytes,
      ...(args.checksums ? { sha256: dbSha256 } : {}),
    },
    externalHosts,
  };

  const json = JSON.stringify(summary, null, 2);
  if (args.out) {
    fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
    fs.writeFileSync(args.out, json + '\n', 'utf8');
  }
  if (args.checksums) {
    const payload = {
      generatedAt: summary.generatedAt,
      dataDir,
      database: { file: 'refpod.db', bytes: dbBytes, sha256: dbSha256, walBytes },
      media: checksums,
    };
    fs.mkdirSync(path.dirname(path.resolve(args.checksums)), { recursive: true });
    fs.writeFileSync(args.checksums, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  }
  console.log(json);
  db.close();
}

main();
