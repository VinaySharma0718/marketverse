// meridian — command-line front end for the matching engine.
//
//   meridian bench --impl ladder|pooled_map|map_list|all --orders 100000 --seed 42 [--producers 4] [--repeat 5] [--profile balanced|deep|aggressive]
//       Runs a deterministic synthetic workload and prints one JSON line per implementation.
//       --producers N > 0 runs N producer threads feeding the engine thread through SequencedQueue
//       (measures end-to-end latency including queueing). 0 = engine called directly.
//
//   meridian mm --price 180 --vol 0.02 --regime all     (market-making lab, see runMarketMaking)
//
//   meridian serve --impl ladder --ref 10000 --band 5000
//       Line protocol on stdin/stdout, one book per process (used by the Node.js backend):
//         NEW <id> <owner> <B|S> <L|M> <price> <qty>
//         CXL <id>
//         MOD <id> <price> <qty>
//         BOOK <levels>
//         PING
//       Replies: zero or more "T <buyId> <sellId> <price> <qty> <aggressor B|S>" and "X <id>" (STP cancel) lines,
//       then exactly one "OK <id> <filled> <remaining> <rested>" or "REJ <id> <REASON>" line.
//       BOOK replies with "B <price> <qty>" / "A <price> <qty>" lines and a final "END".
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <sstream>
#include <string>
#include <thread>
#include <vector>
#include "meridian/engine.hpp"
#include "meridian/mm.hpp"
#include "meridian/stats.hpp"
#include "meridian/workload.hpp"

using namespace meridian;

