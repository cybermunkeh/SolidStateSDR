#define NOMINMAX
#include <windows.h>
#include <setupapi.h>
#include <io.h>
#include <fcntl.h>
#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <iostream>
#include <mutex>
#include <sstream>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>
#include <deque>
#include <regex>
#include <functional>
#include <fstream>
#include <filesystem>
#include "../rsp1-direct/native_dsp.hpp"
#include "zephyr_usb.hpp"

// ESP-SDR serial protocol v6. No SDRplay runtime or firmware modification.
struct Config {
    int mhz = 2442, rate = 16000000, bins = 2048, gain = -1;
    float minimum = -100, maximum = -25;
    int bandwidth = 0, offset = 0, detector = 0, dc = 1, dual = 1;
    int stride = 1, units = 1, stats = 1, duration = 500, lpf = -1;
    int mode = 0, decimation = 128, bits = 8, shift = 7, iq_mode = 0;
    std::string window = "hann", demod = "wfm";
    int audio_bandwidth = 180000, audio_offset = 0, dsp_dc = 0;
    bool operator==(const Config&) const = default;
};
static void validate(const Config& c) {
    if (c.mhz < 100 || c.mhz > 6000 || (c.rate != 16000000 && c.rate != 40000000 && c.rate != 80000000)
        || (c.mode == 0 ? (c.bins != 256 && c.bins != 512 && c.bins != 1024 && c.bins != 2048)
                       : (c.bins < 1024 || c.bins > 32768 || (c.bins & (c.bins - 1))))
        || c.gain < -1 || c.gain > 82 || !std::isfinite(c.minimum) || !std::isfinite(c.maximum) || c.maximum <= c.minimum)
        throw std::runtime_error("Invalid ESP-SDR configuration");
    if ((c.bandwidth != 0 && (c.bandwidth < 13 || c.bandwidth > 69)) || c.offset < -1000 || c.offset > 1000
        || c.detector < 0 || c.detector > 1 || c.dc < 0 || c.dc > 1 || c.dual < 0 || c.dual > 2
        || c.stride < 1 || c.stride > 64 || c.units < 1 || c.units > 1000 || c.stats < 0 || c.stats > 1
        || (c.duration != 0 && (c.duration < 100 || c.duration > 1000)) || c.lpf < -1 || c.lpf > 63 || c.mode < 0 || c.mode > 1
        || c.decimation < 64 || c.decimation > 1024 || (c.decimation & (c.decimation - 1))
        || (c.bits != 4 && c.bits != 8 && c.bits != 16) || c.shift < 0 || c.shift > 24 || (c.iq_mode != 0 && c.iq_mode != 2))
        throw std::runtime_error("Invalid ESP-SDR advanced settings");
    const int output_rate = c.rate / c.decimation;
    if (c.mode && (output_rate > (c.bits == 16 ? 125000 : 250000) || (c.duration && c.bins > output_rate * c.duration / 1000)))
        throw std::runtime_error("IQ rate exceeds USB budget or FFT window exceeds capture duration");
}
static Config parse_config(std::istream& input) {
    Config c;
    if (!(input >> c.mhz >> c.rate >> c.bins >> c.gain >> c.minimum >> c.maximum)) throw std::runtime_error("Malformed ESP-SDR control");
    input >> std::ws;
    if (!input.eof() && !(input >> c.bandwidth >> c.offset >> c.detector >> c.dc >> c.dual >> c.stride >> c.units >> c.stats >> c.duration >> c.lpf
        >> c.mode >> c.decimation >> c.bits >> c.shift >> c.iq_mode >> c.window >> c.demod >> c.audio_bandwidth >> c.audio_offset >> c.dsp_dc))
        throw std::runtime_error("Malformed ESP-SDR advanced control");
    validate(c); return c;
}
static std::string json_string(const std::string& value) {
    std::string result = "\"";
    for (unsigned char c : value) {
        if (c == '"' || c == '\\') { result += '\\'; result += c; }
        else if (c == '\n') result += "\\n";
        else if (c == '\r') result += "\\r";
        else if (c >= 32) result += c;
    }
    return result + '"';
}
static void event(const std::string& kind, const std::string& command, const std::string& reply, unsigned id = 0, const std::vector<unsigned char>& data = {}) {
    std::string hex; hex.reserve(data.size() * 2);
    static constexpr char digits[] = "0123456789abcdef";
    for (auto c : data) { hex += digits[c >> 4]; hex += digits[c & 15]; }
    const auto text = "{\"kind\":" + json_string(kind) + ",\"command\":" + json_string(command) + ",\"reply\":" + json_string(reply)
        + ",\"id\":" + std::to_string(id) + ",\"payloadHex\":" + json_string(hex) + "}";
    std::fprintf(stderr, "EVENT %s\n", text.c_str());
}
static unsigned crc32(const unsigned char* bytes, size_t count) {
    unsigned crc = ~0u;
    for (size_t i = 0; i < count; ++i) {
        crc ^= bytes[i];
        for (int bit = 0; bit < 8; ++bit) crc = (crc >> 1) ^ (0xedb88320u & (0u - (crc & 1u)));
    }
    return ~crc;
}
class Serial {
    HANDLE handle = INVALID_HANDLE_VALUE;
public:
    explicit Serial(const std::string& port) {
        if (port.size() < 4 || port.substr(0, 3) != "COM" || port.find_first_not_of("0123456789", 3) != std::string::npos)
            throw std::runtime_error("Expected a Windows COM port");
        handle = CreateFileA(("\\\\.\\" + port).c_str(), GENERIC_READ | GENERIC_WRITE, 0, nullptr, OPEN_EXISTING, 0, nullptr);
        if (handle == INVALID_HANDLE_VALUE) throw std::runtime_error("Cannot open " + port + ": Windows error " + std::to_string(GetLastError()));
        DCB dcb{}; dcb.DCBlength = sizeof(dcb);
        if (!GetCommState(handle, &dcb)) { CloseHandle(handle); throw std::runtime_error("Cannot read serial settings"); }
        dcb.BaudRate = 2000000; dcb.ByteSize = 8; dcb.Parity = NOPARITY; dcb.StopBits = ONESTOPBIT;
        dcb.fBinary = TRUE; dcb.fOutxCtsFlow = FALSE; dcb.fOutxDsrFlow = FALSE;
        dcb.fDtrControl = DTR_CONTROL_DISABLE; dcb.fRtsControl = RTS_CONTROL_DISABLE;
        dcb.fOutX = FALSE; dcb.fInX = FALSE; dcb.fDsrSensitivity = FALSE;
        COMMTIMEOUTS timeouts{0, 0, 1500, 0, 1500};
        if (!SetCommState(handle, &dcb) || !SetCommTimeouts(handle, &timeouts)) {
            CloseHandle(handle); throw std::runtime_error("Cannot configure serial port");
        }
        SetupComm(handle, 65536, 4096);
    }
    ~Serial() { if (handle != INVALID_HANDLE_VALUE) CloseHandle(handle); }
    void write(const void* data, size_t size) {
        DWORD written = 0;
        if (!WriteFile(handle, data, static_cast<DWORD>(size), &written, nullptr) || written != size)
            throw std::runtime_error("ESP-SDR USB write failed");
    }
    void write(const std::string& text) { write(text.data(), text.size()); }
    void exact(void* destination, size_t count) {
        auto* bytes = static_cast<unsigned char*>(destination);
        while (count) {
            DWORD received = 0;
            if (!ReadFile(handle, bytes, static_cast<DWORD>(count), &received, nullptr) || !received)
                throw std::runtime_error("ESP-SDR USB read timed out or device disconnected");
            bytes += received; count -= received;
        }
    }
    std::string line(std::string prefix = {}) {
        while (prefix.size() < 8192) {
            char c; exact(&c, 1);
            if (c == '\n') {
                if (prefix.empty()) continue;
                return prefix;
            }
            if (c != '\r') prefix += c;
        }
        throw std::runtime_error("ESP-SDR reply exceeds limit");
    }
    std::string query(const std::string& command) {
        write(command + "\n");
        return line();
    }
    std::string command(const std::string& command) {
        auto reply = query(command);
        if (reply.starts_with("ERR")) throw std::runtime_error(command + ": " + reply);
        return reply;
    }
    void sync() {
        // SYNC takes an unsigned decimal nonce, not an arbitrary string.
        const auto marker = "SYNC " + std::to_string(GetTickCount64());
        std::this_thread::sleep_for(std::chrono::milliseconds(1200));
        for (int attempt = 0; attempt < 5; ++attempt) {
            write("\nRELEASE\n" + marker + "\n");
            try { for (int n = 0; n < 30; ++n) if (line() == marker) return; }
            catch (const std::exception&) {}
        }
        throw std::runtime_error("ESP-SDR synchronization failed");
    }
};
static std::atomic<bool> running{true};
static std::mutex config_mutex;
static Config requested;
struct Job { unsigned id; std::string command; };
static std::deque<Job> jobs;
static bool interrupt_run(const Config& active) {
    std::lock_guard lock(config_mutex);
    return !running || !jobs.empty() || requested != active;
}
static std::string read_iq(Serial& serial, const Config& config, int duration,
    const std::function<void(const std::vector<unsigned char>&, unsigned, unsigned long long)>& consume,
    const std::function<bool()>& interrupt = {}) {
    const int rate = config.rate == 16000000 ? 6 : config.rate == 40000000 ? 1 : 0;
    const auto reply = serial.command("IQS " + std::to_string(duration) + " " + std::to_string(config.decimation) + " " + std::to_string(config.bits)
        + " " + std::to_string(rate) + " " + std::to_string(config.shift) + " " + std::to_string(config.iq_mode));
    if (!reply.starts_with("IQS ")) throw std::runtime_error("Unexpected IQS start: " + reply);
    bool stop_sent = false;
    for (;;) {
        if (!stop_sent && interrupt && interrupt()) { serial.write("\n"); stop_sent = true; }
        std::vector<unsigned char> packet(24);
        serial.exact(packet.data(), 4);
        if (!std::memcmp(packet.data(), "IQSE", 4)) {
            const auto end = serial.line("IQSE");
            if (!end.starts_with("IQSEND 0 ")) throw std::runtime_error(end);
            return reply + "\n" + end;
        }
        if (std::memcmp(packet.data(), "IQS1", 4)) throw std::runtime_error("Lost IQS framing");
        serial.exact(packet.data() + 4, 20);
        unsigned short count, dec; unsigned long long first;
        std::memcpy(&count, packet.data() + 16, 2); std::memcpy(&dec, packet.data() + 20, 2); std::memcpy(&first, packet.data() + 8, 8);
        if (!count || packet[18] != config.bits || dec != config.decimation) throw std::runtime_error("Invalid IQS shape");
        const size_t payload = (size_t(count) * config.bits * 2 + 7) / 8;
        if (payload > 1024) throw std::runtime_error("IQS packet exceeds limit");
        packet.resize(28 + payload); serial.exact(packet.data() + 24, payload + 4);
        unsigned expected; std::memcpy(&expected, packet.data() + 24 + payload, 4);
        if (crc32(packet.data(), 24 + payload) != expected) throw std::runtime_error("IQS CRC mismatch");
        consume(packet, count, first);
    }
}
static void device_info(Serial& serial) {
    for (const auto* command : {"INFO", "CAPS", "VERSION?", "TRANSPORT?", "LIMITS?", "RANGE?", "SPECINFO?", "GAIN?", "DUAL?", "ASSIST?", "DC?", "LPF?", "RINGINFO?", "GPIO?"})
        event("device", command, serial.query(command));
}
static void run_job(Serial& serial, const Job& job) {
    const auto& command = job.command;
    if (command == "REFRESH") { device_info(serial); event("result", command, "OK", job.id); return; }
    static const std::regex simple("(INFO|CAPS|VERSION\\?|TRANSPORT\\?|LIMITS\\?|RANGE\\?|SPECINFO\\?|GAIN\\?|DUAL\\?|ASSIST\\?|DC\\?|LPF\\?|RINGINFO\\?|GPIO\\?|GPIO [0-9]{1,2} [Z01])");
    if (std::regex_match(command, simple)) {
        event("result", command, serial.query(command), job.id);
        if (command.starts_with("GPIO ")) event("device", "GPIO?", serial.query("GPIO?"));
        return;
    }
    std::istringstream input(command); std::string tag; unsigned count, rate;
    input >> tag >> count >> rate;
    if (tag == "IQREC" && !input.fail()) {
        // IQREC duration decimation bits rate-code shift mode.
        Config c; c.decimation = rate;
        int code;
        if (!(input >> c.bits >> code >> c.shift >> c.iq_mode) || count < 100 || count > 2000 || (code != 0 && code != 1 && code != 6)) {
            event("result", command, "ERR IQ recording arguments", job.id); return;
        }
        c.rate = code == 6 ? 16000000 : code == 1 ? 40000000 : 80000000;
        try { validate(c); } catch (const std::exception& e) { event("result", command, "ERR " + std::string(e.what()), job.id); return; }
        std::vector<unsigned char> data;
        const auto reply = read_iq(serial, c, count, [&](const auto& packet, unsigned, unsigned long long) {
            if (data.size() + packet.size() > 4 * 1024 * 1024) throw std::runtime_error("IQ recording exceeds limit");
            data.insert(data.end(), packet.begin(), packet.end());
        });
        event("result", command, reply, job.id, data); return;
    }
    if ((tag == "CAP" || tag == "CAP16" || tag == "CAP20" || tag == "RXRUN") && !input.fail() && count >= 256 && count <= 16380 && (rate == 0 || rate == 1 || rate == 6)) {
        unsigned repeats = 1, format = tag == "CAP" ? 32 : tag == "CAP16" ? 16 : 20;
        if (tag == "RXRUN" && (!(input >> repeats >> format) || repeats < 1 || repeats > 64 || (format != 16 && format != 20))) {
            event("result", command, "ERR capture arguments", job.id); return;
        }
        serial.write(command + "\n");
        std::vector<unsigned char> data; std::string reports;
        for (unsigned n = 0; n < repeats; ++n) {
            auto reply = serial.line();
            if (reply.starts_with("ERR")) { event("result", command, reply, job.id); return; }
            std::istringstream header(reply); std::string data_tag, checksum; unsigned samples, micros;
            if (!(header >> data_tag >> samples >> checksum >> micros) || data_tag != "DATA" || samples != count)
                throw std::runtime_error("Lost capture framing");
            const size_t size = (size_t(samples) * format + 7) / 8;
            const size_t offset = data.size(); data.resize(offset + size); serial.exact(data.data() + offset, size);
            if (crc32(data.data() + offset, size) != std::stoul(checksum, nullptr, 16)) throw std::runtime_error("Capture CRC mismatch");
            reports += reply + "\n";
        }
        if (tag == "RXRUN") { const auto end = serial.line(); if (end != "END") throw std::runtime_error("RXRUN end missing"); reports += end; }
        event("result", command, reports, job.id, data); return;
    }
    if (tag == "RING" && !input.fail() && count >= 1 && count <= 1000 && (rate == 0 || rate == 1 || rate == 6)) {
        const auto reply = serial.query(command);
        event("result", command, reply, job.id); return;
    }
    if (tag == "RINGCAP" && !input.fail() && count >= 1 && count <= 3 && (rate == 0 || rate == 1 || rate == 6)) {
        auto reply = serial.query(command);
        if (reply.starts_with("ERR") || reply.starts_with("RINGCAP")) { event("result", command, reply, job.id); return; }
        std::istringstream header(reply); std::string data_tag, checksum; unsigned units, hz, n0, n1, n2;
        if (!(header >> data_tag >> units >> hz >> n0 >> n1 >> n2 >> checksum) || data_tag != "RINGDATA" || units != count || n0 + n1 + n2 > 49152)
            throw std::runtime_error("Lost RINGCAP framing");
        std::vector<unsigned char> data((n0 + n1 + n2) * 4); serial.exact(data.data(), data.size());
        if (crc32(data.data(), data.size()) != std::stoul(checksum, nullptr, 16)) throw std::runtime_error("RINGCAP CRC mismatch");
        const auto end = serial.line(); if (!end.starts_with("RINGCAP 0 ")) throw std::runtime_error(end);
        event("result", command, reply + "\n" + end, job.id, data); return;
    }
    event("result", command, "ERR unsupported command or arguments", job.id);
}
static BOOL WINAPI console_handler(DWORD) { running = false; return TRUE; }

