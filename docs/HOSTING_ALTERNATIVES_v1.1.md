# RefPod 호스팅 대안 검토 — Oracle 외 무료 서버 가능성 (PRD v1.1 기준)

- 작성일: 2026-12-18 (KST)
- 배경: 운영자의 Oracle 계정 콘솔 접근이 MFA(이전 휴대폰 SMS) 문제로 어려워짐 → Oracle 외 대안 검토 요청
- 전제 조건(PRD v1.1, 변경 없음):
  1. **추가 비용 0원**, 카드 등록·PAYG 전환·자동 과금 옵션 없음
  2. 기존 **Node/Express + `node:sqlite` + 미디어 파일** 구조 유지(전면 재작성 없음)
  3. 운영자 PC를 꺼도 동작(상시 가동), 영속 디스크에 DB·WAL·미디어 저장
  4. 초대받은 5명 이내(동시 2명)만 접근, 외부에 정적 미디어 통째 공개 금지
  5. 영상 재생 포함, 원본 보존

---

## 1. 결론 요약

1. **Oracle VM은 콘솔 로그인이 막혀도 SSH가 되면 계속 서버로 쓸 수 있습니다.** SSH 키(`~/.ssh/oci_krxauto`)는 콘솔 MFA와 별개이므로, 먼저 3개 IP에 대한 **SSH 읽기 전용 점검 승인**을 권장합니다. 콘솔 없이도 Docker/Node 배포·cloudflared 터널·운영이 가능하고, 콘솔은 Always Free 확인·Object Storage 키·MFA 변경 때만 필요합니다.
2. 위 1~5 조건을 **모두** 만족하는 무료 대체 서버는 사실상 없습니다. **"카드 불요 + 상시 무료 VM + 영속 디스크 200GB"를 동시에 주는 곳은 Oracle Always Free가 유일**합니다.
3. Oracle을 완전히 포기할 경우 현실적 선택지는 셋입니다.
   - **대안 A (권장):** 보유 중인 **상시 켜둔 장비**(집/사무실 NAS·미니PC·라즈베리파이·여분 노트북) + Cloudflare Zero Trust 사설 라우트(WARP). 비용 0, 카드 불요, Node/SQLite/미디어 그대로.
   - **대안 B (초소형 파일럿만):** **Alwaysdata Free** (1GB SSD·256MB RAM·€0 평생, Node 지원). 영상 자료에는 부적합, 미디어 약 500MB 이하 소규모 검증용.
   - **대안 C (PRD 원칙 완화 시):** 카드 등록이 가능해지면 Northflank Sandbox(월 $20 무료 리소스, 카드 필수) 또는 Fly.io(월 $5 포함, 카드 필수)가 가장 저렴한 상시 컨테이너 대안. 유료로 가면 Render Starter + 10GB 디스크($9.50/월, 싱가포르)가 v1.0 권고안.
4. 아래 후보 중 Render Free·Koyeb·Back4App Free·Hugging Face Spaces·Cloudflare Workers·Firebase·OpenShift Sandbox는 **영속 디스크 없음/휴면/재작성 필요/유료 요건** 때문에 RefPod에 부적합합니다.

---

## 2. 후보 비교표 (2026-12-18 공식 문서 확인)

