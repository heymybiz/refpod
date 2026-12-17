'use strict';

const fs = require('fs');
const path = require('path');
const { generateSeedMedia } = require('../scripts/generate-seed-media');

const SEED_FILES = [
  'seed_tvcf.png',
  'seed_tvcf_c1.png',
  'seed_tvcf_c2.png',
  'seed_shotdeck.png',
  'seed_shotdeck_c1.png',
  'seed_shotdeck_c2.png',
  'seed_youtube.png',
  'seed_youtube_c1.png',
  'seed_youtube_c2.png',
];

const TVCF_REPORT = `# 비 오는 밤, 네온이 번지는 도심 — TVCF 레퍼런스 분석

- 제목: Neon Rain / 도심 야간 TVC
- 출처: TVCF (https://tvcf.co.kr/)
- 사양: 15초 TVC · 2.39:1 · 4K (추정)
- 컨셉: 네온 백라이트 · 젖은 노면 반사
- 분석일: 2026-12-17

## 컷 구조표

| # | TC | 내용 | 샷타입 |
|---|---|---|---|
| 1 | 00:00–00:03 | 비 내리는 밤, 네온 사인이 켜진 도심 스카이라인 진입 | 익스트림 와이드 / 로우 앵글 |
| 2 | 00:03–00:07 | 네온 불빛이 젖은 아스팔트에 길게 번지는 도로 인서트 | 디테일 인서트 / 로우 앵글 |
| 3 | 00:07–00:11 | 인물이 네온 골목을 걸어가는 미디엄 실루엣 (추정) | 미디엄 롱 / 트래킹 |
| 4 | 00:11–00:15 | 로고 엔드카드, 네온 반사 위로 타이포 페이드 인 (추정) | 스틸 / 엔드카드 |

## ① 라이팅
- 키 라이트는 화면 뒤쪽과 측면의 네온 사인에서 나오는 실용광(practical)이며, 피사체 전면은 딥 블루 앰비언트로 어둡게 남긴다.
- 마젠타·시안·앰버가 교차하는 다중 색온도 조명으로 색 분리를 만들고, 하이라이트는 클리핑 직전까지 끌어올린다.
- 지평선 부근에 보랏빛 헤이즈를 깔아 원경과 근경의 명도 차를 줄이고 공기감을 만든다. (추정)
- 재현 키워드: blue hour, neon practical backlight, deep blue ambient fill, volumetric haze

## ② 재질·텍스처
- 젖은 아스팔트의 거친 입자와 얇은 수막을 함께 살려, 반사가 거울처럼 선명하지 않고 수직으로 번지게 한다.
- 네온 사인은 유리관 특유의 약한 플리커와 번짐을 남기고, 빗줄기는 가는 스트릭으로 레이어링한다. (추정)
- 전체 화면에 고운 필름 그레인과 약한 할레이션을 얹어 디지털 렌더의 매끈함을 깬다.
- 재현 키워드: wet asphalt texture, thin water film, subtle film grain, soft halation

## ③ 구도·카메라
- 스카이라인은 낮은 수평선과 로우 앵글로 담아 도시를 웅장하게 만들고, 도로 인서트는 화면 하단 2/3를 반사면으로 사용한다.
- 24–35mm 광각에 가까운 원근감과 깊은 심도로 도심의 스케일을 강조한다. (추정)
- 수평 구도와 대칭에 가까운 프레이밍으로 네온 사인의 수직 리듬을 반복시킨다.
- 재현 키워드: low angle cityscape, low horizon line, wide 28mm perspective, symmetrical framing

## ④ VFX
- 젖은 노면 반사는 실제 촬영에 시뮬레이션 레이어를 더한 방식으로, 네온 색별로 반사 스트릭을 분리해 합성한다. (추정)
- 빗줄기·물튀김·헤이즈를 패스별로 나누어 심도에 따라 흐림과 밝기를 다르게 적용한다. (추정)
- 네온 글로우는 단순 블러가 아니라 색 번짐과 할레이션을 조합해 렌즈 플레어처럼 확산시킨다.
- 재현 키워드: neon reflection simulation, layered rain streaks, anamorphic glow, atmospheric haze pass

## ⑤ 컬러 그레이드
- 딥 네이비 섀도우를 베이스로 마젠타·시안·앰버 네온을 고채도 포인트로 배치한다.
- 블랙 레벨은 살짝 들어 올리고 블루 쪽으로 시프트해 밤의 공기를 부드럽게 만든다.
- 하이라이트 롤오프를 완만하게 만들어 네온 코어가 새하얗게 타지 않고 색을 유지하게 한다.
- 재현 키워드: deep navy shadows, magenta cyan amber neon palette, lifted blue blacks, soft highlight rolloff

## ⑥ 텍스트·CG
- 엔드카드 타이포는 가늘고 넓은 자간의 산세리프를 네온 반사 위에 낮은 불투명도로 얹는다. (추정)
- 로고 모션은 네온 플리커와 동기화된 짧은 페이드 인·아웃으로 절제한다. (추정)
- 자막은 최소화하고, 타이포 자체도 네온 사인처럼 약한 글로우를 갖게 처리한다. (추정)
- 재현 키워드: thin wide-tracked sans serif, subtle neon text glow, restrained logo fade, minimal typography

## 한 줄 총평
네온 백라이트 · 젖은 노면 반사 · 딥 네이비 대비를 핵심 자산 3개로 고정하면, 어떤 도심 야간 장면이든 동일한 TVC 무드로 재현할 수 있다.`;

