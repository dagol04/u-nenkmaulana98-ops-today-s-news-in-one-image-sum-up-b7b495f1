// THE WORLD TODAY — Sunday 6 December 2026, in one image.
// A newspaper-style front page summing up the world news of Sunday
// 6 December 2026 (UTC). Pure Node stdlib: own framebuffer, own 5x7
// bitmap font, own PNG encoder. No network, no clock, no randomness:
// every run writes byte-identical output.
//
// Stories are real, reported on 6 December 2026 (UTC), each naming its
// source on the page:
//   LEAD  F-16 friendly-fire probe ......... CNN / Wall Street Journal
//   1     Fort Hood execution .............. NBC News
//   2     Ukraine hits Redkino plant ....... The Kyiv Independent
//   3     Gaza braces for new storm ........ TRT World
//   4     Fujian tunnel fire, 26 dead ...... CCTV / China Daily
//   5     CIA chief on Iran and Cuba ....... TASS
//   6     New York march for chef Liang .... Al Jazeera

import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";
import * as crypto from "node:crypto";

const W = 1024;
const H = 1024;
const OUT = "/output/entry.png";

// ------------------------------------------------------------------
// Framebuffer (RGB, row-major)
// ------------------------------------------------------------------
const fb = new Uint8Array(W * H * 3);

type RGB = [number, number, number];

const PAPER: RGB = [247, 242, 230];
const INK: RGB = [22, 22, 20];
const RED: RGB = [163, 22, 33];
const BLUE: RGB = [31, 58, 95];
const GREY: RGB = [110, 106, 96];
const LIGHT: RGB = [232, 226, 210];
const WHITE: RGB = [252, 250, 244];

function px(x: number, y: number, c: RGB): void {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 3;
  fb[i] = c[0];
  fb[i + 1] = c[1];
  fb[i + 2] = c[2];
}

function fillRect(x: number, y: number, w: number, h: number, c: RGB): void {
  const x0 = Math.max(0, x);
  const y0 = Math.max(0, y);
  const x1 = Math.min(W, x + w);
  const y1 = Math.min(H, y + h);
  for (let yy = y0; yy < y1; yy++) {
    let i = (yy * W + x0) * 3;
    for (let xx = x0; xx < x1; xx++) {
      fb[i] = c[0];
      fb[i + 1] = c[1];
      fb[i + 2] = c[2];
      i += 3;
    }
  }
}

function hline(x: number, y: number, w: number, c: RGB, t = 1): void {
  fillRect(x, y, w, t, c);
}

function vline(x: number, y: number, h: number, c: RGB, t = 1): void {
  fillRect(x, y, t, h, c);
}

function rect(x: number, y: number, w: number, h: number, c: RGB, t = 1): void {
  hline(x, y, w, c, t);
  hline(x, y + h - t, w, c, t);
  vline(x, y, h, c, t);
  vline(x + w - t, y, h, c, t);
}

// Bresenham line.
function line(x0: number, y0: number, x1: number, y1: number, c: RGB): void {
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  let x = x0;
  let y = y0;
  for (;;) {
    px(x, y, c);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
  }
}

function fillCircle(cx: number, cy: number, r: number, c: RGB): void {
  for (let dy = -r; dy <= r; dy++) {
    const dx = Math.floor(Math.sqrt(r * r - dy * dy));
    hline(cx - dx, cy + dy, dx * 2 + 1, c);
  }
}

function circle(cx: number, cy: number, r: number, c: RGB): void {
  for (let a = 0; a < 360; a += 1) {
    const rad = (a * Math.PI) / 180;
    px(Math.round(cx + r * Math.cos(rad)), Math.round(cy + r * Math.sin(rad)), c);
  }
}

