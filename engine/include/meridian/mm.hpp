// MERIDIAN market-making laboratory.
//
// A market maker (MM) posts a bid and an ask into the REAL matching engine (Engine<LadderBook>) every
// step. Two kinds of counterparties arrive and trade against those quotes through the engine:
//   * Uninformed takers: each arrives with probability λ per side and is willing to trade up to a random
//     distance d ~ Exponential(mean 1/k) ticks from the observed mid. So a quote δ ticks away gets hit
//     with probability exp(-k·δ) — exactly the fill model assumed by Avellaneda–Stoikov.
//   * Informed traders: with probability p_inf per step they know where the price will be h steps later
//     and trade only when that makes them money. Every informed fill is a loss for the MM on average:
//     this is ADVERSE SELECTION.
//
// The mid price follows a regime-dependent process (calm / trending / volatile / crash / switching).
// All exogenous randomness (price path, arrivals, distances, informed events) is generated once per
// session from the seed, and EVERY strategy faces the identical event stream ("common random numbers"),
// so differences in results come from the strategies alone.
//
// Units: price in ticks ($0.01), inventory in lots (100 shares). 1 tick × 1 lot = $1, so P&L in
// "tick-lots" is directly in dollars.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <random>
#include <string>
#include <vector>
#include "engine.hpp"

