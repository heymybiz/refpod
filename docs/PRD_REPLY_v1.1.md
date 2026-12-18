# RefPod 비공개 웹앱 전환 PRD v1.1 — 개발팀 첫 회신

- 작성일: 2026-12-18 (KST)
- 대상 PRD: RefPod 비공개 웹앱 전환 PRD v1.1 (v1.0 유료 Render 권고 대체)
- 기준 커밋: `da6dcb1846ec7c5b8749980f7f38c2c5bc83eeb0` (로컬 HEAD = origin/main)
  - 코드 기준선 `cdb45ef`와 차이 없음 확인: `git diff cdb45ef..HEAD -- server public tests package.json` → `scripts/inventory-data.js` 추가분만 존재(문서·도구만 변경)
- 상태: **첫 회신 · 자원 확인표/무료 조건/용량/백업·복구/테스트 결과/보류 항목 제출.**
  - 이번 회신에서 **클라우드 콘솔 변경, 리소스 생성, 결제·카드 등록, 터널·WARP 구성, VM SSH 접속, 초대, 실데이터 이관은 모두 미실행**
  - 이 문서는 결제·클라우드 설정 변경·실자료 이관 승인서가 아님

---

## 1. 회신 요약

| 항목 | 회신 내용 | 상태 |
|---|---|---|
| 호스팅 | 기존 **Oracle Cloud Always Free VM 1대**에 RefPod 컨테이너 1개 (Node/Express + `node:sqlite` + 미디어 파일 유지) | **VM 실체·Always Free 여부 미확인 → 확인 전 보장 불가** |
| 접속 | **Cloudflare Zero Trust Free 사설 라우트**(VM의 `cloudflared` + 초대 단말의 Cloudflare One Client/WARP). 도메인·인증서 구매 불필요 | 계정·조직 미확인, `cloudflared` 미설치 |
| 브라우저만 사용 | WARP 없는 브라우저 전용 경로는 **미검증·보류**. 공개 호스트명 + Access는 Free 플랜 약관상 영상·대용량 파일 제공 제한 → RefPod 미디어에 부적합 | **보류** |
| 앱 로그인 | **Google OIDC**(`openid email profile`만 사용 → Testing 상태도 7일 토큰 만료 예외) + 서버 초대 허용목록(1회용·24h 만료·철회). WARP 연결만으로는 앱 회원 인정 안 함 | 무료 |
| AI | 서버 기본 **무료 수동 모드**만. PC의 API 키·OAuth·CLI 세션은 서버로 복사하지 않음 | 무료 |
| 추가 비용 | **0원** (기존 무료 한도 내에서만. 확인 전 미보장, 아래 §3·§4) | 조건부 |
| 예상 가용 용량 | VM 디스크(예: 데이터 100GB)보다 **오프사이트 백업 무료 용량(20GB)**이 실질 상한 → 파일럿 미디어 **12GB 이하** 권고 | §5 |
| 백업·복구 | Oracle Object Storage Always Free 20GB(홈 리전)에 **클라이언트 암호화 일일 백업**, RPO 24h / RTO 4h 제안, 보관 30일은 용량 검증 후 확정. 격리 복원 리허설 실패 시 운영 전환 금지 | 설계 확정, 실측 전 |
| 예상 일정 | 확인표 회신·접속 승인 후 **약 4~6 영업일** (M1 2~3일 → M2 1~2일 → M3 0.5~1일) | 가안 |
| 예상 중단 | 최초 배포 0분 / 실데이터 전환 **약 30~60분**(현재 10.3MB 기준) / 재배포 수초~1~2분 | 가안 |
| 로컬 테스트 | 기준 커밋에서 API **11/11 통과**, E2E 13단계 통과(코드 동일 커밋) | §8 |
| 진행 판정 | **조건부 진행 가능.** 아래 §4의 보류 조건(VM 확인, WARP 승인, 백업 저장소)이 해소되지 않으면 배포 보류 | — |

---

## 2. v1.0 회신과의 차이

