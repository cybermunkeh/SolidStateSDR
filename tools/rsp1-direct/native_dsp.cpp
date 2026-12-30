#include "native_dsp.hpp"

#include <algorithm>
#include <array>
#include <atomic>
#include <bit>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstring>
#include <limits>
#include <mutex>
#include <numbers>
#include <thread>
#include <utility>
#include <vector>

namespace rsp1native {
namespace {

constexpr std::uint32_t kMaximumFftSize = 262'144;
// 128 × 16,384 complex samples retain roughly 210 ms at 10 MS/s. The queue
// absorbs scheduler and pipe jitter while keeping the SDRplay callback fully
// non-blocking.
constexpr std::uint32_t kCaptureSlots = 128;
constexpr std::uint32_t kCaptureSlotMask = kCaptureSlots - 1;
constexpr std::uint32_t kCaptureSlotSamples = 16'384;
constexpr std::uint32_t kOutputSlots = 8;
constexpr std::uint32_t kOutputSlotMask = kOutputSlots - 1;
constexpr std::size_t kMaximumFrameBytes = sizeof(NativeFrameHeader) + sizeof(SpectrumFramePrefix) + kMaximumFftSize * 10;
constexpr float kInt16Scale = 1.0F / 32768.0F;

static_assert((kCaptureSlots & (kCaptureSlots - 1)) == 0, "capture queue needs a power-of-two size");
static_assert((kOutputSlots & (kOutputSlots - 1)) == 0, "output queue needs a power-of-two size");

float clamp01(float value)
{
    return std::clamp(value, 0.0F, 1.0F);
}

float safe_log10(float value)
{
    return std::log10(std::max(value, 1.0e-12F));
}

std::uint32_t channelizer_output_rate(const NativeEngineConfig& config)
{
    const std::uint32_t ceiling = config.demodulation == DemodulationKind::Wfm ? 192'000U : 48'000U;
    const std::uint32_t fallback_bandwidth = config.demodulation == DemodulationKind::Wfm ? 180'000U : 12'500U;
    const std::uint32_t bandwidth = config.demodulation_bandwidth_hz == 0 ? fallback_bandwidth : config.demodulation_bandwidth_hz;
    const std::uint32_t guarded_rate = std::max(8'000U, (bandwidth * 6U) / 5U);
    return std::min(config.sample_rate, std::min(ceiling, guarded_rate));
}

bool is_power_of_two(std::uint32_t value)
{
    return value >= 2 && (value & (value - 1)) == 0;
}

std::uint32_t clamp_fft_size(std::uint32_t value)
{
    if (!is_power_of_two(value) || value > kMaximumFftSize) {
        return 16'384;
    }
    return value;
}

float bessel_i0(float value)
{
    float sum = 1.0F;
    float term = 1.0F;
    const float squared = value * value * 0.25F;
    for (int k = 1; k < 20; ++k) {
        term *= squared / static_cast<float>(k * k);
        sum += term;
        if (term < sum * 1.0e-7F) break;
    }
    return sum;
}

std::vector<float> create_window(std::uint32_t size, WindowKind kind)
{
    std::vector<float> window(size);
    const float denominator = static_cast<float>(std::max<std::uint32_t>(1, size - 1));
    const float pi = std::numbers::pi_v<float>;
    constexpr float alpha = 0.5F;
    constexpr float gaussian_sigma = 0.4F;
    constexpr float kaiser_beta = 8.6F;
    const float kaiser_denom = bessel_i0(kaiser_beta);

    for (std::uint32_t index = 0; index < size; ++index) {
        const float phase = static_cast<float>(index) / denominator;
        const float centered = 2.0F * phase - 1.0F;
        const float cosine = std::cos(2.0F * pi * phase);
        switch (kind) {
        case WindowKind::Hann:
            window[index] = 0.5F - 0.5F * cosine;
            break;
        case WindowKind::Hamming:
            window[index] = 0.54F - 0.46F * cosine;
            break;
        case WindowKind::Blackman:
            window[index] = 0.42F - 0.5F * cosine + 0.08F * std::cos(4.0F * pi * phase);
            break;
        case WindowKind::BlackmanHarris:
            window[index] = 0.35875F - 0.48829F * cosine + 0.14128F * std::cos(4.0F * pi * phase)
                - 0.01168F * std::cos(6.0F * pi * phase);
            break;
        case WindowKind::Nuttall:
            window[index] = 0.355768F - 0.487396F * cosine + 0.144232F * std::cos(4.0F * pi * phase)
                - 0.012604F * std::cos(6.0F * pi * phase);
            break;
        case WindowKind::FlatTop:
            window[index] = 0.21557895F - 0.41663158F * cosine + 0.277263158F * std::cos(4.0F * pi * phase)
                - 0.083578947F * std::cos(6.0F * pi * phase) + 0.006947368F * std::cos(8.0F * pi * phase);
            break;
        case WindowKind::Bartlett:
            window[index] = 1.0F - std::abs(centered);
            break;
        case WindowKind::Kaiser:
            window[index] = bessel_i0(kaiser_beta * std::sqrt(std::max(0.0F, 1.0F - centered * centered))) / kaiser_denom;
            break;
        case WindowKind::Tukey:
            if (phase < alpha * 0.5F) {
                window[index] = 0.5F * (1.0F + std::cos(pi * ((2.0F * phase / alpha) - 1.0F)));
            } else if (phase > 1.0F - alpha * 0.5F) {
                window[index] = 0.5F * (1.0F + std::cos(pi * ((2.0F * phase / alpha) - (2.0F / alpha) + 1.0F)));
            } else {
                window[index] = 1.0F;
            }
            break;
        case WindowKind::Gaussian:
            window[index] = std::exp(-0.5F * (centered / gaussian_sigma) * (centered / gaussian_sigma));
            break;
        case WindowKind::Cosine:
            window[index] = std::sin(pi * phase);
            break;
        case WindowKind::Lanczos:
            window[index] = std::abs(centered) < 1.0e-6F ? 1.0F : std::sin(pi * centered) / (pi * centered);
            break;
        case WindowKind::Welch:
            window[index] = 1.0F - centered * centered;
            break;
        case WindowKind::Rectangular:
            window[index] = 1.0F;
            break;
        }
    }
    return window;
}

class Radix2Fft {
public:
    explicit Radix2Fft(std::uint32_t size)
        : size_(clamp_fft_size(size)), real_(size_), imag_(size_), bit_reverse_(size_), twiddle_real_(size_ / 2), twiddle_imag_(size_ / 2)
    {
        const std::uint32_t bits = static_cast<std::uint32_t>(std::countr_zero(size_));
        for (std::uint32_t index = 0; index < size_; ++index) {
            std::uint32_t value = index;
            std::uint32_t reversed = 0;
            for (std::uint32_t bit = 0; bit < bits; ++bit) {
                reversed = (reversed << 1U) | (value & 1U);
                value >>= 1U;
            }
            bit_reverse_[index] = reversed;
        }
        const float pi = std::numbers::pi_v<float>;
        for (std::uint32_t index = 0; index < size_ / 2; ++index) {
            const float angle = -2.0F * pi * static_cast<float>(index) / static_cast<float>(size_);
            twiddle_real_[index] = std::cos(angle);
            twiddle_imag_[index] = std::sin(angle);
        }
    }

    std::uint32_t size() const { return size_; }
    const std::vector<float>& real() const { return real_; }
    const std::vector<float>& imag() const { return imag_; }

    void transform(const std::vector<float>& input_real, const std::vector<float>& input_imag)
    {
        for (std::uint32_t index = 0; index < size_; ++index) {
            const auto destination = bit_reverse_[index];
            real_[destination] = input_real[index];
            imag_[destination] = input_imag[index];
        }

        for (std::uint32_t width = 2; width <= size_; width <<= 1U) {
            const std::uint32_t half = width >> 1U;
            const std::uint32_t twiddle_step = size_ / width;
            for (std::uint32_t start = 0; start < size_; start += width) {
                #pragma loop(ivdep)
                for (std::uint32_t offset = 0; offset < half; ++offset) {
                    const auto twiddle = offset * twiddle_step;
                    const float wr = twiddle_real_[twiddle];
                    const float wi = twiddle_imag_[twiddle];
                    const auto upper = start + offset;
                    const auto lower = upper + half;
                    const float lr = real_[lower];
                    const float li = imag_[lower];
                    const float tr = wr * lr - wi * li;
                    const float ti = wr * li + wi * lr;
                    const float ur = real_[upper];
                    const float ui = imag_[upper];
                    real_[upper] = ur + tr;
                    imag_[upper] = ui + ti;
                    real_[lower] = ur - tr;
                    imag_[lower] = ui - ti;
                }
            }
        }
    }

private:
    std::uint32_t size_;
    std::vector<float> real_;
    std::vector<float> imag_;
    std::vector<std::uint32_t> bit_reverse_;
    std::vector<float> twiddle_real_;
    std::vector<float> twiddle_imag_;
};

struct SpectrumResult {
    const std::int16_t* iq = nullptr;
    bool rail = false;
    const float* power = nullptr;
    const std::uint8_t* current = nullptr;
    const std::uint8_t* peaks = nullptr;
    std::uint32_t size = 0;
    double fft_milliseconds = 0.0;
};

class SpectrumProcessor {
public:
    explicit SpectrumProcessor(const NativeEngineConfig& config)
    {
        configure(config);
    }

    void configure(const NativeEngineConfig& input)
    {
        config_ = input;
        config_.fft_size = clamp_fft_size(config_.fft_size);
        config_.sample_rate = std::max<std::uint32_t>(1, config_.sample_rate);
        config_.waterfall_lines_per_second = std::max<std::uint32_t>(1, config_.waterfall_lines_per_second);
        fft_ = std::make_unique<Radix2Fft>(config_.fft_size);
        window_ = create_window(config_.fft_size, config_.window);
        window_sum_ = 0.0F;
        for (const float value : window_) window_sum_ += value;
        window_sum_ = std::max(1.0F, window_sum_);
        history_i_.assign(config_.fft_size, 0);
        history_q_.assign(config_.fft_size, 0);
        input_real_.assign(config_.fft_size, 0.0F);
        input_imag_.assign(config_.fft_size, 0.0F);
        normalized_.assign(config_.fft_size, 0.0F);
        peaks_.assign(config_.fft_size, 0.0F);
        dbfs_.assign(config_.fft_size, config_.min_db);
        power_.resize(config_.measure ? config_.fft_size : 0);
        iq_.resize(config_.snapshot_iq ? config_.fft_size * 2U : 0);
        rail_ = false;
        current_bytes_.assign(config_.fft_size, 0);
        peak_bytes_.assign(config_.fft_size, 0);
        history_write_ = 0;
        history_count_ = 0;
        next_frame_end_ = 0;
    }

    void reset_sequence()
    {
        std::fill(history_i_.begin(), history_i_.end(), 0);
        std::fill(history_q_.begin(), history_q_.end(), 0);
        std::fill(normalized_.begin(), normalized_.end(), 0.0F);
        std::fill(peaks_.begin(), peaks_.end(), 0.0F);
        std::fill(dbfs_.begin(), dbfs_.end(), config_.min_db);
        history_write_ = 0;
        history_count_ = 0;
        next_frame_end_ = 0;
    }

    bool push(std::int16_t i, std::int16_t q, std::uint64_t end_sample, SpectrumResult& result)
    {
        history_i_[history_write_] = i;
        if (config_.emi && (i >= 32752 || i <= -32752 || q >= 32752 || q <= -32752)) rail_ = true;
        history_q_[history_write_] = q;
        history_write_ = (history_write_ + 1U) % config_.fft_size;
        history_count_ = std::min<std::uint32_t>(config_.fft_size, history_count_ + 1U);
        if (history_count_ < config_.fft_size) return false;

        const std::uint64_t hop = std::max<std::uint64_t>(1, config_.sample_rate / config_.waterfall_lines_per_second);
        if (next_frame_end_ == 0) {
            next_frame_end_ = ((end_sample + hop - 1U) / hop) * hop;
            if (next_frame_end_ < end_sample) next_frame_end_ += hop;
        }
        if (end_sample < next_frame_end_) return false;
        next_frame_end_ += hop;
        result = render();
        return true;
    }

    SpectrumResult render()
    {
        const auto started_at = std::chrono::steady_clock::now();
        const auto fft_size = config_.fft_size;
        float mean_i = 0.0F;
        float mean_q = 0.0F;
        if (config_.dc_remove) {
            for (std::uint32_t index = 0; index < fft_size; ++index) {
                const auto source = (history_write_ + index) % fft_size;
                mean_i += static_cast<float>(history_i_[source]) * kInt16Scale;
                mean_q += static_cast<float>(history_q_[source]) * kInt16Scale;
            }
            mean_i /= static_cast<float>(fft_size);
            mean_q /= static_cast<float>(fft_size);
        }

        for (std::uint32_t index = 0; index < fft_size; ++index) {
            const auto source = (history_write_ + index) % fft_size;
            input_real_[index] = (static_cast<float>(history_i_[source]) * kInt16Scale - mean_i) * window_[index];
            if (config_.snapshot_iq) {
                iq_[2 * index] = history_i_[source];
                iq_[2 * index + 1] = history_q_[source];
            }
            input_imag_[index] = (static_cast<float>(history_q_[source]) * kInt16Scale - mean_q) * window_[index];
        }
        fft_->transform(input_real_, input_imag_);

        const float range = std::max(1.0e-6F, config_.max_db - config_.min_db);
        const float smoothing = std::clamp(config_.smoothing, 0.0F, 0.999F);
        const auto shift_bins = static_cast<std::int32_t>(std::lround(
            (static_cast<double>(config_.frequency_shift_hz) / static_cast<double>(config_.sample_rate)) * fft_size));
        const auto& real = fft_->real();
        const auto& imag = fft_->imag();
        for (std::uint32_t bin = 0; bin < fft_size; ++bin) {
            const std::int32_t shifted = static_cast<std::int32_t>(bin) + static_cast<std::int32_t>(fft_size / 2U) - shift_bins;
            const auto fft_index = static_cast<std::uint32_t>((shifted % static_cast<std::int32_t>(fft_size) + static_cast<std::int32_t>(fft_size)) % static_cast<std::int32_t>(fft_size));
            const float magnitude = std::sqrt(real[fft_index] * real[fft_index] + imag[fft_index] * imag[fft_index]) / window_sum_;
            if (config_.measure) power_[bin] = magnitude * magnitude;
            const float raw = clamp01((std::clamp(20.0F * safe_log10(magnitude), config_.min_db, config_.max_db) - config_.min_db) / range);
            const float smoothed = normalized_[bin] * smoothing + raw * (1.0F - smoothing);
            normalized_[bin] = smoothed;
            dbfs_[bin] = config_.min_db + smoothed * range;
            peaks_[bin] = std::max(smoothed, peaks_[bin] - config_.peak_decay_per_frame);
        }

        if (config_.dc_remove && shift_bins != 0) {
            const auto hardware_lo_bin = static_cast<std::int32_t>(fft_size / 2U) + shift_bins;
            const float bin_width = std::max(1.0F, static_cast<float>(config_.sample_rate) / static_cast<float>(fft_size));
            const auto radius = std::max(1, static_cast<int>(std::ceil(2000.0F / bin_width)));
            const auto left = std::max(0, hardware_lo_bin - radius - 1);
            const auto right = std::min(static_cast<std::int32_t>(fft_size - 1U), hardware_lo_bin + radius + 1);
            const auto span = std::max(1, right - left);
            const float left_db = dbfs_[static_cast<std::size_t>(left)];
            const float right_db = dbfs_[static_cast<std::size_t>(right)];
            for (auto bin = left + 1; bin < right; ++bin) {
                const float mix = static_cast<float>(bin - left) / static_cast<float>(span);
                const float corrected_db = left_db + (right_db - left_db) * mix;
                const float corrected = clamp01((corrected_db - config_.min_db) / range);
                dbfs_[static_cast<std::size_t>(bin)] = corrected_db;
                normalized_[static_cast<std::size_t>(bin)] = corrected;
                peaks_[static_cast<std::size_t>(bin)] = corrected;
            }
        }

        for (std::uint32_t index = 0; index < fft_size; ++index) {
            current_bytes_[index] = static_cast<std::uint8_t>(std::lround(clamp01(normalized_[index]) * 255.0F));
            peak_bytes_[index] = static_cast<std::uint8_t>(std::lround(clamp01(peaks_[index]) * 255.0F));
        }
        SpectrumResult result;
        result.power = config_.measure ? power_.data() : nullptr;
        result.iq = config_.snapshot_iq ? iq_.data() : nullptr;
        result.rail = rail_;
        rail_ = false;
        result.current = current_bytes_.data();
        result.peaks = peak_bytes_.data();
        result.size = fft_size;
        result.fft_milliseconds = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - started_at).count();
        return result;
    }

private:
    NativeEngineConfig config_{};
    std::unique_ptr<Radix2Fft> fft_;
    std::vector<float> window_;
    float window_sum_ = 1.0F;
    std::vector<std::int16_t> history_i_;
    std::vector<std::int16_t> history_q_;
    std::vector<float> input_real_;
    std::vector<float> input_imag_;
    std::vector<float> normalized_;
    std::vector<float> peaks_;
    std::vector<float> dbfs_;
    std::vector<float> power_;
    std::vector<std::int16_t> iq_;
    bool rail_ = false;
    std::vector<std::uint8_t> current_bytes_;
    std::vector<std::uint8_t> peak_bytes_;
    std::uint32_t history_write_ = 0;
    std::uint32_t history_count_ = 0;
    std::uint64_t next_frame_end_ = 0;
};

class AudioIqChannelizer {
public:
    explicit AudioIqChannelizer(const NativeEngineConfig& config)
    {
        configure(config);
    }

