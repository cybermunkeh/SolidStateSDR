#pragma once

#include <setupapi.h>
#include <winusb.h>
#include <array>
#include <algorithm>
#include <cstdint>
#include <cstring>
#include <stdexcept>
#include <string>
#include <vector>

namespace zephyr_usb {
// DeviceInterfaceGUIDs in esp-sdr-zephyr apps/osmosdr/src/usb_sdr.c.
inline constexpr GUID guid{0x773cebc4, 0xdbb7, 0x423b, {0x87, 0x5e, 0x9e, 0xbd, 0xfd, 0x6b, 0x95, 0xc3}};

template<class T>
T le(const std::uint8_t* data) {
    T result;
    std::memcpy(&result, data, sizeof(T));
    return result;
}

inline std::wstring device_path() {
    struct Devices {
        HDEVINFO set = SetupDiGetClassDevsW(&guid, nullptr, nullptr, DIGCF_PRESENT | DIGCF_DEVICEINTERFACE);
        ~Devices() { if (set != INVALID_HANDLE_VALUE) SetupDiDestroyDeviceInfoList(set); }
    } devices;
    if (devices.set == INVALID_HANDLE_VALUE) throw std::runtime_error("SetupDiGetClassDevsW failed: " + std::to_string(GetLastError()));

    SP_DEVICE_INTERFACE_DATA entry{};
    entry.cbSize = sizeof(entry);
    if (!SetupDiEnumDeviceInterfaces(devices.set, nullptr, &guid, 0, &entry)) {
        const auto code = GetLastError();
        if (code == ERROR_NO_MORE_ITEMS) throw std::runtime_error("No Zephyr osmosdr WinUSB interface found");
        throw std::runtime_error("SetupDiEnumDeviceInterfaces failed: " + std::to_string(code));
    }
    DWORD required = 0;
    SetupDiGetDeviceInterfaceDetailW(devices.set, &entry, nullptr, 0, &required, nullptr);
    if (required < sizeof(SP_DEVICE_INTERFACE_DETAIL_DATA_W)) throw std::runtime_error("Invalid Windows USB interface path");
    std::vector<std::uint8_t> storage(required);
    auto* detail = reinterpret_cast<SP_DEVICE_INTERFACE_DETAIL_DATA_W*>(storage.data());
    detail->cbSize = sizeof(*detail);
    if (!SetupDiGetDeviceInterfaceDetailW(devices.set, &entry, detail, required, nullptr, nullptr)) {
        throw std::runtime_error("Could not read WinUSB interface path: " + std::to_string(GetLastError()));
    }
    std::wstring path(detail->DevicePath);
    if (SetupDiEnumDeviceInterfaces(devices.set, nullptr, &guid, 1, &entry))
        throw std::runtime_error("More than one Zephyr SDR USB interface is present");
    return path;
}

class Device {
    HANDLE handle_ = INVALID_HANDLE_VALUE;
    WINUSB_INTERFACE_HANDLE usb_ = nullptr;
    bool receiving_ = false;
    UCHAR rx_pipe_ = 0;

    void control_out(UCHAR code, USHORT value, const void* data = nullptr, USHORT size = 0) const {
        WINUSB_SETUP_PACKET setup{0x40, code, value, 0, size};
        ULONG length = 0;
        if (!WinUsb_ControlTransfer(usb_, setup, reinterpret_cast<PUCHAR>(const_cast<void*>(data)), size, &length, nullptr)
            || length != size)
            throw std::runtime_error("Zephyr USB OUT request " + std::to_string(code) + " failed: " + std::to_string(GetLastError()));
    }
public:
    Device() {
        auto path = device_path();
        handle_ = CreateFileW(path.c_str(), GENERIC_READ | GENERIC_WRITE, 0, nullptr, OPEN_EXISTING, FILE_FLAG_OVERLAPPED, nullptr);
        if (handle_ == INVALID_HANDLE_VALUE) throw std::runtime_error("WinUSB device open failed: " + std::to_string(GetLastError()));
        if (!WinUsb_Initialize(handle_, &usb_)) {
            const auto code = GetLastError();
            CloseHandle(handle_);
            throw std::runtime_error("WinUsb_Initialize failed: " + std::to_string(code));
        }
    }
    ~Device() {
        if (receiving_) {
            try { stop_receive(); } catch (...) {}
        }
        if (usb_) WinUsb_Free(usb_);
        if (handle_ != INVALID_HANDLE_VALUE) CloseHandle(handle_);
    }
    Device(const Device&) = delete;
    Device& operator=(const Device&) = delete;

