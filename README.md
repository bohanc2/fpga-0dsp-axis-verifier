# Open-Source Pre-Synthesis Fast-Fail Verification PoC for TopLevelS (TLS)

Hardware RTL implementation, **AXI4-Stream backpressure verification**, **Yosys UltraScale+ (`xcup`) logic synthesis**, and **native C++ `/O2` tail-latency benchmarking** for two workloads showcased on [TopLevelS](https://topls-1x.nrp-nautilus.io/go/front):

1. **0-DSP Network Packet Classifier** (Alveo U55C target: 104-bit header in, 8 classes out, 234-cycle fixed pipeline)
2. **16-Tap Fixed-Point FIR Filter** (AUP-ZU3 target: 8-bit signed sample in, 20-bit out, 26-cycle fixed pipeline)

---

## Positioning: Pre-Synthesis Fast-Fail Layer (`02 Review` → `03 Build`)

TopLevelS reports ~6.5 agent-hours for packet classification and ~18 agent-hours (6 tasks) for 1.3B LLM deployment. A major driver of that iteration cost is discovering RTL syntax issues, bit-width mismatches, or AXI4-Stream handshake deadlocks *after* invoking Vivado/Vitis synthesis and Place & Route.

This repository demonstrates a **pluggable Pre-Synthesis Fast-Fail Verification Layer** inserted between `02 Review` and `03 Build`:

```text
+-----------------------------------------------------------------------------+
|                        TopLevelS Cloud Workflow                             |
|                                                                             |
|  [01 Specify] ---> [02 Review] ---> [[ Pre-Synthesis Fast-Fail Layer ]]     |
|                                            |                                |
|       +------------------------------------+                                |
|       |  1. Icarus Verilog 14.0 (-g2012)   : 2,000/2,000 bit-exact check    |
|       |  2. AXI4-Stream Backpressure TB    : random m_axis_tready stalls    |
|       |  3. Yosys 0.72 (synth_xilinx xcup) : LUT / FF / RAM64M8 / DSP48E2   |
|       |  4. Native C++ (/O2) Benchmark     : Idle vs. OS contention p99.99  |
|       +------------------------------------+                                |
|                                            | (Only promote passing RTL)     |
|                                            v                                |
|                                     [03 Build (Vivado/Vitis P&R)] --> [04]  |
+-----------------------------------------------------------------------------+
```

---

## Architecture: AXI4-Stream Elastic Wrapper (`packet_classifier_axis_wrapper.sv`)

![Verification Dashboard Preview](docs/assets/dashboard_preview.png)

To safely integrate a fixed-latency (`234`-cycle) pipeline into an Alveo XRT / AXI-DMA shell without dropping packets when downstream `m_axis_tready` deasserts:

```text
s_axis_tdata[103:0] ──► +------------------------+      +-------------------+
s_axis_tvalid       ──► | Credit Gate            | ───► | packet_classifier |
s_axis_tready       ◄── | (in_flight + fifo <500)|      | (234-cyc, 0 DSP)  |
                        +------------------------+      +---------+---------+
                                                                  │
m_axis_tdata[2:0]   ◄── +------------------------+                │
m_axis_tvalid       ◄── | 512x3-bit Elastic FIFO | ◄──────────────┘
m_axis_tready       ──► | (8x RAM64M8 LUTRAM)    |
                        +------------------------+
```

---

## Measured Verification & Synthesis Results

> **Timing Honesty Disclaimer**: FPGA nanosecond latencies (`780.0 ns @ 300 MHz` and `130.0 ns @ 200 MHz`) are **theoretical estimates** derived from **Icarus Verilog RTL cycle counts** (`234` and `26` cycles) multiplied by the target clock period. **This repository has NOT yet been run through Vivado Place & Route or Static Timing Analysis (STA).**

### 1. RTL Simulation & AXI4-Stream Backpressure (Icarus Verilog 14.0)

| Design Module | Testbench | Vectors | Bit-Exact Match | Measured Latency | Backpressure Stress | Log |
| :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| `packet_classifier_u55c` | `tb_packet_classifier_u55c.sv` | 2,000 | **2000 / 2000** (`0` fail) | **234 cycles** (`min=234, max=234`) | N/A (core) | `reports/sim_u55c.log` |
| `packet_classifier_axis_wrapper` | `tb_packet_classifier_axis_bp.sv` | 2,000 | **2000 / 2000** (`0` fail) | Elastic FIFO buffered | **2,209** downstream stalls (`m_axis_tready=0`), **1,456** upstream stalls (`s_axis_tready=0`), **0 drops** | `reports/sim_u55c_axis_bp.log` |
| `fir_16tap_aupzu3` | `tb_fir_16tap_aupzu3.sv` | 2,000 | **2000 / 2000** (`0` fail) | **26 cycles** (`min=26, max=26`) | N/A (core) | `reports/sim_fir.log` |

### 2. Logic Synthesis Resource Usage (Yosys 0.72+30, Target: Xilinx UltraScale+ `xcup`)

| Design Module | `DSP48E2` | Total LUTs | `FDRE` (FF) | `CARRY4` | `RAM64M8` | Log |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| `packet_classifier_u55c` (Core) | **0** | **7,267** (`LUT2:1019, LUT3:1357, LUT4:726, LUT5:1345, LUT6:2820`) | **1,035** | **268** | 0 | `reports/yosys_u55c.log` |
| `packet_classifier_axis_wrapper` (Flattened Total) | **0** | **7,296** (`LUT2:1022, LUT3:1337, LUT4:712, LUT5:1379, LUT6:2846`) | **1,082** | **283** | **8** | `reports/yosys_u55c_axis.log` |
| `fir_16tap_aupzu3` | **14** | **211** (`LUT2:211`) | **996** | **61** | 0 | `reports/yosys_fir.log` |

### 3. Native C++ `/O2` vs. Node.js vs. FPGA Estimate (`AMD Ryzen 9 9955HX 16-Core`)

Single-packet inference latency measured across the exact same 2,000 packets (`reports/cpu_benchmark_cpp.json`, `reports/cpu_benchmark.json`):

| Runtime / Target | min | p50 | avg | p99 | p99.99 | Bit-Exact |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **MSVC C++ `/O2` (Idle)** | 100 ns | 200 ns | 174 ns | 200 ns | 400 ns | 2000 / 2000 |
| **MSVC C++ `/O2` (Loaded · 32 OS threads)** | 200 ns | 300 ns | 308 ns | 600 ns | **14,700 ns (14.7 µs)** | 2000 / 2000 |
| **Node.js v22.20.0 (Idle)** | 3,500 ns | 3,900 ns | 5,144 ns | 18,200 ns | **535,100 ns (535.1 µs)** | 2000 / 2000 |
| **FPGA Est. (`234` cyc @ `300 MHz`*)** | **780 ns** | **780 ns** | **780 ns** | **780 ns** | **780 ns (0 ns jitter)** | **2000 / 2000** |

Even with native `/O2` machine code, OS scheduler and cache contention induces a **73.5×** tail spike (`14.7 µs` p99.99 vs `200 ns` idle p50), whereas the pipelined FPGA core remains deterministic.

---

## One-Click Reproduction

Requires Node.js (v20+), Icarus Verilog (`iverilog`/`vvp`), and Yosys (bundled in `tools/oss-cad-suite/` if installed locally):

```powershell
# 1. Train 0-DSP power-of-2 MLP & generate packet_classifier_u55c.sv
npm run train

# 2. Export 2,000 vectors + run all RTL simulations (incl. AXI4-Stream backpressure) + Yosys synthesis
powershell -ExecutionPolicy Bypass -File scripts\verify_rtl.ps1

# 3. Rebuild interactive verification dashboard (dashboard/index.html)
node src/build_dashboard.mjs
```

---

## Repository Layout

- `rtl/` — Synthesizable SystemVerilog (`packet_classifier_u55c.sv`, `packet_classifier_axis_wrapper.sv`, `fir_16tap_aupzu3.sv`)
- `tb/` — Self-checking SystemVerilog testbenches (`tb_packet_classifier_u55c.sv`, `tb_packet_classifier_axis_bp.sv`, `tb_fir_16tap_aupzu3.sv`)
- `src/` — 0-DSP power-of-2 training/codegen (`train_and_codegen.mjs`), vector exporter (`export_vectors.mjs`), native C++ `/O2` benchmark (`cpu_benchmark.cpp`), dashboard builder (`build_dashboard.mjs`)
- `scripts/` — One-click verification pipeline (`verify_rtl.ps1`)
- `reports/` — Simulation logs, Yosys synthesis logs, and CPU benchmark JSONs
- `docs/` — Deep-dive technical analysis & migration spec (`toplevels_deep_dive.md`)
