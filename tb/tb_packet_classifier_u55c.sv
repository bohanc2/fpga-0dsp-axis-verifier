`timescale 1ns / 1ps

module tb_packet_classifier_u55c;
    localparam int NUM_TESTS = 2000;
    localparam int LATENCY   = 234;

    logic         aclk = 1'b0;
    logic         aresetn = 1'b0;
    logic [103:0] s_axis_tdata = 104'd0;
    logic         s_axis_tvalid = 1'b0;
    logic         s_axis_tready;
    logic [2:0]   m_axis_tdata;
    logic         m_axis_tvalid;

    // 300 MHz clock (3.333 ns period -> ~1.667 ns half-period; use 1.667ns)
    always #1.667 aclk = ~aclk;

    packet_classifier_u55c #(
        .PIPELINE_LATENCY(LATENCY)
    ) dut (
        .aclk(aclk),
        .aresetn(aresetn),
        .s_axis_tdata(s_axis_tdata),
        .s_axis_tvalid(s_axis_tvalid),
        .s_axis_tready(s_axis_tready),
        .m_axis_tdata(m_axis_tdata),
        .m_axis_tvalid(m_axis_tvalid)
    );

    logic [103:0] pkt_mem  [0:NUM_TESTS-1];
    logic [3:0]   gold_mem [0:NUM_TESTS-1];
    int           in_cycle [0:NUM_TESTS-1];

    int cycle_cnt = 0;
    int out_idx   = 0;
    int pass_cnt  = 0;
    int fail_cnt  = 0;
    int lat_min   = 999999;
    int lat_max   = 0;

    initial begin
        $readmemh("vectors/u55c_packets.hex", pkt_mem);
        $readmemh("vectors/u55c_golden.hex", gold_mem);

        $dumpfile("reports/packet_classifier_u55c.vcd");
        $dumpvars(0, tb_packet_classifier_u55c.aclk,
                     tb_packet_classifier_u55c.aresetn,
                     tb_packet_classifier_u55c.s_axis_tvalid,
                     tb_packet_classifier_u55c.s_axis_tdata,
                     tb_packet_classifier_u55c.m_axis_tvalid,
                     tb_packet_classifier_u55c.m_axis_tdata);

        // Synchronous reset for 4 cycles
        aresetn = 1'b0;
        repeat (4) @(posedge aclk);
        @(negedge aclk);
        aresetn = 1'b1;

        // Drive 2,000 packets, 1 per cycle
        for (int i = 0; i < NUM_TESTS; i++) begin
            @(negedge aclk);
            s_axis_tdata  = pkt_mem[i];
            s_axis_tvalid = 1'b1;
            in_cycle[i]   = cycle_cnt;
        end

        // Deassert valid and flush pipeline
        @(negedge aclk);
        s_axis_tvalid = 1'b0;
        s_axis_tdata  = 104'd0;

        repeat (LATENCY + 20) @(posedge aclk);

        $display("============================================================");
        $display("RTL Simulation Report: packet_classifier_u55c (Icarus Verilog)");
        $display("  Vectors Tested : %0d", out_idx);
        $display("  Bit-Exact Pass : %0d / %0d", pass_cnt, NUM_TESTS);
        $display("  Failures       : %0d", fail_cnt);
        $display("  Latency Range  : min=%0d, max=%0d cycles (expected %0d)", lat_min, lat_max, LATENCY);
        $display("============================================================");

        if (out_idx != NUM_TESTS || pass_cnt != NUM_TESTS || fail_cnt != 0 || lat_min != LATENCY || lat_max != LATENCY) begin
            $display("STATUS: FAILED");
            $fatal(1, "RTL verification failed!");
        end else begin
            $display("STATUS: PASSED (2000/2000 BIT-EXACT)");
        end
        $finish;
    end

    always @(posedge aclk) begin
        if (aresetn) begin
            if (m_axis_tvalid) begin
                int lat;
                lat = cycle_cnt - in_cycle[out_idx];
                if (lat < lat_min) lat_min = lat;
                if (lat > lat_max) lat_max = lat;
                if (m_axis_tdata === gold_mem[out_idx][2:0]) begin
                    pass_cnt++;
                end else begin
                    fail_cnt++;
                    if (fail_cnt <= 10)
                        $display("MISMATCH idx=%0d: got=%0d, expected=%0d", out_idx, m_axis_tdata, gold_mem[out_idx][2:0]);
                end
                out_idx++;
            end
            cycle_cnt++;
        end
    end
endmodule