    // GET_INFO only. Opening or probing this object cannot change the RF mode.
    std::array<std::uint8_t, 72> info() const {
        std::array<std::uint8_t, 72> result{};
        WINUSB_SETUP_PACKET setup{0xc0, 1, 0, 0, static_cast<USHORT>(result.size())};
        ULONG length = 0;
        if (!WinUsb_ControlTransfer(usb_, setup, result.data(), static_cast<ULONG>(result.size()), &length, nullptr))
            throw std::runtime_error("Zephyr GET_INFO WinUSB read failed: " + std::to_string(GetLastError()));
        if (length < 72 || le<std::uint32_t>(result.data()) != 0x52445345u ||
            le<std::uint16_t>(result.data() + 6) < 72 || le<std::uint16_t>(result.data() + 66) != 4096)
            throw std::runtime_error("Unexpected Zephyr GET_INFO reply");
        return result;
    }

    struct State {
        std::uint16_t requested_mode;
        std::uint16_t status;
    };
    State state() const {
        std::array<std::uint8_t, 50> data{};
        WINUSB_SETUP_PACKET setup{0xc0, 0x0a, 0, 0, static_cast<USHORT>(data.size())};
        ULONG len = 0;
        if (!WinUsb_ControlTransfer(usb_, setup, data.data(), static_cast<ULONG>(data.size()), &len, nullptr) ||
            len != data.size())
            throw std::runtime_error("Zephyr GET_STATE failed or returned no status field");
        return {le<std::uint16_t>(data.data()), le<std::uint16_t>(data.data() + 48)};
    }

    void start_receive(std::uint64_t hz, std::uint32_t rate, int gain = -1, std::uint32_t bandwidth = 0) {
        const auto caps = info();
        const auto* p = caps.data();
        const auto count = le<std::uint16_t>(p + 60);
        const auto max = le<std::uint32_t>(p + 56);
        bool exact_rate = false;
        for (unsigned n = 0; n < std::min<unsigned>(count, 32); ++n)
            exact_rate |= rate == (max >> n);
        if (!exact_rate || hz < le<std::uint64_t>(p + 40) || hz > le<std::uint64_t>(p + 48) ||
            gain < -1 || gain > le<std::uint16_t>(p + 62))
            throw std::runtime_error("Zephyr rejected unsupported RX rate or frequency before setting mode");
        USB_INTERFACE_DESCRIPTOR desc{};
        if (!WinUsb_QueryInterfaceSettings(usb_, 0, &desc)) throw std::runtime_error("Could not query Zephyr USB interface");
        for (UCHAR n = 0; n < desc.bNumEndpoints; ++n) {
            WINUSB_PIPE_INFORMATION endpoint{};
            if (WinUsb_QueryPipe(usb_, 0, n, &endpoint) && endpoint.PipeType == UsbdPipeTypeBulk && (endpoint.PipeId & 0x80)) {
                rx_pipe_ = endpoint.PipeId;
                break;
            }
        }
        ULONG timeout = 1500;
        if (!rx_pipe_ || !WinUsb_SetPipePolicy(usb_, rx_pipe_, PIPE_TRANSFER_TIMEOUT, sizeof(timeout), &timeout))
            throw std::runtime_error("Zephyr USB bulk IN is missing or could not be configured");
        control_out(2, 0);
        control_out(3, 0, &hz, sizeof(hz));
        control_out(4, 0, &rate, sizeof(rate));
        control_out(5, static_cast<USHORT>(gain));
        control_out(7, 0, &bandwidth, sizeof(bandwidth));
        control_out(8, 8);
        control_out(2, 1); // ESDR_MODE_RX
        receiving_ = true;
    }

    using RxBlock = std::array<std::uint8_t, 4096>;

    std::uint16_t read_block(RxBlock& data, std::uint64_t& start) const {
        if (!receiving_) throw std::logic_error("Zephyr RX must be explicitly started");
        size_t at = 0;
        while (at < data.size()) {
            ULONG amount = 0;
            if (!WinUsb_ReadPipe(usb_, rx_pipe_, data.data() + at, static_cast<ULONG>(data.size() - at), &amount, nullptr)
                || amount == 0)
                throw std::runtime_error("Zephyr bulk IN failed or ended early: " + std::to_string(GetLastError()));
            at += amount;
        }
        const auto flags = le<std::uint16_t>(data.data() + 4);
        const auto count = le<std::uint16_t>(data.data() + 6);
        start = le<std::uint64_t>(data.data() + 8);
        if (le<std::uint32_t>(data.data()) != 0x4b4c4245u || (flags & ~3u) || !count || count > 2040)
            throw std::runtime_error("Invalid Zephyr EBLK framing for CS8 receive");
        return count;
    }

    std::uint64_t receive_check() const {
        RxBlock data{};
        std::uint64_t total = 0, next = 0;
        for (unsigned i = 0; i < 8; ++i) {
            std::uint64_t start = 0;
            const auto count = read_block(data, start);
            if (start < next) throw std::runtime_error("Zephyr RX sample index moved backwards");
            next = start + count;
            total += count;
        }
        return total;
    }