// Enumerate only Espressif USB Serial/JTAG ports. Opening unrelated serial
// devices or probing an active receiver would change their session state.
static void discover_ports() {
    const auto devices = SetupDiGetClassDevsA(nullptr, "USB", nullptr, DIGCF_PRESENT | DIGCF_ALLCLASSES);
    if (devices == INVALID_HANDLE_VALUE) throw std::runtime_error("USB enumeration failed");
    SP_DEVINFO_DATA info{};
    info.cbSize = sizeof(info);
    for (DWORD index = 0; SetupDiEnumDeviceInfo(devices, index, &info); ++index) {
        char id[512]{};
        if (!SetupDiGetDeviceInstanceIdA(devices, &info, id, sizeof(id), nullptr)
            || std::string_view(id).find("VID_303A&PID_1001") == std::string_view::npos) continue;
        const auto key = SetupDiOpenDevRegKey(devices, &info, DICS_FLAG_GLOBAL, 0, DIREG_DEV, KEY_QUERY_VALUE);
        if (key == INVALID_HANDLE_VALUE) continue;
        char port[32]{};
        DWORD size = sizeof(port), type = 0;
        const auto status = RegQueryValueExA(key, "PortName", nullptr, &type, reinterpret_cast<BYTE*>(port), &size);
        RegCloseKey(key);
        if (status == ERROR_SUCCESS && type == REG_SZ && size > 0 && port[sizeof(port) - 1] == '\0'
            && std::regex_match(port, std::regex("COM[1-9][0-9]{0,3}"))) std::puts(port);
    }
    SetupDiDestroyDeviceInfoList(devices);
}

