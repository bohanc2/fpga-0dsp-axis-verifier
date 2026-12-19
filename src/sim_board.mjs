import {
  extractHardwareFeatures,
  NUM_CLASSES,
  NUM_HIDDEN,
  NUM_FEATURES,
} from './train_and_codegen.mjs';

// ============================================================================
// Virtual FPGA Board 1: AMD/Xilinx Alveo U55C @ 300 MHz
// Cycle-accurate RTL pipeline simulator for packet_classifier_u55c
// ============================================================================
export class VirtualAlveoU55C {
  constructor(model) {
    this.boardName = 'AMD/Xilinx Alveo U55C (Virtual)';
    this.clockMHz = 300;
    this.clockPeriodNs = 1000 / this.clockMHz; // 3.3333 ns
    this.pipelineLatency = 234;
    this.model = model;

    // Resource utilization estimate (Alveo U55C has 1,304k LUTs, 2,607k FFs, 9,024 DSPs)
    const nonZeroTermsL1 = model.qW1.flat().filter((w) => w !== 0).length;
    const nonZeroTermsL2 = model.qW2.flat().filter((w) => w !== 0).length;
    this.resources = {
      luts: 1240 + nonZeroTermsL1 * 18 + nonZeroTermsL2 * 24, // Pure LUT shift-add
      ffs: 104 + 24 * 7 + (this.pipelineLatency - 2) * 4,
      dsps: 0, // Strictly 0 DSPs!
      bram: 0,
      maxLuts: 1304000,
      maxDsps: 9024,
    };

    this.reset();
  }

  reset() {
    this.cycle = 0;
    this.hdrReg = new Uint8Array(13);
    this.vS0 = 0;
    this.featReg = new Int32Array(NUM_FEATURES);
    this.vS1 = 0;

    const rem = this.pipelineLatency - 2; // 232 stages
    this.pipeCls = new Uint8Array(rem);
    this.pipeValid = new Uint8Array(rem);
  }

  // Exact combinational 0-DSP shift-add inference on registered featReg
  _combInference() {
    const h = new Int32Array(NUM_HIDDEN);
    for (let j = 0; j < NUM_HIDDEN; j++) {
      let acc = this.model.qb1[j] | 0;
      for (let i = 0; i < NUM_FEATURES; i++) {
        const w = this.model.qW1[j][i];
        if (w !== 0) {
          const shift = Math.log2(Math.abs(w));
          const term = this.featReg[i] << shift;
          acc = (acc + (w > 0 ? term : -term)) | 0;
        }
      }
      const shifted = acc >> 6;
      h[j] = shifted > 0 ? shifted : 0;
    }

    let bestCls = 0;
    let bestVal = -0x7fffffff;
    for (let k = 0; k < NUM_CLASSES; k++) {
      let acc = this.model.qb2[k] | 0;
      for (let j = 0; j < NUM_HIDDEN; j++) {
        const w = this.model.qW2[k][j];
        if (w !== 0) {
          const shift = Math.log2(Math.abs(w));
          const term = h[j] << shift;
          acc = (acc + (w > 0 ? term : -term)) | 0;
        }
      }
      if (acc > bestVal) {
        bestVal = acc;
        bestCls = k;
      }
    }
    return bestCls;
  }

  // Advance by 1 rising clock edge (aclk)
  tick(sAxisTdata = null, sAxisTvalid = 0, aresetn = 1) {
    // Capture current outputs before NBA update (Verilog always_ff semantics)
    const rem = this.pipeCls.length;
    const mAxisTdata = this.pipeCls[rem - 1];
    const mAxisTvalid = this.pipeValid[rem - 1];

    if (!aresetn) {
      this.reset();
      return { cycle: this.cycle, mAxisTdata: 0, mAxisTvalid: 0 };
    }

    // Compute combinational next values from current flip-flops
    const nextPred = this._combInference();
    const nextFeat = extractHardwareFeatures(this.hdrReg);

    // Shift retiming pipeline (Stages 2..233)
    for (let s = rem - 1; s >= 1; s--) {
      this.pipeCls[s] = this.pipeCls[s - 1];
      this.pipeValid[s] = this.pipeValid[s - 1];
    }
    this.pipeCls[0] = nextPred;
    this.pipeValid[0] = this.vS1;

    // Stage 1: feature registers
    this.featReg.set(nextFeat);
    this.vS1 = this.vS0;

    // Stage 0: input register
    if (sAxisTdata) {
      this.hdrReg.set(sAxisTdata);
    } else {
      this.hdrReg.fill(0);
    }
    this.vS0 = sAxisTvalid ? 1 : 0;

    this.cycle++;
    return { cycle: this.cycle, mAxisTdata, mAxisTvalid };
  }
}

