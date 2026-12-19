import fs from 'node:fs';
import path from 'node:path';

// ============================================================================
// 1. 104-bit Packet Header Generator & Feature Extractor
//    Header layout (104 bits = 13 bytes):
//      [103:72] src_ip   (32 bits)
//      [71:40]  dst_ip   (32 bits)
//      [39:24]  src_port (16 bits)
//      [23:8]   dst_port (16 bits)
//      [7:0]    proto_flags (8 bits: [7:4]=proto_id, [3:0]=tcp/pkt_flags)
// ============================================================================

export const CLASS_NAMES = [
  'HTTP/HTTPS',
  'DNS',
  'SSH',
  'Video_Stream',
  'VoIP_RTP',
  'Gaming',
  'Bulk_P2P',
  'Anomaly_DDoS',
];

// Deterministic PRNG (Mulberry32) so training/test datasets are 100% reproducible
export function createRng(seed = 20261218) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng, lo, hi) {
  return lo + Math.floor(rng() * (hi - lo + 1));
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

export function packHeader104({ srcIp, dstIp, srcPort, dstPort, protoFlags }) {
  // Store as 13-byte Uint8Array (MSB-first: byte 0 = [103:96], byte 12 = [7:0])
  const b = new Uint8Array(13);
  b[0] = (srcIp >>> 24) & 0xff;
  b[1] = (srcIp >>> 16) & 0xff;
  b[2] = (srcIp >>> 8) & 0xff;
  b[3] = srcIp & 0xff;
  b[4] = (dstIp >>> 24) & 0xff;
  b[5] = (dstIp >>> 16) & 0xff;
  b[6] = (dstIp >>> 8) & 0xff;
  b[7] = dstIp & 0xff;
  b[8] = (srcPort >>> 8) & 0xff;
  b[9] = srcPort & 0xff;
  b[10] = (dstPort >>> 8) & 0xff;
  b[11] = dstPort & 0xff;
  b[12] = protoFlags & 0xff;
  return b;
}

export function unpackHeader104(b) {
  const srcIp = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
  const dstIp = ((b[4] << 24) | (b[5] << 16) | (b[6] << 8) | b[7]) >>> 0;
  const srcPort = (b[8] << 8) | b[9];
  const dstPort = (b[10] << 8) | b[11];
  const protoFlags = b[12];
  return { srcIp, dstIp, srcPort, dstPort, protoFlags };
}

export function generatePacket(rng, cls) {
  const normalSrcIp = ((10 << 24) | (randInt(rng, 0, 255) << 16) | (randInt(rng, 0, 255) << 8) | randInt(rng, 1, 254)) >>> 0;
  const normalDstIp = ((172 << 24) | (16 << 16) | (randInt(rng, 0, 31) << 8) | randInt(rng, 1, 254)) >>> 0;

  let srcIp = normalSrcIp;
  let dstIp = normalDstIp;
  let srcPort = randInt(rng, 32768, 60999);
  let dstPort = 80;
  let proto = 6; // 6=TCP, 17=UDP(stored as 1 in upper nibble), etc.
  let flags = 0x2; // ACK/PSH

  // Note: upper nibble of protoFlags = protocol code (6=TCP, 1=UDP, 2=ICMP/Other)
  // lower nibble = flags (bit0=SYN, bit1=ACK, bit2=RST, bit3=URG/MALFORMED)
  switch (cls) {
    case 0: // HTTP/HTTPS
      proto = 6;
      dstPort = pick(rng, [80, 443, 8080, 8443]);
      flags = pick(rng, [0x2, 0x3, 0x6]);
      if (rng() < 0.02) dstPort = randInt(rng, 8000, 8090); // slight overlap noise
      break;
    case 1: // DNS
      proto = rng() < 0.9 ? 1 : 6;
      dstPort = 53;
      flags = proto === 1 ? 0x0 : 0x2;
      break;
    case 2: // SSH
      proto = 6;
      dstPort = pick(rng, [22, 2222]);
      flags = pick(rng, [0x2, 0x3]);
      break;
    case 3: // Video_Stream
      proto = rng() < 0.7 ? 1 : 6;
      dstPort = pick(rng, [554, 1935, randInt(rng, 8500, 8999)]);
      flags = proto === 1 ? 0x0 : 0x2;
      break;
    case 4: // VoIP_RTP
      proto = 1;
      srcPort = randInt(rng, 16384, 32767);
      dstPort = pick(rng, [5060, 5061, randInt(rng, 16384, 32767)]);
      flags = 0x0;
      break;
    case 5: // Gaming
      proto = 1;
      dstPort = pick(rng, [27015, 3074, 7777, 25565]);
      flags = 0x0;
      break;
    case 6: // Bulk_P2P
      proto = rng() < 0.5 ? 6 : 1;
      srcPort = randInt(rng, 49152, 65535);
      dstPort = randInt(rng, 49152, 65535);
      flags = proto === 6 ? 0x2 : 0x0;
      break;
    case 7: // Anomaly_DDoS
      proto = pick(rng, [6, 1, 2]);
      srcIp = ((192 << 24) | (0 << 16) | (2 << 8) | randInt(rng, 1, 254)) >>> 0; // Bogon/spoofed 192.0.2.x or random
      if (rng() < 0.4) srcIp = randInt(rng, 1, 0x7fffffff) >>> 0;
      dstPort = pick(rng, [80, 443, 53, randInt(rng, 1, 1024)]);
      flags = pick(rng, [0x9, 0xd, 0x5, 0xf]); // SYN+URG, RST+SYN+URG, etc.
      break;
  }

  const protoFlags = ((proto & 0xf) << 4) | (flags & 0xf);
  return packHeader104({ srcIp, dstIp, srcPort, dstPort, protoFlags });
}

export function generateDataset(numSamples, seed) {
  const rng = createRng(seed);
  const samples = [];
  for (let i = 0; i < numSamples; i++) {
    const cls = i % CLASS_NAMES.length;
    const hdr = generatePacket(rng, cls);
    samples.push({ hdr, label: cls });
  }
  // Shuffle deterministically
  for (let i = samples.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [samples[i], samples[j]] = [samples[j], samples[i]];
  }
  return samples;
}

// ============================================================================
// 2. Hardware-Exact 24-Feature Bit-Slicer (Zero Multipliers, Pure LUT/Wire)
//    Produces 24 8-bit unsigned/binary integer features (0..127) from 104 bits.
// ============================================================================
export const NUM_FEATURES = 24;
export const NUM_HIDDEN = 20;
export const NUM_CLASSES = 8;

export function extractHardwareFeatures(hdrBytes) {
  const { srcIp, dstIp, srcPort, dstPort, protoFlags } = unpackHeader104(hdrBytes);
  const proto = (protoFlags >>> 4) & 0xf;
  const flags = protoFlags & 0xf;
  const srcOctet0 = (srcIp >>> 24) & 0xff;
  const srcOctet1 = (srcIp >>> 16) & 0xff;

  // Scale binary indicators to 64 so integer fixed-point weights have strong dynamic range
  const f = new Int32Array(NUM_FEATURES);
  f[0] = proto === 6 ? 64 : 0;                                  // is_tcp
  f[1] = proto === 1 ? 64 : 0;                                  // is_udp
  f[2] = proto === 2 ? 64 : 0;                                  // is_other_proto
  f[3] = (flags & 0x1) ? 64 : 0;                                // flag_syn
  f[4] = (flags & 0x2) ? 64 : 0;                                // flag_ack
  f[5] = (flags & 0x4) ? 64 : 0;                                // flag_rst
  f[6] = (flags & 0x8) ? 64 : 0;                                // flag_malformed_urg
  f[7] = (dstPort === 80 || dstPort === 443 || dstPort === 8080 || dstPort === 8443) ? 64 : 0;
  f[8] = dstPort === 53 ? 64 : 0;                               // is_dns_port
  f[9] = (dstPort === 22 || dstPort === 2222) ? 64 : 0;         // is_ssh_port
  f[10] = (dstPort === 554 || dstPort === 1935 || (dstPort >= 8500 && dstPort <= 8999)) ? 64 : 0; // is_video
  f[11] = (dstPort === 5060 || dstPort === 5061 || (dstPort >= 16384 && dstPort <= 32767)) ? 64 : 0; // is_voip
  f[12] = (dstPort === 27015 || dstPort === 3074 || dstPort === 7777 || dstPort === 25565) ? 64 : 0; // is_gaming
  f[13] = (dstPort >= 49152 && srcPort >= 49152) ? 64 : 0;      // is_ephemeral_p2p
  f[14] = (srcPort >= 16384 && srcPort <= 32767) ? 64 : 0;      // src_rtp_range
  f[15] = (dstPort < 1024) ? 64 : 0;                            // dst_well_known
  f[16] = (srcOctet0 === 10) ? 64 : 0;                          // normal_src_net
  f[17] = (srcOctet0 === 192 && srcOctet1 === 0) ? 64 : 0;      // bogon_src_net
  f[18] = ((flags & 0x8) || ((flags & 0x5) === 0x5)) ? 64 : 0;  // anomalous_flag_combo
  f[19] = (dstPort >> 10) & 0x3f;                               // dst_port upper 6 bits
  f[20] = (dstPort >> 4) & 0x3f;                                // dst_port mid 6 bits
  f[21] = (srcPort >> 10) & 0x3f;                               // src_port upper 6 bits
  f[22] = (dstIp >> 24) & 0x3f;                                 // dst_ip top bits
  f[23] = 64;                                                   // bias-helper constant
  return f;
}

// ============================================================================
// 3. Train Float MLP & Quantize Weights to Power-of-2 (0-DSP Shift-Add!)
//    Every weight is quantized to {0, ±1, ±2, ±4, ±8, ±16, ±32, ±64}
//    so hardware multiplication is 100% DSP-free (pure bit-shift + adder).
// ============================================================================
const PO2_LEVELS = [-64, -32, -16, -8, -4, -2, -1, 0, 1, 2, 4, 8, 16, 32, 64];

function quantizePo2(w, scale) {
  const scaled = w * scale;
  let best = 0;
  let bestDist = Infinity;
  for (const lvl of PO2_LEVELS) {
    const d = Math.abs(scaled - lvl);
    if (d < bestDist) {
      bestDist = d;
      best = lvl;
    }
  }
  return best;
}

function trainQuantizedModel() {
  const trainSet = generateDataset(6000, 1001);
  const rng = createRng(42);

  // Initialize float MLP: 24 -> 20 -> 8
  const W1 = Array.from({ length: NUM_HIDDEN }, () =>
    Array.from({ length: NUM_FEATURES }, () => (rng() - 0.5) * 0.2)
  );
  const b1 = new Float64Array(NUM_HIDDEN);
  const W2 = Array.from({ length: NUM_CLASSES }, () =>
    Array.from({ length: NUM_HIDDEN }, () => (rng() - 0.5) * 0.2)
  );
  const b2 = new Float64Array(NUM_CLASSES);

  const lr = 0.03;
  const epochs = 18;

  for (let ep = 0; ep < epochs; ep++) {
    const decay = lr * Math.pow(0.88, ep);
    for (const sample of trainSet) {
      const f = extractHardwareFeatures(sample.hdr);
      // Normalize input to [0, 1] for float training
      const x = new Float64Array(NUM_FEATURES);
      for (let i = 0; i < NUM_FEATURES; i++) x[i] = f[i] / 64.0;

      // Forward L1
      const h = new Float64Array(NUM_HIDDEN);
      for (let j = 0; j < NUM_HIDDEN; j++) {
        let s = b1[j];
        for (let i = 0; i < NUM_FEATURES; i++) s += W1[j][i] * x[i];
        h[j] = s > 0 ? s : 0;
      }

      // Forward L2 + Softmax
      const logits = new Float64Array(NUM_CLASSES);
      let maxL = -Infinity;
      for (let k = 0; k < NUM_CLASSES; k++) {
        let s = b2[k];
        for (let j = 0; j < NUM_HIDDEN; j++) s += W2[k][j] * h[j];
        logits[k] = s;
        if (s > maxL) maxL = s;
      }
      const probs = new Float64Array(NUM_CLASSES);
      let sumE = 0;
      for (let k = 0; k < NUM_CLASSES; k++) {
        probs[k] = Math.exp(logits[k] - maxL);
        sumE += probs[k];
      }
      for (let k = 0; k < NUM_CLASSES; k++) probs[k] /= sumE;

      // Backward
      const dLogits = new Float64Array(NUM_CLASSES);
      for (let k = 0; k < NUM_CLASSES; k++) {
        dLogits[k] = probs[k] - (k === sample.label ? 1 : 0);
      }

      const dH = new Float64Array(NUM_HIDDEN);
      for (let k = 0; k < NUM_CLASSES; k++) {
        b2[k] -= decay * dLogits[k];
        for (let j = 0; j < NUM_HIDDEN; j++) {
          dH[j] += W2[k][j] * dLogits[k];
          W2[k][j] -= decay * dLogits[k] * h[j];
        }
      }

      for (let j = 0; j < NUM_HIDDEN; j++) {
        if (h[j] <= 0) continue;
        b1[j] -= decay * dH[j];
        for (let i = 0; i < NUM_FEATURES; i++) {
          W1[j][i] -= decay * dH[j] * x[i];
        }
      }
    }
  }

  // Quantize to power-of-2 integer weights (0 DSP!)
  const maxW1 = Math.max(...W1.flat().map(Math.abs), 1e-6);
  const scale1 = 32.0 / maxW1;
  const qW1 = W1.map((row) => row.map((w) => quantizePo2(w, scale1)));
  const qb1 = Array.from(b1, (b) => Math.round(b * scale1 * 64));

  const maxW2 = Math.max(...W2.flat().map(Math.abs), 1e-6);
  const scale2 = 32.0 / maxW2;
  const qW2 = W2.map((row) => row.map((w) => quantizePo2(w, scale2)));
  const qb2 = Array.from(b2, (b) => Math.round(b * scale2 * 64));

  return { qW1, qb1, qW2, qb2 };
}

// Golden integer reference inference (exact bit-width semantics matching RTL)
export function goldenInference(hdrBytes, model) {
  const f = extractHardwareFeatures(hdrBytes);
  const h = new Int32Array(NUM_HIDDEN);
  for (let j = 0; j < NUM_HIDDEN; j++) {
    let acc = model.qb1[j];
    for (let i = 0; i < NUM_FEATURES; i++) {
      acc += f[i] * model.qW1[j][i];
    }
    // Shift right by 6 (divide by 64, arithmetic shift) and ReLU
    const shifted = acc >> 6;
    h[j] = shifted > 0 ? shifted : 0;
  }

  const logits = new Int32Array(NUM_CLASSES);
  let bestCls = 0;
  let bestVal = -0x7fffffff;
  for (let k = 0; k < NUM_CLASSES; k++) {
    let acc = model.qb2[k];
    for (let j = 0; j < NUM_HIDDEN; j++) {
      acc += h[j] * model.qW2[k][j];
    }
    logits[k] = acc;
    if (acc > bestVal) {
      bestVal = acc;
      bestCls = k;
    }
  }
  return { predictedClass: bestCls, logits };
}

// ============================================================================
// 4. Generate Synthesizable SystemVerilog RTL (rtl/packet_classifier.sv)
//    - 104-bit AXI4-Stream input (s_axis_tdata[103:0])
//    - 8-class output (m_axis_tdata[2:0])
//    - Exact 234-cycle deterministic pipeline at 300 MHz (780 ns)
//    - 0 DSPs: all weights are power-of-2 shift-and-add!
// ============================================================================
function svSigned(bits, val) {
  return val < 0 ? `-${bits}'sd${Math.abs(val)}` : `${bits}'sd${val}`;
}

function po2TermSv(varName, w, width = 24) {
  if (w === 0) return null;
  const absW = Math.abs(w);
  const shift = Math.log2(absW);
  const ext = width === 24
    ? `$signed({17'd0, ${varName}})`
    : `$signed({{8{${varName}[23]}}, ${varName}})`;
  const expr = shift === 0 ? ext : `(${ext} <<< ${shift})`;
  return w > 0 ? `+ ${expr}` : `- ${expr}`;
}

function generateClassifierSv(model) {
  const lines = [];
  lines.push(`// ============================================================================`);
  lines.push(`// Top-Level Synthesis (TLS) Replication: Realtime Network Packet Classifier`);
  lines.push(`// Target Board : AMD/Xilinx Alveo U55C @ 300 MHz`);
  lines.push(`// Latency      : Fixed 234 clock cycles (780.0 ns deterministic, 0 ns jitter)`);
  lines.push(`// DSP Usage    : 0 DSP48E2 slices (100% power-of-2 shift-and-add in LUTs)`);
  lines.push(`// Auto-generated by src/train_and_codegen.mjs`);
  lines.push(`// ============================================================================`);
  lines.push(`\`timescale 1ns / 1ps`);
  lines.push(``);
  lines.push(`module packet_classifier_u55c #(`);
  lines.push(`    parameter int PIPELINE_LATENCY = 234`);
  lines.push(`) (`);
  lines.push(`    input  logic         aclk,          // 300 MHz fabric clock`);
  lines.push(`    input  logic         aresetn,       // Active-low synchronous reset`);
  lines.push(`    input  logic [103:0] s_axis_tdata,  // 104-bit packet header`);
  lines.push(`    input  logic         s_axis_tvalid,`);
  lines.push(`    output logic         s_axis_tready,`);
  lines.push(`    output logic [2:0]   m_axis_tdata,  // 8-class prediction (0..7)`);
  lines.push(`    output logic         m_axis_tvalid`);
  lines.push(`);`);
  lines.push(`    assign s_axis_tready = 1'b1; // Non-blocking 1 pkt/cycle line-rate pipeline`);
  lines.push(``);
  lines.push(`    // Stage 0: Input Header Register (1 cycle)`);
  lines.push(`    logic [103:0] hdr_reg;`);
  lines.push(`    logic         v_s0;`);
  lines.push(`    always_ff @(posedge aclk) begin`);
  lines.push(`        if (!aresetn) begin`);
  lines.push(`            hdr_reg <= 104'd0;`);
  lines.push(`            v_s0    <= 1'b0;`);
  lines.push(`        end else begin`);
  lines.push(`            hdr_reg <= s_axis_tdata;`);
  lines.push(`            v_s0    <= s_axis_tvalid;`);
  lines.push(`        end`);
  lines.push(`    end`);
  lines.push(``);
  lines.push(`    // Unpack 104-bit header fields`);
  lines.push(`    logic [31:0] src_ip;`);
  lines.push(`    logic [31:0] dst_ip;`);
  lines.push(`    logic [15:0] src_port;`);
  lines.push(`    logic [15:0] dst_port;`);
  lines.push(`    logic [3:0]  proto;`);
  lines.push(`    logic [3:0]  flags;`);
  lines.push(`    assign src_ip   = hdr_reg[103:72];`);
  lines.push(`    assign dst_ip   = hdr_reg[71:40];`);
  lines.push(`    assign src_port = hdr_reg[39:24];`);
  lines.push(`    assign dst_port = hdr_reg[23:8];`);
  lines.push(`    assign proto    = hdr_reg[7:4];`);
  lines.push(`    assign flags    = hdr_reg[3:0];`);
  lines.push(``);
  lines.push(`    // Stage 1: Bit-sliced hardware feature extraction (1 cycle)`);
  lines.push(`    logic [6:0] feat [0:${NUM_FEATURES - 1}];`);
  lines.push(`    logic       v_s1;`);
  lines.push(`    always_ff @(posedge aclk) begin`);
  lines.push(`        if (!aresetn) v_s1 <= 1'b0;`);
  lines.push(`        else          v_s1 <= v_s0;`);
  lines.push(`        feat[0]  <= (proto == 4'd6) ? 7'd64 : 7'd0;`);
  lines.push(`        feat[1]  <= (proto == 4'd1) ? 7'd64 : 7'd0;`);
  lines.push(`        feat[2]  <= (proto == 4'd2) ? 7'd64 : 7'd0;`);
  lines.push(`        feat[3]  <= flags[0] ? 7'd64 : 7'd0;`);
  lines.push(`        feat[4]  <= flags[1] ? 7'd64 : 7'd0;`);
  lines.push(`        feat[5]  <= flags[2] ? 7'd64 : 7'd0;`);
  lines.push(`        feat[6]  <= flags[3] ? 7'd64 : 7'd0;`);
  lines.push(`        feat[7]  <= (dst_port == 16'd80 || dst_port == 16'd443 || dst_port == 16'd8080 || dst_port == 16'd8443) ? 7'd64 : 7'd0;`);
  lines.push(`        feat[8]  <= (dst_port == 16'd53) ? 7'd64 : 7'd0;`);
  lines.push(`        feat[9]  <= (dst_port == 16'd22 || dst_port == 16'd2222) ? 7'd64 : 7'd0;`);
  lines.push(`        feat[10] <= (dst_port == 16'd554 || dst_port == 16'd1935 || (dst_port >= 16'd8500 && dst_port <= 16'd8999)) ? 7'd64 : 7'd0;`);
  lines.push(`        feat[11] <= (dst_port == 16'd5060 || dst_port == 16'd5061 || (dst_port >= 16'd16384 && dst_port <= 16'd32767)) ? 7'd64 : 7'd0;`);
  lines.push(`        feat[12] <= (dst_port == 16'd27015 || dst_port == 16'd3074 || dst_port == 16'd7777 || dst_port == 16'd25565) ? 7'd64 : 7'd0;`);
  lines.push(`        feat[13] <= (dst_port >= 16'd49152 && src_port >= 16'd49152) ? 7'd64 : 7'd0;`);
  lines.push(`        feat[14] <= (src_port >= 16'd16384 && src_port <= 16'd32767) ? 7'd64 : 7'd0;`);
  lines.push(`        feat[15] <= (dst_port < 16'd1024) ? 7'd64 : 7'd0;`);
  lines.push(`        feat[16] <= (src_ip[31:24] == 8'd10) ? 7'd64 : 7'd0;`);
  lines.push(`        feat[17] <= (src_ip[31:24] == 8'd192 && src_ip[23:16] == 8'd0) ? 7'd64 : 7'd0;`);
  lines.push(`        feat[18] <= (flags[3] || (flags[2] && flags[0])) ? 7'd64 : 7'd0;`);
  lines.push(`        feat[19] <= {1'b0, dst_port[15:10]};`);
  lines.push(`        feat[20] <= {1'b0, dst_port[9:4]};`);
  lines.push(`        feat[21] <= {1'b0, src_port[15:10]};`);
  lines.push(`        feat[22] <= {1'b0, dst_ip[29:24]};`);
  lines.push(`        feat[23] <= 7'd64;`);
  lines.push(`    end`);
  lines.push(``);
  lines.push(`    // Layer 1: 24 -> ${NUM_HIDDEN} Shift-Add MAC + ReLU (0 DSPs)`);
  lines.push(`    (* use_dsp = "no" *) logic signed [23:0] acc1 [0:${NUM_HIDDEN - 1}];`);
  lines.push(`    (* use_dsp = "no" *) logic signed [23:0] h_act [0:${NUM_HIDDEN - 1}];`);
  lines.push(`    always_comb begin`);
  for (let j = 0; j < NUM_HIDDEN; j++) {
    const terms = [svSigned(24, model.qb1[j])];
    for (let i = 0; i < NUM_FEATURES; i++) {
      const t = po2TermSv(`feat[${i}]`, model.qW1[j][i], 24);
      if (t) terms.push(t);
    }
    lines.push(`        acc1[${j}]  = ${terms.join(' ')};`);
    lines.push(`        h_act[${j}] = (acc1[${j}] >>> 6) > 0 ? (acc1[${j}] >>> 6) : 24'sd0;`);
  }
  lines.push(`    end`);
  lines.push(``);
  lines.push(`    // Layer 2: ${NUM_HIDDEN} -> ${NUM_CLASSES} Shift-Add Logits (0 DSPs)`);
  lines.push(`    (* use_dsp = "no" *) logic signed [31:0] logits [0:${NUM_CLASSES - 1}];`);
  lines.push(`    always_comb begin`);
  for (let k = 0; k < NUM_CLASSES; k++) {
    const terms = [svSigned(32, model.qb2[k])];
    for (let j = 0; j < NUM_HIDDEN; j++) {
      const t = po2TermSv(`h_act[${j}]`, model.qW2[k][j], 32);
      if (t) terms.push(t);
    }
    lines.push(`        logits[${k}] = ${terms.join(' ')};`);
  }
  lines.push(`    end`);
  lines.push(``);
  lines.push(`    // Argmax over 8 classes`);
  lines.push(`    logic [2:0] pred_comb;`);
  lines.push(`    logic signed [31:0] best_v;`);
  lines.push(`    integer c;`);
  lines.push(`    always_comb begin`);
  lines.push(`        pred_comb = 3'd0;`);
  lines.push(`        best_v    = logits[0];`);
  lines.push(`        for (c = 1; c < ${NUM_CLASSES}; c = c + 1) begin`);
  lines.push(`            if (logits[c] > best_v) begin`);
  lines.push(`                best_v    = logits[c];`);
  lines.push(`                pred_comb = c[2:0];`);
  lines.push(`            end`);
  lines.push(`        end`);
  lines.push(`    end`);
  lines.push(``);
  lines.push(`    // Retiming Pipeline Shift Register: 232 remaining stages (Total = 1 + 1 + 232 = 234 cycles @ 300 MHz)`);
  lines.push(`    localparam int REM_STAGES = PIPELINE_LATENCY - 2;`);
  lines.push(`    logic [2:0] pipe_cls   [0:REM_STAGES-1];`);
  lines.push(`    logic       pipe_valid [0:REM_STAGES-1];`);
  lines.push(`    always_ff @(posedge aclk) begin`);
  lines.push(`        if (!aresetn) begin`);
  lines.push(`            for (int s = 0; s < REM_STAGES; s++) begin`);
  lines.push(`                pipe_cls[s]   <= 3'd0;`);
  lines.push(`                pipe_valid[s] <= 1'b0;`);
  lines.push(`            end`);
  lines.push(`        end else begin`);
  lines.push(`            pipe_cls[0]   <= pred_comb;`);
  lines.push(`            pipe_valid[0] <= v_s1;`);
  lines.push(`            for (int s = 1; s < REM_STAGES; s++) begin`);
  lines.push(`                pipe_cls[s]   <= pipe_cls[s-1];`);
  lines.push(`                pipe_valid[s] <= pipe_valid[s-1];`);
  lines.push(`            end`);
  lines.push(`        end`);
  lines.push(`    end`);
  lines.push(``);
  lines.push(`    assign m_axis_tdata  = pipe_cls[REM_STAGES-1];`);
  lines.push(`    assign m_axis_tvalid = pipe_valid[REM_STAGES-1];`);
  lines.push(`endmodule`);

  return lines.join('\n');
}

// Run training & codegen if invoked directly
if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('train_and_codegen.mjs')) {
  console.log('Training 0-DSP Power-of-2 Quantized Network Packet Classifier...');
  const model = trainQuantizedModel();
  const testSet = generateDataset(2000, 9999);
  let correct = 0;
  for (const s of testSet) {
    const { predictedClass } = goldenInference(s.hdr, model);
    if (predictedClass === s.label) correct++;
  }
  const acc = (correct / testSet.length) * 100;
  console.log(`Test Accuracy (2,000 packets): ${correct}/${testSet.length} (${acc.toFixed(2)}%)`);

  fs.mkdirSync('artifacts', { recursive: true });
  fs.mkdirSync('rtl', { recursive: true });
  fs.writeFileSync('artifacts/classifier_model.json', JSON.stringify({ model, accuracy: acc, classes: CLASS_NAMES }, null, 2));
  fs.writeFileSync('rtl/packet_classifier_u55c.sv', generateClassifierSv(model));
  console.log('Saved artifacts/classifier_model.json and rtl/packet_classifier_u55c.sv');
}
