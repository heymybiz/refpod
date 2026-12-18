# RefPod (레프팟) 인수인계서

- **작성일:** 2026-12-18 (KST)
- **프로젝트 경로:** `D:\Saas\Refpod`
- **현재 상태:** 1차 구현 완료 · 로컬 서버 운영 중 · API 통합 테스트 9/9 통과
- **미구현/검토 단계:** 영상 원본(네이티브 비디오) 분석. (OAuth 로그인 연결과 xAI(Grok) 제공사는 구현 완료 — 10-2절)

> 이 문서는 다음 작업자가 RefPod를 이어받아 바로 실행·수정·확장할 수 있도록 현재 구조와 결정 사항, 검증 결과, 남은 작업을 정리한 문서입니다. 사용자용 설명은 `README.md`를 참고하세요.

---

## 1. 프로젝트 개요

### 1-1. 무엇인가
**레프팟(RefPod)**은 매일 수집하는 영상·이미지·SNS 레퍼런스를 한곳에 저장하고, **AI 6축 분석**과 **생성형 AI용 프롬프트 추출**까지 처리하는 **PC 로컬 전용 개인용 레퍼런스 지갑**입니다.

기존에 쓰던 두 도구를 하나로 통합·발전시키는 것이 목표입니다.
- `AInspire 레퍼런스 분석기` (`reference_analyzer.html`): 6축 프롬프트, YouTube ID 파싱, 분석 리포트 흐름
- `AInspire 레퍼런스 시트` (`AInspire_레퍼런스_시트_v2.xlsx`): 10개 컬럼 시트와 예시 3건(TVCF·ShotDeck·YouTube)

### 1-2. 핵심 요구사항
- **초보자 친화 실행:** `start_refpod.bat` 더블클릭 → 로컬 서버 기동 → 기본 브라우저 자동 오픈
- **지원 출처 9종:** YouTube, Instagram, Threads, Xiaohongshu, TikTok, TVCF, ShotDeck, Local File, 기타 URL
- **미디어 수집:** URL 수집, `Ctrl+V` 이미지 붙여넣기, 드래그 앤 드롭/파일 업로드, 로컬 영상 **현재 프레임 캡처**
- **AI 6축 분석 2가지 방식**
  - 방식 B(기본): 원클릭 AI 자동 분석 → 축·키워드·이유·프롬프트 지시어·리포트 자동 채움
  - 방식 A(무료): 6축 프롬프트·이미지 클립보드 복사 → 외부 AI 결과 붙여넣고 `자동 정리`
- **데이터 구조:** 기존 시트 10개 컬럼 100% 포함 + 확장 필드(제목·등록일·즐겨찾기·태그·메모 등)
- **화면:** 지갑(카드) 뷰 / 시트(10컬럼 테이블) 뷰, 상세 드로어, 검색·필터, 다크 모드
- **내보내기·백업:** `.xlsx`, `.csv`, Google Sheets용 TSV, 전체 ZIP 백업/복원
- **초기 시드:** TVCF·ShotDeck·YouTube 예시 3건

### 1-3. 디자인 톤
- 앱 이름: **레프팟 (RefPod)** — 감각적인 개인용 크리에이티브 레퍼런스 지갑
- 브랜드 컬러: 시그니처 보라 `#6020ff`, 딥 잉크 `#1a1530`, 연보라 배경 `#f6f3fc`, 화이트 카드
- 다크 모드 토글 지원, 모바일(390px) 대응

---

## 2. 현재 운영 상태 (2026-12-18 기준 스냅샷)

| 항목 | 상태 |
|---|---|
| 실행 주소 | `http://127.0.0.1:4310` (서버 실행 중) |
| `/api/health` | `ok: true`, `version: 1.0.0`, `mode: auto` |
| 데이터 폴더 | `D:\Saas\Refpod\data` |
| 레퍼런스 | 3건 (시드: TVCF·ShotDeck·YouTube) |
| 즐겨찾기 / 분석 완료 | 1건 / 3건 |
| 미디어 파일 | 9개, 약 10.8MB |
| AI 연결 | openai / google / xai 모두 OAuth 로그인 상태 (API 키 미사용) |
| 테스트 | `npm test` 11/11 통과 · `npm run test:ui` 13단계 통과 (2026-12-18 재확인) |

> 서버는 백그라운드에서 실행 중일 수 있습니다. 종료 후에는 `start_refpod.bat`을 다시 더블클릭하면 됩니다. 이미 실행 중이면 기존 인스턴스를 감지해 브라우저만 엽니다.

---

## 3. 실행 방법

### 3-1. 최종 사용자 (초보자)
1. `D:\Saas\Refpod\start_refpod.bat` **더블클릭**
2. 콘솔 창에 주소가 표시되고 기본 브라우저에서 RefPod가 자동으로 열림 (`http://127.0.0.1:4310`)
3. 종료: 콘솔 창 닫기 또는 `Ctrl+C` (입력 내용은 즉시 자동 저장)

**필요 환경**
- Windows + **Node.js 22.5 이상** (내장 `node:sqlite` 사용)
- `node_modules`가 프로젝트에 미리 설치되어 있음. 다른 PC로 폴더만 복사한 경우 첫 실행 때 `npm install` 자동 시도
- YouTube 임베드 재생·외부 사이트 메타 수집은 인터넷 연결 필요

### 3-2. 개발자 명령어
```bash
npm start              # 서버 실행 (기본 4310, 브라우저 자동 오픈)
npm test               # API 통합 테스트 11종 (외부 네트워크 불필요)
npm run test:ui        # 실제 Chrome/Edge E2E 13단계 (YouTube 수집 1건은 인터넷 필요)
npm run seed-media     # 시드용 썸네일 PNG 재생성
```

**환경 변수**
| 변수 | 설명 |
|---|---|
| `PORT` | 기본 포트 변경 (기본 `4310`, 사용 중이면 +1씩 최대 12회 자동 시도) |
| `REFPOD_DATA_DIR` | 데이터 폴더 변경 (기본 `프로젝트/data`) |
| `NO_OPEN=1` | 브라우저 자동 오픈 끄기 |
| `OPEN_BROWSER=1` | `start_refpod.bat`에서 브라우저 자동 오픈 강제 |

**`start_refpod.bat` 주의사항**
- 배치 파일 내 메시지는 **ASCII 영문**으로 작성되어 있음. UTF-8 한글을 bat에 직접 넣으면 파싱이 깨지므로 유지할 것. (Node 콘솔 배너는 한글 출력)
- Node 버전 확인 → `node_modules` 없으면 `npm install` → `OPEN_BROWSER=1`로 서버 실행 → 비정상 종료 시 `pause`로 오류 확인

---

## 4. 기술 스택 및 아키텍처

### 4-1. 스택
- **런타임:** Node.js 22.5+ (CommonJS 서버)
- **서버:** Express 5, Multer(업로드), ExcelJS(XLSX), AdmZip(ZIP)
- **DB:** Node 내장 `node:sqlite` (`DatabaseSync`) — 네이티브 컴파일 의존성 없음, WAL 모드
- **프론트엔드:** 빌드 없는 Vanilla ES Modules SPA (`public/`), 자체 마크다운 렌더러
- **테스트:** Node 내장 `node:test` + `playwright-core` (devDependency, 시스템 Chrome/Edge 사용)
- **외부 서버 없음:** 모든 데이터는 로컬 `data/`에 저장, LLM 호출만 사용자가 설정한 제공사로 로컬 서버가 직접 요청

### 4-2. 요청 흐름
```
브라우저(SPA)
  → Express API (127.0.0.1:4310)
     → SQLite(data/refpod.db) + 미디어(data/media/)
     → 메타데이터 수집(YouTube oEmbed/OG) / LLM 호출(OpenAI·Anthropic·Google·OpenRouter)
     → 내보내기(XLSX/CSV/TSV) / 백업 ZIP
```

### 4-3. AI 분석 흐름 (방식 B)
1. `POST /api/references/:id/analyze` (본문 `{ mode?: 'empty' | 'overwrite' }`, 기본 `empty`)
2. `llm.js`의 `runAnalysis()`가 설정 모드(`auto`)와 AI 연결(OAuth 또는 API 키) 확인
3. `collectImagesForRef()`가 **대표 썸네일 + 이미지 캡처 최대 6장**을 Base64로 수집
   - 큰 원본 이미지는 목록용 `previewUrl`(JPEG)을 우선 전송하고, 없으면 원본을 사용
   - 이미지 1장 최대 4.5MB, 전체 최대 13MB. 제외된 이미지는 사유(`LIMIT_COUNT`, `LIMIT_TOTAL_BYTES`, `TOO_LARGE`, `MISSING_FILE` 등)와 함께 `sent`/`skipped`로 반환
   - 영상 캡처(`type: 'video'`)는 전송하지 않음
4. `prompt.js`의 시스템 프롬프트 + 사용자 메시지 구성
5. 제공사별 어댑터 호출 (API 키: OpenAI/OpenRouter·Anthropic·Google, OAuth: Codex Responses SSE·Grok 프록시·Antigravity CLI)
6. 응답 텍스트를 JSON으로 파싱 시도 → 실패 시 자유 형식 보고서 파서(`parser.js`)로 폴백
7. `applyAnalysisToRef()`가 **비어 있는 필드만 자동 반영**하고, 기존 값이 있는 필드는 `suggestions`로 반환. 실제 변경이 있을 때만 이전 값 스냅샷을 `ref_revisions`에 저장하고 `analysis_mode='ai'`·`analysis_model`·`analyzed_at`을 갱신. `meta.lastAnalysis`에 전송/제외 이미지·적용/보존 필드 기록
8. `POST /api/references/:id/apply-analysis`로 제안을 명시 적용(`mode: 'overwrite'`)하거나 `revisions/:revId/restore`로 이전 버전 복구

