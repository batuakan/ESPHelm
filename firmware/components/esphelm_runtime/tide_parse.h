#pragma once
// The plugin's tide answer (ADR-0057), GET /signalk/v1/api/esphelm/devices/<id>/tide:
//   {"updated": "<ISO 8601>", "station": "Test Harbour", "datum": "LAT", "start": "<ISO 8601>",
//    "step": 900, "levels": [m, ... 2 to 256], "extremes": [{"time": "<ISO>", "level": m,
//    "high": true}, ... at most 16]}
// Untrusted input: anything else than that shape (a time that isn't one, a step outside 60..3600,
// too few or too many levels, a level or an extreme not of its type, text too long or not
// printable ASCII, more than TIDE_MAX_BODY bytes) refuses the whole answer, and the display keeps
// the one it has. Fields it doesn't know are ignored, so a newer plugin can add some. Built with
// ArduinoJson, tested on the host by g++ (firmware/test/tide.cpp.test.ts against
// packages/schema/fixtures/tide.cases.json).

#include <cmath>
#include <cstring>

#include <ArduinoJson.h>

#include "esphelm_clock.h"
#include "esphelm_sizes.h"
#include "esphelm_tide.h"

namespace esphelm {
namespace tide {

namespace parse_detail {

/// A time field: an ISO 8601 date-time with a zone.
inline bool time_field(ArduinoJson::JsonVariantConst v, int64_t &out) {
  return v.is<const char *>() && wallclock::parse_iso_utc(v.as<const char *>(), out);
}

/// An optional text field of at most `max` printable ASCII characters, copied into `out`.
inline bool text_field(ArduinoJson::JsonVariantConst v, char *out, size_t max) {
  if (v.isNull())
    return true;
  if (!v.is<const char *>())
    return false;
  const char *t = v.as<const char *>();
  const size_t n = std::strlen(t);
  if (n > max)
    return false;
  for (size_t i = 0; i < n; i++)
    if (t[i] < 0x20 || t[i] > 0x7E)
      return false;
  std::memcpy(out, t, n + 1);
  return true;
}

/// A finite number.
inline bool number(ArduinoJson::JsonVariantConst v, float &out) {
  if (!v.is<double>())
    return false;
  const double d = v.as<double>();
  if (!std::isfinite(d))
    return false;
  out = static_cast<float>(d);
  return true;
}

}  // namespace parse_detail

/// Parse an answer into `out` (about 1.3 KB: pass one that isn't on a small stack); false (with
/// `why`) refuses it, and `out` is then not to be used.
inline bool parse(const char *body, size_t len, Data &out, const char *&why) {
  using namespace parse_detail;
  out = Data{};
  if (len > static_cast<size_t>(sizes::TIDE_MAX_BODY)) {
    why = "too large";
    return false;
  }
  ArduinoJson::JsonDocument doc;
  if (ArduinoJson::deserializeJson(doc, body, len) != ArduinoJson::DeserializationError::Ok) {
    why = "not JSON";
    return false;
  }
  if (!doc.is<ArduinoJson::JsonObjectConst>()) {
    why = "not an object";
    return false;
  }
  if (!time_field(doc["updated"], out.updated)) {
    why = "no updated";
    return false;
  }
  if (!time_field(doc["start"], out.start)) {
    why = "no start";
    return false;
  }
  ArduinoJson::JsonVariantConst step = doc["step"];
  if (!step.is<int>() || step.as<int>() < 60 || step.as<int>() > 3600) {
    why = "a bad step";
    return false;
  }
  out.step = step.as<int>();
  if (!text_field(doc["station"], out.station, sizes::TIDE_STATION_MAX)) {
    why = "a bad station";
    return false;
  }
  if (!text_field(doc["datum"], out.datum, sizeof(out.datum) - 1)) {
    why = "a bad datum";
    return false;
  }
  ArduinoJson::JsonVariantConst levels = doc["levels"];
  if (!levels.is<ArduinoJson::JsonArrayConst>()) {
    why = "no levels";
    return false;
  }
  ArduinoJson::JsonArrayConst list = levels.as<ArduinoJson::JsonArrayConst>();
  if (list.size() < 2 || list.size() > static_cast<size_t>(sizes::TIDE_MAX_LEVELS)) {
    why = "too few or too many levels";
    return false;
  }
  for (ArduinoJson::JsonVariantConst v : list) {
    if (!number(v, out.levels[out.count])) {
      why = "a level is not a number";
      return false;
    }
    out.count++;
  }
  ArduinoJson::JsonVariantConst extremes = doc["extremes"];
  if (!extremes.is<ArduinoJson::JsonArrayConst>()) {
    why = "no extremes";
    return false;
  }
  ArduinoJson::JsonArrayConst marks = extremes.as<ArduinoJson::JsonArrayConst>();
  if (marks.size() > static_cast<size_t>(sizes::TIDE_MAX_EXTREMES)) {
    why = "too many extremes";
    return false;
  }
  for (ArduinoJson::JsonVariantConst v : marks) {
    Extreme &e = out.extremes[out.extreme_count];
    if (!v.is<ArduinoJson::JsonObjectConst>() || !time_field(v["time"], e.time) || !number(v["level"], e.level) ||
        !v["high"].is<bool>()) {
      why = "a bad extreme";
      return false;
    }
    e.high = v["high"].as<bool>();
    out.extreme_count++;
  }
  return true;
}

}  // namespace tide
}  // namespace esphelm
