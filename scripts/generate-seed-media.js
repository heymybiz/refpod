'use strict';

/**
 * RefPod 시드 데이터용 감각적인 썸네일/캡처 이미지를 외부 라이브러리 없이 PNG로 생성한다.
 * 사용법: node scripts/generate-seed-media.js [출력폴더]
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const W = 1024;
const H = 576;

/* ---------------------------------- PNG ---------------------------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/* -------------------------------- Helpers -------------------------------- */

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const clamp255 = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (e0, e1, x) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};
const gauss = (x, y, cx, cy, rx, ry) => {
  const dx = (x - cx) / rx;
  const dy = (y - cy) / ry;
  return Math.exp(-(dx * dx + dy * dy));
};
const gauss1 = (d, r) => Math.exp(-(d / r) * (d / r));

function hash2(x, y, seed) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967295;
}

function addColor(px, r, g, b, a) {
  px[0] += r * a;
  px[1] += g * a;
  px[2] += b * a;
}

function vignette(x, y, strength = 0.42) {
  const nx = (x - W / 2) / (W / 2);
  const ny = (y - H / 2) / (H / 2);
  const d = Math.sqrt(nx * nx * 0.82 + ny * ny);
  return 1 - strength * smooth(0.45, 1.25, d);
}

function grain(x, y, seed, amount = 9) {
  return (hash2(x, y, seed) - 0.5) * amount;
}

function makeRenderer(fn) {
  return () => {
    const rgba = Buffer.alloc(W * H * 4);
    const px = [0, 0, 0];
    let i = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        px[0] = 0;
        px[1] = 0;
        px[2] = 0;
        fn(x, y, px);
        rgba[i++] = clamp255(px[0]);
        rgba[i++] = clamp255(px[1]);
        rgba[i++] = clamp255(px[2]);
        rgba[i++] = 255;
      }
    }
    return encodePng(W, H, rgba);
  };
}

/* ------------------------------ 1. TVCF neon ------------------------------ */

function buildSkyline(seed, hz) {
  const top = new Float32Array(W);
  const shade = new Float32Array(W);
  const edge = new Float32Array(W);
  let x = -10;
  let s = seed;
  while (x < W) {
    s = (Math.imul(s, 1664525) + 1013904223) | 0;
    const r1 = ((s >>> 8) & 0xffff) / 65535;
    const r2 = (((s >>> 4) & 0xfff) / 4095 + (((s >>> 16) & 0xff) / 255)) / 2;
    const bw = 42 + Math.floor(r1 * 72);
    const bh = 72 + Math.floor(r2 * 190);
    const topY = hz - bh;
    const tint = r1;
    for (let xx = Math.max(0, x); xx < Math.min(W, x + bw); xx++) {
      top[xx] = topY;
      shade[xx] = tint;
      edge[xx] = xx === x || xx === x + bw - 1 ? 1 : 0;
    }
    x += bw + Math.floor(r1 * 7);
  }
  return { top, shade };
}

const TVCF_SIGNS = [
  [
    { cx: W * 0.13, cy: H * 0.24, w: 13, h: 150, c: [255, 46, 178], glow: 92 },
    { cx: W * 0.235, cy: H * 0.335, w: 126, h: 8, c: [54, 224, 255], glow: 82 },
    { cx: W * 0.38, cy: H * 0.19, w: 9, h: 92, c: [255, 190, 74], glow: 70 },
    { cx: W * 0.735, cy: H * 0.25, w: 17, h: 166, c: [255, 54, 186], glow: 104 },
    { cx: W * 0.845, cy: H * 0.39, w: 92, h: 7, c: [255, 176, 72], glow: 74 },
    { cx: W * 0.585, cy: H * 0.425, w: 78, h: 6, c: [120, 128, 255], glow: 64 },
  ],
  [
    { cx: W * 0.1, cy: H * 0.3, w: 20, h: 190, c: [58, 228, 255], glow: 110 },
    { cx: W * 0.22, cy: H * 0.18, w: 110, h: 9, c: [255, 64, 188], glow: 92 },
    { cx: W * 0.64, cy: H * 0.22, w: 22, h: 200, c: [255, 72, 168], glow: 118 },
    { cx: W * 0.79, cy: H * 0.34, w: 112, h: 8, c: [255, 196, 86], glow: 86 },
    { cx: W * 0.47, cy: H * 0.405, w: 70, h: 6, c: [96, 214, 255], glow: 66 },
  ],
  [
    { cx: W * 0.17, cy: H * 0.22, w: 15, h: 160, c: [255, 80, 196], glow: 96 },
    { cx: W * 0.3, cy: H * 0.4, w: 120, h: 8, c: [255, 184, 78], glow: 80 },
    { cx: W * 0.69, cy: H * 0.2, w: 16, h: 150, c: [64, 226, 255], glow: 104 },
    { cx: W * 0.8, cy: H * 0.32, w: 100, h: 7, c: [255, 58, 180], glow: 84 },
    { cx: W * 0.56, cy: H * 0.43, w: 64, h: 5, c: [154, 120, 255], glow: 62 },
  ],
];

