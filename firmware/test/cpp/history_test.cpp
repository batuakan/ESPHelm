// Host test of ValueHistory (value_history.cpp): bucketing, gaps, carry-forward, ring wrap and
// keeping history across a reconfigure, angles on the circle. Prints "N failures"; run by history.cpp.test.ts.
#include <cmath>
#include <cstdio>
#include <string>
#include <vector>

#include "value_history.h"

using esphelm::ValueHistory;
namespace sizes = esphelm::sizes;

static int failures = 0;
#define CHECK(cond)                                              \
  do {                                                           \
    if (!(cond)) {                                               \
      std::printf("FAIL line %d: %s\n", __LINE__, #cond);        \
      failures++;                                                \
    }                                                            \
  } while (0)

static bool near(float a, float b) { return std::fabs(a - b) < 1e-4f; }

int main() {
  std::vector<ValueHistory::Point> out(sizes::HISTORY_POINTS);
  const uint32_t p0 = ValueHistory::point_ms(0);  // 5 s
  CHECK(p0 == 5000);
  CHECK(ValueHistory::point_ms(2) == 180000);

  // Two tiles, one over the limit.
  ValueHistory h;
  std::vector<std::string> skipped;
  std::vector<ValueHistory::Spec> specs = {
      {"sog", "navigation.speedOverGround", nullptr, 10000},
      {"depth", "environment.depth.belowTransducer", nullptr, 10000},
      {"stw", "navigation.speedThroughWater", nullptr, 10000},
  };
  h.configure(specs, 0, 3, 2, false, skipped);
  CHECK(h.size() == 2);
  CHECK(skipped.size() == 1 && skipped[0] == "stw");
  CHECK(h.find("sog") == 0 && h.find("stw") == -1);
  CHECK(h.bytes() == 2 * 3 * sizes::HISTORY_POINTS * sizeof(ValueHistory::Point));

  // Mean, min and max of one point.
  h.record(0, 4.0, 1000);
  h.record(0, 6.0, 2000);
  h.record(0, 8.0, 3000);
  CHECK(!h.tick(4999));
  CHECK(h.tick(5000));
  CHECK(h.series(0, 0, out.data()) == 1);
  CHECK(near(out[0].mean, 6.0f) && near(out[0].min, 4.0f) && near(out[0].max, 8.0f));
  CHECK(h.series(0, 1, out.data()) == 0);  // the 1 h window's first point closes after 30 s

  // No value in the next point, but the last one is fresh: carried forward.
  h.tick(10000);
  CHECK(h.series(0, 0, out.data()) == 2);
  CHECK(near(out[1].mean, 8.0f));
  // Then stale: gaps.
  h.tick(20000);
  CHECK(h.series(0, 0, out.data()) == 4);
  CHECK(out[2].gap() && out[3].gap());  // the value (3 s) is stale from 13 s
  // Non-finite values are ignored.
  h.record(0, std::nan(""), 21000);
  h.tick(25000);
  h.series(0, 0, out.data());
  CHECK(out[4].gap());

  // The ring wraps: the oldest points drop off.
  for (int k = 0; k < sizes::HISTORY_POINTS + 10; k++) {
    h.record(0, k, 25000 + k * p0 + 1);
    h.tick(25000 + (k + 1) * p0);
  }
  CHECK(h.series(0, 0, out.data()) == static_cast<size_t>(sizes::HISTORY_POINTS));
  CHECK(near(out[0].mean, 10.0f));
  CHECK(near(out[sizes::HISTORY_POINTS - 1].mean, sizes::HISTORY_POINTS + 9.0f));

  // A long stall closes at most one ring of points, then starts afresh.
  const uint32_t later = 25000 + (sizes::HISTORY_POINTS + 10) * p0 + 100u * 60u * 60u * 1000u;
  h.tick(later);
  CHECK(h.series(0, 0, out.data()) == static_cast<size_t>(sizes::HISTORY_POINTS));
  CHECK(out[sizes::HISTORY_POINTS - 1].gap());
  CHECK(!h.tick(later + p0 - 1));
  CHECK(h.tick(later + p0));

  // Reconfigure: same id, path and unit keeps the history; a changed path starts afresh.
  skipped.clear();
  std::vector<ValueHistory::Spec> next = {
      {"depth", "environment.depth.belowKeel", nullptr, 10000},
      {"sog", "navigation.speedOverGround", nullptr, 20000},
  };
  h.configure(next, later + p0, 3, 2, false, skipped);
  CHECK(skipped.empty());
  CHECK(h.find("sog") == 1 && h.find("depth") == 0);
  CHECK(h.series(1, 0, out.data()) == static_cast<size_t>(sizes::HISTORY_POINTS));
  CHECK(h.series(0, 0, out.data()) == 0);

  // Fewer windows (no PSRAM): the 6 h window doesn't exist; history can't be kept.
  skipped.clear();
  h.configure(next, 0, sizes::HISTORY_NO_PSRAM_WINDOWS, 6, false, skipped);
  CHECK(h.windows() == sizes::HISTORY_NO_PSRAM_WINDOWS);
  CHECK(h.series(1, 0, out.data()) == 0);
  CHECK(h.series(1, 2, out.data()) == 0);
  h.push(1, 2, {1, 1, 1});  // ignored
  h.push(1, 1, {1, 1, 1});
  CHECK(h.series(1, 1, out.data()) == 1);

  // Frozen (the host test hook): no new points, but the last value still updates.
  h.freeze(1);
  h.record(1, 5.0, 100);
  float last = 0;
  uint32_t last_ms = 0;
  CHECK(h.last(1, last, last_ms) && near(last, 5.0f) && last_ms == 100);
  CHECK(h.stale_ms(1) == 20000);
  h.tick(100000);
  CHECK(h.series(1, 1, out.data()) == 1);

  h.clear();
  CHECK(h.size() == 0 && h.find("sog") == -1);
  // Angles average on the circle: 350 and 10 make a point at 0 that went 10 either way, and
  // the 10 min point shows no jump across north.
  {
    const esphelm::units::UnitDef *deg = esphelm::units::find_unit("deg");
    CHECK(deg != nullptr && deg->has_wrap);
    ValueHistory a;
    std::vector<std::string> sk;
    a.configure({{"hdg", "navigation.headingTrue", deg, 10000}}, 0, 1, 4, false, sk);
    CHECK(a.circular(0));
    a.record(0, 350, 1000);
    a.record(0, 10, 2000);
    a.tick(p0);
    CHECK(a.series(0, 0, out.data()) == 1);
    CHECK(near(out[0].mean, 0) && near(out[0].min, -10) && near(out[0].max, 10));
    a.record(0, 340, p0 + 1000);
    a.record(0, 359, p0 + 2000);
    a.tick(2 * p0);
    a.series(0, 0, out.data());
    CHECK(std::fabs(out[1].mean - 349.5f) < 1e-3f && near(out[1].min, 340) && near(out[1].max, 359));
    // Opposite values cancel out: the point keeps the first; half a turn counts as going down.
    a.record(0, 90, 2 * p0 + 1000);
    a.record(0, 270, 2 * p0 + 2000);
    a.tick(3 * p0);
    a.series(0, 0, out.data());
    CHECK(near(out[2].mean, 90) && near(out[2].min, -90) && near(out[2].max, 90));
    // The same values without a unit average as plain numbers.
    ValueHistory plain;
    plain.configure({{"x", "a.b", nullptr, 10000}}, 0, 1, 4, false, sk);
    CHECK(!plain.circular(0));
    plain.record(0, 350, 1000);
    plain.record(0, 10, 2000);
    plain.tick(p0);
    plain.series(0, 0, out.data());
    CHECK(near(out[0].mean, 180));
    CHECK(plain.appended(0, 0) == 1 && plain.appended(0, 1) == 0 && plain.appended(1, 0) == 0);
  }

  {
    // Graph preparation (popup and graph tile): extent, 10 % margin, a flat line, too few points.
    using P = ValueHistory::Point;
    const float nan = std::nanf("");
    P pts[4] = {{5, 4, 6}, {nan, nan, nan}, {8, 7, 9}, {6, 6, 6}};
    esphelm::GraphRange r = esphelm::prepare_graph(pts, 4, false, nullptr);
    CHECK(r.valid == 3 && near(r.mn, 4) && near(r.mx, 9));
    CHECK(std::fabs(r.lo - 3.5) < 1e-9 && std::fabs(r.hi - 9.5) < 1e-9);
    P flat[2] = {{3, 3, 3}, {3, 3, 3}};
    r = esphelm::prepare_graph(flat, 2, false, nullptr);
    CHECK(near(static_cast<float>(r.lo), 2) && near(static_cast<float>(r.hi), 4));
    P one[2] = {{3, 3, 3}, {nan, nan, nan}};
    CHECK(esphelm::prepare_graph(one, 2, false, nullptr).valid == 1);
    // Angles across north are moved next to their mean (0): 350 and 10 become -10 and 10.
    const esphelm::units::UnitDef *deg = esphelm::units::find_unit("deg");
    P north[2] = {{350, 349, 351}, {10, 9, 11}};
    r = esphelm::prepare_graph(north, 2, true, deg);
    CHECK(near(north[0].mean, -10) && near(north[0].min, -11) && near(north[1].mean, 10));
    CHECK(near(r.mn, -11) && near(r.mx, 11));
  }

  // Filled from the server (ADR-0049): only the slots before the points recorded here.
  {
    const int N = sizes::HISTORY_POINTS;
    const float nan = std::nanf("");
    std::vector<ValueHistory::Point> srv(N);
    for (int k = 0; k < N; k++)
      srv[k] = {100.0f + k, 99.0f + k, 101.0f + k};
    ValueHistory b;
    std::vector<std::string> sk;
    std::vector<ValueHistory::Spec> two = {
        {"baro", "environment.outside.pressure", nullptr, 10000},
        {"hdg", "navigation.headingTrue", esphelm::units::find_unit("deg"), 10000},
    };
    b.configure(two, 0, 2, 4, false, sk);
    CHECK(b.wants_backfill(0));
    CHECK(b.wants_backfill(1));  // an angle too (ADR-0052)
    CHECK(!b.wants_backfill(7));

    // An empty window: all but the server's open point.
    CHECK(b.backfill(0, 0, srv.data()) == static_cast<size_t>(N - 1));
    CHECK(b.series(0, 0, out.data()) == static_cast<size_t>(N - 1));
    CHECK(near(out[0].mean, 100) && near(out[N - 2].mean, 100 + N - 2));
    CHECK(b.appended(0, 0) == static_cast<uint32_t>(N - 1));
    // Full now: nothing more.
    CHECK(b.backfill(0, 0, srv.data()) == 0);

    // Three points recorded here, then the server: 116 before them, ours kept and last.
    b.record(0, 5.0, 1000);
    b.tick(5000);
    b.tick(10000);
    b.tick(15000);
    CHECK(b.series(0, 1, out.data()) == 0);
    for (int k = 0; k < 3; k++)
      b.push(0, 1, {static_cast<float>(k), static_cast<float>(k), static_cast<float>(k)});
    CHECK(b.backfill(0, 1, srv.data()) == static_cast<size_t>(N - 4));
    CHECK(b.series(0, 1, out.data()) == static_cast<size_t>(N - 1));
    CHECK(near(out[0].mean, 100) && near(out[N - 5].mean, 100 + N - 5));
    CHECK(near(out[N - 4].mean, 0) && near(out[N - 2].mean, 2));

    // Gaps come along; all gaps place nothing.
    ValueHistory g;
    g.configure(two, 0, 1, 4, false, sk);
    std::vector<ValueHistory::Point> gaps(N, ValueHistory::Point{nan, nan, nan});
    CHECK(g.backfill(0, 0, gaps.data()) == 0);
    CHECK(g.series(0, 0, out.data()) == 0);
    gaps[10] = {1, 1, 1};
    CHECK(g.backfill(0, 0, gaps.data()) == 1);
    CHECK(g.series(0, 0, out.data()) == static_cast<size_t>(N - 1));
    CHECK(out[0].gap() && !out[10].gap());
    CHECK(g.backfill(0, 5, gaps.data()) == 0);  // no such window

    // Done once: kept across a reconfigure with the same tile, fresh for a new one.
    g.set_backfilled(0);
    CHECK(!g.wants_backfill(0));
    std::vector<ValueHistory::Spec> again = {two[0], {"stw", "navigation.speedThroughWater", nullptr, 10000}};
    g.configure(again, 0, 1, 4, false, sk);
    CHECK(!g.wants_backfill(0) && g.wants_backfill(1));
    // A frozen test curve is never filled.
    g.freeze(1);
    CHECK(!g.wants_backfill(1));

    // An empty answer: asked again after the delay, given up after BACKFILL_TRIES.
    ValueHistory e;
    e.configure(two, 0, 1, 4, false, sk);
    CHECK(e.backfill_due(0, 0));
    CHECK(e.backfill_later(0, 1000, 120000));
    CHECK(e.wants_backfill(0) && !e.backfill_due(0, 1000) && !e.backfill_due(0, 120999));
    CHECK(e.backfill_due(0, 121000));
    CHECK(e.backfill_later(0, 121000, 120000));
    CHECK(!e.backfill_later(0, 241000, 120000));  // the third: given up
    CHECK(!e.wants_backfill(0) && !e.backfill_filled(0));
    // The server has history again: what wasn't filled asks again at once, angles too.
    e.set_backfilled(1);
    CHECK(e.retry_unfilled() == 2);
    CHECK(e.backfill_due(0, 241001) && e.wants_backfill(1));
    e.set_backfilled(1);
    // Filled: kept done through retry_unfilled().
    CHECK(e.backfill(0, 0, srv.data()) > 0 && e.backfill_filled(0));
    e.set_backfilled(0);
    CHECK(e.retry_unfilled() == 1 && !e.wants_backfill(0));  // only the angle, never filled
    // A layout applied later in the same loop() than its `now` was read: the new windows start
    // a few ms after the tick's `now`. Nothing is due; before, the unsigned difference wrapped
    // and closed a whole ring of gaps, leaving the server no room (a new graph never filled).
    ValueHistory late;
    late.configure(two, 50005, 3, 4, false, sk);
    late.tick(50000);
    CHECK(late.appended(0, 0) == 0 && late.appended(0, 2) == 0);
    CHECK(late.backfill(0, 0, srv.data()) == static_cast<size_t>(N - 1));
    late.tick(50005 + 5000);  // a point later: one closed, as usual
    CHECK(late.appended(0, 0) == static_cast<uint32_t>(N - 1) + 1);

    // Gaps recorded here are filled from the server (ADR-0052); values recorded here win.
    {
      ValueHistory r;
      r.configure(two, 0, 1, 4, false, sk);
      r.push(0, 0, {7, 7, 7});
      r.push(0, 0, {nan, nan, nan});
      r.push(0, 0, {nan, nan, nan});
      r.push(0, 0, {8, 8, 8});
      // Own points, oldest first: 7, gap, gap, 8; the server's matching points are N-5..N-2.
      CHECK(r.backfill(0, 0, srv.data()) == static_cast<size_t>(N - 5) + 2);
      CHECK(r.series(0, 0, out.data()) == static_cast<size_t>(N - 1));
      CHECK(near(out[N - 5].mean, 7) && near(out[N - 2].mean, 8));
      CHECK(near(out[N - 4].mean, 100 + N - 4) && near(out[N - 3].mean, 100 + N - 3));
      // Nothing left to fill: no more points, no redraw.
      const uint32_t before = r.appended(0, 0);
      CHECK(r.backfill(0, 0, srv.data()) == 0 && r.appended(0, 0) == before);
      // A server gap leaves the own gap; a full window still takes the server's values for gaps.
      ValueHistory f;
      f.configure(two, 0, 1, 4, false, sk);
      for (int k = 0; k < N; k++)
        f.push(0, 0, k == N - 3 || k == N - 1 ? ValueHistory::Point{nan, nan, nan} : ValueHistory::Point{1, 1, 1});
      std::vector<ValueHistory::Point> holes = srv;
      holes[N - 2] = {nan, nan, nan};  // matches the newest own point
      CHECK(f.backfill(0, 0, holes.data()) == 1);
      CHECK(f.series(0, 0, out.data()) == static_cast<size_t>(N));
      CHECK(near(out[N - 3].mean, 100 + N - 4) && out[N - 1].gap());
    }

    // request_refill(): only entries with a gap, never frozen ones, after the delay.
    {
      ValueHistory q;
      std::vector<ValueHistory::Spec> three = {two[0], two[1], {"stw", "navigation.speedThroughWater", nullptr, 10000}};
      q.configure(three, 0, 1, 4, false, sk);
      for (size_t k = 0; k < 3; k++)
        q.set_backfilled(k);
      q.push(0, 0, {1, 1, 1});
      q.push(0, 0, {nan, nan, nan});
      q.push(1, 0, {nan, nan, nan});
      q.push(2, 0, {2, 2, 2});
      q.freeze(1);
      CHECK(q.request_refill(5000, 90000) == 1);
      CHECK(q.wants_backfill(0) && !q.backfill_due(0, 94999) && q.backfill_due(0, 95000));
      CHECK(!q.wants_backfill(1) && !q.wants_backfill(2));
    }

    // The timer wraps like millis().
    ValueHistory w;
    w.configure(two, 0, 1, 4, false, sk);
    CHECK(w.backfill_later(0, 0xFFFFFF00u, 0x200));
    CHECK(!w.backfill_due(0, 0xFFFFFFF0u) && w.backfill_due(0, 0x100u));
  }

  std::printf("%d failures\n", failures);
  return failures == 0 ? 0 : 1;
}
