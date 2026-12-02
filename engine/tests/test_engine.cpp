// Engine tests. No framework needed: each CHECK prints the failing line and the run exits non-zero.
// Every behavioural test runs against ALL THREE book implementations.
#include <cstdio>
#include <cstdlib>
#include <string>
#include "meridian/engine.hpp"
#include "meridian/workload.hpp"

using namespace meridian;

static int failures = 0;
#define CHECK(cond) do { if (!(cond)) { std::printf("  FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); ++failures; } } while (0)

constexpr OwnerId ALICE = 1, BOB = 2, CHARLIE = 3, DAVID = 4, EMMA = 5, RYAN = 6;
constexpr Price D(double dollars) { return static_cast<Price>(dollars * 100 + 0.5); }  // $ -> ticks (1 tick = $0.01)

template <class Book>
void testExampleFromSpec() {
  // Buyers: Alice 100@200, Bob 150@202, Charlie 200@201. Sellers then arrive.
  Engine<Book> e(D(200), D(100));
  e.submit(1, ALICE, Side::Buy, OrderType::Limit, D(200), 100);
  e.submit(2, BOB, Side::Buy, OrderType::Limit, D(202), 150);
  e.submit(3, CHARLIE, Side::Buy, OrderType::Limit, D(201), 200);
  // David sells 100 @ 201 → trades with the HIGHEST bid first: Bob @ 202 (resting price).
  auto r = e.submit(4, DAVID, Side::Sell, OrderType::Limit, D(201), 100);
  CHECK(r.filled == 100);
  CHECK(e.trades().size() == 1);
  CHECK(e.trades()[0].buyId == 2 && e.trades()[0].price == D(202) && e.trades()[0].qty == 100);
  // Emma sells 150 @ 202 → only Bob's remaining 50 @ 202 is high enough; 100 rests as an ask at 202.
  r = e.submit(5, EMMA, Side::Sell, OrderType::Limit, D(202), 150);
  CHECK(r.filled == 50 && r.rested && r.remaining == 100);
  CHECK(e.book().bestPrice(Side::Sell) == D(202));
  CHECK(e.book().bestPrice(Side::Buy) == D(201));   // Charlie now best bid
  // Ryan sells 100 @ 203 → no bid that high: rests.
  r = e.submit(6, RYAN, Side::Sell, OrderType::Limit, D(203), 100);
  CHECK(r.filled == 0 && r.rested);
}

template <class Book>
void testTimePriorityAndPartialFills() {
  Engine<Book> e;
  e.submit(1, ALICE, Side::Sell, OrderType::Limit, 10010, 100);
  e.submit(2, BOB, Side::Sell, OrderType::Limit, 10010, 100);   // same price, arrived later
  auto r = e.submit(3, CHARLIE, Side::Buy, OrderType::Limit, 10010, 150);
  CHECK(r.filled == 150 && !r.rested);
  CHECK(e.trades().size() == 2);
  CHECK(e.trades()[0].sellId == 1 && e.trades()[0].qty == 100);  // earlier order first
  CHECK(e.trades()[1].sellId == 2 && e.trades()[1].qty == 50);   // partial fill of the later one
  CHECK(e.book().find(2) && e.book().find(2)->qty == 50);
}

template <class Book>
void testMarketOrdersAreIOC() {
  Engine<Book> e;
  e.submit(1, ALICE, Side::Sell, OrderType::Limit, 10005, 30);
  e.submit(2, BOB, Side::Sell, OrderType::Limit, 10007, 30);
  auto r = e.submit(3, CHARLIE, Side::Buy, OrderType::Market, 0, 100);
  CHECK(r.filled == 60 && !r.rested && r.remaining == 0);   // 40 unfilled shares are cancelled
  CHECK(!e.book().hasBest(Side::Sell));
  CHECK(e.trades()[0].price == 10005 && e.trades()[1].price == 10007);  // walks the book
}