function makeTvcf(variant) {
  const hz = H * 0.585;
  const signs = TVCF_SIGNS[variant % TVCF_SIGNS.length];
  const skyline = buildSkyline(17 + variant * 31, hz);
  const bokeh = [];
  for (let i = 0; i < 22; i++) {
    const r = hash2(i, variant + 3, 77);
    bokeh.push({
      x: W * (0.04 + 0.92 * hash2(i, 11, variant + 5)),
      y: hz - 10 - r * 125,
      r: 5 + hash2(i, 21, variant + 9) * 18,
      c: i % 3 === 0 ? [255, 190, 96] : i % 3 === 1 ? [255, 76, 190] : [76, 218, 255],
      a: 0.1 + 0.2 * hash2(i, 31, variant),
    });
  }

  return makeRenderer((x, y, px) => {
    const X = x / W;
    const Y = y / H;
    let r;
    let g;
    let b;

    if (y < hz) {
      const t = Y / 0.585;
      r = mix(7, 27, Math.pow(t, 1.6));
      g = mix(9, 16, Math.pow(t, 1.4));
      b = mix(28, 66, Math.pow(t, 1.15));

      // 도시 스카이라인
      const topY = skyline.top[x];
      if (topY && y > topY) {
        const s = skyline.shade[x];
        r = 8 + s * 8;
        g = 9 + s * 6;
        b = 22 + s * 14;
        // 창문 불빛
        const wx = Math.floor(x / 9);
        const wy = Math.floor((y - topY) / 11);
        if ((x % 9 > 2 && x % 9 < 6) && (y - topY) % 11 > 3 && (y - topY) % 11 < 8) {
          const lit = hash2(wx, wy, 7 + variant);
          if (lit > 0.87) {
            const warm = hash2(wx, wy, 19) > 0.35;
            const fade = 0.42 + 0.32 * hash2(wx, wy, 29);
            r = r * (1 - fade) + (warm ? 230 : 140) * fade;
            g = g * (1 - fade) + (warm ? 158 : 196) * fade;
            b = b * (1 - fade) + (warm ? 72 : 232) * fade;
          }
        }
        // 건물 상단 안개
        const haze = smooth(topY, topY + 46, y);
        r = mix(r, 38, 0.14 * haze);
        g = mix(g, 22, 0.14 * haze);
        b = mix(b, 78, 0.14 * haze);
      }

      // 지평선 근처 보랏빛 안개
      const haze = gauss1(hz - y, 80) * 0.42;
      addColor(px, 0, 0, 0, 0);
      px[0] = r;
      px[1] = g;
      px[2] = b;
      addColor(px, 96, 44, 180, haze);
    } else {
      const depth = (y - hz) / (H - hz);
      r = mix(10, 3, depth);
      g = mix(12, 4, depth);
      b = mix(30, 13, depth);
      px[0] = r;
      px[1] = g;
      px[2] = b;
      // 젖은 노면의 수직 네온 반사
      for (let i = 0; i < signs.length; i++) {
        const s = signs[i];
        const width = Math.max(18, s.w * 1.5) + depth * 46;
        const dx = (x - s.cx) / width;
        const refl =
          Math.exp(-dx * dx) *
          Math.exp(-depth * 2.7) *
          (0.52 + 0.24 * Math.sin(y * 0.21 + i * 1.7 + variant) + 0.12 * Math.sin(x * 0.09 + y * 0.05));
        if (refl > 0.004) addColor(px, s.c[0], s.c[1], s.c[2], refl * 0.82);
      }
      // 노면의 잔물결 하이라이트
      const ripple = Math.pow(Math.max(0, Math.sin(x * 0.021 + Math.sin(y * 0.06 + variant) * 2.4 + variant * 1.7)), 18) * 0.05 * (1 - depth);
      addColor(px, 150, 180, 255, ripple);
    }

    // 네온 사인 (코어 + 글로우)
    for (let i = 0; i < signs.length; i++) {
      const s = signs[i];
      const dx = Math.abs(x - s.cx) - s.w / 2;
      const dy = Math.abs(y - s.cy) - s.h / 2;
      if (dx < 0 && dy < 0) {
        const flicker = 0.82 + 0.18 * Math.sin(x * 0.05 + y * 0.035 + i * 1.3);
        px[0] = clamp255(s.c[0] + 36 * flicker);
        px[1] = clamp255(s.c[1] + 128 * flicker);
        px[2] = clamp255(s.c[2] + 92 * flicker);
      } else {
        const ddx = dx > 0 ? dx : 0;
        const ddy = dy > 0 ? dy : 0;
        const d = Math.sqrt(ddx * ddx + ddy * ddy);
        const glow = Math.exp(-(d / s.glow) * (d / s.glow));
        if (glow > 0.004) addColor(px, s.c[0], s.c[1], s.c[2], glow * 0.55);
        const halo = Math.exp(-(d / (s.glow * 2.6)) * (d / (s.glow * 2.6)));
        if (halo > 0.004) addColor(px, s.c[0], s.c[1], s.c[2], halo * 0.12);
      }
    }

    // 보케
    for (let i = 0; i < bokeh.length; i++) {
      const bk = bokeh[i];
      const d = Math.sqrt((x - bk.x) * (x - bk.x) + (y - bk.y) * (y - bk.y));
      if (d < bk.r) {
        const a = Math.pow(1 - d / bk.r, 2.2) * bk.a;
        addColor(px, bk.c[0], bk.c[1], bk.c[2], a);
      }
    }

    // 지평선 라인
    const line = gauss1(y - hz, 3.5) * 0.45;
    addColor(px, 150, 90, 255, line);
    addColor(px, 255, 70, 190, gauss1(y - hz, 26) * 0.08);

    // 비 그레인 + 비네트
    const v = vignette(x, y, 0.46);
    const gr = grain(x, y, 11 + variant, 10);
    px[0] = px[0] * v + gr;
    px[1] = px[1] * v + gr;
    px[2] = px[2] * v + gr;
  });
}

