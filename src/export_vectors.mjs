import fs from 'node:fs';
import {
  createRng,
  generateDataset,
  goldenInference,
} from './train_and_codegen.mjs';
import { firGoldenSample } from './sim_board.mjs';

const { model } = JSON.parse(fs.readFileSync('artifacts/classifier_model.json', 'utf8'));

fs.mkdirSync('vectors', { recursive: true });

// 1. Export 2,000 104-bit packets + golden classes for tb_packet_classifier_u55c
const packets = generateDataset(2000, 7777);
const pktLines = [];
const pktGoldLines = [];

for (const p of packets) {
  // p.hdr is 13 bytes MSB-first -> 26 hex chars
  const hex = Array.from(p.hdr, (b) => b.toString(16).padStart(2, '0')).join('');
  pktLines.push(hex);
  const gold = goldenInference(p.hdr, model).predictedClass;
  pktGoldLines.push(gold.toString(16));
}

fs.writeFileSync('vectors/u55c_packets.hex', pktLines.join('\n') + '\n');
fs.writeFileSync('vectors/u55c_golden.hex', pktGoldLines.join('\n') + '\n');

// 2. Export 2,000 8-bit signed FIR samples + 20-bit signed golden outputs
const rngFir = createRng(54321);
const firInLines = [];
const firGoldLines = [];
const history = new Int32Array(16);

for (let i = 0; i < 2000; i++) {
  const sig = Math.round(
    60 * Math.sin((2 * Math.PI * i) / 32) +
    35 * Math.sin((2 * Math.PI * i) / 5) +
    (rngFir() - 0.5) * 40
  );
  const s8 = Math.max(-128, Math.min(127, sig));
  for (let t = 15; t >= 1; t--) history[t] = history[t - 1];
  history[0] = s8;
  const g20 = firGoldenSample(history);

  firInLines.push((s8 & 0xff).toString(16).padStart(2, '0'));
  firGoldLines.push((g20 & 0xfffff).toString(16).padStart(5, '0'));
}

fs.writeFileSync('vectors/fir_samples.hex', firInLines.join('\n') + '\n');
fs.writeFileSync('vectors/fir_golden.hex', firGoldLines.join('\n') + '\n');

console.log('Exported 2,000 U55C vectors and 2,000 FIR vectors to vectors/.');
