'use strict';

/**
 * RefPod 실행 모드/운영 한도 설정.
 * - local  : 기존 PC 로컬 앱 모드(기본값)
 * - server : 비공개 웹앱 모드(REFPOD_MODE=server)
 */

const DEFAULTS = {
  maxRequestBytes: 64 * 1024 * 1024,
  mediaQuotaBytes: 12 * 1024 * 1024 * 1024,
  mediaWarnBytes: 10 * 1024 * 1024 * 1024,
};

function isServerMode(env = process.env) {
  return String(env.REFPOD_MODE || '').toLowerCase() === 'server';
}

function envPositiveInt(env, name, fallback) {
  const raw = env ? env[name] : undefined;
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.floor(n);
}

function getLimits(env = process.env) {
  const maxRequestBytes = envPositiveInt(env, 'REFPOD_MAX_REQUEST_BYTES', DEFAULTS.maxRequestBytes);
  const mediaQuotaBytes = envPositiveInt(env, 'REFPOD_MEDIA_QUOTA_BYTES', DEFAULTS.mediaQuotaBytes);
  const mediaWarnBytes = Math.min(
    envPositiveInt(env, 'REFPOD_MEDIA_WARN_BYTES', DEFAULTS.mediaWarnBytes),
    mediaQuotaBytes
  );
  return { maxRequestBytes, mediaQuotaBytes, mediaWarnBytes };
}

function formatMiB(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(n % (1024 * 1024 * 1024) === 0 ? 0 : 1)} GB`;
  return `${Math.round(n / (1024 * 1024))} MiB`;
}

module.exports = { DEFAULTS, isServerMode, getLimits, formatMiB };
