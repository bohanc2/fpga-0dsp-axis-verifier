.PHONY: all vectors sim synth clean

all:
	powershell -ExecutionPolicy Bypass -File scripts/verify_rtl.ps1

vectors:
	node src/export_vectors.mjs

clean:
	rm -f reports/*.vvp reports/*.vcd reports/*.log
