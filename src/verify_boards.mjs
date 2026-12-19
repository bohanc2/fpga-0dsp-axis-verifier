import fs from 'node:fs';
import {
  CLASS_NAMES,
  createRng,
  generateDataset,
  goldenInference,
} from './train_and_codegen.mjs';
import {
  VirtualAlveoU55C,
  VirtualAupZu3,
  firGoldenSample,
  simulateCpuLatenciesNs,
} from './sim_board.mjs';

const modelData = JSON.parse(fs.readFileSync('artifacts/classifier_model.json', 'utf8'));
const { model } = modelData;

console.log('====================================================================');
console.log('  TLS Virtual FPGA Board Verification & Benchmark Suite');
console.log('====================================================================\n');

// ----------------------------------------------------------------------------
// 1. Verify Virtual Alveo U55C: Network Packet Classifier (2,000 packets)
// ----------------------------------------------------------------------------
const u55c = new VirtualAlveoU55C(model);
const packets = generateDataset(2000, 7777);

// Reset for 2 cycles
u55c.tick(null, 0, 0);
u55c.tick(null, 0, 0);

const u55cOutputs = [];
const u55cLatencies = [];
const injectCycles = [];

const totalCyclesU55c = packets.length + u55c.pipelineLatency + 10;
for (let c = 0; c < totalCyclesU55c; c++) {
  const pkt = c < packets.length ? packets[c] : null;
  if (pkt) injectCycles.push(u55c.cycle);
  const res = u55c.tick(pkt ? pkt.hdr : null, pkt ? 1 : 0, 1);
  if (res.mAxisTvalid) {
    const idx = u55cOutputs.length;
    u55cOutputs.push(res.mAxisTdata);
    u55cLatencies.push((res.cycle - 1) - injectCycles[idx]);
  }
}

let u55cBitExact = 0;
let u55cCorrect = 0;
for (let i = 0; i < packets.length; i++) {
  const gold = goldenInference(packets[i].hdr, model).predictedClass;
  const hw = u55cOutputs[i];
  if (hw === gold) u55cBitExact++;
  if (hw === packets[i].label) u55cCorrect++;
}

const minLatU55c = Math.min(...u55cLatencies);
const maxLatU55c = Math.max(...u55cLatencies);
const fpgaTimeNs = u55c.pipelineLatency * u55c.clockPeriodNs;
const cpuStats = simulateCpuLatenciesNs(10000, createRng(12345));
const tailSpeedup = cpuStats.p9999Ns / fpgaTimeNs;

console.log(`[Board 1] ${u55c.boardName}`);
console.log(`  Clock             : ${u55c.clockMHz} MHz (${u55c.clockPeriodNs.toFixed(2)} ns period)`);
console.log(`  Pipeline Latency  : min=${minLatU55c}, max=${maxLatU55c} cycles (${fpgaTimeNs.toFixed(1)} ns, 0 ns jitter)`);
console.log(`  Bit-Exact Match   : ${u55cBitExact}/${packets.length} vs Golden Reference`);
console.log(`  Classification Acc: ${u55cCorrect}/${packets.length} (${((u55cCorrect / packets.length) * 100).toFixed(2)}%)`);
console.log(`  Resources         : ${u55c.resources.luts} LUTs, ${u55c.resources.ffs} FFs, ${u55c.resources.dsps} DSPs`);
console.log(`  vs CPU (p99.99)   : CPU=${(cpuStats.p9999Ns / 1000).toFixed(1)} us vs FPGA=${fpgaTimeNs.toFixed(0)} ns (${tailSpeedup.toFixed(1)}x faster)\n`);

// ----------------------------------------------------------------------------
// 2. Verify Virtual AUP-ZU3: 16-Tap FIR Filter (2,000 8-bit samples)
// ----------------------------------------------------------------------------
const aup = new VirtualAupZu3();
aup.tick(0, 0, 0);
aup.tick(0, 0, 0);

