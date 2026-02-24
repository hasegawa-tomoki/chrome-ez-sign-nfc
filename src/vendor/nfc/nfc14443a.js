// ISO 14443-A Activation and ISO-DEP (ISO 14443-4) Transport
//
// ISO 14443 protocol details from public sources:
//   - ISO/IEC 14443-3: REQA, anti-collision, SELECT commands
//   - ISO/IEC 14443-4: RATS, ATS, I-Block/R-Block/S-Block encoding
//   - NXP AN10834: MIFARE ISO/IEC 14443 PICC Selection (application note)
//
// Port-100 InSetProtocol parameters verified against:
//   - aruneko/WebUSB-RC-S380 (MIT) — identical default parameter set
//   - aruneko/WebUSB-MyNumberCard (MIT) — Type B variant
//
// Port-100 InSetRF register values follow the communication type pattern
// observed across independent MIT-licensed implementations:
//   Type F: [01 01 0F 01] (saturday06/webusb-felica)
//   Type A: [02 03 0F 03]
//   Type B: [03 07 0F 07] (aruneko/WebUSB-MyNumberCard, MIT)

function toHex(data) {
  return Array.from(data).map(b => b.toString(16).padStart(2, '0')).join(' ');
}

// InSetRF: RF communication parameters for 106 kbps Type A
const RF_106A = new Uint8Array([0x02, 0x03, 0x0F, 0x03]);

// InSetProtocol: default parameter set (key-value pairs)
// Resets all protocol options to known state before configuring for a
// specific NFC technology. Parameter IDs and defaults confirmed in
// aruneko/WebUSB-RC-S380 (MIT).
const PROTOCOL_DEFAULTS = new Uint8Array([
  0x00, 0x18, // initial_guard_time = 24
  0x01, 0x01, // add_crc = 1
  0x02, 0x01, // check_crc = 1
  0x03, 0x00, // multi_card = 0
  0x04, 0x00, // add_parity = 0
  0x05, 0x00, // check_parity = 0
  0x06, 0x00, // bitwise_anticoll = 0
  0x07, 0x08, // last_byte_bit_count = 8
  0x08, 0x00, // mifare_crypto = 0
  0x09, 0x00, // add_sof = 0
  0x0A, 0x00, // check_sof = 0
  0x0B, 0x00, // add_eof = 0
  0x0C, 0x00, // check_eof = 0
  0x0E, 0x04, // deaf_time = 4
  0x0F, 0x00, // continuous_receive_mode = 0
  0x10, 0x00, // min_len_for_crm = 0
  0x11, 0x00, // type_1_tag_rrdd = 0
  0x12, 0x00, // rfca = 0
  0x13, 0x06, // guard_time = 6
]);

// SENS_REQ (REQA) overrides per ISO 14443-3:
//   - REQA is a 7-bit short frame → last_byte_bit_count = 7
//   - No CRC on REQA/ATQA → add_crc = 0, check_crc = 0
//   - Parity is used → check_parity = 1
const PROTOCOL_SENS = new Uint8Array([
  0x01, 0x00, // add_crc = 0
  0x02, 0x00, // check_crc = 0
  0x05, 0x01, // check_parity = 1
  0x00, 0x06, // initial_guard_time = 6
  0x07, 0x07, // last_byte_bit_count = 7
]);

// Anti-collision (SDD) overrides per ISO 14443-3:
//   - Full byte frames with parity
const PROTOCOL_SDD = new Uint8Array([
  0x04, 0x01, // add_parity = 1
  0x07, 0x08, // last_byte_bit_count = 8
]);

// SELECT / RATS overrides per ISO 14443-3:
//   - CRC-A is appended and checked
const PROTOCOL_WITH_CRC = new Uint8Array([
  0x01, 0x01, // add_crc = 1
  0x02, 0x01, // check_crc = 1
]);

// FSC (Frame Size for Card) lookup from FSCI value (ISO 14443-4 Table 6)
const FSC_TABLE = [16, 24, 32, 40, 48, 64, 96, 128, 256];

export class NFC14443A {
  #rcs380;
  #log;
  #uid;
  #ats;
  #fsc;
  #pni;

  constructor(rcs380, logFn) {
    this.#rcs380 = rcs380;
    this.#log = logFn || (() => {});
    this.#pni = 0;
    this.#fsc = 64;
  }