> 현재는 **이미지 프레임 기반** 분석이며, 영상 원본(비디오·오디오)을 LLM에 직접 보내는 기능은 아직 없습니다.

---

## 5. 폴더 구조와 파일별 역할

```
D:\Saas\Refpod\
├─ start_refpod.bat            # Windows 더블클릭 실행 파일
├─ package.json                # 스크립트·의존성 (Node >=22.5)
├─ README.md                   # 사용자용 사용법·FAQ
├─ HANDOVER.md                 # 이 문서 (개발 인수인계)
├─ .gitignore                  # node_modules/, data/, tests/.tmp/, *.log 등 제외
├─ server/
│  ├─ index.js                 # 서버 시작, Node 버전 체크, 포트 자동 증가, 중복 인스턴스 감지, 브라우저 오픈, 종료 처리
│  ├─ app.js                   # Express 앱 생성·API 라우트·검증·에러 처리·정적 파일 제공
│  ├─ db.js                    # SQLite 스키마(refs, ref_revisions, app_meta), CRUD, 검색/필터/정렬, No. 계산, 버전 스냅샷
│  ├─ config.js                # AI 설정(config.json) 로드/저장, API 키 마스킹, 제공사 기본값
│  ├─ sources.js               # 출처 9종 분류, YouTube ID 파싱, URL 정규화, 소스 라벨
│  ├─ metadata.js              # YouTube oEmbed/썸네일, 일반 페이지 OG 제목/이미지 수집, 차단 사이트 안내
│  ├─ media.js                 # 미디어 저장·정리, 이미지 다운로드/Base64 변환, URL→파일 경로 검증, 캡처 정규화(normalizeCapture)
│  ├─ prompt.js                # 6축 정의(AXES), 시스템/사용자 프롬프트 생성, 축 정규화
│  ├─ parser.js                # 외부 AI 결과 텍스트 → 축/키워드/이유/프롬프트/리포트 분배
│  ├─ llm.js                   # 제공사 어댑터, 에러 매핑, 연결 테스트, 분석 실행, JSON 파싱
│  ├─ exporter.js              # XLSX(썸네일 삽입 + 6축 가이드 시트), CSV, TSV, ZIP 백업/복원
│  └─ seed.js                  # 최초 실행 시 시드 3건 생성 (TVCF·ShotDeck·YouTube)
├─ scripts/
│  ├─ generate-seed-media.js   # 시드용 썸네일/캡처 PNG 생성기 (외부 라이브러리 없음)
│  └─ inventory-data.js        # 데이터 인벤토리(읽기 전용: DB 카운트·미디어 용량·해시 목록)
├─ docs/
│  ├─ PRD_REPLY_v1.md          # 비공개 웹앱 전환 PRD v1.0 개발팀 1차 회신 (Render+OIDC 권고, 비용·일정·증빙 양식 — v1.1로 대체됨)
│  ├─ PRD_REPLY_v1.1.md        # PRD v1.1 첫 회신 (추가 비용 0원: Oracle Always Free VM + Cloudflare Zero Trust 사설 라우트, 자원 확인표·무료 차단 조건·용량·백업/복구·테스트·보류 항목)
│  ├─ OPERATOR_GUIDE_v1.1.md   # 운영자 확인·승인 가이드 ①~⑥ (콘솔 경로·읽기 전용 SSH 명령·정책 선택·Google OIDC 준비·회신 템플릿)
│  ├─ HOSTING_ALTERNATIVES_v1.1.md # Oracle 외 무료 호스팅 대안 검토 (Alwaysdata·HF Spaces·Back4App·Render·Koyeb·Northflank·Fly.io·GCP 등 비교, 대안 A/B/C)
│  └─ data-inventory-2026-12-18.json  # M0 데이터 인벤토리 실측 결과
├─ public/
│  ├─ index.html               # SPA 셸 + SVG 아이콘 스프라이트
│  ├─ favicon.svg
│  ├─ css/app.css              # 디자인 시스템, 라이트/다크, 반응형
│  └─ js/
│     ├─ app.js                # 상태·이벤트·뷰 전환·상세 드로어·설정 모달·내보내기·단축키·붙여넣기/드롭
│     ├─ constants.js          # 출처·6축·제공사 메타, 클라이언트 출처 감지, YouTube ID 파싱
│     └─ markdown.js           # 안전한 마크다운 렌더러(HTML escape, javascript: 링크 차단)
├─ tests/
│  ├─ api.test.js              # API 통합 테스트 11종
│  ├─ e2e.js                   # 실제 브라우저 E2E 13단계 (스크린샷 저장)
│  └─ fixtures/test-clip.mp4   # 프레임 캡처 테스트용 2초 MP4
├─ data/                       # 실행 시 생성, gitignore 대상
│  ├─ refpod.db (+ -wal, -shm) # SQLite DB
│  ├─ config.json              # AI 설정·API 키 (로컬 전용)
│  └─ media/                   # 업로드·프레임 캡처·자동 다운로드 썸네일
└─ .workbuddy-ai/memory/       # 작업 로그 (2026-12-17.md 등)
```

---

## 6. 데이터 모델

### 6-1. SQLite 테이블 `refs`
| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | INTEGER PK AUTOINCREMENT | 내부 ID |
| `source` | TEXT | 출처 키 (`youtube`, `instagram`, `threads`, `xiaohongshu`, `tiktok`, `tvcf`, `shotdeck`, `local`, `other`) |
| `url` | TEXT | 레퍼런스 URL |
| `title` | TEXT | 제목 |
| `thumbnail` | TEXT | 대표 썸네일 URL (`/media/...` 또는 외부 URL) |
| `captures` | TEXT(JSON) | `[{ id, url, type: 'image'\|'video', name, addedAt, previewUrl?, size?, mime?, sha256?, sourceVideoId?, timeMs?, memo? }]` — 원본 보존 메타와 캡처 원본 영상·시점 포함 |
| `axes` | TEXT(JSON) | 6축 키 배열 (최대 2개): `lighting`, `texture`, `camera`, `vfx`, `color`, `textcg` |
| `keywords` | TEXT | 핵심 키워드 |
| `why` | TEXT | 왜 골랐나 (한 줄) |
| `prompt_directive` | TEXT | 영문 프롬프트 지시어 |
| `report` | TEXT | AI 분석 리포트 (마크다운) |
| `memo` | TEXT | 메모 |
| `tags` | TEXT(JSON) | 사용자 커스텀 태그 배열 |
| `favorite` | INTEGER(0/1) | 즐겨찾기 |
| `analysis_mode` | TEXT | `ai` 또는 수동 정리 값 |
| `analysis_model` | TEXT | 분석 모델 라벨 |
| `analyzed_at` | TEXT | 분석 시각 (ISO) |
| `meta` | TEXT(JSON) | 메타데이터 수집 상태 등 (`fetchStatus`, `fetchMessage`, `thumbnailAuto` 등) |
| `created_at`, `updated_at` | TEXT | ISO 시각 |

- **`No.`**는 별도 컬럼이 아니라 `SELECT COUNT(*) FROM refs r2 WHERE r2.id <= r.id`로 계산되는 표시용 순번입니다. (복원 시 No. 순서 보존을 위해 id 순서를 활용)
- `app_meta` 테이블: 앱 내부 키-값 저장용 (예: 시드 완료 플래그).
- `ref_revisions` 테이블: `id, ref_id, created_at, source('ai'|'manual'|'restore'), label, model, fields(JSON: axes·keywords·why·prompt_directive·report·analysis_mode·analysis_model·analyzed_at)`. 분석/정리 적용·되돌리기 직전 스냅샷을 남기며 레퍼런스당 최근 12개만 유지. ZIP 백업에는 포함되지 않음(백업 파일은 refs만 저장).

### 6-3. 업그레이드 메모 (2026-12-18)
- 원본 이미지: 업로드 원본을 그대로 저장(`url`), 목록/카드용 썸네일은 `previewUrl`로 분리 저장. `sha256`·`size`·`mime` 기록.
- 캡처 원본 이동: 로컬 영상 프레임 캡처 시 `sourceVideoId`(원본 영상 캡처 id)와 `timeMs`(캡처 시점) 저장. 상세 화면에서 "원본 장면 보기"로 해당 시점(±0.25초) 이동. 원본 영상이 없으면 버튼 비활성.
- 검색: 공백으로 나눈 토큰별 AND(각 토큰은 어느 한 필드에라도 포함), `#태그` 토큰은 `json_each(tags)` 정확 일치(대소문자 무시), `whyEmpty=1`은 `why`가 빈 항목만.
- 내보내기: `scope=filtered` + 목록 필터 쿼리(`search/source/axis/favorite/whyEmpty/sort`) 또는 `scope=all`(기본).

### 6-2. `data/config.json`
```json
{
  "mode": "auto",
  "provider": "openai",
  "providers": {
    "openai":     { "apiKey": "", "model": "gpt-4.1", "baseUrl": "" },
    "anthropic":  { "apiKey": "", "model": "claude-sonnet-4-5", "baseUrl": "" },
    "google":     { "apiKey": "", "model": "gemini-2.5-flash", "baseUrl": "" },
    "openrouter": { "apiKey": "", "model": "openai/gpt-4o", "baseUrl": "" }
  }
}
```
- `mode`: `auto`(방식 B) / `manual`(방식 A)
- `provider`: 현재 활성 제공사
- 제공사별: `authType`(`oauth` | `apiKey`), `apiKey`, `model`, `baseUrl`(API 키용), `oauthBaseUrl`(OAuth 엔드포인트 재정의), `oauth: { accessToken, refreshToken, idToken, expiresAt, accountId, email, plan, source, hasSession, needsReauth, updatedAt }`
- API 키는 `getPublic()`에서 `hasKey`, `keyHint`(끝 4자리)만 노출하며, 내보내기·백업 ZIP에 포함되지 않음. OAuth 토큰은 `oauth.connected/email/accountId/plan/expiresAt/expired/source/needsReauth`만 노출하고 원문 토큰은 내려가지 않음
- OAuth 지원 제공사: `openai`, `google`, `xai` (API 키가 없는 새 설정에서는 기본 `authType: 'oauth'`, 기존 API 키 설정은 `apiKey` 유지). `anthropic`, `openrouter`는 API 키 전용
- 저장 시 `config.json.tmp`에 쓰고 rename, 가능하면 `chmod 600` 시도 (Windows 제한적)

