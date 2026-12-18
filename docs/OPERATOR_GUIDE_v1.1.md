# RefPod 운영자 확인·승인 가이드 (PRD v1.1 · 1~6번)

- 작성일: 2026-12-18 (KST)
- 대상: RefPod 운영자(계정 소유자)
- 관련 문서: `docs/PRD_REPLY_v1.1.md` (개발팀 첫 회신)
- 목적: M1 착수 전에 운영자가 확인·결정해야 할 6가지를 순서대로 진행하고, 아래 **회신 템플릿**으로 결과를 전달
- 예상 소요: **총 45~60분** (①은 SSH 점검을 승인하면 개발팀이 대신 확인 가능)

## 시작 전 원칙 (꼭 지켜 주세요)

1. **새로 돈이 나가는 것은 아무것도 하지 않습니다.** 카드 등록, Blaze/PAYG 전환, 유료 플랜·도메인·메일·백업 구매, 유료 리소스 생성 금지.
2. **기존 서비스·VM을 바꾸지 않습니다.** VM 재시작·방화벽 변경·패키지 설치·기존 컨테이너 중지 금지(이번 단계에서는 확인만).
3. **비밀값은 채팅으로 보내지 않습니다.** 비밀번호, SSH 개인키, OAuth Client Secret, Object Storage 고객 키(Secret)는 전달하지 말고 비밀번호 관리자에 보관만 해 주세요. (Client ID·버킷 이름·네임스페이스 같은 비밀 아닌 값만 회신)
4. **애매하면 멈추고 질문합니다.** "이거 유료인가?" 싶으면 클릭하지 말고 회신에 적어 주세요.
5. 이 단계에서는 **터널 생성, WARP 설치, 버킷에 파일 업로드, 초대 메일 발송, 데이터 이관**은 하지 않습니다. (M1~M3에서 개발팀과 함께 진행)

---

## ① Oracle Cloud VM 확인 (약 10분)

**목적:** RefPod를 올릴 기존 VM이 실제로 있고, Always Free 범위 안이며, 여유 자원이 있는지 확인.

### 방법 A — 운영자가 콘솔에서 직접 확인 (권장)

1. https://cloud.oracle.com 접속 → 운영자 계정으로 로그인
2. **홈 리전 확인:** 왼쪽 위 메뉴(≡) → **Governance & Administration → Tenancy details** → **Home region** 기록
   - 예: `South Korea Central (Seoul)` / `South Korea North (Chuncheon)` / `Japan East (Tokyo)` 등
   - ※ 홈 리전이 **South Korea North (Chuncheon)** 이면 A1(ARM) 인스턴스는 이 리전에서 생성 불가 → 회신에 꼭 표시
