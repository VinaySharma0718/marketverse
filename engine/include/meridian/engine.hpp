// The matching algorithm (price-time priority), written once and reused by every book type.
//
// Rules implemented:
//  * Price priority: the best price trades first (highest bid / lowest ask).
//  * Time priority: at the same price, the order that arrived first (lowest sequence number) trades first.
//  * The RESTING order's price is the trade price.
//  * Limit orders trade as far as their limit allows, then the remainder rests in the book.
//  * Market orders are immediate-or-cancel: they trade against whatever is available, the rest is cancelled.
//  * Partial fills: one incoming order can trade against many resting orders, and vice-versa.
//  * Modify: reducing quantity at the same price keeps time priority; changing the price or increasing
//    quantity loses it (the order is re-entered with a new sequence number) — same as most exchanges.
//  * Self-trade prevention (STP): an order never trades with a resting order from the same owner; the
//    resting order is cancelled instead ("cancel resting" policy).
//
// Concurrency model: an engine instance is owned by ONE thread. Other threads never touch the book;
// they submit commands to a SequencedQueue and the engine thread processes them one by one.
// This removes race conditions by design (no locks inside the hot path) and makes results
// deterministic for a given command order.
#pragma once
#include <algorithm>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <mutex>
#include <vector>
#include "books.hpp"
#include "types.hpp"

namespace meridian {

struct SubmitResult {
  Reject reject = Reject::None;
  Qty filled = 0;
  Qty remaining = 0;   // resting quantity after matching (0 for market orders)
  bool rested = false;
};

template <class Book>
class Engine {
 public:
  explicit Engine(Price ref = 10000, Price band = 5000) : book_(ref, band) { trades_.reserve(64); }

  // Trades produced by the most recent call. Valid until the next call.
  const std::vector<Trade>& trades() const { return trades_; }
  const std::vector<OrderId>& stpCancelled() const { return stp_; }
  Book& book() { return book_; }
  Seq seq() const { return seq_; }
  std::uint64_t checksum() const { return checksum_; }
  std::uint64_t tradeCount() const { return tradeCount_; }

  SubmitResult submit(OrderId id, OwnerId owner, Side side, OrderType type, Price price, Qty qty) {
    trades_.clear(); stp_.clear();
    SubmitResult r;
    if (qty <= 0) { r.reject = Reject::BadQty; return r; }
    if (type == OrderType::Limit) {
      if (price <= 0) { r.reject = Reject::BadPrice; return r; }
      if (!book_.inBand(price)) { r.reject = Reject::OutOfBand; return r; }
    }
    if (book_.find(id)) { r.reject = Reject::DuplicateId; return r; }
    ++seq_;
    Qty remaining = match(id, owner, side, type, price, qty);
    r.filled = qty - remaining;
    if (remaining > 0 && type == OrderType::Limit) { book_.insert(id, owner, side, price, remaining, ++seq_); r.rested = true; r.remaining = remaining; }
    return r;
  }

  Reject cancel(OrderId id) {
    trades_.clear(); stp_.clear();
    OrderNode* n = book_.find(id);
    if (!n) return Reject::UnknownOrder;
    ++seq_;
    book_.remove(n);
    return Reject::None;
  }

  // newQty is the new REMAINING quantity.
  SubmitResult modify(OrderId id, Price newPrice, Qty newQty) {
    trades_.clear(); stp_.clear();
    SubmitResult r;
    OrderNode* n = book_.find(id);
    if (!n) { r.reject = Reject::UnknownOrder; return r; }
    if (newQty <= 0) { r.reject = Reject::BadQty; return r; }
    if (newPrice <= 0) { r.reject = Reject::BadPrice; return r; }
    if (!book_.inBand(newPrice)) { r.reject = Reject::OutOfBand; return r; }
    ++seq_;
    if (newPrice == n->price && newQty <= n->qty) {          // shrink in place: keeps priority
      book_.reduce(n, n->qty - newQty);
      r.remaining = newQty; r.rested = true;
      return r;
    }
    const OwnerId owner = n->owner; const Side side = n->side;
    book_.remove(n);                                          // lose priority: cancel + re-enter
    Qty remaining = match(id, owner, side, OrderType::Limit, newPrice, newQty);
    r.filled = newQty - remaining;
    if (remaining > 0) { book_.insert(id, owner, side, newPrice, remaining, ++seq_); r.rested = true; r.remaining = remaining; }
    return r;
  }

