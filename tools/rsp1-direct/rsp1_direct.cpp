#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#endif

#include "native_dsp.hpp"

#include <sdrplay_api.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstring>
#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <sstream>
#include <string>
#include <string_view>
#include <thread>

#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#include <windows.h>
#endif

using rsp1native::NativeDspEngine;
using rsp1native::NativeEngineConfig;

static std::atomic<bool> running{true};
constexpr int kNormalMinimumGainReductionDb = 20;
constexpr int kMaximumGainReductionDb = 59;

struct SampleRateConfig {
    double device_fs_hz;
    unsigned char decimation_factor;
};

struct HardwareConfig {
    double frequency_hz = 100'000'000.0;
    double sample_rate_hz = 2'000'000.0;
    int gain_reduction_db = 45;
    int lna_state = 0;
    sdrplay_api_AgcControlT agc_mode = sdrplay_api_AGC_DISABLE;
    sdrplay_api_If_kHzT if_type = sdrplay_api_IF_Zero;
    sdrplay_api_LoModeT lo_mode = sdrplay_api_LO_Auto;
    bool hardware_dc_offset = true;
    bool hardware_iq_correction = true;
    bool bias_t_enable = false;
    bool rf_notch_enable = false;
    bool rf_dab_notch_enable = false;
};

struct CallbackContext {
    NativeDspEngine* engine = nullptr;
    sdrplay_api_DeviceT* device = nullptr;
    bool emi = false;
    bool sequence = false;
    unsigned int next_sample = 0;
};

static bool parse_bool_token(std::string_view token, bool fallback)
{
    if (token == "1" || token == "on" || token == "true" || token == "enable" || token == "enabled") return true;
    if (token == "0" || token == "off" || token == "false" || token == "disable" || token == "disabled") return false;
    return fallback;
}

static sdrplay_api_AgcControlT parse_agc_mode(std::string_view value)
{
    if (value == "100hz") return sdrplay_api_AGC_100HZ;
    if (value == "50hz") return sdrplay_api_AGC_50HZ;
    if (value == "5hz") return sdrplay_api_AGC_5HZ;
    if (value == "control") return sdrplay_api_AGC_CTRL_EN;
    return sdrplay_api_AGC_DISABLE;
}

static sdrplay_api_If_kHzT parse_if_type(std::string_view value)
{
    if (value == "450") return sdrplay_api_IF_0_450;
    if (value == "1620") return sdrplay_api_IF_1_620;
    if (value == "2048") return sdrplay_api_IF_2_048;
    return sdrplay_api_IF_Zero;
}

static sdrplay_api_LoModeT parse_lo_mode(std::string_view value)
{
    if (value == "120mhz") return sdrplay_api_LO_120MHz;
    if (value == "144mhz") return sdrplay_api_LO_144MHz;
    if (value == "168mhz") return sdrplay_api_LO_168MHz;
    return sdrplay_api_LO_Auto;
}

static HardwareConfig parse_hardware_config(int argc, char** argv)
{
    HardwareConfig config;
    if (argc > 1) config.frequency_hz = std::atof(argv[1]);
    if (argc > 2) config.sample_rate_hz = std::atof(argv[2]);
    if (argc > 3) config.gain_reduction_db = std::atoi(argv[3]);
    if (argc > 4) config.lna_state = std::atoi(argv[4]);
    if (argc > 5) config.agc_mode = parse_agc_mode(argv[5]);
    if (argc > 6) config.if_type = parse_if_type(argv[6]);
    if (argc > 7) config.lo_mode = parse_lo_mode(argv[7]);
    if (argc > 8) config.hardware_dc_offset = parse_bool_token(argv[8], config.hardware_dc_offset);
    if (argc > 9) config.hardware_iq_correction = parse_bool_token(argv[9], config.hardware_iq_correction);
    if (argc > 10) config.bias_t_enable = parse_bool_token(argv[10], config.bias_t_enable);
    if (argc > 11) config.rf_notch_enable = parse_bool_token(argv[11], config.rf_notch_enable);
    if (argc > 12) config.rf_dab_notch_enable = parse_bool_token(argv[12], config.rf_dab_notch_enable);
    return config;
}