---

## 7. API 엔드포인트

| 메서드 | 경로 | 설명 |
|---|---|---|
| GET | `/api/health` | 상태, 데이터 경로, 카운트, 현재 모드/키 설정 여부 |
| GET | `/api/references` | 목록 + 검색(`search`, 다중 단어 AND·`#태그`), 필터(`source`·`axis`·`favorite`·`whyEmpty`), 정렬, facets 반환 |
| GET | `/api/references/:id` | 단건 조회 |
| POST | `/api/references` | URL 수집 또는 로컬 레퍼런스 생성 (중복 감지 포함). `background: true`면 즉시 저장 후 제목·썸네일을 백그라운드 보완 |
| POST | `/api/references/:id/refetch` | URL 메타데이터 재수집 |
| PATCH | `/api/references/:id` | 필드 수정 (인라인 편집·드로어 자동 저장). `captures`는 `normalizeCapture`로 정규화하며 원본 메타·장면 이동 정보 유지 |
| DELETE | `/api/references/:id` | 레퍼런스 삭제 + 미사용 미디어 정리 |
| POST | `/api/references/:id/media` | 이미지·영상 업로드 (`multipart`: `files` 최대 24개, 선택 `preview_<i>` 미리보기, `captureMeta` JSON `{sourceVideoId,timeMs}`) |
| DELETE | `/api/references/:id/captures/:captureId` | 캡처 삭제 (+ 필요 시 대표 썸네일 교체, 원본·미리보기 파일 정리) |
| GET | `/api/references/:id/prompt` | 방식 A용 6축 프롬프트 + 이미지 목록 반환 |
| POST | `/api/tools/parse-analysis` | 외부 AI 결과 텍스트 → 필드 자동 정리 |
| POST | `/api/references/:id/analyze` | 방식 B AI 6축 분석 실행. `{mode:'empty'|'overwrite'}`(기본 `empty`), 응답에 `applied/suggestions/kept/revision/meta.images` 포함 |
| POST | `/api/references/:id/apply-analysis` | 분석 제안 적용 (`fields`, `source`, `mode`, `model`, `label`). 적용 전 스냅샷 저장 |
| GET | `/api/references/:id/revisions` | 이전 분석 버전 목록 (최근 12개) |
| POST | `/api/references/:id/revisions/:revId/restore` | 이전 분석 버전으로 되돌리기 (되돌리기 전 스냅샷도 저장) |
| GET / PUT | `/api/settings` | 설정 조회(키 마스킹) / 저장 |
| POST | `/api/settings/test` | 제공사 연결 테스트 (입력 중 값 오버라이드 + `authType`·`oauthBaseUrl` 지원) |
| GET | `/api/oauth/status` | OAuth 연결 상태 + 로컬 CLI(Codex/Grok/agy) 감지 결과 |
| POST | `/api/oauth/:provider/login/start` | OAuth 로그인 시작 (xai=디바이스 코드, openai=루프백 PKCE, google=Antigravity CLI) |
| GET | `/api/oauth/:provider/login/:flowId` | 로그인 폴링 (`pending` / `complete` / `error` / `expired`) |
| POST | `/api/oauth/:provider/login/:flowId/cancel` | 진행 중인 로그인 취소 |
| POST | `/api/oauth/:provider/import-cli` | Codex/Grok CLI 로그인 가져오기 |
| POST | `/api/oauth/:provider/logout` | OAuth 토큰 삭제 |
| GET | `/api/export/xlsx` | 엑셀 다운로드 (썸네일 이미지 + 6축 가이드 시트). `scope=filtered`+필터 쿼리 또는 `scope=all` |
| GET | `/api/export/csv` | CSV 다운로드 (UTF-8 BOM). 동일 `scope` 지원 |
| GET | `/api/export/tsv` | Google Sheets 붙여넣기용 TSV 텍스트. 동일 `scope` 지원 |
| GET | `/api/backup` | ZIP 백업 다운로드 (데이터 + 미디어, API 키 제외). 생성 시 개수·용량 한도 검증 |
| POST | `/api/restore` | ZIP 복원 (`multipart`, `file`, `mode=merge\|replace`). 스테이징 검증 후 교체/추가 |
| POST | `/api/system/open-folder` | 데이터 폴더 열기 (Windows 탐색기) |
| 정적 | `/`, `/media/*` | `public/` 및 `data/media/` 제공 |

---

## 8. 구현 상세 메모

### 8-1. 출처 자동 분류 (`server/sources.js`)
- 도메인/URL 패턴으로 9종 자동 분류, 사용자가 상세 화면·시트에서 수동 변경 가능
- YouTube 패턴: `youtu.be/`, `watch?v=`, `/shorts/`, `/embed/`, `/live/`, `/v/`, 순수 11자리 ID
- 클라이언트에서도 입력 중 배지 표시를 위해 `detectSourceClient()` 제공 (`public/js/constants.js`)

### 8-2. 메타데이터 수집 (`server/metadata.js`)
- **YouTube:** oEmbed로 제목 조회 + `i.ytimg.com` 고화질 썸네일 URL 생성, 썸네일을 로컬 `media/`에 다운로드
- **기타 URL:** HTML의 `og:title`, `og:image`, `<title>` 등 파싱, 이미지 다운로드 시도
- **차단/실패 사이트:** 오류로 처리하지 않고 `meta.fetchStatus = 'blocked'`와 안내 메시지 저장 → UI에서 이미지 직접 첨부(Ctrl+V) 유도
- Instagram·Threads·Xiaohongshu 등은 로그인/보안 정책으로 자동 수집이 제한될 수 있음

### 8-3. 미디어 (`server/media.js`, `server/app.js`)
- 업로드 허용: 이미지 `png/jpg/jpeg/webp/gif`, 영상 `mp4/mov/webm/m4v` (확장자 기준)
- 업로드 파일은 `data/media/`에 저장되고 `/media/<filename>`으로 제공
- **원본 보존:** 업로드 원본은 변형 없이 저장하고 `sha256`·`size`·`mime`을 캡처에 기록. 프론트는 목록/카드용 JPEG 미리보기(`preview_<i>` 필드)만 별도 생성해 함께 보내고 서버는 `previewUrl`로 저장. AI 분석은 `previewUrl`이 있으면 우선 사용(용량 한도 회피)하고 없으면 원본 사용
- 대표 썸네일이 비어 있으면 첫 이미지가 자동 대표가 됨 (`meta.thumbnailAuto`)
- 캡처/레퍼런스 삭제 시 더 이상 참조되지 않는 로컬 미디어를 정리 (`pruneUnusedMedia` — `url`과 `previewUrl` 모두 확인)
- `normalizeCapture()`: 캡처 레코드의 `id/url/type/name/addedAt/previewUrl/size/sha256/mime/sourceVideoId/timeMs/memo`를 검증·정규화 (PATCH·복원 공용)

### 8-4. 로컬 영상 프레임 캡처 (프론트)
- 상세 드로어의 `<video>` 재생 중 `현재 프레임 캡처` 클릭
- 브라우저 Canvas로 현재 프레임을 JPEG Blob으로 변환 → `captureMeta { sourceVideoId, timeMs }`와 함께 `POST /api/references/:id/media` 업로드
- 서버는 `sourceVideoId`가 해당 레퍼런스의 실제 영상 캡처인지 확인 후 `timeMs`와 함께 저장
- 스틸 선택 시 `원본 장면 보기 (시점)` 버튼 표시 → 원본 영상으로 전환 후 `seekStageVideo()`로 해당 시점으로 이동(허용 오차 ±0.25초, 실패 시 안내 토스트). 원본 영상이 삭제된 경우 버튼 비활성(스틸은 유지)
- YouTube는 임베드 플레이어만 제공하며 프레임 캡처 대상에서 제외 (로컬 영상만 지원)
- 일부 `.mov`/HEVC 코덱은 브라우저 재생 불가 → MP4(H.264)/WEBM 권장

### 8-5. 6축 프레임워크 (`server/prompt.js`)
| 키 | 축 | 내용 |
|---|---|---|
| `lighting` | ① 라이팅 | 광원 방향·색온도·콘트라스트 |
| `texture` | ② 재질·텍스처 | 피부·필름 그레인·렌즈 감성 |
| `camera` | ③ 구도·카메라 | 앵글·화각·심도·프레이밍 |
| `vfx` | ④ VFX | 합성 소스·시뮬레이션 |
| `color` | ⑤ 컬러 그레이드 | 무드 톤·팔레트 |
| `textcg` | ⑥ 텍스트·CG | 자막·타이포·로고 모션 |

- 리포트 형식: 헤더 메타 → 컷 구조표(`#`·`TC`·`내용`·`샷타입`) → ①~⑥ (불릿 + `재현 키워드:` 영문 한 줄) → 한 줄 총평(핵심 자산 3개 = 프롬프트 상수)
- 원칙: 감상문 금지, 생성 프롬프트 지시어 중심, 미확인 디테일은 `(추정)` 표기, 한국어 보고서 + 영문 재현 키워드

### 8-6. 파서 (`server/parser.js`)
- 자유 형식 보고서에서 `## ① 라이팅` 등 헤딩/키워드 기반으로 축 추출
- `재현 키워드:` 줄을 모아 `prompt_directive` 생성 (최대 4개, 360자 제한)
- `핵심 키워드`, `왜 골랐나`, `한 줄 총평` 등에서 필드 추출
- JSON 응답(방식 B)이 있으면 `normalizeAnalysisFields()`가 우선 사용