static void probe_firmware(const char* port) {
    Serial serial(port);
    std::this_thread::sleep_for(std::chrono::milliseconds(1200));
    const auto marker = "SYNC " + std::to_string(GetTickCount64());
    serial.write("\n" + marker + "\nINFO\n");
    // Older TX forks don't implement SYNC. Accept a recognizable INFO reply,
    // and never send a tuning, capture or TX command in this mode.
    for (int attempt = 0; attempt < 16; ++attempt) {
        const auto line = serial.line();
        if (!line.starts_with("S3SDR ") && !line.starts_with("S3SDR-TX ")) continue;
        const auto caps = serial.command("CAPS");
        if (!caps.starts_with("CAPS")) throw std::runtime_error("Invalid ESP-SDR capability response");
        const auto transport = serial.query("TRANSPORT?");
        const auto version = caps.find(" VERSION ") != std::string::npos ? serial.query("VERSION?") : "";
        std::printf("{\"info\":%s,\"caps\":%s,\"transport\":%s,\"version\":%s}\n",
            json_string(line).c_str(), json_string(caps).c_str(), json_string(transport).c_str(), json_string(version).c_str());
        serial.query("RELEASE");
        return;
    }
    throw std::runtime_error("No ESP32-S3 SDR firmware identified");
}

static std::uint32_t verified_chunk(Serial& serial, size_t size, unsigned checksum) {
    std::vector<unsigned char> bytes(size);
    serial.exact(bytes.data(), size);
    if (crc32(bytes.data(), size) != checksum) throw std::runtime_error("High-speed capture CRC mismatch");
    if (std::fwrite(bytes.data(), 1, size, stdout) != size || std::fflush(stdout))
        throw std::runtime_error("Could not write native capture pipe");
    return static_cast<std::uint32_t>(size);
}