    void configure(const NativeEngineConfig& input)
    {
        config_ = input;
        config_.sample_rate = std::max<std::uint32_t>(1, config_.sample_rate);
        output_sample_rate_ = channelizer_output_rate(config_);
        output_block_samples_ = std::max<std::uint32_t>(256, output_sample_rate_ / 50U);
        output_.clear();
        output_.reserve(static_cast<std::size_t>(output_block_samples_) * 2U);
        update_oscillator();
        reset();
    }

    void reset()
    {
        phase_i_ = 1.0F;
        phase_q_ = 0.0F;
        previous_i_ = 0.0F;
        previous_q_ = 0.0F;
        filtered_i_ = 0.0F;
        filtered_q_ = 0.0F;
        sum_i_ = 0.0F;
        sum_q_ = 0.0F;
        sum_count_ = 0;
        resample_phase_ = 0;
        output_.clear();
    }

    template <typename Emit>
    void push(std::int16_t i16, std::int16_t q16, std::uint64_t end_sample, Emit&& emit)
    {
        float i = static_cast<float>(i16) * kInt16Scale;
        float q = static_cast<float>(q16) * kInt16Scale;
        if (config_.dc_remove) {
            const float pole = dc_pole_;
            const float filtered_i = i - previous_i_ + pole * filtered_i_;
            const float filtered_q = q - previous_q_ + pole * filtered_q_;
            previous_i_ = i;
            previous_q_ = q;
            filtered_i_ = filtered_i;
            filtered_q_ = filtered_q;
            i = filtered_i;
            q = filtered_q;
        }

        const float mixed_i = i * phase_i_ + q * phase_q_;
        const float mixed_q = q * phase_i_ - i * phase_q_;
        i = mixed_i;
        q = mixed_q;
        const float next_i = phase_i_ * phase_step_i_ - phase_q_ * phase_step_q_;
        phase_q_ = phase_q_ * phase_step_i_ + phase_i_ * phase_step_q_;
        phase_i_ = next_i;
        if ((++oscillator_renormalize_ & 4095U) == 0U) {
            const float magnitude = std::sqrt(phase_i_ * phase_i_ + phase_q_ * phase_q_);
            if (magnitude > 1.0e-6F) {
                phase_i_ /= magnitude;
                phase_q_ /= magnitude;
            }
        }

        sum_i_ += i;
        sum_q_ += q;
        ++sum_count_;
        resample_phase_ += output_sample_rate_;
        if (resample_phase_ < config_.sample_rate) return;
        resample_phase_ -= config_.sample_rate;
        output_.push_back(float_to_i16(sum_i_ / static_cast<float>(sum_count_)));
        output_.push_back(float_to_i16(sum_q_ / static_cast<float>(sum_count_)));
        sum_i_ = 0.0F;
        sum_q_ = 0.0F;
        sum_count_ = 0;

        if (output_.size() / 2U >= output_block_samples_) {
            emit(output_.data(), static_cast<std::uint32_t>(output_.size() / 2U), output_sample_rate_, end_sample);
            output_.clear();
        }
    }

private:
    static std::int16_t float_to_i16(float value)
    {
        return static_cast<std::int16_t>(std::lround(std::clamp(value, -1.0F, 0.999969F) * 32768.0F));
    }

