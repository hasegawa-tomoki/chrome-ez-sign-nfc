// NFC E-Paper APDU Commands
// Based on docs/EPaperNFCProtocol.md

import { splitFragments } from './image.js';

function toHex(data) {
  return Array.from(data).map(b => b.toString(16).padStart(2, '0')).join(' ');
}

// Application Identifier
const AID = new Uint8Array([0xD2, 0x76, 0x00, 0x00, 0x85, 0x01, 0x01]);

// APDU: SELECT AID
const SELECT_AID = new Uint8Array([
  0x00, 0xA4, 0x04, 0x00, // CLA INS P1 P2
  0x07,                     // Lc = 7
  ...AID
]);

// APDU: Authentication (password: 0x20091210)
const AUTH = new Uint8Array([
  0x00, 0x20, 0x00, 0x01, // CLA INS P1 P2
  0x04,                     // Lc = 4
  0x20, 0x09, 0x12, 0x10   // Password
]);

// APDU: Get Device Information
const GET_DEVICE_INFO = new Uint8Array([
  0x00, 0xD1, 0x00, 0x00, 0x00 // CLA INS P1 P2 Le
]);

export class EPaper {
  #nfc;
  #log;

  constructor(nfc14443a, logFn) {
    this.#nfc = nfc14443a;
    this.#log = logFn || (() => {});
  }

  #checkSw(response, description) {
    if (response.length < 2) {
      throw new Error(`${description}: response too short (${response.length} bytes)`);
    }
    const sw1 = response[response.length - 2];
    const sw2 = response[response.length - 1];
    if (sw1 !== 0x90 || sw2 !== 0x00) {
      throw new Error(`${description} failed: SW=0x${sw1.toString(16).padStart(2, '0')}${sw2.toString(16).padStart(2, '0')}`);
    }
    return response.slice(0, response.length - 2);
  }

  async selectAid() {
    this.#log('SELECT AID: D2760000850101');
    const resp = await this.#nfc.transceive(SELECT_AID);
    this.#log(`SELECT AID response: ${toHex(resp)}`);
    this.#checkSw(resp, 'SELECT AID');
  }

  async authenticate() {
    this.#log('AUTH');
    const resp = await this.#nfc.transceive(AUTH);
    this.#log(`AUTH response: ${toHex(resp)}`);
    this.#checkSw(resp, 'AUTH');
  }

  async getDeviceInfo() {
    this.#log('GET DEVICE INFO');
    const resp = await this.#nfc.transceive(GET_DEVICE_INFO);
    this.#log(`DEVICE INFO response: ${toHex(resp)}`);
    const data = this.#checkSw(resp, 'GET DEVICE INFO');
    return this.#parseDeviceInfo(data);
  }

  async sendImageData(compressedBlocks, onProgress) {
    let totalFragments = 0;
    const blockFragments = compressedBlocks.map(block => {
      const frags = splitFragments(block);
      totalFragments += frags.length;
      return frags;
    });

    let sentFragments = 0;
    for (let blockIdx = 0; blockIdx < blockFragments.length; blockIdx++) {
      const fragments = blockFragments[blockIdx];
      for (let fragIdx = 0; fragIdx < fragments.length; fragIdx++) {
        const isLastFragment = fragIdx === fragments.length - 1;
        const p2 = isLastFragment ? 0x01 : 0x00;
        const fragment = fragments[fragIdx];
        const lc = fragment.length + 2;

        const apdu = new Uint8Array(5 + lc);
        apdu[0] = 0xF0; // CLA
        apdu[1] = 0xD3; // INS
        apdu[2] = 0x00; // P1
        apdu[3] = p2;
        apdu[4] = lc;
        apdu[5] = blockIdx;
        apdu[6] = fragIdx;
        apdu.set(fragment, 7);

        this.#log(`SEND IMAGE block=${blockIdx} frag=${fragIdx}/${fragments.length - 1} (${fragment.length}B) p2=0x${p2.toString(16).padStart(2, '0')}`);
        const resp = await this.#nfc.transceive(apdu);
        this.#checkSw(resp, `SEND IMAGE block=${blockIdx} frag=${fragIdx}`);

        sentFragments++;
        if (onProgress) onProgress(sentFragments, totalFragments);
      }
    }
    this.#log(`Image data sent: ${compressedBlocks.length} blocks, ${totalFragments} fragments`);
  }

  async refreshDisplay() {
    // Non-blocking mode (P2=0x80) because RC-S380 max timeout (~6.5s)
    // is shorter than e-paper refresh time (10-20s)
    const refreshApdu = new Uint8Array([0xF0, 0xD4, 0x85, 0x80, 0x00]);
    this.#log('REFRESH DISPLAY (non-blocking)');
    const resp = await this.#nfc.transceive(refreshApdu);
    this.#log(`REFRESH response: ${toHex(resp)}`);
    this.#checkSw(resp, 'REFRESH DISPLAY');

    // Poll for refresh completion
    const confirmApdu = new Uint8Array([0xF0, 0xDE, 0x00, 0x00, 0x01]);
    for (let i = 0; i < 60; i++) {
      await new Promise(r => setTimeout(r, 500));
      this.#log(`CONFIRM REFRESH (poll ${i + 1})`);
      const confirmResp = await this.#nfc.transceive(confirmApdu);
      const data = this.#checkSw(confirmResp, 'CONFIRM REFRESH');
      if (data.length > 0 && data[0] === 0x00) {
        this.#log('Refresh complete');
        return;
      }
      this.#log(`Refresh in progress (status=0x${data[0]?.toString(16) ?? '??'})`);
    }
    throw new Error('Refresh timed out after 30 seconds');
  }

  #parseDeviceInfo(data) {
    const info = {};
    let offset = 0;

    while (offset + 2 <= data.length) {
      const tag = data[offset];
      const length = data[offset + 1];
      if (offset + 2 + length > data.length) break;
      const value = data.slice(offset + 2, offset + 2 + length);
      offset += 2 + length;

      switch (tag) {
        case 0xA0: {
          // Display info: unknown(1) + numberOfColors(1) + unknown(1) + heightInBits(2 BE) + width(2 BE)
          if (value.length >= 7) {
            const numberOfColors = value[1];
            const heightInBits = (value[3] << 8) | value[4];
            const width = (value[5] << 8) | value[6];
            const bpp = (numberOfColors === 0x07) ? 2 : 1;
            info.width = width;
            info.height = heightInBits / bpp;
            info.bpp = bpp;
            info.colors = bpp === 2 ? 4 : 2;
            info.numberOfColorsRaw = numberOfColors;
          }
          break;
        }
        case 0xA1: {
          // Orientation: imageOrientation(1) + unknown(6)
          if (value.length >= 1) {
            info.orientation = value[0];
            info.orientationText = value[0] === 0x00 ? 'Rotated 90°' : 'Normal';
          }
          break;
        }
        case 0xC0: {
          // Device name: Char[10]
          info.name = new TextDecoder().decode(value).replace(/\0/g, '');
          break;
        }
        case 0xC1: {
          // UID: UInt32 BE
          if (value.length >= 4) {
            info.deviceUid = ((value[0] << 24) | (value[1] << 16) | (value[2] << 8) | value[3]) >>> 0;
          }
          break;
        }
        default: {
          this.#log(`Unknown TLV tag: 0x${tag.toString(16)}, length=${length}, value=${toHex(value)}`);
          break;
        }
      }
    }

    return info;
  }
}