| 항목 | v1.0 회신 | v1.1 회신 |
|---|---|---|
| 호스팅 | Render Starter + 10GB 디스크, 월 약 $9.50 | **철회.** Oracle Cloud Always Free 기존 VM (추가 비용 0원) |
| 접속 | Render 공개 HTTPS | **Cloudflare Zero Trust 사설 라우트**(WARP 필요, 도메인 불필요) |
| 공개 호스트명 | 해당 없음 | **사용 안 함** — Free/Pro/Business 약관상 영상·대용량 파일은 유료 서비스 필요, 사설 라우트에는 미적용 |
| Firebase | App Hosting은 Blaze 필요로 제외 | 동일 (재작성·App Hosting 없음) |
| 로그인 | Google OIDC + 초대 허용목록 | **유지** (무료, `openid email profile`만 사용) |
| 백업 | Cloudflare R2/Backblaze B2 무료 한도 | **Oracle Object Storage Always Free 20GB(홈 리전)** 우선, R2 등은 추가 확보 시 이중화 |
| 비용 | 월 $9.50 | **0원** (무료 한도 내) |

---

## 3. 기존 자원 확인표 (읽기 전용 점검 결과)

### 3.1 이 PC에서 확인된 단서 (읽기 전용, 비밀값 미출력)

| # | 항목 | 공식 무료 한도·조건 (2026-12-18 문서 확인) | 로컬에서 확인된 단서 | 판정 |
|---|---|---|---|---|
| 1 | Oracle VM 접속 흔적 | — | `~/.ssh/oci_krxauto`(2026-07-09 생성, 공개키 주석 `krxdugout-autokrx-oci-20260709`), `known_hosts`에 공인 IP 3개: `140.245.77.88`, `146.56.99.242`, `168.107.31.94` — RDAP 조회 결과 **3개 모두 Oracle Corporation 등록 대역**(140.245.0.0/16, 146.56.0.0/16, 168.107.0.0/16). **SSH 접속 시도는 하지 않음** | 단서만 확인. 어느 IP가 어떤 VM인지, 가동 여부·사양·Always Free 여부 **미확인** |
| 2 | Always Free 표시·홈 리전 | Always Free는 **테넌시 홈 리전 한정**. A1은 **South Korea North(Chuncheon) AD 생성 불가**, Micro는 1개 AD에서만 생성 가능 | — | **미확인 (콘솔 필요)** |
| 3 | CPU·메모리 | A1 Flex: 월 1,500 OCPU시간 + 9,000 GB시간 = 상시 **2 OCPU·12GB**. Micro(E2.1.Micro): 최대 2대, 각 1/8 OCPU·1GB | — | **미확인** |
| 4 | 디스크 | 블록 스토리지 **총 200GB(부트+블록 합산)**, 부트 최소 47GB(생성 시 자동 50GB), 볼륨 백업 5개 | — | **미확인** |
| 5 | 트래픽 | 아웃바운드 **10TB/월** | — | **미확인** |
| 6 | 오브젝트 스토리지 | Always Free **20GB** (홈 리전) | 로컬에 OCI CLI 설정(`~/.oci`) 없음 | **미확인** |
| 7 | Cloudflare | Zero Trust Free: **$0, 50 users**, Tunnel·WARP(Cloudflare One Client)·Access·Gateway 포함. 사설 라우트는 도메인 불필요, 단말에 One Client 설치·조직 등록 필요. 공개 호스트명은 Free/Pro/Business 약관상 영상·대용량 파일 유료 서비스 필요 | `cloudflared`·`wrangler` 미설치, `~/.cloudflared` 없음 | **미확인 (계정·조직·플랜)** |
| 8 | 별도 무료 백업 공간 | Oracle Object Storage 20GB(홈 리전), Cloudflare R2 무료 10GB/월(Class A 100만·Class B 1,000만·이그레스 무료). **결제수단 요구 여부는 문서에 미기재 → 가입 화면 확인 필요** | — | **미확인** |
| 9 | Node 의존성·아키텍처 호환 | Node 22.5+ 공식 arm64/x86 이미지 존재, `node:sqlite` 내장 | 런타임 의존성 4개(`adm-zip`, `exceljs`, `express`, `multer`) **전부 순수 JS, 네이티브 모듈 없음** → ARM(A1)·x86 모두 이론상 호환. 로컬 Windows x64 테스트 통과 | 정적 확인 완료, **VM 실기동 시험 필요** |
| 10 | 업로드 한도(현재 코드) | — | 서버: 파일당 400MB·최대 24파일(`server/app.js:456`), 복원 512MB 메모리 업로드(`server/app.js:946`), 프론트 `MAX_UPLOAD_MB=400`(`public/js/app.js:27`) | 서버 모드에서 **요청 전체 64MiB 상한**으로 축소 + 선택 화면 한도 표시·전송 전 안내 필요 |
| 11 | 미디어 제공(현재 코드) | — | `/media` 정적 공개(`server/app.js:986`), `127.0.0.1` 고정 바인딩(`server/index.js:95`) | 서버 모드에서 인증 라우트·전용 바인딩으로 교체 필요 |
| 12 | 백업/복원 메모리(현재 코드) | — | ZIP 전체를 서버 메모리에 생성(`server/exporter.js:394`), 복원은 512MB 메모리 버퍼 | 1GB RAM VM에서 대용량 시 OOM 위험 → 서버 모드에서 브라우저 백업/복원 비활성 또는 스트리밍 필요 |
| 13 | 로컬 데이터 | — | 레퍼런스 3건(전부 시드), 리비전 0, 캡처 6(이미지), 미디어 9파일 10,777,554 bytes(10.27MB), DB 36,864 + WAL 49,472 bytes (`docs/data-inventory-2026-12-18.json`) | 확인됨 |