    void update_oscillator()
    {
        const float offset_hz = static_cast<float>(config_.demodulation_offset_hz - config_.frequency_shift_hz);
        // Matches the browser's former complex mixer: I' = I*cos + Q*sin,
        // Q' = Q*cos - I*sin for the configured relative-tuning offset.
        const float phase_step = 2.0F * std::numbers::pi_v<float> * offset_hz / static_cast<float>(config_.sample_rate);
        phase_step_i_ = std::cos(phase_step);
        phase_step_q_ = std::sin(phase_step);
        dc_pole_ = std::exp((-2.0F * std::numbers::pi_v<float> * 10.0F) / static_cast<float>(config_.sample_rate));
    }

    NativeEngineConfig config_{};
    std::uint32_t output_sample_rate_ = 48'000;
    std::uint32_t output_block_samples_ = 960;
    std::uint32_t resample_phase_ = 0;
    std::uint32_t sum_count_ = 0;
    std::uint32_t oscillator_renormalize_ = 0;
    float phase_i_ = 1.0F;
    float phase_q_ = 0.0F;
    float phase_step_i_ = 1.0F;
    float phase_step_q_ = 0.0F;
    float dc_pole_ = 0.0F;
    float previous_i_ = 0.0F;
    float previous_q_ = 0.0F;
    float filtered_i_ = 0.0F;
    float filtered_q_ = 0.0F;
    float sum_i_ = 0.0F;
    float sum_q_ = 0.0F;
    std::vector<std::int16_t> output_;
};

struct CaptureSlot {
    std::array<std::int16_t, kCaptureSlotSamples> i{};
    std::array<std::int16_t, kCaptureSlotSamples> q{};
    std::uint64_t first_sample = 0;
    std::uint32_t count = 0;
};

struct OutputSlot {
    std::vector<std::uint8_t> bytes = std::vector<std::uint8_t>(sizeof(NativeFrameHeader) + sizeof(SpectrumFramePrefix) + 65536U * 6U);
    std::size_t size = 0;
};

} // namespace

struct NativeDspEngine::Impl {
    explicit Impl(const NativeEngineConfig& input, NativeFrameSink frame_sink, void* frame_sink_context)
        : config(input), sink(frame_sink), sink_context(frame_sink_context)
    {
        config.fft_size = clamp_fft_size(config.fft_size);
        if (config.emi) for (auto& slot : output_slots) slot.bytes.resize(kMaximumFrameBytes);
    }

