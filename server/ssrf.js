'use strict';

/**
 * 서버 모드용 아웃바운드 요청 가드(SSRF 방지).
 * - http/https만 허용
 * - DNS 해석 결과가 사설/루프백/링크로컬/메타데이터 주소면 차단
 * - 리다이렉트는 직접 따라가며 매 홉마다 재검증
 * - 실제 연결은 검증한 주소로만 수행(lookup 콜백에서 필터링)
 */

const dns = require('dns');
const net = require('net');
const http = require('http');
const https = require('https');
const zlib = require('zlib');

function ssrfError(code = 'SSRF_BLOCKED') {
  const err = new Error(code);
  err.code = code;
  return err;
}

const V4_BLOCKS = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

function v4ToInt(ip) {
  const parts = String(ip).split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    value = value * 256 + n;
  }
  return value;
}

function isBlockedV4(ip) {
  const value = v4ToInt(ip);
  if (value === null) return true;
  for (const [base, bits] of V4_BLOCKS) {
    const baseValue = v4ToInt(base);
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    if (((value & mask) >>> 0) === ((baseValue & mask) >>> 0)) return true;
  }
  return false;
}

function isBlockedAddress(address) {
  let ip = String(address || '').trim().toLowerCase();
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx >= 0) ip = ip.slice(0, zoneIdx);
  const family = net.isIP(ip);
  if (family === 4) return isBlockedV4(ip);
  if (family !== 6) return true;

  // IPv4-mapped / IPv4-compatible (::ffff:127.0.0.1, ::ffff:7f00:1 등)
  if (ip.startsWith('::ffff:')) {
    const rest = ip.slice(7);
    if (net.isIP(rest) === 4) return isBlockedV4(rest);
    const m = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest);
    if (m) {
      const hi = parseInt(m[1], 16);
      const lo = parseInt(m[2], 16);
      return isBlockedV4([hi >> 8, hi & 255, lo >> 8, lo & 255].join('.'));
    }
    return true;
  }
  // ::, ::1, 그리고 ::/96 예약 대역
  if (ip === '::' || ip.startsWith('::')) return true;
  const first = parseInt(ip.split(':')[0] || '0', 16);
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (ip.startsWith('64:ff9b:')) return true; // NAT64
  if (ip.startsWith('2001:db8:')) return true; // 문서용
  if (ip.startsWith('100::')) return true; // discard
  return false;
}