/* --------------------------- 2. ShotDeck teal/orange --------------------------- */

function insideFigure(x, y, f) {
  const dx = x - f.cx;
  const dy = y - f.top;
  const h = f.height;
  if (dy < 0 || dy > h) return false;
  // 머리
  const headY = 0.09 * h;
  const hx = dx / (0.066 * h);
  const hy = (dy - headY) / (0.086 * h);
  if (hx * hx + hy * hy <= 1) return true;
  // 목
  if (dy > 0.15 * h && dy < 0.225 * h && Math.abs(dx) < 0.036 * h) return true;
  // 어깨 ~ 코트
  if (dy >= 0.205 * h && dy <= 0.66 * h) {
    let half;
    if (dy < 0.27 * h) {
      const t = (dy - 0.205 * h) / (0.065 * h);
      half = mix(0.04 * h, 0.148 * h, smooth(0, 1, t));
    } else if (dy < 0.5 * h) {
      half = mix(0.148 * h, 0.104 * h, (dy - 0.27 * h) / (0.23 * h));
    } else {
      half = mix(0.104 * h, 0.124 * h, smooth(0, 1, (dy - 0.5 * h) / (0.16 * h)));
    }
    if (Math.abs(dx) <= half) return true;
  }
  // 다리
  if (dy > 0.64 * h) {
    const legTop = 0.64 * h;
    const t = (dy - legTop) / (h - legTop);
    const legHalf = mix(0.05 * h, 0.04 * h, t);
    const spread = mix(0.058 * h, 0.052 * h, t);
    if (Math.abs(Math.abs(dx) - spread) <= legHalf) return true;
  }
  return false;
}

