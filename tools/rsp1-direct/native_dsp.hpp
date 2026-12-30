#pragma once

#include <cstddef>
#include <cstdint>
#include <memory>
#include <string_view>

namespace rsp1native {

constexpr std::uint32_t kNativeFrameMagic = 0x46505352U; // "RSPF" in little endian.
constexpr std::uint16_t kNativeFrameVersion = 1;

enum class NativeFrameType : std::uint16_t {
    Spectrum = 1,
    AudioIq = 2
};

#pragma pack(push, 1)
struct NativeFrameHeader {
    std::uint32_t magic = kNativeFrameMagic;
    std::uint16_t version = kNativeFrameVersion;
    NativeFrameType type = NativeFrameType::Spectrum;
    std::uint32_t payload_bytes = 0;
    std::uint64_t end_sample = 0;
    std::uint32_t sample_rate = 0;
    std::uint32_t flags = 0;
};

struct SpectrumFramePrefix {
    std::uint32_t fft_size = 0;
    std::uint32_t gap_rows_before = 0;
    std::uint32_t dropped_capture_samples = 0;
    std::uint32_t dropped_display_frames = 0;
};

struct AudioIqFramePrefix {
    std::uint32_t complex_samples = 0;
    std::uint32_t sample_rate = 0;
};
#pragma pack(pop)

static_assert(sizeof(NativeFrameHeader) == 28, "Native wire header must stay stable.");
static_assert(sizeof(SpectrumFramePrefix) == 16, "Spectrum wire prefix must stay stable.");
static_assert(sizeof(AudioIqFramePrefix) == 8, "Audio wire prefix must stay stable.");

enum class WindowKind : std::uint8_t {
    Hann,
    Hamming,
    Blackman,
    BlackmanHarris,
    Nuttall,
    FlatTop,
    Bartlett,
    Kaiser,
    Tukey,
    Gaussian,
    Cosine,
    Lanczos,
    Welch,
    Rectangular
};

enum class DemodulationKind : std::uint8_t {
    Am,
    Nfm,
    Wfm,
    Lsb,
    Usb,
    Cw
};

struct NativeEngineConfig {
    std::uint32_t fft_size = 16'384;
    std::uint32_t sample_rate = 2'000'000;
    std::uint32_t waterfall_lines_per_second = 50;
    float min_db = -80.0F;
    float max_db = -10.0F;
    bool measure = false;
    bool emi = false;
    bool snapshot_iq = false;
    float smoothing = 0.01F;
    float peak_decay_per_frame = 0.003F;
    std::int32_t frequency_shift_hz = 0;
    std::int32_t demodulation_offset_hz = 0;
    std::uint32_t demodulation_bandwidth_hz = 180'000;
    bool dc_remove = true;
    WindowKind window = WindowKind::Hann;
    DemodulationKind demodulation = DemodulationKind::Wfm;
};

struct NativeEngineStats {
    std::uint64_t captured_samples = 0;
    std::uint64_t dropped_capture_samples = 0;
    std::uint64_t emitted_spectrum_frames = 0;
    std::uint64_t dropped_display_frames = 0;
    std::uint64_t emitted_audio_frames = 0;
    std::uint64_t dropped_audio_frames = 0;
    double average_fft_milliseconds = 0.0;
};

struct NativeBenchmarkResult {
    std::uint32_t fft_size = 0;
    std::uint32_t frames = 0;
    double milliseconds_per_frame = 0.0;
    double frames_per_second = 0.0;
};

using NativeFrameSink = bool (*)(const std::uint8_t* data, std::size_t size, void* context);

class NativeDspEngine {
public:
    NativeDspEngine(const NativeEngineConfig& config, NativeFrameSink sink, void* sink_context);
    ~NativeDspEngine();

    NativeDspEngine(const NativeDspEngine&) = delete;
    NativeDspEngine& operator=(const NativeDspEngine&) = delete;

    void start();
    void stop();

    // This method is invoked on SDRplay's callback thread. It copies into a
    // bounded preallocated queue and never waits for DSP, I/O, or the UI.
    void push_iq(const short* xi, const short* xq, std::uint32_t count) noexcept;
    // Advance a source's timeline across known missing samples, without
    // injecting zero IQ or joining disjoint capture windows into one FFT.
    void advance_iq_gap(std::uint64_t samples) noexcept;
    void update_config(const NativeEngineConfig& config);
    NativeEngineStats stats() const;

private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};

WindowKind parse_window_kind(std::string_view value, WindowKind fallback = WindowKind::Hann);
DemodulationKind parse_demodulation_kind(std::string_view value, DemodulationKind fallback = DemodulationKind::Wfm);
NativeBenchmarkResult benchmark_native_spectrum(std::uint32_t fft_size, std::uint32_t frames);

} // namespace rsp1native
