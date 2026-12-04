/**
 * 「看圖」題目要用的圖：**程式畫出來的** 240×240 PNG，白底、3 個黑色實心圓。
 *
 * ## 為什麼不把圖檔放進 repo
 *
 * 一張 840 bytes 的圖片丟進 git，沒有人看得出它長什麼樣、改了也不知道改了什麼；
 * 而且要看圖題真的在測「看不看得懂」，圖的內容必須跟評分對得上（3 個圓 → 答案
 * 3）。所以這裡用 30 行把圖畫出來，畫幾個圓由 {@link VISION_IMAGE_COUNT} 決定，
 * 題目與圖片就不可能各說各話。
 *
 * ## 為什麼是自己組 PNG
 *
 * 不裝影像處理套件（sharp／canvas 這種都是原生模組）。PNG 容器只有四個區塊，
 * 內容是 zlib 壓縮的原始像素 —— `fflate` 已經在相依裡（市集打包在用），拿它壓，
 * CRC 自己算 16 行。整張圖在載入時算一次，之後就是固定的 base64 字串。
 *
 * @module
 */

import { zlibSync } from "fflate";

/** 這張圖裡有幾個黑色圓形（題目與評分都以此為準）。 */
export const VISION_IMAGE_COUNT = 3;

/** 圖片的 MIME；送給端點的是 `data:image/png;base64,…`。 */
export const VISION_IMAGE_MIME = "image/png";

/** 邊長（像素）：夠大讓小模型看得出來，又小到 base64 只有 1 KB 左右。 */
const SIZE = 240;

/** 圓的半徑：24 像素在 240 見方的圖上很明顯，不會被誤認成雜點。 */
const RADIUS = 24;

/**
 * 三個圓的圓心：上面兩個、下面一個。
 *
 * 刻意**不對稱**（不是正三角形）：對稱的圖會讓「數錯」變成「看錯排列」，
 * 不對稱的圖只要數對就是真的看到三個點。
 */
const CENTERS: readonly (readonly [number, number])[] = [
  [60, 60],
  [180, 60],
  [120, 180],
];

/** PNG 的 CRC32（IEEE）；`fflate` 只做壓縮，CRC 要自己來。 */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let value = i;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[i] = value >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** 一個 PNG 區塊：長度（4）＋型別（4）＋內容＋CRC（4）。 */
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const body = out.subarray(4, 8 + data.length);
  view.setUint32(8 + data.length, crc32(body));
  return out;
}

/** 像素是不是黑色實心圓（圓外一律白色，沒有抗鋸齒 —— 讓「看到幾個」沒有模糊空間）。 */
function isBlack(x: number, y: number): boolean {
  for (const [cx, cy] of CENTERS.slice(0, VISION_IMAGE_COUNT)) {
    const dx = x - cx;
    const dy = y - cy;
    if (dx * dx + dy * dy <= RADIUS * RADIUS) return true;
  }
  return false;
}

/**
 * 畫出 PNG 位元組。
 *
 * 8-bit RGB、無交錯、每條掃描線前加一個 filter byte（0＝不過濾）。這樣內容是
 * 「每列 1 + 240×3 bytes」，zlib 壓起來很小，解碼端（端點）也不需要特別處理。
 */
function buildPng(): Uint8Array {
  const raw = new Uint8Array(SIZE * (1 + SIZE * 3));
  let offset = 0;
  for (let y = 0; y < SIZE; y += 1) {
    raw[offset] = 0;
    offset += 1;
    for (let x = 0; x < SIZE; x += 1) {
      const value = isBlack(x, y) ? 0 : 255;
      raw[offset] = value;
      raw[offset + 1] = value;
      raw[offset + 2] = value;
      offset += 3;
    }
  }

  const header = new Uint8Array(13);
  const headerView = new DataView(header.buffer);
  headerView.setUint32(0, SIZE);
  headerView.setUint32(4, SIZE);
  header[8] = 8; // bit depth
  header[9] = 2; // colour type：truecolour（RGB）
  header[10] = 0; // compression
  header[11] = 0; // filter
  header[12] = 0; // interlace

  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", zlibSync(raw, { level: 9 })),
    chunk("IEND", new Uint8Array(0)),
  ];
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const png = new Uint8Array(total);
  let cursor = 0;
  for (const part of parts) {
    png.set(part, cursor);
    cursor += part.length;
  }
  return png;
}

let cached: Uint8Array | null = null;

/** 圖片的原始位元組（第一次用到才算，之後共用）。 */
export function visionImageBytes(): Uint8Array {
  if (!cached) cached = buildPng();
  return cached;
}

let cachedBase64: string | null = null;

/** 圖片的 base64（不含 `data:` 前綴）。 */
export function visionImageBase64(): string {
  if (!cachedBase64) cachedBase64 = Buffer.from(visionImageBytes()).toString("base64");
  return cachedBase64;
}

/** 送進 `image_url.url` 的 data URL。 */
export function visionImageDataUrl(): string {
  return `data:${VISION_IMAGE_MIME};base64,${visionImageBase64()}`;
}