    NativeEngineConfig config{};
    NativeFrameSink sink = nullptr;
    void* sink_context = nullptr;
    std::mutex config_mutex;
    std::atomic<std::uint64_t> config_generation{1};

    std::array<CaptureSlot, kCaptureSlots> capture_slots{};
    std::atomic<std::uint64_t> capture_head{0};
    std::atomic<std::uint64_t> capture_tail{0};
    std::atomic<std::uint64_t> source_sample_cursor{0};
    std::mutex capture_wait_mutex;
    std::condition_variable capture_wait;

    std::array<OutputSlot, kOutputSlots> output_slots{};
    std::atomic<std::uint64_t> output_head{0};
    std::atomic<std::uint64_t> output_tail{0};
    std::mutex output_wait_mutex;
    std::condition_variable output_wait;

    std::atomic<bool> running{false};
    std::thread dsp_thread;
    std::thread output_thread;

    std::atomic<std::uint64_t> captured_samples{0};
    std::atomic<std::uint64_t> dropped_capture_samples{0};
    std::atomic<std::uint64_t> emitted_spectrum_frames{0};
    std::atomic<std::uint64_t> dropped_display_frames{0};
    std::atomic<std::uint64_t> emitted_audio_frames{0};
    std::atomic<std::uint64_t> dropped_audio_frames{0};
    std::atomic<std::uint64_t> fft_nanoseconds{0};
    std::atomic<std::uint64_t> fft_frames{0};

