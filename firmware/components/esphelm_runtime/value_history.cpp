#include "value_history.h"

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <limits>

#ifdef USE_ESP32_FRAMEWORK_ESP_IDF
#include <esp_heap_caps.h>
#endif

namespace esphelm {

// Without PSRAM, leave this much internal RAM free after a history buffer (Wi-Fi, LVGL, pages).
static const size_t MIN_FREE_INTERNAL = 48 * 1024;

static void free_points(ValueHistory::Point *p) { std::free(p); }

static ValueHistory::Point *alloc_points(size_t count, bool psram) {
  const size_t bytes = count * sizeof(ValueHistory::Point);
#ifdef USE_ESP32_FRAMEWORK_ESP_IDF
  if (psram)
    return static_cast<ValueHistory::Point *>(heap_caps_malloc(bytes, MALLOC_CAP_SPIRAM));
  if (heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT) < bytes + MIN_FREE_INTERNAL)
    return nullptr;
  return static_cast<ValueHistory::Point *>(heap_caps_malloc(bytes, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT));
#else
  (void) psram;
  (void) MIN_FREE_INTERNAL;
  return static_cast<ValueHistory::Point *>(std::malloc(bytes));
#endif
}

void ValueHistory::configure(const std::vector<Spec> &specs, uint32_t now, int windows, size_t max_tiles, bool psram,
                             std::vector<std::string> &skipped) {
  if (windows < 1)
    windows = 1;
  if (windows > sizes::HISTORY_WINDOWS)
    windows = sizes::HISTORY_WINDOWS;
  if (windows != this->windows_)
    this->entries_.clear();  // a different ring layout: nothing to keep
  this->windows_ = windows;

  std::vector<Entry> old = std::move(this->entries_);
  this->entries_.clear();
  this->entries_.reserve(std::min(specs.size(), max_tiles));
  for (const Spec &spec : specs) {
    if (this->find(spec.id) >= 0)
      continue;  // ids are unique in a valid layout
    if (this->entries_.size() >= max_tiles) {
      skipped.push_back(spec.id);
      continue;
    }
    Entry *kept = nullptr;
    for (Entry &o : old) {
      if (o.block && o.spec.id == spec.id && o.spec.path == spec.path && o.spec.unit == spec.unit) {
        kept = &o;
        break;
      }
    }
    if (kept != nullptr) {
      this->entries_.push_back(std::move(*kept));
      this->entries_.back().spec.stale_ms = spec.stale_ms;
      continue;
    }
    Point *block = alloc_points(static_cast<size_t>(windows) * sizes::HISTORY_POINTS, psram);
    if (block == nullptr) {
      skipped.push_back(spec.id);
      continue;
    }
    Entry e;
    e.spec = spec;
    e.block = std::unique_ptr<Point[], void (*)(Point *)>(block, free_points);
    for (int w = 0; w < windows; w++) {
      e.win[w].ring = block + static_cast<size_t>(w) * sizes::HISTORY_POINTS;
      e.win[w].start_ms = now;
    }
    this->entries_.push_back(std::move(e));
  }
}

void ValueHistory::clear() { this->entries_.clear(); }

int ValueHistory::find(const std::string &id) const {
  for (size_t i = 0; i < this->entries_.size(); i++) {
    if (this->entries_[i].spec.id == id)
      return static_cast<int>(i);
  }
  return -1;
}

void ValueHistory::record(size_t i, double value, uint32_t now) {
  if (i >= this->entries_.size() || !std::isfinite(value))
    return;
  Entry &e = this->entries_[i];
  const float v = static_cast<float>(value);
  e.has_last = true;
  e.last = v;
  e.last_ms = now;
  if (e.frozen)
    return;
  const bool circ = circular_(e.spec);
  for (int w = 0; w < this->windows_; w++) {
    Window &win = e.win[w];
    if (circ) {
      // min and max are kept as offsets from the first value, the shorter way round.
      const units::UnitDef &u = *e.spec.unit;
      if (win.n == 0)
        win.first = v;
      const float off = static_cast<float>(unwrap_around(v, win.first, u.wrap_min, u.wrap_max) - win.first);
      win.min = win.n == 0 ? off : std::min(win.min, off);
      win.max = win.n == 0 ? off : std::max(win.max, off);
      const double turn = circular_turn(v, u.wrap_min, u.wrap_max);
      win.sum_sin += std::sin(turn);
      win.sum_cos += std::cos(turn);
    } else if (win.n == 0) {
      win.min = v;
      win.max = v;
    } else {
      win.min = std::min(win.min, v);
      win.max = std::max(win.max, v);
    }
    win.sum += v;
    win.n++;
  }
}