static NativeEngineConfig parse_engine_config(int argc, char** argv, double sample_rate)
{
    NativeEngineConfig config;
    config.sample_rate = static_cast<std::uint32_t>(sample_rate);
    if (argc > 13) config.fft_size = static_cast<std::uint32_t>(std::strtoul(argv[13], nullptr, 10));
    if (argc > 14) config.window = rsp1native::parse_window_kind(argv[14]);
    if (argc > 15) config.min_db = static_cast<float>(std::atof(argv[15]));
    if (argc > 16) config.max_db = static_cast<float>(std::atof(argv[16]));
    if (argc > 17) config.frequency_shift_hz = std::atoi(argv[17]);
    if (argc > 18) config.dc_remove = std::atoi(argv[18]) != 0;
    if (argc > 19) config.demodulation = rsp1native::parse_demodulation_kind(argv[19]);
    if (argc > 20) config.demodulation_offset_hz = std::atoi(argv[20]);
    if (argc > 22) config.measure = std::atoi(argv[22]) == 1;
    config.emi = config.measure && argc > 23 && std::atoi(argv[23]) == 1;
    if (config.emi) {
        config.snapshot_iq = argc > 24 && std::atoi(argv[24]) == 1;
        config.waterfall_lines_per_second = config.fft_size > 65536 ? 4 : 8;
    } else if (config.fft_size > 65536) config.fft_size = 16384;
    if (argc > 21) config.demodulation_bandwidth_hz = static_cast<std::uint32_t>(std::strtoul(argv[21], nullptr, 10));
    return config;
}

static bool resolve_sample_rate(double output_sample_rate_hz, SampleRateConfig& config)
{
    constexpr double native_rates[] = {
        2'000'000.0, 3'000'000.0, 4'000'000.0, 5'000'000.0,
        6'000'000.0, 7'000'000.0, 8'000'000.0, 9'000'000.0, 10'000'000.0
    };
    constexpr unsigned char decimation_factors[] = {2, 4, 8, 16, 32, 64};

    for (const auto native_rate : native_rates) {
        if (output_sample_rate_hz == native_rate) {
            config = {native_rate, 1};
            return true;
        }
    }
    for (const auto factor : decimation_factors) {
        if (output_sample_rate_hz == 2'000'000.0 / factor) {
            config = {2'000'000.0, factor};
            return true;
        }
    }
    return false;
}