// Even-odd scanline polygon fill.
function fillPoly(pts: Array<[number, number]>, c: RGB): void {
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [, y] of pts) {
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  for (let y = Math.ceil(minY); y <= Math.floor(maxY); y++) {
    const xs: number[] = [];
    for (let i = 0; i < pts.length; i++) {
      const [x0, y0] = pts[i];
      const [x1, y1] = pts[(i + 1) % pts.length];
      if ((y0 <= y && y1 > y) || (y1 <= y && y0 > y)) {
        xs.push(x0 + ((y - y0) * (x1 - x0)) / (y1 - y0));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      hline(Math.ceil(xs[k]), y, Math.floor(xs[k + 1]) - Math.ceil(xs[k]) + 1, c);
    }
  }
}

// Horizontal band gradient (linear interpolation between two colours).
function bandGradient(x: number, y: number, w: number, h: number, top: RGB, bot: RGB): void {
  for (let yy = 0; yy < h; yy++) {
    const t = h <= 1 ? 0 : yy / (h - 1);
    const c: RGB = [
      Math.round(top[0] + (bot[0] - top[0]) * t),
      Math.round(top[1] + (bot[1] - top[1]) * t),
      Math.round(top[2] + (bot[2] - top[2]) * t),
    ];
    hline(x, y + yy, w, c);
  }
}

// ------------------------------------------------------------------
// 5x7 bitmap font (own design, drawn from a 5-wide, 7-tall grid).
// Each glyph: 7 rows of 5 bits, "1" = ink.
// ------------------------------------------------------------------
const FONT: Record<string, string[]> = {
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
  D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  G: ["01110", "10001", "10000", "10111", "10001", "10001", "01111"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  I: ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
  J: ["00111", "00010", "00010", "00010", "00010", "10010", "01100"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  Q: ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  W: ["10001", "10001", "10001", "10101", "10101", "10101", "01010"],
  X: ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  Z: ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
  "3": ["11111", "00010", "00100", "00010", "00001", "10001", "01110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
  a: ["00000", "00000", "01110", "00001", "01111", "10001", "01111"],
  b: ["10000", "10000", "11110", "10001", "10001", "10001", "11110"],
  c: ["00000", "00000", "01110", "10001", "10000", "10001", "01110"],
  d: ["00001", "00001", "01111", "10001", "10001", "10001", "01111"],
  e: ["00000", "00000", "01110", "10001", "11111", "10000", "01110"],
  f: ["00110", "01001", "01000", "11110", "01000", "01000", "01000"],
  g: ["00000", "01111", "10001", "10001", "01111", "00001", "01110"],
  h: ["10000", "10000", "11110", "10001", "10001", "10001", "10001"],
  i: ["00100", "00000", "01100", "00100", "00100", "00100", "01110"],
  j: ["00010", "00000", "00110", "00010", "00010", "00010", "01100"],
  k: ["10000", "10000", "10010", "10100", "11000", "10100", "10010"],
  l: ["01100", "00100", "00100", "00100", "00100", "00100", "01110"],
  m: ["00000", "00000", "11010", "10101", "10101", "10101", "10101"],
  n: ["00000", "00000", "11110", "10001", "10001", "10001", "10001"],
  o: ["00000", "00000", "01110", "10001", "10001", "10001", "01110"],
  p: ["00000", "00000", "11110", "10001", "10001", "11110", "10000"],
  q: ["00000", "00000", "01111", "10001", "10001", "01111", "00001"],
  r: ["00000", "00000", "10110", "11001", "10000", "10000", "10000"],
  s: ["00000", "00000", "01111", "10000", "01110", "00001", "11110"],
  t: ["01000", "01000", "11100", "01000", "01000", "01000", "00110"],
  u: ["00000", "00000", "10001", "10001", "10001", "10001", "01111"],
  v: ["00000", "00000", "10001", "10001", "10001", "01010", "00100"],
  w: ["00000", "00000", "10001", "10101", "10101", "10101", "01010"],
  x: ["00000", "00000", "10001", "01010", "00100", "01010", "10001"],
  y: ["00000", "10001", "10001", "10001", "01111", "00001", "01110"],
  z: ["00000", "00000", "11111", "00010", "00100", "01000", "11111"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
  ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
  ",": ["00000", "00000", "00000", "00000", "01100", "00100", "01000"],
  ";": ["00000", "00000", "01100", "00000", "01100", "00100", "01000"],
  ":": ["00000", "01100", "00000", "00000", "00000", "01100", "00000"],
  "!": ["00100", "00100", "00100", "00100", "00100", "00000", "00100"],
  "?": ["01110", "10001", "00001", "00110", "00100", "00000", "00100"],
  "'": ["00100", "00100", "01000", "00000", "00000", "00000", "00000"],
  '"': ["01010", "01010", "00000", "00000", "00000", "00000", "00000"],
  "-": ["00000", "00000", "00000", "01110", "00000", "00000", "00000"],
  "(": ["00010", "00100", "01000", "01000", "01000", "00100", "00010"],
  ")": ["01000", "00100", "00010", "00010", "00010", "00100", "01000"],
  "/": ["00001", "00010", "00010", "00100", "01000", "01000", "10000"],
  "&": ["01100", "10010", "10100", "01000", "10101", "10010", "01101"],
  "%": ["11001", "11010", "00010", "00100", "01000", "01011", "10011"],
  $: ["00100", "01111", "10100", "01110", "00101", "11110", "00100"],
  "#": ["01010", "01010", "11111", "01010", "11111", "01010", "01010"],
  "@": ["01110", "10001", "10111", "10101", "10110", "10000", "01110"],
  "+": ["00000", "00100", "00100", "11111", "00100", "00100", "00000"],
  "=": ["00000", "00000", "11111", "00000", "11111", "00000", "00000"],
  "*": ["00000", "10101", "01110", "11111", "01110", "10101", "00000"],
  _: ["00000", "00000", "00000", "00000", "00000", "00000", "11111"],
  "•": ["00000", "00000", "01100", "01100", "01100", "00000", "00000"],
};

const BLANK = ["00000", "00000", "00000", "00000", "00000", "00000", "00000"];

function drawChar(x: number, y: number, ch: string, scale: number, c: RGB, bold = false): void {
  const g = FONT[ch] ?? BLANK;
  for (let r = 0; r < 7; r++) {
    const row = g[r];
    for (let col = 0; col < 5; col++) {
      if (row[col] === "1") {
        fillRect(x + col * scale, y + r * scale, scale, scale, c);
        if (bold) fillRect(x + col * scale + 1, y + r * scale, scale, scale, c);
      }
    }
  }
}

function textWidth(s: string, scale: number): number {
  if (s.length === 0) return 0;
  return s.length * 6 * scale - scale;
}

function drawText(
  x: number,
  y: number,
  s: string,
  scale: number,
  c: RGB,
  opts: { bold?: boolean; align?: "left" | "center" | "right"; maxX?: number } = {},
): void {
  const bold = opts.bold ?? false;
  let x0 = x;
  if (opts.align === "center" && opts.maxX !== undefined) {
    x0 = x + Math.floor((opts.maxX - x - textWidth(s, scale)) / 2);
  } else if (opts.align === "right" && opts.maxX !== undefined) {
    x0 = opts.maxX - textWidth(s, scale);
  }
  for (let i = 0; i < s.length; i++) {
    drawChar(x0 + i * 6 * scale, y, s[i], scale, c, bold);
  }
}

// Greedy word wrap. Returns lines that fit maxWidth px at the given scale.
function wrapText(s: string, scale: number, maxWidth: number): string[] {
  const words = s.split(" ");
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const trial = cur === "" ? w : cur + " " + w;
    if (textWidth(trial, scale) <= maxWidth || cur === "") {
      cur = trial;
    } else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur !== "") lines.push(cur);
  return lines;
}

// Draw wrapped text, return the y just below the last line.
function drawWrapped(
  x: number,
  y: number,
  s: string,
  scale: number,
  c: RGB,
  maxWidth: number,
  lineGap = 3,
  bold = false,
): number {
  const lines = wrapText(s, scale, maxWidth);
  for (const ln of lines) {
    drawText(x, y, ln, scale, c, { bold });
    y += 7 * scale + lineGap;
  }
  return y;
}

// ------------------------------------------------------------------
// PNG encoder (colour type 2, filter 0, zlib level 9 — deterministic)
// ------------------------------------------------------------------
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])), 8 + data.length);
  return out;
}