 private:
  // Core loop: walk the opposite side from the best price outward.
  Qty match(OrderId id, OwnerId owner, Side side, OrderType type, Price limit, Qty qty) {
    const Side opp = opposite(side);
    while (qty > 0 && book_.hasBest(opp)) {
      const Price best = book_.bestPrice(opp);
      if (type == OrderType::Limit && (side == Side::Buy ? best > limit : best < limit)) break;  // not marketable
      OrderNode* rest = book_.bestFront(opp);
      if (rest->owner == owner) { stp_.push_back(rest->id); book_.remove(rest); continue; }       // self-trade prevention
      const Qty q = std::min(qty, rest->qty);
      Trade t{++seq_, side == Side::Buy ? id : rest->id, side == Side::Buy ? rest->id : id,
              side == Side::Buy ? owner : rest->owner, side == Side::Buy ? rest->owner : owner, best, q, side};
      trades_.push_back(t);
      mix(t);
      qty -= q;
      if (q == rest->qty) book_.remove(rest); else book_.reduce(rest, q);
    }
    return qty;
  }

  // FNV-1a over every trade: two runs (or two book implementations) that produce the same
  // checksum produced exactly the same trade sequence. Used to prove determinism.
  void mix(const Trade& t) {
    auto h = [&](std::uint64_t v) { for (int i = 0; i < 8; ++i) { checksum_ ^= (v >> (i * 8)) & 0xff; checksum_ *= 1099511628211ULL; } };
    h(t.buyId); h(t.sellId); h(static_cast<std::uint64_t>(t.price)); h(static_cast<std::uint64_t>(t.qty)); h(static_cast<std::uint64_t>(t.aggressor));
    ++tradeCount_;
  }

  Book book_;
  Seq seq_ = 0;
  std::vector<Trade> trades_;
  std::vector<OrderId> stp_;
  std::uint64_t checksum_ = 1469598103934665603ULL;
  std::uint64_t tradeCount_ = 0;
};

// ───────────── Commands + a multi-producer / single-consumer queue ─────────────
enum class CmdType : std::uint8_t { New, Cancel, Modify, Stop };
struct Command {
  CmdType type = CmdType::New;
  OrderId id = 0;
  OwnerId owner = 0;
  Side side = Side::Buy;
  OrderType orderType = OrderType::Limit;
  Price price = 0;
  Qty qty = 0;
  std::int64_t enqueuedNs = 0;   // for end-to-end latency in the queued benchmark
};

// Many threads may push; exactly one thread (the engine) pops. A mutex guards the deque only for the
// brief push/pop, never during matching. Producers' commands are serialised into one global order,
// which IS the time priority the engine applies.
class SequencedQueue {
 public:
  void push(const Command& c) { { std::lock_guard<std::mutex> g(m_); q_.push_back(c); } cv_.notify_one(); }
  // Pops everything available at once (batching reduces lock traffic).
  void popAll(std::vector<Command>& out) {
    std::unique_lock<std::mutex> g(m_);
    cv_.wait(g, [&] { return !q_.empty(); });
    out.assign(q_.begin(), q_.end());
    q_.clear();
  }
 private:
  std::mutex m_;
  std::condition_variable cv_;
  std::deque<Command> q_;
};

template <class Book>
inline SubmitResult apply(Engine<Book>& e, const Command& c) {
  switch (c.type) {
    case CmdType::New: return e.submit(c.id, c.owner, c.side, c.orderType, c.price, c.qty);
    case CmdType::Cancel: { SubmitResult r; r.reject = e.cancel(c.id); return r; }
    case CmdType::Modify: return e.modify(c.id, c.price, c.qty);
    case CmdType::Stop: break;
  }
  return {};
}

}  // namespace meridian
