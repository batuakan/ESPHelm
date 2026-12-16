#pragma once
// The plugin's forecast answer (ADR-0055), GET /signalk/v1/api/esphelm/devices/<id>/forecast:
//   {"updated": "<ISO 8601>", "days": [{"date": "YYYY-MM-DD", "icon": "rainy", "text": "Light rain",
//     "low": K, "high": K, "wind": m/s, "gust": m/s, "dir": rad, "rain": m}, ... at most 7]}
// Untrusted input: anything else than that shape (a missing date, an unknown icon, a number as
// text, text too long or not printable ASCII, too many days, more than FORECAST_MAX_BODY bytes)
// refuses the whole answer and the display keeps the one it has. Fields it doesn't know are
// ignored, so a newer plugin can add some. Built with ArduinoJson, tested on the host by g++
// (firmware/test/forecast.cpp.test.ts against packages/schema/fixtures/forecast.cases.json).

#include <cmath>
#include <cstring>
#include <string>

#include <ArduinoJson.h>

#include "esphelm_clock.h"
#include "esphelm_forecast.h"
#include "esphelm_sizes.h"

namespace esphelm {
namespace forecast {

namespace parse_detail {

/// An optional number field: absent leaves NAN; present must be a number.
inline bool number(ArduinoJson::JsonObjectConst day, const char *key, float &out) {
  ArduinoJson::JsonVariantConst v = day[key];
  if (v.isNull())
    return true;
  if (!v.is<double>())
    return false;
  const double d = v.as<double>();
  if (!std::isfinite(d))
    return false;
  out = static_cast<float>(d);
  return true;
}

}  // namespace parse_detail

/// Parse an answer into `out`; false (with `why`) refuses it and leaves `out` unchanged.
inline bool parse(const char *body, size_t len, Data &out, const char *&why) {
  using namespace parse_detail;
  if (len > static_cast<size_t>(sizes::FORECAST_MAX_BODY)) {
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
  ArduinoJson::JsonVariantConst updated = doc["updated"];
  ArduinoJson::JsonVariantConst days = doc["days"];
  if (!updated.is<const char *>()) {
    why = "no updated";
    return false;
  }
  if (!days.is<ArduinoJson::JsonArrayConst>()) {
    why = "no days";
    return false;
  }
  ArduinoJson::JsonArrayConst list = days.as<ArduinoJson::JsonArrayConst>();
  if (list.size() > static_cast<size_t>(sizes::FORECAST_MAX_DAYS)) {
    why = "too many days";
    return false;
  }
  Data data;
  int64_t at = 0;
  if (wallclock::parse_iso_utc(updated.as<const char *>(), at))
    data.updated = at;
  for (ArduinoJson::JsonVariantConst v : list) {
    if (!v.is<ArduinoJson::JsonObjectConst>()) {
      why = "a day is not an object";
      return false;
    }
    ArduinoJson::JsonObjectConst o = v.as<ArduinoJson::JsonObjectConst>();
    Day &d = data.days[data.count];
    ArduinoJson::JsonVariantConst date = o["date"];
    int64_t days_n;
    if (!date.is<const char *>() || !date_days(date.as<const char *>(), days_n)) {
      why = "a bad date";
      return false;
    }
    std::memcpy(d.date, date.as<const char *>(), 10);
    d.date[10] = '\0';
    ArduinoJson::JsonVariantConst icon = o["icon"];
    if (!icon.isNull()) {
      if (!icon.is<const char *>() || (d.icon = icon_named(icon.as<const char *>())) == weather_shapes::NONE) {
        why = "an unknown icon";
        return false;
      }
    }
    ArduinoJson::JsonVariantConst text = o["text"];
    if (!text.isNull()) {
      if (!text.is<const char *>()) {
        why = "text is not text";
        return false;
      }
      const char *t = text.as<const char *>();
      const size_t n = std::strlen(t);
      if (n > weather::DESCRIPTION_MAX) {
        why = "text too long";
        return false;
      }
      for (size_t i = 0; i < n; i++) {
        if (t[i] < 0x20 || t[i] > 0x7E) {
          why = "text not printable ASCII";
          return false;
        }
      }
      std::memcpy(d.text, t, n + 1);
    }
    if (!number(o, "low", d.low) || !number(o, "high", d.high) || !number(o, "wind", d.wind) ||
        !number(o, "gust", d.gust) || !number(o, "dir", d.dir) || !number(o, "rain", d.rain)) {
      why = "a value is not a number";
      return false;
    }
    data.count++;
  }
  out = data;
  return true;
}

}  // namespace forecast
}  // namespace esphelm