    bool emit_spectrum(const SpectrumResult& result, std::uint64_t end_sample, std::uint32_t sample_rate,
                       std::uint32_t gap_rows_before, std::uint32_t dropped_capture)
    {
        SpectrumFramePrefix prefix;
        prefix.fft_size = result.size;
        prefix.gap_rows_before = gap_rows_before;
        prefix.dropped_capture_samples = dropped_capture;
        prefix.dropped_display_frames = static_cast<std::uint32_t>(std::min<std::uint64_t>(dropped_display_frames.load(std::memory_order_relaxed), std::numeric_limits<std::uint32_t>::max()));
        const std::size_t payload_size = sizeof(prefix) + result.size * (result.iq ? 10U : result.power ? 6U : 2U);
        const auto head = output_head.load(std::memory_order_relaxed);
        const auto tail = output_tail.load(std::memory_order_acquire);
        if (head - tail >= kOutputSlots) {
            dropped_display_frames.fetch_add(1, std::memory_order_relaxed);
            return false;
        }
        auto& slot = output_slots[head & kOutputSlotMask];
        NativeFrameHeader header;
        header.type = NativeFrameType::Spectrum;
        if (sizeof(header) + payload_size > slot.bytes.size()) return false;
        header.flags = (result.rail ? 1U : 0U) | (result.iq ? 2U : 0U);
        header.payload_bytes = static_cast<std::uint32_t>(payload_size);
        header.end_sample = end_sample;
        header.sample_rate = sample_rate;
        std::memcpy(slot.bytes.data(), &header, sizeof(header));
        auto* payload = slot.bytes.data() + sizeof(header);
        std::memcpy(payload, &prefix, sizeof(prefix));
        std::memcpy(payload + sizeof(prefix), result.current, result.size);
        std::memcpy(payload + sizeof(prefix) + result.size, result.peaks, result.size);
        if (result.power) std::memcpy(payload + sizeof(prefix) + result.size * 2U, result.power, result.size * sizeof(float));
        if (result.iq) std::memcpy(payload + sizeof(prefix) + result.size * 6U, result.iq, result.size * 4U);
        slot.size = sizeof(header) + payload_size;
        output_head.store(head + 1, std::memory_order_release);
        output_wait.notify_one();
        emitted_spectrum_frames.fetch_add(1, std::memory_order_relaxed);
        return true;
    }