function encodePNG(): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const raw = Buffer.alloc(H * (1 + W * 3));
  for (let y = 0; y < H; y++) {
    raw[y * (1 + W * 3)] = 0; // filter: none
    raw.set(fb.subarray(y * W * 3, (y + 1) * W * 3), y * (1 + W * 3) + 1);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ------------------------------------------------------------------
// Scenes — small flat illustrations, one per story.
// Each draws inside (x, y, w, h) only.
// ------------------------------------------------------------------

// LEAD: an F-16 over the Strait of Hormuz at dusk, drone boat below.
function sceneLead(x: number, y: number, w: number, h: number): void {
  const horizon = y + Math.floor(h * 0.62);
  bandGradient(x, y, w, horizon - y, [43, 52, 96], [232, 138, 74]);
  fillRect(x, horizon, w, y + h - horizon, [23, 48, 84]);
  // Sun low over the water.
  fillCircle(x + Math.floor(w * 0.72), horizon - 26, 30, [255, 196, 110]);
  fillCircle(x + Math.floor(w * 0.72), horizon - 26, 22, [255, 214, 140]);
  // Clouds.
  fillRect(x + 24, y + 22, 120, 10, [255, 214, 170]);
  fillRect(x + 48, y + 34, 150, 8, [255, 190, 140]);
  fillRect(x + w - 190, y + 52, 140, 9, [240, 170, 130]);
  // Sea glints.
  for (let i = 0; i < 5; i++) {
    hline(x + 30 + i * 96, horizon + 14 + i * 16, 70 - i * 8, [255, 196, 110], 2);
  }
  // Jet silhouette (flying right, slightly up).
  const jx = x + 90;
  const jy = y + 78;
  const jet: RGB = [18, 18, 22];
  fillPoly(
    [
      [jx, jy + 6],
      [jx + 150, jy],
      [jx + 176, jy + 6],
      [jx + 150, jy + 12],
      [jx + 96, jy + 12],
      [jx + 78, jy + 30],
      [jx + 62, jy + 12],
      [jx + 18, jy + 12],
      [jx, jy + 6],
    ],
    jet,
  );
  // Tail fin.
  fillPoly(
    [
      [jx + 108, jy],
      [jx + 122, jy - 22],
      [jx + 132, jy - 22],
      [jx + 128, jy + 2],
    ],
    jet,
  );
  // Contrail.
  hline(x + 8, jy + 6, 76, [255, 240, 210], 2);
  // Drone boat with wake.
  const bx = x + Math.floor(w * 0.58);
  const by = horizon + 34;
  fillPoly(
    [
      [bx, by],
      [bx + 92, by],
      [bx + 76, by + 13],
      [bx + 12, by + 13],
    ],
    [16, 20, 26],
  );
  fillRect(bx + 30, by - 12, 28, 12, [16, 20, 26]);
  vline(bx + 44, by - 24, 12, [16, 20, 26], 2);
  fillCircle(bx + 44, by - 25, 2, [255, 80, 60]);
  hline(bx - 46, by + 16, 60, [220, 230, 240], 2);
  hline(bx - 30, by + 22, 44, [200, 212, 226], 2);
  // Border.
  rect(x, y, w, h, INK, 2);
}

// Fort Hood: US flag on a pole over the base, dawn sky.
function sceneFlag(x: number, y: number, w: number, h: number): void {
  bandGradient(x, y, w, h, [214, 226, 240], [240, 232, 210]);
  // Ground.
  fillRect(x, y + h - 26, w, 26, [96, 104, 84]);
  // Low barracks block.
  fillRect(x + 6, y + h - 48, 40, 22, [120, 112, 96]);
  fillRect(x + 6, y + h - 52, 40, 4, [70, 66, 58]);
  // Flag pole.
  vline(x + 56, y + 10, h - 34, INK, 3);
  fillCircle(x + 57, y + 9, 3, INK);
  // Flag: 7 bands + canton, kept inside the thumb.
  const fx = x + 59;
  const fy = y + 12;
  const fw = 56;
  for (let i = 0; i < 7; i++) {
    fillRect(fx, fy + i * 5, fw, 5, i % 2 === 0 ? [178, 34, 52] : [250, 250, 246]);
  }
  fillRect(fx, fy, 25, 20, [31, 58, 95]);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      fillCircle(fx + 4 + c * 6, fy + 4 + r * 6, 1, WHITE);
    }
  }
  rect(x, y, w, h, INK, 2);
}

