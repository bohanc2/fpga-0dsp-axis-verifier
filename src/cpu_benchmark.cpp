#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <numeric>
#include <sstream>
#include <string>
#include <thread>
#include <vector>
#include "model_weights.hpp"

struct Packet104 {
    uint32_t src_ip;
    uint32_t dst_ip;
    uint16_t src_port;
    uint16_t dst_port;
    uint8_t  proto_flags;
};

static inline Packet104 parse_hex_packet(const std::string& hex) {
    auto byte_at = [&](size_t idx) -> uint8_t {
        return static_cast<uint8_t>(std::stoul(hex.substr(idx * 2, 2), nullptr, 16));
    };
    Packet104 p{};
    p.src_ip = (uint32_t(byte_at(0)) << 24) | (uint32_t(byte_at(1)) << 16) |
               (uint32_t(byte_at(2)) << 8)  |  uint32_t(byte_at(3));
    p.dst_ip = (uint32_t(byte_at(4)) << 24) | (uint32_t(byte_at(5)) << 16) |
               (uint32_t(byte_at(6)) << 8)  |  uint32_t(byte_at(7));
    p.src_port = (uint16_t(byte_at(8)) << 8) | uint16_t(byte_at(9));
    p.dst_port = (uint16_t(byte_at(10)) << 8) | uint16_t(byte_at(11));
    p.proto_flags = byte_at(12);
    return p;
}

static inline int classify_packet(const Packet104& p) {
    const uint8_t proto = (p.proto_flags >> 4) & 0xf;
    const uint8_t flags = p.proto_flags & 0xf;
    const uint8_t src0 = (p.src_ip >> 24) & 0xff;
    const uint8_t src1 = (p.src_ip >> 16) & 0xff;

    int32_t f[NUM_FEATURES];
    f[0]  = (proto == 6) ? 64 : 0;
    f[1]  = (proto == 1) ? 64 : 0;
    f[2]  = (proto == 2) ? 64 : 0;
    f[3]  = (flags & 0x1) ? 64 : 0;
    f[4]  = (flags & 0x2) ? 64 : 0;
    f[5]  = (flags & 0x4) ? 64 : 0;
    f[6]  = (flags & 0x8) ? 64 : 0;
    f[7]  = (p.dst_port == 80 || p.dst_port == 443 || p.dst_port == 8080 || p.dst_port == 8443) ? 64 : 0;
    f[8]  = (p.dst_port == 53) ? 64 : 0;
    f[9]  = (p.dst_port == 22 || p.dst_port == 2222) ? 64 : 0;
    f[10] = (p.dst_port == 554 || p.dst_port == 1935 || (p.dst_port >= 8500 && p.dst_port <= 8999)) ? 64 : 0;
    f[11] = (p.dst_port == 5060 || p.dst_port == 5061 || (p.dst_port >= 16384 && p.dst_port <= 32767)) ? 64 : 0;
    f[12] = (p.dst_port == 27015 || p.dst_port == 3074 || p.dst_port == 7777 || p.dst_port == 25565) ? 64 : 0;
    f[13] = (p.dst_port >= 49152 && p.src_port >= 49152) ? 64 : 0;
    f[14] = (p.src_port >= 16384 && p.src_port <= 32767) ? 64 : 0;
    f[15] = (p.dst_port < 1024) ? 64 : 0;
    f[16] = (src0 == 10) ? 64 : 0;
    f[17] = (src0 == 192 && src1 == 0) ? 64 : 0;
    f[18] = ((flags & 0x8) || ((flags & 0x5) == 0x5)) ? 64 : 0;
    f[19] = (p.dst_port >> 10) & 0x3f;
    f[20] = (p.dst_port >> 4) & 0x3f;
    f[21] = (p.src_port >> 10) & 0x3f;
    f[22] = (p.dst_ip >> 24) & 0x3f;
    f[23] = 64;

    int32_t h[NUM_HIDDEN];
    for (int j = 0; j < NUM_HIDDEN; ++j) {
        int32_t acc = QB1[j];
        for (int i = 0; i < NUM_FEATURES; ++i) {
            acc += f[i] * QW1[j][i];
        }
        int32_t shifted = acc >> 6;
        h[j] = shifted > 0 ? shifted : 0;
    }

    int best_cls = 0;
    int32_t best_val = INT32_MIN;
    for (int k = 0; k < NUM_CLASSES; ++k) {
        int32_t acc = QB2[k];
        for (int j = 0; j < NUM_HIDDEN; ++j) {
            acc += h[j] * QW2[k][j];
        }
        if (acc > best_val) {
            best_val = acc;
            best_cls = k;
        }
    }
    return best_cls;
}

struct Stats {
    int64_t min_ns;
    int64_t p50_ns;
    int64_t avg_ns;
    int64_t p99_ns;
    int64_t p9999_ns;
    int64_t max_ns;
    int matches;
};