    bool emit_audio(const std::int16_t* iq, std::uint32_t complex_samples, std::uint32_t sample_rate, std::uint64_t end_sample)
    {
        const std::size_t iq_bytes = static_cast<std::size_t>(complex_samples) * 2U * sizeof(std::int16_t);
        const std::size_t payload_size = sizeof(AudioIqFramePrefix) + iq_bytes;
        if (payload_size + sizeof(NativeFrameHeader) > kMaximumFrameBytes) {
            dropped_audio_frames.fetch_add(1, std::memory_order_relaxed);
            return false;
        }
        const auto head = output_head.load(std::memory_order_relaxed);
        const auto tail = output_tail.load(std::memory_order_acquire);
        if (head - tail >= kOutputSlots) {
            dropped_audio_frames.fetch_add(1, std::memory_order_relaxed);
            return false;
        }
        auto& slot = output_slots[head & kOutputSlotMask];
        AudioIqFramePrefix prefix;
        prefix.complex_samples = complex_samples;
        prefix.sample_rate = sample_rate;
        NativeFrameHeader header;
        header.type = NativeFrameType::AudioIq;
        header.payload_bytes = static_cast<std::uint32_t>(payload_size);
        header.end_sample = end_sample;
        header.sample_rate = sample_rate;
        std::memcpy(slot.bytes.data(), &header, sizeof(header));
        auto* payload = slot.bytes.data() + sizeof(header);
        std::memcpy(payload, &prefix, sizeof(prefix));
        std::memcpy(payload + sizeof(prefix), iq, iq_bytes);
        slot.size = sizeof(header) + payload_size;
        output_head.store(head + 1, std::memory_order_release);
        output_wait.notify_one();
        emitted_audio_frames.fetch_add(1, std::memory_order_relaxed);
        return true;
    }

    void dsp_loop()
    {
        NativeEngineConfig active_config;
        {
            std::scoped_lock lock(config_mutex);
            active_config = config;
        }
        std::uint64_t active_generation = config_generation.load(std::memory_order_acquire);
        SpectrumProcessor spectrum(active_config);
        AudioIqChannelizer audio(active_config);
        std::uint64_t expected_sample = 0;
        bool have_sequence = false;
        std::uint32_t pending_gap_rows = 0;
        std::uint64_t last_capture_drop_count = 0;

        while (running.load(std::memory_order_acquire) || capture_tail.load(std::memory_order_acquire) != capture_head.load(std::memory_order_acquire)) {
            const auto generation = config_generation.load(std::memory_order_acquire);
            if (generation != active_generation) {
                {
                    std::scoped_lock lock(config_mutex);
                    active_config = config;
                }
                spectrum.configure(active_config);
                audio.configure(active_config);
                have_sequence = false;
                pending_gap_rows = 0;
                active_generation = generation;
            }

            const auto tail = capture_tail.load(std::memory_order_relaxed);
            const auto head = capture_head.load(std::memory_order_acquire);
            if (tail == head) {
                std::unique_lock lock(capture_wait_mutex);
                capture_wait.wait_for(lock, std::chrono::milliseconds(4));
                continue;
            }

            const auto& slot = capture_slots[tail & kCaptureSlotMask];
            if (!have_sequence || slot.first_sample != expected_sample) {
                if (have_sequence && slot.first_sample > expected_sample) {
                    const auto missing = slot.first_sample - expected_sample;
                    const auto hop = std::max<std::uint64_t>(1, active_config.sample_rate / std::max<std::uint32_t>(1, active_config.waterfall_lines_per_second));
                    pending_gap_rows += static_cast<std::uint32_t>(std::min<std::uint64_t>((missing + hop - 1U) / hop, std::numeric_limits<std::uint32_t>::max()));
                }
                spectrum.reset_sequence();
                audio.reset();
                expected_sample = slot.first_sample;
                have_sequence = true;
            }

            SpectrumResult result;
            for (std::uint32_t index = 0; index < slot.count; ++index) {
                const auto end_sample = slot.first_sample + static_cast<std::uint64_t>(index) + 1U;
                if (!active_config.emi) audio.push(slot.i[index], slot.q[index], end_sample, [this](const std::int16_t* iq, std::uint32_t complex_samples, std::uint32_t sample_rate, std::uint64_t audio_end_sample) {
                    emit_audio(iq, complex_samples, sample_rate, audio_end_sample);
                });
                if (spectrum.push(slot.i[index], slot.q[index], end_sample, result)) {
                    const auto capture_drop_count = dropped_capture_samples.load(std::memory_order_relaxed);
                    const auto new_capture_drops = capture_drop_count - last_capture_drop_count;
                    last_capture_drop_count = capture_drop_count;
                    const bool emitted = emit_spectrum(result, end_sample, active_config.sample_rate, pending_gap_rows,
                                                       static_cast<std::uint32_t>(std::min<std::uint64_t>(new_capture_drops, std::numeric_limits<std::uint32_t>::max())));
                    const auto fft_nanos = static_cast<std::uint64_t>(result.fft_milliseconds * 1'000'000.0);
                    fft_nanoseconds.fetch_add(fft_nanos, std::memory_order_relaxed);
                    fft_frames.fetch_add(1, std::memory_order_relaxed);
                    if (emitted) pending_gap_rows = 0;
                    else ++pending_gap_rows;
                }
            }
            expected_sample = slot.first_sample + slot.count;
            capture_tail.store(tail + 1, std::memory_order_release);
        }
    }

