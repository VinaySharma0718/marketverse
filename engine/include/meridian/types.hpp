// MERIDIAN matching engine — core types.
//
// Design notes:
//  * Prices are integers ("ticks"), never floating point. 1 tick = 0.01 currency units by default.
//    Floats can't represent most decimal prices exactly, and two orders at "the same" float price
//    might not compare equal — fatal for an order book keyed by price.
//  * Quantities are whole shares (int64).
//  * Every order gets a sequence number when it enters the engine. Sequence numbers define time
//    priority and make the engine deterministic: same input sequence -> same trades, always.
#pragma once
#include <cstdint>
#include <string>

namespace meridian {

using Price = std::int64_t;     // in ticks
using Qty = std::int64_t;       // shares
using OrderId = std::uint64_t;  // assigned by the caller (unique per engine)
using OwnerId = std::uint32_t;  // trading participant
using Seq = std::uint64_t;      // engine sequence number (time priority)

enum class Side : std::uint8_t { Buy = 0, Sell = 1 };
enum class OrderType : std::uint8_t { Limit = 0, Market = 1 };

inline Side opposite(Side s) { return s == Side::Buy ? Side::Sell : Side::Buy; }
inline const char* sideName(Side s) { return s == Side::Buy ? "BUY" : "SELL"; }

// A resting order inside a book. `prev`/`next` make it a node of an intrusive doubly linked list:
// the list of orders waiting at one price level, oldest first (= time priority).
struct OrderNode {
  OrderId id = 0;
  OwnerId owner = 0;
  Side side = Side::Buy;
  Price price = 0;
  Qty qty = 0;       // remaining quantity
  Qty origQty = 0;   // quantity when the order was (re)entered
  Seq seq = 0;
  OrderNode* prev = nullptr;
  OrderNode* next = nullptr;
};

// One execution. The resting order sets the price (the "maker" price) — standard exchange behaviour.
struct Trade {
  Seq seq;            // engine sequence number of the trade
  OrderId buyId;
  OrderId sellId;
  OwnerId buyOwner;
  OwnerId sellOwner;
  Price price;
  Qty qty;
  Side aggressor;     // side of the incoming order that caused the trade
};

// Why an order was not (fully) accepted.
enum class Reject : std::uint8_t { None = 0, BadQty, BadPrice, DuplicateId, UnknownOrder, OutOfBand };
inline const char* rejectName(Reject r) {
  switch (r) {
    case Reject::None: return "NONE";
    case Reject::BadQty: return "BAD_QTY";
    case Reject::BadPrice: return "BAD_PRICE";
    case Reject::DuplicateId: return "DUPLICATE_ID";
    case Reject::UnknownOrder: return "UNKNOWN_ORDER";
    case Reject::OutOfBand: return "OUT_OF_PRICE_BAND";
  }
  return "?";
}

}  // namespace meridian
