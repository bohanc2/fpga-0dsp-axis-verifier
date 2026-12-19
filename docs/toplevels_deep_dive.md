# TopLevelS (TLS) Technical Architecture & Migration Analysis

> **Target Platform**: `https://topls-1x.nrp-nautilus.io/go/front` (TopLevelS / TLS)  
> **Scope & Accuracy Note**: This document strictly separates **Directly Observed** facts (from public landing-page copy/media, NRP documentation, and public A3D3/`hls4ml` documentation) from **Inferred** architectural details.

---

## 1. System Architecture & Infrastructure

### 1.1 Public User Workflow & Interactive Flow (Directly Observed)
TopLevelS exposes a conversational EDA workflow in the browser, structured into four public stages:
- **01 · Specify**: Accepts natural-language specifications, neural-network models, or sample data; the agent clarifies bit-widths, signedness, and fractional precision.
- **02 · Review**: Presents the proposed logic/dataflow graph alongside resource and cycle-latency estimates before cloud compilation begins (**Review Gate 1**).
- **03 · Build**: Runs synthesis, system integration, bitstream generation, host software, and live dashboard generation on the cloud cluster.
- **04 · Deploy**: After user approval (**Review Gate 2**), brings the design up on target FPGA hardware and runs automated **bit-exact** verification against a golden reference.

### 1.2 Underlying NRP Nautilus Kubernetes Infrastructure (Observed + NRP Docs)
The `nrp-nautilus.io` domain corresponds to the **National Research Platform (NRP) Nautilus** distributed Kubernetes cluster:
- **FPGA Compute Nodes**: Per NRP documentation, the cluster hosts **AMD/Xilinx Alveo U55C** data-center accelerator cards (Virtex UltraScale+, 16 GB HBM2, dual 100GbE QSFP28) consolidated on high-core-count AMD EPYC hosts with **JTAG routed directly to each FPGA host** for remote programming and debug.
- **Edge Targets**: Publicly showcased hardware deployments also include **AMD Kria KV260** and **RealDigital AUP-ZU3** (Zynq UltraScale+ MPSoC).
- **Toolchain & Licensing**: NRP provides a centralized **Xilinx License Server** (supporting Vivado, Vitis, and VitisNetP4) and containerized Vivado/Vitis/XRT environments.

### 1.3 Core Synthesis Engine Positioning (Observed + Inferred)
- **Observed**: The team background cites **CERN LHC experiments, A3D3 Institute, Caltech, UW, Stanford, and NYCU**—the core community behind **`hls4ml`** (FastML / A3D3). Public metrics cite *"0 lines human-written code"*, *"6 agent tasks, ~18 h"* (1.3B LLM on U55C), and *"~6.5 agent-hours"* (Packet Classifier on U55C).
- **Inferred**: TopLevelS is an **LLM-Driven Multi-Agent Orchestrator** rather than a static template generator. For ML/DSP workloads, agents can invoke **`hls4ml`** (VitisUnified / VivadoAccelerator backends) for quantized stream-based synthesis (`io_stream`, LUT-based 0-DSP mapping) while generating/patching SystemVerilog/HLS glue logic, XRT/PYNQ host drivers, and Vivado/Vitis build scripts.

---

## 2. End-to-End Dataflow & Hardware Interface Assumptions

### 2.1 Four-Stage Pipeline (`01 Specify` -> `04 Deploy`)

| Stage | Input / Output & Transformation (Observed + Inferred) |
| :--- | :--- |
| **01 · Specify** | Natural-language spec (e.g., *"16-tap FIR on 8-bit samples"*), model (PyTorch/Keras/ONNX), or dataset -> normalized hardware spec (bit-width, signedness, target board). |
| **02 · Review** | **Gate 1**: Dataflow DAG + estimated LUT/FF/DSP/BRAM usage and cycle latency presented for human sign-off prior to cloud build. |
| **03 · Build** | Cloud RTL/HLS generation, shell/board integration, Vivado/Vitis synthesis and Place & Route producing `.xclbin` or `.bit` + `.hwh`, plus host software. |
| **04 · Deploy** | **Gate 2**: Board programming followed by automated bit-exact self-test (e.g., FIR `2,000/2,000`, Packet Classifier `2,000/2,000`, Cosmic DAQ `733/733`). |

### 2.2 Target Hardware Interface Assumptions
1. **Alveo U55C (Data-Center PCIe)**:
   - **Platform Shell**: `xilinx_u55c_gen3x16_xdma_*` managed via **XRT**.
   - **Kernel I/O**: `axi_master` (HBM2/DDR4) or `axi_stream` (**AXI4-Stream** via AXI DMA / Data Mover, or direct 100GbE QSFP28 CMAC streaming).
   - **Control Plane**: **AXI4-Lite** control registers (`ap_ctrl_hs` / `ap_ctrl_chain`) driven by XRT Python/C++ host code.