function makeShotDeck(variant) {
  const letter = 30;
  const floorY = H * 0.735;
  const windows = {
    0: { x0: W * 0.63, x1: W * 0.87, y0: H * 0.17, y1: H * 0.6, cols: 2, rows: 2 },
    1: { x0: W * 0.52, x1: W * 0.93, y0: H * 0.08, y1: H * 0.64, cols: 2, rows: 2 },
    2: { x0: W * 0.66, x1: W * 0.86, y0: H * 0.2, y1: H * 0.58, cols: 2, rows: 2 },
  }[variant % 3];
  const figures = {
    0: [{ cx: W * 0.365, top: H * 0.2, height: H * 0.67 }],
    1: [{ cx: W * 0.39, top: H * 0.055, height: H * 1.02 }],
    2: [
      { cx: W * 0.27, top: H * 0.25, height: H * 0.62 },
      { cx: W * 0.52, top: H * 0.31, height: H * 0.56 },
    ],
  }[variant % 3];

  const winCx = (windows.x0 + windows.x1) / 2;
  const dust = [];
  for (let i = 0; i < 16; i++) {
    dust.push({
      x: winCx - 40 - hash2(i, 3, variant + 2) * 300,
      y: H * (0.25 + 0.42 * hash2(i, 7, variant + 4)),
      r: 1.4 + hash2(i, 13, variant) * 3.2,
      a: 0.12 + hash2(i, 17, variant) * 0.24,
    });
  }

  return makeRenderer((x, y, px) => {
    const X = x / W;
    const Y = y / H;
    // 실내 기본 톤 (틸)
    let r = mix(5, 13, Y);
    let g = mix(24, 53, Y);
    let b = mix(34, 58, Y);
    // 왼쪽 벽의 차가운 하이라이트
    const wall = gauss(x, y, W * 0.08, H * 0.36, W * 0.28, H * 0.5) * 0.22;
    px[0] = r;
    px[1] = g;
    px[2] = b;
    addColor(px, 36, 150, 160, wall);

    // 바닥
    if (y > floorY) {
      const t = (y - floorY) / (H - floorY);
      px[0] = mix(8, 4, t);
      px[1] = mix(35, 17, t);
      px[2] = mix(42, 22, t);
      // 창 반사
      const refl = gauss(x, y, winCx, floorY + 40 + t * 30, (windows.x1 - windows.x0) * 0.65, 55) * 0.32;
      addColor(px, 255, 150, 62, refl);
    }

    // 창문 (따뜻한 오렌지)
    if (x >= windows.x0 && x <= windows.x1 && y >= windows.y0 && y <= windows.y1) {
      const u = (x - windows.x0) / (windows.x1 - windows.x0);
      const v = (y - windows.y0) / (windows.y1 - windows.y0);
      const core = 0.82 + 0.18 * gauss(u, v, 0.45, 0.4, 0.7, 0.7);
      let wr = 255 * core;
      let wg = mix(168, 228, 0.5 + 0.5 * gauss(u, v, 0.42, 0.42, 0.6, 0.6)) * core;
      let wb = mix(72, 142, gauss(u, v, 0.35, 0.38, 0.5, 0.5)) * core;
      // 창살
      const colBar = Math.abs((u * windows.cols) % 1);
      const rowBar = Math.abs((v * windows.rows) % 1);
      const bar = colBar < 0.045 || colBar > 0.955 || rowBar < 0.05 || rowBar > 0.95;
      if (bar) {
        wr *= 0.12;
        wg *= 0.15;
        wb *= 0.16;
      }
      px[0] = wr;
      px[1] = wg;
      px[2] = wb;
    } else {
      // 창문 헤일레이션
      const dx = x < windows.x0 ? windows.x0 - x : x > windows.x1 ? x - windows.x1 : 0;
      const dy = y < windows.y0 ? windows.y0 - y : y > windows.y1 ? y - windows.y1 : 0;
      const d = Math.sqrt(dx * dx + dy * dy);
      const halo = Math.exp(-(d / 88) * (d / 88));
      addColor(px, 255, 148, 56, halo * 0.46);
      const haloWide = Math.exp(-(d / 240) * (d / 240));
      addColor(px, 255, 118, 40, haloWide * 0.13);
    }

    // 창에서 쏟아지는 빛줄기
    if (y > windows.y0 + 30 && y < floorY + 80) {
      const beamCx = winCx - (y - windows.y0) * 0.72;
      const beamW = 80 + (y - windows.y0) * 0.32;
      const dxb = (x - beamCx) / beamW;
      const beam =
        Math.exp(-dxb * dxb) *
        smooth(windows.y0 + 10, windows.y0 + 120, y) *
        (1 - smooth(floorY - 20, floorY + 80, y));
      addColor(px, 255, 158, 72, beam * 0.17);
    }

    // 먼지 입자
    for (let i = 0; i < dust.length; i++) {
      const d = dust[i];
      const dd = Math.sqrt((x - d.x) * (x - d.x) + (y - d.y) * (y - d.y));
      if (dd < d.r * 3) addColor(px, 255, 205, 140, Math.exp(-(dd / d.r) * (dd / d.r)) * d.a);
    }

    // 실루엣 + 오렌지 림라이트
    let sil = false;
    let rim = false;
    let rimSoft = false;
    for (let i = 0; i < figures.length; i++) {
      const f = figures[i];
      if (insideFigure(x, y, f)) sil = true;
      if (insideFigure(x + 1.6, y, f) && !insideFigure(x + 4.2, y, f)) rim = true;
      if (insideFigure(x + 5, y, f) && !insideFigure(x + 9, y, f)) rimSoft = true;
    }
    if (sil) {
      const coat = gauss(x, y, W * 0.36, H * 0.5, W * 0.2, H * 0.4);
      px[0] = 4 + coat * 3;
      px[1] = 12 + coat * 5;
      px[2] = 17 + coat * 7;
    }
    if (rim) addColor(px, 255, 168, 78, 0.95);
    else if (rimSoft) addColor(px, 255, 142, 60, 0.38);

    // 틸 그림자 그레이딩
    const shadowSide = smooth(0.55, 0.05, X) * 0.1;
    addColor(px, 0, 130, 150, shadowSide);

    // 레터박스
    if (y < letter || y > H - letter) {
      px[0] = 3;
      px[1] = 5;
      px[2] = 7;
    }

    // 그레인 + 비네트
    const v = vignette(x, y, 0.4);
    const gr = grain(x, y, 41 + variant, 8);
    px[0] = px[0] * v + gr;
    px[1] = px[1] * v + gr;
    px[2] = px[2] * v + gr;
  });
}

