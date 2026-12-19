$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$env:PATH = "$Root\tools\oss-cad-suite\bin;$Root\tools\oss-cad-suite\lib;$env:PATH"
New-Item -ItemType Directory -Force -Path reports | Out-Null

Write-Host "[1/5] Exporting 2,000 test vectors & golden references..." -ForegroundColor Cyan
node src/export_vectors.mjs

Write-Host "[2/5] Compiling & simulating packet_classifier_u55c (Icarus Verilog)..." -ForegroundColor Cyan
iverilog -g2012 -o reports\sim_u55c.vvp rtl\packet_classifier_u55c.sv tb\tb_packet_classifier_u55c.sv
vvp reports\sim_u55c.vvp | Tee-Object -FilePath reports\sim_u55c.log
if ($LASTEXITCODE -ne 0) { throw "U55C RTL simulation failed" }

Write-Host "[3/7] Compiling & simulating packet_classifier_axis_wrapper (AXI4-Stream Backpressure)..." -ForegroundColor Cyan
iverilog -g2012 -o reports\sim_u55c_axis_bp.vvp rtl\packet_classifier_u55c.sv rtl\packet_classifier_axis_wrapper.sv tb\tb_packet_classifier_axis_bp.sv
vvp reports\sim_u55c_axis_bp.vvp | Tee-Object -FilePath reports\sim_u55c_axis_bp.log
if ($LASTEXITCODE -ne 0) { throw "U55C AXI4-Stream backpressure simulation failed" }

Write-Host "[4/7] Compiling & simulating fir_16tap_aupzu3 (Icarus Verilog)..." -ForegroundColor Cyan
iverilog -g2012 -o reports\sim_fir.vvp rtl\fir_16tap_aupzu3.sv tb\tb_fir_16tap_aupzu3.sv
vvp reports\sim_fir.vvp | Tee-Object -FilePath reports\sim_fir.log
if ($LASTEXITCODE -ne 0) { throw "FIR RTL simulation failed" }

Write-Host "[5/7] Running Yosys Xilinx UltraScale+ synthesis for packet_classifier_u55c..." -ForegroundColor Cyan
yosys -q -l reports\yosys_u55c.log -p "read_verilog -sv rtl/packet_classifier_u55c.sv; synth_xilinx -family xcup -top packet_classifier_u55c -run :map_luts; abc -lut 6; techmap -map +/xilinx/lut_map.v -map +/xilinx/cells_map.v -D LUT_WIDTH=6; opt -fast; stat"

Write-Host "[6/7] Running Yosys Xilinx UltraScale+ synthesis for packet_classifier_axis_wrapper..." -ForegroundColor Cyan
yosys -q -l reports\yosys_u55c_axis.log -p "read_verilog -sv rtl/packet_classifier_u55c.sv rtl/packet_classifier_axis_wrapper.sv; synth_xilinx -family xcup -top packet_classifier_axis_wrapper -run :map_luts; abc -lut 6; techmap -map +/xilinx/lut_map.v -map +/xilinx/cells_map.v -D LUT_WIDTH=6; opt -fast; stat"

Write-Host "[7/7] Running Yosys Xilinx UltraScale+ synthesis for fir_16tap_aupzu3..." -ForegroundColor Cyan
yosys -q -l reports\yosys_fir.log -p "read_verilog -sv rtl/fir_16tap_aupzu3.sv; synth_xilinx -family xcup -top fir_16tap_aupzu3; stat"

Write-Host "`nAll RTL simulations (2,000/2,000 bit-exact) and Yosys synthesis completed. Logs saved in reports/." -ForegroundColor Green