const rngFir = createRng(54321);
const samples = new Int8Array(2000);
for (let i = 0; i < samples.length; i++) {
  // Multi-tone + impulse + noise in 8-bit signed [-128, 127]
  const sig = Math.round(
    60 * Math.sin((2 * Math.PI * i) / 32) +
    35 * Math.sin((2 * Math.PI * i) / 5) +
    (rngFir() - 0.5) * 40
  );
  samples[i] = Math.max(-128, Math.min(127, sig));
}

const firGolden = [];
const history = new Int32Array(16);
for (let i = 0; i < samples.length; i++) {
  for (let t = 15; t >= 1; t--) history[t] = history[t - 1];
  history[0] = samples[i];
  firGolden.push(firGoldenSample(history));
}

const firOutputs = [];
const firLatencies = [];
const firInject = [];
const totalCyclesFir = samples.length + aup.pipelineLatency + 10;

for (let c = 0; c < totalCyclesFir; c++) {
  const valid = c < samples.length ? 1 : 0;
  const s = valid ? samples[c] : 0;
  if (valid) firInject.push(aup.cycle);
  const res = aup.tick(s, valid, 1);
  if (res.mAxisTvalid) {
    const idx = firOutputs.length;
    firOutputs.push(res.mAxisTdata);
    firLatencies.push((res.cycle - 1) - firInject[idx]);
  }
}

let firBitExact = 0;
for (let i = 0; i < samples.length; i++) {
  if (firOutputs[i] === firGolden[i]) firBitExact++;
}
const minLatFir = Math.min(...firLatencies);
const maxLatFir = Math.max(...firLatencies);

console.log(`[Board 2] ${aup.boardName}`);
console.log(`  Clock             : ${aup.clockMHz} MHz (${aup.clockPeriodNs.toFixed(2)} ns period)`);
console.log(`  Pipeline Latency  : min=${minLatFir}, max=${maxLatFir} cycles (${(minLatFir * aup.clockPeriodNs).toFixed(1)} ns, 0 ns jitter)`);
console.log(`  Bit-Exact Match   : ${firBitExact}/${samples.length} vs Golden Reference`);
console.log(`  Resources         : ${aup.resources.luts} LUTs, ${aup.resources.ffs} FFs, ${aup.resources.dsps} DSPs\n`);

// Save report for dashboard & audit
const report = {
  timestamp: new Date().toISOString(),
  alveoU55c: {
    board: u55c.boardName,
    clockMHz: u55c.clockMHz,
    latencyCycles: minLatU55c,
    latencyNs: fpgaTimeNs,
    bitExact: `${u55cBitExact}/${packets.length}`,
    accuracyPct: Number(((u55cCorrect / packets.length) * 100).toFixed(2)),
    resources: u55c.resources,
    cpuComparison: {
      cpuMedianNs: Math.round(cpuStats.medianNs),
      cpuP9999Ns: Math.round(cpuStats.p9999Ns),
      speedupVsP9999: Number(tailSpeedup.toFixed(1)),
    },
    samplePreview: packets.slice(0, 12).map((p, idx) => ({
      id: idx,
      expected: CLASS_NAMES[p.label],
      predicted: CLASS_NAMES[u55cOutputs[idx]],
      cycles: u55cLatencies[idx],
    })),
  },
  aupZu3: {
    board: aup.boardName,
    clockMHz: aup.clockMHz,
    latencyCycles: minLatFir,
    latencyNs: minLatFir * aup.clockPeriodNs,
    bitExact: `${firBitExact}/${samples.length}`,
    resources: aup.resources,
    waveformPreview: Array.from({ length: 80 }, (_, i) => ({
      n: i,
      input: samples[i],
      output: firOutputs[i],
      golden: firGolden[i],
    })),
  },
};

fs.writeFileSync('artifacts/verification_report.json', JSON.stringify(report, null, 2));

if (u55cBitExact !== packets.length || firBitExact !== samples.length || minLatU55c !== 234 || minLatFir !== 26) {
  console.error('VERIFICATION FAILED!');
  process.exit(1);
}
console.log('ALL HARDWARE VERIFICATIONS PASSED (2,000/2,000 BIT-EXACT ON BOTH BOARDS).');