void ValueHistory::append_(Window &w, const Point &p) {
  w.ring[w.head] = p;
  w.head = static_cast<uint16_t>((w.head + 1) % sizes::HISTORY_POINTS);
  w.appended++;
  if (w.count < sizes::HISTORY_POINTS)
    w.count++;
}

void ValueHistory::close_(Entry &e, Window &w, uint32_t end_ms) {
  Point p;
  if (w.n > 0 && circular_(e.spec)) {
    const units::UnitDef &u = *e.spec.unit;
    double mean = circular_from_sums(w.sum_sin, w.sum_cos, w.n, u.wrap_min, u.wrap_max);
    if (mean != mean)
      mean = w.first;  // they cancelled out: no direction, keep the first
    // The mean as seen from the first value, to turn the offsets into angles around the mean.
    const double near = unwrap_around(mean, w.first, u.wrap_min, u.wrap_max);
    p = {static_cast<float>(mean), static_cast<float>(mean + (w.first + w.min - near)),
         static_cast<float>(mean + (w.first + w.max - near))};
  } else if (w.n > 0) {
    p = {static_cast<float>(w.sum / w.n), w.min, w.max};
  } else if (e.has_last && end_ms - e.last_ms <= e.spec.stale_ms) {
    // No value in this point but the last one is still fresh: SignalK may send only changes.
    p = {e.last, e.last, e.last};
  } else {
    const float nan = std::numeric_limits<float>::quiet_NaN();
    p = {nan, nan, nan};
  }
  append_(w, p);
  w.sum = 0;
  w.n = 0;
  w.sum_sin = 0;
  w.sum_cos = 0;
}

bool ValueHistory::tick(uint32_t now) {
  bool closed = false;
  for (Entry &e : this->entries_) {
    if (e.frozen)
      continue;
    for (int wi = 0; wi < this->windows_; wi++) {
      Window &w = e.win[wi];
      const uint32_t period = point_ms(wi);
      int guard = 0;
      // Signed: a window started after `now` (a layout applied later in the same loop() as
      // `now` was read) is not due; unsigned it wrapped and closed a whole ring of gaps at once.
      while (static_cast<int32_t>(now - w.start_ms) >= static_cast<int32_t>(period)) {
        if (guard++ == sizes::HISTORY_POINTS) {
          w.start_ms = now;  // far behind (the loop stalled): the whole ring is fresh already
          break;
        }
        close_(e, w, w.start_ms + period);
        w.start_ms += period;
        closed = true;
      }
    }
  }
  return closed;
}

void ValueHistory::push(size_t i, int window, const Point &p) {
  if (i < this->entries_.size() && window >= 0 && window < this->windows_)
    append_(this->entries_[i].win[window], p);
}

