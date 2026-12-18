# M1 서버 모드 구현 정리 (2026-12-19)

PRD v1.1의 M1(호스팅과 무관한 서버 모드 구현) 결과입니다. 로컬 앱 모드는 그대로 유지되며, `REFPOD_MODE=server`일 때만 비공개 웹앱 동작이 켜집니다.

## 1. 실행 방법

### 로컬 모드 (기존과 동일)
```bash
npm start            # 또는 start_refpod.bat → http://127.0.0.1:4310
```

### 서버 모드 (직접 실행)
```bash
REFPOD_MODE=server \
REFPOD_DATA_DIR=/var/data/refpod \
REFPOD_HOST=127.0.0.1 \
REFPOD_PORT=4310 \
REFPOD_PUBLIC_URL=http://127.0.0.1:4310 \
GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... \
REFPOD_ADMIN_EMAILS=owner@example.com \
node --disable-warning=ExperimentalWarning server/index.js
```

### Docker
```bash
docker build -t refpod-server .
docker run -d --name refpod -p 127.0.0.1:4310:4310 \
  -v refpod-data:/var/data/refpod --env-file refpod.env refpod-server
```
- 이미지: `node:22.23.4-bookworm-slim`, 비루트(`node`) 실행, `VOLUME /var/data/refpod`, HEALTHCHECK는 `GET /api/health`의 `ok && ready`.
- 컨테이너 내부는 `REFPOD_HOST=0.0.0.0`으로 듣지만, 호스트 게시는 `-p 127.0.0.1:4310:4310`(또는 사설 IP)로 제한합니다. 공인 인터페이스에 직접 노출하지 않습니다.
- **주의:** 로컬 Docker Desktop 데몬이 꺼져 있어 이미지 빌드/기동 자체는 이번에 검증하지 못했습니다(Dockerfile 문법·동작은 코드 경로로만 확인). Docker Desktop을 켠 뒤 `docker build`로 1회 확인이 필요합니다.

## 2. 환경 변수

| 변수 | 기본값 | 설명 |
|---|---|---|
| `REFPOD_MODE` | `local` | `server`면 서버 모드 |
| `REFPOD_DATA_DIR` | `./data` | 서버 모드에서는 **빈 폴더**여야 새 볼륨 생성(표식 `.refpod-volume.json`) |
| `REFPOD_HOST` | `127.0.0.1` | 서버 모드 바인딩 주소(사설 IP/루프백 권장) |
| `REFPOD_PORT` / `PORT` | `4310` | 단일 포트. 서버 모드에서는 포트 스캔·브라우저 자동 열기 없음 |
| `REFPOD_PUBLIC_URL` | 요청 Host 기준 | OIDC redirect URI·초대 링크의 기준 주소(예: 사설 IP 또는 Cloudflare 사설 호스트명) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | 없음 | Google OIDC 웹 클라이언트. 미설정 시 로그인 불가(503) |
| `REFPOD_ADMIN_EMAILS` | 없음 | 쉼표 구분 관리자 이메일. 초대 없이 로그인 가능 + 초대/회수 권한 |
| `REFPOD_COOKIE_SECURE` | `REFPOD_PUBLIC_URL`이 https면 1 | 세션 쿠키 `Secure` 강제 여부(http 사설 IP에서는 0으로 동작) |
| `REFPOD_MAX_REQUEST_BYTES` | `67108864` (64 MiB) | 업로드 요청 1회 상한 |
| `REFPOD_MEDIA_QUOTA_BYTES` | `12884901888` (12 GiB) | 미디어 저장 한도 |
| `REFPOD_MEDIA_WARN_BYTES` | `10737418240` (10 GiB) | UI 경고 기준 |

## 3. 구현 내용

### 3-1. 볼륨 표식·준비 상태·자동 시드 없음 (`server/volume.js`, `server/db.js`)
- 서버 모드 시작 시 `.refpod-volume.json`(app/kind/schemaVersion/volumeId/createdAt)을 확인합니다.
- **빈 폴더**일 때만 표식 + 새 DB를 만듭니다. 자동 시드 없음.
- 표식이 없는 기존 폴더(로컬 데이터 등), 표식 스키마 불일치, 표식은 있는데 DB가 없는 경우 → **시작 거부(exit 1)**, readiness 실패. 빈 DB로 덮어쓰지 않습니다.
- SQLite `PRAGMA user_version`을 스키마 버전(1)으로 관리합니다. 기존 로컬 DB는 `vault_id` 컬럼 추가 + 계정 테이블 생성으로 자동 마이그레이션됩니다(로컬 모드 무변경 동작).
- `GET /api/health`는 서버 모드에서 인증 없이 `{ok, name, version, mode:'server', ready:true, limits}`만 노출하고, 경로·건수는 로그인한 사용자의 보관함 기준으로만 포함합니다.

