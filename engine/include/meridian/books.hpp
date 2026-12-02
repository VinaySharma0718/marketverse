// Three order-book implementations with the SAME interface, so one matching algorithm
// (engine.hpp) drives all of them and their results can be compared trade-for-trade.
//
// Interface every book provides:
//   bool hasBest(Side) const;          Price bestPrice(Side) const;
//   OrderNode* bestFront(Side);        // oldest order at the best price (next to trade)
//   OrderNode* insert(id, owner, side, price, qty, seq);   // rest a new order
//   void reduce(OrderNode*, Qty);      // partially fill a resting order
//   void remove(OrderNode*);           // delete a resting order (filled or cancelled)
//   OrderNode* find(OrderId);          bool inBand(Price) const;
//   std::vector<std::pair<Price,Qty>> depth(Side, int levels) const;   std::size_t size() const;
//
//  A) MapListBook   — std::map<Price, std::list<OrderNode>>. The "textbook" version: easy to read,
//                     but std::list allocates on every insert and nodes are scattered in memory.
//  B) PooledMapBook — std::map<Price, Level> + intrusive lists + object pool. Same O(log n) price
//                     lookup, but orders come from a pool: no allocation per order, better locality.
//  C) LadderBook    — flat array indexed by price (a "price ladder") within a band around the
//                     reference price. Best-price access and level lookup are O(1) array reads;
//                     moving the best price after a level empties scans forward to the next level.
//                     Real exchanges use price bands too, so out-of-band orders are rejected.
#pragma once
#include <functional>
#include <list>
#include <map>
#include <unordered_map>
#include <utility>
#include <vector>
#include "pool.hpp"
#include "types.hpp"

namespace meridian {

// ───────────────────────────── A) std::map + std::list ─────────────────────────────
class MapListBook {
 public:
  static constexpr const char* kName = "map_list";
  explicit MapListBook(Price /*ref*/ = 0, Price /*band*/ = 0) { index_.reserve(1 << 16); }

  bool hasBest(Side s) const { return s == Side::Buy ? !bids_.empty() : !asks_.empty(); }
  Price bestPrice(Side s) const { return s == Side::Buy ? bids_.begin()->first : asks_.begin()->first; }
  OrderNode* bestFront(Side s) { return s == Side::Buy ? &bids_.begin()->second.front() : &asks_.begin()->second.front(); }
  bool inBand(Price p) const { return p > 0; }

  OrderNode* insert(OrderId id, OwnerId owner, Side side, Price price, Qty qty, Seq seq) {
    auto& lst = side == Side::Buy ? bids_[price] : asks_[price];
    lst.push_back(OrderNode{id, owner, side, price, qty, qty, seq});
    auto it = std::prev(lst.end());
    index_[id] = it;
    return &*it;
  }
  void reduce(OrderNode* n, Qty q) { n->qty -= q; }
  void remove(OrderNode* n) {
    auto idx = index_.find(n->id);
    auto it = idx->second;
    const Side side = n->side; const Price price = n->price;
    index_.erase(idx);
    if (side == Side::Buy) { auto lv = bids_.find(price); lv->second.erase(it); if (lv->second.empty()) bids_.erase(lv); }
    else { auto lv = asks_.find(price); lv->second.erase(it); if (lv->second.empty()) asks_.erase(lv); }
  }
  OrderNode* find(OrderId id) { auto f = index_.find(id); return f == index_.end() ? nullptr : &*f->second; }
  std::size_t size() const { return index_.size(); }
  std::vector<std::pair<Price, Qty>> depth(Side s, int levels) const {
    std::vector<std::pair<Price, Qty>> out;
    auto add = [&](const auto& m) { for (auto& [p, l] : m) { if ((int)out.size() >= levels) break; Qty t = 0; for (auto& o : l) t += o.qty; out.emplace_back(p, t); } };
    if (s == Side::Buy) add(bids_); else add(asks_);
    return out;
  }

 private:
  std::map<Price, std::list<OrderNode>, std::greater<Price>> bids_;  // highest bid first
  std::map<Price, std::list<OrderNode>> asks_;                        // lowest ask first
  std::unordered_map<OrderId, std::list<OrderNode>::iterator> index_;
};

// ───────────────────────────── B) std::map + intrusive lists + pool ─────────────────────────────
class PooledMapBook {
 public:
  static constexpr const char* kName = "pooled_map";
  explicit PooledMapBook(Price /*ref*/ = 0, Price /*band*/ = 0) { index_.reserve(1 << 16); }

  bool hasBest(Side s) const { return s == Side::Buy ? !bids_.empty() : !asks_.empty(); }
  Price bestPrice(Side s) const { return s == Side::Buy ? bids_.begin()->first : asks_.begin()->first; }
  OrderNode* bestFront(Side s) { return s == Side::Buy ? bids_.begin()->second.head : asks_.begin()->second.head; }
  bool inBand(Price p) const { return p > 0; }