| 후보 | 무료 지속 | 카드 | 영속 디스크 | Node/SQLite 그대로 | 24/7 | 용량·제약 | 판정 |
|---|---|---|---|---|---|---|---|
| **Oracle Always Free VM** (기존) | 예(계정 유지 시) | 이미 보유(신규 불요) | 예(블록 200GB) | 예 | 예 | A1 2 OCPU·12GB 또는 Micro 1GB, 아웃바운드 10TB/월, 유휴 회수 위험 | **1순위. SSH 가능성 확인 + 계정 복구** |
| **Alwaysdata Free** | 예("for life", 개인용) | 가입 흐름 확인 필요(무료 플랜) | 예(SSD **1GB**) | 예(Node 지원, 최신 문서 확인 필요) | 예 | **RAM 256MB, CPU 1/4**, 백업 3일, 프랑스 | **초소형 파일럿만** (영상 라이브러리 부적합) |
| **Hugging Face Spaces Free** | 예(CPU Basic 2 vCPU·16GB) | 불요 | **아니오(휘발성)** — 영속은 Storage Buckets 별도(유료) | Docker 실행은 가능 | 비활성 48시간 후 슬립(무료) | 디스크 재시작 시 소실 | **부적합(데이터 소실 위험)** |
| **Back4App Containers Free** | 예($0) | 문서 미기재 | **영속 볼륨 미제공** | Docker 가능 | 예 | 0.25 CPU·**256MB RAM**, 100GB 전송, 미국 | **부적합(저장·RAM)** |
| **Render Free** | 예 | 불요(무료) | **아니오** — 영속 디스크는 유료 서비스만 | 예 | **15분 무트래픽 시 슬립** | 휘발성 파일시스템 | **부적합** |
| **Koyeb** | **무료 플랜 종료**(Pro $29/월부터) | — | — | — | — | — | **부적합** |
| **Northflank Sandbox** | 예(월 $20 리소스 포함, always on) | **유효한 결제수단 필수** | 예(볼륨 $0.11657/GiB·월, $20 내) | 예 | 예 | 2 services·1 addon, 서비스 0.5 vCPU·1GB($12/월) + 10GB 볼륨($1.17) → $20 내 $0 | **PRD 위반(카드). 원칙 완화 시 유력** |
| **Fly.io Free** | 카드 없으면 **$1 크레딧만**, 카드 등록 시 월 $5 사용량 포함 | **모든 조직 카드 필요** | 예(볼륨 5GB 한도, $0.15/GB·월) | 예 | 예 | 최소 상시 앱 $2.19/30일(256MB), 볼륨 별도, 초과 시 자동 Developer 전환(과금) | **PRD 위반(카드·자동 과금 위험). 원칙 완화 시 후보** |
| **Google Cloud e2-micro** | 예(Always Free, 미국 3개 리전) | **유료 결제 계정+카드 필수** | 예(30GB 표준 디스크) | 예 | 예 | **1GB RAM, 이그레스 1GB/월** → 영상 재생에 부족 | **PRD 위반 + 용량 부족** |
| **AWS/Azure 무료** | 12개월 한정 | 카드 필수 | 제한 | 예 | 예 | 기간 후 과금 | **부적합** |
| **Cloudflare Workers + D1/R2** | Workers/D1 무료 한도 있음 | R2는 구독(결제 흐름) 필요 | D1 5GB(SQLite) | **아니오(재작성 필요)** | 예 | Express·파일 미디어 그대로 불가, 영상은 R2 필요 | **범위 밖(전면 재작성)** |
| **Firebase App Hosting** | — | Blaze 필수 | 인메모리 | 아니오 | — | — | **제외(기존 결론)** |
| **OpenShift Developer Sandbox** | **30일 체험** | 불요 | 있음 | 예 | 체험 기간만 | 갱신·만료 | **부적합(영구 무료 아님)** |
| **집/사무실 상시 장비 + Cloudflare Zero Trust 사설 라우트** | 예 | 불요 | 예(장비 디스크) | 예 | 장비·전원·회선에 의존 | 장비 성능·디스크에 따름, 오프사이트 백업 별도 필요 | **대안 A(보유 장비 있을 때)** |

> 참고: Oracle을 제외한 "영구 무료 VM"은 대부분 (1) 카드 필수(GCP·AWS·Azure·Fly·Northflank), (2) 휴면/휘발성(Render·HF·Back4App), (3) 서비스 종료(Koyeb 무료), (4) 체험 기간(OpenShift) 중 하나에 해당합니다.

---

## 3. 대안별 상세

