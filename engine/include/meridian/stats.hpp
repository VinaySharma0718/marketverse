// Latency statistics + process memory measurement (portable Windows/Linux).
#pragma once
#include <algorithm>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <vector>
#if defined(_WIN32)
#define NOMINMAX
#include <windows.h>
#include <psapi.h>
#else
#include <sys/resource.h>
#endif

namespace meridian {

inline std::int64_t nowNs() {
  return std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

struct LatencySummary { double avg = 0; std::int64_t p50 = 0, p95 = 0, p99 = 0, p999 = 0, max = 0, min = 0; };

// Percentiles by sorting a copy (fine for a few million samples; exact, not approximate).
inline LatencySummary summarize(std::vector<std::int64_t> v) {
  LatencySummary s;
  if (v.empty()) return s;
  std::sort(v.begin(), v.end());
  auto pct = [&](double p) { std::size_t i = static_cast<std::size_t>(p * (v.size() - 1)); return v[i]; };
  long double sum = 0; for (auto x : v) sum += x;
  s.avg = static_cast<double>(sum / v.size());
  s.min = v.front(); s.p50 = pct(0.50); s.p95 = pct(0.95); s.p99 = pct(0.99); s.p999 = pct(0.999); s.max = v.back();
  return s;
}

// Peak resident memory of this process, in bytes.
inline std::uint64_t peakMemoryBytes() {
#if defined(_WIN32)
  PROCESS_MEMORY_COUNTERS pmc{};
  if (GetProcessMemoryInfo(GetCurrentProcess(), &pmc, sizeof(pmc))) return static_cast<std::uint64_t>(pmc.PeakWorkingSetSize);
  return 0;
#else
  rusage ru{};
  getrusage(RUSAGE_SELF, &ru);
#if defined(__APPLE__)
  return static_cast<std::uint64_t>(ru.ru_maxrss);          // bytes on macOS
#else
  return static_cast<std::uint64_t>(ru.ru_maxrss) * 1024;   // kilobytes on Linux
#endif
#endif
}

// Current resident memory (working set) of this process, in bytes.
inline std::uint64_t currentMemoryBytes() {
#if defined(_WIN32)
  PROCESS_MEMORY_COUNTERS pmc{};
  if (GetProcessMemoryInfo(GetCurrentProcess(), &pmc, sizeof(pmc))) return static_cast<std::uint64_t>(pmc.WorkingSetSize);
  return 0;
#else
  long pages = 0, rss = 0;
  if (FILE* f = std::fopen("/proc/self/statm", "r")) { if (std::fscanf(f, "%ld %ld", &pages, &rss) != 2) rss = 0; std::fclose(f); }
  return static_cast<std::uint64_t>(rss) * 4096;
#endif
}

// CPU time used by this process (user + system), in milliseconds.
inline double cpuTimeMs() {
#if defined(_WIN32)
  FILETIME c, e, k, u;
  if (!GetProcessTimes(GetCurrentProcess(), &c, &e, &k, &u)) return 0;
  auto ms = [](FILETIME f) { ULARGE_INTEGER x; x.LowPart = f.dwLowDateTime; x.HighPart = f.dwHighDateTime; return x.QuadPart / 10000.0; };
  return ms(k) + ms(u);
#else
  rusage ru{};
  getrusage(RUSAGE_SELF, &ru);
  return ru.ru_utime.tv_sec * 1000.0 + ru.ru_utime.tv_usec / 1000.0 + ru.ru_stime.tv_sec * 1000.0 + ru.ru_stime.tv_usec / 1000.0;
#endif
}

}  // namespace meridian
