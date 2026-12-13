#pragma once
// History from the server (ADR-0049): the plugin's answer to
// GET /signalk/v1/api/esphelm/devices/<id>/history/<key>?windows=N, the recorded value's last
// windows resampled to this display's grid:
//   {"key": "<key>", "windows": [[[mean, min, max] | null, ... HISTORY_POINTS], ... N]}
// in SI units. Untrusted input: read by a small strict parser straight into the caller's points
// (no JSON document: 360 points would take ~20 KB of ArduinoJson slots on a board without
// PSRAM). Anything else than exactly that shape, the asked key and N windows, finite numbers
// and at most HISTORY_BACKFILL_MAX_BODY bytes refuses the whole answer. Pure C++, so g++ tests
// it on the host against packages/schema/fixtures/history-backfill.cases.json.

#include <cmath>
#include <cstddef>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <string>

#include "esphelm_sizes.h"
#include "esphelm_units.h"
#include "value_history.h"

namespace esphelm {

namespace backfill_detail {

struct Reader {
  const char *p;
  const char *end;

  void ws() {
    while (this->p < this->end && (*this->p == ' ' || *this->p == '\n' || *this->p == '\r' || *this->p == '\t'))
      this->p++;
  }
  bool eat(char c) {
    this->ws();
    if (this->p < this->end && *this->p == c) {
      this->p++;
      return true;
    }
    return false;
  }
  bool peek(char c) {
    this->ws();
    return this->p < this->end && *this->p == c;
  }
  bool word(const char *w) {
    this->ws();
    const size_t n = std::strlen(w);
    if (static_cast<size_t>(this->end - this->p) < n || std::strncmp(this->p, w, n) != 0)
      return false;
    this->p += n;
    return true;
  }
  /// A JSON string of printable ASCII without escapes (keys and ids never need them).
  bool string(std::string &out, size_t max) {
    if (!this->eat('"'))
      return false;
    out.clear();
    while (this->p < this->end && *this->p != '"') {
      const char c = *this->p++;
      if (c == '\\' || static_cast<unsigned char>(c) < 0x20 || static_cast<unsigned char>(c) > 0x7e ||
          out.size() >= max)
        return false;
      out.push_back(c);
    }
    return this->eat('"');
  }
  /// A JSON number (only its grammar: no NaN, Infinity, hex or leading +), finite as a double.
  bool number(double &out) {
    this->ws();
    const char *s = this->p;
    const char *q = s;
    if (q < this->end && *q == '-')
      q++;
    if (q >= this->end || *q < '0' || *q > '9')
      return false;
    if (*q == '0')
      q++;
    else
      while (q < this->end && *q >= '0' && *q <= '9')
        q++;
    if (q < this->end && *q == '.') {
      q++;
      if (q >= this->end || *q < '0' || *q > '9')
        return false;
      while (q < this->end && *q >= '0' && *q <= '9')
        q++;
    }
    if (q < this->end && (*q == 'e' || *q == 'E')) {
      q++;
      if (q < this->end && (*q == '+' || *q == '-'))
        q++;
      if (q >= this->end || *q < '0' || *q > '9')
        return false;
      while (q < this->end && *q >= '0' && *q <= '9')
        q++;
    }
    char buf[40];
    const size_t n = static_cast<size_t>(q - s);
    if (n >= sizeof(buf))
      return false;
    std::memcpy(buf, s, n);
    buf[n] = '\0';
    out = std::strtod(buf, nullptr);
    this->p = q;
    return std::isfinite(out);
  }
};

}  // namespace backfill_detail

/// Reads a history answer for series `key` with exactly `windows` windows into `out`
/// (windows * HISTORY_POINTS points, oldest first per window, in `unit`'s display units; a gap
/// is NaN). False, with the reason in `why`, if the answer is anything else.
/// Angles (`unit` wraps, ADR-0052): the mean is wrapped into the unit's range and min and max,
/// which the plugin sends unwrapped around the mean, are moved by the same whole turns, as
/// ValueHistory stores the points it records.
inline bool parse_history_backfill(const char *body, size_t len, const std::string &key, int windows,
                                   const units::UnitDef *unit, ValueHistory::Point *out, const char *&why) {
  using backfill_detail::Reader;
  why = "";
  if (windows < 1 || windows > sizes::HISTORY_WINDOWS) {
    why = "bad window count";
    return false;
  }
  if (len > static_cast<size_t>(sizes::HISTORY_BACKFILL_MAX_BODY)) {
    why = "too large";
    return false;
  }
  const float nan = std::numeric_limits<float>::quiet_NaN();
  const auto conv = [unit](double si) { return static_cast<float>(unit != nullptr ? units::to_display(si, *unit) : si); };
  Reader r{body, body + len};
  bool have_key = false, have_windows = false;
  if (!r.eat('{')) {
    why = "not an object";
    return false;
  }
  for (bool first = true;; first = false) {
    if (r.eat('}'))
      break;
    if (!first && !r.eat(',')) {
      why = "malformed object";
      return false;
    }
    std::string name;
    if (!r.string(name, 16) || !r.eat(':')) {
      why = "malformed object";
      return false;
    }
    if (name == "key" && !have_key) {
      std::string got;
      if (!r.string(got, 160)) {
        why = "bad key";
        return false;
      }
      if (got != key) {
        why = "another key";
        return false;
      }
      have_key = true;
    } else if (name == "windows" && !have_windows) {
      if (!r.eat('[')) {
        why = "windows is not an array";
        return false;
      }
      for (int w = 0;; w++) {
        if (w == 0 && r.peek(']')) {
          why = "no windows";
          return false;
        }
        if (w >= windows) {
          why = "too many windows";
          return false;
        }
        if (!r.eat('[')) {
          why = "a window is not an array";
          return false;
        }
        for (int i = 0; i < sizes::HISTORY_POINTS; i++) {
          if (i > 0 && !r.eat(',')) {
            why = "a window is short";
            return false;
          }
          ValueHistory::Point &pt = out[static_cast<size_t>(w) * sizes::HISTORY_POINTS + i];
          if (r.word("null")) {
            pt = {nan, nan, nan};
            continue;
          }
          double v[3];
          if (!r.eat('[') || !r.number(v[0]) || !r.eat(',') || !r.number(v[1]) || !r.eat(',') || !r.number(v[2]) ||
              !r.eat(']')) {
            why = "a point is not three numbers";
            return false;
          }
          if (unit != nullptr && unit->has_wrap) {
            const double linear = v[0] * unit->factor + unit->offset;
            const double turn = units::to_display(v[0], *unit) - linear;  // whole turns
            pt = {static_cast<float>(linear + turn), static_cast<float>(v[1] * unit->factor + unit->offset + turn),
                  static_cast<float>(v[2] * unit->factor + unit->offset + turn)};
          } else {
            pt = {conv(v[0]), conv(v[1]), conv(v[2])};
          }
        }
        if (!r.eat(']')) {
          why = "a window is long";
          return false;
        }
        if (r.eat(']')) {
          if (w + 1 != windows) {
            why = "too few windows";
            return false;
          }
          break;
        }
        if (!r.eat(',')) {
          why = "malformed windows";
          return false;
        }
      }
      have_windows = true;
    } else {
      why = "unknown field";
      return false;
    }
  }
  r.ws();
  if (r.p != r.end) {
    why = "trailing text";
    return false;
  }
  if (!have_key || !have_windows) {
    why = "missing field";
    return false;
  }
  return true;
}

}  // namespace esphelm