const SHOTDECK_REPORT = `# 틸 & 오렌지, 창가의 실루엣 — ShotDeck 레퍼런스 분석

- 제목: Teal & Orange Window Study
- 출처: ShotDeck (https://shotdeck.com/)
- 사양: 장편 영화 스틸 · 2.39:1 · 아나모픽 (추정)
- 컨셉: 틸&오렌지 · 강한 보색 대비
- 분석일: 2026-12-17

## 컷 구조표

| # | TC | 내용 | 샷타입 |
|---|---|---|---|
| 1 | 00:00–00:04 | 틸 톤 실내, 창가 빛을 등진 인물 실루엣이 서 있는 와이드 | 와이드 / 아이 레벨 고정 |
| 2 | 00:04–00:08 | 창문 프레임과 오렌지 빛 번짐을 강조한 인서트 | 디테일 인서트 / 정적 |
| 3 | 00:08–00:12 | 창에서 바닥으로 떨어지는 빛줄기와 부유하는 먼지 | 미디엄 / 슬로우 팬 (추정) |
| 4 | 00:12–00:16 | 두 인물의 실루엣과 창문이 만드는 대각 구도 | 미디엄 롱 / 대칭 |

## ① 라이팅
- 창문 밖 따뜻한 오렌지 실용광이 유일한 키 라이트이며, 실내는 짙은 틸 앰비언트로 채워 명도 대비를 크게 만든다.
- 인물의 오른쪽 윤곽에만 얇은 림 라이트가 걸려 어두운 실루엣이 배경과 분리된다.
- 창문 주변의 할레이션과 바닥 반사를 통해 빛의 방향과 부피를 강조한다.
- 재현 키워드: warm practical window key, cool teal ambient fill, thin orange rim light, high contrast lighting

## ② 재질·텍스처
- 벽면은 매트한 틸 플라스터, 바닥은 약하게 반사되는 시멘트 질감으로 구분한다.
- 35mm 필름 그레인과 부드러운 하이라이트 번짐으로 아날로그 질감을 살린다.
- 공기 중 먼지 입자는 창빛 근처에서만 작은 보케로 보이게 제한한다.
- 재현 키워드: matte plaster wall, subtle reflective concrete floor, 35mm film grain, soft halation

## ③ 구도·카메라
- 창문을 화면 오른쪽 1/3 지점에 두고 인물을 왼쪽에 배치해 넓은 네거티브 스페이스를 만든다.
- 아이 레벨의 정적인 프레이밍과 2.39:1 레터박스로 고전 영화 스틸 같은 균형을 만든다.
- 40–50mm 화각으로 원근 왜곡을 줄이고 인물과 창문의 비례를 안정적으로 유지한다. (추정)
- 재현 키워드: rule of thirds window placement, negative space, static eye-level framing, 2.39:1 letterbox

## ④ VFX
- 합성 비중은 낮고, 창빛 볼륨과 먼지 입자만 미세하게 증강하는 절제된 방식이다. (추정)
- 창밖 풍경은 디테일을 죽인 밝은 오렌지 블룸으로 처리해 시선이 실루엣에 머물게 한다.
- 빛줄기는 볼류메트릭 레이어를 옅게 더해 대각선 방향을 명확히 한다. (추정)
- 재현 키워드: subtle volumetric light shaft, floating dust particles, bloomed window exterior, minimal compositing

## ⑤ 컬러 그레이드
- 섀도우 전체를 틸·피트 그린으로 시프트하고, 하이라이트는 오렌지·앰버로 통일해 보색 대비를 극대화한다.
- 피부톤이 없는 실루엣 구도라 컬러 예산을 배경과 빛에 집중할 수 있다.
- 채도는 하이라이트에만 높게 주고 섀도우는 낮게 눌러 고급스러운 대비를 만든다.
- 재현 키워드: teal and orange grade, teal shadow field, amber highlight rolloff, high contrast cinematic palette

## ⑥ 텍스트·CG
- 화면 내 텍스트·로고가 없는 클린 프레임으로, 타이틀은 후반 별도 레이어에서 동일한 오렌지 톤으로 얹는 것을 권장한다. (추정)
- 자막이 필요할 경우 창문 영역을 피해 왼쪽 어두운 여백에 얇은 산세리프로 배치한다. (추정)
- 재현 키워드: clean textless frame, thin sans serif title in negative space, warm white typography

## 한 줄 총평
따뜻한 창가 실용광 · 틸 섀도우 필드 · 얇은 오렌지 림 라이트를 프롬프트 상수로 고정하면 보색 대비가 살아 있는 영화적 실루엣을 안정적으로 재현할 수 있다.`;