size_t ValueHistory::backfill(size_t i, int window, const Point *pts) {
  if (i >= this->entries_.size() || window < 0 || window >= this->windows_ || pts == nullptr)
    return 0;
  Window &w = this->entries_[i].win[window];
  const int n = sizes::HISTORY_POINTS;
  const int count = static_cast<int>(w.count);
  size_t valued = 0;
  // The server's last point is the one still open here, so the point recorded here `a` points
  // before the newest closed one is the server's n - 2 - a. A gap recorded here (no value came:
  // the stream was down, the value stale) takes the server's point (ADR-0052); a value recorded
  // here always wins.
  uint32_t replaced = 0;
  for (int a = 0; a < count && n - 2 - a >= 0; a++) {
    Point &own = w.ring[(static_cast<int>(w.head) - 1 - a + 2 * n) % n];
    const Point &srv = pts[n - 2 - a];
    if (own.gap() && !srv.gap()) {
      own = srv;
      replaced++;
    }
  }
  valued += replaced;
  // Before the points recorded here: the server's [0, n - 1 - count), placed only if one of them
  // has a value (else the window is left as it is).
  const int fill = n - 1 - count;
  size_t older = 0;
  for (int k = 0; k < fill; k++) {
    if (!pts[k].gap())
      older++;
  }
  if (older > 0) {
    // The free slots just before the oldest point recorded here (count + fill <= n).
    const int oldest = (static_cast<int>(w.head) - count - fill + 2 * n) % n;
    for (int k = 0; k < fill; k++)
      w.ring[(oldest + k) % n] = pts[k];
    w.count = static_cast<uint16_t>(w.count + fill);
    w.appended += static_cast<uint32_t>(fill);
    valued += older;
  }
  w.appended += replaced;  // graphs redraw
  if (valued > 0)
    this->entries_[i].filled = true;
  return valued;
}

size_t ValueHistory::request_refill(uint32_t now, uint32_t delay_ms) {
  size_t asked = 0;
  for (Entry &e : this->entries_) {
    if (e.frozen)
      continue;
    bool gap = false;
    for (int wi = 0; wi < this->windows_ && !gap; wi++) {
      const Window &w = e.win[wi];
      for (uint16_t k = 0; k < w.count && !gap; k++)
        gap = w.ring[(w.head + sizes::HISTORY_POINTS - 1 - k) % sizes::HISTORY_POINTS].gap();
    }
    if (!gap)
      continue;
    e.backfilled = false;
    e.backfill_tries = 0;
    e.backfill_after_ms = now + delay_ms;
    asked++;
  }
  return asked;
}

size_t ValueHistory::series(size_t i, int window, Point *out) const {
  if (i >= this->entries_.size() || window < 0 || window >= this->windows_)
    return 0;
  const Window &w = this->entries_[i].win[window];
  const size_t first = (w.head + sizes::HISTORY_POINTS - w.count) % sizes::HISTORY_POINTS;
  for (size_t k = 0; k < w.count; k++)
    out[k] = w.ring[(first + k) % sizes::HISTORY_POINTS];
  return w.count;
}

size_t ValueHistory::bytes() const {
  return this->entries_.size() * static_cast<size_t>(this->windows_) * sizes::HISTORY_POINTS * sizeof(Point);
}

GraphRange prepare_graph(ValueHistory::Point *points, size_t n, bool circular, const units::UnitDef *unit) {
  if (circular && unit != nullptr) {
    double s = 0, c = 0;
    uint32_t count = 0;
    for (size_t k = 0; k < n; k++) {
      if (points[k].gap())
        continue;
      const double turn = circular_turn(points[k].mean, unit->wrap_min, unit->wrap_max);
      s += std::sin(turn);
      c += std::cos(turn);
      count++;
    }
    const double centre = circular_from_sums(s, c, count, unit->wrap_min, unit->wrap_max);
    for (size_t k = 0; centre == centre && k < n; k++) {
      auto &p = points[k];
      if (p.gap())
        continue;
      const float shift = static_cast<float>(unwrap_around(p.mean, centre, unit->wrap_min, unit->wrap_max) - p.mean);
      p = {p.mean + shift, p.min + shift, p.max + shift};
    }
  }
  GraphRange r;
  for (size_t k = 0; k < n; k++) {
    const auto &p = points[k];
    if (p.gap())
      continue;
    r.mn = r.valid == 0 ? p.min : std::min(r.mn, p.min);
    r.mx = r.valid == 0 ? p.max : std::max(r.mx, p.max);
    r.valid++;
  }
  if (r.valid < 2)
    return r;
  const double span = static_cast<double>(r.mx) - r.mn;
  if (span < 1e-6) {
    r.lo = r.mn - 1.0;
    r.hi = r.mx + 1.0;
  } else {
    r.lo = r.mn - span * 0.1;
    r.hi = r.mx + span * 0.1;
  }
  return r;
}

}  // namespace esphelm