2. **AUP-ZU3 / Kria KV260 (Zynq UltraScale+ MPSoC)**:
   - **PS-PL Interconnect**: ARM Cortex-A53 PS streaming through **AXI4-HP/HPC + AXI DMA** into **AXI4-Stream** PL kernels, controlled over **AXI4-Lite**.
   - **Deployment**: **PYNQ Overlay** (`.bit` + `.hwh`), or direct PL sensor ingestion (e.g., MIPI CSI-2 on KV260).

---

## 3. Observed Bottlenecks & Open Engineering Gaps

1. **Long Agent Iteration Cycles (6.5–18 Agent-Hours)**:
   Vivado/Vitis synthesis and Place & Route take tens of minutes to hours per run. Discovering RTL syntax errors, width mismatches, or AXI4-Stream handshake deadlocks late in `03 Build` multiplies total agent-hours.
2. **Aggressive Quantization vs. Accuracy Trade-offs**:
   Achieving `0 DSP` or fitting edge budgets (e.g., KV260 object detector at `mAP50 = 0.487`) requires careful Pareto exploration between bit-width/pruning and LUT/FF utilization.
3. **Lack of a Fast Pre-Synthesis Backpressure Verification Layer**:
   On-board self-tests catch functional mismatches after P&R, but a lightweight **Pre-Synthesis Fast-Fail Layer** between `02 Review` and `03 Build` (Icarus Verilog/Verilator + randomized `m_axis_tready` backpressure + Yosys) can reject broken RTL in <30 seconds.
4. **Standardized Domain Benchmarks**:
   Open, reproducible golden-vector suites for 100G line-rate packet classification, closed-loop robotics control, and real OS-contended CPU tail-latency baselines remain under-standardized.

---

## 4. Migration Spec: Porting This PoC to TopLevelS / Real Boards

This repository already provides synthesizable RTL, an AXI4-Stream elastic wrapper (`512x3-bit` FIFO), `2,000/2,000` Icarus Verilog bit-exact verification, and Yosys `xcup` synthesis (`0 DSP48E2`). Remaining adapters for physical deployment:

### 4.1 `packet_classifier_u55c` -> Alveo U55C (Vitis + XRT `.xclbin`)
Existing RTL: [`rtl/packet_classifier_u55c.sv`](../rtl/packet_classifier_u55c.sv) + [`rtl/packet_classifier_axis_wrapper.sv`](../rtl/packet_classifier_axis_wrapper.sv)

| Missing Component | File / Artifact to Add | Implementation Detail |
| :--- | :--- | :--- |
| **1. Data-Width Alignment** | `rtl/u55c_axis_128_adapter.sv` | Pad `s_axis_tdata[103:0]` to `128-bit` (or `512-bit`) and `m_axis_tdata[2:0]` to `32-bit`/`8-bit` with `tlast` and `tkeep` for XRT AXI DMA / Data Mover compatibility. |
| **2. Vitis Kernel Packaging** | `scripts/package_u55c_xo.tcl` & `kernel.xml` | Add `s_axi_control` (AXI4-Lite) and package into `.xo` via `package_xo`. |
| **3. System Link Config** | `config/u55c_link.cfg` | Target `xilinx_u55c_gen3x16_xdma_3_202210_1`, set `clock.freqHz=300000000`, and link via `v++ -l` to produce `.xclbin`. |
| **4. Host XRT Runner** | `host/run_u55c_xrt.py` | Load `.xclbin` via `pyxrt`, stream `vectors/u55c_packets.hex` over PCIe DMA, and verify `2,000/2,000` bit-exactness + end-to-end latency. |

### 4.2 `fir_16tap_aupzu3` -> RealDigital AUP-ZU3 (Vivado + PYNQ `.bit` + `.hwh`)
Existing RTL: [`rtl/fir_16tap_aupzu3.sv`](../rtl/fir_16tap_aupzu3.sv)

| Missing Component | File / Artifact to Add | Implementation Detail |
| :--- | :--- | :--- |
| **1. AXI4-Stream `tlast` Delay** | `rtl/fir_axis_dma_wrapper.sv` | Delay `s_axis_tlast` by 26 cycles to `m_axis_tlast` and sign-extend `m_axis_tdata[19:0]` to `32-bit` for PYNQ `axi_dma`. |
| **2. Vivado Block Design** | `scripts/aupzu3_bd.tcl` | Instantiate Zynq UltraScale+ PS (`XCZU3EG`), enable `HP0`, connect `axi_dma` to `fir_axis_dma_wrapper` at `FCLK0 = 200 MHz`, and export `.bit` + `.hwh`. |
| **3. PYNQ Board Driver** | `host/run_aupzu3_pynq.ipynb` | Load `Overlay`, allocate contiguous DMA buffers (`2,000` `int32` samples), execute `dma.sendchannel`/`recvchannel`, and verify `2,000/2,000` against `vectors/fir_golden.hex`. |
