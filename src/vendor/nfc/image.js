// Image Processing Pipeline for NFC E-Paper
// PNG → 4-color index → horizontal pack → blocks → LZO compress → fragments

import { lzo1x1Compress } from './lzo1x.js';

// 4-color palette: [R, G, B]
const PALETTE = [
  [0, 0, 0],       // 0: Black
  [255, 255, 255], // 1: White
  [255, 255, 0],   // 2: Yellow
  [255, 0, 0],     // 3: Red
];

function nearestColorIndex(r, g, b) {
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < PALETTE.length; i++) {
    const dr = r - PALETTE[i][0];
    const dg = g - PALETTE[i][1];
    const db = b - PALETTE[i][2];
    const dist = dr * dr + dg * dg + db * db;
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

export function imageToColorIndex(imgElement, width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(imgElement, 0, 0, width, height);
  const imageData = ctx.getImageData(0, 0, width, height);
  const rgba = imageData.data;

  const colorIndex = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    colorIndex[i] = nearestColorIndex(r, g, b);
  }
  return colorIndex;
}

export function packHorizontal(colorIndex, width, height) {
  // 4-color (2bpp): 4 pixels per byte
  // Byte order: right-to-left (byte[0] = rightmost group)
  // Pixel order within byte: left-to-right (lowest x in lowest bits)
  const bytesPerRow = width / 4;
  const packed = new Uint8Array(bytesPerRow * height);

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width;
    for (let byteIdx = 0; byteIdx < bytesPerRow; byteIdx++) {
      const groupStart = (bytesPerRow - 1 - byteIdx) * 4;
      const p0 = colorIndex[rowOffset + groupStart];
      const p1 = colorIndex[rowOffset + groupStart + 1];
      const p2 = colorIndex[rowOffset + groupStart + 2];
      const p3 = colorIndex[rowOffset + groupStart + 3];
      packed[y * bytesPerRow + byteIdx] = p0 | (p1 << 2) | (p2 << 4) | (p3 << 6);
    }
  }
  return packed;
}

export function splitBlocks(packed, blockSize = 2000) {
  const blocks = [];
  for (let offset = 0; offset < packed.length; offset += blockSize) {
    blocks.push(packed.slice(offset, offset + blockSize));
  }
  return blocks;
}

export function compressBlocks(blocks) {
  return blocks.map(block => lzo1x1Compress(block));
}

export function splitFragments(compressedBlock, fragmentSize = 250) {
  const fragments = [];
  for (let offset = 0; offset < compressedBlock.length; offset += fragmentSize) {
    fragments.push(compressedBlock.slice(offset, offset + fragmentSize));
  }
  return fragments;
}

export function prepareImageData(imgElement, width, height) {
  const colorIndex = imageToColorIndex(imgElement, width, height);
  const packed = packHorizontal(colorIndex, width, height);
  const blocks = splitBlocks(packed);
  const compressedBlocks = compressBlocks(blocks);
  return compressedBlocks;
}