namespace meridian::mm {

enum class Regime { Calm, Trending, Volatile, Crash, Switching };
inline const char* regimeName(Regime r) {
  switch (r) { case Regime::Calm: return "calm"; case Regime::Trending: return "trending"; case Regime::Volatile: return "volatile"; case Regime::Crash: return "crash"; case Regime::Switching: return "switching"; }
  return "?";
}
enum class Strategy { Basic, InventorySkew, AvellanedaStoikov, Adaptive };
inline const char* strategyName(Strategy s) {
  switch (s) { case Strategy::Basic: return "basic"; case Strategy::InventorySkew: return "inventory_skew"; case Strategy::AvellanedaStoikov: return "avellaneda_stoikov"; case Strategy::Adaptive: return "adaptive"; }
  return "?";
}

struct Params {
  double price = 180.0;        // starting reference price in $ (calibrated from real data by the caller)
  double volDaily = 0.02;      // daily volatility of the reference (calibrated from real data)
  int steps = 2000;            // steps per session (one session = one trading day)
  int sessions = 40;           // independent sessions per regime
  double k = 0.1;              // taker willingness decay: mean taker distance = 1/k ticks
  double lambda = 0.3;         // uninformed arrival probability per side per step
  double gamma = 0.0001;       // A–S risk aversion
  int maxInventory = 20;       // lots; quoting on the side that would grow |q| beyond this stops
  int markoutHorizon = 10;     // steps after a fill used to measure adverse selection
  std::uint64_t seed = 7;
};

struct RegimeSpec { double volMult, driftPerSession, pInformed, buyRate, sellRate, jumpProb, jumpSize; bool randomTrendSign; };
inline RegimeSpec spec(Regime r, double lambda) {
  switch (r) {
    case Regime::Calm: return {0.6, 0.0, 0.02, lambda, lambda, 0.0, 0.0, false};
    case Regime::Trending: return {1.0, 0.03, 0.05, lambda * 1.15, lambda * 0.85, 0.0, 0.0, true};
    case Regime::Volatile: return {2.5, 0.0, 0.06, lambda, lambda, 0.0005, 0.01, false};
    case Regime::Crash: return {3.0, -0.08, 0.08, lambda * 0.5, lambda * 1.5, 0.002, -0.015, false};
    case Regime::Switching: return {1.0, 0.0, 0.04, lambda, lambda, 0.0, 0.0, false};
  }
  return {1, 0, 0.03, lambda, lambda, 0, 0, false};
}

// Exogenous events for one session (shared by all strategies).
struct Session {
  std::vector<double> mid;             // observed mid price in ticks, size steps+1
  std::vector<std::uint8_t> buyArrive, sellArrive, informed;
  std::vector<double> buyDist, sellDist;
  std::vector<std::uint8_t> regimeAt;  // regime index per step (for switching)
};

inline Session makeSession(const Params& p, Regime regime, int index) {
  std::mt19937_64 rng(p.seed * 1000003ULL + static_cast<std::uint64_t>(regime) * 7919ULL + static_cast<std::uint64_t>(index));
  std::normal_distribution<double> N01(0.0, 1.0);
  std::uniform_real_distribution<double> U(0.0, 1.0);
  std::exponential_distribution<double> Exp(p.k);
  Session s;
  const int n = p.steps;
  s.mid.resize(n + 1); s.buyArrive.resize(n); s.sellArrive.resize(n); s.informed.resize(n); s.buyDist.resize(n); s.sellDist.resize(n); s.regimeAt.resize(n);
  const double sigmaStep = p.volDaily / std::sqrt(static_cast<double>(n));
  double logp = std::log(p.price * 100.0);
  s.mid[0] = p.price * 100.0;
  Regime cur = regime == Regime::Switching ? Regime::Calm : regime;
  double trendSign = 1.0;
  if (spec(regime, p.lambda).randomTrendSign) trendSign = U(rng) < 0.5 ? -1.0 : 1.0;
  for (int t = 0; t < n; ++t) {
    if (regime == Regime::Switching && U(rng) < 0.0025) {   // Markov regime switches inside the day
      const double u = U(rng);
      cur = u < 0.45 ? Regime::Calm : u < 0.75 ? Regime::Trending : u < 0.95 ? Regime::Volatile : Regime::Crash;
      trendSign = U(rng) < 0.5 ? -1.0 : 1.0;
    }
    const RegimeSpec rs = spec(cur, p.lambda);
    const double sig = sigmaStep * rs.volMult;
    const double drift = (cur == Regime::Trending ? trendSign : 1.0) * rs.driftPerSession / n;
    double ret = drift - 0.5 * sig * sig + sig * N01(rng);
    if (rs.jumpProb > 0 && U(rng) < rs.jumpProb) ret += rs.jumpSize * (cur == Regime::Volatile && U(rng) < 0.5 ? -1.0 : 1.0);
    logp += ret;
    s.mid[t + 1] = std::exp(logp);
    s.regimeAt[t] = static_cast<std::uint8_t>(cur);
    s.buyArrive[t] = U(rng) < rs.buyRate; s.sellArrive[t] = U(rng) < rs.sellRate;
    s.buyDist[t] = Exp(rng); s.sellDist[t] = Exp(rng);
    s.informed[t] = U(rng) < rs.pInformed;
  }
  return s;
}

struct Fill { int step; int side; double price; double mid; };  // side +1 = MM bought, -1 = MM sold

struct SessionResult {
  double pnl = 0;               // final P&L after liquidating inventory ($)
  double spreadCaptured = 0;    // Σ |fill − mid at fill| ($): gross edge earned from the spread
  double adverseSelection = 0;  // Σ markout losses over the horizon ($, ≥ 0)
  double markoutPerFill = 0;    // average markout per fill (ticks); negative = picked off
  double meanAbsInventory = 0, maxAbsInventory = 0;
  double maxDrawdown = 0;       // of mark-to-market P&L ($)
  double sharpe = 0;            // per-session: mean/std of step P&L increments × sqrt(steps)
  int fills = 0, informedFills = 0;
  double uptime = 0;            // fraction of steps with two-sided quotes
  std::vector<float> pathMid, pathInv, pathPnl, pathBid, pathAsk;  // downsampled path (optional)
};

class MarketMaker {
 public:
  MarketMaker(Strategy s, const Params& p) : s_(s), p_(p), sigmaBase_(p.volDaily / std::sqrt(static_cast<double>(p.steps)) * p.price * 100.0) { sigmaHat_ = sigmaBase_; }

