// RC-S380 (PaSoRi) Port-100 Protocol Driver for WebUSB
//
// Port-100 protocol information derived from:
//   - aruneko/WebUSB-RC-S380 (MIT) — TypeScript WebUSB driver
//   - saturday06/webusb-felica — WebUSB FeliCa demo with full frame hex dumps
//   - Sony RC-S380/S datasheet (public)
//   - USB descriptor analysis of the physical device

const VENDOR_ID = 0x054C;  // Sony Corporation
const PRODUCT_ID = 0x06C3; // RC-S380/S
const CONFIGURATION = 1;
const INTERFACE_NUM = 0;
const ENDPOINT_OUT = 2;
const ENDPOINT_IN = 1;
const MAX_RECV_SIZE = 290;

// Port-100 command codes (host → device direction = 0xD6)
const CMD_IN_SET_RF = 0x00;
const CMD_IN_SET_PROTOCOL = 0x02;
const CMD_IN_COMM_RF = 0x04;
const CMD_SWITCH_RF = 0x06;
const CMD_SET_COMMAND_TYPE = 0x2A;

// ACK packet (fixed 6 bytes)
const ACK = new Uint8Array([0x00, 0x00, 0xFF, 0x00, 0xFF, 0x00]);

function toHex(data) {
  return Array.from(data).map(b => b.toString(16).padStart(2, '0')).join(' ');
}

// Build a Port-100 extended-length frame.
//
// Frame structure:
//   [00 00 FF FF FF] LEN_LO LEN_HI LEN_CHK [D6 CMD payload...] DATA_CHK [00]
//   preamble(5)       length(2)    chk(1)   data(2+N)           chk(1)  post(1)
function buildFrame(commandCode, payload) {
  const dataLen = 2 + payload.length;
  const lenLo = dataLen & 0xFF;
  const lenHi = (dataLen >> 8) & 0xFF;
  const lenChk = (0x100 - (lenLo + lenHi)) & 0xFF;

  const data = new Uint8Array(2 + payload.length);
  data[0] = 0xD6; // host → device
  data[1] = commandCode;
  data.set(payload, 2);

  const dataChk = (0x100 - data.reduce((s, b) => s + b, 0)) & 0xFF;

  const frame = new Uint8Array(8 + data.length + 2);
  frame[0] = 0x00; // preamble
  frame[1] = 0x00; // start of packet
  frame[2] = 0xFF;
  frame[3] = 0xFF; // extended length marker
  frame[4] = 0xFF;
  frame[5] = lenLo;
  frame[6] = lenHi;
  frame[7] = lenChk;
  frame.set(data, 8);
  frame[8 + data.length] = dataChk;
  frame[8 + data.length + 1] = 0x00; // postamble

  return frame;
}

// Parse a Port-100 response frame.
// Response direction byte = 0xD7, response code = command code + 1.
function parseResponse(raw, expectedCommandCode) {
  if (raw[0] !== 0x00 || raw[1] !== 0x00 || raw[2] !== 0xFF) {
    if (raw.length === 6 && raw[3] === 0x00 && raw[4] === 0xFF && raw[5] === 0x00) {
      return { type: 'ack' };
    }
    throw new Error(`Invalid frame header: ${toHex(raw.slice(0, 6))}`);
  }

  if (raw[3] !== 0xFF || raw[4] !== 0xFF) {
    throw new Error(`Expected extended frame, got: ${toHex(raw.slice(0, 6))}`);
  }

  const lenLo = raw[5];
  const lenHi = raw[6];
  const dataLen = lenLo | (lenHi << 8);

  const direction = raw[8];
  if (direction !== 0xD7) {
    throw new Error(`Expected response direction 0xD7, got 0x${direction.toString(16)}`);
  }

  const responseCode = raw[9];
  if (responseCode !== (expectedCommandCode + 1)) {
    throw new Error(`Expected response code 0x${(expectedCommandCode + 1).toString(16)}, got 0x${responseCode.toString(16)}`);
  }

  const payload = raw.slice(10, 8 + dataLen);
  return { type: 'response', payload };
}

export class RCS380 {
  #device;
  #log;

  constructor(device, logFn) {
    this.#device = device;
    this.#log = logFn || (() => {});
  }

  static async connect(logFn) {
    const device = await navigator.usb.requestDevice({
      filters: [{ vendorId: VENDOR_ID, productId: PRODUCT_ID }]
    });
    await device.open();
    await device.selectConfiguration(CONFIGURATION);
    await device.claimInterface(INTERFACE_NUM);
    return new RCS380(device, logFn);
  }

  async #write(data) {
    this.#log(`>> ${toHex(data)}`);
    await this.#device.transferOut(ENDPOINT_OUT, data);
  }

  async #read() {
    const result = await this.#device.transferIn(ENDPOINT_IN, MAX_RECV_SIZE);
    const data = new Uint8Array(result.data.buffer);
    this.#log(`<< ${toHex(data)}`);
    return data;
  }

  async #sendCommand(commandCode, payload) {
    const frame = buildFrame(commandCode, payload);
    await this.#write(frame);

    // Read ACK
    const ackData = await this.#read();
    if (ackData.length < 6 || ackData[3] !== 0x00 || ackData[4] !== 0xFF) {
      throw new Error(`Expected ACK, got: ${toHex(ackData)}`);
    }

    // Read response
    const respData = await this.#read();
    const parsed = parseResponse(respData, commandCode);
    if (parsed.type !== 'response') {
      throw new Error(`Expected response frame, got: ${parsed.type}`);
    }
    return parsed.payload;
  }

  async initDevice() {
    // Send ACK to reset device state
    await this.#write(ACK);
    await new Promise(r => setTimeout(r, 100));

    // SetCommandType(1) — select command format
    this.#log('SetCommandType(1)');
    await this.#sendCommand(CMD_SET_COMMAND_TYPE, new Uint8Array([0x01]));

    // SwitchRF off twice to ensure clean state
    this.#log('SwitchRF(off)');
    await this.switchRf(false);
    this.#log('SwitchRF(off) again');
    await this.switchRf(false);
  }

  async switchRf(on) {
    await this.#sendCommand(CMD_SWITCH_RF, new Uint8Array([on ? 0x01 : 0x00]));
  }

  async inSetRf(params) {
    const resp = await this.#sendCommand(CMD_IN_SET_RF, params);
    if (resp.length > 0 && resp[0] !== 0x00) {
      throw new Error(`InSetRF failed: status=0x${resp[0].toString(16)}`);
    }
  }

  async inSetProtocol(params) {
    const resp = await this.#sendCommand(CMD_IN_SET_PROTOCOL, params);
    if (resp.length > 0 && resp[0] !== 0x00) {
      throw new Error(`InSetProtocol failed: status=0x${resp[0].toString(16)}, params=${toHex(params)}`);
    }
  }

  async inCommRf(data, timeoutMs) {
    // InCommRF payload: timeout (2 bytes LE) + RF data
    const timeout = Math.min(Math.round(timeoutMs), 0xFFFF);
    const payload = new Uint8Array(2 + data.length);
    payload[0] = timeout & 0xFF;
    payload[1] = (timeout >> 8) & 0xFF;
    payload.set(data, 2);
    return await this.#sendCommand(CMD_IN_COMM_RF, payload);
  }

  async disconnect() {
    try {
      await this.switchRf(false);
    } catch (e) { /* ignore */ }
    try {
      await this.#write(ACK);
    } catch (e) { /* ignore */ }
    await this.#device.releaseInterface(INTERFACE_NUM);
    await this.#device.close();
  }
}