### 대안 A — 보유 상시 장비 + Cloudflare Zero Trust (비용 0, 카드 불요)
- 대상: 이미 24시간 켜두는 **NAS, 미니PC, 라즈베리파이, 여분 노트북/데스크톱**이 있는 경우
- 구성: 장비에 Docker로 RefPod 컨테이너 + `cloudflared` → Cloudflare Zero Trust Free(50명) 사설 라우트 → 초대 단말은 WARP로 접속 (v1.1 설계 그대로, 서버 위치만 Oracle VM → 보유 장비)
- 장점: 비용 0, 카드 불요, Node/SQLite/미디어 그대로, 디스크 용량 자유(장비에 따름), 데이터가 집 안에 있음
- 단점/조건: **장비가 계속 켜져 있어야 함**(정전·인터넷 단절·장비 고장 시 중단), PC를 끄면 안 됨(상시 장비여야 함), 업로드 회선 속도에 따라 영상 재생 품질 영향, **VM 밖 오프사이트 백업 별도 확보 필요**(외장 디스크 또는 보유 무료 저장소)
- 필요 정보: 장비 종류·CPU/RAM·디스크 여유·OS·Docker 가능 여부·24시간 가동 가능 여부·업로드 회선 속도

### 대안 B — Alwaysdata Free (초소형 파일럿 전용)
- 무료 한도: SSD **1GB**, RAM **256MB**, CPU 1/4, 백업 3일, €0 평생(개인용)
- 가능한 것: RefPod 시드(10.27MB) + 소량 이미지(수백 MB), 수동 분석 모드, 소규모 검색·내보내기
- 불가/위험: **64MiB 영상은 몇 개만으로 1GB 소진**, ExcelJS 대량 내보내기·ZIP 백업 시 256MB RAM에서 OOM 위험, 개인용 약관(지인 5명 초대가 약관에 맞는지 확인 필요), 오프사이트 백업 수단 없음(3일 백업은 동일 제공사)
- 결론: **본 운영용이 아니라 "서버 모드 동작 확인용 임시 파일럿" 정도**. 영상 라이브러리에는 부적합

### 대안 C — PRD 원칙 완화 시 (카드 등록 또는 소액 유료; **운영자 승인 없이는 실행 안 함**)
| 옵션 | 예상 비용 | 사양 | 비고 |
|---|---|---|---|
| Northflank Sandbox | 카드 필요, 월 $20 무료 리소스 내 **$0** | 0.5 vCPU·1GB($12/월) + 10GB 볼륨($1.17/월) → $20 내 | always on, 볼륨 지원. 카드 미등록 시 가입 불가 |
| Fly.io Free(카드 등록) | 월 $5 포함 사용량 내 약 $3~5 → **$0** | 256~512MB, 볼륨 5GB 한도 | 초과 시 자동 과금 전환 위험 |
| Google Cloud e2-micro | 카드 필요, **$0** | 1GB RAM, 30GB 디스크, 미국 3개 리전, 이그레스 1GB/월 | 영상 재생에 이그레스 부족 |
| Render Starter + 10GB 디스크 | **월 $9.50**+세금 | 512MB·<1 CPU, 싱가포르, 대역폭 5GB 후 $0.15/GB | v1.0 권고안. 디스크는 유료 전용 |
| Hetzner CX22 등 | 약 €3.79/월+볼륨 | 2GB·40GB, 독일/핀란드 | 카드/PayPal·본인확인 필요, 아시아 리전 아님 |

> 위 옵션은 모두 현재 PRD v1.1(추가 비용 0원·카드 등록 금지)을 벗어나므로 **PRD 개정과 운영자 승인이 있어야만** 진행합니다.

---

## 4. Oracle을 계속 쓸 수 있는지 — 콘솔 없이 가능한 범위