### 8-7. LLM 어댑터 (`server/llm.js`)
- `LLMError`로 한국어 사용자 메시지 + 내부 `detail` 분리
- HTTP 오류 매핑: 401/403 인증, 404 모델, 429 한도, 400 잘못된 요청, 5xx 서버 오류, 타임아웃(150초)
- OpenAI 추론 모델(`o1`, `o3`, `o4`, `gpt-5*`)은 `max_completion_tokens` 사용, 그 외는 `max_tokens` + `temperature: 0.4`
- OpenRouter 요청에 `HTTP-Referer`, `X-Title: RefPod` 헤더 부착
- Google 응답의 `thought` 파트는 제외하고 텍스트만 결합, `promptFeedback.blockReason` 처리
- 연결 테스트는 짧은 프롬프트(`OK`)로 실제 호출 (maxTokens 32)
- `collectImagesForRef()`는 전송한 이미지(`sent`: label/bytes/usedPreview)와 제외한 이미지(`skipped`: label/reason)를 함께 반환하며 분석 응답 `meta.images`·`meta.lastAnalysis`에 기록
- 분석 결과 반영은 `server/app.js`의 `applyAnalysisToRef()` 담당 (빈 필드만 자동 적용, 기존 값은 `suggestions`로 반환, `overwrite` 모드만 덮어쓰기, 변경 시 `ref_revisions` 스냅샷)

### 8-8. 내보내기·백업 (`server/exporter.js`)
- **범위:** `exportRefsForRequest()` — `scope=filtered`면 목록 필터(`search/source/axis/favorite/whyEmpty/sort`)로 조회한 항목만, 아니면 전체
- **XLSX:** 원본 10개 컬럼 + 확장 8개 컬럼(제목·등록일·즐겨찾기·태그·메모·분석 방식·분석 모델·분석일), 로컬 썸네일 이미지 삽입, `6축 가이드` 시트 포함
- **CSV:** UTF-8 BOM, Excel 호환
- **TSV:** Google Sheets 붙여넣기용, 줄바꿈은 `\n` 문자로 치환
- **ZIP 백업:** `references.json`, `settings-public.json`, `manifest.json`(referenceCount·mediaCount·mediaBytes), `media/` 전체. 생성 시 레퍼런스 10,000개·미디어 512MB 한도 검증
- **복원:** `merge`(기존 데이터 유지 + 백업 항목 추가, 중복 제거 없음) / `replace`(전체 교체). ZIP 512MB·압축 해제 2GB·레퍼런스 10,000개 한도 검증
  - **스테이징:** 실제 데이터를 건드리기 전에 `data/.restore-staging-*`에 미디어를 풀고, 스테이징에 실제 파일이 있는 캡처만 유지(없는 `previewUrl` 제거)
  - **replace:** 기존 `media/`를 `.media-old-*`로 옮기고 스테이징 폴더를 rename으로 교체 → DB 트랜잭션 실패 시 새 폴더 제거 후 기존 폴더 복원
  - **merge:** 같은 이름의 기존 미디어는 덮어쓰지 않고 새 파일만 복사, DB 실패 시 복사한 파일 제거
  - URL/미디어 스킴 검증, API 키/설정은 건드리지 않음, 캡처의 원본 메타·`sourceVideoId/timeMs` 유지

### 8-9. 프론트엔드 (`public/js/app.js`, `public/css/app.css`)
- 단일 `state` 객체 기반 렌더링, 빌드 도구 없음
- 주요 기능: 빠른 수집 바, 전역 `Ctrl+V` / 드래그 앤 드롭, 지갑/시트 뷰 전환, 상세 드로어(미디어 스테이지·썸네일 스트립·필드·AI 분석 패널·리포트), 시트 인라인 편집, 검색·필터·정렬, 설정 모달, 내보내기 메뉴, 토스트, 다크 모드
- `markdown.js`는 HTML escape 및 `javascript:` 링크 차단으로 XSS 방지
- 모바일 390px에서 칩 행 가로 스크롤 처리, 가로 오버플로 방지

### 8-10. 시드 데이터 (`server/seed.js`, `scripts/generate-seed-media.js`)
- 최초 실행 시 시드 3건 생성:
  1. **No.01 TVCF** — 비 오는 밤, 네온이 번지는 도심
  2. **No.02 ShotDeck** — 틸 & 오렌지, 창가의 실루엣
  3. **No.03 YouTube** — 35mm 로우 앵글 시네마틱 스터디 (임베드 플레이어 포함)
- 썸네일/캡처 PNG는 외부 라이브러리 없이 Node로 생성 (그라데이션·노이즈·네온 사인·비네트 등)
- 시드 멱등성: 이미 데이터가 있으면 재시드하지 않음

---

## 9. 검증 현황

### 9-1. API 통합 테스트 (`npm test`) — 11/11 통과
1. 초기 시드 3건과 10개 컬럼 데이터가 준비된다
2. 출처 자동 분류와 YouTube ID 파싱이 모든 패턴을 처리한다
3. URL 수집: YouTube(자동 썸네일/임베드), OG 페이지, 차단 사이트 안내
4. 미디어 업로드·자동 썸네일·캡처 삭제·파일 정리
5. 6축 프롬프트와 수동 분석 텍스트 자동 정리
6. 설정: 방식 A/B 전환, API 키 비노출, 제공사별 연결 테스트
7. 방식 B: AI 6축 분석 자동 채움(빈 필드만), 기존 값 보호·제안·되돌리기, 이미지 전송, 텍스트 폴백
8. 내보내기: XLSX(썸네일 삽입)·CSV·TSV
9. ZIP 백업·복원(병합/전체 교체)과 API 키 제외
10. OAuth 연결: Grok(디바이스 코드), ChatGPT(루프백 PKCE), Gemini(Antigravity CLI), 토큰 갱신·가져오기·백업 제외
11. 업그레이드: 원본 보존·빠른 수집·검색/필터 내보내기·캡처 원본 이동·복원 안전성

- 테스트는 `tests/.tmp/` 임시 데이터 폴더와 로컬 목 HTTP 서버를 사용하므로 외부 네트워크 불필요
- **최근 재실행:** 2026-12-18, 11 pass / 0 fail

### 9-2. 브라우저 E2E (`npm run test:ui`) — 13단계 통과 (2026-12-18 재검증)
1. 홈 화면 로드 및 시드 3건 확인
2. 빠른 수집 바에서 실제 YouTube URL 수집 → 기본 "저장하고 계속"(상세 미오픈·포커스 유지) → 백그라운드 미리보기 준비 → 카드에서 상세 열기(플레이어·썸네일 확인)
3. `Ctrl+V` 이미지 붙여넣기 → 새 Local File 레퍼런스 즉시 저장 + 필드 자동 저장
4. 로컬 영상(MP4) 추가 → 현재 프레임 캡처 → 원본 영상·시점 저장 확인 → 스틸에서 "원본 장면 보기"로 0.8초 지점 ±0.25초 이내 이동 → 캡처 목록·대표 썸네일 자동 저장
5. 시트 뷰 전환, 10개 컬럼 표시, 셀 인라인 편집, 지갑 뷰 복귀
6. 통합 검색(다중 단어 AND·`#태그`), 즐겨찾기, 출처/6축 필터
7. 설정 모달에서 OpenAI 호환 API 키·Base URL 입력 → 연결 테스트 → 저장
8. 방식 B: AI 6축 분석 실행 → 기존 값 보호(제안 패널) → 모두 적용 → 축·키워드·이유·프롬프트·리포트 자동 채움 확인
9. 방식 A 전환 → 6축 프롬프트/이미지 클립보드 복사 → 외부 AI 결과 자동 정리(제안 → 모두 적용)
10. 차단된 사이트 안내 UI + OG 이미지 자동 수집 UI (저장하고 계속 → 카드 열기)
11. 엑셀(.xlsx)·CSV·Google Sheets TSV·전체 백업 ZIP 내보내기 + 검색 결과 1건만 CSV 내보내기(범위 선택 UI)
12. 백업 복원 UI: 기존 데이터에 추가(8→16) 후 전체 교체(16→8)
13. 다크 모드 토글 및 모바일(390px) 레이아웃 확인

- E2E는 시스템 Chrome/Edge를 찾아 headless로 실행 (`tests/e2e.js`). 브라우저가 없으면 실패
- 앱 콘솔 오류 0건, 실패한 로컬 요청 0건 확인 (YouTube 외부 리소스 오류는 제외)
- YouTube 수집 1건은 인터넷 연결 필요
- **최근 재실행:** 2026-12-18, 13단계 통과

### 9-3. 기타 확인
- `start_refpod.bat` 실제 실행·시드 생성·중복 실행 감지 확인
- 드래그 앤 드롭(새 레퍼런스 생성 / 열린 드로어에 캡처 추가) 별도 확인
- 마크다운 렌더러 XSS(스크립트 태그, `javascript:` 링크) 차단 확인

---

## 10. 최근 검토 사항

> 2026-12-17~18에 사용자 요청으로 조사·구현한 내용입니다. 10-1은 조사만 되어 있고, 10-2(OAuth)·10-3(업그레이드)은 구현 완료입니다.

### 10-1. 영상 분석 특화 모델 검토 (2026-12-17 기준)

**전제:** RefPod은 현재 썸네일+캡처 최대 6장을 이미지로 보내는 구조이며, 영상 원본(비디오/오디오) 분석은 미구현입니다.