### 3-2. Google OIDC + 초대 + 세션 (`server/auth.js`)
- Authorization Code + PKCE(S256), scope `openid email profile`, `access_type=online`(refresh token 미사용 → 테스트 모드 7일 만료 이슈 회피), `prompt=select_account`.
- state는 인메모리(10분 TTL, 최대 500개)로 저장하고 1회용으로 소비합니다.
- 이메일은 Google `email_verified === true`만 허용합니다.
- **초대 허용 목록**: 관리자(`REFPOD_ADMIN_EMAILS`)는 초대 없이 로그인(자동 관리자 계정). 그 외에는 유효한 초대(이메일 일치, 미사용, 미회수, 24시간 이내)가 있어야 계정이 생성됩니다. 초대 링크는 `…/?invite=<토큰>` 형태이며, 토큰이 제출되면 토큰 해시와 이메일이 모두 일치해야 합니다. DB에는 토큰 해시만 저장합니다.
- **세션**: 랜덤 32바이트 토큰, DB에는 SHA-256 해시만 저장, 쿠키 `refpod_session`(HttpOnly, SameSite=Lax, Path=/, Max-Age 14일, https면 Secure).
- **회수**: 사용자 회수 시 `revoked_at` 설정 + 해당 사용자 세션 전부 삭제 → 다음 보호 요청부터 401, 재로그인도 `/?auth=revoked`로 거부.
- 관리자 API(모두 인증+CSRF+관리자 확인):
  - `GET /api/auth/invites`, `POST /api/auth/invites` `{email, expiresInHours?}` → `{invite, inviteUrl}`(링크는 생성 시 1회만 노출)
  - `DELETE /api/auth/invites/:id` (미사용 초대 회수)
  - `GET /api/auth/users`, `POST /api/auth/users/:id/revoke` (본인 회수 불가)
- 공개: `GET /api/auth/me`, `GET /api/auth/google/start`, `GET /api/auth/google/callback`, `GET /api/health`
- `POST /api/auth/logout`(인증+CSRF)

### 3-3. 보관함 격리 (`server/db.js`, `server/app.js`)
- `refs.vault_id`(= 사용자 id)로 모든 쿼리를 스코프합니다: 목록·검색·#태그·필터·정렬·패싯·중복 판정·생성/수정/삭제·프롬프트·분석 적용·버전(리비전)·복원·내보내기(xlsx/csv/tsv, filtered/all)·health 건수.
- 다른 보관함의 ID로 접근하면 전부 **404**로 응답합니다(존재 여부 비노출).
- **미디어**: 서버 모드에서는 `/media/:name`을 정적 서빙하지 않고, 파일명을 소유한 레퍼런스의 `vault_id`를 확인한 뒤에만 `res.sendFile`(Range 206 지원, `Cache-Control: private`)로 제공합니다. 다른 보관함/미참조 파일/경로 순회는 404.
- 리비전은 레퍼런스 소유권 확인을 통과한 경우에만 조회·복원됩니다.

### 3-4. CSRF·레이트 리밋·동시 수정 (`server/auth.js`, `server/ratelimit.js`, `server/app.js`)
- 상태 변경 요청(POST/PUT/PATCH/DELETE)은 `X-RefPod-CSRF: 1` 헤더 필수 + `Origin`이 있으면 동일 출처만 허용 + `Sec-Fetch-Site`가 cross-site면 거부.
- 레이트 리밋(인메모리): 로그인 시작/콜백 IP당 30회/분, API 사용자당 1,200회/분 → 429 + `Retry-After`.
- **동시 수정 409**: `PATCH /api/references/:id`(및 `apply-analysis`)에 `base_updated_at`이 있으면 현재 `updated_at`과 비교해 다르면 `409 CONFLICT` + 최신 `reference` 반환. 프론트는 PATCH 시 자동으로 `base_updated_at`을 붙이고, 409 시 목록을 조용히 새로고침합니다.

### 3-5. 한도 (`server/settings.js`, `server/app.js`, `public/js/app.js`)
- 요청 1회 64 MiB: `Content-Length` 선검사(초과 시 413 `PAYLOAD_TOO_LARGE`) + multer `fileSize` 64 MiB + UI 사전 안내(선택 파일 총합/단일 파일 검사).
- 미디어 12 GiB: 업로드 전 사용량 검사(이미 초과 시 413 `MEDIA_QUOTA_EXCEEDED`, 남은 공간 부족 시에도 거부). **기존 자료는 보존**되고 새 업로드만 막힙니다. 10 GiB 이상이면 설정 화면에 경고 표시. 용량/사용률은 설정 모달에 표시.
- `/api/settings`·`/api/health`가 `limits`를 내려주므로 프론트가 서버 모드 한도를 그대로 안내합니다.

