'use strict';

const http = require('http');
const { spawn } = require('child_process');

function checkNodeVersion() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 5)) {
    console.error(
      `[RefPod] Node.js 22.5 이상이 필요해요. 현재 버전: v${process.versions.node}\n` +
        '        https://nodejs.org 에서 LTS 버전을 설치한 뒤 다시 실행해 주세요.'
    );
    process.exit(1);
  }
}
checkNodeVersion();

const { createApp } = require('./app');

function openBrowser(url) {
  try {
    let cmd;
    let args;
    if (process.platform === 'win32') {
      cmd = 'cmd';
      args = ['/c', 'start', '', url];
    } else if (process.platform === 'darwin') {
      cmd = 'open';
      args = [url];
    } else {
      cmd = 'xdg-open';
      args = [url];
    }
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
  } catch {
    // 브라우저 자동 열기 실패는 치명적이지 않음
  }
}

function checkExistingRefPod(port, timeoutMs = 900) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: '/api/health', timeout: timeoutMs },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          data += chunk;
          if (data.length > 4000) req.destroy();
        });
        res.on('end', () => {
          try {
            const json = JSON.parse(data);
            resolve(Boolean(json && json.ok && json.name === 'RefPod'));
          } catch {
            resolve(false);
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });
}

function listen(app, port, host) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      resolve(server);
    });
  });
}

function printBanner(url, dataDir) {
  console.log('');
  console.log('  RefPod · 레프팟  —  Personal Reference Wallet');
  console.log('  ────────────────────────────────────────────────────────');
  console.log(`  주소    ${url}`);
  console.log(`  저장    ${dataDir}`);
  console.log('  종료    이 창을 닫거나 Ctrl+C');
  console.log('  ────────────────────────────────────────────────────────');
  console.log('  브라우저가 자동으로 열리지 않으면 위 주소를 직접 여세요.');
  console.log('');
}

function printServerBanner(url, dataDir, modeNote) {
  console.log('');
  console.log('  RefPod · 레프팟  —  Private Server Mode');
  console.log('  ────────────────────────────────────────────────────────');
  console.log(`  주소    ${url}`);
  console.log(`  저장    ${dataDir}`);
  console.log('  모드    server (Google 로그인 + 초대 전용, 자동 시드 없음)');
  if (modeNote) console.log(`  안내    ${modeNote}`);
  console.log('  종료    Ctrl+C');
  console.log('  ────────────────────────────────────────────────────────');
  console.log('');
}

async function startServerMode() {
  const host = process.env.REFPOD_HOST || '127.0.0.1';
  const port = Number(process.env.REFPOD_PORT || process.env.PORT) || 4310;
  let instance;
  try {
    instance = createApp({ mode: 'server' });
  } catch (err) {
    console.error('[RefPod] 서버 모드로 시작하지 못했어요:', err && err.message ? err.message : err);
    if (err && err.code) console.error(`        코드: ${err.code}`);
    process.exit(1);
  }
  let server;
  try {
    server = await listen(instance.app, port, host);
  } catch (err) {
    console.error('[RefPod] 서버를 시작하지 못했어요:', err && err.message ? err.message : err);
    instance.close();
    process.exit(1);
  }
  const url = `http://${host}:${port}`;
  const oidcNote = instance.auth && instance.auth.oidcConfigured() ? '' : 'GOOGLE_CLIENT_ID/SECRET 미설정 — 로그인 불가';
  printServerBanner(url, instance.dataDir, oidcNote);

  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    console.log('\n[RefPod] 서버를 종료합니다.');
    server.close(() => {
      instance.close();
      process.exit(0);
    });
    setTimeout(() => {
      try {
        instance.close();
      } catch {
        // ignore
      }
      process.exit(0);
    }, 1500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

async function start() {
  if (String(process.env.REFPOD_MODE || '').toLowerCase() === 'server') {
    await startServerMode();
    return;
  }
  const host = '127.0.0.1';
  const basePort = Number(process.env.PORT) || 4310;
  const instance = createApp();
  const { app, dataDir } = instance;
  const shouldOpen = process.env.NO_OPEN !== '1' && (process.stdout.isTTY || process.env.OPEN_BROWSER === '1');

  let server = null;
  let port = basePort;
  for (let attempt = 0; attempt < 12; attempt++) {
    const candidate = basePort + attempt;
    try {
      server = await listen(app, candidate, host);
      port = candidate;
      break;
    } catch (err) {
      if (err && err.code === 'EADDRINUSE') {
        const already = await checkExistingRefPod(candidate);
        if (already) {
          const url = `http://${host}:${candidate}`;
          console.log(`[RefPod] 이미 실행 중이에요. 브라우저를 엽니다: ${url}`);
          if (process.env.NO_OPEN !== '1') openBrowser(url);
          instance.close();
          return;
        }
        continue;
      }
      console.error('[RefPod] 서버를 시작하지 못했어요:', err && err.message ? err.message : err);
      instance.close();
      process.exit(1);
    }
  }

  if (!server) {
    console.error('[RefPod] 사용 가능한 포트를 찾지 못했어요. 실행 중인 다른 프로그램을 확인해 주세요.');
    instance.close();
    process.exit(1);
  }

  const url = `http://${host}:${port}`;
  printBanner(url, dataDir);
  if (shouldOpen) openBrowser(url);

  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    console.log('\n[RefPod] 서버를 종료합니다. 지금까지의 데이터는 자동 저장되어 있어요.');
    server.close(() => {
      instance.close();
      process.exit(0);
    });
    setTimeout(() => {
      try {
        instance.close();
      } catch {
        // ignore
      }
      process.exit(0);
    }, 1500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (require.main === module) {
  start().catch((err) => {
    console.error('[RefPod] 시작 중 오류:', err);
    process.exit(1);
  });
}

module.exports = { openBrowser, checkExistingRefPod };