static sdrplay_api_Bw_MHzT bandwidth_for(double output_sample_rate_hz)
{
    if (output_sample_rate_hz <= 250'000.0) return sdrplay_api_BW_0_200;
    if (output_sample_rate_hz <= 500'000.0) return sdrplay_api_BW_0_300;
    if (output_sample_rate_hz <= 1'000'000.0) return sdrplay_api_BW_0_600;
    if (output_sample_rate_hz <= 2'000'000.0) return sdrplay_api_BW_1_536;
    if (output_sample_rate_hz <= 6'000'000.0) return sdrplay_api_BW_5_000;
    if (output_sample_rate_hz <= 7'000'000.0) return sdrplay_api_BW_6_000;
    if (output_sample_rate_hz <= 8'000'000.0) return sdrplay_api_BW_7_000;
    return sdrplay_api_BW_8_000;
}

static void apply_sample_rate(sdrplay_api_DeviceParamsT* params,
                              sdrplay_api_RxChannelParamsT* channel,
                              double output_sample_rate_hz,
                              const SampleRateConfig& config)
{
    params->devParams->fsFreq.fsHz = config.device_fs_hz;
    channel->ctrlParams.decimation.enable = config.decimation_factor > 1;
    channel->ctrlParams.decimation.decimationFactor = config.decimation_factor;
    channel->ctrlParams.decimation.wideBandSignal = 0;
    channel->tunerParams.bwType = bandwidth_for(output_sample_rate_hz);
}

static void apply_hardware_config(sdrplay_api_DeviceT* device,
                                 sdrplay_api_DeviceParamsT* params,
                                 sdrplay_api_RxChannelParamsT* channel,
                                 const HardwareConfig& config,
                                 const SampleRateConfig& sample_rate_config)
{
    params->devParams->fsFreq.fsHz = sample_rate_config.device_fs_hz;
    channel->tunerParams.rfFreq.rfHz = config.frequency_hz;
    channel->tunerParams.gain.gRdB = std::clamp(config.gain_reduction_db, kNormalMinimumGainReductionDb, kMaximumGainReductionDb);
    channel->tunerParams.gain.LNAstate = static_cast<unsigned char>(std::clamp(config.lna_state, 0, 255));
    channel->tunerParams.gain.minGr = sdrplay_api_NORMAL_MIN_GR;
    channel->tunerParams.ifType = config.if_type;
    channel->tunerParams.loMode = config.lo_mode;
    channel->ctrlParams.dcOffset.DCenable = config.hardware_dc_offset ? 1 : 0;
    channel->ctrlParams.dcOffset.IQenable = config.hardware_iq_correction ? 1 : 0;
    channel->ctrlParams.agc.enable = config.agc_mode;
    channel->ctrlParams.agc.setPoint_dBfs = -60;
    channel->ctrlParams.agc.attack_ms = 0;
    channel->ctrlParams.agc.decay_ms = 0;
    channel->ctrlParams.agc.decay_delay_ms = 0;
    channel->ctrlParams.agc.decay_threshold_dB = 0;
    channel->ctrlParams.agc.syncUpdate = 0;
    channel->ctrlParams.decimation.enable = sample_rate_config.decimation_factor > 1;
    channel->ctrlParams.decimation.decimationFactor = sample_rate_config.decimation_factor;
    channel->ctrlParams.decimation.wideBandSignal = 0;
    channel->tunerParams.bwType = bandwidth_for(config.sample_rate_hz);

    if (device->hwVer == SDRPLAY_RSP1A_ID) {
        params->devParams->rsp1aParams.rfNotchEnable = config.rf_notch_enable ? 1 : 0;
        params->devParams->rsp1aParams.rfDabNotchEnable = config.rf_dab_notch_enable ? 1 : 0;
        channel->rsp1aTunerParams.biasTEnable = config.bias_t_enable ? 1 : 0;
    }
}

static sdrplay_api_ReasonForUpdateT hardware_update_reasons(const HardwareConfig& current,
                                                            const HardwareConfig& next,
                                                            const SampleRateConfig& sample_rate_config,
                                                            const SampleRateConfig& next_sample_rate_config,
                                                            bool is_rsp1a)
{
    sdrplay_api_ReasonForUpdateT reasons = static_cast<sdrplay_api_ReasonForUpdateT>(0);
    if (current.frequency_hz != next.frequency_hz) reasons = static_cast<sdrplay_api_ReasonForUpdateT>(reasons | sdrplay_api_Update_Tuner_Frf);
    if (current.gain_reduction_db != next.gain_reduction_db || current.lna_state != next.lna_state) {
        reasons = static_cast<sdrplay_api_ReasonForUpdateT>(reasons | sdrplay_api_Update_Tuner_Gr);
    }
    if (current.if_type != next.if_type) reasons = static_cast<sdrplay_api_ReasonForUpdateT>(reasons | sdrplay_api_Update_Tuner_IfType);
    if (current.lo_mode != next.lo_mode) reasons = static_cast<sdrplay_api_ReasonForUpdateT>(reasons | sdrplay_api_Update_Tuner_LoMode);
    if (current.hardware_dc_offset != next.hardware_dc_offset || current.hardware_iq_correction != next.hardware_iq_correction) {
        reasons = static_cast<sdrplay_api_ReasonForUpdateT>(reasons | sdrplay_api_Update_Ctrl_DCoffsetIQimbalance);
    }
    if (current.agc_mode != next.agc_mode) reasons = static_cast<sdrplay_api_ReasonForUpdateT>(reasons | sdrplay_api_Update_Ctrl_Agc);
    if (sample_rate_config.device_fs_hz != next_sample_rate_config.device_fs_hz ||
        sample_rate_config.decimation_factor != next_sample_rate_config.decimation_factor ||
        current.sample_rate_hz != next.sample_rate_hz) {
        reasons = static_cast<sdrplay_api_ReasonForUpdateT>(reasons |
            sdrplay_api_Update_Dev_Fs |
            sdrplay_api_Update_Tuner_BwType |
            sdrplay_api_Update_Ctrl_Decimation);
    }
    if (is_rsp1a && (current.bias_t_enable != next.bias_t_enable || current.rf_notch_enable != next.rf_notch_enable || current.rf_dab_notch_enable != next.rf_dab_notch_enable)) {
        reasons = static_cast<sdrplay_api_ReasonForUpdateT>(reasons |
            sdrplay_api_Update_Rsp1a_BiasTControl |
            sdrplay_api_Update_Rsp1a_RfNotchControl |
            sdrplay_api_Update_Rsp1a_RfDabNotchControl);
    }
    return reasons;
}

static bool write_native_frame(const std::uint8_t* bytes, std::size_t size, void*)
{
    if (std::fwrite(bytes, 1, size, stdout) != size) return false;
    return std::fflush(stdout) == 0;
}

static void stream_callback(short* xi, short* xq, sdrplay_api_StreamCbParamsT* params,
                            unsigned int count, unsigned int reset, void* context)
{
    if (!running) return;
    auto* callback_context = static_cast<CallbackContext*>(context);
    if (callback_context && callback_context->engine) {
        if (callback_context->emi && params) {
            if (reset) {
                callback_context->engine->advance_iq_gap(std::max(count, 1U));
                callback_context->sequence = false;
                return;
            }
            if (callback_context->sequence && params->firstSampleNum != callback_context->next_sample) {
                const auto gap = params->firstSampleNum - callback_context->next_sample;
                callback_context->engine->advance_iq_gap(gap < 0x80000000U ? gap : 1U);
            }
            callback_context->next_sample = params->firstSampleNum + count;
            callback_context->sequence = true;
        }
        if (reset) return;
        // The callback does exactly two memcpy operations per bounded slot.
        // It never executes an FFT, waits on a mutex, or writes to a pipe.
        callback_context->engine->push_iq(xi, xq, count);
    }
}

static void event_callback(sdrplay_api_EventT event, sdrplay_api_TunerSelectT tuner,
                           sdrplay_api_EventParamsT* params, void* context)
{
    const auto* callback_context = static_cast<CallbackContext*>(context);
    if (event == sdrplay_api_PowerOverloadChange && callback_context && callback_context->device) {
        if (params) {
            const char* overload_state = params->powerOverloadParams.powerOverloadChangeType == sdrplay_api_Overload_Detected ? "detected" : "corrected";
            std::fprintf(stderr, "STATUS overload=%s tuner=%d\n", overload_state, static_cast<int>(tuner));
        }
        sdrplay_api_Update(callback_context->device->dev, tuner, sdrplay_api_Update_Ctrl_OverloadMsgAck, sdrplay_api_Update_Ext1_None);
    }
    if (event == sdrplay_api_GainChange && params) {
        std::fprintf(stderr, "STATUS gain gRdB=%u lnaGRdB=%u currGain=%.2f\n",
                     params->gainParams.gRdB, params->gainParams.lnaGRdB, params->gainParams.currGain);
    }
    if (event == sdrplay_api_DeviceRemoved || event == sdrplay_api_DeviceFailure) running = false;
}

static BOOL WINAPI console_handler(DWORD)
{
    running = false;
    return TRUE;
}

struct NativeSelfTestSink {
    std::atomic<std::uint32_t> spectrum_frames{0};
    std::atomic<std::uint32_t> audio_frames{0};
    std::atomic<bool> saw_spectrum_energy{false};
    std::atomic<bool> valid{true};
};

static bool collect_native_self_test_frame(const std::uint8_t* bytes, std::size_t size, void* context)
{
    auto* sink = static_cast<NativeSelfTestSink*>(context);
    if (!sink || size < sizeof(rsp1native::NativeFrameHeader)) return false;
    rsp1native::NativeFrameHeader header{};
    std::memcpy(&header, bytes, sizeof(header));
    if (header.magic != rsp1native::kNativeFrameMagic || header.version != rsp1native::kNativeFrameVersion ||
        size != sizeof(header) + header.payload_bytes) {
        sink->valid = false;
        return false;
    }
    if (header.type == rsp1native::NativeFrameType::Spectrum) {
        if (header.payload_bytes < sizeof(rsp1native::SpectrumFramePrefix)) {
            sink->valid = false;
            return false;
        }
        rsp1native::SpectrumFramePrefix prefix{};
        std::memcpy(&prefix, bytes + sizeof(header), sizeof(prefix));
        const std::size_t expected_bytes = sizeof(prefix) + static_cast<std::size_t>(prefix.fft_size) * 6U;
        if (prefix.fft_size != 16'384U || header.payload_bytes != expected_bytes) {
            sink->valid = false;
            return false;
        }
        const auto* normalized = bytes + sizeof(header) + sizeof(prefix);
        const bool has_energy = std::any_of(normalized, normalized + prefix.fft_size, [](std::uint8_t value) { return value > 0; });
        float max_power = 0;
        for (unsigned j = 0; j < prefix.fft_size; ++j) {
            float power;
            std::memcpy(&power, normalized + 2 * prefix.fft_size + j * sizeof(float), sizeof(float));
            max_power = std::max(max_power, power);
        }
        if (!has_energy || !(max_power > 0.01F)) {
            sink->valid = false;
            return false;
        }
        sink->saw_spectrum_energy = true;
        sink->spectrum_frames.fetch_add(1, std::memory_order_relaxed);
    }
    if (header.type == rsp1native::NativeFrameType::AudioIq) sink->audio_frames.fetch_add(1, std::memory_order_relaxed);
    return true;
}

static int run_native_self_test()
{
    NativeEngineConfig config;
    config.measure = true;
    config.fft_size = 16'384;
    config.sample_rate = 2'000'000;
    config.frequency_shift_hz = 11'000;
    NativeSelfTestSink sink;
    NativeDspEngine engine(config, collect_native_self_test_frame, &sink);
    engine.start();
    std::array<short, 8192> i{};
    std::array<short, 8192> q{};
    for (std::size_t sample = 0; sample < i.size(); ++sample) {
        const float phase = static_cast<float>(sample) * 0.071F;
        i[sample] = static_cast<short>(std::lround(std::cos(phase) * 20'000.0F));
        q[sample] = static_cast<short>(std::lround(std::sin(phase) * 20'000.0F));
    }
    for (int chunk = 0; chunk < 64; ++chunk) engine.push_iq(i.data(), q.data(), static_cast<std::uint32_t>(i.size()));
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
    while (sink.spectrum_frames.load(std::memory_order_relaxed) < 10 && std::chrono::steady_clock::now() < deadline) {
        std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }
    engine.stop();
    const auto stats = engine.stats();
    std::printf("NATIVE_SELFTEST spectrum=%u audio=%u capture_drop=%llu display_drop=%llu fft_ms=%.3f valid=%u\n",
                sink.spectrum_frames.load(std::memory_order_relaxed), sink.audio_frames.load(std::memory_order_relaxed),
                static_cast<unsigned long long>(stats.dropped_capture_samples),
                static_cast<unsigned long long>(stats.dropped_display_frames), stats.average_fft_milliseconds,
                sink.valid.load(std::memory_order_relaxed) && sink.saw_spectrum_energy.load(std::memory_order_relaxed) ? 1U : 0U);
    return sink.valid.load(std::memory_order_relaxed) && sink.saw_spectrum_energy.load(std::memory_order_relaxed)
        && sink.spectrum_frames.load(std::memory_order_relaxed) >= 10 ? 0 : 1;
}

int main(int argc, char** argv)
{
    if (argc > 1 && std::string_view(argv[1]) == "--selftest") return run_native_self_test();
    if (argc > 1 && std::string_view(argv[1]) == "--benchmark") {
        const auto fft_size = argc > 2 ? static_cast<std::uint32_t>(std::strtoul(argv[2], nullptr, 10)) : 16'384U;
        const auto frames = argc > 3 ? static_cast<std::uint32_t>(std::strtoul(argv[3], nullptr, 10)) : 50U;
        const auto benchmark = rsp1native::benchmark_native_spectrum(fft_size, std::max(1U, frames));
        std::printf("NATIVE_BENCH fft=%u frames=%u ms_per_frame=%.3f fps=%.1f\n",
                    benchmark.fft_size, benchmark.frames, benchmark.milliseconds_per_frame, benchmark.frames_per_second);
        return benchmark.frames == 0 ? 1 : 0;
    }

#ifdef _WIN32
    _setmode(_fileno(stdout), _O_BINARY);
    SetConsoleCtrlHandler(console_handler, TRUE);
#endif
    setvbuf(stderr, nullptr, _IONBF, 0);

    auto hardware_config = parse_hardware_config(argc, argv);
    const double sample_rate = hardware_config.sample_rate_hz;
    SampleRateConfig sample_rate_config{};
    if (!resolve_sample_rate(sample_rate, sample_rate_config)) {
        std::fprintf(stderr, "ERROR unsupported output sample rate %.0f Hz\n", sample_rate);
        return 1;
    }

    auto engine_config = parse_engine_config(argc, argv, sample_rate);
    NativeDspEngine engine(engine_config, write_native_frame, nullptr);
    engine.start();

    sdrplay_api_DeviceT devices[16]{};
    unsigned int count = 0;
    sdrplay_api_DeviceParamsT* params = nullptr;
    sdrplay_api_DeviceT* device = nullptr;
    bool selected = false;
    bool initialized = false;
    sdrplay_api_RxChannelParamsT* channel = nullptr;
    sdrplay_api_CallbackFnsT callbacks{};
    CallbackContext callback_context{&engine, nullptr, engine_config.emi};

    auto fail = [&](const char* stage, sdrplay_api_ErrT error) {
        std::fprintf(stderr, "ERROR %s: %s (%d)\n", stage, sdrplay_api_GetErrorString(error), error);
    };

    auto error = sdrplay_api_Open();
    if (error != sdrplay_api_Success) {
        fail("Open", error);
        engine.stop();
        return 1;
    }
    error = sdrplay_api_LockDeviceApi();
    if (error != sdrplay_api_Success) {
        fail("LockDeviceApi", error);
        sdrplay_api_Close();
        engine.stop();
        return 1;
    }
    error = sdrplay_api_GetDevices(devices, &count, 16);
    if (error != sdrplay_api_Success || count == 0) {
        if (error != sdrplay_api_Success) fail("GetDevices", error);
        else std::fprintf(stderr, "ERROR no RSP device found\n");
        sdrplay_api_UnlockDeviceApi();
        sdrplay_api_Close();
        engine.stop();
        return 1;
    }
    device = &devices[0];
    if (engine_config.emi) {
        device = std::find_if(devices, devices + count, [](const auto& d) { return d.hwVer == 1; });
        if (device == devices + count) {
            std::fprintf(stderr, "ERROR EMI Comparison requires an original RSP1\n");
            sdrplay_api_UnlockDeviceApi();
            sdrplay_api_Close();
            engine.stop();
            return 1;
        }
    }
    error = sdrplay_api_SelectDevice(device);
    sdrplay_api_UnlockDeviceApi();
    if (error != sdrplay_api_Success) {
        fail("SelectDevice", error);
        sdrplay_api_Close();
        engine.stop();
        return 1;
    }
    selected = true;
    callback_context.device = device;

    error = sdrplay_api_GetDeviceParams(device->dev, &params);
    if (error != sdrplay_api_Success) {
        fail("GetDeviceParams", error);
        goto cleanup;
    }
    channel = device->tuner == sdrplay_api_Tuner_B ? params->rxChannelB : params->rxChannelA;
    apply_hardware_config(device, params, channel, hardware_config, sample_rate_config);

    callbacks.StreamACbFn = stream_callback;
    callbacks.StreamBCbFn = stream_callback;
    callbacks.EventCbFn = event_callback;
    error = sdrplay_api_Init(device->dev, &callbacks, &callback_context);
    if (error != sdrplay_api_Success) {
        fail("Init", error);
        goto cleanup;
    }
    initialized = true;
    if (engine_config.emi) {
        std::fprintf(stderr, "STATUS emi serial=%s agc=%d gr=%d lna=%u lo=%.0f adc=%.0f bw=%d if=%d ppm=%.6f dc=%d iq=%d\n",
            device->SerNo, int(channel->ctrlParams.agc.enable), channel->tunerParams.gain.gRdB,
            unsigned(channel->tunerParams.gain.LNAstate), channel->tunerParams.rfFreq.rfHz,
            params->devParams->fsFreq.fsHz, int(channel->tunerParams.bwType), int(channel->tunerParams.ifType),
            params->devParams->ppm, int(channel->ctrlParams.dcOffset.DCenable), int(channel->ctrlParams.dcOffset.IQenable));
    }
    std::fprintf(stderr,
                 "READY RSP native-dsp hw=%u frequency=%.0f outputRate=%.0f deviceRate=%.0f decimation=%u fft=%u\n",
                 device->hwVer, hardware_config.frequency_hz, sample_rate, sample_rate_config.device_fs_hz,
                 sample_rate_config.decimation_factor, engine_config.fft_size);

    std::thread([device, params, channel, &engine, engine_config, sample_rate_config, hardware_config]() mutable {
        std::string line;
        auto active_hardware = hardware_config;
        auto active_sample_rate = sample_rate_config;
        const bool is_rsp1a = device->hwVer == SDRPLAY_RSP1A_ID;
        while (running && std::getline(std::cin, line)) {
            std::istringstream command(line);
            char type = 0;
            command >> type;
            if (type == 'q' || type == 'Q') {
                running = false;
                break;
            }

            sdrplay_api_ErrT update = sdrplay_api_Success;
            if (type == 'F') {
                double frequency_value = 0;
                command >> frequency_value;
                auto next_hardware = active_hardware;
                next_hardware.frequency_hz = frequency_value;
                apply_hardware_config(device, params, channel, next_hardware, active_sample_rate);
                update = sdrplay_api_Update(device->dev, device->tuner, sdrplay_api_Update_Tuner_Frf, sdrplay_api_Update_Ext1_None);
                if (update == sdrplay_api_Success) active_hardware = next_hardware;
                else apply_hardware_config(device, params, channel, active_hardware, active_sample_rate);
            } else if (type == 'G') {
                int gain_value = 0;
                command >> gain_value;
                auto next_hardware = active_hardware;
                next_hardware.gain_reduction_db = gain_value;
                apply_hardware_config(device, params, channel, next_hardware, active_sample_rate);
                update = sdrplay_api_Update(device->dev, device->tuner, sdrplay_api_Update_Tuner_Gr, sdrplay_api_Update_Ext1_None);
                if (update == sdrplay_api_Success) active_hardware = next_hardware;
                else apply_hardware_config(device, params, channel, active_hardware, active_sample_rate);
            } else if (type == 'S') {
                double requested_rate = 0;
                command >> requested_rate;
                SampleRateConfig next_sample_rate{};
                if (!resolve_sample_rate(requested_rate, next_sample_rate)) {
                    std::fprintf(stderr, "ERROR unsupported output sample rate %.0f Hz\n", requested_rate);
                    continue;
                }
                auto next_hardware = active_hardware;
                next_hardware.sample_rate_hz = requested_rate;
                apply_hardware_config(device, params, channel, next_hardware, next_sample_rate);
                const auto reasons = static_cast<sdrplay_api_ReasonForUpdateT>(
                    sdrplay_api_Update_Dev_Fs |
                    sdrplay_api_Update_Tuner_BwType |
                    sdrplay_api_Update_Ctrl_Decimation);
                update = sdrplay_api_Update(device->dev, device->tuner, reasons, sdrplay_api_Update_Ext1_None);
                if (update == sdrplay_api_Success) {
                    active_hardware = next_hardware;
                    active_sample_rate = next_sample_rate;
                    engine_config.sample_rate = static_cast<std::uint32_t>(requested_rate);
                    engine.update_config(engine_config);
                } else {
                    apply_hardware_config(device, params, channel, active_hardware, active_sample_rate);
                }
            } else if (type == 'H') {
                HardwareConfig next_hardware = active_hardware;
                command >> next_hardware.frequency_hz >> next_hardware.sample_rate_hz >> next_hardware.gain_reduction_db
                        >> next_hardware.lna_state;
                std::string agc_mode;
                std::string if_type;
                std::string lo_mode;
                command >> agc_mode >> if_type >> lo_mode;
                int dc_offset = 1;
                int iq_correction = 1;
                int bias_t = 0;
                int rf_notch = 0;
                int rf_dab_notch = 0;
                command >> dc_offset >> iq_correction >> bias_t >> rf_notch >> rf_dab_notch;
                if (command.fail()) {
                    std::fprintf(stderr, "ERROR invalid hardware command\n");
                    continue;
                }
                next_hardware.agc_mode = parse_agc_mode(agc_mode);
                next_hardware.if_type = parse_if_type(if_type);
                next_hardware.lo_mode = parse_lo_mode(lo_mode);
                next_hardware.hardware_dc_offset = dc_offset != 0;
                next_hardware.hardware_iq_correction = iq_correction != 0;
                next_hardware.bias_t_enable = bias_t != 0;
                next_hardware.rf_notch_enable = rf_notch != 0;
                next_hardware.rf_dab_notch_enable = rf_dab_notch != 0;
                SampleRateConfig next_sample_rate{};
                if (!resolve_sample_rate(next_hardware.sample_rate_hz, next_sample_rate)) {
                    std::fprintf(stderr, "ERROR unsupported output sample rate %.0f Hz\n", next_hardware.sample_rate_hz);
                    continue;
                }
                apply_hardware_config(device, params, channel, next_hardware, next_sample_rate);
                const auto reasons = hardware_update_reasons(active_hardware, next_hardware, active_sample_rate, next_sample_rate, is_rsp1a);
                if (reasons != sdrplay_api_Update_None) {
                    update = sdrplay_api_Update(device->dev, device->tuner, reasons, sdrplay_api_Update_Ext1_None);
                }
                if (update == sdrplay_api_Success) {
                    active_hardware = next_hardware;
                    active_sample_rate = next_sample_rate;
                    engine_config.sample_rate = static_cast<std::uint32_t>(next_hardware.sample_rate_hz);
                    engine.update_config(engine_config);
                } else {
                    apply_hardware_config(device, params, channel, active_hardware, active_sample_rate);
                }
            } else if (type == 'P') {
                std::string window;
                std::string demodulation;
                int dc_remove = 1;
                command >> engine_config.fft_size >> window >> engine_config.min_db >> engine_config.max_db
                        >> engine_config.frequency_shift_hz >> dc_remove >> demodulation >> engine_config.demodulation_offset_hz
                        >> engine_config.demodulation_bandwidth_hz;
                if (!command.fail()) {
                    int measure = 0;
                    command >> measure;
                    engine_config.measure = measure == 1;
                    engine_config.window = rsp1native::parse_window_kind(window, engine_config.window);
                    engine_config.demodulation = rsp1native::parse_demodulation_kind(demodulation, engine_config.demodulation);
                    engine_config.dc_remove = dc_remove != 0;
                    engine.update_config(engine_config);
                }
            }
            if (update != sdrplay_api_Success) {
                std::fprintf(stderr, "ERROR live update %c: %s (%d)\n", type, sdrplay_api_GetErrorString(update), update);
            }
        }
        running = false;
    }).detach();

    while (running) {
        std::this_thread::sleep_for(std::chrono::milliseconds(250));
        const auto stats = engine.stats();
        if (stats.emitted_spectrum_frames != 0 && stats.emitted_spectrum_frames % 250 == 0) {
            std::fprintf(stderr, "PERF fft_ms=%.3f capture_drop=%llu display_drop=%llu audio_drop=%llu\n",
                         stats.average_fft_milliseconds,
                         static_cast<unsigned long long>(stats.dropped_capture_samples),
                         static_cast<unsigned long long>(stats.dropped_display_frames),
                         static_cast<unsigned long long>(stats.dropped_audio_frames));
        }
    }

cleanup:
    if (initialized) sdrplay_api_Uninit(device->dev);
    if (selected) sdrplay_api_ReleaseDevice(device);
    sdrplay_api_Close();
    engine.stop();
    return error == sdrplay_api_Success ? 0 : 1;
}