**성능 좋은 모델 Top 3**
| 순위 | 모델 | 가격(입력/출력, 1M 토큰) | 근거 |
|---|---|---|---|
| 1 | Gemini 4 Carbon | $4 / $20 | 네이티브 비디오·오디오, 1M 컨텍스트, Agentic Video Understanding, 구조화 출력 |
| 2 | GPT-6.3 Astra | $8 / $40 | 2026-12-11 출시, `video_read` 도구(프레임+오디오 에이전트 검사), 1.05M 컨텍스트 |
| 3 | Gemini 4 Neon | $3 / $15 | Carbon과 동일 기능의 경량 상위 모델, 대량 분석에 적합 |

**가성비 좋은 모델 Top 3**
| 순위 | 모델 | 가격 | 근거 |
|---|---|---|---|
| 1 | Gemini 3.8 Flash | $0.75 / $3.75 (2026-12-31까지 프로모션, 2027-01-01부터 $1.50 / $7.50) | 네이티브 비디오·오디오, 1M, Agentic Video, 구조화 출력 |
| 2 | Qwen3.5-397B-A17B | $0.39 / $2.34 (OpenRouter) | 오픈 웨이트 영상 이해 최고 성적, 262K 컨텍스트, 자체 호스팅 가능 |
| 3 | Gemini 4 Hydrogen | $1.50 / $7.50 | 최신 세대, 무료 티어 존재, 2027년부터 3.8 Flash와 동일 단가 |

**RefPod 적합 Top 3**
| 순위 | 모델 | 적합 이유 | 통합 시 유의점 |
|---|---|---|---|
| 1 | Gemini 3.8 Flash | 기존 Google 연동 확장 용이, 로컬 영상 Files API / YouTube URL 직접 입력, 1M, 구조화 JSON, 최저 비용 | 기본 1fps라 빠른 컷·작은 타이포 놓칠 수 있음 → 짧은 광고는 2~4fps, 긴 영상은 agentic 모드 권장 |
| 2 | Gemini 4 Neon | 같은 API 경로에서 모델 ID만 바꿔 프리미엄 모드 운용 | Flash보다 비쌈 → 고가치 레퍼런스 정밀 분석용 |
| 3 | Qwen3.5-397B-A17B | OpenRouter로 바로 연결, 최저 단가, 온프레미스 시 데이터 외부 전송 없음 | 제공사별 영상 페이로드 지원 확인 필요, 한국어 리포트 완성도는 Gemini 우세 |

**권장 라우팅**
- 기본: Gemini 3.8 Flash — 영상 원본/YouTube URL 분석
- 정밀: Gemini 4 Neon (최난도·최장 영상은 Gemini 4 Carbon)
- 대량·예산·온프레미스: Qwen3.5-397B-A17B — 1차 태깅 후 고가치만 Gemini 재분석
- 프레임 기반 보조: GPT-6.1 Terra / Claude Sonnet 5.5 (이미지 입력만 가능)
- 타임코드·컷 구조 특화: TwelveLabs Pegasus 1.6
- GPT-6.3 Astra는 Responses API + Files API + 도구 호출 루프 구현 필요 → 프리미엄 옵션

**참고 벤치마크:** Video-MME-v2에서 Gemini 3 Pro 49.4점(상용 1위), Gemini 3 Flash 42.5점, GPT-5 37.0점, Qwen3.5-397B-A17B-Think(512프레임) 39.1점. 단, 일반 영상 이해 평가이며 6축 미학·프롬프트 품질을 직접 측정하지는 않음.

**구현 시 필요한 작업(제안)**
- `server/llm.js`에 영상 입력 경로 추가 (Gemini Files API 업로드 또는 YouTube URL `file_data`/`file_uri`)
- `server/prompt.js` 사용자 메시지에 영상 시간 정보·컷 분석 지시 추가
- `config.json`/설정 UI에 "영상 원본 분석 사용" 옵션 + 모델별 비용·토큰 안내
- 긴 영상 토큰 폭증 방지(길이 제한·fps·해상도·요약 모드), 실패 시 기존 이미지 프레임 분석으로 폴백

---

### 10-2. 설정에서 OAuth 방식 연결 (GPT / Gemini / Grok) — **구현 완료**

**질문:** RefPod 설정에서 API 키 대신 ChatGPT/Google/xAI 계정 OAuth 로그인으로 연결할 수 있는가?

**결론:** **공식 소비자 구독 OAuth API는 여전히 없지만, 각 사의 CLI 로그인 흐름을 이용한 비공식 OAuth 연결을 구현했다.** 사용자 요청(“API 키 없이 GPT·Gemini·Grok 모두 OAuth로 연결”)에 따라 RefPod 설정 → AI 연결에 `OAuth 로그인 / API 키` 토글과 제공사별 로그인·로그아웃·CLI 가져오기 UI를 추가했고, 세 제공사 모두 실제 호출(텍스트·비전)까지 검증했다. `data/config.json`에는 `authType: 'apiKey' | 'oauth'`와 `oauth: { accessToken, refreshToken, idToken, expiresAt, accountId, email, plan, source, hasSession, needsReauth }`가 저장되며, 토큰은 `getPublic()`·내보내기·백업 ZIP에서 제외된다.

| 제공사 | OAuth 방식 | 구현 내용 | 위험도 |
|---|---|---|---|
| **OpenAI (GPT)** | Codex OAuth (루프백 PKCE) | `브라우저로 ChatGPT 로그인`: `auth.openai.com/oauth/authorize` (client_id `app_EMoamEEZ73f0CkXaXp7hrann`, redirect `http://localhost:1455/auth/callback`, PKCE S256, state 검증) → 토큰 교환 → `chatgpt.com/backend-api/codex/responses` SSE 호출. `Codex CLI 로그인 가져오기`: `~/.codex/auth.json` 재사용. refresh는 JSON `{grant_type:'refresh_token', client_id, refresh_token, refresh_reason:'proactive_expiry'}` | 중간 (Codex 제품 전용 흐름 재사용, ChatGPT 구독 쿼터 사용) |
| **Gemini (Google)** | Antigravity CLI 브리지 | RefPod이 직접 Google OAuth를 구현하지 않고, 이 PC에 설치된 `agy`(Antigravity CLI)의 로그인 세션을 확인(`agy login --status`)·호출(`agy --model <m> --output-format json -p ...`)한다. 이미지는 임시 폴더에 `ref-N.png`로 저장 후 CLI가 읽게 하고 호출 후 삭제. 모델: `gemini-4-neon`(기본)·`gemini-4-carbon`·`gemini-4-hydrogen` 등 | 높음 (Google 약관상 외부 앱의 Antigravity 토큰 재사용 제한, 계정 불이익 가능 — UI에 경고 표시) |
| **Grok (xAI)** | xAI OIDC 디바이스 코드 + Grok CLI 프록시 | `auth.x.ai/oauth2/device/code` (client_id `b1a00492-073a-47ea-816f-4c329264a828`, scope `openid profile email offline_access grok-cli:access api:access`) → `accounts.x.ai/oauth2/device`에서 8자리 코드 승인 → 토큰 폴링. 추론은 `cli-chat-proxy.grok.com/v1/chat/completions` + 헤더 `X-XAI-Token-Auth: xai-grok-cli`, `x-grok-model-override`, `x-grok-client-version: 1.0.112`, `x-grok-client-identifier: grok-shell`. refresh는 form-urlencoded, 회전된 refresh_token 저장. `Grok CLI 로그인 가져오기`: `~/.grok/auth.json` 재사용 | 중간 (CLI 전용 흐름 재사용, 토큰 약 6시간 만료) |

**구현 파일**
- `server/config.js`: 제공사별 `authType`, `oauth`, `oauthBaseUrl` 저장·병합. OAuth 지원 제공사(openai/google/xai)는 API 키가 없는 새 설정에서 기본 `authType: 'oauth'`, 기존 API 키 설정은 `apiKey` 유지. `getPublic()`은 `oauth.connected/email/accountId/plan/expiresAt/expired/source/needsReauth`만 노출.
- `server/oauth.js`: `createOAuthManager()` — xAI 디바이스 코드 시작/폴링, OpenAI 루프백 PKCE 서버(포트 1455, `EADDRINUSE` 시 안내), Google `agy` 상태 확인·로그인 실행·추론 브리지, CLI 로그인 가져오기/동기화, 만료 전 자동 refresh(90초 여유), 401 시 1회 강제 refresh 재시도, CLI에서 가져온 세션은 갱신 시 CLI `auth.json`에도 백업 후 되돌려 씀.
- `server/llm.js`: `callOpenAICodex`(Responses API SSE 파서 — `response.output_text.delta` 우선, 없으면 `response.completed` 텍스트), `callGrokOAuth`, `callGoogleOAuth`(agy 브리지), `callOAuthProvider`(401 재시도), `testConnection`/`runAnalysis` OAuth 분기.
- `server/app.js`: `GET /api/oauth/status`, `POST /api/oauth/:provider/login/start`, `GET /api/oauth/:provider/login/:flowId`, `POST /api/oauth/:provider/login/:flowId/cancel`, `POST /api/oauth/:provider/import-cli`, `POST /api/oauth/:provider/logout`. `/api/settings/test`가 `authType`·`oauthBaseUrl` 오버라이드 지원.
- `public/js/app.js`·`public/css/app.css`: 제공사 탭 아래 `OAuth 로그인 / API 키` 토글, 연결 상태 카드(계정·만료 시각·가져오기 여부), 디바이스 코드 표시/승인 링크/폴링, 루프백 로그인 안내, Google CLI 상태 안내, `연결 끊기`, 제공사별 위험 경고. OAuth 모드에서는 모델 목록·기본 모델·고급 엔드포인트가 OAuth용으로 바뀜.
- `tests/api.test.js` 테스트 10: 모의 xAI 디바이스/토큰 서버, 모의 OpenAI authorize→callback→token(루프백 서버 실제 기동), 모의 Codex SSE·Grok 프록시, 모의 agy 러너로 로그인·분석·갱신·가져오기·로그아웃·백업 제외까지 검증. `tests/e2e.js` 7단계는 `API 키` 탭 클릭 후 진행하도록 수정.