    void output_loop()
    {
        while (running.load(std::memory_order_acquire) || output_tail.load(std::memory_order_acquire) != output_head.load(std::memory_order_acquire)) {
            const auto tail = output_tail.load(std::memory_order_relaxed);
            const auto head = output_head.load(std::memory_order_acquire);
            if (tail == head) {
                std::unique_lock lock(output_wait_mutex);
                output_wait.wait_for(lock, std::chrono::milliseconds(4));
                continue;
            }
            const auto& slot = output_slots[tail & kOutputSlotMask];
            if (!sink || !sink(slot.bytes.data(), slot.size, sink_context)) {
                running.store(false, std::memory_order_release);
            }
            output_tail.store(tail + 1, std::memory_order_release);
        }
    }
};

NativeDspEngine::NativeDspEngine(const NativeEngineConfig& config, NativeFrameSink sink, void* sink_context)
    : impl_(std::make_unique<Impl>(config, sink, sink_context))
{
}

NativeDspEngine::~NativeDspEngine()
{
    stop();
}

void NativeDspEngine::start()
{
    bool expected = false;
    if (!impl_->running.compare_exchange_strong(expected, true, std::memory_order_acq_rel)) return;
    impl_->dsp_thread = std::thread([this] { impl_->dsp_loop(); });
    impl_->output_thread = std::thread([this] { impl_->output_loop(); });
}

void NativeDspEngine::stop()
{
    if (!impl_) return;
    const bool was_running = impl_->running.exchange(false, std::memory_order_acq_rel);
    if (!was_running && !impl_->dsp_thread.joinable() && !impl_->output_thread.joinable()) return;
    impl_->capture_wait.notify_all();
    impl_->output_wait.notify_all();
    if (impl_->dsp_thread.joinable()) impl_->dsp_thread.join();
    if (impl_->output_thread.joinable()) impl_->output_thread.join();
}

void NativeDspEngine::advance_iq_gap(std::uint64_t samples) noexcept
{
    impl_->source_sample_cursor.fetch_add(samples, std::memory_order_relaxed);
    impl_->dropped_capture_samples.fetch_add(samples, std::memory_order_relaxed);
}

void NativeDspEngine::push_iq(const short* xi, const short* xq, std::uint32_t count) noexcept
{
    if (!impl_ || !impl_->running.load(std::memory_order_relaxed) || !xi || !xq || count == 0) return;
    const auto first_sample = impl_->source_sample_cursor.fetch_add(count, std::memory_order_relaxed);
    std::uint32_t copied = 0;
    while (copied < count) {
        const auto part = std::min<std::uint32_t>(kCaptureSlotSamples, count - copied);
        const auto head = impl_->capture_head.load(std::memory_order_relaxed);
        const auto tail = impl_->capture_tail.load(std::memory_order_acquire);
        if (head - tail >= kCaptureSlots) {
            impl_->dropped_capture_samples.fetch_add(count - copied, std::memory_order_relaxed);
            break;
        }
        auto& slot = impl_->capture_slots[head & kCaptureSlotMask];
        std::memcpy(slot.i.data(), xi + copied, static_cast<std::size_t>(part) * sizeof(std::int16_t));
        std::memcpy(slot.q.data(), xq + copied, static_cast<std::size_t>(part) * sizeof(std::int16_t));
        slot.first_sample = first_sample + copied;
        slot.count = part;
        impl_->capture_head.store(head + 1, std::memory_order_release);
        impl_->captured_samples.fetch_add(part, std::memory_order_relaxed);
        copied += part;
        impl_->capture_wait.notify_one();
    }
}

void NativeDspEngine::update_config(const NativeEngineConfig& input)
{
    NativeEngineConfig next = input;
    next.fft_size = clamp_fft_size(next.fft_size);
    next.sample_rate = std::max<std::uint32_t>(1, next.sample_rate);
    next.waterfall_lines_per_second = std::max<std::uint32_t>(1, next.waterfall_lines_per_second);
    if (next.max_db <= next.min_db) next.max_db = next.min_db + 1.0F;
    {
        std::scoped_lock lock(impl_->config_mutex);
        impl_->config = next;
    }
    impl_->config_generation.fetch_add(1, std::memory_order_release);
    impl_->capture_wait.notify_one();
}

NativeEngineStats NativeDspEngine::stats() const
{
    NativeEngineStats snapshot;
    snapshot.captured_samples = impl_->captured_samples.load(std::memory_order_relaxed);
    snapshot.dropped_capture_samples = impl_->dropped_capture_samples.load(std::memory_order_relaxed);
    snapshot.emitted_spectrum_frames = impl_->emitted_spectrum_frames.load(std::memory_order_relaxed);
    snapshot.dropped_display_frames = impl_->dropped_display_frames.load(std::memory_order_relaxed);
    snapshot.emitted_audio_frames = impl_->emitted_audio_frames.load(std::memory_order_relaxed);
    snapshot.dropped_audio_frames = impl_->dropped_audio_frames.load(std::memory_order_relaxed);
    const auto frames = impl_->fft_frames.load(std::memory_order_relaxed);
    if (frames != 0) {
        snapshot.average_fft_milliseconds = static_cast<double>(impl_->fft_nanoseconds.load(std::memory_order_relaxed)) /
            static_cast<double>(frames) / 1'000'000.0;
    }
    return snapshot;
}

WindowKind parse_window_kind(std::string_view value, WindowKind fallback)
{
    if (value == "hann") return WindowKind::Hann;
    if (value == "hamming") return WindowKind::Hamming;
    if (value == "blackman") return WindowKind::Blackman;
    if (value == "blackmanHarris") return WindowKind::BlackmanHarris;
    if (value == "nuttall") return WindowKind::Nuttall;
    if (value == "flatTop") return WindowKind::FlatTop;
    if (value == "bartlett") return WindowKind::Bartlett;
    if (value == "kaiser") return WindowKind::Kaiser;
    if (value == "tukey") return WindowKind::Tukey;
    if (value == "gaussian") return WindowKind::Gaussian;
    if (value == "cosine") return WindowKind::Cosine;
    if (value == "lanczos") return WindowKind::Lanczos;
    if (value == "welch") return WindowKind::Welch;
    if (value == "rectangular") return WindowKind::Rectangular;
    return fallback;
}

DemodulationKind parse_demodulation_kind(std::string_view value, DemodulationKind fallback)
{
    if (value == "am") return DemodulationKind::Am;
    if (value == "nfm") return DemodulationKind::Nfm;
    if (value == "wfm") return DemodulationKind::Wfm;
    if (value == "lsb") return DemodulationKind::Lsb;
    if (value == "usb") return DemodulationKind::Usb;
    if (value == "cw") return DemodulationKind::Cw;
    return fallback;
}

NativeBenchmarkResult benchmark_native_spectrum(std::uint32_t fft_size, std::uint32_t frames)
{
    NativeEngineConfig config;
    config.fft_size = clamp_fft_size(fft_size);
    config.sample_rate = 2'000'000;
    config.frequency_shift_hz = 11'000;
    SpectrumProcessor processor(config);
    SpectrumResult result;
    // Prime the history once.  The timed section deliberately mirrors the
    // browser benchmark: it starts with a complete IQ window and measures the
    // actual window/DC/FFT/normalise/peak pipeline, not synthetic-signal math
    // or an artificial 40,000-sample ingest loop.
    for (std::uint32_t sample = 0; sample < config.fft_size; ++sample) {
        const float phase = 2.0F * std::numbers::pi_v<float> * 97.0F * static_cast<float>(sample) / 2048.0F;
        const auto i = static_cast<std::int16_t>(std::lround(std::cos(phase) * 20'000.0F));
        const auto q = static_cast<std::int16_t>(std::lround(std::sin(phase) * 20'000.0F));
        processor.push(i, q, sample + 1U, result);
    }
    for (std::uint32_t warmup = 0; warmup < 5; ++warmup) processor.render();

    const auto started_at = std::chrono::steady_clock::now();
    for (std::uint32_t frame = 0; frame < frames; ++frame) processor.render();
    const double elapsed_ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - started_at).count();
    NativeBenchmarkResult benchmark;
    benchmark.fft_size = config.fft_size;
    benchmark.frames = frames;
    benchmark.milliseconds_per_frame = frames == 0 ? 0.0 : elapsed_ms / static_cast<double>(frames);
    benchmark.frames_per_second = benchmark.milliseconds_per_frame == 0.0 ? 0.0 : 1000.0 / benchmark.milliseconds_per_frame;
    return benchmark;
}

} // namespace rsp1native