// Redkino: night strike on a chemical plant — stacks, burst, smoke.
function scenePlant(x: number, y: number, w: number, h: number): void {
  fillRect(x, y, w, h, [16, 20, 34]);
  // Stars.
  const stars: Array<[number, number]> = [
    [10, 8], [34, 20], [62, 6], [96, 16], [122, 8], [20, 34], [80, 30],
  ];
  for (const [sx, sy] of stars) fillRect(x + sx, y + sy, 2, 2, [230, 230, 220]);
  // Moon.
  fillCircle(x + w - 22, y + 18, 9, [238, 232, 210]);
  // Ground.
  fillRect(x, y + h - 30, w, 30, [10, 12, 20]);
  // Factory block.
  fillRect(x + 8, y + h - 62, 76, 32, [52, 54, 66]);
  // Smokestacks.
  fillRect(x + 20, y + h - 96, 10, 40, [70, 70, 82]);
  fillRect(x + 40, y + h - 106, 12, 50, [70, 70, 82]);
  fillRect(x + 58, y + h - 88, 9, 32, [70, 70, 82]);
  // Windows.
  for (let i = 0; i < 4; i++) fillRect(x + 16 + i * 16, y + h - 52, 8, 8, [255, 196, 90]);
  // Explosion burst (kept inside the thumb).
  const bx = x + 98;
  const by = y + h - 78;
  fillPoly(
    [
      [bx, by - 22], [bx + 7, by - 7], [bx + 22, by - 10], [bx + 10, by],
      [bx + 20, by + 10], [bx + 7, by + 7], [bx, by + 22], [bx - 7, by + 7],
      [bx - 20, by + 10], [bx - 10, by], [bx - 22, by - 10], [bx - 7, by - 7],
    ],
    [255, 170, 40],
  );
  fillCircle(bx, by, 8, [255, 220, 120]);
  // Smoke puffs.
  fillCircle(bx - 22, by - 30, 9, [120, 120, 128]);
  fillCircle(bx - 5, by - 36, 10, [140, 140, 148]);
  fillCircle(bx + 12, by - 32, 8, [120, 120, 128]);
  rect(x, y, w, h, INK, 2);
}