### 3.2 운영자 콘솔 확인 입력란 (회신 요청)

| 확인 항목 | 확인 위치 | 기입란 |
|---|---|---|
| 테넌시 홈 리전 / Always Free 표시 | Oracle 콘솔 → Governance/구독 정보, Compute 인스턴스 목록의 Always Free 배지 | |
| VM 이름·OCID·Shape·가용 도메인·상태·OS·아키텍처 | Compute → Instances 상세 | |
| vCPU / RAM | 인스턴스 상세 | |
| 부트 볼륨 크기·사용량, 추가 블록 볼륨, Always Free 200GB 중 남은 용량 | Block Storage → Boot/Block Volumes, df -h | |
| 월 아웃바운드 사용량(10TB 중) | Cost/Usage 또는 테넌시 사용량 | |
| 이 VM의 용도(다른 프로젝트 공유 여부), 재시작 가능 시간대 | 운영자 확인 | |
| SSH 허용 여부: 대상 IP·사용자명·키(`oci_krxauto` 사용 가능?) | 운영자 확인 | |
| Cloudflare 계정·플랜, Zero Trust 조직 생성 여부, 보유 도메인 | Cloudflare 대시보드 | |
| WARP(Cloudflare One Client) 설치 대상 단말(운영자 + 지인 ≤5명) 승인 | 운영자 확인 | |
| 오프사이트 백업: Object Storage 버킷/고객 키 생성 가능? R2 등 추가 무료 저장소? | Oracle/Cloudflare 콘솔 | |
| 초대 대상 이메일(5명 이내), 파일럿 동시 사용 2명 | 운영자 확인 | |

---

## 4. 무료 사용을 막는 조건 (Blockers)