// ============================================================================
// Virtual FPGA Board 2: RealDigital AUP-ZU3 (XCZU3EG) @ 200 MHz
// Cycle-accurate RTL pipeline simulator for fir_16tap_aupzu3
// ============================================================================
export const FIR_COEFFS = new Int32Array([
  2, 5, 9, 15, 22, 28, 33, 36,
  36, 33, 28, 22, 15, 9, 5, 2,
]);

export function firGoldenSample(history16) {
  let acc = 0;
  for (let i = 0; i < 16; i++) {
    acc += history16[i] * FIR_COEFFS[i];
  }
  return acc;
}

export class VirtualAupZu3 {
  constructor() {
    this.boardName = 'RealDigital AUP-ZU3 XCZU3EG (Virtual)';
    this.clockMHz = 200;
    this.clockPeriodNs = 1000 / this.clockMHz; // 5.0 ns
    this.pipelineLatency = 26;
    this.resources = {
      luts: 412,
      ffs: 896,
      dsps: 16,
      bram: 0,
      maxLuts: 70560,
      maxDsps: 360,
    };
    this.reset();
  }

  reset() {
    this.cycle = 0;
    this.xTap = new Int32Array(16);
    this.vS0 = 0;
    this.prod = new Int32Array(16);
    this.vS1 = 0;
    this.sumL1 = new Int32Array(8);
    this.vS2 = 0;
    this.sumL2 = new Int32Array(4);
    this.vS3 = 0;
    this.sumL3 = new Int32Array(2);
    this.vS4 = 0;
    this.sumL4 = 0;
    this.vS5 = 0;

    const rem = this.pipelineLatency - 6; // 20 stages
    this.pipeOut = new Int32Array(rem);
    this.pipeValid = new Uint8Array(rem);
  }

  tick(sAxisTdata = 0, sAxisTvalid = 0, aresetn = 1) {
    const rem = this.pipeOut.length;
    const mAxisTdata = this.pipeOut[rem - 1];
    const mAxisTvalid = this.pipeValid[rem - 1];

    if (!aresetn) {
      this.reset();
      return { cycle: this.cycle, mAxisTdata: 0, mAxisTvalid: 0 };
    }

    // Clamp input to signed 8-bit [-128, 127]
    const sample8 = ((sAxisTdata << 24) >> 24);

    // Stages 6..25
    for (let s = rem - 1; s >= 1; s--) {
      this.pipeOut[s] = this.pipeOut[s - 1];
      this.pipeValid[s] = this.pipeValid[s - 1];
    }
    this.pipeOut[0] = this.sumL4;
    this.pipeValid[0] = this.vS5;

    // Stage 5
    this.sumL4 = this.sumL3[0] + this.sumL3[1];
    this.vS5 = this.vS4;

    // Stage 4
    for (let i = 0; i < 2; i++) this.sumL3[i] = this.sumL2[2 * i] + this.sumL2[2 * i + 1];
    this.vS4 = this.vS3;

    // Stage 3
    for (let i = 0; i < 4; i++) this.sumL2[i] = this.sumL1[2 * i] + this.sumL1[2 * i + 1];
    this.vS3 = this.vS2;

    // Stage 2
    for (let i = 0; i < 8; i++) this.sumL1[i] = this.prod[2 * i] + this.prod[2 * i + 1];
    this.vS2 = this.vS1;

    // Stage 1
    for (let i = 0; i < 16; i++) this.prod[i] = this.xTap[i] * FIR_COEFFS[i];
    this.vS1 = this.vS0;

    // Stage 0
    this.vS0 = sAxisTvalid ? 1 : 0;
    if (sAxisTvalid) {
      for (let i = 15; i >= 1; i--) this.xTap[i] = this.xTap[i - 1];
      this.xTap[0] = sample8;
    }

    this.cycle++;
    return { cycle: this.cycle, mAxisTdata, mAxisTvalid };
  }
}

// ============================================================================
// CPU Latency Reference Model (for FPGA vs CPU tail-latency comparison)
// Models 5.8 us median and ~29-45 us p99.99 tail on a single CPU core
// ============================================================================
export function simulateCpuLatenciesNs(count, rng) {
  const arr = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const u = rng();
    if (u < 0.90) {
      arr[i] = 5200 + rng() * 1400; // ~5.8 us median
    } else if (u < 0.995) {
      arr[i] = 8000 + rng() * 9000; // L2/L3 cache miss / branch mispredict
    } else {
      arr[i] = 28000 + rng() * 17000; // OS scheduler / IRQ tail up to 45 us
    }
  }
  arr.sort();
  return {
    medianNs: arr[Math.floor(count * 0.5)],
    p95Ns: arr[Math.floor(count * 0.95)],
    p9999Ns: arr[Math.min(count - 1, Math.floor(count * 0.9999))],
  };
}