// Gaza: storm over tents — dark clouds, rain, lightning.
function sceneStorm(x: number, y: number, w: number, h: number): void {
  bandGradient(x, y, w, h, [88, 96, 108], [150, 152, 148]);
  // Storm clouds.
  fillCircle(x + 30, y + 22, 18, [52, 56, 66]);
  fillCircle(x + 52, y + 16, 22, [62, 66, 76]);
  fillCircle(x + 96, y + 24, 16, [52, 56, 66]);
  fillCircle(x + 118, y + 14, 14, [62, 66, 76]);
  // Lightning.
  fillPoly(
    [
      [x + 92, y + 30], [x + 100, y + 30], [x + 94, y + 52],
      [x + 102, y + 52], [x + 88, y + 84], [x + 92, y + 56], [x + 84, y + 56],
    ],
    [255, 214, 80],
  );
  // Rain.
  for (let i = 0; i < 14; i++) {
    const rx = x + 8 + i * 9;
    const ry = y + 46 + ((i * 13) % 40);
    line(rx, ry, rx - 3, ry + 12, [210, 218, 228]);
  }
  // Ground.
  fillRect(x, y + h - 30, w, 30, [120, 108, 88]);
  // Tents.
  for (let i = 0; i < 3; i++) {
    const tx = x + 12 + i * 42;
    const ty = y + h - 30;
    fillPoly(
      [
        [tx, ty],
        [tx + 18, ty - 26],
        [tx + 36, ty],
      ],
      [232, 226, 208],
    );
    line(tx + 18, ty - 26, tx + 18, ty, [90, 86, 76]);
  }
  rect(x, y, w, h, INK, 2);
}

