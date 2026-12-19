// ============================================================================
// Standard AXI4-Stream Wrapper for packet_classifier_u55c
// - Full AXI4-Stream handshake on both Slave (s_axis_*) and Master (m_axis_*)
// - Elastic 512x3-bit output FIFO + in-flight credit counter prevents packet
//   loss under arbitrary downstream m_axis_tready backpressure stalls.
// - 0 DSPs (pure LUT / FF / LUTRAM)
// ============================================================================
`timescale 1ns / 1ps

module packet_classifier_axis_wrapper #(
    parameter int PIPELINE_LATENCY = 234,
    parameter int FIFO_DEPTH       = 512,
    parameter int CREDIT_LIMIT     = 500
) (
    input  logic         aclk,
    input  logic         aresetn,

    // AXI4-Stream Slave (104-bit packet header in)
    input  logic [103:0] s_axis_tdata,
    input  logic         s_axis_tvalid,
    output logic         s_axis_tready,

    // AXI4-Stream Master (8-class prediction out)
    output logic [2:0]   m_axis_tdata,
    output logic         m_axis_tvalid,
    input  logic         m_axis_tready
);
    logic         core_s_tvalid;
    logic         core_s_tready;
    logic [2:0]   core_m_tdata;
    logic         core_m_tvalid;

    // Credit-based backpressure: total (in_flight + buffered) <= CREDIT_LIMIT < FIFO_DEPTH
    logic [9:0] in_flight_cnt;
    logic [9:0] fifo_cnt;
    logic [9:0] total_reserved;

    assign total_reserved = in_flight_cnt + fifo_cnt;
    assign s_axis_tready  = aresetn && (total_reserved < CREDIT_LIMIT) && core_s_tready;
    assign core_s_tvalid  = s_axis_tvalid && s_axis_tready;

    packet_classifier_u55c #(
        .PIPELINE_LATENCY(PIPELINE_LATENCY)
    ) u_core (
        .aclk(aclk),
        .aresetn(aresetn),
        .s_axis_tdata(s_axis_tdata),
        .s_axis_tvalid(core_s_tvalid),
        .s_axis_tready(core_s_tready),
        .m_axis_tdata(core_m_tdata),
        .m_axis_tvalid(core_m_tvalid)
    );

    // Elastic Output FIFO (512 x 3-bit)
    logic [2:0] fifo_mem [0:FIFO_DEPTH-1];
    logic [8:0] wr_ptr;
    logic [8:0] rd_ptr;

    wire do_push = core_m_tvalid;
    wire do_pop  = m_axis_tvalid && m_axis_tready;

    assign m_axis_tvalid = (fifo_cnt != 10'd0);
    assign m_axis_tdata  = fifo_mem[rd_ptr];

    always_ff @(posedge aclk) begin
        if (!aresetn) begin
            in_flight_cnt <= 10'd0;
            fifo_cnt      <= 10'd0;
            wr_ptr        <= 9'd0;
            rd_ptr        <= 9'd0;
        end else begin
            // In-flight tracking
            case ({core_s_tvalid, core_m_tvalid})
                2'b10: in_flight_cnt <= in_flight_cnt + 10'd1;
                2'b01: in_flight_cnt <= in_flight_cnt - 10'd1;
                default: ;
            endcase

            // FIFO write
            if (do_push) begin
                fifo_mem[wr_ptr] <= core_m_tdata;
                wr_ptr           <= wr_ptr + 9'd1;
            end

            // FIFO read
            if (do_pop) begin
                rd_ptr <= rd_ptr + 9'd1;
            end

            // FIFO occupancy
            case ({do_push, do_pop})
                2'b10: fifo_cnt <= fifo_cnt + 10'd1;
                2'b01: fifo_cnt <= fifo_cnt - 10'd1;
                default: ;
            endcase
        end
    end
endmodule