/* -------------------------- 3. YouTube 35mm product -------------------------- */

function roundedBoxSdf(x, y, cx, cy, hw, hh, radius) {
  const dx = Math.abs(x - cx) - (hw - radius);
  const dy = Math.abs(y - cy) - (hh - radius);
  const ax = dx > 0 ? dx : 0;
  const ay = dy > 0 ? dy : 0;
  return Math.sqrt(ax * ax + ay * ay) + Math.min(Math.max(dx, dy), 0) - radius;
}

function makeBottle(variant) {
  if (variant === 0) return { cx: W * 0.5, baseY: H * 0.755, bw: W * 0.17, bh: H * 0.57, key: 1.0, cool: 0.72 };
  if (variant === 1) return { cx: W * 0.565, baseY: H * 0.83, bw: W * 0.3, bh: H * 0.82, key: 1.15, cool: 0.65 };
  return { cx: W * 0.43, baseY: H * 0.77, bw: W * 0.19, bh: H * 0.6, key: 0.72, cool: 1.15 };
}

function bottleSample(x, y, p) {
  const { cx, baseY, bw, bh } = p;
  const hw = bw / 2;
  const bodyTop = baseY - bh * 0.8;
  const bodyH = bh * 0.8;
  const bodyCy = bodyTop + bodyH / 2;

  // 캡 (메탈 골드)
  const capH = bh * 0.17;
  const capCy = baseY - bh + capH / 2;
  const capSdf = roundedBoxSdf(x, y, cx, capCy, bw * 0.19, capH / 2, bw * 0.035);
  if (capSdf <= 0) {
    const u = clamp01((x - (cx - bw * 0.19)) / (bw * 0.38));
    const shine = gauss(u, 0.5, 0.3, 0.5, 0.18, 1.2) * 0.9 + gauss(u, 0.5, 0.72, 0.5, 0.1, 1.2) * 0.35;
    const v = clamp01((y - (capCy - capH / 2)) / capH);
    const base = 0.55 + 0.25 * Math.sin(v * Math.PI);
    return {
      inside: true,
      r: (148 + 92 * shine) * base + 20,
      g: (112 + 80 * shine) * base + 10,
      b: (62 + 44 * shine) * base,
    };
  }

  // 넥
  const neckTop = capCy + capH / 2 - 2;
  const neckSdf = roundedBoxSdf(x, y, cx, (neckTop + bodyTop + bh * 0.07) / 2, bw * 0.085, (bodyTop + bh * 0.07 - neckTop) / 2, bw * 0.02);
  if (neckSdf <= 0) {
    const u = clamp01((x - (cx - bw * 0.085)) / (bw * 0.17));
    const shine = gauss(u, 0.5, 0.28, 0.5, 0.16, 1.2);
    return { inside: true, r: 62 + 120 * shine, g: 88 + 118 * shine, b: 96 + 112 * shine };
  }

  // 바디 (글래스)
  const bodySdf = roundedBoxSdf(x, y, cx, bodyCy, hw, bodyH / 2, bw * 0.12);
  if (bodySdf <= 0) {
    const u = clamp01((x - (cx - hw)) / bw);
    const v = clamp01((y - bodyTop) / bodyH);
    // 어깨 하이라이트 (위쪽이 밝게)
    const shoulder = 1 - smooth(0.0, 0.24, v) * 0.45;
    const edge = smooth(0.0, 0.1, u) * (1 - smooth(0.9, 1.0, u));
    // 좌측 키 라이트 + 우측 쿨 림
    const key = gauss(u, 0.5, 0.2, 0.5, 0.09, 1.4) * 1.05 + gauss(u, 0.5, 0.34, 0.5, 0.035, 1.5) * 0.55;
    const cool = gauss(u, 0.5, 0.87, 0.5, 0.08, 1.4) * 0.95;
    const core = 0.32 + 0.3 * gauss(u, 0.5, 0.55, 0.5, 0.32, 0.9);
    let r = (22 + 168 * key * p.key + 24 * cool * p.cool) * (0.55 + 0.45 * shoulder);
    let g = (54 + 118 * key * p.key + 112 * cool * p.cool) * (0.55 + 0.45 * shoulder);
    let b = (64 + 58 * key * p.key + 198 * cool * p.cool) * (0.55 + 0.45 * shoulder);
    // 내부 액체 글로우
    const liquid = gauss(u, v, 0.5, 0.62, 0.38, 0.36) * 0.55;
    r += 152 * liquid * (0.7 + 0.3 * p.key);
    g += 86 * liquid;
    b += 36 * liquid;
    // 유리 두께 하이라이트
    const innerEdge = Math.max(0, 1 - Math.abs(u - 0.07) / 0.018) * 0.35 + Math.max(0, 1 - Math.abs(u - 0.94) / 0.015) * 0.3;
    r += innerEdge * 190;
    g += innerEdge * 205;
    b += innerEdge * 230;

    // 라벨 밴드
    if (v > 0.4 && v < 0.7 && u > 0.08 && u < 0.92) {
      const lu = (u - 0.08) / 0.84;
      const lv = (v - 0.4) / 0.3;
      const paper = 0.82 + 0.12 * gauss(lu, lv, 0.3, 0.4, 0.5, 0.6);
      let lr = 232 * paper + 18 * (1 - lu);
      let lg = 212 * paper + 12 * (1 - lu);
      let lb = 178 * paper;
      // 라벨 위 얇은 라인과 작은 포인트
      if (lv < 0.08 || lv > 0.92) {
        lr *= 0.45;
        lg *= 0.38;
        lb *= 0.32;
      }
      const line1 = lv > 0.3 && lv < 0.36 && lu > 0.22 && lu < 0.78;
      const line2 = lv > 0.44 && lv < 0.47 && lu > 0.34 && lu < 0.66;
      const dot = lu > 0.72 && lu < 0.8 && lv > 0.66 && lv < 0.78;
      if (line1) {
        lr *= 0.22;
        lg *= 0.2;
        lb *= 0.22;
      }
      if (line2) {
        lr *= 0.5;
        lg *= 0.46;
        lb *= 0.44;
      }
      if (dot) {
        lr = 168;
        lg = 42;
        lb = 54;
      }
      r = lr;
      g = lg;
      b = lb;
    }
    const a = smooth(0, 0.06, edge);
    return { inside: true, r: r * a + 10 * (1 - a), g: g * a + 12 * (1 - a), b: b * a + 22 * (1 - a) };
  }
  return { inside: false, r: 0, g: 0, b: 0 };
}