const YOUTUBE_REPORT = `# 35mm 로우 앵글, 주제를 분리하는 얕은 심도 — YouTube 레퍼런스 분석

- 제목: Low Angle Product Study / 35mm
- 출처: YouTube (https://youtu.be/khcK6ZPtp9o)
- 사양: 디지털 광고 스타일 · 16:9 · 35mm 단렌즈 (추정)
- 컨셉: 35mm 얕은 심도 · 로우 앵글
- 분석일: 2026-12-17

## 컷 구조표

| # | TC | 내용 | 샷타입 |
|---|---|---|---|
| 1 | 00:00–00:04 | 포디움 위 제품을 아래에서 올려다보는 로우 앵글 히어로 컷 | 로우 앵글 / 미디엄 클로즈업 |
| 2 | 00:04–00:08 | 라벨과 유리 질감에 초점을 맞춘 클로즈업, 배경 보케 확대 | 클로즈업 / 얕은 심도 |
| 3 | 00:08–00:12 | 쿨톤 림 라이트가 강조된 측면 컷 | 미디엄 / 슬로우 푸시인 (추정) |
| 4 | 00:12–00:16 | 빛줄기와 포디움 전경 보케가 함께 보이는 와이드 | 와이드 / 로우 앵글 고정 |

## ① 라이팅
- 왼쪽 위 따뜻한 키 라이트가 제품 전면과 라벨을 비추고, 오른쪽 뒤 쿨톤 림 라이트가 유리 가장자리를 분리한다.
- 배경 스포트라이트는 제품 뒤에 부드러운 웜 글로우를 만들어 실루엣을 돋보이게 한다.
- 전경 보케와 측면 빛줄기로 조명의 방향성을 유지하면서 화면 깊이를 만든다.
- 재현 키워드: warm key light from upper left, cool cyan rim light, soft warm spotlight background, cinematic light rays

## ② 재질·텍스처
- 유리 병의 두꺼운 가장자리 하이라이트와 내부 액체의 부드러운 글로우를 함께 표현한다.
- 라벨은 무광 종이 질감으로 두고, 금속 캡에는 좁고 날카로운 스펙큘러 하이라이트를 넣는다.
- 35mm 필름 그레인과 완만한 할레이션으로 광고 CG 특유의 매끈함을 덜어낸다.
- 재현 키워드: thick glass edge highlights, glowing liquid core, matte paper label, brushed gold cap, fine film grain

## ③ 구도·카메라
- 카메라를 포디움 아래에 두고 위를 향하는 로우 앵글로 제품에 존재감을 부여한다.
- 35mm 단렌즈를 최대 개방에 가깝게 사용해 초점면은 라벨에만 맞추고 배경과 전경 보케를 크게 흐린다. (추정)
- 제품을 중앙에서 약간 벗어난 위치에 두고 빛줄기 방향으로 시선을 유도한다.
- 재현 키워드: 35mm low angle hero shot, shallow depth of field, subject isolation, foreground bokeh, centered product composition

## ④ VFX
- 유리 내부 액체 글로우와 라벨 반사는 CG 합성으로 정교하게 제어한 것으로 보인다. (추정)
- 배경 보케와 빛줄기는 실사 촬영에 소프트 합성 레이어를 더한 형태로, 과한 렌즈 플레어는 억제한다. (추정)
- 포디움 반사는 제품 색을 그대로 반사하되 흐림과 감쇠를 적용해 시선이 제품에 집중되게 한다.
- 재현 키워드: glowing liquid compositing, controlled lens flare, soft background bokeh, glossy podium reflection

## ⑤ 컬러 그레이드
- 웜 앰버 하이라이트와 쿨 틸·블루 섀도우의 대비를 축으로, 중간 톤은 중성에 가깝게 유지한다.
- 라벨의 크림·골드 톤이 웜 키 라이트와 연결되어 제품이 자연스럽게 중심이 된다.
- 블랙은 살짝 들어 올려 부드러운 필름 룩을 만들고, 채도는 배경보다 제품에 집중한다.
- 재현 키워드: warm amber highlights, cool teal blue shadows, creamy gold label palette, lifted filmic blacks

## ⑥ 텍스트·CG
- 라벨 타이포는 최소한의 선과 작은 레드 포인트로 절제되어 있어 제품 자체가 타이포처럼 읽힌다.
- 영상 내 자막·로고 모션은 없거나 매우 짧은 페이드로 처리하는 것이 어울린다. (추정)
- 엔드카드가 필요하면 제품의 웜 골드 톤을 이어받은 얇은 산세리프와 넓은 자간을 사용한다. (추정)
- 재현 키워드: minimal label typography, single red accent, restrained logo fade, warm gold end card typography

## 한 줄 총평
35mm 로우 앵글 · 얕은 심도 주제 분리 · 웜 키와 쿨 림의 대비를 프롬프트 상수로 두면 제품이 영화의 주인공처럼 보이는 광고 스틸을 재현할 수 있다.`;