static Stats run_pass(const std::vector<Packet104>& pkts, const std::vector<int>& golden) {
    volatile int sink = 0;
    for (size_t i = 0; i < 1000; ++i) {
        sink = classify_packet(pkts[i % pkts.size()]);
    }

    std::vector<int64_t> lat(pkts.size());
    int matches = 0;
    int64_t sum = 0;

    for (size_t i = 0; i < pkts.size(); ++i) {
        auto t0 = std::chrono::steady_clock::now();
        int pred = classify_packet(pkts[i]);
        auto t1 = std::chrono::steady_clock::now();
        sink = pred;
        int64_t ns = std::chrono::duration_cast<std::chrono::nanoseconds>(t1 - t0).count();
        lat[i] = ns;
        sum += ns;
        if (pred == golden[i]) matches++;
    }
    (void)sink;

    std::sort(lat.begin(), lat.end());
    auto pct = [&](double p) -> int64_t {
        size_t idx = std::min(lat.size() - 1, static_cast<size_t>((p / 100.0) * lat.size()));
        return lat[idx];
    };

    return Stats{
        lat.front(),
        pct(50.0),
        sum / static_cast<int64_t>(pkts.size()),
        pct(99.0),
        pct(99.99),
        lat.back(),
        matches
    };
}

int main() {
    std::vector<Packet104> pkts;
    std::vector<int> golden;

    std::ifstream fp("vectors/u55c_packets.hex");
    std::ifstream fg("vectors/u55c_golden.hex");
    std::string line;
    while (std::getline(fp, line)) {
        if (!line.empty() && line.back() == '\r') line.pop_back();
        if (!line.empty()) pkts.push_back(parse_hex_packet(line));
    }
    while (std::getline(fg, line)) {
        if (!line.empty() && line.back() == '\r') line.pop_back();
        if (!line.empty()) golden.push_back(std::stoi(line, nullptr, 16));
    }

    if (pkts.size() != 2000 || golden.size() != 2000) {
        std::cerr << "Error: expected 2000 vectors, got " << pkts.size() << "\n";
        return 1;
    }

    // 1. Idle pass
    Stats idle = run_pass(pkts, golden);

    // 2. Contended / OS-loaded pass (2x hardware threads competing for CPU & cache)
    std::atomic<bool> stop_load{false};
    unsigned int hw_threads = std::thread::hardware_concurrency();
    if (hw_threads == 0) hw_threads = 8;
    unsigned int num_workers = hw_threads * 2;
    std::vector<std::thread> workers;
    for (unsigned int w = 0; w < num_workers; ++w) {
        workers.emplace_back([&stop_load, w]() {
            std::vector<uint64_t> buf(65536, w + 1);
            uint64_t acc = 0;
            while (!stop_load.load(std::memory_order_relaxed)) {
                for (size_t i = 0; i < buf.size(); i += 16) {
                    buf[i] = buf[i] * 6364136223846793005ULL + 1;
                    acc += buf[i];
                }
                std::this_thread::yield();
            }
            volatile uint64_t sink = acc;
            (void)sink;
        });
    }

    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    Stats loaded = run_pass(pkts, golden);

    stop_load.store(true, std::memory_order_relaxed);
    for (auto& t : workers) t.join();

    std::ofstream out("reports/cpu_benchmark_cpp.json");
    out << "{\n"
        << "  \"compiler\": \"MSVC cl.exe /O2 /EHsc /std:c++17\",\n"
        << "  \"numPackets\": " << pkts.size() << ",\n"
        << "  \"idle\": {\n"
        << "    \"matchGolden\": \"" << idle.matches << "/" << pkts.size() << "\",\n"
        << "    \"minNs\": " << idle.min_ns << ",\n"
        << "    \"p50Ns\": " << idle.p50_ns << ",\n"
        << "    \"avgNs\": " << idle.avg_ns << ",\n"
        << "    \"p99Ns\": " << idle.p99_ns << ",\n"
        << "    \"p9999Ns\": " << idle.p9999_ns << ",\n"
        << "    \"maxNs\": " << idle.max_ns << "\n"
        << "  },\n"
        << "  \"loaded\": {\n"
        << "    \"workerThreads\": " << num_workers << ",\n"
        << "    \"matchGolden\": \"" << loaded.matches << "/" << pkts.size() << "\",\n"
        << "    \"minNs\": " << loaded.min_ns << ",\n"
        << "    \"p50Ns\": " << loaded.p50_ns << ",\n"
        << "    \"avgNs\": " << loaded.avg_ns << ",\n"
        << "    \"p99Ns\": " << loaded.p99_ns << ",\n"
        << "    \"p9999Ns\": " << loaded.p9999_ns << ",\n"
        << "    \"maxNs\": " << loaded.max_ns << "\n"
        << "  }\n"
        << "}\n";
    out.close();

    std::cout << "C++ /O2 Benchmark complete.\n"
              << "  Idle   : min=" << idle.min_ns << "ns, p50=" << idle.p50_ns
              << "ns, avg=" << idle.avg_ns << "ns, p99=" << idle.p99_ns
              << "ns, p99.99=" << idle.p9999_ns << "ns\n"
              << "  Loaded : min=" << loaded.min_ns << "ns, p50=" << loaded.p50_ns
              << "ns, avg=" << loaded.avg_ns << "ns, p99=" << loaded.p99_ns
              << "ns, p99.99=" << loaded.p9999_ns << "ns\n";
    return 0;
}