static void hs_capture(const char* port, int mhz, int rate, int samples, int bursts) {
    if (mhz < 100 || mhz > 6000 || (rate != 0 && rate != 1 && rate != 6) ||
        samples < 256 || samples > 16380 || bursts < 1 || bursts > 256)
        throw std::runtime_error("Invalid high-speed capture settings");
    Serial serial(port);
    serial.sync();
    const auto info = serial.query("HSINFO?");
    const bool high_speed = info.starts_with("HSINFO 1 ");
    if (!high_speed && bursts != 1) throw std::runtime_error("PSRAM recording requires the HSRX1 firmware");
    const auto firmware = serial.query("VERSION?");
    const auto gain = serial.query("GAIN?");
    const auto limits = serial.query("LIMITS?");
    event("hs-device", "HSINFO?", info);
    if (serial.command("FOFS 0") != "OK" ||
        serial.command("FREQ " + std::to_string(mhz)) != "OK")
        throw std::runtime_error("ESP did not acknowledge the requested centre frequency");
    const auto host_begin = std::chrono::steady_clock::now();
    const auto report = high_speed
        ? serial.command("HSCAP " + std::to_string(rate) + " " + std::to_string(samples) + " " + std::to_string(bursts))
        : serial.command("CAP " + std::to_string(samples) + " " + std::to_string(rate));
    std::istringstream header(report);
    std::string tag;
    header >> tag;
    unsigned hz = 0, count = 0, received_samples = 0, copy_us = 0, interrupted = 0, centre = 0, gain_index = 0;
    int offset = 0, filter = 0;
    const unsigned expected_hz = rate == 0 ? 80000000 : rate == 1 ? 40000000 : 16000000;
    std::string segments = "[";
    if (tag == "DATA" && !high_speed && bursts == 1) {
        unsigned crc, capture_us;
        if (!(header >> received_samples >> std::hex >> crc >> std::dec >> capture_us) || received_samples != samples)
            throw std::runtime_error("Unexpected legacy raw capture metadata");
        count = 1;
        hz = expected_hz;
        centre = mhz;
        segments += "{\"startUs\":null,\"endUs\":null,\"copyUs\":0,\"firmwareCaptureUs\":" + std::to_string(capture_us) + '}';
        verified_chunk(serial, static_cast<size_t>(samples) * 4, crc);
        event("hs-timing", "downloadUs", std::to_string(std::chrono::duration_cast<std::chrono::microseconds>(std::chrono::steady_clock::now() - host_begin).count()));
    } else if (tag == "HSBURST" && bursts == 1) {
        unsigned long long start, end;
        unsigned crc;
        if (!(header >> received_samples >> hz >> start >> end >> std::hex >> crc >> std::dec >> centre >> offset >> filter >> gain_index) ||
            received_samples != samples || hz != expected_hz || end < start || centre != mhz || offset != 0)
            throw std::runtime_error("Unexpected SRAM burst metadata");
        count = 1;
        segments += "{\"startUs\":" + std::to_string(start) + ",\"endUs\":" + std::to_string(end) + ",\"copyUs\":0}";
        const auto usb_begin = std::chrono::steady_clock::now();
        verified_chunk(serial, static_cast<size_t>(samples) * 4, crc);
        event("hs-timing", "downloadUs", std::to_string(std::chrono::duration_cast<std::chrono::microseconds>(std::chrono::steady_clock::now() - usb_begin).count()));
    } else if (tag == "HSCAP" && bursts > 1) {
        if (!(header >> count >> received_samples >> hz >> copy_us >> interrupted >> centre >> offset >> filter >> gain_index) ||
            count != bursts || received_samples != samples || hz != expected_hz || interrupted || centre != mhz || offset != 0)
            throw std::runtime_error("Incomplete PSRAM recording");
        unsigned long long last_end = 0;
        for (unsigned n = 0; n < count; n++) {
            const auto description = serial.command("HSSEG " + std::to_string(n));
            std::istringstream fields(description);
            unsigned index, segment_copy;
            unsigned long long start, end;
            if (!(fields >> tag >> index >> start >> end >> segment_copy) || tag != "HSSEG" || index != n || start < last_end || end < start)
                throw std::runtime_error("Invalid recording segment metadata");
            last_end = end;
            if (n) segments += ',';
            segments += "{\"startUs\":" + std::to_string(start) + ",\"endUs\":" + std::to_string(end) + ",\"copyUs\":" + std::to_string(segment_copy) + '}';
        }
        const auto usb_begin = std::chrono::steady_clock::now();
        const size_t total = size_t(count) * samples * 4;
        for (size_t pos = 0; pos < total;) {
            const auto size = std::min<size_t>(128 * 1024, total - pos);
            const auto description = serial.command("HSREAD " + std::to_string(pos) + " " + std::to_string(size));
            std::istringstream fields(description);
            size_t reply_offset, reply_size;
            unsigned crc;
            if (!(fields >> tag >> reply_offset >> reply_size >> std::hex >> crc) || tag != "HSREAD" ||
                reply_offset != pos || reply_size != size)
                throw std::runtime_error("Unexpected PSRAM download packet");
            pos += verified_chunk(serial, size, crc);
        }
        event("hs-timing", "downloadUs", std::to_string(std::chrono::duration_cast<std::chrono::microseconds>(std::chrono::steady_clock::now() - usb_begin).count()));
        serial.command("HSRELEASE");
    } else throw std::runtime_error("Unexpected high-speed capture response: " + report);
    serial.command("RELEASE");
    const std::string metadata = "{\"format\":\"ESP32-S3 ADC raw u32 LE: I[9:0], -Q[19:10], PHY metadata[31:20]\","
        "\"centreHz\":" + std::to_string(centre * 1000000ull) + ",\"adcRateHz\":" + std::to_string(hz) +
        ",\"samplesPerSegment\":" + std::to_string(samples) + ",\"samples\":" + std::to_string(count * samples) +
        ",\"copyUs\":" + std::to_string(copy_us) + ",\"crcVerified\":true,\"discontinuities\":" + std::to_string(count - 1) +
        ",\"missingSamples\":" + (count == 1 ? std::string("0") : "null") +
        ",\"segments\":" + segments + "],\"adcRateSource\":" + json_string(high_speed ? "firmware reply" : "verified ESP-SDR v6 rate code") +
        ",\"usbTimingIncludesCaptureAndCrc\":" + (high_speed ? "false" : "true") + ",\"filterCode\":" + (high_speed ? std::to_string(filter) : "null") + ",\"firmware\":" + json_string(firmware) +
        ",\"gainReport\":" + json_string(gain) + ",\"limits\":" + json_string(limits) + '}';
    std::fprintf(stderr, "HSMETA %s\n", metadata.c_str());
}

static void stage_waveform(const char* port, int rate, const std::filesystem::path& file) {
    if (rate < 1 || rate > 80000000) throw std::runtime_error("Invalid reference sample rate");
    std::ifstream input(file, std::ios::binary | std::ios::ate);
    const auto length = input.tellg();
    if (!input || length < 4 || length > 8 * 1024 * 1024 || static_cast<size_t>(length) % 4)
        throw std::runtime_error("Waveform must contain complete raw sample words, at most 8 MiB");
    input.seekg(0);
    const auto size = static_cast<size_t>(length);
    std::vector<unsigned char> data(size);
    if (!input.read(reinterpret_cast<char*>(data.data()), length)) throw std::runtime_error("Cannot read waveform file");
    Serial serial(port);
    serial.sync();
    const auto started = std::chrono::steady_clock::now();
    serial.command("HSBUFNEW " + std::to_string(size) + " " + std::to_string(rate));
    try {
        for (size_t at = 0; at < size;) {
            const auto bytes = std::min<size_t>(16384, size - at);
            if (serial.command("HSBUFWRITE " + std::to_string(at) + " " + std::to_string(bytes)) != "READY")
                throw std::runtime_error("Invalid stage handshake");
            serial.write(data.data() + at, bytes);
            std::istringstream reply(serial.line());
            std::string tag;
            size_t end;
            unsigned crc;
            if (!(reply >> tag >> end >> std::hex >> crc) || tag != "HSBUFWRITE" || end != at + bytes ||
                crc != crc32(data.data() + at, bytes)) throw std::runtime_error("Waveform chunk CRC mismatch");
            at = end;
            std::fprintf(stderr, "HSPROGRESS %zu %zu\n", at, size);
        }
        const auto report = serial.command("HSBUFCRC?");
        std::istringstream reply(report);
        std::string tag;
        size_t staged;
        unsigned staged_rate, crc;
        if (!(reply >> tag >> staged >> staged_rate >> std::hex >> crc) || tag != "HSBUFCRC" || staged != size ||
            staged_rate != rate || crc != crc32(data.data(), size)) throw std::runtime_error("Staged waveform CRC/rate mismatch");
        serial.command("RELEASE");
        const auto elapsed = std::chrono::duration_cast<std::chrono::microseconds>(std::chrono::steady_clock::now() - started).count();
        std::printf("%s %lld\n", report.c_str(), static_cast<long long>(elapsed));
    } catch (...) {
        try { serial.command("HSBUFCLR"); serial.command("RELEASE"); } catch (...) {}
        throw;
    }
}

struct ZephyrRxConfig {
    std::uint64_t hz = 0;
    std::uint32_t bandwidth = 0;
    int gain = -1;
    rsp1native::NativeEngineConfig dsp;
};

static ZephyrRxConfig zephyr_config(const std::string& args) {
    ZephyrRxConfig config;
    auto& dsp = config.dsp;
    std::istringstream input(args);
    if (!(input >> config.hz >> dsp.sample_rate >> dsp.fft_size >> config.gain >> dsp.min_db >> dsp.max_db))
        throw std::runtime_error("Invalid Zephyr RX settings");
    if (dsp.fft_size < 256 || dsp.fft_size > 32768 || (dsp.fft_size & (dsp.fft_size - 1)))
        throw std::runtime_error("Invalid Zephyr RX FFT size");
    if (!std::isfinite(dsp.min_db) || !std::isfinite(dsp.max_db) || dsp.max_db <= dsp.min_db)
        throw std::runtime_error("Invalid Zephyr RX level range");
    input >> std::ws;
    if (!input.eof()) {
        std::string window, demod;
        unsigned dc = 0;
        if (!(input >> config.bandwidth >> window >> demod >> dsp.demodulation_bandwidth_hz >> dsp.demodulation_offset_hz >> dc))
            throw std::runtime_error("Invalid Zephyr DSP settings");
        dsp.window = rsp1native::parse_window_kind(window);
        dsp.demodulation = rsp1native::parse_demodulation_kind(demod);
        dsp.dc_remove = dc != 0;
    }
    dsp.demodulation_bandwidth_hz = std::min(dsp.demodulation_bandwidth_hz, dsp.sample_rate * 4 / 5);
    return config;
}