// Fujian tunnel: dark arch, flames, truck, smoke.
function sceneTunnel(x: number, y: number, w: number, h: number): void {
  fillRect(x, y, w, h, [120, 116, 108]);
  // Tunnel mouth (dark arch).
  fillRect(x + 14, y + 26, w - 28, h - 40, [14, 14, 16]);
  fillCircle(x + Math.floor(w / 2), y + 26, Math.floor((w - 28) / 2), [14, 14, 16]);
  // Road.
  fillRect(x + 14, y + h - 34, w - 28, 20, [52, 52, 54]);
  hline(x + Math.floor(w / 2) - 14, y + h - 24, 28, [240, 220, 80], 2);
  // Flames inside the tunnel.
  const fx = x + Math.floor(w / 2);
  const fy = y + h - 40;
  fillPoly(
    [
      [fx - 26, fy], [fx - 18, fy - 34], [fx - 8, fy - 14], [fx, fy - 44],
      [fx + 8, fy - 14], [fx + 18, fy - 34], [fx + 26, fy],
    ],
    [255, 150, 30],
  );
  fillPoly(
    [
      [fx - 12, fy], [fx - 6, fy - 20], [fx, fy - 8], [fx + 6, fy - 20], [fx + 12, fy],
    ],
    [255, 214, 90],
  );
  // Truck cab (left) and trailer (right) silhouettes.
  fillRect(x + 20, y + h - 52, 22, 14, [70, 74, 84]);
  fillRect(x + 44, y + h - 56, 34, 18, [90, 92, 100]);
  // Smoke.
  fillCircle(fx + 30, y + 30, 10, [200, 200, 196]);
  fillCircle(fx + 44, y + 22, 12, [216, 216, 210]);
  rect(x, y, w, h, INK, 2);
}

// CIA / Iran: globe with meridians and a pin over the Gulf.
function sceneGlobe(x: number, y: number, w: number, h: number): void {
  fillRect(x, y, w, h, [24, 38, 66]);
  // Stars.
  const stars: Array<[number, number]> = [
    [8, 10], [26, 26], [w - 14, 12], [w - 30, 30], [14, h - 18], [w - 10, h - 26],
  ];
  for (const [sx, sy] of stars) fillRect(x + sx, y + sy, 2, 2, [220, 224, 236]);
  // Globe.
  const cx = x + Math.floor(w / 2);
  const cy = y + Math.floor(h / 2) + 4;
  const r = 44;
  fillCircle(cx, cy, r, [64, 130, 160]);
  // Land blobs.
  fillCircle(cx - 16, cy - 12, 12, [96, 150, 96]);
  fillCircle(cx + 12, cy + 8, 14, [110, 158, 100]);
  fillCircle(cx + 20, cy - 18, 8, [96, 150, 96]);
  // Meridians.
  circle(cx, cy, r, [220, 230, 240]);
  for (let i = -2; i <= 2; i++) {
    const ex = cx + i * 16;
    line(ex, cy - r + 4, ex, cy + r - 4, [220, 230, 240]);
  }
  hline(cx - r + 4, cy, r * 2 - 8, [220, 230, 240]);
  hline(cx - r + 12, cy - 22, r * 2 - 24, [200, 212, 226]);
  hline(cx - r + 12, cy + 22, r * 2 - 24, [200, 212, 226]);
  // Pin over the Gulf (right side of the globe).
  fillCircle(cx + 24, cy - 6, 5, RED);
  fillCircle(cx + 24, cy - 6, 2, WHITE);
  rect(x, y, w, h, INK, 2);
}