| # | 조건 | 근거 | 영향 | 해소 방법 |
|---|---|---|---|---|
| B1 | Oracle VM 실체·Always Free 여부 미확인 | 로컬 단서만 있고 콘솔·SSH 확인 전 | 잘못된 VM 사용 시 유료 과금·타 프로젝트 영향 위험 | 운영자 콘솔 확인(§3.2) + SSH 읽기 전용 점검 승인 |
| B2 | 홈 리전이 춘천(South Korea North)이면 A1 생성 불가 / 타 리전도 `out of host capacity` 가능 | Oracle Always Free 문서 | A1 신규 확보 실패 가능 | **기존 VM 재사용 원칙.** 신규 생성은 무료 확인·승인 후에만 시도, 실패 시 보류 |
| B3 | 기존 VM이 다른 프로젝트(`krx…` 키 주석)와 공유 중일 수 있음 | SSH 키 주석·known_hosts IP 3개 | RAM/CPU/디스크 경합, 재시작 권한 문제 | 운영자 확인. 여유 부족 시 RefPod 전용 VM/볼륨 확보 필요(무료 범위 확인 후) |
| B4 | Oracle 유휴 인스턴스 회수 정책 | 7일간 CPU 95백분위 <20%, 네트워크 <20%, 메모리 <20%(A1만) 충족 시 회수 가능. 통지·이의 절차 문서화 없음 | 예고 없이 VM 회수 → 서비스 중단 | 인위적 부하 금지, **VM 밖 암호화 백업 필수**, 재구성 문서화, 회수 시 RTO 4h 내 재구축 |
| B5 | WARP 없는 브라우저 전용 경로 미충족 | 사설 라우트는 Cloudflare One Client 필수. 공개 호스트명은 Free 약관상 영상·대용량 파일 제공 제한 | 초대 단말에 WARP 설치 없이는 접속 불가 | **WARP 허용 승인**(권장) 또는 브라우저 전용은 검증될 때까지 **운영 출시 보류** |
| B6 | 사설 라우트의 HTTPS | 사설 IP 라우트는 Cloudflare가 도메인 인증서를 붙이지 않음 → `http://<사설IP>:4310` (WARP~Cloudflare~cloudflared 구간은 암호화, 브라우저 자물쇠 없음) | 세션 쿠키 `Secure` 속성 사용 불가, 브라우저 경고 표시 | WARP 구간 암호화로 수용(운영자 승인) 또는 내부 CA 인증서 배포(무료, 단말 신뢰 저장소 등록 필요). 공개 호스트명 HTTPS는 B5와 동일 제한 |
| B7 | 오프사이트 백업 무료 용량 | Object Storage 20GB가 사실상 유일 후보(R2는 결제수단 요구 여부 미확인). 30일 보관 + 미디어 증가 시 부족 | 백업 불가 시 **운영 전환 금지** | 미디어 운용 상한(§5) 설정 + 필요 시 추가 무료 저장소 확보·승인. 격리 복원 리허설 통과 필수 |
| B8 | 64MiB 앱 요청 상한 | PRD v1.1 제안값. 현재 코드는 파일당 400MB 허용 | 64MiB 초과 영상 업로드 불가(분할 업로드는 별도 검토) | 상한 수용 + UI 한도 표시·전송 전 안내. 큰 영상 요구 확인 시 무료 범위 분할 업로드 검토 |
| B9 | Micro(1/8 OCPU·1GB) 사용 시 메모리·CPU | Node+SQLite+Docker+cloudflared+XLSX/백업 메모리 사용 | OOM·내보내기 지연 위험 | A1(2 OCPU·12GB) 권장. Micro면 백업/복원 비활성·스트리밍·동시성 제한 |
| B10 | Cloudflare Zero Trust 가입 시 결제수단 요구 여부 | 무료 플랜 문서에 미기재 | 카드 등록 요구 시 원칙상 진행 불가 | 운영자 가입 화면에서 확인. 카드 요구 시 **보류** |
| B11 | 무료 한도·정책 변경, 계정 정지 가능성 | 각 제공사 약관 | 장기 가용성 보장 없음 | 단일 서버 중단 가능성 고지, 백업·재구성 문서 유지 |

> B1~B3, B5, B7, B10 중 하나라도 해소되지 않으면 **M1 착수 또는 운영 전환을 보류**합니다.

---

## 5. 예상 가용 용량

### 5.1 가정 시나리오 (A1 Flex 2 OCPU·12GB, 부트 50GB + 데이터 볼륨 100GB)

Always Free 블록 200GB 중 부트 50GB를 쓰면 최대 150GB를 데이터 볼륨으로 쓸 수 있고, 그중 100GB를 RefPod에 할당하는 예시입니다.