function makeYoutube(variant) {
  const p = makeBottle(variant);
  const floorY = p.baseY;
  const podiumRx = variant === 1 ? W * 0.72 : W * 0.47;
  const podiumRy = variant === 1 ? H * 0.18 : H * 0.115;
  const podiumCx = p.cx;
  const bokeh = [];
  for (let i = 0; i < 18; i++) {
    bokeh.push({
      x: W * (0.05 + 0.9 * hash2(i, 7, variant + 13)),
      y: H * (0.08 + 0.58 * hash2(i, 17, variant + 3)),
      r: 14 + hash2(i, 27, variant) * 42,
      c: i % 4 === 0 ? [255, 190, 96] : i % 4 === 1 ? [120, 170, 255] : i % 4 === 2 ? [255, 120, 130] : [130, 235, 220],
      a: 0.05 + hash2(i, 37, variant) * 0.1,
    });
  }

  return makeRenderer((x, y, px) => {
    const X = x / W;
    const Y = y / H;
    // 스튜디오 배경
    let r = mix(28, 12, Y);
    let g = mix(20, 15, Y);
    let b = mix(42, 44, Y);
    px[0] = r;
    px[1] = g;
    px[2] = b;

    // 웜 스포트라이트
    const spot = gauss(x, y, W * 0.46, H * 0.4, W * 0.36, H * 0.46);
    addColor(px, 255, 150, 58, spot * 0.5 * p.key);
    const hot = gauss(x, y, W * 0.47, H * 0.34, W * 0.16, H * 0.24);
    addColor(px, 255, 196, 118, hot * 0.36 * p.key);
    // 쿨 필
    const cool = gauss(x, y, W * 0.86, H * 0.45, W * 0.32, H * 0.55);
    addColor(px, 42, 128, 220, cool * 0.36 * p.cool);

    // 대각선 빛줄기
    const ray1 = Math.pow(Math.max(0, Math.sin((x * 0.55 + y) * 0.014 + 1.3)), 14) * gauss(x, y, W * 0.4, H * 0.32, W * 0.45, H * 0.4);
    addColor(px, 255, 200, 130, ray1 * 0.16 * p.key);
    const ray2 = Math.pow(Math.max(0, Math.sin((x * 0.35 + y) * 0.02 + 2.6)), 18) * gauss(x, y, W * 0.5, H * 0.4, W * 0.4, H * 0.4);
    addColor(px, 180, 190, 255, ray2 * 0.12 * p.cool);

    // 보케
    for (let i = 0; i < bokeh.length; i++) {
      const bk = bokeh[i];
      const d = Math.sqrt((x - bk.x) * (x - bk.x) + (y - bk.y) * (y - bk.y));
      if (d < bk.r * 1.8) {
        const disc = d < bk.r ? Math.pow(1 - (d / bk.r) * (d / bk.r), 1.4) : 0;
        const soft = Math.exp(-(d / (bk.r * 0.9)) * (d / (bk.r * 0.9))) * 0.25;
        addColor(px, bk.c[0], bk.c[1], bk.c[2], (disc + soft) * bk.a);
      }
    }

    // 포디움 상판 (타원)
    const pdx = (x - podiumCx) / podiumRx;
    const pdy = (y - (floorY - 4)) / podiumRy;
    const podD = pdx * pdx + pdy * pdy;
    if (podD <= 1) {
      const topT = clamp01((y - (floorY - 4 - podiumRy)) / (podiumRy * 2));
      const side = 0.72 + 0.28 * topT;
      let pr = 34 * side;
      let pg = 30 * side;
      let pb = 46 * side;
      // 상판 하이라이트
      const sheen = gauss(pdx, pdy, -0.25, -0.35, 0.5, 0.45) * 0.65;
      pr += 118 * sheen * p.key;
      pg += 92 * sheen * p.key;
      pb += 66 * sheen * p.key;
      // 쿨 림
      const rim = gauss(pdx, pdy, 0.72, 0.05, 0.22, 0.5) * 0.5;
      pr += 40 * rim * p.cool;
      pg += 110 * rim * p.cool;
      pb += 190 * rim * p.cool;
      // 테두리
      const edge = smooth(0.92, 1.0, podD) * 0.65;
      pr += 130 * edge;
      pg += 118 * edge;
      pb += 165 * edge;
      px[0] = pr;
      px[1] = pg;
      px[2] = pb;

      // 제품 반사
      const mirrorY = 2 * (floorY - 6) - y;
      if (mirrorY < floorY && pdy < 0.28) {
        const refl = bottleSample(x, mirrorY, p);
        if (refl.inside) {
          const fade = clamp01(1 - (y - (floorY - 6)) / (podiumRy * 0.55)) * 0.3;
          px[0] = mix(px[0], refl.r, fade);
          px[1] = mix(px[1], refl.g, fade);
          px[2] = mix(px[2], refl.b, fade);
        }
      }
    } else if (y > floorY + podiumRy * 0.6) {
      // 포디움 아래 그림자
      const sh = gauss(x, y, podiumCx, floorY + podiumRy * 0.9, podiumRx * 0.85, podiumRy * 0.8);
      px[0] *= 1 - sh * 0.55;
      px[1] *= 1 - sh * 0.55;
      px[2] *= 1 - sh * 0.55;
    }

    // 제품
    const bottle = bottleSample(x, y, p);
    if (bottle.inside) {
      px[0] = bottle.r;
      px[1] = bottle.g;
      px[2] = bottle.b;
    } else {
      // 제품 주변 소프트 글로우
      const gx = (x - p.cx) / (p.bw * 1.05);
      const gy = (y - (p.baseY - p.bh * 0.5)) / (p.bh * 0.68);
      const halo = Math.exp(-(gx * gx + gy * gy) * 1.4) * 0.13;
      addColor(px, 255, 176, 104, halo * p.key);
    }

    // 상단 웜 플레어
    addColor(px, 255, 150, 76, gauss(x, y, W * 0.12, H * 0.05, W * 0.22, H * 0.18) * 0.18);

    // 그레인 + 비네트
    const v = vignette(x, y, 0.46);
    const gr = grain(x, y, 73 + variant, 10);
    px[0] = px[0] * v + gr;
    px[1] = px[1] * v + gr;
    px[2] = px[2] * v + gr;
  });
}

