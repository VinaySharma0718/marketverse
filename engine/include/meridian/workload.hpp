// Deterministic synthetic order flow for benchmarks and tests.
//
// The same (seed, count, mix) always produces the same command list, so every book implementation is
// benchmarked on IDENTICAL input and their trade checksums must match.
// Commands are generated up-front so generation cost is not measured as engine latency.
#pragma once
#include <cstdint>
#include <random>
#include <vector>
#include "engine.hpp"

namespace meridian {

struct WorkloadMix {
  int limitPassive = 50;     // limit order away from the market (rests in the book)
  int limitAggressive = 10;  // limit order that crosses the spread (trades)
  int market = 8;            // market order
  int cancel = 22;           // cancel a (probably) live order
  int modify = 10;           // reprice or shrink a (probably) live order
};

inline std::vector<Command> makeWorkload(std::size_t n, std::uint64_t seed, Price mid = 10000, std::uint32_t owners = 500, WorkloadMix mix = {}) {
  std::mt19937_64 rng(seed);
  auto uni = [&](int a, int b) { return std::uniform_int_distribution<int>(a, b)(rng); };
  std::vector<Command> out; out.reserve(n);
  std::vector<OrderId> live; live.reserve(n);
  OrderId nextId = 1;
  const int total = mix.limitPassive + mix.limitAggressive + mix.market + mix.cancel + mix.modify;
  for (std::size_t i = 0; i < n; ++i) {
    // Mid price random-walks so the book keeps moving, like a real market.
    if (uni(0, 99) < 5) mid += uni(-2, 2);
    mid = std::clamp<Price>(mid, 6000, 14000);
    int r = uni(0, total - 1);
    Command c;
    c.owner = static_cast<OwnerId>(uni(1, static_cast<int>(owners)));
    c.side = uni(0, 1) ? Side::Buy : Side::Sell;
    c.qty = uni(1, 20) * 10;
    if ((r -= mix.limitPassive) < 0) {
      // Geometric-ish distance from mid: most orders near the touch, some deep in the book.
      int off = 1 + std::min(200, static_cast<int>(std::exponential_distribution<double>(0.15)(rng)));
      c.type = CmdType::New; c.orderType = OrderType::Limit; c.id = nextId++;
      c.price = c.side == Side::Buy ? mid - off : mid + off;
      live.push_back(c.id);
    } else if ((r -= mix.limitAggressive) < 0) {
      c.type = CmdType::New; c.orderType = OrderType::Limit; c.id = nextId++;
      c.price = c.side == Side::Buy ? mid + uni(1, 15) : mid - uni(1, 15);
      live.push_back(c.id);
    } else if ((r -= mix.market) < 0) {
      c.type = CmdType::New; c.orderType = OrderType::Market; c.id = nextId++;
    } else if ((r -= mix.cancel) < 0 && !live.empty()) {
      std::size_t k = static_cast<std::size_t>(uni(0, static_cast<int>(live.size()) - 1));
      c.type = CmdType::Cancel; c.id = live[k];
      live[k] = live.back(); live.pop_back();
    } else if (!live.empty()) {
      std::size_t k = static_cast<std::size_t>(uni(0, static_cast<int>(live.size()) - 1));
      c.type = CmdType::Modify; c.id = live[k];
      c.price = mid + (uni(0, 1) ? 1 : -1) * uni(1, 40);
      c.qty = uni(1, 15) * 10;
    } else {
      c.type = CmdType::New; c.orderType = OrderType::Limit; c.id = nextId++;
      c.price = c.side == Side::Buy ? mid - 1 : mid + 1;
      live.push_back(c.id);
    }
    out.push_back(c);
  }
  return out;
}

}  // namespace meridian