| 항목 | 계산 | 값 |
|---|---|---|
| 데이터 볼륨 실사용 가능 | 100GB − ext4 예약 5% − 컨테이너 이미지·로그 약 2GB | **약 90GB** |
| 64MiB 요청 상한 파일 | 90GB ÷ 64MiB | **약 1,300개** |
| 평균 20MB 영상 | 90GB ÷ 20MB | 약 4,500개 |
| 평균 5MB 이미지 | 90GB ÷ 5MB | 약 18,000개 |
| DB | 현재 86KB(본체+WAL). 1만 건 가정 시 수십 MB 수준(추정, 실측 필요) | 무시 가능 |
| **오프사이트 백업 상한(Object Storage 20GB)** | 20GB − DB 30일 스냅샷·매니페스트·운영 여유 2GB = 18GB, 30일 변동 10% 가정 시 현 미디어 18 ÷ 1.1 | **약 16GB → 운용 상한 12GB 권고** |
| R2 10GB를 추가 확보하면 | 30GB − 3GB = 27GB ÷ 1.1 | 약 24GB → 운용 상한 20GB 권고 |

**결론: 실질 상한은 VM 디스크(약 90GB)가 아니라 백업 무료 용량(20GB)입니다.**

- 파일럿 운용 제안: 미디어 **10GB에서 경고, 12GB에서 신규 대용량 업로드 제한**(기존 자료는 삭제하지 않음). 운영자가 상한을 조정.
- 백업 용량 80% 도달 시 경고, 90% 도달 시 백업 보관 기간 단축 또는 대용량 업로드 제한.
- VM 디스크 80% 경고, 90%에서 신규 업로드 제한(SQLite WAL·임시 파일용 10% 여유 유지).

### 5.2 대안 시나리오 (Micro E2.1.Micro 1/8 OCPU·1GB × 1대)

- 디스크는 동일하게 Always Free 200GB 범위에서 확보 가능하나, RAM 1GB에서 Node+SQLite+Docker+cloudflared 동시 구동은 여유가 적음.
- 파일럿 2명 동시 사용은 가능성이 있으나 XLSX 내보내기·ZIP 백업 시 OOM 위험 → **A1 권장, Micro는 제한적 운용(백업/복원 비활성·스트리밍) 시에만 검토**.

### 5.3 대역폭

- Oracle 아웃바운드 10TB/월, Cloudflare Zero Trust 사설 라우트는 트래픽 제한·영상 제한 미적용 → 파일럿(2명 동시, 5명 이내)에서 병목 가능성 낮음. 실측은 M2(E8 상당)에서 수행.

---

## 6. 백업·복구 방식

### 6.1 원칙

- **위치:** VM 밖 — Oracle Object Storage Always Free 20GB(홈 리전) 버킷 `refpod-backup`. VM 회수·디스크 손상과 분리. (추가 무료 저장소 확보 시 동일 스크립트로 이중화)
- **암호화:** 업로드 전 클라이언트 측 **AES-256-GCM 스트리밍 암호화**(Node `crypto`, 추가 의존성 없음). 키는 VM에 저장하지 않고 **운영자 PC + 오프라인 2중 보관**. 키 분실 시 복구 불가 안내.
- **인증:** Oracle S3 호환 API용 고객 키(버킷 단일·최소 권한). 키는 VM 환경 파일에만 두고 로그·백업에 포함하지 않음.
- **목표:** 일 1회, **RPO 24시간 / RTO 4시간**(제안). 보관 30일은 §5 용량 검증 후 확정.
- **제외:** `config.json`, API 키, OAuth 토큰, 세션, `.env`.

### 6.2 백업 내용·구조