namespace {

// ── `meridian mm`: market-making laboratory (see include/meridian/mm.hpp) ──
//   meridian mm --price 180 --vol 0.02 --sessions 40 --steps 2000 --regime all|calm|trending|volatile|crash|switching
//              [--gamma 0.0001] [--k 0.1] [--lambda 0.3] [--seed 7] [--path-regime switching]
// Prints ONE JSON object: per (regime, strategy) statistics across sessions + one sample path per strategy.
int runMarketMaking(int argc, char** argv, std::string (*argf)(int, char**, const char*, const char*)) {
  mm::Params p;
  p.price = std::atof(argf(argc, argv, "--price", "180").c_str());
  p.volDaily = std::atof(argf(argc, argv, "--vol", "0.02").c_str());
  p.sessions = std::clamp(std::atoi(argf(argc, argv, "--sessions", "40").c_str()), 1, 500);
  p.steps = std::clamp(std::atoi(argf(argc, argv, "--steps", "2000").c_str()), 200, 20000);
  p.gamma = std::atof(argf(argc, argv, "--gamma", "0.0001").c_str());
  p.k = std::atof(argf(argc, argv, "--k", "0.1").c_str());
  p.lambda = std::atof(argf(argc, argv, "--lambda", "0.3").c_str());
  p.seed = std::strtoull(argf(argc, argv, "--seed", "7").c_str(), nullptr, 10);
  if (p.price <= 1 || p.price > 50000 || p.volDaily <= 0 || p.volDaily > 0.5 || p.gamma <= 0 || p.k <= 0 || p.lambda <= 0 || p.lambda > 1) { std::fprintf(stderr, "invalid parameters\n"); return 2; }
  const std::string regArg = argf(argc, argv, "--regime", "all");
  const std::string pathReg = argf(argc, argv, "--path-regime", "switching");
  std::vector<mm::Regime> regimes;
  for (auto r : {mm::Regime::Calm, mm::Regime::Trending, mm::Regime::Volatile, mm::Regime::Crash, mm::Regime::Switching})
    if (regArg == "all" || regArg == mm::regimeName(r)) regimes.push_back(r);
  if (regimes.empty()) { std::fprintf(stderr, "unknown regime\n"); return 2; }
  const mm::Strategy strategies[] = {mm::Strategy::Basic, mm::Strategy::InventorySkew, mm::Strategy::AvellanedaStoikov, mm::Strategy::Adaptive};

  const std::int64_t t0 = nowNs();
  std::printf("{\"params\":{\"price\":%.4f,\"volDaily\":%.6f,\"sessions\":%d,\"steps\":%d,\"gamma\":%g,\"k\":%g,\"lambda\":%g,\"seed\":%llu},\"results\":[",
              p.price, p.volDaily, p.sessions, p.steps, p.gamma, p.k, p.lambda, static_cast<unsigned long long>(p.seed));
  bool first = true;
  std::string paths;
  for (auto reg : regimes) {
    std::vector<std::vector<mm::SessionResult>> res(4);
    for (int s = 0; s < p.sessions; ++s) {
      const mm::Session ev = mm::makeSession(p, reg, s);              // identical events for all strategies
      for (int k = 0; k < 4; ++k) res[k].push_back(mm::runSession(ev, strategies[k], p, s == 0 && pathReg == mm::regimeName(reg)));
    }
    for (int k = 0; k < 4; ++k) {
      const auto& v = res[k];
      auto mean = [&](auto f) { double a = 0; for (const auto& x : v) a += f(x); return a / v.size(); };
      const double pm = mean([](const mm::SessionResult& x) { return x.pnl; });
      double ps = 0; for (const auto& x : v) ps += (x.pnl - pm) * (x.pnl - pm); ps = std::sqrt(ps / std::max<std::size_t>(1, v.size() - 1));
      std::vector<double> sorted; for (const auto& x : v) sorted.push_back(x.pnl); std::sort(sorted.begin(), sorted.end());
      const double p5 = sorted[static_cast<std::size_t>(0.05 * (sorted.size() - 1))];
      const int wins = static_cast<int>(std::count_if(v.begin(), v.end(), [](const mm::SessionResult& x) { return x.pnl > 0; }));
      std::printf("%s{\"regime\":\"%s\",\"strategy\":\"%s\",\"sessions\":%zu,\"pnlMean\":%.2f,\"pnlStd\":%.2f,\"pnlP5\":%.2f,\"winRate\":%.3f,\"sessionSharpe\":%.3f,"
                  "\"intradaySharpe\":%.3f,\"spreadCaptured\":%.2f,\"adverseSelection\":%.2f,\"markoutPerFill\":%.3f,\"fills\":%.1f,\"informedFills\":%.1f,"
                  "\"meanAbsInventory\":%.3f,\"maxAbsInventory\":%.2f,\"maxDrawdown\":%.2f,\"uptime\":%.3f}",
                  first ? "" : ",", mm::regimeName(reg), mm::strategyName(strategies[k]), v.size(), pm, ps, p5, static_cast<double>(wins) / v.size(), ps > 0 ? pm / ps : 0.0,
                  mean([](const mm::SessionResult& x) { return x.sharpe; }), mean([](const mm::SessionResult& x) { return x.spreadCaptured; }),
                  mean([](const mm::SessionResult& x) { return x.adverseSelection; }), mean([](const mm::SessionResult& x) { return x.markoutPerFill; }),
                  mean([](const mm::SessionResult& x) { return static_cast<double>(x.fills); }), mean([](const mm::SessionResult& x) { return static_cast<double>(x.informedFills); }),
                  mean([](const mm::SessionResult& x) { return x.meanAbsInventory; }), mean([](const mm::SessionResult& x) { return x.maxAbsInventory; }),
                  mean([](const mm::SessionResult& x) { return x.maxDrawdown; }), mean([](const mm::SessionResult& x) { return x.uptime; }));
      first = false;
      if (!v[0].pathMid.empty()) {
        auto arr = [](const std::vector<float>& a) { std::string s = "["; for (std::size_t i = 0; i < a.size(); ++i) { char b[32]; std::snprintf(b, sizeof b, "%s%.4g", i ? "," : "", a[i]); s += b; } return s + "]"; };
        paths += std::string(paths.empty() ? "" : ",") + "{\"regime\":\"" + mm::regimeName(reg) + "\",\"strategy\":\"" + mm::strategyName(strategies[k]) + "\",\"mid\":" + arr(v[0].pathMid) +
                 ",\"inventory\":" + arr(v[0].pathInv) + ",\"pnl\":" + arr(v[0].pathPnl) + ",\"bid\":" + arr(v[0].pathBid) + ",\"ask\":" + arr(v[0].pathAsk) + "}";
      }
    }
  }
  std::printf("],\"paths\":[%s],\"elapsedMs\":%.1f}\n", paths.c_str(), (nowNs() - t0) / 1e6);
  std::fflush(stdout);
  return 0;
}

std::string arg(int argc, char** argv, const char* name, const char* def) {
  for (int i = 1; i + 1 < argc; ++i) if (std::strcmp(argv[i], name) == 0) return argv[i + 1];
  return def;
}

struct RunResult { double elapsedMs; double throughput; LatencySummary lat; std::uint64_t trades, rejects, checksum, bookMem, peakMem; std::size_t resting; double cpuMs; };

template <class Book>
RunResult runOnce(const std::vector<Command>& cmds, int producers) {
  const std::size_t n = cmds.size();
  Engine<Book> e;
  // Pre-touch the latency buffer so its pages are resident BEFORE the memory baseline is taken;
  // memory growth during the run is then (almost entirely) the order book itself.
  std::vector<std::int64_t> lat(n, 0);
  std::size_t li = 0;
  const std::uint64_t memBefore = currentMemoryBytes();
  std::uint64_t rejects = 0;
  const double cpu0 = cpuTimeMs();
  const std::int64_t t0 = nowNs();

  if (producers <= 0) {
    for (const auto& c : cmds) {
      const std::int64_t a = nowNs();
      const SubmitResult r = apply(e, c);
      lat[li++] = nowNs() - a;
      if (r.reject != Reject::None) ++rejects;
    }
  } else {
    // Producers split the command stream round-robin; the engine thread is the ONLY one touching the book.
    SequencedQueue q;
    std::vector<std::thread> threads;
    for (int p = 0; p < producers; ++p) threads.emplace_back([&, p] {
      for (std::size_t i = static_cast<std::size_t>(p); i < n; i += static_cast<std::size_t>(producers)) { Command c = cmds[i]; c.enqueuedNs = nowNs(); q.push(c); }
    });
    std::vector<Command> batch;
    std::size_t done = 0;
    while (done < n) {
      q.popAll(batch);
      for (const auto& c : batch) {
        const SubmitResult r = apply(e, c);
        lat[li++] = nowNs() - c.enqueuedNs;
        if (r.reject != Reject::None) ++rejects;
      }
      done += batch.size();
    }
    for (auto& t : threads) t.join();
  }

  RunResult r{};
  r.elapsedMs = (nowNs() - t0) / 1e6;
  r.throughput = n / (r.elapsedMs / 1000.0);
  r.peakMem = peakMemoryBytes();
  const std::uint64_t memNow = currentMemoryBytes();
  r.bookMem = memNow > memBefore ? memNow - memBefore : 0;
  r.lat = summarize(lat);
  r.trades = e.tradeCount(); r.rejects = rejects; r.checksum = e.checksum(); r.resting = e.book().size();
  r.cpuMs = cpuTimeMs() - cpu0;
  return r;
}

// Runs the workload `repeat` times on fresh engines and reports the MEDIAN run (by throughput),
// plus min/max throughput — single runs on a busy laptop are too noisy to compare designs honestly.
template <class Book>
void runBench(const std::vector<Command>& cmds, std::uint64_t seed, int producers, int repeat, const std::string& profile) {
  std::vector<RunResult> runs;
  for (int i = 0; i < repeat; ++i) runs.push_back(runOnce<Book>(cmds, producers));
  std::vector<RunResult> sorted = runs;
  std::sort(sorted.begin(), sorted.end(), [](const RunResult& a, const RunResult& b) { return a.throughput < b.throughput; });
  const RunResult& m = sorted[sorted.size() / 2];
  std::printf(
      "{\"impl\":\"%s\",\"profile\":\"%s\",\"orders\":%zu,\"seed\":%llu,\"producers\":%d,\"repeat\":%d,\"deterministic\":%s,\"elapsedMs\":%.3f,"
      "\"throughputPerSec\":%.0f,\"throughputMin\":%.0f,\"throughputMax\":%.0f,"
      "\"latencyNs\":{\"avg\":%.1f,\"min\":%lld,\"p50\":%lld,\"p95\":%lld,\"p99\":%lld,\"p999\":%lld,\"max\":%lld},"
      "\"trades\":%llu,\"rejects\":%llu,\"restingOrders\":%zu,\"checksum\":\"%016llx\",\"peakMemoryBytes\":%llu,\"bookMemoryBytes\":%llu,\"cpuMs\":%.1f}\n",
      Book::kName, profile.c_str(), cmds.size(), static_cast<unsigned long long>(seed), producers, repeat, producers <= 0 ? "true" : "false", m.elapsedMs,
      m.throughput, sorted.front().throughput, sorted.back().throughput,
      m.lat.avg, static_cast<long long>(m.lat.min), static_cast<long long>(m.lat.p50), static_cast<long long>(m.lat.p95), static_cast<long long>(m.lat.p99), static_cast<long long>(m.lat.p999), static_cast<long long>(m.lat.max),
      static_cast<unsigned long long>(m.trades), static_cast<unsigned long long>(m.rejects), m.resting, static_cast<unsigned long long>(m.checksum),
      static_cast<unsigned long long>(m.peakMem), static_cast<unsigned long long>(runs.front().bookMem), m.cpuMs);
  std::fflush(stdout);
}

// Workload profiles: "balanced" (lots of cancels, small book), "deep" (mostly passive orders → large book),
// "aggressive" (many crossing/market orders → lots of trades).
inline WorkloadMix mixFor(const std::string& profile) {
  if (profile == "deep") return WorkloadMix{75, 4, 2, 12, 7};
  if (profile == "aggressive") return WorkloadMix{40, 25, 15, 12, 8};
  return WorkloadMix{};
}

template <class Book>
int serve(Price ref, Price band) {
  Engine<Book> e(ref, band);
  std::ios::sync_with_stdio(false);
  std::string line;
  auto emit = [&](OrderId id, const SubmitResult& r) {
    for (const auto& t : e.trades()) std::cout << "T " << t.buyId << ' ' << t.sellId << ' ' << t.price << ' ' << t.qty << ' ' << (t.aggressor == Side::Buy ? 'B' : 'S') << '\n';
    for (auto x : e.stpCancelled()) std::cout << "X " << x << '\n';
    if (r.reject != Reject::None) std::cout << "REJ " << id << ' ' << rejectName(r.reject) << '\n';
    else std::cout << "OK " << id << ' ' << r.filled << ' ' << r.remaining << ' ' << (r.rested ? 1 : 0) << '\n';
  };
  while (std::getline(std::cin, line)) {
    std::istringstream in(line);
    std::string cmd; in >> cmd;
    if (cmd == "NEW") {
      OrderId id; OwnerId owner; char side, type; Price price; Qty qty;
      if (!(in >> id >> owner >> side >> type >> price >> qty)) { std::cout << "REJ 0 PARSE\n" << std::flush; continue; }
      emit(id, e.submit(id, owner, side == 'B' ? Side::Buy : Side::Sell, type == 'M' ? OrderType::Market : OrderType::Limit, price, qty));
    } else if (cmd == "CXL") {
      OrderId id; in >> id;
      SubmitResult r; r.reject = e.cancel(id);
      emit(id, r);
    } else if (cmd == "MOD") {
      OrderId id; Price price; Qty qty; in >> id >> price >> qty;
      emit(id, e.modify(id, price, qty));
    } else if (cmd == "BOOK") {
      int levels = 10; in >> levels;
      for (auto& [p, q] : e.book().depth(Side::Buy, levels)) std::cout << "B " << p << ' ' << q << '\n';
      for (auto& [p, q] : e.book().depth(Side::Sell, levels)) std::cout << "A " << p << ' ' << q << '\n';
      std::cout << "END\n";
    } else if (cmd == "PING") {
      std::cout << "PONG\n";
    } else if (!cmd.empty()) {
      std::cout << "REJ 0 UNKNOWN_COMMAND\n";
    }
    std::cout << std::flush;
  }
  return 0;
}

}  // namespace