  // Returns {bid, ask} in ticks; 0 means "don't quote this side".
  std::pair<Price, Price> quote(int t, double mid, int q) {
    const double T = p_.steps, tau = (T - t);
    double reservation = mid, half = 1.0 / p_.k;       // basic: symmetric, half-spread = mean taker distance
    double gamma = p_.gamma;
    switch (s_) {
      case Strategy::Basic: break;
      case Strategy::InventorySkew: reservation = mid - (half / p_.maxInventory) * q * 2.0; break;
      case Strategy::AvellanedaStoikov: {
        // Reservation price r = s − q·γ·σ²·(T−t);  total spread δ = γσ²(T−t) + (2/γ)·ln(1 + γ/k)
        const double s2 = sigmaBase_ * sigmaBase_;
        reservation = mid - q * gamma * s2 * tau;
        half = 0.5 * (gamma * s2 * tau + (2.0 / gamma) * std::log(1.0 + gamma / p_.k));
        break;
      }
      case Strategy::Adaptive: {
        // A–S with (1) online volatility, (2) regime-aware risk aversion, (3) adverse-selection widening,
        // (4) trend lean, and (5) quote withdrawal in extreme conditions.
        const double ratio = sigmaHat_ / sigmaBase_;
        if (ratio > 3.0 || cooldown_ > 0) { if (ratio > 3.0) cooldown_ = std::max(cooldown_, 25); --cooldown_; withdrawn_ = true; return {0, 0}; }
        withdrawn_ = false;
        gamma *= ratio > 1.5 ? 4.0 : ratio > 1.15 ? 2.0 : 1.0;
        const double s2 = sigmaHat_ * sigmaHat_;
        reservation = mid - q * gamma * s2 * tau + trend_ * 15.0;
        half = 0.5 * (gamma * s2 * tau + (2.0 / gamma) * std::log(1.0 + gamma / p_.k));
        const double tox = std::min(0.0, toxicity_);               // average markout per fill (ticks), negative = toxic
        half *= std::clamp(1.0 - tox / std::max(1.0, sigmaHat_), 1.0, 3.0);
        break;
      }
    }
    half = std::max(half, 1.0);
    Price bid = static_cast<Price>(std::floor(reservation - half));
    Price ask = static_cast<Price>(std::ceil(reservation + half));
    if (ask <= bid) ask = bid + 1;
    if (s_ != Strategy::Basic) { if (q >= p_.maxInventory) bid = 0; if (q <= -p_.maxInventory) ask = 0; }
    else { if (q >= p_.maxInventory * 3) bid = 0; if (q <= -p_.maxInventory * 3) ask = 0; }  // hard risk limit even for the naive MM
    return {bid, ask};
  }

  void observe(double prevMid, double mid) {
    const double d = mid - prevMid;
    varHat_ = 0.97 * varHat_ + 0.03 * d * d;
    if (varHat_ > 0) sigmaHat_ = std::sqrt(varHat_);
    trend_ = 0.98 * trend_ + 0.02 * d;
  }
  void onMarkout(double markoutTicks) { toxicity_ = 0.9 * toxicity_ + 0.1 * markoutTicks; }
  bool withdrawn() const { return withdrawn_; }
  void warmup() { varHat_ = sigmaBase_ * sigmaBase_; }