| 작업 | 콘솔 로그인 없이 가능? | 비고 |
|---|---|---|
| VM 사양·디스크·Docker 확인 | **SSH 되면 가능** | 읽기 전용 명령, 3개 IP 시도 |
| Docker로 RefPod 배포·운영 | **SSH 되면 가능** | Node 22 이미지, 볼륨은 VM 디스크 경로 |
| Cloudflare 터널·사설 라우트 | **SSH 되면 가능** | `cloudflared` 설치·등록(Zero Trust 계정 필요) |
| Always Free 배지·홈 리전 확인 | 콘솔 필요 | SSH 메타데이터로 Shape·리전은 일부 확인 가능 |
| Object Storage 백업 버킷·고객 키 | 콘솔 필요 | 콘솔 복구 전까지는 다른 무료 저장소/보유 장비 백업 필요 |
| MFA 전화번호 변경 | 콘솔(로그인) 필요 | 지원 채팅으로 복구 |

**권장:** ① 3개 IP에 대해 `oci_krxauto` 키로 **SSH 읽기 전용 점검 승인**(지금 바로) → ② Oracle 계정 복구는 지원 채팅으로 병행 → ③ SSH가 되면 콘솔 복구를 기다리지 않고 M1~M2(서버 모드·터널·시험)를 VM에서 진행.

---

## 5. 운영자 결정 요청

1. **SSH 읽기 전용 점검 승인:** 3개 IP(`140.245.77.88`, `146.56.99.242`, `168.107.31.94`)에 `oci_krxauto` 키로 접속해 읽기 전용 확인만 수행 (설치·변경·재시작 없음). 승인 / 보류
2. **Oracle 계정 복구 시도:** 지원 채팅 병행 여부 (예 / 아니오)
3. **Oracle을 완전히 포기할 경우 선택(택1):**
   - A. 보유 상시 장비 사용 — 장비 종류·CPU/RAM·디스크 여유·OS·24시간 가동·업로드 회선 속도 알려 주세요
   - B. Alwaysdata Free 초소형 파일럿 — 영상 없이 소량 이미지만으로 동작 확인
   - C. PRD 원칙 완화(카드 등록 또는 월 $0~10 유료) — 어느 수준까지 허용 가능한지
4. 위 결정 전까지는 VM·클라우드 설정 변경, 결제, 이관은 하지 않습니다.

---

## 6. 확인한 공식 자료 (2026-12-18 조회)

- Oracle Always Free: https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm (A1 2 OCPU·12GB, Micro 1GB, 블록 200GB, 아웃바운드 10TB, 유휴 회수)
- Cloudflare Tunnels FAQ(사설 라우트 영상 제한 미적용): https://developers.cloudflare.com/cloudflare-one/faq/cloudflare-tunnels-faq/#large-file-and-streaming-traffic-through-tunnel
- Cloudflare Zero Trust Free(50 users): https://www.cloudflare.com/plans/zero-trust-services/
- Alwaysdata 요금(Free: 1GB SSD·256MB RAM·3일 백업): https://www.alwaysdata.com/en/pricing/
- Hugging Face Spaces 디스크(휘발성·Storage Buckets 별도): https://huggingface.co/docs/hub/spaces-storage
- Back4App Containers 요금(Free 0.25 CPU·256MB): https://www.back4app.com/pricing/container-as-a-service
- Render Persistent Disks(유료 서비스만)·Free 슬립: https://docs.render.com/disks , https://docs.render.com/faq
- Koyeb 요금(무료 플랜 없음, Pro $29/월부터): https://www.koyeb.com/pricing
- Northflank 요금(Sandbox 무료, 결제수단 필수): https://northflank.com/pricing
- Fly.io 요금(카드 필요, 월 $5 포함): https://fly.io/docs/about/pricing/
- Google Cloud Free Tier(e2-micro, 결제 계정·카드 필수, 30GB, 이그레스 1GB): https://cloud.google.com/free/docs/free-cloud-features
- Cloudflare R2 시작(R2 구독 필요): https://developers.cloudflare.com/r2/get-started/
- Red Hat Developer Sandbox(30일 체험): https://developers.redhat.com/developer-sandbox

