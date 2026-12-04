/**
 * 看圖題用的測試圖：**內容必須跟題目的答案一致**。
 *
 * 這張圖是程式畫的（沒有圖檔），所以「畫出來的東西跟以為的一樣」只能靠這個測試
 * 釘住：解 PNG、數黑色像素、數出幾個獨立的黑色區塊 —— 3 個，就是題目要模型數的 3。
 */

import { describe, expect, test } from "bun:test";
import { unzlibSync } from "fflate";
import {
  VISION_IMAGE_COUNT,
  VISION_IMAGE_MIME,
  visionImageBase64,
  visionImageBytes,
  visionImageDataUrl,
} from "./ai-vision-image";

const SIZE = 240;

/** 把 PNG 的 IDAT 還原成「每列 filter byte ＋ RGB」的原始位元組。 */
function decodeRgb(png: Uint8Array): Uint8Array {
  let offset = 8;
  const idat: Uint8Array[] = [];
  while (offset < png.length) {
    const length = new DataView(png.buffer, png.byteOffset).getUint32(offset);
    const type = String.fromCharCode(...png.subarray(offset + 4, offset + 8));
    if (type === "IDAT") idat.push(png.subarray(offset + 8, offset + 8 + length));
    offset += 12 + length;
  }
  const merged = new Uint8Array(idat.reduce((sum, part) => sum + part.length, 0));
  let cursor = 0;
  for (const part of idat) {
    merged.set(part, cursor);
    cursor += part.length;
  }
  return unzlibSync(merged);
}

/** 一個像素是不是黑的（三通道都 0）。 */
function isBlack(raw: Uint8Array, x: number, y: number): boolean {
  const base = y * (1 + SIZE * 3) + 1 + x * 3;
  return raw[base] === 0 && raw[base + 1] === 0 && raw[base + 2] === 0;
}

describe("看圖題的圖片", () => {
  test("是合法的 PNG，而且尺寸是 240×240、8-bit RGB", () => {
    const png = visionImageBytes();
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    // IHDR：長度 13、型別 IHDR、寬高各 4 bytes。
    expect(String.fromCharCode(...png.subarray(12, 16))).toBe("IHDR");
    const view = new DataView(png.buffer, png.byteOffset);
    expect(view.getUint32(16)).toBe(SIZE);
    expect(view.getUint32(20)).toBe(SIZE);
    expect(png[24]).toBe(8); // bit depth
    expect(png[25]).toBe(2); // truecolour
  });

  test("圖上有 3 個獨立的黑色區塊（模型要數的就是這個 3）", () => {
    const raw = decodeRgb(visionImageBytes());
    expect(raw.length).toBe(SIZE * (1 + SIZE * 3));

    const seen = new Uint8Array(SIZE * SIZE);
    let blobs = 0;
    for (let y = 0; y < SIZE; y += 1) {
      for (let x = 0; x < SIZE; x += 1) {
        const index = y * SIZE + x;
        if (seen[index] || !isBlack(raw, x, y)) continue;
        blobs += 1;
        // 洪水填充：把相連的黑色像素吃完。
        const stack = [[x, y]];
        seen[index] = 1;
        while (stack.length) {
          const [cx, cy] = stack.pop() as [number, number];
          for (const [dx, dy] of [
            [1, 0],
            [-1, 0],
            [0, 1],
            [0, -1],
          ]) {
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < 0 || ny < 0 || nx >= SIZE || ny >= SIZE) continue;
            const target = ny * SIZE + nx;
            if (seen[target] || !isBlack(raw, nx, ny)) continue;
            seen[target] = 1;
            stack.push([nx, ny]);
          }
        }
      }
    }
    expect(blobs).toBe(VISION_IMAGE_COUNT);
  });

  test("base64 與 data URL 對得上，而且小到可以塞進一個請求", () => {
    const base64 = visionImageBase64();
    expect(Buffer.from(base64, "base64")).toEqual(Buffer.from(visionImageBytes()));
    expect(visionImageDataUrl()).toBe(`data:${VISION_IMAGE_MIME};base64,${base64}`);
    expect(visionImageDataUrl().length).toBeLessThan(4_096);
  });
});