**실측 검증 (2026-12-17, 이 PC)**
- OpenAI: Codex CLI 세션 가져오기 → `gpt-6.1-terra` 연결 테스트 `OK` (1.7초), 비전 테스트 “Purple”.
- Grok: Grok CLI 세션 가져오기 → `grok-4.7` 연결 테스트 `OK`, 비전 테스트 “Purple”. 만료 토큰 자동 refresh 성공(모의·실제 흐름 모두 확인).
- Gemini: `agy login --status` “Signed in (Google OAuth).” → `gemini-4-neon` 연결 테스트 `OK` (약 29초), 비전 분석(임시 폴더 이미지 전달) 성공.
- 참고: 현재 `data/config.json`은 세 제공사 모두 OAuth로 연결된 상태이며, `npm test` 10/10 · `npm run test:ui` 13단계 통과.

**운영 시 주의**
- Grok 액세스 토큰은 약 6시간, Codex 토큰은 약 5일 주기로 만료되므로 RefPod이 사용 시점에 자동 refresh한다. `source: 'cli'` 세션은 refresh 시 `~/.grok/auth.json`·`~/.codex/auth.json`에 `*.refpod-backup-<시각>` 백업을 남기고 새 토큰을 동기화한다. CLI가 먼저 갱신한 경우에는 CLI 파일의 더 새로운 토큰을 채택한다.
- OpenAI 루프백 로그인은 포트 1455를 사용하므로 Codex CLI가 동시에 실행 중이면 `PORT_IN_USE` 안내가 나온다. 이때는 CLI 종료 후 재시도하거나 “Codex CLI 로그인 가져오기”를 쓰면 된다.
- OAuth 엔드포인트·클라이언트 ID가 바뀌면 `server/oauth.js` 상단 `XAI`/`OPENAI` 상수만 고치면 된다. 모델명은 설정에서 직접 입력 가능.
- Antigravity CLI 모델명은 `agy models`로 확인한다(`gemini-4-neon`, `gemini-4-carbon`, `gemini-4-hydrogen` 및 `-low/-medium/-high/-xhigh` 변형).

**세부 조사 메모 (참고용)**
- **OpenAI Codex CLI OAuth:** `codex login` → 브라우저 PKCE, 콜백 `localhost:1455`, 공개 소스 기준 client_id `app_EMoamEEZ73f0CkXaXp7hrann`, 추론은 `chatgpt.com/backend-api/codex/responses` 경로. ChatGPT Plus/Pro/Business/Edu/Enterprise 구독 쿼터 내 사용. 공식 지원이 아니고 API Base URL도 표준 `api.openai.com`과 다름
- **xAI Grok Build OAuth:** issuer `https://auth.x.ai`, client_id `b1a00492-073a-47ea-816f-4c329264a828`, scopes `openid profile email offline_access grok-cli:access api:access`, device code URL `https://auth.x.ai/oauth2/device/code`. SuperGrok access token 약 6시간, refresh 시 refresh_token 회전. 비공식
- **Gemini API 공식 문서:** Google AI Studio에서 발급하는 API 키가 표준. 소비자 Google 계정 OAuth로 Gemini 앱/AI Pro 구독을 API 호출에 쓰는 공식 경로는 없음. Antigravity 토큰 추출·재사용은 약관 위반 사례(2026년 2월 제한, 9월 약관 제6조, 11월 계정 정지 논란)가 있으므로 RefPod은 토큰을 추출하지 않고 CLI 자체를 호출하는 방식으로 구현함

---

### 10-3. 사용성·안전성 업그레이드 (P0/P1) — **구현 완료**

사용자가 전달한 제품 리뷰(“전면 개편 대신 원본이 안전한 빠른 수집 → 필요한 장면 다시 찾기 → 현재 프로젝트에 재사용 순서로 개선”)를 반영해 2026-12-18에 구현했다.

**P0 — 원본·편집·복원 보호**
- **원본 이미지 보존:** 업로드 시 원본 바이트를 그대로 저장(`url`), 목록용 JPEG 미리보기는 `previewUrl`로 분리. `sha256`·`size`·`mime` 기록. 큰 PNG도 JPEG로 변환·축소하지 않아 투명도/해상도 유지. AI 분석은 미리보기 우선 전송
- **사람이 편집한 분석 보호:** AI 분석·수동 자동 정리는 빈 필드만 자동 반영, 기존 값은 `suggestions`로 비교 표시 후 선택 적용(`apply-analysis`). 적용 전마다 `ref_revisions` 스냅샷 저장, 이전 버전 목록·되돌리기 UI 추가. 분석 패널에 AI에 전달/제외한 이미지와 사유 표시, 이미지 0장이면 메타데이터만 분석임을 표시
- **복원 안전성:** 백업 생성 시 한도(10,000건·512MB) 검증, 복원은 스테이징 폴더 검증 후 교체(`replace`는 폴더 rename 스왑+실패 롤백, `merge`는 새 파일만 복사+실패 시 제거). 손상 ZIP은 400으로 거부하고 기존 데이터·미디어 유지. 병합은 중복 제거 없이 추가이며 같은 이름 파일 덮어쓰지 않음

**P1 — 빠른 수집·검색·내보내기·장면 이동**
- **빠른 수집:** URL 저장 기본이 “저장하고 계속”(즉시 응답 `background: true`, 입력 포커스 유지, 제목·썸네일은 백그라운드 보완). `저장 후 상세 열기` 체크박스로 기존 동작 선택. 중복 링크는 상세를 열지 않고 번호만 안내
- **검색:** 다중 단어 AND, `#태그` 정확 일치, “선정 이유 없음” 필터(`whyEmpty`)
- **내보내기 범위:** 검색·필터 결과만(`scope=filtered`) vs 전체(`scope=all`) 선택 UI. 필터가 있으면 기본이 현재 결과
- **캡처 → 원본 장면 이동:** 프레임 캡처에 `sourceVideoId`·`timeMs` 저장, 상세 화면 “원본 장면 보기 (시점)” 버튼으로 원본 영상의 해당 시점(±0.25초)으로 이동. 새로고침·ZIP 복원 후에도 유지, 원본 영상이 삭제되면 버튼 비활성(스틸 유지). 이전 스틸은 가짜 링크를 만들지 않음
- **P2 일부:** 캡처별 짧은 메모(`capture.memo`) 입력

**검증:** `tests/api.test.js` 7·10번을 비파괴 동작에 맞게 갱신하고 11번(원본 보존·빠른 수집·검색·필터 내보내기·캡처 원본 이동·복원 안전성)을 추가해 11/11 통과. `tests/e2e.js` 2·4·6·8·9·10·11단계를 새 동작에 맞게 갱신(캡처→원본 이동 ±0.25초, 제안 적용, 필터 내보내기 포함)해 13단계 통과.

**리뷰에서 보류한 항목:** 별도 인박스 화면, 전면 UI 개편, 한국어 형태소 검색, 팝업 의존 흐름, YouTube 프레임 캡처·타임라인 편집기, 프로젝트 보드(추후 P2)

---

### 10-4. 외부 접속(배포) 검토 — Google Firebase (2026-12-18)

**질문:** Firebase에 올리면 외부에서도 접속 가능한가?

**결론: 현재 RefPod을 Firebase Hosting에 그대로 올려서 외부 접속하는 것은 불가능하다.** Firebase Hosting은 정적 파일(HTML/JS/CSS)만 제공하므로 이 앱의 핵심인 Express API·SQLite DB·미디어 업로드가 동작하지 않는다. Node 서버를 돌릴 수 있는 **Firebase App Hosting**도 내부적으로 **Cloud Run**을 쓰는데, 다음 제약 때문에 현재 구조와 맞지 않는다.

| 제약 | 내용 | RefPod 영향 |
|---|---|---|
| 로컬 디스크 비영속 | Cloud Run 컨테이너 파일시스템은 **인메모리**이며 인스턴스가 재시작·교체·재배포되면 사라짐. 인스턴스 간 공유도 안 됨 | `data/refpod.db`(SQLite WAL), `data/media/`, `data/config.json`이 유실되거나 인스턴스마다 달라짐 |
| 바인딩 | Cloud Run은 `0.0.0.0` + `$PORT`로 수신해야 함 | `server/index.js`가 `127.0.0.1` 하드코딩 → 시작 즉시 헬스체크 실패 (수정 필요) |
| 인증 없음 | 현재 서버는 인증이 없어 로컬 1인 전용 | 공개 URL이 되면 누구나 지갑 열람·삭제·업로드 가능, 연결된 OAuth AI 쿼터 도용 가능 → **배포 전 비밀번호/토큰 인증 필수** |
| OAuth 로그인 흐름 | OpenAI 루프백(내 PC `localhost:1455`), Codex/Grok CLI 파일 가져오기, Antigravity `agy` CLI 브리지는 모두 이 PC의 로컬 환경 전제 | 클라우드 컨테이너에서는 로그인 콜백이 사용자 PC로 가지 않고 CLI도 없음 → **API 키 연결만 동작** (또는 웹 OAuth 리다이렉트 방식으로 재설계) |
| 요금제 | Firebase App Hosting은 **Blaze(종량제) 플랜** 필요 | 현재 Firebase 계정(`heymybiz@gmail.com`)에 RefPod 프로젝트 없음(기존 `cozyo-seoul`, `realkorea-travel`만 존재). 새 프로젝트·결제 연결 필요 |
| 저장소 연결 | App Hosting은 GitHub 저장소 연동(Developer Connect)으로 빌드 | `heymybiz/refpod` 연결은 가능하나 위 제약 해결이 선행되어야 함 |