| 오브젝트 | 내용 | 비고 |
|---|---|---|
| `db/YYYY-MM-DD.sqlite.enc` | SQLite 온라인 백업(`VACUUM INTO` 또는 backup API) — WAL 포함 일관 스냅샷, `ref_revisions` 포함 | 현재 약 86KB, 30일 보관 |
| `media/<sha256>.enc` | 미디어 원본 파일(내용 해시 키 → 중복 제거, 변경·신규 파일만 업로드) | 파일당 1회 업로드 |
| `manifest/YYYY-MM-DD.json.enc` | 레퍼런스 수, 리비전 수, 캡처↔파일 매핑(`sourceVideoId`·`timeMs`·`previewUrl`), 파일별 SHA-256·크기, 스키마 버전(`user_version`), 앱 커밋 | 복원 검증 기준 |

### 6.3 스케줄·감시

- VM에서 매일 04:00 KST systemd timer 실행. 실패 시 종료 코드·요약 로그 기록, 다음 실행에서 재시도. 앱 `/api/health`에 마지막 성공 백업 시각 노출(운영자 확인용).
- 보관: 30일 초과 일일 스냅샷 삭제, 어떤 스냅샷에서도 참조하지 않는 미디어 blob만 정리(GC).
- 용량 감시: 볼륨·버킷 사용률 임계치(§5.1) 도달 시 경고 및 신규 대용량 업로드 제한.
- 무료 범위 밖 알림(유료 웹훅·SMS)은 사용하지 않음. 운영자가 health·콘솔로 확인.

### 6.4 복구 절차 (RTO 4시간 목표)

1. 격리된 빈 환경 준비(신규 VM 또는 기존 VM의 빈 볼륨, Docker·cloudflared 설치)
2. 최신 `manifest` 복호화 → 스키마 버전·앱 커밋 확인
3. `db` 스냅샷 + 매니페스트에 있는 미디어 blob 복호화 → **SHA-256 전수 검증**
4. `/var/data/refpod`에 DB·미디어 배치 → 볼륨 표식(`.refpod-volume.json`)·스키마 검증
5. 기동 → 레퍼런스 수·리비전 수·캡처 연결·해시 대조 → 스모크 테스트(로그인·저장·재생·검색·내보내기)
6. 터널 전환. **복원 리허설을 운영 전환 전에 1회 수행하고, 실패하면 운영 전환 금지**

### 6.5 롤백

- 전환 전 실패: PC 원본 그대로 재개(서버는 폐기).
- 전환 후 신규 데이터 발생: PC 사본으로 즉시 되돌리지 않음. 서버 쓰기 중지 → 신규분 백업 → ① 스키마 호환 앱 롤백 또는 ② 신규분 역이관 후 재검증.
- 재배포는 이미지에만 적용, 데이터 볼륨은 덮어쓰지 않음.

### 6.6 한계

- RPO 24시간 → 마지막 백업 이후 데이터는 유실될 수 있음(운영자가 필요 시 수동 백업 트리거).
- Oracle VM 회수·리전 장애 시 서비스 중단 → §6.4 복구로 대응.
- Oracle 볼륨 백업 5개(무료, 동일 리전)는 보조 수단으로만 사용(오프사이트 아님).

---

## 7. 서버 모드(M1) 변경 범위 요약