/* --------------------------------- Export --------------------------------- */

function generateSeedMedia(mediaDir) {
  fs.mkdirSync(mediaDir, { recursive: true });
  const jobs = [
    ['seed_tvcf.png', makeTvcf(0)],
    ['seed_tvcf_c1.png', makeTvcf(1)],
    ['seed_tvcf_c2.png', makeTvcf(2)],
    ['seed_shotdeck.png', makeShotDeck(0)],
    ['seed_shotdeck_c1.png', makeShotDeck(1)],
    ['seed_shotdeck_c2.png', makeShotDeck(2)],
    ['seed_youtube.png', makeYoutube(0)],
    ['seed_youtube_c1.png', makeYoutube(1)],
    ['seed_youtube_c2.png', makeYoutube(2)],
  ];
  const written = [];
  for (const [name, render] of jobs) {
    const filePath = path.join(mediaDir, name);
    const buf = render();
    fs.writeFileSync(filePath, buf);
    written.push({ name, bytes: buf.length });
  }
  return written;
}

if (require.main === module) {
  const outDir = process.argv[2]
    ? path.resolve(process.argv[2])
    : path.join(__dirname, '..', 'data', 'media');
  const started = Date.now();
  const written = generateSeedMedia(outDir);
  console.log(`[RefPod] 시드 미디어 ${written.length}개 생성 완료 (${Date.now() - started}ms)`);
  for (const f of written) console.log(` - ${f.name} (${(f.bytes / 1024).toFixed(0)} KB)`);
}

module.exports = { generateSeedMedia };