function buildSeedRefs(nowMs) {
  const hour = 3600 * 1000;
  const ts = (offsetHours) => new Date(nowMs - offsetHours * hour).toISOString();
  return [
    {
      source: 'tvcf',
      url: 'https://tvcf.co.kr/',
      title: 'TVCF · 비 오는 밤, 네온이 번지는 도심',
      thumbnail: '/media/seed_tvcf.png',
      captures: [
        {
          id: 'seed_tvcf_c1',
          url: '/media/seed_tvcf_c1.png',
          type: 'image',
          name: 'TVCF_네온도심_컷01.png',
          addedAt: ts(1),
        },
        {
          id: 'seed_tvcf_c2',
          url: '/media/seed_tvcf_c2.png',
          type: 'image',
          name: 'TVCF_네온도심_컷02.png',
          addedAt: ts(1),
        },
      ],
      axes: ['vfx', 'color'],
      keywords: '네온 백라이트 · 젖은 노면 반사',
      why: '고급스러운 밤 도심 무드',
      prompt_directive:
        'blue hour, neon backlight, wet asphalt reflection, anamorphic lens flare, volumetric haze, cinematic commercial',
      report: TVCF_REPORT,
      memo: '기존 AInspire 레퍼런스 시트의 TVCF 예시를 레프팟 형식으로 확장한 시드 데이터예요. 상세 화면에서 캡처 전환·리포트·프롬프트를 바로 체험해 보세요.',
      tags: ['시드', '야간', '네온', 'TVC'],
      favorite: true,
      analysis_mode: 'seed',
      analysis_model: 'AInspire Sample',
      analyzed_at: ts(1),
      meta: {
        fetchStatus: 'ok',
        siteName: 'TVCF',
        description: 'TVCF 레퍼런스 시트 예시 (시드 데이터)',
        fetchedAt: ts(1),
      },
      created_at: ts(1),
      updated_at: ts(1),
    },
    {
      source: 'shotdeck',
      url: 'https://shotdeck.com/',
      title: 'ShotDeck · 틸 & 오렌지 영화적 대비',
      thumbnail: '/media/seed_shotdeck.png',
      captures: [
        {
          id: 'seed_shotdeck_c1',
          url: '/media/seed_shotdeck_c1.png',
          type: 'image',
          name: 'ShotDeck_틸오렌지_컷01.png',
          addedAt: ts(2),
        },
        {
          id: 'seed_shotdeck_c2',
          url: '/media/seed_shotdeck_c2.png',
          type: 'image',
          name: 'ShotDeck_틸오렌지_컷02.png',
          addedAt: ts(2),
        },
      ],
      axes: ['color', 'lighting'],
      keywords: '틸&오렌지 · 강한 보색 대비',
      why: '영화적 컬러 그레이드',
      prompt_directive:
        'teal & orange grade, high contrast cinematic, warm practical window key, cool teal ambient fill, silhouette rim light, 35mm film grain, anamorphic halation',
      report: SHOTDECK_REPORT,
      memo: '기존 AInspire 레퍼런스 시트의 ShotDeck 예시를 레프팟 형식으로 확장한 시드 데이터예요. 6축 필터에서 컬러 그레이드·라이팅을 확인해 보세요.',
      tags: ['시드', '컬러', '영화적', '보색'],
      favorite: false,
      analysis_mode: 'seed',
      analysis_model: 'AInspire Sample',
      analyzed_at: ts(2),
      meta: {
        fetchStatus: 'ok',
        siteName: 'ShotDeck',
        description: 'ShotDeck 레퍼런스 시트 예시 (시드 데이터)',
        fetchedAt: ts(2),
      },
      created_at: ts(2),
      updated_at: ts(2),
    },
    {
      source: 'youtube',
      url: 'https://youtu.be/khcK6ZPtp9o',
      title: 'YouTube · 35mm 로우 앵글 시네마틱 스터디',
      thumbnail: '/media/seed_youtube.png',
      captures: [
        {
          id: 'seed_youtube_c1',
          url: '/media/seed_youtube_c1.png',
          type: 'image',
          name: 'YouTube_35mm_컷01.png',
          addedAt: ts(3),
        },
        {
          id: 'seed_youtube_c2',
          url: '/media/seed_youtube_c2.png',
          type: 'image',
          name: 'YouTube_35mm_컷02.png',
          addedAt: ts(3),
        },
      ],
      axes: ['camera'],
      keywords: '35mm 얕은 심도 · 로우 앵글',
      why: '주제 분리·몰입감',
      prompt_directive:
        '35mm shallow depth of field, low angle, subject isolation, cinematic bokeh, warm key light, cool rim light, anamorphic lens flare',
      report: YOUTUBE_REPORT,
      memo: '기존 AInspire 레퍼런스 시트의 YouTube 예시예요. 상세 화면에서 임베드 플레이어와 썸네일 자동 추출을 확인해 보세요.',
      tags: ['시드', '카메라', '35mm', '로우앵글'],
      favorite: false,
      analysis_mode: 'seed',
      analysis_model: 'AInspire Sample',
      analyzed_at: ts(3),
      meta: {
        fetchStatus: 'ok',
        siteName: 'YouTube',
        author: 'AInspire Sample',
        videoId: 'khcK6ZPtp9o',
        embedUrl: 'https://www.youtube.com/embed/khcK6ZPtp9o',
        watchUrl: 'https://www.youtube.com/watch?v=khcK6ZPtp9o',
        thumbnailRemote: 'https://i.ytimg.com/vi/khcK6ZPtp9o/hqdefault.jpg',
        fetchedAt: ts(3),
      },
      created_at: ts(3),
      updated_at: ts(3),
    },
  ];
}

function seedIfNeeded(db, mediaDir) {
  if (db.getMeta('seeded') === '1') return { seeded: false, count: 0 };
  if (db.countRefs() > 0) {
    db.setMeta('seeded', '1');
    return { seeded: false, count: 0 };
  }
  const missing = SEED_FILES.some((f) => !fs.existsSync(path.join(mediaDir, f)));
  if (missing) generateSeedMedia(mediaDir);
  const refs = buildSeedRefs(Date.now());
  for (const ref of refs) db.createRef(ref);
  db.setMeta('seeded', '1');
  return { seeded: true, count: refs.length };
}

module.exports = { seedIfNeeded, SEED_FILES };