- **모드:** `REFPOD_MODE=server`, `REFPOD_DATA_DIR=/var/data/refpod`. 지정 포트 1개만 사용, 포트 자동 탐색·브라우저 자동 오픈·PC 폴더 열기·CLI 인증 가져오기·제공사 OAuth 라우트 비활성. **바인딩은 루프백(또는 사설 IP)** — 공개 `0.0.0.0` 노출 없이 `cloudflared`가 로컬로 연결.
- **볼륨 표식·readiness:** 볼륨 루트 `.refpod-volume.json` + `PRAGMA user_version` 대조. 표식·DB 누락 또는 버전 불일치 시 readiness 실패·쓰기 중지, **자동 시드 없음**. 마이그레이션은 볼륨이 붙은 단일 프로세스에서 사전 백업 후 실행.
- **로그인·권한:** Google OIDC(`openid email profile`) + 이메일 초대 허용목록(1회용·24h 만료·철회 시 다음 보호 요청부터 차단). 계정당 개인 보관함 1개, `refs`·`ref_revisions`·미디어(원본·미리보기·Range 부분 재생 포함) 모두 서버에서 소유권 확인, 타 보관함 ID는 404. 요청 값만으로 권한 판단 안 함.
- **보호:** 상태 변경 요청 Origin/CSRF 검증, 로그인·API 레이트 제한, 레퍼런스 낙관적 잠금(409), URL 메타데이터 SSRF 방지(공개 HTTP(S)만, 사설·루프백·링크로컬 IP 차단, 리다이렉트·크기·시간 제한), 로그에 토큰·키·파일 원문 미기록.
- **업로드·백업:** 앱 요청 전체 64MiB 상한 + 선택 화면 한도 표시·전송 전 안내. 서버 모드에서 브라우저 ZIP 백업/복원 비활성(운영자 CLI·볼륨 절차로 대체), XLSX 내보내기는 필요 시 스트리밍.
- **백그라운드 수집:** URL 저장 즉시 유지, `fetchStatus='pending'` 재시작 후 재개, 실패 안내·수동 재시도(중복 호출 없음).
- **컨테이너:** Node 22.5+ 고정 이미지(다이제스트 고정), 비루트, `VOLUME /var/data/refpod`, `/api/health` readiness 포함, `cloudflared`는 호스트 서비스 또는 별도 컨테이너.
- **AI:** 수동 모드 기본. 서버 전용 키는 운영자 별도 승인 전까지 미설정.

---

## 8. 테스트 결과 (기준 커밋 `da6dcb1`)

| 시험 | 결과 | 근거·비고 |
|---|---|---|
| API 자동 테스트 | **11/11 통과** | 2026-12-18 재실행(`npm test`, 테스트는 `tests/.tmp` 임시 디렉터리·임시 포트 사용, 로컬 `data/` 미변경) |
| E2E UI 테스트 | **13단계 통과** | 코드 동일 기준선 `cdb45ef`에서 수행. `da6dcb1`과 코드 차이 없음(`scripts/inventory-data.js`만 추가) |
| 데이터 인벤토리 | 완료 | `docs/data-inventory-2026-12-18.json` (3건·9파일·10.27MB·리비전 0) |
| ARM/x86 호환성 | 정적 확인만 | 런타임 의존성 전부 순수 JS, 네이티브 모듈 없음. VM 실기동 시험은 미수행 |
| Oracle VM 시험 기동 | **미수행** | VM 실체·접속 승인 대기 |
| Cloudflare 인증·사설 라우트 | **미수행** | 계정·조직·터널 미구성 |
| 업로드/재생 실제 한도 시험 | **미수행** | WARP 경로 확보 후 수행 |
| 재부팅 후 데이터 보존 | **미수행** | VM 확보 후 수행 |
| 백업·격리 복원·재이관 멱등 | **미수행** | M2에서 수행 |

---

## 9. 보류 항목

1. Oracle VM 실체·Always Free 표시·홈 리전·Shape·아키텍처·RAM·남은 디스크·아웃바운드 사용량 확인 (콘솔 또는 SSH 읽기 전용 점검 승인 필요)
2. 기존 VM의 타 프로젝트 공유 여부 및 재시작 가능 시간대
3. Cloudflare 계정·Zero Trust 조직·터널·사설 라우트 구성, `cloudflared` 설치, WARP 단말 등록
4. **WARP 없는 브라우저 전용 접속** — 검증된 무료 경로 없음(공개 호스트명은 영상·대용량 파일 약관 제한) → 보류
5. 사설 라우트의 HTTPS 여부(브라우저 자물쇠 없음) 수용 또는 내부 CA 방식 결정
6. 오프사이트 백업 저장소 확정(Object Storage 20GB 사용 가능 여부, R2 등 추가 무료 저장소, 결제수단 요구 여부)
7. 64MiB 앱 요청 상한 및 미디어 운용 상한 12GB(잠정) 수용 여부
8. 서버 모드 구현(M1~M2) — 운영자 승인 후 착수
9. 실데이터 이관·초대·AI 자동 분석 — 각각 별도 승인 후에만 실행

---

## 10. 운영자 확인·승인 요청

