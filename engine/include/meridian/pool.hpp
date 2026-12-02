// Object pool: hands out OrderNode objects without calling the general-purpose allocator for each order.
//
// `new`/`delete` (or std::list's per-node allocation) on every order costs time and scatters
// nodes across memory (cache misses). The pool allocates big chunks once and recycles freed nodes
// through a free list, so steady-state trading does zero heap allocations for orders.
// Chunks are never moved, so pointers to nodes stay valid (vector<OrderNode> would invalidate them).
#pragma once
#include <memory>
#include <vector>
#include "types.hpp"

namespace meridian {

class OrderPool {
 public:
  explicit OrderPool(std::size_t chunkSize = 4096) : chunkSize_(chunkSize) {}

  OrderNode* acquire() {
    if (!free_) grow();
    OrderNode* n = free_;
    free_ = n->next;
    *n = OrderNode{};
    ++live_;
    return n;
  }

  void release(OrderNode* n) {
    n->next = free_;   // reuse `next` as the free-list link
    free_ = n;
    --live_;
  }

  std::size_t live() const { return live_; }
  std::size_t capacity() const { return chunks_.size() * chunkSize_; }

 private:
  void grow() {
    chunks_.emplace_back(new OrderNode[chunkSize_]);
    OrderNode* c = chunks_.back().get();
    for (std::size_t i = 0; i < chunkSize_; ++i) { c[i].next = free_; free_ = &c[i]; }
  }
  std::size_t chunkSize_;
  std::vector<std::unique_ptr<OrderNode[]>> chunks_;
  OrderNode* free_ = nullptr;
  std::size_t live_ = 0;
};

// Intrusive FIFO list of the orders resting at one price level.
struct Level {
  OrderNode* head = nullptr;  // oldest order = first to trade
  OrderNode* tail = nullptr;
  Qty totalQty = 0;
  std::uint32_t count = 0;

  bool empty() const { return head == nullptr; }
  void push(OrderNode* n) {
    n->prev = tail; n->next = nullptr;
    if (tail) tail->next = n; else head = n;
    tail = n; totalQty += n->qty; ++count;
  }
  void erase(OrderNode* n) {
    if (n->prev) n->prev->next = n->next; else head = n->next;
    if (n->next) n->next->prev = n->prev; else tail = n->prev;
    totalQty -= n->qty; --count;
    n->prev = n->next = nullptr;
  }
};

}  // namespace meridian
