'use strict';

/**
 * 서버 모드 데이터 볼륨 검증.
 * - 빈 폴더에서만 새 볼륨을 만든다(자동 시드 없음).
 * - 볼륨 표식(.refpod-volume.json)이 없는 기존 데이터 폴더는 열지 않는다.
 * - 표식/DB 스키마 버전이 맞지 않으면 시작을 중단한다(readiness 실패).
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MARKER_NAME = '.refpod-volume.json';
const APP_SCHEMA_VERSION = 1;

function volumeError(code, message) {
  const err = new Error(message);
  err.code = code;
  err.status = 503;
  return err;
}

function readMarker(dataDir) {
  const markerPath = path.join(dataDir, MARKER_NAME);
  if (!fs.existsSync(markerPath)) return null;
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
  } catch {
    throw volumeError(
      'VOLUME_MARKER_INVALID',
      '볼륨 표식 파일(.refpod-volume.json)을 읽을 수 없어요. 데이터를 보호하기 위해 시작을 중단합니다.'
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw volumeError(
      'VOLUME_MARKER_INVALID',
      '볼륨 표식 파일(.refpod-volume.json) 형식이 올바르지 않아요. 데이터를 보호하기 위해 시작을 중단합니다.'
    );
  }
  return parsed;
}

function prepareServerVolume(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'refpod.db');
  const marker = readMarker(dataDir);

  if (!marker) {
    const existing = fs.readdirSync(dataDir).filter((name) => !name.startsWith('.tmp'));
    if (existing.length > 0) {
      throw volumeError(
        'VOLUME_NOT_INITIALIZED',
        '이 폴더에는 RefPod 서버 볼륨 표식(.refpod-volume.json)이 없어요. 기존 로컬 데이터 폴더이거나 다른 용도의 폴더예요. 서버 볼륨은 빈 폴더에서만 새로 만들 수 있습니다(자동 시드 없음).'
      );
    }
    const newMarker = {
      app: 'RefPod',
      kind: 'server-volume',
      schemaVersion: APP_SCHEMA_VERSION,
      volumeId: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
    };
    fs.writeFileSync(path.join(dataDir, MARKER_NAME), JSON.stringify(newMarker, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600,
    });
    return { created: true, marker: newMarker };
  }

  if (marker.app !== 'RefPod' || marker.kind !== 'server-volume') {
    throw volumeError(
      'VOLUME_MARKER_INVALID',
      '이 폴더의 볼륨 표식이 RefPod 서버 볼륨이 아니에요. 데이터를 보호하기 위해 시작을 중단합니다.'
    );
  }
  const version = Number(marker.schemaVersion);
  if (version !== APP_SCHEMA_VERSION) {
    throw volumeError(
      'VOLUME_SCHEMA_MISMATCH',
      `볼륨 스키마 버전(${marker.schemaVersion})이 현재 앱 버전(${APP_SCHEMA_VERSION})과 맞지 않아요. 데이터를 보호하기 위해 시작을 중단합니다.`
    );
  }
  if (!fs.existsSync(dbPath)) {
    throw volumeError(
      'VOLUME_DB_MISSING',
      '볼륨 표식은 있지만 데이터베이스 파일(refpod.db)이 없어요. 데이터 유실을 막기 위해 빈 DB로 자동 생성하지 않습니다.'
    );
  }
  return { created: false, marker };
}

module.exports = { MARKER_NAME, APP_SCHEMA_VERSION, prepareServerVolume, volumeError };