---

## 7. Google Drive 활용 가능성 검토 (2026-12-19, 대안 A 관련)

**질문:** 대안 A(보유 상시 장비)에서 Google Drive를 이용할 수 있는가?

### 7-1. 결론
| 활용 방식 | 가능 여부 | 요약 |
|---|---|---|
| RefPod **앱 자체를 Google Drive에 올려 실행** | **불가** | Drive는 파일 저장소이고 서버(컴퓨트)가 아님. Node 프로세스·HTTP 포트·SQLite WAL·미디어 Range 서빙 불가 |
| Google **Apps Script**로 RefPod 대체 구현 | **부적합** | 6분 실행 제한·일일 쿼터, 상시 HTTP 서버 아님, Node/Express/SQLite 미지원, 64MiB 업로드·영상 스트리밍 부적합 |
| 대안 A 장비의 **암호화 오프사이트 백업 대상**으로 Drive 사용 | **가능·권장** | rclone(또는 Drive API)로 암호화된 일일 백업 업로드 → PRD의 "암호화 오프사이트 일일 백업(RPO 24h/RTO 4h)" 충족 |
| Drive를 **실시간 미디어 저장소**로 직접 사용 (Drive for desktop 동기화 폴더) | **비권장** | SQLite(WAL)와 동기화 충돌·손상 위험, Drive API 지연·레이트 리밋, Range 스트리밍 부적합. RefPod는 로컬 디스크에 저장하고 Drive는 백업만 |

### 7-2. 대안 A + Google Drive 백업 구성(권장)
1. **컴퓨트는 장비 A**: NAS·미니PC·라즈베리파이·여분 노트북에 Docker로 `refpod-server` 실행(로컬 디스크 볼륨).
2. **백업 생성(장비에서)**: 일 1회 SQLite 온라인 스냅샷(`VACUUM INTO` 또는 `.backup`) + 같은 시점 `media/` → ZIP → **암호화**(gpg 공개키 또는 age; 비밀번호는 채팅 금지, 장비/비밀번호 관리자에만 보관) → 체크섬 목록 생성.
3. **업로드**: 장비에 `rclone` 설치, Google Drive remote를 OAuth로 연결(토큰은 장비에만 저장) 후 `rclone copy`로 `RefPod/backups/`에 업로드. cron/작업 스케줄러로 매일 실행, 실패 시 알림.
4. **보존 정책**: 예) 일 7개 + 주 4개 + 월 3개. **무료 15GB**(Gmail·Photos와 공유)이므로 미디어가 12GB 한도에 가까우면 세대 수를 줄이거나 두 번째 무료 저장소를 병행.
5. **복원 리허설**: 격리 폴더에 내려받아 복호화 → 체크섬 확인 → 새 RefPod 볼륨으로 기동해 로그인·미디어 열람 확인(분기 1회).
6. **인증 주의**: 개인 Drive는 서비스 계정이 파일을 소유할 수 없어 OAuth 데스크톱 클라이언트 + rclone 방식이 현실적. Google Cloud 프로젝트에서 Drive API 사용 설정 필요(무료).
7. **참고(확인 필요)**: 2026-12-17 보도 기준, 2027-02-01부터 제3자 AI 도구의 Gmail/Drive/Workspace API 직접 호출을 공식 MCP/CLI로 제한하는 Google 정책 변경이 예고됨. rclone 같은 일반 백업 도구의 영향 여부는 M2 착수 시 공식 문서로 재확인 필요.

### 7-3. 다음에 필요한 것
- 대안 A로 진행할 경우: 장비 OS/CPU/RAM/디스크 여유/Docker 가능 여부/24시간 가동·정전 대책/업로드 회선 속도
- Drive 백업을 함께 쓸 경우: 백업용 Google 계정(용량 15GB 여유 확인), 암호화 방식(gpg 공개키 또는 age) 선택 — 비밀값은 채팅으로 보내지 않음