  OrderNode* insert(OrderId id, OwnerId owner, Side side, Price price, Qty qty, Seq seq) {
    OrderNode* n = pool_.acquire();
    n->id = id; n->owner = owner; n->side = side; n->price = price; n->qty = n->origQty = qty; n->seq = seq;
    (side == Side::Buy ? bids_[price] : asks_[price]).push(n);
    index_[id] = n;
    return n;
  }
  void reduce(OrderNode* n, Qty q) {
    n->qty -= q;
    (n->side == Side::Buy ? bids_.find(n->price)->second : asks_.find(n->price)->second).totalQty -= q;
  }
  void remove(OrderNode* n) {
    index_.erase(n->id);
    if (n->side == Side::Buy) { auto lv = bids_.find(n->price); lv->second.erase(n); if (lv->second.empty()) bids_.erase(lv); }
    else { auto lv = asks_.find(n->price); lv->second.erase(n); if (lv->second.empty()) asks_.erase(lv); }
    pool_.release(n);
  }
  OrderNode* find(OrderId id) { auto f = index_.find(id); return f == index_.end() ? nullptr : f->second; }
  std::size_t size() const { return index_.size(); }
  std::vector<std::pair<Price, Qty>> depth(Side s, int levels) const {
    std::vector<std::pair<Price, Qty>> out;
    auto add = [&](const auto& m) { for (auto& [p, l] : m) { if ((int)out.size() >= levels) break; out.emplace_back(p, l.totalQty); } };
    if (s == Side::Buy) add(bids_); else add(asks_);
    return out;
  }

 private:
  OrderPool pool_;
  std::map<Price, Level, std::greater<Price>> bids_;
  std::map<Price, Level> asks_;
  std::unordered_map<OrderId, OrderNode*> index_;
};

// ───────────────────────────── C) price ladder (flat array) ─────────────────────────────
class LadderBook {
 public:
  static constexpr const char* kName = "ladder";
  // Covers prices [ref - band, ref + band] (in ticks). Example: ref 10000 ($100.00), band 5000 → $50–$150.
  // Memory is ~60 bytes per price level per side, so the band is clamped to ±250,000 ticks (≈ 30 MB).
  // Prices outside the band are rejected, never written out of bounds.
  static constexpr Price kMaxBand = 250000;
  explicit LadderBook(Price ref = 10000, Price band = 5000)
      : lo_(std::max<Price>(1, ref - std::min(band, kMaxBand))), hi_(ref + std::min(band, kMaxBand)),
        bids_(static_cast<std::size_t>(hi_ - lo_ + 1)), asks_(static_cast<std::size_t>(hi_ - lo_ + 1)) {
    index_.reserve(1 << 16);
  }

  bool hasBest(Side s) const { return s == Side::Buy ? bestBid_ >= 0 : bestAsk_ >= 0; }
  Price bestPrice(Side s) const { return lo_ + (s == Side::Buy ? bestBid_ : bestAsk_); }
  OrderNode* bestFront(Side s) { return s == Side::Buy ? bids_[bestBid_].head : asks_[bestAsk_].head; }
  bool inBand(Price p) const { return p >= lo_ && p <= hi_; }

  OrderNode* insert(OrderId id, OwnerId owner, Side side, Price price, Qty qty, Seq seq) {
    OrderNode* n = pool_.acquire();
    n->id = id; n->owner = owner; n->side = side; n->price = price; n->qty = n->origQty = qty; n->seq = seq;
    const long i = static_cast<long>(price - lo_);
    if (side == Side::Buy) { bids_[i].push(n); if (i > bestBid_) bestBid_ = i; ++bidOrders_; }
    else { asks_[i].push(n); if (bestAsk_ < 0 || i < bestAsk_) bestAsk_ = i; ++askOrders_; }
    index_[id] = n;
    return n;
  }
  void reduce(OrderNode* n, Qty q) { n->qty -= q; level(n).totalQty -= q; }
  void remove(OrderNode* n) {
    index_.erase(n->id);
    Level& lv = level(n);
    lv.erase(n);
    const long i = static_cast<long>(n->price - lo_);
    const std::size_t left = n->side == Side::Buy ? --bidOrders_ : --askOrders_;
    if (left == 0) {
      // Side is now empty: no scan needed. (Without this check, a book whose only order was just
      // cancelled scanned the whole band — up to tens of thousands of empty levels — on every cancel.)
      if (n->side == Side::Buy) bestBid_ = -1; else bestAsk_ = -1;
    } else if (lv.empty()) {
      // Move the best-price pointer to the next non-empty level (linear scan; usually short because
      // resting orders cluster near the top of the book).
      if (n->side == Side::Buy && i == bestBid_) { while (bestBid_ >= 0 && bids_[bestBid_].empty()) --bestBid_; }
      if (n->side == Side::Sell && i == bestAsk_) { const long top = static_cast<long>(asks_.size()); while (bestAsk_ < top && asks_[bestAsk_].empty()) ++bestAsk_; if (bestAsk_ >= top) bestAsk_ = -1; }
    }
    pool_.release(n);
  }
  OrderNode* find(OrderId id) { auto f = index_.find(id); return f == index_.end() ? nullptr : f->second; }
  std::size_t size() const { return index_.size(); }
  std::vector<std::pair<Price, Qty>> depth(Side s, int levels) const {
    std::vector<std::pair<Price, Qty>> out;
    if (s == Side::Buy) { for (long i = bestBid_; i >= 0 && (int)out.size() < levels; --i) if (!bids_[i].empty()) out.emplace_back(lo_ + i, bids_[i].totalQty); }
    else if (bestAsk_ >= 0) { for (long i = bestAsk_; i < (long)asks_.size() && (int)out.size() < levels; ++i) if (!asks_[i].empty()) out.emplace_back(lo_ + i, asks_[i].totalQty); }
    return out;
  }

 private:
  Level& level(OrderNode* n) { const long i = static_cast<long>(n->price - lo_); return n->side == Side::Buy ? bids_[i] : asks_[i]; }
  Price lo_, hi_;
  std::vector<Level> bids_, asks_;
  long bestBid_ = -1, bestAsk_ = -1;  // indices into the ladders, -1 = side empty
  std::size_t bidOrders_ = 0, askOrders_ = 0;  // resting orders per side (lets an emptied side skip the scan)
  OrderPool pool_;
  std::unordered_map<OrderId, OrderNode*> index_;
};

}  // namespace meridian