 private:
  Strategy s_;
  Params p_;
  double sigmaBase_, sigmaHat_ = 0, varHat_ = 0, trend_ = 0, toxicity_ = 0;
  int cooldown_ = 0;
  bool withdrawn_ = false;
};

// Runs ONE strategy through ONE session using the real matching engine.
inline SessionResult runSession(const Session& ev, Strategy strat, const Params& p, bool keepPath) {
  const Price ref = static_cast<Price>(p.price * 100.0);
  Engine<LadderBook> e(ref, ref * 9 / 10);                // ±90% band: wide enough for crash regimes
  MarketMaker mm(strat, p); mm.warmup();
  constexpr OwnerId MM = 1, TAKER = 2, INFORMED = 3;
  OrderId nextId = 1, bidId = 0, askId = 0;
  int q = 0; double cash = 0, peak = 0, prevMtm = 0;
  std::vector<Fill> fills; fills.reserve(static_cast<std::size_t>(p.steps));
  std::vector<double> incr; incr.reserve(static_cast<std::size_t>(p.steps));
  SessionResult r;
  double sumAbsInv = 0; int twoSided = 0;
  const int every = std::max(1, p.steps / 200);

  auto recordTrades = [&](int t, double mid, OwnerId taker) {
    for (const Trade& tr : e.trades()) {
      const int side = tr.buyOwner == MM ? +1 : tr.sellOwner == MM ? -1 : 0;
      if (!side) continue;
      q += side * static_cast<int>(tr.qty);
      cash -= side * static_cast<double>(tr.price) * static_cast<double>(tr.qty);
      fills.push_back({t, side, static_cast<double>(tr.price), mid});
      r.spreadCaptured += std::fabs(static_cast<double>(tr.price) - mid) * static_cast<double>(tr.qty);
      if (taker == INFORMED) ++r.informedFills;
      if (side > 0) bidId = 0; else askId = 0;   // a 1-lot quote that trades is gone
    }
  };

  const int H = p.markoutHorizon;
  std::size_t markoutIdx = 0;
  for (int t = 0; t < p.steps; ++t) {
    const double mid = ev.mid[t];
    if (t > 0) mm.observe(ev.mid[t - 1], mid);
    // Feed matured markouts back to the strategy (only information available at time t).
    while (markoutIdx < fills.size() && fills[markoutIdx].step + H <= t) {
      const Fill& f = fills[markoutIdx++];
      mm.onMarkout(f.side * (ev.mid[f.step + H] - f.price));
    }
    // 1) Re-quote: cancel old quotes, post new ones (1 lot each side).
    if (bidId) { e.cancel(bidId); bidId = 0; }
    if (askId) { e.cancel(askId); askId = 0; }
    auto [bid, ask] = mm.quote(t, mid, q);
    if (bid > 0) { const OrderId id = nextId++; if (e.submit(id, MM, Side::Buy, OrderType::Limit, bid, 1).rested) bidId = id; }
    if (ask > 0) { const OrderId id = nextId++; if (e.submit(id, MM, Side::Sell, OrderType::Limit, ask, 1).rested) askId = id; }
    if (bidId && askId) ++twoSided;
    // 2) Informed trader: knows mid H steps ahead; trades only if profitable at our quote.
    if (ev.informed[t] && t + H <= p.steps) {
      const double future = ev.mid[t + H];
      if (askId && future > static_cast<double>(ask) + 1) { e.submit(nextId++, INFORMED, Side::Buy, OrderType::Limit, ask, 1); recordTrades(t, mid, INFORMED); }
      else if (bidId && future < static_cast<double>(bid) - 1) { e.submit(nextId++, INFORMED, Side::Sell, OrderType::Limit, bid, 1); recordTrades(t, mid, INFORMED); }
    }
    // 3) Uninformed takers: immediate-or-cancel limit orders at mid ± d.
    if (ev.buyArrive[t]) { const OrderId id = nextId++; const auto res = e.submit(id, TAKER, Side::Buy, OrderType::Limit, static_cast<Price>(std::floor(mid + ev.buyDist[t])), 1); recordTrades(t, mid, TAKER); if (res.rested) e.cancel(id); }
    if (ev.sellArrive[t]) { const OrderId id = nextId++; const auto res = e.submit(id, TAKER, Side::Sell, OrderType::Limit, static_cast<Price>(std::ceil(mid - ev.sellDist[t])), 1); recordTrades(t, mid, TAKER); if (res.rested) e.cancel(id); }
    // 4) Mark to market.
    const double mtm = (cash + q * ev.mid[t + 1]) / 1.0;   // tick-lots = dollars
    incr.push_back(mtm - prevMtm); prevMtm = mtm;
    peak = std::max(peak, mtm); r.maxDrawdown = std::max(r.maxDrawdown, peak - mtm);
    sumAbsInv += std::abs(q); r.maxAbsInventory = std::max(r.maxAbsInventory, static_cast<double>(std::abs(q)));
    if (keepPath && t % every == 0) {
      r.pathMid.push_back(static_cast<float>(mid / 100.0)); r.pathInv.push_back(static_cast<float>(q)); r.pathPnl.push_back(static_cast<float>(mtm));
      r.pathBid.push_back(bid ? static_cast<float>(bid / 100.0) : 0.f); r.pathAsk.push_back(ask ? static_cast<float>(ask / 100.0) : 0.f);
    }
  }
  // Liquidate remaining inventory at the close, paying 2 ticks + 0.5 tick per lot of impact.
  const double last = ev.mid[p.steps];
  const double liqCost = std::abs(q) * (2.0 + 0.5 * std::abs(q));
  r.pnl = cash + q * last - liqCost;
  for (const Fill& f : fills) {
    if (f.step + H > p.steps) continue;
    const double mk = f.side * (ev.mid[f.step + H] - f.price);
    r.markoutPerFill += mk;
    if (mk < 0) r.adverseSelection += -mk;
  }
  r.fills = static_cast<int>(fills.size());
  if (r.fills) r.markoutPerFill /= r.fills;
  r.meanAbsInventory = sumAbsInv / p.steps;
  r.uptime = static_cast<double>(twoSided) / p.steps;
  double m = 0; for (double x : incr) m += x; m /= incr.size();
  double v = 0; for (double x : incr) v += (x - m) * (x - m); v /= std::max<std::size_t>(1, incr.size() - 1);
  r.sharpe = v > 0 ? m / std::sqrt(v) * std::sqrt(static_cast<double>(incr.size())) : 0;
  return r;
}

}  // namespace meridian::mm