static int zephyr_live(int argc, char** argv) {
    struct Control {
        std::mutex mutex;
        std::string command;
        ZephyrRxConfig config;
        unsigned generation = 1;
        unsigned capture_id = 0;
    };
    auto control = std::make_shared<Control>();
    for (int i = 2; i < argc; ++i) control->command += std::string(argv[i]) + ' ';
    control->config = zephyr_config(control->command);
    zephyr_usb::Device device;
    std::thread([control] {
        std::string line;
        while (std::getline(std::cin, line) && line != "q") {
            if (line.starts_with("E ")) {
                try {
                    const auto args = line.substr(2);
                    const auto config = zephyr_config(args);
                    std::lock_guard guard(control->mutex);
                    if (args != control->command) {
                        control->command = args;
                        control->config = config;
                        ++control->generation;
                    }
                } catch (const std::exception& e) { std::fprintf(stderr, "ERROR %s\n", e.what()); }
            } else if (line.starts_with("C ")) {
                std::istringstream input(line.substr(2));
                unsigned id = 0;
                std::string command;
                if (input >> id >> command && id && command == "IQREC") {
                    std::lock_guard guard(control->mutex);
                    if (control->capture_id) event("result", command, "ERR capture busy", id);
                    else control->capture_id = id;
                }
            }
        }
        running = false;
    }).detach();
    std::unique_ptr<rsp1native::NativeDspEngine> engine;
    zephyr_usb::Device::RxBlock block{};
    std::array<short, 2040> i{}, q{};
    const auto session_start = std::chrono::steady_clock::now();
    unsigned active = 0;
    std::uint64_t next = 0;
    unsigned recording_id = 0;
    std::vector<unsigned char> recording;
    auto capture_limit = session_start;
    while (running) {
        ZephyrRxConfig config;
        unsigned generation, new_capture;
        {
            std::lock_guard guard(control->mutex);
            config = control->config;
            generation = control->generation;
            new_capture = control->capture_id;
            control->capture_id = 0;
        }
        if (active != generation) {
            if (recording_id) {
                event("result", "IQREC", "ERR RX settings changed during the recording", recording_id);
                recording_id = 0;
            }
            if (engine) { device.stop_receive(); engine->stop(); engine.reset(); }
            device.start_receive(config.hz, config.dsp.sample_rate, config.gain, config.bandwidth);
            engine = std::make_unique<rsp1native::NativeDspEngine>(config.dsp, [](const std::uint8_t* data, size_t size, void*) {
                const bool ok = std::fwrite(data, 1, size, stdout) == size && std::fflush(stdout) == 0;
                if (!ok) running = false;
                return ok;
            }, nullptr);
            engine->start();
            engine->advance_iq_gap(static_cast<std::uint64_t>(std::chrono::duration<double>(
                std::chrono::steady_clock::now() - session_start).count() * config.dsp.sample_rate));
            if (!active) {
                event("device", "INFO", "Zephyr osmosdr");
                event("device", "CAPS", "ZEPHYR_WINUSB");
                event("device", "TRANSPORT?", "WinUSB");
                std::fprintf(stderr, "READY ESP-SDR Zephyr WinUSB rxRate=%u\n", config.dsp.sample_rate);
            }
            active = generation;
            next = 0;
        }
        if (new_capture) {
            if (recording_id) event("result", "IQREC", "ERR capture busy", new_capture);
            else {
                recording_id = new_capture;
                recording.clear();
                capture_limit = std::chrono::steady_clock::now() + std::chrono::seconds(2);
            }
        }
        std::uint64_t first = 0;
        const auto n = device.read_block(block, first);
        if (first < next) throw std::runtime_error("Zephyr RX sample index moved backwards");
        engine->advance_iq_gap(first - next);
        if (recording_id) {
            if (std::chrono::steady_clock::now() >= capture_limit) {
                event("result", "IQREC", "ERR no contiguous Zephyr RX segment", recording_id);
                recording_id = 0;
            } else {
                if (first > next) recording.clear();
                const size_t bytes = 2 * std::min<std::uint32_t>(config.dsp.sample_rate / 4, 32768);
                const auto take = std::min<size_t>(n * 2, bytes - recording.size());
                recording.insert(recording.end(), block.begin() + 16, block.begin() + 16 + take);
                if (recording.size() == bytes) {
                    event("result", "IQREC", "IQREC " + std::to_string(bytes / 2) + " " +
                        std::to_string(config.dsp.sample_rate), recording_id, recording);
                    recording_id = 0;
                }
            }
        }
        next = first + n;
        for (std::size_t k = 0; k < n; ++k) {
            i[k] = static_cast<signed char>(block[16 + k * 2]) * 256;
            q[k] = static_cast<signed char>(block[17 + k * 2]) * 256;
        }
        engine->push_iq(i.data(), q.data(), n);
    }
    if (engine) { device.stop_receive(); engine->stop(); }
    return 0;
}

static bool lab_stop_requested() {
    DWORD waiting = 0;
    return !PeekNamedPipe(GetStdHandle(STD_INPUT_HANDLE), nullptr, 0, nullptr, &waiting, nullptr) || waiting != 0;
}