int main(int argc, char** argv) {
  const std::string mode = argc > 1 ? argv[1] : "help";
  const std::string impl = arg(argc, argv, "--impl", "ladder");
  if (mode == "bench") {
    const std::size_t n = std::strtoull(arg(argc, argv, "--orders", "100000").c_str(), nullptr, 10);
    const std::uint64_t seed = std::strtoull(arg(argc, argv, "--seed", "42").c_str(), nullptr, 10);
    const int producers = std::atoi(arg(argc, argv, "--producers", "0").c_str());
    const int repeat = std::max(1, std::min(15, std::atoi(arg(argc, argv, "--repeat", "1").c_str())));
    const std::string profile = arg(argc, argv, "--profile", "balanced");
    if (n == 0 || n > 20'000'000) { std::fprintf(stderr, "orders must be 1..20000000\n"); return 2; }
    const auto cmds = makeWorkload(n, seed, 10000, 500, mixFor(profile));
    if (impl == "map_list" || impl == "all") runBench<MapListBook>(cmds, seed, producers, repeat, profile);
    if (impl == "pooled_map" || impl == "all") runBench<PooledMapBook>(cmds, seed, producers, repeat, profile);
    if (impl == "ladder" || impl == "all") runBench<LadderBook>(cmds, seed, producers, repeat, profile);
    return 0;
  }
  if (mode == "mm") return runMarketMaking(argc, argv, arg);
  if (mode == "serve") {
    const Price ref = std::strtoll(arg(argc, argv, "--ref", "10000").c_str(), nullptr, 10);
    const Price band = std::strtoll(arg(argc, argv, "--band", "5000").c_str(), nullptr, 10);
    if (impl == "map_list") return serve<MapListBook>(ref, band);
    if (impl == "pooled_map") return serve<PooledMapBook>(ref, band);
    return serve<LadderBook>(ref, band);
  }
  std::fprintf(stderr, "usage: meridian bench|serve|mm [--impl ladder|pooled_map|map_list|all] [--orders N] [--seed S] [--producers P]\n");
  return mode == "help" ? 0 : 2;
}