**Firebase로 가려면 필요한 선행 작업(대규모):** ① 비밀번호/세션 인증 추가, ② DB를 Firestore/Cloud SQL 등으로 이전, ③ 미디어를 Cloud Storage로 이전, ④ `HOST=0.0.0.0` 바인딩 및 Docker/빌드 설정, ⑤ OAuth를 웹 리다이렉트 방식으로 재설계하거나 API 키 전용으로 전환, ⑥ Blaze 결제 활성화. → "올리기만 하면 되는" 수준이 아니라 백엔드 재설계에 가까움.

**대안 (현재 코드 거의 그대로 + 외부 접속)**
1. **터널 + 인증(가장 빠름):** 이 PC에서 RefPod을 계속 실행하고 Cloudflare Tunnel(무료, Cloudflare Access 이메일 인증 결합) 또는 Tailscale Serve/Funnel로 노출. 데이터·OAuth·미디어가 로컬에 그대로 남아 변경 최소. 단, 앱 자체 인증이 없으므로 터널 제공자의 접근 제어(Cloudflare Access 등)나 간단한 비밀번호 게이트가 반드시 필요하고, 사내 보안망의 도메인 허용 목록에 터널 도메인이 포함되는지 확인 필요.
2. **영속 볼륨이 있는 컨테이너 호스팅:** Fly.io(volume), Render/Railway(disk), VPS 등에 Dockerfile로 배포하고 `data/`를 볼륨에 마운트. `HOST=0.0.0.0` 바인딩·인증 추가는 동일하게 필요.
3. **Firebase App Hosting:** 위 선행 작업(인증·DB/스토리지 이전·OAuth 재설계·Blaze) 완료 후에만 현실적.

**진행 상태:** 검토만 완료. 사용자 결정(어떤 방식으로 외부 접속할지, 인증 방식, Firebase 프로젝트/결제) 전까지 배포 코드·설정은 변경하지 않음.

---

## 11. 알려진 제약 및 주의사항

- **차단 사이트:** Instagram·Threads·Xiaohongshu·TikTok 등은 로그인/보안 정책으로 OG 수집이 실패할 수 있음 → 오류 대신 안내 + `Ctrl+V` 첨부 유도
- **YouTube:** 임베드 재생은 인터넷 필요, 프레임 캡처는 로컬 영상만 지원. 외부 리소스 콘솔 오류는 앱 오류로 간주하지 않음
- **영상 코덱:** 브라우저가 지원하지 않는 `.mov`/HEVC 등은 재생 불가 → MP4(H.264)/WEBM 권장
- **AI 분석 입력:** 썸네일+이미지 캡처 최대 6장, 총 13MB·장당 4.5MB 제한. 큰 이미지는 `previewUrl`(최대 1280px JPEG)을 우선 전송하므로 한도에 걸리는 경우가 줄지만, 미리보기가 없는 기존/원격 이미지는 원본 크기 기준으로 제한될 수 있음. 영상·오디오 원본은 전송하지 않음
- **분석 보호 기본값:** AI 분석은 기존 값이 있는 필드를 자동으로 덮어쓰지 않음(제안으로 남김). 전체 덮어쓰기가 필요하면 제안 패널에서 “모두 적용”을 누르거나 API `mode: 'overwrite'` 사용. 변경 전 스냅샷은 레퍼런스당 최근 12개만 보관하며 ZIP 백업에는 포함되지 않음
- **원본 보존과 용량:** 업로드 원본을 변형하지 않으므로 고해상도 PNG 여러 장을 넣으면 `data/media/` 용량이 커짐(미리보기 파일이 추가로 생성됨). 백업 한도는 미디어 512MB
- **복원 병합:** `merge`는 중복 제거 없이 모든 백업 항목을 새 레퍼런스로 추가함(같은 이름의 미디어 파일은 재사용). 복원 중 실패하면 스테이징/기존 폴더 복원을 시도하지만, 디스크 가득참 등 OS 수준 오류에서는 수동 확인이 필요할 수 있음
- **캡처 원본 이동:** 로컬 영상 프레임 캡처에만 적용(YouTube 미지원). 이동 정확도는 브라우저 영상 시킹 성능에 따라 ±0.25초 수준
- **모델 기본값:** UI 목록이 2025~2026 초 모델 기준으로 오래됨. 최신 모델은 직접 입력 가능
- **보안:** 서버는 `127.0.0.1` 바인딩, 인증 없음(1인 로컬 PC 전용). **외부에 공개 배포하려면 인증·HTTPS·바인딩 설정이 별도로 필요하며, 현재 코드에는 인증 기능이 없음.** `data/config.json`의 API 키·OAuth 토큰은 평문이므로 `data/` 폴더 공유·커밋 금지 (`data/`는 gitignore)
- **백업:** ZIP에 API 키·`config.json` 미포함, 복원 시 현재 PC 설정 유지
- **Node 버전:** 22.5 미만은 `node:sqlite` 미지원으로 실행 불가 (`index.js`·bat에서 체크)
- **테스트 의존성:** `npm run test:ui`는 시스템 Chrome/Edge 필요, YouTube 수집 단계는 인터넷 필요
- **`start_refpod.bat`:** 메시지 ASCII 유지 (한글 UTF-8 배치 깨짐 방지)
- **동시 실행:** 포트 4310~4321 자동 탐색, 기존 RefPod 감지 시 새 서버를 띄우지 않고 브라우저만 오픈

---

## 12. 다음 작업 제안 (우선순위)

### P0 — 바로 할 수 있는 것
1. **제공사 기본 모델 목록 최신화** (API 키 경로 기본값 `gpt-4.1`, `gemini-2.5-flash`, `claude-sonnet-4-5`, `openai/gpt-4o`가 구세대. OAuth 경로는 최신 모델 목록 반영됨. 직접 입력 기능 유지)
2. **외부 접속(배포) 준비:** 현행 기준 문서는 **PRD v1.1 첫 회신 `docs/PRD_REPLY_v1.1.md`** (v1.0의 유료 Render 권고는 철회, 추가 비용 0원: 기존 Oracle Cloud Always Free VM 1대 + Cloudflare Zero Trust Free 사설 라우트(WARP) + Google OIDC + 초대 허용목록, 오프사이트 백업은 Oracle Object Storage 20GB). v1.0 회신 `docs/PRD_REPLY_v1.md`는 참고용(대체됨). **선행 조건:** 운영자 자원 확인표(VM Always Free 여부·홈 리전·Shape·남은 디스크·Cloudflare 계정·백업 저장소) 회신 전에는 착수·배포 보류. 로컬 단서: `~/.ssh/oci_krxauto`(2026-07-09), known_hosts Oracle 대역 IP 3개 — SSH 접속은 미수행. WARP 없는 브라우저 전용 경로는 보류(공개 호스트명은 Free 약관상 영상·대용량 제한). `REFPOD_MODE=server`·`REFPOD_DATA_DIR=/var/data/refpod` 설계와 M0 인벤토리(`scripts/inventory-data.js`)는 문서화 완료, 서버 모드 코드는 아직 미구현

### P1 — 기능 확장
3. **영상 원본 분석 옵션:** Gemini Files API/YouTube URL 기반 영상 분석을 방식 B에 추가. 비용·토큰 가드, 실패 시 이미지 프레임 분석 폴백, 설정 UI에 사용 여부·모델 선택 추가
4. **YouTube 프레임 캡처 보조:** 서버 ffmpeg 없이 가능한 범위(예: 사용자가 스크린샷 붙여넣기) 명확화 또는 선택적 ffmpeg 연동 검토
5. **리포트 템플릿·내보내기 개선:** 필요 시 Notion/Google Docs용 마크다운 복사 등

### P2 — 선택·실험
6. **프로젝트 보드:** 레퍼런스를 프로젝트별로 묶어 재사용하는 화면(리뷰 P2 항목, 보류)
7. **OAuth 안정성 보강:** OAuth 엔드포인트·모델명 변경 모니터링, 401 시 재로그인 유도 UI(현재 `needsReauth` 표시 저장), Antigravity CLI 버전 변화 대응
8. **Vertex AI 서비스 계정 지원:** 기업/고급 사용자용 선택지
9. **다중 사용자·동기화:** 현재 로컬 1인 전용 설계이므로 요구사항 재정의 필요

---

## 13. 작업 이력