static int zephyr_tx(int argc, char** argv) {
    if (argc != 8) throw std::runtime_error("Expected TX mode, frequency, rate, duration, gain and sample count");
    const auto value = [&](int i) -> std::uint32_t { return std::stoul(argv[i]); };
    const auto mode = value(2), hz = value(3), rate = value(4), ms = value(5), gain = value(6), count = value(7);
    const bool stage_only = std::string_view(argv[1]) == "--zephyr-tx-stage";
    if (mode > 3 || count < 256 || count > (mode <= 1 ? 65520 : 16380) || (stage_only && mode == 0))
        throw std::runtime_error("Invalid TX mode or sample count");
    _setmode(_fileno(stdin), _O_BINARY);
    std::vector<float> iq(count * size_t{2});
    const auto byte_count = iq.size() * sizeof(float);
    // Read the binary waveform without stdio read-ahead; the remainder of stdin is the stop channel.
    size_t got = 0;
    const HANDLE input = GetStdHandle(STD_INPUT_HANDLE);
    while (got < byte_count) {
        DWORD n = 0;
        if (!ReadFile(input, reinterpret_cast<char*>(iq.data()) + got, static_cast<DWORD>(byte_count - got),
                      &n, nullptr) || n == 0)
            throw std::runtime_error("TX waveform is incomplete");
        got += n;
    }
    if (std::any_of(iq.begin(), iq.end(), [](float x) { return !std::isfinite(x) || std::fabs(x) > 1; }))
        throw std::runtime_error("TX samples must be finite and within [-1,1]");
    zephyr_usb::Device device;
    const auto before = device.state();
    if (!device.has_lab_tx() || before.requested_mode != 0 || (before.status & 4))
        throw std::runtime_error("TX requires an idle device with TX Lab firmware");
    const auto pipe = mode == 0 ? device.tx_pipe() : UCHAR{0};
    device.tx_prepare({hz, rate, mode == 0 ? 0 : count, ms, mode, gain});
    std::vector<std::uint8_t> bytes(mode == 0 ? 2 * count : 4 * count);
    for (size_t i = 0; i < count; ++i) {
        if (mode == 0) {
            bytes[2*i] = static_cast<std::uint8_t>(std::lround(iq[2*i] * 127));
            bytes[2*i+1] = static_cast<std::uint8_t>(std::lround(iq[2*i+1] * 127));
        } else {
            const auto u = static_cast<std::uint32_t>(std::lround(iq[2*i] * 511)) & 1023u;
            const auto v = static_cast<std::uint32_t>(std::lround(iq[2*i+1] * 511)) & 1023u;
            const auto word = u | v << 10;
            std::memcpy(bytes.data() + 4*i, &word, sizeof(word));
        }
    }
    if (mode != 0) {
        device.tx_stage(bytes);
        const auto staged = device.tx_status();
        if (staged[0] != bytes.size() || staged[1] != crc32(bytes.data(), bytes.size()) || staged[2] || staged[3])
            throw std::runtime_error("TX staging CRC or state mismatch");
        if (stage_only) {
            std::cout << "{\"stagedBytes\":" << staged[0] << ",\"crc\":" << staged[1] << ",\"active\":false}\n";
            return 0;
        }
    }
    if (lab_stop_requested()) return 0;
    std::array<std::uint8_t, 4096> chunk{};
    size_t cursor = 0;
    try {
        device.tx_start();
        auto next_poll = std::chrono::steady_clock::now();
        while (running && !lab_stop_requested()) {
            if (std::chrono::steady_clock::now() >= next_poll) {
                const auto st = device.tx_status();
                if (!st[2]) break;
                try { device.tx_keepalive(); }
                catch (...) { if (device.tx_status()[2]) throw; else break; }
                next_poll = std::chrono::steady_clock::now() + std::chrono::milliseconds(40);
            }
            if (mode == 0) {
                size_t pos = 0;
                while (pos < chunk.size()) {
                    const auto n = std::min(bytes.size() - cursor, chunk.size() - pos);
                    std::memcpy(chunk.data() + pos, bytes.data() + cursor, n);
                    cursor = (cursor + n) % bytes.size();
                    pos += n;
                }
                try { device.tx_bulk(pipe, chunk); }
                catch (...) { if (device.tx_status()[2]) throw; else break; }
            } else {
                Sleep(5);
            }
        }
        device.tx_stop();
        for (int i = 0; i < 60; ++i) {
            auto st = device.tx_status();
            if (!st[2] && !st[3]) {
                if (static_cast<std::int32_t>(st[4]) != 0)
                    throw std::runtime_error("Zephyr TX worker error: " + std::to_string(static_cast<std::int32_t>(st[4])));
                std::cout << "{\"active\":false,\"playedStoredSamples\":" << st[5] << "}\n";
                return 0;
            }
            Sleep(10);
        }
        throw std::runtime_error("Zephyr did not confirm TX stop");
    } catch (...) {
        try { device.tx_stop(); } catch (...) {}
        throw;
    }
}

static int zephyr_monitor(int argc, char** argv) {
    if (argc != 5) throw std::runtime_error("Expected monitor channel list, interval in ms and sweep count");
    const auto interval = std::stoul(argv[3]), sweeps = std::stoul(argv[4]);
    if (interval < 10 || interval > 2000 || sweeps > 10)
        throw std::runtime_error("Invalid monitor interval or sweep count");
    std::istringstream input(argv[2]);
    std::vector<USHORT> channels;
    std::string arg;
    while (std::getline(input, arg, ',')) {
        if (arg.empty() || arg.find_first_not_of("0123456789") != std::string::npos)
            throw std::runtime_error("Invalid monitor channel");
        const auto channel = std::stoul(arg);
        if (channel >= 79 || std::find(channels.begin(), channels.end(), channel) != channels.end())
            throw std::runtime_error("Monitor channels must be unique and within 0–78");
        channels.push_back(static_cast<USHORT>(channel));
    }
    if (channels.empty()) throw std::runtime_error("Select at least one monitor channel");
    zephyr_usb::Device device;
    const auto state = device.state();
    if (!device.has_monitor() || state.requested_mode != 0 || (state.status & 4))
        throw std::runtime_error("Channel monitor requires idle ESP32-S3 with compatible Zephyr firmware");
    const auto begin = std::chrono::steady_clock::now();
    auto active = [&] { return running && (sweeps != 0 || !lab_stop_requested()); };
    for (unsigned sweep = 0; active() && (!sweeps || sweep < sweeps); ++sweep) {
        for (const auto channel : channels) {
            if (!active()) return 0;
            const auto started = std::chrono::steady_clock::now();
            const auto v = device.monitor_channel(channel);
            const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - begin).count();
            std::cout << "{\"sweep\":" << sweep << ",\"channel\":" << v[1] << ",\"samples\":" << v[3]
                      << ",\"timeMs\":" << ms << ",\"mean\":" << static_cast<std::int32_t>(v[5]) / 100.0
                      << ",\"peak\":" << static_cast<std::int32_t>(v[6]) / 100.0 << "}\n" << std::flush;
            const auto deadline = started + std::chrono::milliseconds(interval);
            while (active() && std::chrono::steady_clock::now() < deadline) Sleep(2);
        }
    }
    return 0;
}