// New York march: Brooklyn Bridge towers, cables, marching crowd.
function sceneBridge(x: number, y: number, w: number, h: number): void {
  bandGradient(x, y, w, h, [196, 208, 224], [238, 228, 204]);
  // Bridge deck.
  fillRect(x, y + h - 34, w, 8, [80, 76, 70]);
  // Towers.
  fillRect(x + 26, y + 22, 10, h - 56, [96, 90, 82]);
  fillRect(x + w - 36, y + 22, 10, h - 56, [96, 90, 82]);
  fillRect(x + 22, y + 18, 18, 6, [96, 90, 82]);
  fillRect(x + w - 40, y + 18, 18, 6, [96, 90, 82]);
  // Cables.
  line(x + 31, y + 24, x + Math.floor(w / 2), y + h - 36, [70, 66, 60]);
  line(x + w - 31, y + 24, x + Math.floor(w / 2), y + h - 36, [70, 66, 60]);
  line(x + 31, y + 24, x + w - 31, y + 24, [70, 66, 60]);
  // Marching crowd.
  for (let i = 0; i < 7; i++) {
    const px0 = x + 12 + i * 17;
    const py0 = y + h - 26;
    fillCircle(px0 + 4, py0 - 12, 3, INK);
    fillRect(px0, py0 - 9, 8, 10, INK);
    fillRect(px0 + 1, py0 + 1, 2, 6, INK);
    fillRect(px0 + 5, py0 + 1, 2, 6, INK);
  }
  // Candles held up.
  fillCircle(x + 30, y + h - 52, 2, [255, 200, 80]);
  fillCircle(x + 82, y + h - 50, 2, [255, 200, 80]);
  rect(x, y, w, h, INK, 2);
}

// ------------------------------------------------------------------
// Page layout
// ------------------------------------------------------------------
const M = 20; // margin
const CW = W - 2 * M; // 984 content width

function drawMasthead(): void {
  // Title.
  drawText(M, 18, "THE WORLD TODAY", 6, INK, { bold: true, align: "center", maxX: W - M });
  // Rules around the date.
  hline(M, 66, CW, INK, 3);
  drawText(M, 76, "SUNDAY, 6 DECEMBER 2026", 3, RED, { bold: true, align: "center", maxX: W - M });
  // Edition notes flanking the date line.
  drawText(M, 80, "No. 340", 2, GREY);
  drawText(M, 80, "ONE PAGE, ONE DAY", 2, GREY, { align: "right", maxX: W - M });
  hline(M, 104, CW, INK, 1);
  drawText(
    M,
    110,
    "THE NEWS OF THE DAY, AS REPORTED BY SUNDAY MORNING (UTC)",
    2,
    GREY,
    { align: "center", maxX: W - M },
  );
}

interface Card {
  kicker: string;
  headline: string;
  body: string;
  source: string;
  scene: (x: number, y: number, w: number, h: number) => void;
}

const CARDS: Card[] = [
  {
    kicker: "UNITED STATES",
    headline: "FORT HOOD GUNMAN EXECUTED BY FIRING SQUAD",
    body: "Hasan, 56, was put to death at the Texas base where he killed 13 in 2009.",
    source: "NBC NEWS - 6 DEC 2026",
    scene: sceneFlag,
  },
  {
    kicker: "UKRAINE WAR",
    headline: "UKRAINE HITS RUSSIAN CHEMICAL PLANT",
    body: "Missiles and drones hit the Redkino plant in Tver, said to make missile fuel.",
    source: "KYIV INDEPENDENT - 6 DEC 2026",
    scene: scenePlant,
  },
  {
    kicker: "MIDDLE EAST",
    headline: "GAZA BRACES FOR NEW STORM",
    body: "Earlier storms hit 220,000 people and damaged 103,000 tents, agencies said.",
    source: "TRT WORLD - 6 DEC 2026",
    scene: sceneStorm,
  },
  {
    kicker: "CHINA",
    headline: "TUNNEL FIRE IN CHINA KILLS 26",
    body: "A truck caught fire in a Fujian tunnel, trapping a bus. Five people were held.",
    source: "CCTV - 6 DEC 2026",
    scene: sceneTunnel,
  },
  {
    kicker: "WASHINGTON",
    headline: "CIA CHIEF: NO PEACE DEAL WITH IRAN",
    body: "CIA chief John Ratcliffe said the U.S. needs no deal with Tehran. Next: Cuba.",
    source: "TASS - 6 DEC 2026",
    scene: sceneGlobe,
  },
  {
    kicker: "NEW YORK",
    headline: "NEW YORK MARCHES FOR SLAIN CHEF",
    body: "New Yorkers marched for chef Jacky Liang, beaten to death in a subway attack.",
    source: "AL JAZEERA - 6 DEC 2026",
    scene: sceneBridge,
  },
];