function isBlockedHostname(hostname) {
  const host = String(hostname || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.home.arpa')) return true;
  if (net.isIP(host)) return isBlockedAddress(host);
  if (!host.includes('.')) return true; // 단일 레이블 호스트(내부 검색 도메인 등) 차단
  return false;
}

function guardedLookup(hostname, options, callback) {
  const opts = typeof options === 'function' ? {} : options || {};
  const cb = typeof options === 'function' ? options : callback;
  const host = String(hostname || '')
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (isBlockedHostname(host)) {
    process.nextTick(() => cb(ssrfError()));
    return;
  }
  dns.lookup(host, { all: true, verbatim: true }, (err, addresses) => {
    if (err) {
      cb(err);
      return;
    }
    const list = (Array.isArray(addresses) ? addresses : [addresses]).filter(
      (a) => a && a.address && !isBlockedAddress(a.address)
    );
    if (!list.length) {
      cb(ssrfError());
      return;
    }
    if (opts.all) {
      cb(null, list);
      return;
    }
    cb(null, list[0].address, list[0].family);
  });
}

function decompressBody(buffer, encoding) {
  const enc = String(encoding || '').toLowerCase().trim();
  if (!enc || enc === 'identity' || !buffer.length) return buffer;
  try {
    if (enc === 'gzip' || enc === 'x-gzip') return zlib.gunzipSync(buffer);
    if (enc === 'deflate') {
      try {
        return zlib.inflateSync(buffer);
      } catch {
        return zlib.inflateRawSync(buffer);
      }
    }
    if (enc === 'br') return zlib.brotliDecompressSync(buffer);
  } catch {
    // 압축 해제 실패 시 원본 그대로 반환
  }
  return buffer;
}

function requestOnce(urlObj, { headers, timeoutMs, maxBytes }) {
  return new Promise((resolve, reject) => {
    const isHttps = urlObj.protocol === 'https:';
    const mod = isHttps ? https : http;
    const hostname = urlObj.hostname.replace(/^\[|\]$/g, '');
    if (isBlockedHostname(hostname)) {
      reject(ssrfError());
      return;
    }
    let settled = false;
    let timer = null;
    let req = null;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        if (req) req.destroy();
      } catch {
        // ignore
      }
      reject(err);
    };
    const reqHeaders = { ...headers, Host: urlObj.host };
    try {
      req = mod.request(
        {
          protocol: urlObj.protocol,
          hostname,
          port: urlObj.port || (isHttps ? 443 : 80),
          path: urlObj.pathname + urlObj.search,
          method: 'GET',
          headers: reqHeaders,
          servername: isHttps && !net.isIP(hostname) ? hostname : undefined,
          lookup: guardedLookup,
        },
        (res) => {
          const chunks = [];
          let total = 0;
          let finished = false;
          const finish = () => {
            if (finished) return;
            finished = true;
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            const raw = Buffer.concat(chunks);
            const body = decompressBody(raw, res.headers['content-encoding']).subarray(0, maxBytes);
            resolve({ statusCode: res.statusCode || 0, headers: res.headers, body });
          };
          res.on('data', (chunk) => {
            if (finished) return;
            if (total >= maxBytes) {
              finish();
              res.destroy();
              return;
            }
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            const take = Math.min(buf.length, maxBytes - total);
            chunks.push(buf.subarray(0, take));
            total += take;
            if (total >= maxBytes) {
              finish();
              res.destroy();
            }
          });
          res.on('end', finish);
          res.on('aborted', () => fail(new Error('ABORTED')));
          res.on('error', (err) => fail(err));
        }
      );
    } catch (err) {
      fail(err);
      return;
    }
    timer = setTimeout(() => {
      const err = new Error('TIMEOUT');
      err.name = 'AbortError';
      fail(err);
    }, timeoutMs);
    req.on('error', (err) => fail(err));
    req.end();
  });
}

function makeResponse(res, finalUrl) {
  const body = res.body;
  const headers = {
    get(name) {
      const value = res.headers[String(name || '').toLowerCase()];
      if (value === undefined || value === null) return null;
      return Array.isArray(value) ? value.join(', ') : String(value);
    },
  };
  return {
    ok: res.statusCode >= 200 && res.statusCode < 300,
    status: res.statusCode,
    url: finalUrl,
    headers,
    body: {
      getReader() {
        let done = false;
        return {
          async read() {
            if (done) return { done: true, value: undefined };
            done = true;
            return { done: false, value: new Uint8Array(body) };
          },
          async cancel() {
            done = true;
          },
        };
      },
    },
    async arrayBuffer() {
      return body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
    },
    async text() {
      return body.toString('utf8');
    },
    async json() {
      return JSON.parse(body.toString('utf8'));
    },
  };
}

async function safeFetch(url, options = {}) {
  const { headers = {}, timeoutMs = 10000, maxBytes = 12 * 1024 * 1024, maxRedirects = 4 } = options;
  let current;
  try {
    current = new URL(String(url));
  } catch {
    const err = new Error('INVALID_URL');
    err.code = 'INVALID_URL';
    throw err;
  }
  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (current.protocol !== 'http:' && current.protocol !== 'https:') {
      const err = new Error('INVALID_URL');
      err.code = 'INVALID_URL';
      throw err;
    }
    const res = await requestOnce(current, { headers, timeoutMs, maxBytes });
    if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
      let next;
      try {
        next = new URL(String(res.headers.location), current);
      } catch {
        const err = new Error('INVALID_REDIRECT');
        err.code = 'INVALID_REDIRECT';
        throw err;
      }
      current = next;
      continue;
    }
    return makeResponse(res, current.toString());
  }
  const err = new Error('TOO_MANY_REDIRECTS');
  err.code = 'TOO_MANY_REDIRECTS';
  throw err;
}

module.exports = {
  isBlockedAddress,
  isBlockedHostname,
  safeFetch,
  guardedLookup,
};