### 3-6. SSRF 가드 (`server/ssrf.js`, `server/media.js`)
- 서버 모드에서 메타데이터/썸네일 등 아웃바운드 HTTP 요청은 `safeFetch`를 사용합니다.
- http/https만 허용, 호스트명(`localhost`, `*.local`, `*.internal`, 단일 레이블) 차단, DNS 해석 결과가 사설·루프백·링크로컬·CGNAT·ULA·멀티캐스트·메타데이터(169.254.169.254 등)·IPv4-mapped IPv6이면 차단. 실제 연결은 검증한 주소로만 수행(`lookup` 콜백)하며, 리다이렉트는 직접 따라가며 매 홉 재검증합니다. gzip/deflate/br 응답도 처리합니다.
- 차단 시 레퍼런스는 기존과 동일하게 `meta.fetchStatus='blocked'`, `fetchReason='SSRF_BLOCKED'`로 저장됩니다.
- 참고: LLM API 호출(`server/llm.js`)은 서버 모드에서 관리자만 설정을 바꿀 수 있는 신뢰된 엔드포인트 설정을 사용합니다(M1 범위에서는 별도 SSRF 가드를 적용하지 않음).

### 3-7. 서버 모드에서 비활성화되는 것
- 브라우저 ZIP 백업/복원: `GET /api/backup`, `POST /api/restore` → 403 `DISABLED_IN_SERVER_MODE` (UI 메뉴·버튼 숨김)
- 저장 폴더 열기: `POST /api/system/open-folder` → 403
- AI 제공사 OAuth 로그인/CLI 가져오기: `/api/oauth/*` → 403, 설정 기본값은 **수동 모드(manual) + API 키만 허용**. `PUT /api/settings`, `/api/settings/test`는 관리자만 가능.
- 포트 스캔·브라우저 자동 열기 없음(단일 포트, 실패 시 종료)
- 프론트: 로그인 게이트(초대 링크 전달 포함), 상단 사용자 이메일/로그아웃, 401 시 재로그인 안내, 서버 모드 안내·한도 표시.

### 3-8. 기타
- 서버 재시작 시 `meta.fetchStatus='pending'` 항목의 미리보기 준비를 자동 재개합니다.
- 설정(`config.json`)은 서버 볼륨에 저장되며 서버 모드 기본 분석 방식은 수동(manual)입니다.
- 로그에는 세션 토큰·OAuth 코드·클라이언트 시크릿을 출력하지 않습니다.

## 4. 검증 결과 (2026-12-19)

- `npm test` — **23/23 통과**
  - `tests/api.test.js` 11/11 (로컬 모드 회귀 없음)
  - `tests/server-mode.test.js` 12/12:
    - S1 빈 볼륨 표식 생성·자동 시드 없음·비인증 401
    - S2 표식 없는 기존 폴더/스키마 불일치/DB 누락 시작 거부
    - S3 관리자 로그인, 초대 발급·1회용·만료·회수, 토큰 불일치·state 오류
    - S4 CSRF(헤더 누락 403, 타 출처 Origin 403, 정상 201)
    - S5 보관함 격리(목록/검색/패싯/404/미디어 404/내보내기/health) + 미디어 200·Range 206 + 경로 순회 404
    - S6 동시 수정 409 + 최신 reference 반환
    - S7 요청 한도 413·미디어 한도 413 + 기존 자료 보존, 기본 한도 64MiB/12GiB 확인
    - S8 SSRF(루프백 트랩 서버 호출 0회, 메타데이터 주소 차단)
    - S9 비활성 라우트 403(미인증은 401)
    - S10 재시작 지속성(세션·데이터·미디어) + pending 재개
    - S11 사용자 회수(다음 요청 401, 재로그인 거부, 본인 회수 불가)
    - S12 로그아웃, 레이트 리밋 429, OIDC 미설정 503
- `npm run test:ui` — **브라우저 E2E 13단계 통과** (로컬 모드 회귀 없음, 콘솔 오류·실패 요청 0건)
- CLI 스모크: 서버 모드 시작 배너·`/api/health`(`ready:true`, limits 64MiB/12GiB)·비인증 `/api/references` 401·표식 생성, 기존 폴더는 `VOLUME_NOT_INITIALIZED`로 exit 1 확인.
- 미검증: Docker 이미지 빌드/기동(로컬 Docker Desktop 미실행), 실제 Google OIDC 콜백(클라이언트 ID/시크릿 필요), 브라우저 E2E의 서버 모드 시나리오(모의 OIDC 주입은 통합 테스트로 대체).

## 5. 남은 일 (M2·M3)

1. D3 결정(또는 Oracle 계정 복구) 후 서버 위치 확정 → Docker 빌드·기동 검증
2. Cloudflare Zero Trust(무료) 조직 생성, `cloudflared` 터널 + 사설 라우트, Cloudflare One Client(WARP) 등록 — 공인 호스트명 없이 사설 IP로 접근
3. Google OIDC 클라이언트 생성: 승인된 redirect URI에 `http://127.0.0.1:4310/api/auth/google/callback` 및 최종 사설 주소의 `/api/auth/google/callback` 등록, `REFPOD_PUBLIC_URL` 설정
4. 암호화 오프사이트 일일 백업(RPO 24h/RTO 4h) + 격리 복원 리허설
5. M3 실데이터 이관(일관된 SQLite 스냅샷 + 동일 시점 미디어 + 체크섬 목록, 30~60분 중단), 초대 이메일 ≤5명, 운영 확인표