template <class Book>
void testCancelAndModify() {
  Engine<Book> e;
  e.submit(1, ALICE, Side::Buy, OrderType::Limit, 9990, 100);
  e.submit(2, BOB, Side::Buy, OrderType::Limit, 9990, 100);
  CHECK(e.cancel(99) == Reject::UnknownOrder);
  // Shrinking keeps time priority: Alice is still first.
  CHECK(e.modify(1, 9990, 50).reject == Reject::None);
  e.submit(3, CHARLIE, Side::Sell, OrderType::Limit, 9990, 50);
  CHECK(e.trades().size() == 1 && e.trades()[0].buyId == 1);
  // Alice re-enters at a new price (loses priority, but it's the only order there), Bob cancels.
  e.submit(4, ALICE, Side::Buy, OrderType::Limit, 9980, 10);
  CHECK(e.modify(2, 9980, 100).reject == Reject::None);       // Bob moves to 9980 → behind order 4
  e.submit(5, DAVID, Side::Sell, OrderType::Limit, 9980, 10);
  CHECK(e.trades().size() == 1 && e.trades()[0].buyId == 4);  // order 4 kept priority over the re-entered order 2
  CHECK(e.cancel(2) == Reject::None);
  CHECK(!e.book().hasBest(Side::Buy));
  CHECK(e.cancel(2) == Reject::UnknownOrder);                  // can't cancel twice
}

template <class Book>
void testSelfTradePreventionAndValidation() {
  Engine<Book> e;
  e.submit(1, ALICE, Side::Sell, OrderType::Limit, 10001, 100);
  e.submit(2, BOB, Side::Sell, OrderType::Limit, 10002, 100);
  auto r = e.submit(3, ALICE, Side::Buy, OrderType::Limit, 10002, 50);
  CHECK(e.stpCancelled().size() == 1 && e.stpCancelled()[0] == 1);  // Alice's own ask cancelled, not traded
  CHECK(r.filled == 50 && e.trades()[0].sellId == 2);
  CHECK(e.submit(4, BOB, Side::Buy, OrderType::Limit, 10000, 0).reject == Reject::BadQty);
  CHECK(e.submit(5, BOB, Side::Buy, OrderType::Limit, -1, 10).reject == Reject::BadPrice);
  CHECK(e.submit(2, BOB, Side::Sell, OrderType::Limit, 10050, 10).reject == Reject::DuplicateId);
}

void testLadderPriceBand() {
  Engine<LadderBook> e(10000, 500);   // $95–$105
  CHECK(e.submit(1, ALICE, Side::Buy, OrderType::Limit, 9400, 10).reject == Reject::OutOfBand);
  CHECK(e.submit(2, ALICE, Side::Buy, OrderType::Limit, 9600, 10).reject == Reject::None);
}

// The strongest check: all three implementations must produce the exact same trades for the same input.
void testDeterminismAcrossBooks() {
  const auto cmds = makeWorkload(300000, 7);
  Engine<MapListBook> a; Engine<PooledMapBook> b; Engine<LadderBook> c;
  for (const auto& cmd : cmds) { apply(a, cmd); apply(b, cmd); apply(c, cmd); }
  CHECK(a.tradeCount() > 1000);
  CHECK(a.checksum() == b.checksum());
  CHECK(a.checksum() == c.checksum());
  CHECK(a.book().size() == b.book().size() && a.book().size() == c.book().size());
  CHECK(a.book().depth(Side::Buy, 20) == c.book().depth(Side::Buy, 20));
  CHECK(a.book().depth(Side::Sell, 20) == b.book().depth(Side::Sell, 20));
  // Running again with the same seed reproduces the same checksum.
  Engine<LadderBook> c2; for (const auto& cmd : makeWorkload(300000, 7)) apply(c2, cmd);
  CHECK(c2.checksum() == c.checksum());
  std::printf("  determinism: %llu trades, checksum %016llx identical across 3 books\n", (unsigned long long)a.tradeCount(), (unsigned long long)a.checksum());
}

template <class Book>
void suite() {
  std::printf("[%s]\n", Book::kName);
  testExampleFromSpec<Book>();
  testTimePriorityAndPartialFills<Book>();
  testMarketOrdersAreIOC<Book>();
  testCancelAndModify<Book>();
  testSelfTradePreventionAndValidation<Book>();
}

int main() {
  suite<MapListBook>();
  suite<PooledMapBook>();
  suite<LadderBook>();
  std::printf("[ladder band]\n"); testLadderPriceBand();
  std::printf("[determinism]\n"); testDeterminismAcrossBooks();
  if (failures) { std::printf("%d check(s) FAILED\n", failures); return 1; }
  std::printf("All engine tests passed\n");
  return 0;
}
