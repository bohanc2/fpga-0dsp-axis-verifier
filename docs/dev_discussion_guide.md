# Core Developers Discussion Guide & Collaboration Proposals

> **Purpose**: Five architecture-grounded technical questions targeting TopLevelS bottlenecks, two hardware-software co-design collaboration proposals, and a concise follow-up message for Jay. All points are strictly grounded in public architecture (NRP Nautilus, Alveo U55C/XRT, AUP-ZU3/PYNQ, `hls4ml`) and measured results from this repository.

---

## 1. Five Technical Questions Targeting Core Bottlenecks

### Q1. Pre-Synthesis Fast-Fail Layer (`02 Review` -> `03 Build`)
- **Context**: TopLevelS reports `~6.5 agent-hours` for the U55C packet classifier and `~18 h (6 agent tasks)` for the 1.3B LLM, executing Vivado/Vitis builds on NRP Nautilus.
- **Question**:
  > "Between `02 Review` and `03 Build`, do your agents currently run a mandatory open-source **Pre-Synthesis Fast-Fail check** (e.g., Icarus Verilog / Verilator + Yosys in <30s to catch syntax errors, width overflows, and AXI4-Stream deadlocks), or do they wait for Vivado/Vitis synthesis to fail before iterating? In our PoC, running 2,000-vector RTL simulation + backpressure stress + Yosys `xcup` synthesis takes ~28 seconds."

### Q2. Automated AXI4-Stream Backpressure Handling
- **Context**: Under an Alveo XRT / AXI-DMA or 100GbE CMAC shell, downstream `m_axis_tready` deassertion can occur arbitrarily.
- **Question**:
  > "When an agent generates a fixed-latency pipeline core (e.g., `234` cycles), does TopLevelS gate the entire pipeline with a global `pipe_en`, or wrap it in a **credit-based elastic output FIFO**? Without a randomized `m_axis_tready` backpressure testbench, silent packet drops under stall are very easy to miss in unit tests."

### Q3. 0-DSP LUT-NN Routing Congestion & Retiming at 300 MHz
- **Context**: The U55C classifier achieves `47k LUT, 0 DSP @ 300 MHz`; our Yosys `xcup` synthesis of a similar 0-DSP shift-add MLP (`7,267 LUTs`, `268 CARRY4`, `0 DSP48E2`) highlights dense `LUT5/LUT6` + carry-chain adder trees.
- **Question**:
  > "When eliminating `DSP48E2` slices via pure LUT shift-add trees, how do your agents choose the exact pipeline retiming depth (e.g., `234` cycles) to close timing at 300 MHz without routing congestion? Is it driven by `hls4ml` `ReuseFactor`/pipeline pragmas, or does the agent parse Vivado WNS reports to insert register stages iteratively?"

### Q4. Multi-Tenant Vivado Licensing & JTAG Isolation on NRP Nautilus
- **Context**: NRP Nautilus hosts consolidated Alveo U55C nodes with direct host JTAG and a shared Xilinx License Server.
- **Question**:
  > "When multiple users trigger `03 Build` and `04 Deploy` concurrently on NRP, how do you orchestrate **Vivado license token queuing** and **exclusive board locking / JTAG reset** so prior bitstream state never leaks into the next `N/N bit-exact` self-test?"

### Q5. Fair CPU Contention Baselines
- **Context**: In our native `MSVC C++ /O2` benchmark on an `AMD Ryzen 9 9955HX`, an idle 24->20->8 integer MLP fits in L1 cache (`200 ns` p50, `400 ns` p99.99), but adding 32 background threads to simulate OS scheduler/cache contention spikes `p99.99` to **`14,700 ns` (`14.7 us`, 73.5x)**—while the FPGA pipeline stays at an estimated `780 ns` (`0 ns` jitter).
- **Question**:
  > "How do you configure CPU baselines when demonstrating deterministic FPGA advantage to systems engineers (e.g., core pinning, IRQ/OS load)? Showing both native C++ idle and OS-contended tail latency side by side makes the determinism argument much more compelling."

---

## 2. Two High-Value Collaboration Proposals

### Proposal A: 100G Line-Rate Inline Network Anomaly Filter (Alveo U55C)
- **Problem**: Software/eBPF firewalls suffer tens-of-microseconds tail spikes and packet drops during micro-burst DDoS floods.
- **Proposed Implementation on TopLevelS**:
  - Extend our verified **0-DSP `104-bit` packet classifier + AXI4-Stream elastic wrapper** to `512-bit` with `tkeep`/`tlast` pass-through for Alveo U55C 100GbE CMAC integration.
  - Plug our **Icarus Verilog backpressure + Yosys `xcup` fast-fail suite** between `02 Review` and `03 Build` to guarantee zero-drop handshaking and `0 DSP` before Vitis `.xclbin` linking.
- **Technical Boundary to Confirm**:
  - Do NRP's Alveo U55C nodes expose direct **QSFP28 100GbE CMAC / VitisNetP4** streaming to TopLevelS workloads, or is traffic currently limited to PCIe XDMA / HBM2 replay?

### Proposal B: Deterministic Closed-Loop Sensor-to-Actuator Pipeline (AUP-ZU3 / KV260)
- **Problem**: Robotics and drone control loops suffer from Linux scheduler jitter between sensor ingestion and actuator command output.
- **Proposed Implementation on TopLevelS**:
  - Chain our verified **26-cycle fixed-point FIR filter** (IMU/current denoising) with a compact **0-DSP quantized control policy** directly in PL fabric, bypassing ARM PS OS scheduling.
  - Package as a **PYNQ Overlay** (`.bit` + `.hwh`) where ARM PS handles high-level mission waypoints and live telemetry only.
- **Technical Boundary to Confirm**:
  - Does TopLevelS on KV260/AUP-ZU3 currently support custom user **`.xdc` pin constraints** (Pmod/SPI/PWM/CAN) auto-wired into the Vivado Block Design, or only standard board-level interfaces (MIPI + PYNQ DMA)?

---

## 3. Follow-Up Message Draft for Jay (5 Sentences)

> Hi Jay,
>
> I spent some time digging into the TopLevelS architecture and built an open-source hardware verification PoC for the Alveo U55C 0-DSP packet classifier and AUP-ZU3 FIR filter: `<GITHUB_REPO_URL>`.
>
> To explore how to cut down the multi-hour agent synthesis loop, I implemented a pluggable pre-synthesis fast-fail layer using Icarus Verilog (verifying 2,000/2,000 bit-exactness plus random AXI4-Stream `m_axis_tready` backpressure stalls with zero packet drops), Yosys `xcup` synthesis (confirming 0 `DSP48E2` usage), and a native C++ `/O2` contention benchmark comparing OS tail jitter against deterministic pipeline cycles.
>
> I also drafted two collaboration ideas around inline network filtering and deterministic robotics control loops. If you're open to it, could you introduce me to a couple of the core developers on the team?
>
> Best,
> [Your Name]