  get uid() { return this.#uid; }
  get ats() { return this.#ats; }

  // Extract tag response from InCommRF response payload.
  // Port-100 InCommRF response format:
  //   [status: 4 bytes LE] [skip: 1 byte] [tag data...]
  // Status 0 = success, 0x80000000 = timeout.
  #extractTagData(response) {
    this.#log(`  InCommRF raw (${response.length} bytes): ${toHex(response)}`);

    if (response.length < 4) {
      throw new Error(`InCommRF response too short: ${response.length} bytes`);
    }
    const status = response[0] | (response[1] << 8) | (response[2] << 16) | (response[3] << 24);
    if (status !== 0) {
      const msg = status === 0x80000000 ? 'タイムアウト (タグが検出されません)' :
                  `status=0x${status.toString(16).padStart(8, '0')}`;
      throw new Error(`InCommRF error: ${msg}`);
    }
    if (response.length < 6) {
      throw new Error(`InCommRF response has no tag data (${response.length} bytes)`);
    }
    return response.slice(5);
  }

  // ISO 14443-A activation: REQA → SDD → SELECT → RATS
  async activate() {
    // Step 1: Configure RF for 106 kbps Type A
    this.#log('InSetRF(106A): 02 03 0F 03');
    await this.#rcs380.inSetRf(RF_106A);

    // Step 2: Set protocol defaults
    this.#log('InSetProtocol(defaults)');
    await this.#rcs380.inSetProtocol(PROTOCOL_DEFAULTS);

    // Step 3: Override for SENS_REQ (7-bit short frame, no CRC)
    this.#log('InSetProtocol(SENS overrides)');
    await this.#rcs380.inSetProtocol(PROTOCOL_SENS);

    // Step 4: Enable RF field
    this.#log('SwitchRF(on)');
    await this.#rcs380.switchRf(true);

    // Step 5: SENS_REQ (REQA = 0x26, ISO 14443-3 Section 6.3.1)
    this.#log('SENS_REQ (0x26)');
    const sensResp = await this.#rcs380.inCommRf(new Uint8Array([0x26]), 310);
    const sensData = this.#extractTagData(sensResp);
    this.#log(`ATQA: ${toHex(sensData)}`);

    // Step 6: Anti-collision SDD_REQ (ISO 14443-3 Section 6.4)
    this.#log('InSetProtocol(SDD: add_parity=1, bits=8)');
    await this.#rcs380.inSetProtocol(PROTOCOL_SDD);

    this.#log('SDD_REQ cascade level 1 (93 20)');
    const sddResp = await this.#rcs380.inCommRf(new Uint8Array([0x93, 0x20]), 310);
    const sddData = this.#extractTagData(sddResp);
    const uid4 = sddData.slice(0, 4);
    const bcc = sddData[4];
    this.#log(`UID: ${toHex(uid4)}, BCC: 0x${bcc.toString(16)}`);

    const calcBcc = uid4[0] ^ uid4[1] ^ uid4[2] ^ uid4[3];
    if (calcBcc !== bcc) {
      this.#log(`WARNING: BCC mismatch (calc=0x${calcBcc.toString(16)}, got=0x${bcc.toString(16)})`);
    }

    // Step 7: SELECT (SEL_REQ, ISO 14443-3 Section 6.4.2) — enable CRC
    this.#log('InSetProtocol(CRC on)');
    await this.#rcs380.inSetProtocol(PROTOCOL_WITH_CRC);

    const selReq = new Uint8Array([0x93, 0x70, uid4[0], uid4[1], uid4[2], uid4[3], bcc]);
    this.#log(`SEL_REQ: ${toHex(selReq)}`);
    const selResp = await this.#rcs380.inCommRf(selReq, 310);
    const selData = this.#extractTagData(selResp);
    const sak = selData[0];
    this.#log(`SAK: 0x${sak.toString(16)}`);

    // SAK bit 3 (0x04) = cascade, bit 6 (0x20) = ISO-DEP capable
    if (sak & 0x04) {
      this.#log('WARNING: Cascade bit set — multi-level UID not implemented.');
    }
    if (!(sak & 0x20)) {
      throw new Error(`Tag does not support ISO-DEP (SAK=0x${sak.toString(16)})`);
    }

    // Step 8: RATS (ISO 14443-4 Section 5.6.1)
    // Param: FSDI=7 (FSD=128) | CID=0 → 0x70
    const rats = new Uint8Array([0xE0, 0x70]);
    this.#log(`RATS: ${toHex(rats)}`);
    const ratsResp = await this.#rcs380.inCommRf(rats, 1000);
    const ratsData = this.#extractTagData(ratsResp);
    this.#log(`ATS: ${toHex(ratsData)}`);

    this.#ats = ratsData;
    this.#uid = uid4;

    // Parse FSCI from ATS T0 byte (ISO 14443-4 Section 5.6.1.2)
    if (ratsData.length >= 2) {
      const t0 = ratsData[1];
      const fsci = t0 & 0x0F;
      this.#fsc = FSC_TABLE[Math.min(fsci, FSC_TABLE.length - 1)];
      this.#log(`FSC: ${this.#fsc} bytes (FSCI=${fsci})`);
    }

    this.#pni = 0;
    return { uid: uid4, sak, ats: ratsData };
  }

  // ISO-DEP transceive with host-side chaining (ISO 14443-4 Section 7.5.1)
  async transceive(apdu, timeoutMs = 5000) {
    // Max INF size = FSC - PCB(1) - CRC(2)
    const maxInf = this.#fsc - 3;

    if (apdu.length <= maxInf) {
      return await this.#sendIBlock(apdu, false, timeoutMs);
    }

    // Host-side chaining: split APDU into chunks
    this.#log(`Host chaining: APDU ${apdu.length}B > maxINF ${maxInf}B`);
    let offset = 0;
    while (offset < apdu.length) {
      const remaining = apdu.length - offset;
      const chunkSize = Math.min(remaining, maxInf);
      const chunk = apdu.slice(offset, offset + chunkSize);
      const isLast = (offset + chunkSize >= apdu.length);

      if (!isLast) {
        // I-Block with chaining bit set (PCB bit 5 = 1)
        const pcb = 0x12 | this.#pni;
        const iBlock = new Uint8Array(1 + chunk.length);
        iBlock[0] = pcb;
        iBlock.set(chunk, 1);

        this.#log(`I-Block TX (chained): ${toHex(iBlock)}`);
        const resp = await this.#rcs380.inCommRf(iBlock, timeoutMs);
        const data = this.#extractTagData(resp);

        // Expect R(ACK): PCB bits 7-6 = 10
        const respPcb = data[0];
        this.#log(`R(ACK) RX PCB: 0x${respPcb.toString(16)}`);
        if ((respPcb & 0xE0) !== 0xA0) {
          throw new Error(`Expected R(ACK), got PCB=0x${respPcb.toString(16)}`);
        }
        this.#pni = (this.#pni + 1) & 1;
      } else {
        return await this.#sendIBlock(chunk, false, timeoutMs);
      }

      offset += chunkSize;
    }
  }

  async #sendIBlock(inf, chaining, timeoutMs) {
    // I-Block PCB: 0000 CH 0 1 BN (ISO 14443-4 Section 7.1)
    const pcb = 0x02 | this.#pni | (chaining ? 0x10 : 0);
    const iBlock = new Uint8Array(1 + inf.length);
    iBlock[0] = pcb;
    iBlock.set(inf, 1);

    this.#log(`I-Block TX: ${toHex(iBlock)}`);
    let resp = await this.#rcs380.inCommRf(iBlock, timeoutMs);
    let data = this.#extractTagData(resp);

    // Handle S(WTX) — card requesting more processing time (ISO 14443-4 Section 7.3)
    while (data.length >= 2 && (data[0] & 0xF0) === 0xF0) {
      const wtxm = data[1] & 0x3F;
      this.#log(`S(WTX) request: WTXM=${wtxm}, sending response`);
      const wtxResp = new Uint8Array([0xF2, wtxm]);
      resp = await this.#rcs380.inCommRf(wtxResp, timeoutMs);
      data = this.#extractTagData(resp);
    }

    const respPcb = data[0];
    this.#log(`I-Block RX PCB: 0x${respPcb.toString(16)}`);
    this.#pni = (this.#pni + 1) & 1;

    // Verify I-Block: PCB bits 7-6 = 00
    if ((respPcb & 0xC0) !== 0x00) {
      throw new Error(`Unexpected PCB type: 0x${respPcb.toString(16)}`);
    }

    let responseData = data.slice(1);

    // Handle card-side chaining (PCB bit 5 = 1)
    if (respPcb & 0x10) {
      responseData = await this.#handleCardChaining(responseData);
    }

    return responseData;
  }

  async #handleCardChaining(accumulated) {
    let result = accumulated;
    let chaining = true;

    while (chaining) {
      // Send R(ACK) to request next chain block
      const rack = new Uint8Array([0xA2 | this.#pni]);
      this.#log(`R(ACK): ${toHex(rack)}`);
      const resp = await this.#rcs380.inCommRf(rack, 5000);
      const data = this.#extractTagData(resp);

      const pcb = data[0];
      this.#pni = (this.#pni + 1) & 1;
      result = concatArrays(result, data.slice(1));
      chaining = !!(pcb & 0x10);
    }

    return result;
  }
}

function concatArrays(a, b) {
  const result = new Uint8Array(a.length + b.length);
  result.set(a);
  result.set(b, a.length);
  return result;
}