int main(int argc, char** argv) {
    _setmode(_fileno(stdout), _O_BINARY);
    setvbuf(stderr, nullptr, _IONBF, 0);
    SetConsoleCtrlHandler(console_handler, TRUE);
    try {
        if (argc >= 2 && std::string_view(argv[1]) == "--zephyr-monitor") return zephyr_monitor(argc, argv);
        if (argc == 2 && std::string_view(argv[1]) == "--zephyr-check-tx-usb") {
            zephyr_usb::Device device;
            const auto off = device.state();
            if (off.requested_mode != 0 || (off.status & 4))
                throw std::runtime_error("USB OUT test requires an idle device");
            const auto before = device.usb_out_bytes();
            const auto out = device.tx_pipe();
            std::array<std::uint8_t, 4096> block{};
            device.enable_usb_out_test();
            try {
                for (unsigned i = 0; i < 16; ++i) device.tx_bulk(out, block);
                for (unsigned i = 0; device.usb_out_bytes() - before < 65536 && i < 50; ++i) Sleep(2);
                device.tx_stop();
            } catch (...) {
                try { device.tx_stop(); } catch (...) {}
                throw;
            }
            const auto after = device.state();
            if (device.usb_out_bytes() - before != 65536 || after.requested_mode != 0 || (after.status & 4))
                throw std::runtime_error("USB OUT byte count or final OFF state did not match");
            std::cout << "{\"digitalBulkOutBytes\":65536,\"returnedToOff\":true}\n";
            return 0;
        }
        if (argc >= 2 && (std::string_view(argv[1]) == "--zephyr-tx" ||
                         std::string_view(argv[1]) == "--zephyr-tx-stage")) return zephyr_tx(argc, argv);
        if ((argc == 8 || argc == 14) && std::string_view(argv[1]) == "--zephyr-live") return zephyr_live(argc, argv);
        if ((argc == 2 || argc == 3) && std::string_view(argv[1]) == "--zephyr-check-rx") {
            const auto rate = argc == 3 ? std::stoul(argv[2]) : 125000ul;
            zephyr_usb::Device device;
            auto before = device.state();
            if (before.requested_mode != 0 || (before.status & 4))
                throw std::runtime_error("Zephyr RX test requires an idle device");
            device.start_receive(2442000000ull, rate);
            const auto received = device.receive_check();
            device.stop_receive();
            const auto after = device.state();
            if (after.requested_mode != 0 || (after.status & 4))
                throw std::runtime_error("Zephyr RX test did not return to OFF");
            std::cout << "{\"transport\":\"WinUSB\",\"rate\":" << rate << ",\"samples\":" << received << ",\"returnedToOff\":true}\n";
            return 0;
        }
        if (argc == 2 && std::string_view(argv[1]) == "--zephyr-probe") {
            const zephyr_usb::Device device;
            const auto info = device.info();
            const auto state = device.state();
            const auto* p = info.data();
            std::cout << "{\"transport\":\"WinUSB\",\"protocol\":" << zephyr_usb::le<std::uint16_t>(p + 4)
                      << ",\"firmware\":" << json_string(std::string(reinterpret_cast<const char*>(p + 8), strnlen(reinterpret_cast<const char*>(p + 8), 32)))
                      << ",\"maxRxRate\":" << zephyr_usb::le<std::uint32_t>(p + 56)
                      << ",\"rxRateCount\":" << zephyr_usb::le<std::uint16_t>(p + 60)
                      << ",\"txGainMax\":" << zephyr_usb::le<std::uint16_t>(p + 64)
                      << ",\"labTx\":" << ((zephyr_usb::le<std::uint16_t>(p + 70) & 0x0100) ? "true" : "false")
                      << ",\"requestedMode\":" << state.requested_mode
                      << ",\"txActive\":" << ((state.status & 4) ? "true" : "false") << "}\n";
            return 0;
        }
        if (argc == 2 && std::string_view(argv[1]) == "--list") { discover_ports(); return 0; }
        if (argc == 3 && std::string_view(argv[1]) == "--probe") { probe_firmware(argv[2]); return 0; }
        if (argc == 7 && std::string_view(argv[1]) == "--hs-capture") { hs_capture(argv[2], std::stoi(argv[3]), std::stoi(argv[4]), std::stoi(argv[5]), std::stoi(argv[6])); return 0; }
        if (argc == 5 && std::string_view(argv[1]) == "--hs-stage") { stage_waveform(argv[2], std::stoi(argv[3]), std::filesystem::u8path(argv[4])); return 0; }
        if (argc == 6 && std::string_view(argv[1]) == "--hs-generate") {
            const auto samples = std::stoi(argv[3]), rate = std::stoi(argv[4]), tone = std::stoi(argv[5]);
            Serial serial(argv[2]); serial.sync();
            const auto result = serial.command("HSGEN " + std::to_string(samples) + " " + std::to_string(rate) + " " + std::to_string(tone));
            const auto checked = serial.command("HSBUFCRC?");
            if (!result.starts_with("HSGEN ") || !checked.starts_with("HSBUFCRC ") || result.substr(6) != checked.substr(9))
                throw std::runtime_error("Generated waveform readback did not match");
            serial.command("RELEASE");
            std::puts(result.c_str()); return 0;
        }
        if ((argc == 3 || argc == 4) && std::string_view(argv[1]) == "--hs-info") {
            Serial serial(argv[2]); serial.sync();
            const auto info = serial.query("HSINFO?");
            if (info.starts_with("HSINFO 1 ")) std::puts(info.c_str());
            else {
                const auto identity = serial.command("INFO");
                unsigned max_samples = 0;
                if (argc == 4 || std::sscanf(identity.c_str(), "S3SDR 6 burst %u", &max_samples) != 1)
                    throw std::runtime_error("High-speed capture firmware required");
                std::printf("HSINFO 0 %u 0 0 0 0 1 0 0 0 0 0\n", max_samples);
            }
            if (argc == 4) std::puts(serial.command("HSBENCH " + std::to_string(std::stoi(argv[3]))).c_str());
            serial.command("RELEASE"); return 0;
        }
        if (argc < 8) throw std::runtime_error("Usage: esp_sdr COM6 MHz sampleRate bins gainIndex|-1 minDb maxDb [advanced]");
        std::string arguments; for (int n = 2; n < argc; ++n) arguments += std::string(argv[n]) + ' ';
        std::istringstream initial(arguments); requested = parse_config(initial);
        Serial serial(argv[1]); serial.sync();
        const auto identity = serial.command("INFO");
        if (!identity.starts_with("S3SDR 6 ")) throw std::runtime_error("Expected ESP32-S3 ESP-SDR protocol 6; received " + identity);
        const auto capabilities = serial.command("SPECINFO?");
        if (!capabilities.starts_with("SPECINFO ") || capabilities.find("16000000") == std::string::npos)
            throw std::runtime_error("ESP-SDR spectrum capabilities missing");
        device_info(serial);
        std::thread([] {
            std::string line;
            while (std::getline(std::cin, line)) {
                if (line == "q") break;
                if (line.starts_with("E ")) {
                    std::istringstream input(line.substr(2));
                    try { auto next = parse_config(input); std::lock_guard lock(config_mutex); requested = next; }
                    catch (const std::exception& e) { std::fprintf(stderr, "ERROR %s\n", e.what()); }
                } else if (line.starts_with("C ")) {
                    std::istringstream input(line.substr(2)); unsigned id; std::string command;
                    if (input >> id) { std::getline(input >> std::ws, command); std::lock_guard lock(config_mutex);
                        if (jobs.size() < 4 && command.size() <= 128) jobs.push_back({id, command});
                        else event("result", command, "ERR command queue full", id);
                    }
                }
            }
            running = false;
        }).detach();
        Config active{}; active.mhz = -1;
        const auto start = std::chrono::steady_clock::now();
        unsigned long long last_row = 0, frames = 0;
        std::vector<unsigned char> packet(2080), output(28 + 16 + 4096);
        std::array<unsigned char, 2048> peaks{};
        std::unique_ptr<rsp1native::NativeDspEngine> engine;
        auto iq_last_end = std::chrono::steady_clock::now();
        while (running) {
            Config config; { std::lock_guard lock(config_mutex); config = requested; }
            if (config != active) {
                if (engine) { engine->stop(); engine.reset(); }
                if (config.offset != active.offset || active.mhz == -1) serial.command("FOFS " + std::to_string(config.offset));
                if (config.mhz != active.mhz) serial.command("FREQ " + std::to_string(config.mhz));
                if (config.gain != active.gain || active.mhz == -1)
                    serial.command(config.gain < 0 ? "GAIN HARDWARE" : "GAIN MANUAL " + std::to_string(config.gain));
                if (config.bandwidth != active.bandwidth || config.lpf != active.lpf || active.mhz == -1) {
                    if (config.lpf < 0) serial.command("BANDWIDTH " + std::to_string(config.bandwidth));
                    else serial.command("LPF " + std::to_string(config.lpf));
                }
                if (config.dc != active.dc || active.mhz == -1) serial.command("DC " + std::to_string(config.dc));
                if (config.dual != active.dual || active.mhz == -1) { serial.command("DUAL " + std::to_string(config.dual)); event("device", "SPECINFO?", serial.query("SPECINFO?")); }
                if (active.mhz == -1) std::fprintf(stderr, "READY ESP-SDR native-spectrum hw=0 port=%s identity=%s\n", argv[1], identity.c_str());
                active = config;
                peaks.fill(0);
                std::fprintf(stderr, "STATUS ESP-SDR MHz=%d rate=%d bins=%d gain=%d bw=%d offset=%d detector=%d dc=%d dual=%d mode=%d dec=%d bits=%d shift=%d\n", config.mhz, config.rate, config.bins, config.gain, config.bandwidth, config.offset, config.detector, config.dc, config.dual, config.mode, config.decimation, config.bits, config.shift);
                event("applied", "E", std::to_string(config.mhz) + " " + std::to_string(config.offset));
                if (config.mode) {
                    rsp1native::NativeEngineConfig dsp;
                    dsp.sample_rate = config.rate / config.decimation; dsp.fft_size = config.bins;
                    dsp.min_db = config.minimum; dsp.max_db = config.maximum;
                    dsp.window = rsp1native::parse_window_kind(config.window, dsp.window);
                    dsp.demodulation = rsp1native::parse_demodulation_kind(config.demod, dsp.demodulation);
                    dsp.demodulation_bandwidth_hz = std::min<unsigned>(config.audio_bandwidth, dsp.sample_rate * 4 / 5); dsp.demodulation_offset_hz = config.audio_offset; dsp.dc_remove = config.dsp_dc != 0;
                    engine = std::make_unique<rsp1native::NativeDspEngine>(dsp, [](const unsigned char* data, size_t size, void*) {
                        return std::fwrite(data, 1, size, stdout) == size && std::fflush(stdout) == 0;
                    }, nullptr);
                    engine->start(); iq_last_end = std::chrono::steady_clock::now();
                }
            }
            for (;;) { Job job; { std::lock_guard lock(config_mutex); if (jobs.empty()) break; job = jobs.front(); jobs.pop_front(); } run_job(serial, job); }
            if (config.mode) {
                const int hz = config.rate / config.decimation;
                engine->advance_iq_gap(static_cast<unsigned long long>(std::chrono::duration<double>(std::chrono::steady_clock::now() - iq_last_end).count() * hz));
                std::array<short, 2048> xi{}, xq{}; unsigned long long next = 0;
                const auto report = read_iq(serial, config, config.duration, [&](const auto& packet, unsigned count, unsigned long long first) {
                    if (first < next) throw std::runtime_error("Non-monotonic IQS samples");
                    engine->advance_iq_gap(first - next); next = first + count;
                    for (unsigned sample = 0; sample < count; ++sample) {
                        int i, q;
                        if (config.bits == 16) { short a, b; std::memcpy(&a, packet.data() + 24 + sample * 4, 2); std::memcpy(&b, packet.data() + 26 + sample * 4, 2); i = a; q = b; }
                        else if (config.bits == 8) { i = static_cast<signed char>(packet[24 + sample * 2]) * 256; q = static_cast<signed char>(packet[25 + sample * 2]) * 256; }
                        else { const int b = packet[24 + sample]; i = ((b & 15) >= 8 ? (b & 15) - 16 : b & 15) * 4096; q = ((b >> 4) >= 8 ? (b >> 4) - 16 : b >> 4) * 4096; }
                        xi[sample] = static_cast<short>(i); xq[sample] = static_cast<short>(std::clamp(-q, -32768, 32767));
                    }
                    engine->push_iq(xi.data(), xq.data(), count);
                }, [&] { return interrupt_run(config); });
                iq_last_end = std::chrono::steady_clock::now();
                event("telemetry", "IQS", report);
                ++frames; continue;
            }
            const int rate_code = config.rate == 16000000 ? 6 : config.rate == 40000000 ? 1 : 0;
            // A stop byte ends the run before ordinary commands are sent.
            auto reply = serial.command("SPEC " + std::to_string(config.duration) + " " + std::to_string(config.stride) + " " + std::to_string(config.units) + " " + std::to_string(config.detector) + " " + std::to_string(rate_code) + " " + std::to_string(config.bins) + " " + std::to_string(config.stats));
            std::istringstream spec(reply); std::string tag; int bins, rate;
            if (!(spec >> tag >> bins >> rate) || tag != "SPEC" || bins != config.bins || rate != config.rate)
                throw std::runtime_error("Unexpected spectrum start: " + reply);
            const auto run_start = std::chrono::steady_clock::now();
            bool stop_sent = false;
            for (;;) {
                if (!stop_sent && interrupt_run(config)) { serial.write("\n"); stop_sent = true; }
                serial.exact(packet.data(), 4);
                if (std::memcmp(packet.data(), "SPS1", 4) == 0) {
                    serial.exact(packet.data() + 4, 36);
                    unsigned expected; std::memcpy(&expected, packet.data() + 36, 4);
                    if (crc32(packet.data(), 36) != expected) throw std::runtime_error("Telemetry CRC mismatch");
                    auto u16 = [&](int at) { unsigned short v; std::memcpy(&v, packet.data() + at, 2); return v; };
                    auto u32 = [&](int at) { unsigned v; std::memcpy(&v, packet.data() + at, 4); return v; };
                    std::string values;
                    for (int at : {4,6,8,10}) values += std::to_string(u16(at)) + ' ';
                    for (int at : {12,16,20,24}) values += std::to_string(u32(at)) + ' ';
                    values += std::to_string(u16(28)) + ' ' + std::to_string(u16(30)) + ' ' + std::to_string(u32(32));
                    event("telemetry", "SPS1", values); continue;
                }
                if (std::memcmp(packet.data(), "SPEC", 4) == 0) {
                    auto end = serial.line("SPEC");
                    if (!end.starts_with("SPECEND 0 ")) throw std::runtime_error("Capture failed: " + end);
                    break;
                }
                if (std::memcmp(packet.data(), "SPC1", 4) != 0) throw std::runtime_error("ESP-SDR lost spectrum framing; reconnect required");
                const size_t bytes = 32 + config.bins;
                serial.exact(packet.data() + 4, bytes - 4);
                unsigned expected; std::memcpy(&expected, packet.data() + bytes - 4, 4);
                if (crc32(packet.data(), bytes - 4) != expected || (1 << packet[26]) != config.bins || packet[27] != 2)
                    throw std::runtime_error("ESP-SDR spectrum CRC or shape mismatch");
                unsigned long long first; unsigned span;
                std::memcpy(&first, packet.data() + 8, 8); std::memcpy(&span, packet.data() + 16, 4);
                const double offset = std::chrono::duration<double>(run_start - start).count();
                const auto end_sample = static_cast<unsigned long long>(offset * config.rate) + first + span;
                const auto row = static_cast<unsigned long long>((offset + double(first + span) / config.rate) * 50);
                if (frames && row <= last_row) continue;
                rsp1native::NativeFrameHeader header;
                header.payload_bytes = 16 + 2 * config.bins; header.end_sample = end_sample; header.sample_rate = config.rate;
                rsp1native::SpectrumFramePrefix prefix;
                prefix.fft_size = config.bins;
                prefix.gap_rows_before = frames && row > last_row ? static_cast<unsigned>(std::min(1000ull, row - last_row - 1)) : 0;
                std::memcpy(output.data(), &header, 28); std::memcpy(output.data() + 28, &prefix, 16);
                // Wire code = 20log10(Q15 power). FFT is normalized by N;
                // compensate Hann amplitude, FFT shift and the firmware's -Q.
                for (int bin = 0; bin < config.bins; ++bin) {
                    const int source = (config.bins - (bin + config.bins / 2) % config.bins) % config.bins;
                    const float db = packet[28 + source] * 0.5f - 20.0f * std::log10(32768.0f * 0.5f);
                    const auto value = static_cast<unsigned char>(std::clamp((db - config.minimum) / (config.maximum - config.minimum), 0.0f, 1.0f) * 255);
                    peaks[bin] = std::max(value, static_cast<unsigned char>(peaks[bin] > 0 ? peaks[bin] - 1 : 0));
                    output[44 + bin] = value; output[44 + config.bins + bin] = peaks[bin];
                }
                if (std::fwrite(output.data(), 1, 44 + 2 * config.bins, stdout) != 44 + 2 * config.bins || std::fflush(stdout)) { running = false; }
                last_row = row; ++frames;
            }
        }
        if (engine) engine->stop();
        serial.command("RELEASE");
        std::fprintf(stderr, "STATUS ESP-SDR closed frames=%llu\n", frames);
        return frames ? 0 : 1;
    } catch (const std::exception& e) { std::fprintf(stderr, "ERROR ESP-SDR: %s\n", e.what()); return 1; }
}
