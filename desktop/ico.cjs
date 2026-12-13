'use strict';

// Minimal PNG → ICO converter used by the desktop "brand" editor.
// Windows accepts PNG-compressed images inside an ICO container (Vista+), so the
// PNG payload is embedded as-is; the ICO directory only needs the dimensions.

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngSize(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) {
    throw new Error('不是有效的 PNG 文件');
  }
  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('不是有效的 PNG 文件');
  }
  if (buffer.subarray(12, 16).toString('latin1') !== 'IHDR') {
    throw new Error('PNG 文件缺少 IHDR 信息');
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function icoFromPng(png) {
  const { width, height } = pngSize(png);
  if (width < 1 || height < 1) {
    throw new Error('PNG 尺寸不合法');
  }
  if (width > 256 || height > 256) {
    throw new Error(`图片尺寸 ${width}×${height} 过大，请先缩放到 256×256 以内`);
  }

  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(1, 4); // one image

  const entry = Buffer.alloc(16);
  entry.writeUInt8(width === 256 ? 0 : width, 0);
  entry.writeUInt8(height === 256 ? 0 : height, 1);
  entry.writeUInt8(0, 2); // palette size
  entry.writeUInt8(0, 3); // reserved
  entry.writeUInt16LE(1, 4); // color planes
  entry.writeUInt16LE(32, 6); // bits per pixel
  entry.writeUInt32LE(png.length, 8); // payload size
  entry.writeUInt32LE(6 + 16, 12); // payload offset

  return Buffer.concat([header, entry, png]);
}

module.exports = { pngSize, icoFromPng };