function drawLead(): void {
  const y0 = 132;
  // Kicker.
  drawText(M, y0, "LEAD STORY - THE GULF", 2, RED, { bold: true });
  // Headline, two lines.
  const hy = drawWrapped(M, y0 + 22, "U.S. PROBES FRIENDLY FIRE IN F-16 LOSS NEAR HORMUZ", 4, INK, CW, 4, true);
  // Scene left, body right.
  const sy = hy + 6;
  const sh = 222;
  sceneLead(M, sy, 500, sh);
  const bx = M + 500 + 20;
  const bw = W - M - bx;
  const body =
    "The United States is investigating whether friendly fire brought down an F-16 fighter jet that crashed near the Strait of Hormuz on Friday, U.S. officials told CNN and the Wall Street Journal. The pilot ejected safely and was rescued by an uncrewed drone boat off the coast of Oman. Iran said its air defences showed another U.S. jet fired the missile. The exact cause is still under investigation.";
  const by = drawWrapped(bx, sy + 2, body, 2, INK, bw, 4);
  drawText(bx, by + 8, "SOURCE: CNN, WALL STREET JOURNAL", 2, BLUE, { bold: true });
  drawText(bx, by + 26, "6 DECEMBER 2026", 2, BLUE, { bold: true });
  // Caption under the scene (kept inside the scene width).
  drawText(M, sy + sh + 6, "An F-16 over the Strait of Hormuz.", 2, GREY);
  return;
}

function drawCard(card: Card, x: number, y: number, w: number, h: number): void {
  fillRect(x, y, w, h, WHITE);
  rect(x, y, w, h, INK, 1);
  const tw = 132; // thumb width
  card.scene(x + 8, y + 8, tw, h - 16);
  const tx = x + 8 + tw + 10;
  const twd = x + w - 8 - tx;
  let cy = y + 8;
  drawText(tx, cy, card.kicker, 2, RED, { bold: true });
  cy += 7 * 2 + 5;
  cy = drawWrapped(tx, cy, card.headline, 2, INK, twd, 2, true);
  cy += 2;
  cy = drawWrapped(tx, cy, card.body, 2, INK, twd, 3);
  cy += 2;
  drawWrapped(tx, cy, card.source, 2, BLUE, twd, 2, true);
}

function drawGrid(): void {
  const y0 = 470;
  const cardW = Math.floor((CW - 8) / 2); // 488
  const cardH = 146;
  const gapY = 7;
  for (let i = 0; i < CARDS.length; i++) {
    const row = Math.floor(i / 2);
    const col = i % 2;
    const x = M + col * (cardW + 8);
    const y = y0 + row * (cardH + gapY);
    drawCard(CARDS[i], x, y, cardW, cardH);
  }
  // Rule above the grid.
  hline(M, y0 - 8, CW, INK, 2);
}

function drawTickerAndFooter(): void {
  const ty = 934;
  fillRect(M, ty, CW, 30, INK);
  drawText(
    M + 10,
    ty + 8,
    "F-16 PROBE  •  REDKINO STRIKE  •  GAZA STORM  •  TUNNEL TOLL 26  •  FORT HOOD",
    2,
    WHITE,
    { bold: true },
  );
  const fy = 976;
  drawText(
    M,
    fy,
    "SOURCES: CNN, NBC NEWS, THE KYIV INDEPENDENT, TRT WORLD, CCTV, TASS, AL JAZEERA",
    2,
    INK,
    { align: "center", maxX: W - M },
  );
  drawText(
    M,
    fy + 20,
    "ALL STORIES REPORTED ON SUNDAY 6 DECEMBER 2026 (UTC)  •  ONE PAGE, ONE DAY",
    2,
    GREY,
    { align: "center", maxX: W - M },
  );
}

// ------------------------------------------------------------------
// Main
// ------------------------------------------------------------------
function main(): void {
  fillRect(0, 0, W, H, PAPER);
  drawMasthead();
  drawLead();
  drawGrid();
  drawTickerAndFooter();
  const png = encodePNG();
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, png);
  const sha = crypto.createHash("sha256").update(png).digest("hex");
  console.log(`wrote ${OUT} ${W}x${H} ${png.length} bytes sha256=${sha}`);
}

main();
