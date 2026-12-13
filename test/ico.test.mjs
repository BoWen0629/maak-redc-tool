import assert from 'node:assert/strict';
import test from 'node:test';
import { icoFromPng, pngSize } from '../desktop/ico.cjs';

// Minimal PNG header: signature + IHDR (width, height, bit depth, colour type).
function fakePng(width, height) {
  const buffer = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8); // IHDR length
  buffer.write('IHDR', 12, 'latin1');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  buffer[24] = 8; // bit depth
  buffer[25] = 6; // colour type: RGBA
  return buffer;
}

test('pngSize 读取 IHDR 宽高', () => {
  assert.deepEqual(pngSize(fakePng(256, 256)), { width: 256, height: 256 });
  assert.deepEqual(pngSize(fakePng(64, 64)), { width: 64, height: 64 });
});

test('非 PNG 文件会被拒绝', () => {
  assert.throws(() => pngSize(Buffer.from('not a png')), /不是有效的 PNG/);
  assert.throws(() => pngSize(Buffer.alloc(4)), /不是有效的 PNG/);
});

test('icoFromPng 生成单图 ICO 并保留 PNG 负载', () => {
  const png = fakePng(64, 48);
  const ico = icoFromPng(png);
  assert.equal(ico.length, 6 + 16 + png.length);
  assert.equal(ico.readUInt16LE(2), 1); // type: icon
  assert.equal(ico.readUInt16LE(4), 1); // one image
  assert.equal(ico.readUInt8(6), 64); // width
  assert.equal(ico.readUInt8(7), 48); // height
  assert.equal(ico.readUInt16LE(6 + 4), 1); // planes
  assert.equal(ico.readUInt16LE(6 + 6), 32); // bpp
  assert.equal(ico.readUInt32LE(6 + 8), png.length);
  assert.equal(ico.readUInt32LE(6 + 12), 22);
  assert.ok(ico.subarray(22).equals(png));
});

test('256×256 在 ICO 目录里用 0 表示', () => {
  const ico = icoFromPng(fakePng(256, 256));
  assert.equal(ico.readUInt8(6), 0);
  assert.equal(ico.readUInt8(7), 0);
});

test('超过 256 像素的图片会提示先缩放', () => {
  assert.throws(() => icoFromPng(fakePng(512, 512)), /请先缩放到 256×256/);
});
