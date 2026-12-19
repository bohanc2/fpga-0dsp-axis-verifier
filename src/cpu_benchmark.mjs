import fs from 'node:fs';
import os from 'node:os';
import { goldenInference } from './train_and_codegen.mjs';

const { model } = JSON.parse(fs.readFileSync('artifacts/classifier_model.json', 'utf8'));
const pktLines = fs.readFileSync('vectors/u55c_packets.hex', 'utf8')
  .trim()
  .split(/\r?\n/)
  .filter(Boolean);
const goldLines = fs.readFileSync('vectors/u55c_golden.hex', 'utf8')
  .trim()
  .split(/\r?\n/)
  .filter(Boolean);

const packets = pktLines.map((hex) => {
  const b = new Uint8Array(13);
  for (let i = 0; i < 13; i++) {
    b[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return b;
});
const golden = goldLines.map((h) => parseInt(h, 16));

// JIT warmup (500 packets)
for (let i = 0; i < 500; i++) {
  goldenInference(packets[i % packets.length], model);
}

// Measure per-packet single-inference latency on this machine's CPU
const latenciesNs = new Float64Array(packets.length);
let matchCount = 0;
let sumNs = 0;

for (let i = 0; i < packets.length; i++) {
  const t0 = process.hrtime.bigint();
  const res = goldenInference(packets[i], model);
  const t1 = process.hrtime.bigint();
  const dt = Number(t1 - t0);
  latenciesNs[i] = dt;
  sumNs += dt;
  if (res.predictedClass === golden[i]) matchCount++;
}

const sorted = Array.from(latenciesNs).sort((a, b) => a - b);
const percentile = (p) => {
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[idx]);
};

const result = {
  timestamp: new Date().toISOString(),
  runtime: `Node.js ${process.version}`,
  cpuModel: os.cpus()[0]?.model?.trim() || 'Unknown CPU',
  arch: os.arch(),
  platform: os.platform(),
  numPackets: packets.length,
  matchGolden: `${matchCount}/${packets.length}`,
  latencyNs: {
    min: Math.round(sorted[0]),
    avg: Math.round(sumNs / packets.length),
    p50: percentile(50),
    p99: percentile(99),
    p9999: percentile(99.99),
    max: Math.round(sorted[sorted.length - 1]),
  },
};

fs.mkdirSync('reports', { recursive: true });
fs.writeFileSync('reports/cpu_benchmark.json', JSON.stringify(result, null, 2));
console.log('CPU Benchmark saved to reports/cpu_benchmark.json:');
console.log(JSON.stringify(result, null, 2));
