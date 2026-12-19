`timescale 1ns / 1ps

module tb_packet_classifier_axis_bp;
    localparam int NUM_TESTS = 2000;

    logic         aclk = 1'b0;
    logic         aresetn = 1'b0;
    logic [103:0] s_axis_tdata = 104'd0;
    logic         s_axis_tvalid = 1'b0;
    logic         s_axis_tready;
    logic [2:0]   m_axis_tdata;
    logic         m_axis_tvalid;
    logic         m_axis_tready = 1'b1;

    always #1.667 aclk = ~aclk;

    packet_classifier_axis_wrapper #(
        .PIPELINE_LATENCY(234)
    ) dut (
        .aclk(aclk),
        .aresetn(aresetn),
        .s_axis_tdata(s_axis_tdata),
        .s_axis_tvalid(s_axis_tvalid),
        .s_axis_tready(s_axis_tready),
        .m_axis_tdata(m_axis_tdata),
        .m_axis_tvalid(m_axis_tvalid),
        .m_axis_tready(m_axis_tready)
    );

    logic [103:0] pkt_mem  [0:NUM_TESTS-1];
    logic [3:0]   gold_mem [0:NUM_TESTS-1];

    int cycle_cnt = 0;
    int in_idx    = 0;
    int out_idx   = 0;
    int pass_cnt  = 0;
    int fail_cnt  = 0;
    int bp_stalls = 0;
    int up_stalls = 0;
    int rng_state = 32'h13572468;

    initial begin
        $readmemh("vectors/u55c_packets.hex", pkt_mem);
        $readmemh("vectors/u55c_golden.hex", gold_mem);

        $dumpfile("reports/packet_classifier_axis_bp.vcd");
        $dumpvars(0, tb_packet_classifier_axis_bp.aclk,
                     tb_packet_classifier_axis_bp.aresetn,
                     tb_packet_classifier_axis_bp.s_axis_tvalid,
                     tb_packet_classifier_axis_bp.s_axis_tready,
                     tb_packet_classifier_axis_bp.m_axis_tvalid,
                     tb_packet_classifier_axis_bp.m_axis_tready,
                     tb_packet_classifier_axis_bp.m_axis_tdata);

        aresetn = 1'b0;
        m_axis_tready = 1'b0;
        repeat (5) @(posedge aclk);
        @(negedge aclk);
        aresetn = 1'b1;

        // Drive all 2,000 packets respecting s_axis_tready while randomly stalling m_axis_tready
        while (out_idx < NUM_TESTS) begin
            @(negedge aclk);
            // Pseudo-random backpressure (~45% stall + occasional long burst stalls)
            rng_state = rng_state * 32'd1664525 + 32'd1013904223;
            if ((cycle_cnt > 400 && cycle_cnt < 950)) begin
                // Force a sustained 550-cycle downstream stall window to stress FIFO + s_axis_tready
                m_axis_tready = 1'b0;
            end else begin
                m_axis_tready = (rng_state[3:0] > 4'd6);
            end

            if (in_idx < NUM_TESTS) begin
                s_axis_tdata  = pkt_mem[in_idx];
                s_axis_tvalid = 1'b1;
            end else begin
                s_axis_tdata  = 104'd0;
                s_axis_tvalid = 1'b0;
            end
        end

        @(negedge aclk);
        s_axis_tvalid = 1'b0;
        repeat (10) @(posedge aclk);

        $display("============================================================");
        $display("AXI4-Stream Backpressure Report: packet_classifier_axis_wrapper");
        $display("  Vectors Sent     : %0d", in_idx);
        $display("  Vectors Received : %0d", out_idx);
        $display("  Bit-Exact Pass   : %0d / %0d", pass_cnt, NUM_TESTS);
        $display("  Failures         : %0d", fail_cnt);
        $display("  Downstream Stalls: %0d cycles (m_axis_tready=0)", bp_stalls);
        $display("  Upstream Stalls  : %0d cycles (s_axis_tready=0)", up_stalls);
        $display("============================================================");

        if (in_idx != NUM_TESTS || out_idx != NUM_TESTS || pass_cnt != NUM_TESTS || fail_cnt != 0) begin
            $display("STATUS: FAILED");
            $fatal(1, "AXI4-Stream backpressure test failed!");
        end else begin
            $display("STATUS: PASSED (2000/2000 BIT-EXACT UNDER BACKPRESSURE)");
        end
        $finish;
    end

    always @(posedge aclk) begin
        if (aresetn) begin
            cycle_cnt++;
            if (s_axis_tvalid && s_axis_tready && in_idx < NUM_TESTS) begin
                in_idx++;
            end else if (s_axis_tvalid && !s_axis_tready) begin
                up_stalls++;
            end

            if (!m_axis_tready) bp_stalls++;

            if (m_axis_tvalid && m_axis_tready) begin
                if (m_axis_tdata === gold_mem[out_idx][2:0]) begin
                    pass_cnt++;
                end else begin
                    fail_cnt++;
                    if (fail_cnt <= 10)
                        $display("MISMATCH idx=%0d: got=%0d, expected=%0d", out_idx, m_axis_tdata, gold_mem[out_idx][2:0]);
                end
                out_idx++;
            end
        end
    end
endmodule