1. §3.2 확인표 기입(또는 콘솔 화면 공유)
2. SSH 읽기 전용 점검 승인: 대상 IP·사용자명·키(`oci_krxauto` 사용 가능 여부), VM 공유 여부
3. WARP(Cloudflare One Client) 사용 승인 — 초대 단말 5명 이내, 동시 2명 파일럿
4. Cloudflare Zero Trust 조직·터널·사설 라우트 구성 승인
5. Oracle Object Storage 버킷·고객 키 생성 승인(무료 20GB 내), 추가 무료 저장소 여부
6. Google OIDC 클라이언트 준비 승인(운영자 Google 계정, `openid email profile`)
7. 64MiB 요청 상한·미디어 운용 상한 12GB(잠정) 수용 여부
8. M1 착수 승인(확인표 회신 후)

### 이번 회신에서 하지 않은 것

- 클라우드 콘솔·계정 설정 변경, 리소스·버킷·터널 생성 없음
- 결제·카드 등록·유료 옵션 활성화 없음
- VM SSH 접속·외부 포트 스캔 없음(로컬 파일·공개 RDAP 조회만 수행)
- 초대·메일 발송 없음
- 실데이터 이관 없음(로컬 `data/` 읽기 전용 인벤토리만 수행, 테스트는 임시 디렉터리 사용)

---

## 11. 공식 확인 자료 (2026-12-18 조회)

| 자료 | 확인한 요지 |
|---|---|
| Oracle Always Free Resources — https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm | 홈 리전 한정, A1 월 1,500 OCPU시간·9,000 GB시간(상시 2 OCPU·12GB), A1은 춘천 AD 생성 불가, Micro 최대 2대(1/8 OCPU·1GB, 1개 AD), 부트 최소 47GB·자동 50GB, 블록 200GB, 볼륨 백업 5개, Object Storage 20GB, 아웃바운드 10TB/월, `out of host capacity`, 유휴 회수(7일간 CPU 95백분위 <20%·네트워크 <20%·메모리 <20%(A1만)) |
| Cloudflare Tunnels FAQ — https://developers.cloudflare.com/cloudflare-one/faq/cloudflare-tunnels-faq/#large-file-and-streaming-traffic-through-tunnel | 공개 호스트명은 Free/Pro/Business 약관상 영상·대용량 파일에 유료 서비스 필요. **사설 네트워크 라우트에는 미적용**, One Client/WARP/Mesh/WAN으로 접근 |
| Cloudflare Private networks — https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/private-net/ | `cloudflared` 커넥터 + IP/CIDR 라우트, 단말은 Cloudflare One Client 조직 등록, 영상·대용량 제한 미적용 |
| Cloudflare Zero Trust 요금제 — https://www.cloudflare.com/plans/zero-trust-services/ | Free $0, 50 users, Tunnel·WARP·Access·Gateway 포함. 결제수단 요구 여부는 페이지에 미기재 |
| Cloudflare 413 — https://developers.cloudflare.com/support/troubleshooting/http-status-codes/4xx-client-error/error-413/ | 프록시 도메인 업로드 한도 Free/Pro 100MB, Business 200MB, Enterprise 최대 5GB (공개 프록시 경로 검토 시에만 적용) |
| Cloudflare R2 Pricing — https://developers.cloudflare.com/r2/pricing/ | 무료 10GB-월, Class A 100만, Class B 1,000만, 이그레스 무료. 결제수단 요구 여부 미기재 |
| Firebase App Hosting costs — https://firebase.google.com/docs/app-hosting/costs | Blaze(종량제) 필수 → 범위 제외 |
| Google OAuth 2.0 — https://developers.google.com/identity/protocols/oauth2 | External·Testing 앱의 refresh token 7일 만료는 `openid`/`email`/`profile`만 요청 시 적용되지 않음 |
| RDAP(ARIN/APNIC) — `known_hosts` IP 3개 조회 | 140.245.0.0/16, 146.56.0.0/16, 168.107.0.0/16 모두 Oracle Corporation 등록 대역 |
