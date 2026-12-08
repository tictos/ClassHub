#!/usr/bin/env node
/**
 * Zero-dependency analytical SDF vector icon generator for ClassMesh P2P.
 * Renders the exact ClassMesh P2P concept mark (Central Hub + P2P Swarm Triangle + Wave 2 Relay Cascade)
 * with smooth sub-pixel antialiasing into:
 * - Web & PWA PNGs (public/pwa-512x512.png, pwa-192x192.png, pwa-maskable-512x512.png, apple-touch-icon.png)
 * - Windows Electron icons (build/icon.png + multi-resolution build/icon.ico)
 * - Android Studio adaptive & legacy launcher mipmaps (mdpi through xxxhdpi)
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

// --- Minimal Zero-Dependency RGBA PNG Encoder ---
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const idat = zlib.deflateSync(raw, { level: 9 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

// --- Multi-Resolution Windows .ICO Encoder (PNG-compressed entries, Vista/Win10/Win11 standard) ---
function encodeIco(pngEntries) {
  const count = pngEntries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(count, 4);

  const dirEntries = [];
  let offset = 6 + count * 16;
  for (const { size, png } of pngEntries) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...pngEntries.map((e) => e.png)]);
}

// --- Analytical SDF Primitives (512x512 virtual canvas) ---
function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function sdCircle(px, py, cx, cy, r) {
  return Math.hypot(px - cx, py - cy) - r;
}

function sdRoundedBox(px, py, cx, cy, halfW, halfH, r) {
  const qx = Math.abs(px - cx) - halfW + r;
  const qy = Math.abs(py - cy) - halfH + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay;
  const h = denom > 0 ? clamp((pax * bax + pay * bay) / denom, 0, 1) : 0;
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function sdPolygon(px, py, pts) {
  let d2 = Infinity;
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    const seg = sdSegment(px, py, xi, yi, xj, yj);
    if (seg * seg < d2) d2 = seg * seg;
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  const d = Math.sqrt(d2);
  return inside ? -d : d;
}

function blendOver(dst, r, g, b, a) {
  if (a <= 0.001) return;
  const outA = a + dst[3] * (1 - a);
  if (outA <= 0.001) return;
  dst[0] = (r * a + dst[0] * dst[3] * (1 - a)) / outA;
  dst[1] = (g * a + dst[1] * dst[3] * (1 - a)) / outA;
  dst[2] = (b * a + dst[2] * dst[3] * (1 - a)) / outA;
  dst[3] = outA;
}

const ARROW_PTS = [
  [256, 224],
  [284, 252],
  [265, 252],
  [265, 286],
  [247, 286],
  [247, 252],
  [228, 252],
];

const W1_NODES = [
  [256, 122],
  [372, 323],
  [140, 323],
];

const W2_LINKS = [
  [[256, 122], [334, 100]],
  [[256, 122], [178, 100]],
  [[372, 323], [414, 256]],
  [[140, 323], [98, 256]],
];

function renderClassMeshIcon(size, { shape = 'rounded', transparentBg = false, scale = 1.0 } = {}) {
  const rgba = Buffer.alloc(size * size * 4);
  const aa = (512 / size) * 0.72; // sub-pixel feather in virtual 512 units

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      // Map pixel center to virtual 0..512 coordinates with scale around (256, 256)
      const vxRaw = ((px + 0.5) / size) * 512;
      const vyRaw = ((py + 0.5) / size) * 512;
      const x = (vxRaw - 256) / scale + 256;
      const y = (vyRaw - 256) / scale + 256;

      // Outer tile clipping mask (in raw tile space)
      let tileAlpha = 1;
      if (!transparentBg) {
        if (shape === 'rounded') {
          const dTile = sdRoundedBox(vxRaw, vyRaw, 256, 256, 256, 256, 112);
          tileAlpha = 1 - smoothstep(-aa, aa, dTile);
        } else if (shape === 'circle') {
          const dTile = sdCircle(vxRaw, vyRaw, 256, 256, 254);
          tileAlpha = 1 - smoothstep(-aa, aa, dTile);
        }
      }

      if (tileAlpha <= 0.001) continue;

      const col = [0, 0, 0, 0];

      // 1. Background gradient tile
      if (!transparentBg) {
        const gt = clamp((vxRaw * 0.35 + vyRaw * 0.65) / 512, 0, 1);
        const bgR = 19 * (1 - gt) + 7 * gt;
        const bgG = 42 * (1 - gt) + 16 * gt;
        const bgB = 99 * (1 - gt) + 36 * gt;
        blendOver(col, bgR, bgG, bgB, 1.0);
      }

      // 2. Subtle ambient glow behind central Hub
      const dHubDist = Math.hypot(x - 256, y - 256);
      if (dHubDist < 140) {
        const glowA = Math.pow(1 - dHubDist / 140, 2) * 0.24;
        blendOver(col, 56, 189, 248, glowA);
      }

      // 3. Offline local Wi-Fi radar guide rings
      const dOuterRing = Math.abs(dHubDist - 176) - 2.2;
      if (dOuterRing < aa) {
        const angle = Math.atan2(y - 256, x - 256) + Math.PI;
        const dashPhase = (angle * 16) / Math.PI;
        if (dashPhase - Math.floor(dashPhase) < 0.55) {
          blendOver(col, 56, 189, 248, (1 - smoothstep(-aa, aa, dOuterRing)) * 0.28);
        }
      }

      const dInnerRing = Math.abs(dHubDist - 122) - 2.6;
      if (dInnerRing < aa) {
        blendOver(col, 96, 165, 250, (1 - smoothstep(-aa, aa, dInnerRing)) * 0.30);
      }

      // 4. Wave 2 Cascade outer links
      for (const [p0, p1] of W2_LINKS) {
        const d = sdSegment(x, y, p0[0], p0[1], p1[0], p1[1]) - 3.6;
        if (d < aa) {
          blendOver(col, 56, 189, 248, (1 - smoothstep(-aa, aa, d)) * 0.62);
        }
      }

      // 5. P2P Swarm Triangle (Classmate <-> Classmate direct WebRTC mesh)
      for (let i = 0; i < 3; i++) {
        const p0 = W1_NODES[i];
        const p1 = W1_NODES[(i + 1) % 3];
        const d = sdSegment(x, y, p0[0], p0[1], p1[0], p1[1]) - 5.2;
        if (d < aa) {
          blendOver(col, 52, 211, 153, (1 - smoothstep(-aa, aa, d)) * 0.74);
        }
      }

      // 6. Primary Hub -> Wave 1 spokes (gradient cyan -> emerald)
      for (const pt of W1_NODES) {
        const d = sdSegment(x, y, 256, 256, pt[0], pt[1]) - 7.2;
        if (d < aa) {
          const t = clamp(dHubDist / 140, 0, 1);
          const r = 56 * (1 - t) + 16 * t;
          const g = 189 * (1 - t) + 185 * t;
          const b = 248 * (1 - t) + 129 * t;
          blendOver(col, r, g, b, (1 - smoothstep(-aa, aa, d)) * 0.94);
        }
      }

      // 7. Wave 2 Satellite Dots
      for (const [, pt] of W2_LINKS) {
        const d = sdCircle(x, y, pt[0], pt[1], 13.5);
        if (d < aa) {
          blendOver(col, 56, 189, 248, 1 - smoothstep(-aa, aa, d));
        }
      }

      // 8. Wave 1 P2P Seeder Nodes (dark navy ring + emerald core + highlight)
      for (const pt of W1_NODES) {
        const dOuter = sdCircle(x, y, pt[0], pt[1], 34);
        if (dOuter < aa) {
          blendOver(col, 11, 21, 48, 1 - smoothstep(-aa, aa, dOuter));
        }
        const dCore = sdCircle(x, y, pt[0], pt[1], 27);
        if (dCore < aa) {
          const t = clamp((y - (pt[1] - 27)) / 54, 0, 1);
          blendOver(
            col,
            52 * (1 - t) + 5 * t,
            211 * (1 - t) + 150 * t,
            153 * (1 - t) + 105 * t,
            1 - smoothstep(-aa, aa, dCore)
          );
        }
      }

      // 9. Central Classroom Hub (Halo + Crisp White Ring + Royal Cobalt Core)
      const dHalo = sdCircle(x, y, 256, 256, 65);
      if (dHalo < aa) {
        blendOver(col, 37, 99, 235, (1 - smoothstep(-aa, aa, dHalo)) * 0.28);
      }
      const dWhiteRim = sdCircle(x, y, 256, 256, 56);
      if (dWhiteRim < aa) {
        blendOver(col, 255, 255, 255, 1 - smoothstep(-aa, aa, dWhiteRim));
      }
      const dHubCore = sdCircle(x, y, 256, 256, 49);
      if (dHubCore < aa) {
        const t = clamp((y - 207) / 98, 0, 1);
        blendOver(
          col,
          59 * (1 - t) + 29 * t,
          130 * (1 - t) + 78 * t,
          246 * (1 - t) + 216 * t,
          1 - smoothstep(-aa, aa, dHubCore)
        );
      }

      // 10. Crisp White Broadcast / Share Arrow inside Central Hub
      const dArrow = sdPolygon(x, y, ARROW_PTS);
      if (dArrow < aa) {
        blendOver(col, 255, 255, 255, 1 - smoothstep(-aa, aa, dArrow));
      }

      const finalAlpha = col[3] * tileAlpha;
      const idx = (py * size + px) * 4;
      rgba[idx] = Math.round(clamp(col[0], 0, 255));
      rgba[idx + 1] = Math.round(clamp(col[1], 0, 255));
      rgba[idx + 2] = Math.round(clamp(col[2], 0, 255));
      rgba[idx + 3] = Math.round(clamp(finalAlpha * 255, 0, 255));
    }
  }

  return encodePng(size, size, rgba);
}

function writeFile(relPath, buf) {
  const full = path.join(ROOT, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, buf);
}

function main() {
  console.log('[icons] Generating ClassMesh P2P icons (Web, PWA, Windows .ico, Android mipmaps)...');

  // 1. Web & PWA
  const png512 = renderClassMeshIcon(512, { shape: 'rounded', scale: 1.0 });
  writeFile('public/pwa-512x512.png', png512);
  writeFile('public/pwa-192x192.png', renderClassMeshIcon(192, { shape: 'rounded', scale: 1.0 }));
  writeFile('public/apple-touch-icon.png', renderClassMeshIcon(180, { shape: 'square', scale: 0.96 }));
  writeFile('public/pwa-maskable-512x512.png', renderClassMeshIcon(512, { shape: 'square', scale: 0.80 }));

  // 2. Windows Electron (.png + multi-resolution .ico)
  writeFile('build/icon.png', png512);
  const icoSizes = [16, 24, 32, 48, 64, 128, 256];
  const icoEntries = icoSizes.map((size) => ({
    size,
    png: renderClassMeshIcon(size, { shape: 'rounded', scale: 1.0 }),
  }));
  writeFile('build/icon.ico', encodeIco(icoEntries));

  // 3. Android Launcher Mipmaps
  const densities = {
    'mipmap-mdpi': [48, 108],
    'mipmap-hdpi': [72, 162],
    'mipmap-xhdpi': [96, 216],
    'mipmap-xxhdpi': [144, 324],
    'mipmap-xxxhdpi': [192, 432],
  };

  for (const [folder, [legacyPx, fgPx]] of Object.entries(densities)) {
    writeFile(
      `android/app/src/main/res/${folder}/ic_launcher.png`,
      renderClassMeshIcon(legacyPx, { shape: 'rounded', scale: 1.0 })
    );
    writeFile(
      `android/app/src/main/res/${folder}/ic_launcher_round.png`,
      renderClassMeshIcon(legacyPx, { shape: 'circle', scale: 0.92 })
    );
    writeFile(
      `android/app/src/main/res/${folder}/ic_launcher_foreground.png`,
      renderClassMeshIcon(fgPx, { transparentBg: true, scale: 0.64 })
    );
  }

  console.log('[icons] Done! All Web, Windows (.ico), and Android adaptive/legacy icons generated.');
}

main();