| 날짜 | 내용 |
|---|---|
| 2026-12-17 | RefPod 1차 구현 완료 (백엔드·프론트·시드·내보내기·백업·테스트·README·start_refpod.bat). API 테스트 9종·E2E 13단계 통과 |
| 2026-12-17 | 영상 분석 특화 모델 비교·추천 조사 (성능/가성비/RefPod 적합 Top 3, 비용 추정) — 문서화만, 코드 미반영 |
| 2026-12-18 | OAuth 연결(GPT·Gemini·Grok) 가능성 조사 — 공식 OAuth 부재·CLI 토큰 재사용 위험 확인, API 키 유지 + xAI 제공사 추가 권장 (코드 미반영) |
| 2026-12-18 | 인수인계서(`HANDOVER.md`) 작성, `npm test` 9/9 재확인 |
| 2026-12-17 | xAI(Grok) API 키 제공사 추가 + **OAuth 로그인 연결 구현**(OpenAI Codex 루프백 PKCE, xAI 디바이스 코드, Google Antigravity CLI 브리지, CLI 로그인 가져오기, 토큰 자동 갱신). 테스트 10/10·E2E 13단계 통과, 세 제공사 실측 연결 테스트 OK, `data/config.json` 세 제공사 OAuth 연결 완료 |
| 2026-12-18 | **사용성·안전성 업그레이드(P0/P1)**: 원본 이미지 보존(해시·미리보기 분리), 분석 비파괴 적용(제안·이전 버전 되돌리기·전송 이미지 표시), 스테이징 복원, 빠른 수집(저장하고 계속), 검색 AND·`#태그`·이유 없음 필터, 필터 범위 내보내기, 캡처→원본 영상 장면 이동. 테스트 11/11·E2E 13단계 통과, README/HANDOVER 갱신. GitHub 푸시(`cdb45ef`) |
| 2026-12-18 | 외부 접속(배포) 검토: Firebase Hosting은 정적 전용, App Hosting(Cloud Run)은 인메모리 디스크·인증 부재·로컬 OAuth/CLI 의존·Blaze 필요로 현 구조 그대로 배포 불가 → 10-4에 정리. 로컬 서버 새 코드로 재시작 |
| 2026-12-18 | 비공개 웹앱 전환 PRD v1.0 1차 회신: Render Starter+10GB 디스크(Singapore, 월 약 $9.50) + Google OIDC + 초대 허용목록 권고, M0 인벤토리(시드 3건·미디어 9개 10.27MB·리비전 0) 실측, 일정·중단·백업/롤백·증빙 양식 작성(`docs/PRD_REPLY_v1.md`, `scripts/inventory-data.js`). 배포·결제·실데이터 이관은 승인 대기로 미실행 |
| 2026-12-18 | 비공개 웹앱 전환 PRD v1.1 첫 회신(`docs/PRD_REPLY_v1.1.md`): 추가 비용 0원 전제로 유료 Render 권고 철회 → 기존 Oracle Always Free VM + Cloudflare Zero Trust 사설 라우트(WARP) + Google OIDC. 공식 문서 확인(Always Free A1 2 OCPU·12GB, 춘천 A1 불가, 유휴 회수 7일 기준, 사설 라우트 영상 제한 미적용, 공개 호스트명 영상 제공 제한, R2 무료 10GB). 자원 확인표·무료 차단 조건 B1~B11·용량(백업 20GB가 실질 상한 → 미디어 12GB 권고)·백업/복구(RPO 24h/RTO 4h)·테스트 결과(API 11/11)·보류 항목 정리. VM·터널·백업·이관은 미실행, 기준 커밋 `da6dcb1` |
| 2026-12-18 | 운영자 확인·승인 가이드(`docs/OPERATOR_GUIDE_v1.1.md`) 작성: ① Oracle VM 콘솔 확인 경로·읽기 전용 SSH 명령·기록 항목, ② VM 공유·재시작, ③ Cloudflare Zero Trust(카드 요구 시 중단)·WARP 승인, ④ Object Storage 버킷·고객 키, ⑤ 정책 3가지(64MiB·미디어 12GB·HTTP/내부 CA), ⑥ M1 승인·초대 명단·Google OIDC 클라이언트 준비, 회신 템플릿·막혔을 때 안내 |
| 2026-12-18 | Oracle 콘솔 MFA(이전 휴대폰 SMS) 문제로 운영자 접근 어려움 → **Oracle 외 무료 호스팅 대안 검토**(`docs/HOSTING_ALTERNATIVES_v1.1.md`). 결론: PRD 조건(0원·카드 불요·영속 디스크·Node/SQLite 유지)을 모두 만족하는 무료 대체는 없음(Oracle Always Free가 유일). 대안 A 보유 상시 장비+Cloudflare 사설 라우트, B Alwaysdata Free 초소형 파일럿(1GB/256MB), C 원칙 완화(Northflank Sandbox 카드 필요·월 $20 내, Fly.io 카드 필요·월 $5 내, GCP e2-micro 카드·미국·이그레스 1GB, Render $9.50/월). Render Free(휴면·휴발성)·Koyeb(무료 종료)·HF Spaces(휘발성)·Back4App(볼륨 없음)·Workers(재작성)·OpenShift(30일) 부적합. Oracle은 콘솔 없이도 SSH 되면 사용 가능 → SSH 읽기 전용 점검 승인 요청 |
| 2026-12-19 | 실용적 결론(현 구조 유지, "어느 서버에 올릴지"만 결정) 수용 → `docs/OPERATOR_GUIDE_v1.1.md`에 §0 재정렬 추가: D1 Oracle SSH 읽기 전용 점검 승인(3 IP·`oci_krxauto`·읽기만), D2 M1 착수 승인(호스팅 무관 로컬 Docker), D3 SSH 실패 시 대안 A/B/C 선택. 경로 1(Oracle SSH 성공)·경로 2(대안) 절차, Oracle 계정 복구 병행, 읽기 전용 명령, 회신 예시 정리 |

---

## 14. 참고 자료

**프로젝트 내부**
- `README.md` — 사용자용 실행·사용법·FAQ
- `.workbuddy-ai/memory/2026-12-17.md` — 초기 구현 작업 로그
- `tests/api.test.js`, `tests/e2e.js` — 검증 시나리오

**외부 조사 자료 (2026-12-17/18 확인)**
- Gemini API 모델·가격: https://ai.google.dev/gemini-api/docs/models , https://ai.google.dev/gemini-api/docs/pricing
- Gemini Video Understanding: https://ai.google.dev/gemini-api/docs/video-understanding
- Gemini 4 Carbon / Neon / Hydrogen / 3.8 Flash 문서: `https://ai.google.dev/gemini-api/docs/models/gemini-4-carbon` 등
- OpenAI Video Understanding: https://developers.openai.com/api/docs/guides/tools-video-understanding
- GPT-6.3 Astra: https://developers.openai.com/api/docs/models/gpt-6.3-astra
- OpenAI "Sign in with ChatGPT" DevDay 2026 보도: https://baijiahao.baidu.com/s?id=1877691228465539682
- Codex 로그인 가이드: https://cloud.tencent.com/developer/article/2712987
- Anthropic 모델 개요: https://docs.anthropic.com/en/docs/about-claude/models/overview
- Qwen3.5-397B-A17B (OpenRouter): https://openrouter.ai/qwen/qwen3.5-397b-a17b
- TwelveLabs 가격: https://www.twelvelabs.io/pricing
- Video-MME-v2: https://arxiv.org/html/2604.05015v1
- xAI Grok 모델·가격: https://docs.grok.com/developers/models , https://docs.grok.com/developers/grok-4-7
- Grok Build 인증: https://docs.grok.com/build/enterprise#authentication
- Grok Build OAuth 참고 이슈: https://github.com/holon-run/holon/issues/2153
- Google Antigravity OAuth 약관·계정 정지 논란: https://sspai.com/post/119823
- Gemini CLI OAuth 종료 관련: https://cloud.tencent.com/developer/article/2705481

---

## 15. 인수인계 체크리스트

- [ ] `D:\Saas\Refpod` 폴더와 `node_modules` 존재 확인
- [ ] `start_refpod.bat` 실행 → `http://127.0.0.1:4310` 열림 확인
- [ ] `npm test` 23/23 통과 확인 (로컬 11 + 서버 모드 12)
- [ ] `npm run test:ui` 13단계 통과 확인 (Chrome/Edge, 인터넷 필요)
- [ ] `data/config.json`의 AI 연결 상태 확인 (현재 openai/google/xai 모두 OAuth 연결됨. 토큰이 만료되면 설정 → AI 연결에서 다시 로그인하거나 CLI 가져오기)
- [ ] `data/` 폴더를 Git/외부 공유하지 않도록 주의
- [ ] 다음 작업 전 이 문서 10절(모델·OAuth 검토)과 12절(우선순위) 확인
- [ ] 변경 후 `README.md`·`HANDOVER.md`·`.workbuddy-ai/memory/YYYY-MM-DD.md` 갱신

---

## 16. M1 서버 모드 구현 (2026-12-19) — **구현 완료**

- 상세 문서: `docs/M1_SERVER_MODE.md` (환경 변수, 구현 내용, 테스트 23/23, 남은 M2·M3)
- D1 결과: Oracle SSH 3개 IP 모두 22번 포트 타임아웃(로컬에서 GitHub SSH 22는 정상) → D3(A/B/C) 선택 또는 지원 채팅 병행 필요. D2(M1)는 호스팅과 무관하게 완료.
- 신규 서버 모듈: `server/settings.js`(모드·한도), `server/volume.js`(볼륨 표식·스키마 검증), `server/auth.js`(Google OIDC PKCE·초대·세션·CSRF·관리자 API), `server/ssrf.js`(아웃바운드 SSRF 가드), `server/ratelimit.js`
- 변경: `server/db.js`(vault_id·users/invites/sessions·user_version=1 마이그레이션·미디어 소유자 조회), `server/app.js`(서버 모드 게이트·보관함 스코프·인증 미디어/Range·409·64MiB/12GiB 한도·비활성 라우트·pending 재개), `server/index.js`(서버 모드 시작), `server/config.js`(서버 모드 기본 manual·OAuth 비활성), `server/media.js`(서버 모드 safeFetch), 프론트(`public/index.html`, `public/js/app.js`, `public/css/app.css`: 로그인 게이트·사용자/로그아웃·서버 모드 UI·한도 안내·409 처리·CSRF 헤더)
- 배포 파일: `Dockerfile`(node:22.23.4-bookworm-slim, 비루트, VOLUME /var/data/refpod, HEALTHCHECK), `.dockerignore`
- 테스트: `tests/server-mode.test.js` 12건 추가, `npm test` = 23/23 통과, `npm run test:ui` E2E 13단계 통과(2026-12-19 재검증). Docker 이미지 빌드와 실제 Google OIDC는 미검증(로컬 Docker Desktop 미실행, 클라이언트 ID 없음)
- 로컬 모드는 기본값 그대로(REFPOD_MODE 미설정)이며 기존 11/11 테스트·E2E 동작에 영향 없음

- 2026-12-19: Google Drive 활용 검토 — 앱 실행 호스팅은 불가(저장소일 뿐), 대안 A 장비의 암호화 오프사이트 백업 대상으로는 권장. docs/HOSTING_ALTERNATIVES_v1.1.md §7 추가.

- 2026-12-19 운영자 결정: 호스팅 전환 보류, 당분간 로컬 PC 모드로 운영. M1 서버 모드 코드/문서는 저장소에 유지(추후 재개 가능).