    void stop_receive() {
        control_out(2, 0);
        receiving_ = false;
    }

    bool has_lab_tx() const { return (le<std::uint16_t>(info().data() + 70) & 0x0100) != 0; }
    bool has_monitor() const { return (le<std::uint16_t>(info().data() + 70) & 0x0200) != 0; }

    using MonitorResult = std::array<std::uint32_t, 7>;
    MonitorResult monitor_result() const {
        MonitorResult data{};
        WINUSB_SETUP_PACKET setup{0xc0, 0x37, 0, 0, sizeof(data)};
        ULONG read = 0;
        if (!WinUsb_ControlTransfer(usb_, setup, reinterpret_cast<PUCHAR>(data.data()),
                                    sizeof(data), &read, nullptr) || read != sizeof(data))
            throw std::runtime_error("Zephyr monitor result read failed: " + std::to_string(GetLastError()));
        return data;
    }

    MonitorResult monitor_channel(USHORT channel) {
        const auto previous = monitor_result()[0];
        control_out(0x36, channel);
        for (int attempts = 0; attempts < 200; ++attempts) {
            const auto v = monitor_result();
            if (v[0] != previous && v[1] == channel && v[2] != 1) {
                if (v[2] != 0 || !v[3] || v[4] != 16000000)
                    throw std::runtime_error("Zephyr monitor capture failed on channel " + std::to_string(channel) +
                                             ": " + std::to_string(static_cast<std::int32_t>(v[2])));
                return v;
            }
            Sleep(2);
        }
        throw std::runtime_error("Zephyr monitor capture timed out");
    }

    using TxStatus = std::array<std::uint32_t, 6>;
    TxStatus tx_status() const {
        if (!has_lab_tx()) throw std::runtime_error("Zephyr firmware lacks native TX Lab");
        TxStatus data{};
        WINUSB_SETUP_PACKET setup{0xc0, 0x35, 0, 0, sizeof(data)};
        ULONG read = 0;
        if (!WinUsb_ControlTransfer(usb_, setup, reinterpret_cast<PUCHAR>(data.data()),
                                    sizeof(data), &read, nullptr) || read != sizeof(data))
            throw std::runtime_error("Zephyr TX status failed: " + std::to_string(GetLastError()));
        return data;
    }

    void tx_prepare(const TxStatus& cfg) { control_out(0x30, 0, cfg.data(), sizeof(cfg)); }
    void tx_stage(const std::vector<std::uint8_t>& samples) {
        for (size_t offset = 0; offset < samples.size(); offset += 256)
            control_out(0x31, static_cast<USHORT>(offset / 256), samples.data() + offset,
                        static_cast<USHORT>(std::min<size_t>(256, samples.size() - offset)));
    }
    void tx_start() { control_out(0x32, 0); control_out(0x33, 0); }
    void tx_keepalive() { control_out(0x34, 0); }
    void tx_stop() { control_out(2, 0); }
    // Existing digital OUT sink; it never invokes the TX worker.
    void enable_usb_out_test() { control_out(2, 0x11); }
    std::uint64_t usb_out_bytes() const {
        std::array<std::uint8_t, 120> data{};
        WINUSB_SETUP_PACKET setup{0xc0, 0x0b, 0, 0, static_cast<USHORT>(data.size())};
        ULONG received = 0;
        if (!WinUsb_ControlTransfer(usb_, setup, data.data(), static_cast<ULONG>(data.size()), &received, nullptr)
            || received < 48)
            throw std::runtime_error("Zephyr GET_STATS did not return the USB byte counter");
        return le<std::uint64_t>(data.data() + 40);
    }
    UCHAR tx_pipe() const {
        USB_INTERFACE_DESCRIPTOR desc{};
        if (!WinUsb_QueryInterfaceSettings(usb_, 0, &desc)) throw std::runtime_error("Cannot query Zephyr interface");
        for (UCHAR n = 0; n < desc.bNumEndpoints; ++n) {
            WINUSB_PIPE_INFORMATION p{};
            if (WinUsb_QueryPipe(usb_, 0, n, &p) && p.PipeType == UsbdPipeTypeBulk && !(p.PipeId & 0x80)) {
                ULONG timeout = 150;
                if (WinUsb_SetPipePolicy(usb_, p.PipeId, PIPE_TRANSFER_TIMEOUT, sizeof(timeout), &timeout))
                    return p.PipeId;
            }
        }
        throw std::runtime_error("Zephyr bulk OUT is unavailable");
    }
    void tx_bulk(UCHAR pipe, std::array<std::uint8_t, 4096>& block) {
        ULONG sent = 0;
        if (!WinUsb_WritePipe(usb_, pipe, block.data(), static_cast<ULONG>(block.size()), &sent, nullptr)
            || sent != block.size())
            throw std::runtime_error("Zephyr I/Q bulk write failed: " + std::to_string(GetLastError()));
    }
};
}