3. **인스턴스 목록:** 왼쪽 위 메뉴 → **Compute → Instances** (또는 https://cloud.oracle.com/compute/instances)
   - Compartment를 `(root)`로 바꿔 전체 확인
   - 각 인스턴스의 **Name / Shape / Availability domain / State / Public IP / OS** 확인
   - `known_hosts`의 IP 3개(`140.245.77.88`, `146.56.99.242`, `168.107.31.94`) 중 어느 인스턴스인지 Public IP로 대조
   - **Always Free 여부:** Shape가 `VM.Standard.A1.Flex` 또는 `VM.Standard.E2.1.Micro`이고 Always Free 한도 내이면 대상. 인스턴스 목록/상세에 Always Free 표시·배지가 있으면 그대로 기록, 없으면 Shape와 아래 볼륨 합계로 판단해 회신
4. **사양 확인:** 대상 인스턴스 클릭 → 상세 화면에서
   - Shape, **OCPU 수**, **Memory(GB)**, Availability domain, Image(OS), State
   - **Metrics** 탭: CPU 사용률 그래프 확인(메모리 그래프는 모니터링 에이전트 미설치 시 비어 있을 수 있음 → SSH 값으로 보완)
5. **디스크 확인:** 왼쪽 메뉴 → **Storage → Block Volumes** 및 **Boot Volumes**
   - 대상 VM에 연결된 부트 볼륨 크기(예: 50GB), 추가 블록 볼륨 크기·연결 여부
   - **전체 볼륨 합계**(Always Free 한도 200GB 중 사용량)와 남은 용량 기록
   - ※ 볼륨을 늘리거나 새로 만들지 말 것(무료 한도 초과 시 과금 위험)
6. **트래픽 확인(대략):** 왼쪽 메뉴 → **Billing & Cost Management → Cost Analysis** (또는 Usage)
   - 이번 달 비용이 0원인지, 아웃바운드 전송량이 보이면 기록(정확한 값이 안 보이면 "확인 불가"로 적어 주세요)
7. **Docker·cloudflared 설치 여부(콘솔에서는 확인 어려움):** 방법 B의 SSH 점검으로 확인

### 방법 B — SSH 읽기 전용 점검을 개발팀에 승인 (더 빠르고 정확)

- 회신에 **"SSH 읽기 전용 점검 승인: 대상 IP ○○, 사용자명 ○○, 키 `oci_krxauto` 사용"** 이라고 적어 주시면 개발팀이 아래 **읽기 전용 명령만** 실행해 확인합니다. (아무것도 설치·변경·재시작하지 않음)
- 직접 실행하시려면 (Oracle Linux 기본 사용자 `opc`, Ubuntu는 `ubuntu`):

```bash
ssh -i ~/.ssh/oci_krxauto opc@<대상 IP>

# 접속 후 읽기 전용 확인
hostname; uname -m; nproc; free -h; df -h; lsblk
cat /etc/os-release | head -3
uptime
docker --version 2>/dev/null || echo "docker 없음"
systemctl is-active docker 2>/dev/null || true
sudo ss -tlnp | head -20
docker ps -a 2>/dev/null | head -10
curl -s -H "Authorization: Bearer Oracle" http://169.254.169.254/opc/v2/instance/ | head -c 1500
```

- 마지막 명령은 인스턴스 메타데이터(Shape·리전·가용 도메인·표시 이름 등)를 읽는 것으로, VM 밖으로 나가지 않습니다.

### 기록할 것 (회신용)

- 홈 리전 / Always Free 표시 유무
- 대상 VM: 이름, Shape, OCPU, RAM(GB), 아키텍처(`x86_64`/`aarch64`), OS, 상태, 가용 도메인, Public IP
- 부트 볼륨 크기 / 추가 볼륨 크기 / 전체 사용량 / 남은 Always Free 블록 용량
- 이번 달 비용(0원 여부), 아웃바운드 사용량(보이면)
- Docker 설치 여부, cloudflared 설치 여부

---

## ② VM 공유·재시작 여부 확인 (약 2분)

**목적:** 기존 VM이 다른 프로젝트와 공유 중인지 확인. RefPod를 올리면 CPU·RAM·디스크를 함께 쓰고, 설정에 따라 재시작이 필요할 수 있음.

1. ①에서 찾은 대상 VM이 **무슨 용도인지** 확인 (예: `krx…` 프로젝트용인지, 개인 실험용인지)
2. 현재 VM에서 돌고 있는 서비스가 있는지 확인 (방법 B의 `docker ps -a`, `sudo ss -tlnp` 결과로 확인 가능)
3. **RefPod를 이 VM에 올려도 되는지**, **재시작해도 되는 시간대**(예: 주말, 평일 밤)를 결정
4. 공유 VM이면: 여유 RAM·디스크가 충분한지 ① 결과로 판단 → 부족하면 "RefPod 전용 VM/볼륨 필요"로 표시

### 기록할 것

- VM 용도 / 다른 프로젝트 공유 여부
- RefPod 탑재 가능 여부 / 재시작 가능 시간대
- (공유 시) 현재 RAM·디스크 여유에 대한 운영자 판단

---

## ③ Cloudflare 계정·Zero Trust·WARP 승인 (약 5분)

**목적:** RefPod 접속에 쓸 Cloudflare Zero Trust Free(무료, 50명) 사설 라우트와, 초대 단말의 WARP 설치를 승인.

> 참고: **사설 라우트는 도메인이 필요 없습니다.** 초대받은 사람은 PC/휴대폰에 **Cloudflare One Client(WARP)** 를 한 번 설치·등록한 뒤 브라우저로 `http://<VM 사설 IP>:4310` 에 접속하는 방식입니다. (WARP 없는 브라우저 전용 접속은 공개 호스트명의 영상·대용량 제한 때문에 이번 범위에서 보류)

1. https://dash.cloudflare.com 로그인 → 계정이 있는지, 플랜이 **Free**인지 확인 (계정 홈 또는 도메인 목록)
2. **Zero Trust(Cloudflare One) 조직 확인/가입:**
   - 대시보드 왼쪽 메뉴에서 **Zero Trust** 또는 **Cloudflare One** 클릭
   - 아직 조직이 없으면 무료 플랜(50 users 이하)으로 조직 생성(팀 이름 예: `refpod-<임의>`)
   - ⚠️ **결제수단(카드) 입력을 요구하면 거기서 멈추고 회신에 "카드 요구됨"이라고 적어 주세요.** 카드 등록은 이번 범위 밖입니다.
   - 조직이 이미 있으면 그대로 사용(다른 용도와 섞여도 무방한지 확인)
3. **기존 도메인 확인(선택):** 대시보드 → Websites에 도메인이 있으면 이름만 기록 (사설 라우트에는 안 써도 됨, 구매 금지)
4. **WARP 설치 승인 결정:**
   - 운영자 본인 + 초대 대상(최대 5명) 단말에 **Cloudflare One Client** 설치·조직 등록을 승인하는지 결정
   - 등록 시 기본 로그인 방식은 이메일로 오는 **일회용 코드(OTP, Cloudflare가 무료 발송)** → 초대 대상이 이메일을 받을 수 있어야 함
   - 아직 설치하지 말고, 승인 여부만 회신 (M2에서 함께 진행)
5. **터널·사설 라우트 생성은 하지 않습니다.** (M2에서 개발팀이 함께 구성)

### 기록할 것

- Cloudflare 계정 보유 여부 / 플랜(Free 등)
- Zero Trust(Cloudflare One) 조직: 있음/없음/생성 완료(팀 이름)
- 가입 중 카드 요구 여부
- WARP 설치 승인 여부 / 대상 인원(운영자 포함 몇 명, 동시 2명 파일럿)
- 보유 도메인(있으면 이름만)

---

## ④ 백업 저장소 확인 (약 10분)

**목적:** VM 밖에 암호화 백업을 둘 무료 공간 확보. VM이 회수·손상돼도 복구할 수 있어야 함.

### 4-1. Oracle Object Storage (Always Free 20GB, 홈 리전) — 1순위

1. 왼쪽 메뉴 → **Storage → Buckets** (Object Storage)
   - **Object Storage namespace** 이름 확인 (버킷 목록 화면 상단 또는 Tenancy details)
   - 현재 사용 중인 버킷과 용량 확인 (Always Free 총 20GB 중 남은 용량)
2. **버킷 생성(승인 후 진행, 지금은 확인만 권장):**
   - **Create Bucket** → 이름 `refpod-backup` → Storage tier: **Standard** → Visibility: **Private** → Versioning: 꺼둠 → 암호화: Oracle 관리형 기본값 그대로 → Create
   - ※ Archive/Cold 등 다른 티어·추가 버킷 생성 금지. 버킷은 홈 리전에만 생성(다른 리전은 유료)
   - ※ 아직 아무 파일도 업로드하지 마세요 (M2에서 암호화 백업 스크립트가 올림)
3. **S3 호환 접속용 고객 키(Customer Secret Key):**
   - 왼쪽 메뉴 → **Identity & Security → Domains → (기본 도메인) → Users → 운영자 사용자 클릭 → Customer secret keys → Generate secret key**
   - 이름 예: `refpod-backup`
   - **키(Secret)는 생성 직후 한 번만 보입니다.** 비밀번호 관리자에 저장하고 **채팅으로는 보내지 마세요.** 회신에는 "고객 키 생성함"만 적으면 됨
   - (M2에서 이 키를 VM의 환경 파일에만 넣고, 로그·백업에는 남기지 않음)

### 4-2. 추가 무료 저장소 (선택)

- Cloudflare R2: 무료 10GB/월(Class A 100만, Class B 1,000만, 이그레스 무료)이지만 **활성화에 결제수단을 요구할 수 있음** → 카드 요구 시 **하지 말 것**
- 이미 보유 중인 다른 무료 저장소가 있으면 이름·무료 용량만 알려 주세요 (예: 기존 R2/B2 버킷, 기타)
- 추가 저장소가 없어도 Oracle Object Storage 20GB로 파일럿은 가능(대신 미디어 운용 상한 12GB, ⑤에서 결정)

### 기록할 것

- Object Storage namespace / 기존 버킷·사용량
- `refpod-backup` 버킷 생성 여부 (했으면 버킷 이름·리전)
- 고객 키 생성 여부 (비밀값은 전달 금지)
- 추가 무료 저장소 유무

---

## ⑤ 정책 결정 3가지 (약 5분)

아래 권장안을 그대로 쓰셔도 되고, 바꾸실 항목만 표시해 주세요.

### 5-1. 앱 요청 전체 업로드 상한 — **권장 64MiB**

- 한 번의 업로드 요청(여러 파일 + 요청 오버헤드 포함) 총합 상한입니다. 파일 1개 기준 실질 최대 약 **63MiB**.
- 현재 앱은 파일당 400MB까지 허용하지만, 파일럿 무료 환경(특히 백업 20GB·1GB RAM 가능성)에서는 64MiB를 제안합니다. 초과 시 **전송 전에 안내**하고 선택 화면에 한도를 표시합니다.
- 큰 영상(64MiB 초과)은 이번 파일럿에서 업로드 불가(필요하면 M1 이후 무료 범위 분할 업로드를 별도 검토).
- 선택: ☐ 64MiB 수용(권장) / ☐ 32MiB로 낮춤 / ☐ 다른 값: ____ MiB (사유: )

### 5-2. 미디어 운용 상한 — **권장 12GB (10GB 경고)**

- 백업 저장소가 20GB뿐이라, 30일 백업을 유지하려면 미디어가 약 12GB를 넘지 않는 것이 안전합니다(10GB에서 경고, 12GB에서 신규 대용량 업로드 제한, 기존 자료는 삭제하지 않음).
- VM 디스크는 여유가 있어도 **백업 용량이 실질 상한**입니다.
- 선택: ☐ 12GB 수용(권장) / ☐ 8GB로 낮춤 / ☐ 추가 무료 저장소 확보함(용량: GB)

### 5-3. 사설 라우트 접속 방식(HTTPS) — **권장 A**

- **A. `http://<VM 사설IP>:4310` 수용 (권장):** 단말~Cloudflare~VM 구간은 WARP/터널로 암호화되지만, 브라우저 주소창에 자물쇠(HTTPS)는 표시되지 않음. 설정이 가장 단순.
- **B. 내부 CA로 HTTPS 적용:** 무료로 자체 인증서를 만들어 초대 단말 5대에 신뢰 등록 → 자물쇠 표시. 단말마다 인증서 설치 필요.
- (공개 호스트명 + Access 방식은 Cloudflare Free 약관상 영상·대용량 파일 제공 제한이 있어 권장하지 않음)
- 선택: ☐ A 수용(권장) / ☐ B 내부 CA 방식 / ☐ 기타 의견:

---

## ⑥ M1 착수 승인·초대 명단·Google OIDC 준비 (약 15분)

### 6-1. M1 착수 승인

- ①~⑤가 끝나면 **"M1 착수 승인"** 한 줄을 회신해 주세요. 승인 후 개발팀이 로컬 Docker에서 서버 모드·로그인·보관함 격리·미디어 인증 구현을 시작합니다. (VM·터널은 M2에서)

### 6-2. 초대 대상 이메일 (최대 5명, 파일럿 동시 2명)

- 지금은 **목록만** 알려 주세요. **초대 메일은 발송하지 않습니다**(운영자가 링크를 직접 전달하는 방식).
- 이메일 5개 이내 + 각자 Google 계정 사용 가능 여부(또는 사용할 이메일)

### 6-3. Google OIDC 클라이언트 준비 (무료, 카드 불필요)

앱 로그인용 Google OAuth 클라이언트입니다. `openid`, `email`, `profile` 권한만 사용하므로 Google 심사·앱 게시가 필요 없고, Testing 상태여도 7일 토큰 만료 예외가 적용됩니다.

1. https://console.cloud.google.com 로그인 → 상단 프로젝트 선택 → **New Project** → 이름 `refpod-auth` → Create
   - ⚠️ 결제 계정 연결(Billing)은 **하지 않습니다**
2. 왼쪽 메뉴 → **APIs & Services → OAuth consent screen** (새 UI에서는 **Google Auth Platform → Audience/브랜딩**)
   - User type: **External** → Create
   - App name: `RefPod`, User support email: 운영자 이메일, Developer contact: 운영자 이메일 → Save
   - **Scopes:** `openid`, `email`, `profile` 만 추가 (다른 민감 권한 추가 금지)
   - **Test users:** 운영자 이메일 + 초대 대상 이메일(최대 5명) 추가
   - (Publishing status는 **Testing** 그대로 두면 됨)
3. 왼쪽 메뉴 → **APIs & Services → Credentials → Create credentials → OAuth client ID**
   - Application type: **Web application**
   - Name: `RefPod Web`
   - **Authorized redirect URIs:** 아래 2개 추가
     - `http://127.0.0.1:4310/api/auth/google/callback` (로컬 시험용)
     - `http://<VM 사설IP>:4310/api/auth/google/callback` (①에서 사설 IP를 알게 되면 입력. 모르면 나중에 추가해도 됨)
   - Create → **Client ID**와 **Client secret** 표시됨
     - Client ID는 회신에 적어도 되지만, **Client secret은 채팅에 쓰지 말고** 비밀번호 관리자에 저장
     - (M2에서 서버 환경 파일에 직접 넣는 방법을 안내)
4. 아직 로그인 테스트는 하지 않습니다(서버 모드 구현 후).

### 기록할 것

- M1 착수 승인 여부
- 초대 이메일 목록(≤5)
- Google Cloud 프로젝트 생성·동의 화면 설정·OAuth 클라이언트 생성 여부, Client ID(비밀 아님), Client secret 보관 여부("보관함"만 표시)

---

## 회신 템플릿 (복사해서 채워 보내 주세요)

```text
[1] Oracle VM
- 홈 리전:
- Always Free 표시: 있음 / 없음 / 모름
- 대상 VM: 이름( ), Shape( ), OCPU( ), RAM( )GB, 아키텍처( ), OS( ), 상태( ), AD( ), Public IP( )
- 볼륨: 부트( )GB / 추가( )GB / 합계 사용( )GB / Always Free 200GB 중 남은( )GB
- 이번 달 비용 0원 여부: / 아웃바운드 사용량:
- Docker 설치: 있음 / 없음 / 모름, cloudflared: 있음 / 없음 / 모름
- SSH 읽기 전용 점검: 승인함(IP: , 사용자명: , 키: oci_krxauto) / 직접 확인함 / 보류

[2] VM 공유
- VM 용도: / 다른 프로젝트 공유: 예 / 아니오 / 모름
- RefPod 탑재 가능: 예 / 아니오 / 조정 필요
- 재시작 가능 시간대:

[3] Cloudflare
- 계정 보유: 예 / 아니오, 플랜: Free / 기타( )
- Zero Trust(Cloudflare One) 조직: 있음 / 없음 / 생성 완료(팀 이름: )
- 가입 중 카드 요구: 없음 / 있음(중단함)
- WARP 설치 승인: 승인 / 보류, 대상 인원: 운영자 포함( )명
- 보유 도메인: 없음 / 있음( )

[4] 백업 저장소
- Object Storage namespace: / 기존 버킷·사용량:
- refpod-backup 버킷 생성: 완료 / 승인만 함 / 보류
- 고객 키(Customer secret key) 생성: 완료(비밀값은 별도 보관) / 미생성
- 추가 무료 저장소: 없음 / 있음(종류: , 무료 용량: )

[5] 정책 결정
- 업로드 상한: 64MiB 수용 / 32MiB / 기타( MiB)
- 미디어 운용 상한: 12GB 수용 / 8GB / 추가 저장소 확보( GB)
- 접속 방식: A(http 사설IP, 권장) / B(내부 CA HTTPS) / 기타( )

[6] M1
- M1 착수 승인: 승인 / 보류
- 초대 이메일(≤5):
  1)
  2)
  3)
  4)
  5)
- Google OIDC: 프로젝트 생성( ) / 동의 화면·테스트 사용자( ) / OAuth 클라이언트( ), Client ID: ( ), Client secret 보관: 완료
```

## 막혔을 때

- 콘솔에 "Always Free" 표시가 안 보이거나 Shape가 다르면: 화면에 보이는 **Shape·OCPU·RAM·볼륨 합계·홈 리전**을 그대로 적어 주세요. 개발팀이 무료 범위인지 판단합니다.
- Zero Trust 가입이 카드를 요구하면: **진행 중단** 후 "카드 요구됨" 회신 → 대안(기존 무료 자원 재검토)을 함께 찾습니다.
- VM SSH 접속이 안 되면: 콘솔의 **Cloud Shell**(인스턴스 상세 → More actions → Cloud Shell 또는 콘솔 상단 Cloud Shell 아이콘)에서 같은 읽기 전용 명령을 실행할 수 있습니다.
- 오브젝트 스토리지 버킷 생성이 막히면: namespace·오류 메시지를 그대로 회신해 주세요.
