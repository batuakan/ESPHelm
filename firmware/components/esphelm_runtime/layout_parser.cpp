#include "layout_parser.h"
#include "esphelm_alarm_age.h"

#include <cmath>
#include <cstring>
#include <limits>
#include <utility>

#include "esphelm_sizes.h"
#include "esphelm_tank.h"

// Mirrors packages/schema/src/validate.ts: structural checks first (dispatching on page `kind`
// and tile `type`, so each problem is reported once at the field that is wrong), then
// semantic checks only if the structure is valid. Error codes are the same string literals.

namespace esphelm {
namespace {

using ArduinoJson::JsonArrayConst;
using ArduinoJson::JsonObjectConst;
using ArduinoJson::JsonPairConst;
using ArduinoJson::JsonString;
using ArduinoJson::JsonVariantConst;

class Checker {
 public:
  explicit Checker(const ParserLimits &limits) : limits_(limits) {}

  std::vector<ParseError> errors;

  void add(const std::string &pointer, const char *code) {
    for (const auto &e : this->errors) {
      if (e.pointer == pointer && std::strcmp(e.code, code) == 0)
        return;
    }
    if (this->errors.size() < this->limits_.max_errors)
      this->errors.push_back(ParseError{pointer, code});
  }

  const ParserLimits &limits() const { return this->limits_; }

 private:
  const ParserLimits &limits_;
};

bool has(JsonObjectConst obj, const char *key) {
  for (JsonPairConst kv : obj) {
    if (std::strcmp(kv.key().c_str(), key) == 0)
      return true;
  }
  return false;
}

bool is_number(JsonVariantConst v) { return v.is<double>() && !v.is<bool>(); }

/// JSON Schema "integer": any number with no fractional part (2.0 counts).
bool as_integer(JsonVariantConst v, long long &out) {
  if (!is_number(v))
    return false;
  double d = v.as<double>();
  if (!std::isfinite(d) || std::floor(d) != d || std::fabs(d) > 9.0e15)
    return false;
  out = static_cast<long long>(d);
  return true;
}

// ---- Primitive patterns (hand-written; std::regex is too heavy for a microcontroller) ----

bool valid_id(const char *s, size_t n) {
  if (n == 0)
    return false;
  for (size_t i = 0; i < n; i++) {
    char c = s[i];
    bool alnum = (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9');
    if (!(alnum || (i > 0 && (c == '_' || c == '-'))))
      return false;
  }
  return true;
}

/// Printable ASCII plus U+00B0 (UTF-8 C2 B0): the glyphs compiled into the firmware fonts.
/// SignalK chart identifier: [A-Za-z0-9][A-Za-z0-9._-]* (it ends up in a URL path).
bool valid_chart_id(const char *s, size_t n) {
  if (n == 0)
    return false;
  for (size_t i = 0; i < n; i++) {
    char c = s[i];
    bool alnum = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9');
    if (!(alnum || (i > 0 && (c == '.' || c == '_' || c == '-'))))
      return false;
  }
  return true;
}

bool valid_label(const char *s, size_t n) {
  for (size_t i = 0; i < n; i++) {
    auto c = static_cast<unsigned char>(s[i]);
    if (c >= 0x20 && c <= 0x7E)
      continue;
    if (c == 0xC2 && i + 1 < n && static_cast<unsigned char>(s[i + 1]) == 0xB0) {
      i++;
      continue;
    }
    return false;
  }
  return true;
}

/// Dot-separated segments of [A-Za-z0-9_-], no wildcards.
bool valid_path(const char *s, size_t n) {
  bool segment_empty = true;
  for (size_t i = 0; i < n; i++) {
    char c = s[i];
    if (c == '.') {
      if (segment_empty)
        return false;
      segment_empty = true;
      continue;
    }
    bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '-';
    if (!ok)
      return false;
    segment_empty = false;
  }
  return !segment_empty;
}

enum class StrKind { PLAIN, ID, LABEL, PATH, CHART_ID };

/// Optional/required string field. Returns true and sets `out` only if present and valid.
bool string_field(Checker &chk, JsonObjectConst obj, const std::string &ptr, const char *key, bool required,
                  StrKind kind, std::string &out) {
  const std::string fp = ptr + "/" + key;
  if (!has(obj, key)) {
    if (required)
      chk.add(fp, "MISSING_FIELD");
    return false;
  }
  JsonVariantConst v = obj[key];
  if (!v.is<JsonString>()) {
    chk.add(fp, "INVALID_TYPE");
    return false;
  }
  JsonString s = v.as<JsonString>();
  bool ok = true;
  switch (kind) {
    case StrKind::ID:
      ok = valid_id(s.c_str(), s.size());
      if (!ok)
        chk.add(fp, "INVALID_ID");
      break;
    case StrKind::LABEL:
      ok = valid_label(s.c_str(), s.size());
      if (!ok)
        chk.add(fp, "INVALID_LABEL");
      break;
    case StrKind::PATH:
      ok = valid_path(s.c_str(), s.size());
      if (!ok)
        chk.add(fp, "INVALID_PATH");
      break;
    case StrKind::CHART_ID:
      ok = valid_chart_id(s.c_str(), s.size());
      if (!ok)
        chk.add(fp, "INVALID_ID");
      break;
    case StrKind::PLAIN:
      break;
  }
  if (!ok)
    return false;
  if (s.size() > chk.limits().max_string) {
    chk.add(fp, "CAPACITY_EXCEEDED");
    return false;
  }
  out.assign(s.c_str(), s.size());
  return true;
}

/// Integer field with a minimum (and optional maximum).
bool int_field(Checker &chk, JsonObjectConst obj, const std::string &ptr, const char *key, bool required,
               long long min, long long max, long long &out) {
  const std::string fp = ptr + "/" + key;
  if (!has(obj, key)) {
    if (required)
      chk.add(fp, "MISSING_FIELD");
    return false;
  }
  if (!as_integer(obj[key], out)) {
    chk.add(fp, "INVALID_TYPE");
    return false;
  }
  if (out < min || out > max) {
    chk.add(fp, "OUT_OF_RANGE");
    return false;
  }
  return true;
}

bool number_field(Checker &chk, JsonObjectConst obj, const std::string &ptr, const char *key, bool required,
                  double &out) {
  const std::string fp = ptr + "/" + key;
  if (!has(obj, key)) {
    if (required)
      chk.add(fp, "MISSING_FIELD");
    return false;
  }
  if (!is_number(obj[key])) {
    chk.add(fp, "INVALID_TYPE");
    return false;
  }
  out = obj[key].as<double>();
  return true;
}

/// A union of string literals (theme, zone state, orientation). Returns the index or -1.
int enum_field(Checker &chk, JsonObjectConst obj, const std::string &ptr, const char *key, bool required,
               const char *const *values, int count) {
  const std::string fp = ptr + "/" + key;
  if (!has(obj, key)) {
    if (required)
      chk.add(fp, "MISSING_FIELD");
    return -1;
  }
  JsonVariantConst v = obj[key];
  if (!v.is<const char *>()) {
    // Ajv reports the per-branch type failure and the anyOf failure.
    chk.add(fp, "INVALID_TYPE");
    chk.add(fp, "INVALID_VALUE");
    return -1;
  }
  const char *s = v.as<const char *>();
  for (int i = 0; i < count; i++) {
    if (std::strcmp(s, values[i]) == 0)
      return i;
  }
  chk.add(fp, "INVALID_VALUE");
  return -1;
}

/// An optional display unit id (UnitId).
void unit_field(Checker &chk, JsonObjectConst obj, const std::string &ptr, const units::UnitDef *&out) {
  if (!has(obj, "unit"))
    return;
  JsonVariantConst v = obj["unit"];
  const std::string fp = ptr + "/unit";
  if (!v.is<const char *>()) {
    // Like Ajv: the type failure plus the enum failure (which carries UNKNOWN_UNIT).
    chk.add(fp, "INVALID_TYPE");
    chk.add(fp, "UNKNOWN_UNIT");
  } else {
    out = units::find_unit(v.as<const char *>());
    if (out == nullptr)
      chk.add(fp, "UNKNOWN_UNIT");
  }
}

void data_item_fields(Checker &chk, JsonObjectConst obj, const std::string &ptr, DataItem &item) {
  string_field(chk, obj, ptr, "path", true, StrKind::PATH, item.path);
  unit_field(chk, obj, ptr, item.unit);
  long long decimals;
  if (int_field(chk, obj, ptr, "decimals", false, 0, 6, decimals))
    item.decimals = static_cast<int8_t>(decimals);
  string_field(chk, obj, ptr, "label", false, StrKind::LABEL, item.label);
  double stale;
  if (number_field(chk, obj, ptr, "staleAfter", false, stale)) {
    if (!(stale > 0))
      chk.add(ptr + "/staleAfter", "OUT_OF_RANGE");
    else
      item.stale_after = static_cast<float>(stale);
  }
}

const char *const ZONE_STATES[] = {"normal", "warn", "alarm", "emergency"};
const char *const ORIENTATIONS[] = {"horizontal", "vertical"};
const char *const CENTER_ZERO_SIDES[] = {"portStarboard", "plusMinus"};
// Same order as Theme.
const char *const THEMES[] = {"day", "night", "dark"};
// Same order as position::Format.
const char *const POSITION_FORMATS[] = {"ddm", "dms", "dd", "decimal"};
const char *const SWITCH_STYLES[] = {"toggle", "button"};
const char *const VALUE_COLORS[] = {"blue", "green", "yellow", "orange", "red", "purple"};
const char *const SLOT_NAMES[RoseConfig::MAX_SLOTS] = {"center1",  "center2",  "center3",   "topLeft",
                                                       "topRight", "bottomLeft", "bottomRight"};

void check_wind_rose(Checker &chk, JsonObjectConst obj, const std::string &ptr, RoseConfig &rose) {
  if (has(obj, "config")) {
    JsonVariantConst config = obj["config"];
    const std::string cp = ptr + "/config";
    if (!config.is<JsonObjectConst>()) {
      chk.add(cp, "INVALID_TYPE");
    } else {
      JsonObjectConst c = config.as<JsonObjectConst>();
      string_field(chk, c, cp, "apparentAngle", false, StrKind::PATH, rose.apparent_angle);
      string_field(chk, c, cp, "trueDirection", false, StrKind::PATH, rose.true_direction);
      string_field(chk, c, cp, "heading", false, StrKind::PATH, rose.heading);
      const std::pair<const char *, bool *> switches[] = {{"showTrueWind", &rose.show_true_wind},
                                                          {"showLaylines", &rose.show_laylines},
                                                          {"showWaypoint", &rose.show_waypoint},
                                                          {"showTarget", &rose.show_target}};
      for (const auto &sw : switches) {
        if (!has(c, sw.first))
          continue;
        if (!c[sw.first].is<bool>())
          chk.add(cp + "/" + sw.first, "INVALID_TYPE");
        else
          *sw.second = c[sw.first].as<bool>();
      }
      string_field(chk, c, cp, "beatAngle", false, StrKind::PATH, rose.beat_angle);
      string_field(chk, c, cp, "gybeAngle", false, StrKind::PATH, rose.gybe_angle);
      string_field(chk, c, cp, "targetAngle", false, StrKind::PATH, rose.target_angle);
      string_field(chk, c, cp, "waypointBearing", false, StrKind::PATH, rose.waypoint_bearing);
      long long angle;
      if (int_field(chk, c, cp, "fixedBeat", false, sizes::WIND_ROSE_BEAT_MIN, sizes::WIND_ROSE_BEAT_MAX, angle))
        rose.fixed_beat = static_cast<int>(angle);
      if (int_field(chk, c, cp, "fixedGybe", false, sizes::WIND_ROSE_GYBE_MIN, sizes::WIND_ROSE_GYBE_MAX, angle))
        rose.fixed_gybe = static_cast<int>(angle);
    }
  }
  const std::string sp = ptr + "/slots";
  if (!has(obj, "slots")) {
    chk.add(sp, "MISSING_FIELD");
    return;
  }
  if (!obj["slots"].is<JsonObjectConst>()) {
    chk.add(sp, "INVALID_TYPE");
    return;
  }
  for (JsonPairConst kv : obj["slots"].as<JsonObjectConst>()) {
    int slot = -1;
    for (int i = 0; i < RoseConfig::MAX_SLOTS; i++) {
      if (std::strcmp(kv.key().c_str(), SLOT_NAMES[i]) == 0)
        slot = i;
    }
    const std::string kp = sp + "/" + kv.key().c_str();
    // Slot names are part of the widget's contract, so unknown ones are reported (not ignored).
    if (slot < 0) {
      chk.add(kp, "UNKNOWN_SLOT");
      continue;
    }
    if (!kv.value().is<JsonObjectConst>()) {
      chk.add(kp, "INVALID_TYPE");
      continue;
    }
    data_item_fields(chk, kv.value().as<JsonObjectConst>(), kp, rose.slots[slot]);
    rose.has_slot[slot] = true;
  }
  // The values that record (ADR-0019): known names, each once. A name whose slot is empty is
  // allowed; it records nothing.
  if (has(obj, "history")) {
    const std::string hp = ptr + "/history";
    if (!obj["history"].is<JsonArrayConst>()) {
      chk.add(hp, "INVALID_TYPE");
      return;
    }
    size_t k = 0;
    bool duplicate = false;
    for (JsonVariantConst v : obj["history"].as<JsonArrayConst>()) {
      int key = -1;
      for (int i = 0; v.is<const char *>() && i < RoseConfig::HISTORY_KEYS; i++) {
        if (std::strcmp(v.as<const char *>(), ROSE_HISTORY_NAMES[i]) == 0)
          key = i;
      }
      if (key < 0)
        chk.add(hp + "/" + std::to_string(k), "INVALID_VALUE");
      else if (rose.history[key])
        duplicate = true;
      else
        rose.history[key] = true;
      k++;
    }
    if (duplicate)
      chk.add(hp, "INVALID_VALUE");
  }
}

const char *const AUTOPILOT_MODES[] = {"auto", "wind", "route"};

void check_autopilot(Checker &chk, JsonObjectConst obj, const std::string &ptr, AutopilotConfig &ap) {
  if (has(obj, "modes")) {
    const std::string mp = ptr + "/modes";
    JsonVariantConst modes = obj["modes"];
    if (!modes.is<JsonArrayConst>()) {
      chk.add(mp, "INVALID_TYPE");
    } else {
      ap.modes.clear();
      std::vector<std::string> seen;
      bool duplicate = false;
      size_t k = 0;
      for (JsonVariantConst m : modes.as<JsonArrayConst>()) {
        const std::string ip = mp + "/" + std::to_string(k++);
        // uniqueItems compares whole values, whatever their type.
        std::string text;
        serializeJson(m, text);
        for (const auto &t : seen)
          duplicate = duplicate || t == text;
        seen.push_back(text);
        if (!m.is<const char *>()) {
          // Ajv reports the per-branch type failure and the anyOf failure.
          chk.add(ip, "INVALID_TYPE");
          chk.add(ip, "INVALID_VALUE");
          continue;
        }
        int found = -1;
        for (int i = 0; i < 3; i++) {
          if (std::strcmp(m.as<const char *>(), AUTOPILOT_MODES[i]) == 0)
            found = i;
        }
        if (found < 0)
          chk.add(ip, "INVALID_VALUE");
        else
          ap.modes.push_back(static_cast<AutopilotMode>(found));
      }
      if (duplicate)
        chk.add(mp, "INVALID_VALUE");
    }
  }
  if (has(obj, "config")) {
    JsonVariantConst config = obj["config"];
    const std::string cp = ptr + "/config";
    if (!config.is<JsonObjectConst>()) {
      chk.add(cp, "INVALID_TYPE");
    } else {
      JsonObjectConst c = config.as<JsonObjectConst>();
      string_field(chk, c, cp, "statePath", false, StrKind::PATH, ap.state_path);
      string_field(chk, c, cp, "targetPath", false, StrKind::PATH, ap.target_path);
      string_field(chk, c, cp, "adjustPath", false, StrKind::PATH, ap.adjust_path);
      string_field(chk, c, cp, "headingPath", false, StrKind::PATH, ap.heading_path);
    }
  }
}

void check_heading_tape(Checker &chk, JsonObjectConst obj, const std::string &ptr, HeadingTapeConfig &tape) {
  long long span;
  if (int_field(chk, obj, ptr, "span", false, 30, 180, span))
    tape.span = static_cast<int>(span);
  if (has(obj, "markers")) {
    JsonVariantConst markers = obj["markers"];
    const std::string mp = ptr + "/markers";
    if (!markers.is<JsonArrayConst>()) {
      chk.add(mp, "INVALID_TYPE");
    } else {
      for (bool &m : tape.markers)
        m = false;
      std::vector<std::string> seen;
      bool duplicate = false;
      size_t k = 0;
      for (JsonVariantConst m : markers.as<JsonArrayConst>()) {
        const std::string ip = mp + "/" + std::to_string(k++);
        // uniqueItems compares whole values, whatever their type.
        std::string text;
        serializeJson(m, text);
        for (const auto &t : seen)
          duplicate = duplicate || t == text;
        seen.push_back(text);
        if (!m.is<const char *>()) {
          // Ajv reports the per-branch type failure and the anyOf failure.
          chk.add(ip, "INVALID_TYPE");
          chk.add(ip, "INVALID_VALUE");
          continue;
        }
        int found = -1;
        for (int i = 0; i < HeadingTapeConfig::MARKERS; i++) {
          if (std::strcmp(m.as<const char *>(), HEADING_TAPE_MARKER_NAMES[i]) == 0)
            found = i;
        }
        if (found < 0)
          chk.add(ip, "INVALID_VALUE");
        else
          tape.markers[found] = true;
      }
      if (duplicate)
        chk.add(mp, "INVALID_VALUE");
    }
  }
  if (has(obj, "config")) {
    JsonVariantConst config = obj["config"];
    const std::string cp = ptr + "/config";
    if (!config.is<JsonObjectConst>()) {
      chk.add(cp, "INVALID_TYPE");
    } else {
      JsonObjectConst c = config.as<JsonObjectConst>();
      string_field(chk, c, cp, "headingPath", false, StrKind::PATH, tape.heading_path);
      string_field(chk, c, cp, "cogPath", false, StrKind::PATH, tape.paths[HeadingTapeConfig::COG]);
      string_field(chk, c, cp, "bearingPath", false, StrKind::PATH, tape.paths[HeadingTapeConfig::BEARING]);
      string_field(chk, c, cp, "targetPath", false, StrKind::PATH, tape.paths[HeadingTapeConfig::TARGET]);
    }
  }
}

const char *const CLOCK_SHOWS[] = {"time", "date", "both"};
const char *const CLOCK_DATE_FORMATS[] = {"ymd", "dmy", "mdy", "weekday"};

/// An optional boolean field.
void bool_field(Checker &chk, JsonObjectConst obj, const std::string &ptr, const char *key, bool &out) {
  if (!has(obj, key))
    return;
  if (!obj[key].is<bool>())
    chk.add(ptr + "/" + key, "INVALID_TYPE");
  else
    out = obj[key].as<bool>();
}

void check_clock(Checker &chk, JsonObjectConst obj, const std::string &ptr, ClockConfig &clock) {
  int show = enum_field(chk, obj, ptr, "show", false, CLOCK_SHOWS, 3);
  if (show >= 0)
    clock.show = static_cast<ClockShow>(show);
  bool_field(chk, obj, ptr, "hour12", clock.hour12);
  bool_field(chk, obj, ptr, "seconds", clock.seconds);
  int format = enum_field(chk, obj, ptr, "dateFormat", false, CLOCK_DATE_FORMATS, 4);
  if (format >= 0)
    clock.date_format = static_cast<wallclock::DateFormat>(format);
  bool_field(chk, obj, ptr, "utc", clock.utc);
}

/// settings.timeZone: the IANA name (^[A-Za-z0-9_+/-]{1,64}$) and the POSIX rule clocks use.
void check_time_zone(Checker &chk, JsonVariantConst v, const std::string &ptr, Settings &settings) {
  if (!v.is<JsonObjectConst>()) {
    chk.add(ptr, "INVALID_TYPE");
    return;
  }
  JsonObjectConst obj = v.as<JsonObjectConst>();
  std::string name, posix;
  if (string_field(chk, obj, ptr, "name", true, StrKind::PLAIN, name)) {
    bool ok = !name.empty() && name.size() <= 64;
    for (char c : name)
      ok = ok && ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' ||
                  c == '+' || c == '/' || c == '-');
    if (!ok)
      chk.add(ptr + "/name", "INVALID_FORMAT");
    else
      settings.time_zone_name = name;
  }
  if (string_field(chk, obj, ptr, "posix", true, StrKind::PLAIN, posix)) {
    if (!wallclock::parse_tz(posix.c_str(), settings.time_zone))
      chk.add(ptr + "/posix", "INVALID_FORMAT");
  }
}

const char *const CHART_ORIENTATIONS[] = {"north", "heading", "course"};

void check_chart(Checker &chk, JsonObjectConst obj, const std::string &ptr, Tile &tile) {
  auto chart = std::make_shared<ChartConfig>();
  string_field(chk, obj, ptr, "chart", true, StrKind::CHART_ID, chart->chart);
  long long zoom;
  if (has(obj, "zoom") && int_field(chk, obj, ptr, "zoom", false, 1, 20, zoom))
    chart->zoom = static_cast<int>(zoom);
  if (has(obj, "anchor")) {
    if (!obj["anchor"].is<bool>())
      chk.add(ptr + "/anchor", "INVALID_TYPE");
    else
      chart->anchor = obj["anchor"].as<bool>();
  }
  if (has(obj, "route")) {
    if (!obj["route"].is<bool>())
      chk.add(ptr + "/route", "INVALID_TYPE");
    else
      chart->route = obj["route"].as<bool>();
  }
  const int orientation = enum_field(chk, obj, ptr, "orientation", false, CHART_ORIENTATIONS, 3);
  if (orientation >= 0)
    chart->orientation = static_cast<ChartOrientation>(orientation);
  if (has(obj, "config")) {
    JsonVariantConst config = obj["config"];
    const std::string cp = ptr + "/config";
    if (!config.is<JsonObjectConst>()) {
      chk.add(cp, "INVALID_TYPE");
    } else {
      JsonObjectConst c = config.as<JsonObjectConst>();
      string_field(chk, c, cp, "positionPath", false, StrKind::PATH, chart->position_path);
      string_field(chk, c, cp, "headingPath", false, StrKind::PATH, chart->heading_path);
      string_field(chk, c, cp, "cogPath", false, StrKind::PATH, chart->cog_path);
      string_field(chk, c, cp, "sogPath", false, StrKind::PATH, chart->sog_path);
      string_field(chk, c, cp, "anchorPositionPath", false, StrKind::PATH, chart->anchor_position_path);
      string_field(chk, c, cp, "anchorRadiusPath", false, StrKind::PATH, chart->anchor_radius_path);
      string_field(chk, c, cp, "anchorAlarmPath", false, StrKind::PATH, chart->anchor_alarm_path);
      string_field(chk, c, cp, "activeRoutePath", false, StrKind::PATH, chart->active_route_path);
      string_field(chk, c, cp, "nextPointPath", false, StrKind::PATH, chart->next_point_path);
      string_field(chk, c, cp, "previousPointPath", false, StrKind::PATH, chart->previous_point_path);
      string_field(chk, c, cp, "distancePath", false, StrKind::PATH, chart->distance_path);
    }
  }
  tile.chart = std::move(chart);
}

/// A `zones` array (optional). `open`: value and graph zones may leave an end open (infinite).
void zones_field(Checker &chk, JsonObjectConst obj, const std::string &ptr, bool open, std::vector<Zone> &out) {
  if (!has(obj, "zones"))
    return;
  JsonVariantConst zones = obj["zones"];
  if (!zones.is<JsonArrayConst>()) {
    chk.add(ptr + "/zones", "INVALID_TYPE");
    return;
  }
  size_t k = 0;
  for (JsonVariantConst z : zones.as<JsonArrayConst>()) {
    const std::string zp = ptr + "/zones/" + std::to_string(k++);
    if (!z.is<JsonObjectConst>()) {
      chk.add(zp, "INVALID_TYPE");
      continue;
    }
    JsonObjectConst zo = z.as<JsonObjectConst>();
    Zone zone{-std::numeric_limits<double>::infinity(), std::numeric_limits<double>::infinity(), ZoneState::NORMAL};
    number_field(chk, zo, zp, "from", !open, zone.from);
    number_field(chk, zo, zp, "to", !open, zone.to);
    int state = enum_field(chk, zo, zp, "state", true, ZONE_STATES, 4);
    if (state >= 0)
      zone.state = static_cast<ZoneState>(state);
    out.push_back(zone);
  }
}

const char *const ENGINE_ICONS[] = {"oil", "fuel", "temperature", "battery", "none"};

/// An engine tile's slots (ADR-0032); its RPM is parsed like a gauge's.
void check_engine(Checker &chk, JsonObjectConst obj, const std::string &ptr, EngineConfig &engine) {
  const std::string sp = ptr + "/slots";
  if (!has(obj, "slots")) {
    chk.add(sp, "MISSING_FIELD");
    return;
  }
  if (!obj["slots"].is<JsonObjectConst>()) {
    chk.add(sp, "INVALID_TYPE");
    return;
  }
  for (JsonPairConst kv : obj["slots"].as<JsonObjectConst>()) {
    int slot = -1, corner = -1;
    for (int i = 0; i < EngineConfig::SLOTS; i++) {
      if (std::strcmp(kv.key().c_str(), ENGINE_SLOT_NAMES[i]) == 0)
        slot = i;
    }
    for (int i = 0; i < EngineConfig::CORNERS; i++) {
      if (std::strcmp(kv.key().c_str(), ENGINE_CORNER_NAMES[i]) == 0)
        corner = i;
    }
    const std::string kp = sp + "/" + kv.key().c_str();
    if (slot < 0 && corner < 0) {
      chk.add(kp, "UNKNOWN_SLOT");
      continue;
    }
    if (!kv.value().is<JsonObjectConst>()) {
      chk.add(kp, "INVALID_TYPE");
      continue;
    }
    JsonObjectConst so = kv.value().as<JsonObjectConst>();
    if (corner >= 0) {
      // A corner value: a plain DataItem, as a wind rose's corners.
      data_item_fields(chk, so, kp, engine.corners[corner]);
      engine.has_corner[corner] = true;
      continue;
    }
    EngineSlot &s = engine.slots[slot];
    data_item_fields(chk, so, kp, s.data);
    number_field(chk, so, kp, "min", true, s.min);
    number_field(chk, so, kp, "max", true, s.max);
    zones_field(chk, so, kp, false, s.zones);
    int icon = enum_field(chk, so, kp, "icon", false, ENGINE_ICONS, 5);
    if (icon >= 0 && icon < 4)
      s.icon = static_cast<EngineIcon>(icon);
    engine.has_slot[slot] = true;
  }
}

/// A tank tile's settings (ADR-0067); its level, colour, zones and history are parsed like a value tile's.
void check_tank(Checker &chk, JsonObjectConst obj, const std::string &ptr, TankConfig &tank) {
  const int f = enum_field(chk, obj, ptr, "fluid", false, tank::FLUID_NAMES, tank::FLUIDS);
  if (f >= 0)
    tank.fluid = static_cast<int8_t>(f);
  if (has(obj, "volume")) {
    if (!obj["volume"].is<JsonObjectConst>()) {
      chk.add(ptr + "/volume", "INVALID_TYPE");
    } else {
      data_item_fields(chk, obj["volume"].as<JsonObjectConst>(), ptr + "/volume", tank.volume);
      tank.has_volume = true;
    }
  }
  string_field(chk, obj, ptr, "capacityPath", false, StrKind::PATH, tank.capacity_path);
}

/// A battery tile's other values (ADR-0046); its state of charge is parsed like a value tile's.
void check_battery(Checker &chk, JsonObjectConst obj, const std::string &ptr, BatteryConfig &battery) {
  for (int i = 0; i < BatteryConfig::VALUES; i++) {
    const char *key = BATTERY_VALUE_NAMES[i];
    if (!has(obj, key))
      continue;
    const std::string kp = ptr + "/" + key;
    if (!obj[key].is<JsonObjectConst>()) {
      chk.add(kp, "INVALID_TYPE");
      continue;
    }
    data_item_fields(chk, obj[key].as<JsonObjectConst>(), kp, battery.values[i]);
    battery.has[i] = true;
  }
  string_field(chk, obj, ptr, "chargingModePath", false, StrKind::PATH, battery.mode_path);
  bool_field(chk, obj, ptr, "invertCurrent", battery.invert_current);
}

/// A weather tile (ADR-0054): optional DataItems, text paths and up to three detail rows.
void check_weather(Checker &chk, JsonObjectConst obj, const std::string &ptr, WeatherConfig &w) {
  string_field(chk, obj, ptr, "conditionPath", false, StrKind::PATH, w.condition_path);
  string_field(chk, obj, ptr, "descriptionPath", false, StrKind::PATH, w.description_path);
  string_field(chk, obj, ptr, "windDirectionPath", false, StrKind::PATH, w.wind_direction_path);
  struct Item {
    const char *key;
    bool *has;
    DataItem *item;
  };
  const Item items[] = {{"temperature", &w.has_temperature, &w.temperature},
                        {"low", &w.has_low, &w.low},
                        {"high", &w.has_high, &w.high},
                        {"wind", &w.has_wind, &w.wind},
                        {"gust", &w.has_gust, &w.gust}};
  for (const Item &it : items) {
    if (!has(obj, it.key))
      continue;
    const std::string kp = ptr + "/" + it.key;
    if (!obj[it.key].is<JsonObjectConst>()) {
      chk.add(kp, "INVALID_TYPE");
      continue;
    }
    data_item_fields(chk, obj[it.key].as<JsonObjectConst>(), kp, *it.item);
    *it.has = true;
  }
  if (!has(obj, "details"))
    return;
  const std::string dp = ptr + "/details";
  if (!obj["details"].is<JsonArrayConst>()) {
    chk.add(dp, "INVALID_TYPE");
    return;
  }
  JsonArrayConst details = obj["details"].as<JsonArrayConst>();
  if (details.size() > static_cast<size_t>(WeatherConfig::MAX_DETAILS)) {
    chk.add(dp, "INVALID_VALUE");  // like Ajv's maxItems
    return;
  }
  size_t i = 0;
  for (JsonVariantConst d : details) {
    const std::string ip = dp + "/" + std::to_string(i++);
    if (!d.is<JsonObjectConst>()) {
      chk.add(ip, "INVALID_TYPE");
      continue;
    }
    DataItem item;
    data_item_fields(chk, d.as<JsonObjectConst>(), ip, item);
    w.details.push_back(std::move(item));
  }
}

/// The speed and distance units of performance and tack tiles (SAILING_SPEED_UNITS,
/// SAILING_DISTANCE_UNITS in the schema).
const char *const SAILING_SPEED_UNITS[] = {"kn", "mps", "kmh", "mph"};
const char *const SAILING_DISTANCE_UNITS[] = {"nmi", "km"};
/// A race timer's distance units (RACE_DISTANCE_UNITS).
const char *const RACE_DISTANCE_UNITS[] = {"m", "ft"};

/// A tile's optional `config` object into `out` (its pointer in `cp`); false when absent or not an object.
bool config_object(Checker &chk, JsonObjectConst obj, const std::string &ptr, JsonObjectConst &out, std::string &cp) {
  if (!has(obj, "config"))
    return false;
  cp = ptr + "/config";
  if (!obj["config"].is<JsonObjectConst>()) {
    chk.add(cp, "INVALID_TYPE");
    return false;
  }
  out = obj["config"].as<JsonObjectConst>();
  return true;
}

/// An hvac setpoint (HvacSetpoint): path, unit, decimals, min, max and a step above zero.
void hvac_setpoint(Checker &chk, JsonObjectConst obj, const std::string &ptr, HvacSetpoint &sp) {
  string_field(chk, obj, ptr, "path", true, StrKind::PATH, sp.data.path);
  unit_field(chk, obj, ptr, sp.data.unit);
  long long decimals;
  if (int_field(chk, obj, ptr, "decimals", false, 0, 6, decimals))
    sp.data.decimals = static_cast<int8_t>(decimals);
  number_field(chk, obj, ptr, "min", true, sp.min);
  number_field(chk, obj, ptr, "max", true, sp.max);
  double step;
  if (number_field(chk, obj, ptr, "step", false, step)) {
    if (!(step > 0))
      chk.add(ptr + "/step", "OUT_OF_RANGE");
    else
      sp.step = step;
  }
}

/// An hvac tile (ADR-0053); its caption is parsed into the tile's data.label.
void check_hvac(Checker &chk, JsonObjectConst obj, const std::string &ptr, HvacConfig &hvac) {
  string_field(chk, obj, ptr, "powerPath", true, StrKind::PATH, hvac.power_path);
  if (has(obj, "temperature")) {
    if (!obj["temperature"].is<JsonObjectConst>()) {
      chk.add(ptr + "/temperature", "INVALID_TYPE");
    } else {
      data_item_fields(chk, obj["temperature"].as<JsonObjectConst>(), ptr + "/temperature", hvac.temperature);
      hvac.has_temperature = true;
    }
  }
  for (const char *key : {"target", "level"}) {
    if (!has(obj, key))
      continue;
    const std::string kp = ptr + "/" + key;
    if (!obj[key].is<JsonObjectConst>()) {
      chk.add(kp, "INVALID_TYPE");
      continue;
    }
    const bool target = std::strcmp(key, "target") == 0;
    hvac_setpoint(chk, obj[key].as<JsonObjectConst>(), kp, target ? hvac.target : hvac.level);
    (target ? hvac.has_target : hvac.has_level) = true;
  }
  if (has(obj, "mode")) {
    const std::string mp = ptr + "/mode";
    if (!obj["mode"].is<JsonObjectConst>()) {
      chk.add(mp, "INVALID_TYPE");
    } else {
      JsonObjectConst mode = obj["mode"].as<JsonObjectConst>();
      string_field(chk, mode, mp, "path", true, StrKind::PATH, hvac.mode_path);
      const std::string op = mp + "/options";
      if (!has(mode, "options")) {
        chk.add(op, "MISSING_FIELD");
      } else if (!mode["options"].is<JsonArrayConst>()) {
        chk.add(op, "INVALID_TYPE");
      } else {
        JsonArrayConst options = mode["options"].as<JsonArrayConst>();
        // 2 to 4 modes: Ajv's minItems is TOO_FEW, its maxItems the generic INVALID_VALUE.
        if (options.size() < 2)
          chk.add(op, "TOO_FEW");
        else if (options.size() > 4)
          chk.add(op, "INVALID_VALUE");
        size_t k = 0;
        for (JsonVariantConst o : options) {
          const std::string ip = op + "/" + std::to_string(k++);
          if (!o.is<JsonObjectConst>()) {
            chk.add(ip, "INVALID_TYPE");
            continue;
          }
          JsonObjectConst oo = o.as<JsonObjectConst>();
          HvacMode m;
          // A label, 1 to 32 characters.
          if (string_field(chk, oo, ip, "value", true, StrKind::LABEL, m.value) &&
              (m.value.empty() || m.value.size() > 32))
            chk.add(ip + "/value", "INVALID_LABEL");
          string_field(chk, oo, ip, "label", false, StrKind::LABEL, m.label);
          int a = enum_field(chk, oo, ip, "adjusts", true, hvac::ADJUSTS_NAMES, 3);
          if (a >= 0)
            m.adjusts = static_cast<hvac::Adjusts>(a);
          if (hvac.modes.size() < 4)
            hvac.modes.push_back(std::move(m));
        }
      }
    }
  }
  string_field(chk, obj, ptr, "statusPath", false, StrKind::PATH, hvac.status_path);
}

void check_tile(Checker &chk, JsonObjectConst obj, const std::string &ptr, Tile &tile) {
  JsonVariantConst type = obj["type"];
  const char *t = type.is<const char *>() ? type.as<const char *>() : nullptr;
  if (t != nullptr && std::strcmp(t, "value") == 0) {
    tile.type = TileType::VALUE;
  } else if (t != nullptr && std::strcmp(t, "gauge") == 0) {
    tile.type = TileType::GAUGE;
  } else if (t != nullptr && std::strcmp(t, "bar") == 0) {
    tile.type = TileType::BAR;
  } else if (t != nullptr && std::strcmp(t, "switch") == 0) {
    tile.type = TileType::SWITCH;
  } else if (t != nullptr && std::strcmp(t, "wind_rose") == 0) {
    tile.type = TileType::WIND_ROSE;
  } else if (t != nullptr && std::strcmp(t, "autopilot") == 0) {
    tile.type = TileType::AUTOPILOT;
  } else if (t != nullptr && std::strcmp(t, "position") == 0) {
    tile.type = TileType::POSITION;
  } else if (t != nullptr && std::strcmp(t, "graph") == 0) {
    tile.type = TileType::GRAPH;
  } else if (t != nullptr && std::strcmp(t, "heading_tape") == 0) {
    tile.type = TileType::HEADING_TAPE;
  } else if (t != nullptr && std::strcmp(t, "clock") == 0) {
    tile.type = TileType::CLOCK;
  } else if (t != nullptr && std::strcmp(t, "chart") == 0) {
    tile.type = TileType::CHART;
  } else if (t != nullptr && std::strcmp(t, "engine") == 0) {
    tile.type = TileType::ENGINE;
  } else if (t != nullptr && std::strcmp(t, "alarms") == 0) {
    tile.type = TileType::ALARMS;
  } else if (t != nullptr && std::strcmp(t, "battery") == 0) {
    tile.type = TileType::BATTERY;
  } else if (t != nullptr && std::strcmp(t, "weather") == 0) {
    tile.type = TileType::WEATHER;
  } else if (t != nullptr && std::strcmp(t, "forecast") == 0) {
    tile.type = TileType::FORECAST;
  } else if (t != nullptr && std::strcmp(t, "tide") == 0) {
    tile.type = TileType::TIDE;
  } else if (t != nullptr && std::strcmp(t, "performance") == 0) {
    tile.type = TileType::PERFORMANCE;
  } else if (t != nullptr && std::strcmp(t, "tack") == 0) {
    tile.type = TileType::TACK;
  } else if (t != nullptr && std::strcmp(t, "hvac") == 0) {
    tile.type = TileType::HVAC;
  } else if (t != nullptr && std::strcmp(t, "race_timer") == 0) {
    tile.type = TileType::RACE_TIMER;
  } else if (t != nullptr && std::strcmp(t, "tank") == 0) {
    tile.type = TileType::TANK;
  } else {
    chk.add(ptr + "/type", "UNKNOWN_TILE_TYPE");
    return;
  }

  string_field(chk, obj, ptr, "id", true, StrKind::ID, tile.id);
  long long v;
  const long long big = 0xFFFF;
  if (int_field(chk, obj, ptr, "x", true, 0, big, v))
    tile.x = static_cast<uint16_t>(v);
  if (int_field(chk, obj, ptr, "y", true, 0, big, v))
    tile.y = static_cast<uint16_t>(v);
  if (int_field(chk, obj, ptr, "w", true, 1, big, v))
    tile.w = static_cast<uint16_t>(v);
  if (int_field(chk, obj, ptr, "h", true, 1, big, v))
    tile.h = static_cast<uint16_t>(v);

  if (tile.type == TileType::AUTOPILOT) {
    string_field(chk, obj, ptr, "label", false, StrKind::LABEL, tile.data.label);
    auto ap = std::make_shared<AutopilotConfig>();
    check_autopilot(chk, obj, ptr, *ap);
    tile.autopilot = std::move(ap);
    return;
  }
  if (tile.type == TileType::HEADING_TAPE) {
    string_field(chk, obj, ptr, "label", false, StrKind::LABEL, tile.data.label);
    double stale;
    if (number_field(chk, obj, ptr, "staleAfter", false, stale)) {
      if (!(stale > 0))
        chk.add(ptr + "/staleAfter", "OUT_OF_RANGE");
      else
        tile.data.stale_after = static_cast<float>(stale);
    }
    auto tape = std::make_shared<HeadingTapeConfig>();
    check_heading_tape(chk, obj, ptr, *tape);
    tile.tape = std::move(tape);
    return;
  }
  if (tile.type == TileType::CLOCK) {
    string_field(chk, obj, ptr, "label", false, StrKind::LABEL, tile.data.label);
    check_clock(chk, obj, ptr, tile.clock);
    return;
  }
  if (tile.type == TileType::CHART) {
    check_chart(chk, obj, ptr, tile);
    return;
  }
  if (tile.type == TileType::WEATHER) {
    string_field(chk, obj, ptr, "label", false, StrKind::LABEL, tile.data.label);
    auto weather = std::make_shared<WeatherConfig>();
    check_weather(chk, obj, ptr, *weather);
    tile.weather = std::move(weather);
    return;
  }
  if (tile.type == TileType::FORECAST) {
    // ADR-0055: no paths; the plugin's answer feeds it.
    static const char *const TEMPERATURE_UNITS[] = {"degC", "degF"};
    static const char *const SHOWS[] = {"wind", "rain", "none"};
    string_field(chk, obj, ptr, "label", false, StrKind::LABEL, tile.data.label);
    long long days;
    if (int_field(chk, obj, ptr, "days", false, 1, sizes::FORECAST_MAX_DAYS, days))
      tile.forecast.days = static_cast<uint8_t>(days);
    const int tu = enum_field(chk, obj, ptr, "temperatureUnit", false, TEMPERATURE_UNITS, 2);
    tile.forecast.fahrenheit = tu == 1;
    const int w = enum_field(chk, obj, ptr, "windUnit", false, FORECAST_WIND_UNITS, 4);
    if (w >= 0)
      tile.forecast.wind_unit = static_cast<uint8_t>(w);
    const int show = enum_field(chk, obj, ptr, "show", false, SHOWS, 3);
    if (show >= 0)
      tile.forecast.show = static_cast<ForecastConfig::Show>(show);
    return;
  }
  if (tile.type == TileType::TIDE) {
    // ADR-0057: no paths; the plugin's answer feeds it.
    static const char *const UNITS[] = {"m", "ft"};
    string_field(chk, obj, ptr, "label", false, StrKind::LABEL, tile.data.label);
    tile.tide.feet = enum_field(chk, obj, ptr, "unit", false, UNITS, 2) == 1;
    bool_field(chk, obj, ptr, "hour12", tile.tide.hour12);
    // ADR-0058: the keel, from the depth under it.
    string_field(chk, obj, ptr, "depth", false, StrKind::PATH, tile.tide.depth_path);
    string_field(chk, obj, ptr, "speed", false, StrKind::PATH, tile.tide.speed_path);
    double shallow;
    if (number_field(chk, obj, ptr, "shallow", false, shallow)) {
      if (!(shallow > 0 && shallow <= 100))
        chk.add(ptr + "/shallow", "OUT_OF_RANGE");
      else
        tile.tide.shallow = shallow;
    }
    return;
  }
  if (tile.type == TileType::PERFORMANCE) {
    // ADR-0062: paths with defaults, a speed unit and zones of the polar %.
    string_field(chk, obj, ptr, "label", false, StrKind::LABEL, tile.data.label);
    auto perf = std::make_shared<PerformanceConfig>();
    const int su = enum_field(chk, obj, ptr, "speedUnit", false, SAILING_SPEED_UNITS, 4);
    if (su >= 0)
      perf->speed_unit = units::find_unit(SAILING_SPEED_UNITS[su]);
    zones_field(chk, obj, ptr, true, tile.zones);
    JsonObjectConst c;
    std::string cp;
    if (config_object(chk, obj, ptr, c, cp)) {
      for (int i = 0; i < PerformanceConfig::PATHS; i++)
        string_field(chk, c, cp, PERFORMANCE_PATH_NAMES[i], false, StrKind::PATH, perf->paths[i]);
    }
    tile.performance = std::move(perf);
    return;
  }
  if (tile.type == TileType::TACK) {
    auto tack = std::make_shared<TackConfig>();
    const int su = enum_field(chk, obj, ptr, "speedUnit", false, SAILING_SPEED_UNITS, 4);
    if (su >= 0)
      tack->speed_unit = units::find_unit(SAILING_SPEED_UNITS[su]);
    const int du = enum_field(chk, obj, ptr, "distanceUnit", false, SAILING_DISTANCE_UNITS, 2);
    if (du >= 0)
      tack->distance_unit = units::find_unit(SAILING_DISTANCE_UNITS[du]);
    JsonObjectConst c;
    std::string cp;
    if (config_object(chk, obj, ptr, c, cp)) {
      for (int i = 0; i < TackConfig::PATHS; i++)
        string_field(chk, c, cp, TACK_PATH_NAMES[i], false, StrKind::PATH, tack->paths[i]);
      long long angle;
      if (int_field(chk, c, cp, "fixedBeat", false, sizes::WIND_ROSE_BEAT_MIN, sizes::WIND_ROSE_BEAT_MAX, angle))
        tack->fixed_beat = static_cast<int>(angle);
      if (int_field(chk, c, cp, "fixedGybe", false, sizes::WIND_ROSE_GYBE_MIN, sizes::WIND_ROSE_GYBE_MAX, angle))
        tack->fixed_gybe = static_cast<int>(angle);
    }
    tile.tack = std::move(tack);
    return;
  }
  if (tile.type == TileType::RACE_TIMER) {
    // ADR-0063: a distance unit and sound; the countdown and the line are signalk-racer's.
    auto race = std::make_shared<RaceTimerConfig>();
    const int du = enum_field(chk, obj, ptr, "distanceUnit", false, RACE_DISTANCE_UNITS, 2);
    if (du >= 0)
      race->distance_unit = units::find_unit(RACE_DISTANCE_UNITS[du]);
    bool_field(chk, obj, ptr, "sound", race->sound);
    tile.race = std::move(race);
    return;
  }
  if (tile.type == TileType::ALARMS) {
    string_field(chk, obj, ptr, "label", false, StrKind::LABEL, tile.data.label);
    // notifications, or a branch of it, at most 96 characters (NotificationPrefix).
    if (has(obj, "prefix") &&
        string_field(chk, obj, ptr, "prefix", false, StrKind::PATH, tile.alarms.prefix) &&
        (tile.alarms.prefix.size() > 96 ||
         !esphelm::alarm_age::under_prefix(tile.alarms.prefix.c_str(), "notifications"))) {
      chk.add(ptr + "/prefix", "INVALID_PATH");
      tile.alarms.prefix = "notifications";
    }
    bool_field(chk, obj, ptr, "showAcknowledged", tile.alarms.show_acknowledged);
    return;
  }
  if (tile.type == TileType::WIND_ROSE) {
    auto rose = std::make_shared<RoseConfig>();
    check_wind_rose(chk, obj, ptr, *rose);
    tile.rose = std::move(rose);
    return;
  }
  if (tile.type == TileType::POSITION) {
    tile.data.path = "navigation.position";
    string_field(chk, obj, ptr, "path", false, StrKind::PATH, tile.data.path);
    string_field(chk, obj, ptr, "label", false, StrKind::LABEL, tile.data.label);
    int f = enum_field(chk, obj, ptr, "format", false, POSITION_FORMATS, 4);
    if (f >= 0)
      tile.position_format = static_cast<position::Format>(f);
    long long d;
    if (int_field(chk, obj, ptr, "decimals", false, 0, 6, d))
      tile.data.decimals = static_cast<int8_t>(d);
    double stale;
    if (number_field(chk, obj, ptr, "staleAfter", false, stale)) {
      if (!(stale > 0))
        chk.add(ptr + "/staleAfter", "OUT_OF_RANGE");
      else
        tile.data.stale_after = static_cast<float>(stale);
    }
    return;
  }
  if (tile.type == TileType::HVAC) {
    string_field(chk, obj, ptr, "label", false, StrKind::LABEL, tile.data.label);
    auto hvac = std::make_shared<HvacConfig>();
    check_hvac(chk, obj, ptr, *hvac);
    tile.hvac = std::move(hvac);
    return;
  }
  if (tile.type == TileType::SWITCH) {
    string_field(chk, obj, ptr, "path", true, StrKind::PATH, tile.data.path);
    string_field(chk, obj, ptr, "label", false, StrKind::LABEL, tile.data.label);
    tile.switch_button = enum_field(chk, obj, ptr, "style", false, SWITCH_STYLES, 2) == 1;
    return;
  }
  data_item_fields(chk, obj, ptr, tile.data);
  // Value, graph, battery and tank zones may leave an end open (no min/max to fall back on).
  const bool value = tile.type == TileType::VALUE || tile.type == TileType::GRAPH || tile.type == TileType::BATTERY ||
                     tile.type == TileType::TANK;
  if (tile.type == TileType::GRAPH) {
    int w = enum_field(chk, obj, ptr, "window", false, GRAPH_WINDOWS, 3);
    if (w >= 0)
      tile.graph_window = static_cast<uint8_t>(w);
    // A fixed y axis needs both ends; a missing one stays NaN, and the semantic checks report it.
    tile.min = tile.max = std::nan("");
    number_field(chk, obj, ptr, "min", false, tile.min);
    number_field(chk, obj, ptr, "max", false, tile.max);
    tile.has_range = has(obj, "min") || has(obj, "max");
  } else if (tile.type == TileType::BATTERY) {
    bool_field(chk, obj, ptr, "history", tile.history);
    auto battery = std::make_shared<BatteryConfig>();
    check_battery(chk, obj, ptr, *battery);
    tile.battery = std::move(battery);
  } else if (tile.type == TileType::TANK) {
    bool_field(chk, obj, ptr, "history", tile.history);
    int c = enum_field(chk, obj, ptr, "color", false, VALUE_COLORS, 6);
    if (c >= 0)
      tile.color = static_cast<ValueColor>(c);
    auto tank = std::make_shared<TankConfig>();
    check_tank(chk, obj, ptr, *tank);
    tile.tank = std::move(tank);
  } else if (tile.type == TileType::VALUE) {
    int c = enum_field(chk, obj, ptr, "color", false, VALUE_COLORS, 6);
    if (c >= 0)
      tile.color = static_cast<ValueColor>(c);
    if (has(obj, "history")) {
      if (!obj["history"].is<bool>())
        chk.add(ptr + "/history", "INVALID_TYPE");
      else
        tile.history = obj["history"].as<bool>();
    }
  } else {
    number_field(chk, obj, ptr, "min", true, tile.min);
    number_field(chk, obj, ptr, "max", true, tile.max);
  }
  zones_field(chk, obj, ptr, value, tile.zones);
  if (tile.type == TileType::GAUGE || tile.type == TileType::BAR) {
    if (has(obj, "centerZero")) {
      if (!obj["centerZero"].is<bool>())
        chk.add(ptr + "/centerZero", "INVALID_TYPE");
      else
        tile.center_zero = obj["centerZero"].as<bool>();
    }
    int sides = enum_field(chk, obj, ptr, "sides", false, CENTER_ZERO_SIDES, 2);
    if (sides >= 0)
      tile.sides = static_cast<center_zero::Sides>(sides);
  }
  if (tile.type == TileType::BAR) {
    int o = enum_field(chk, obj, ptr, "orientation", false, ORIENTATIONS, 2);
    if (o >= 0)
      tile.orientation = static_cast<Orientation>(o);
  }
  if (tile.type == TileType::ENGINE) {
    auto engine = std::make_shared<EngineConfig>();
    check_engine(chk, obj, ptr, *engine);
    tile.engine = std::move(engine);
  }
}

void check_grid_page(Checker &chk, JsonObjectConst obj, const std::string &ptr, Page &page) {
  string_field(chk, obj, ptr, "id", true, StrKind::ID, page.id);
  string_field(chk, obj, ptr, "title", false, StrKind::LABEL, page.title);
  if (!has(obj, "grid")) {
    chk.add(ptr + "/grid", "MISSING_FIELD");
  } else if (!obj["grid"].is<JsonObjectConst>()) {
    chk.add(ptr + "/grid", "INVALID_TYPE");
  } else {
    JsonObjectConst grid = obj["grid"].as<JsonObjectConst>();
    long long v;
    if (int_field(chk, grid, ptr + "/grid", "cols", true, 1, 0xFFFF, v))
      page.cols = static_cast<uint16_t>(v);
    if (int_field(chk, grid, ptr + "/grid", "rows", true, 1, 0xFFFF, v))
      page.rows = static_cast<uint16_t>(v);
  }
  if (!has(obj, "tiles")) {
    chk.add(ptr + "/tiles", "MISSING_FIELD");
    return;
  }
  JsonVariantConst tiles = obj["tiles"];
  if (!tiles.is<JsonArrayConst>()) {
    chk.add(ptr + "/tiles", "INVALID_TYPE");
    return;
  }
  JsonArrayConst arr = tiles.as<JsonArrayConst>();
  if (arr.size() == 0)
    chk.add(ptr + "/tiles", "EMPTY_PAGE");
  size_t j = 0;
  for (JsonVariantConst t : arr) {
    const std::string tp = ptr + "/tiles/" + std::to_string(j++);
    if (!t.is<JsonObjectConst>()) {
      chk.add(tp, "INVALID_TYPE");
      continue;
    }
    Tile tile{};
    check_tile(chk, t.as<JsonObjectConst>(), tp, tile);
    page.tiles.push_back(std::move(tile));
  }
}

const char *const AUTO_THEMES[] = {"off", "sun"};
const char *const SCREEN_SAVERS[] = {"off", "time", "date", "both"};

void check_settings(Checker &chk, JsonVariantConst v, Settings &settings) {
  const std::string sp = "/settings";
  if (!v.is<JsonObjectConst>()) {
    chk.add(sp, "INVALID_TYPE");
    return;
  }
  JsonObjectConst obj = v.as<JsonObjectConst>();
  long long n;
  if (has(obj, "brightness")) {
    const std::string bp = sp + "/brightness";
    if (!obj["brightness"].is<JsonObjectConst>()) {
      chk.add(bp, "INVALID_TYPE");
    } else {
      JsonObjectConst b = obj["brightness"].as<JsonObjectConst>();
      if (int_field(chk, b, bp, "day", false, 5, 100, n))
        settings.brightness_day = static_cast<uint8_t>(n);
      if (int_field(chk, b, bp, "night", false, 1, 100, n))
        settings.brightness_night = static_cast<uint8_t>(n);
    }
  }
  string_field(chk, obj, sp, "startPage", false, StrKind::ID, settings.start_page);
  int auto_theme = enum_field(chk, obj, sp, "autoTheme", false, AUTO_THEMES, 2);
  if (auto_theme >= 0)
    settings.auto_theme = static_cast<AutoTheme>(auto_theme);
  string_field(chk, obj, sp, "autoThemePath", false, StrKind::PATH, settings.auto_theme_path);
  if (int_field(chk, obj, sp, "screenTimeout", false, 0, 3600, n))
    settings.screen_timeout = static_cast<uint16_t>(n);
  if (has(obj, "timeZone"))
    check_time_zone(chk, obj["timeZone"], sp + "/timeZone", settings);
  string_field(chk, obj, sp, "clockPath", false, StrKind::PATH, settings.clock_path);
  // "off" first in the schema, OFF last in ClockShow (whose first three a tile shares).
  static const ClockShow SAVER_SHOWS[] = {ClockShow::OFF, ClockShow::TIME, ClockShow::DATE, ClockShow::BOTH};
  int saver = enum_field(chk, obj, sp, "screenSaver", false, SCREEN_SAVERS, 4);
  if (saver >= 0)
    settings.screen_saver = SAVER_SHOWS[saver];
  if (int_field(chk, obj, sp, "screenSaverBrightness", false, 1, 100, n))
    settings.screen_saver_brightness = static_cast<uint8_t>(n);
  if (has(obj, "sound")) {
    const std::string sop = sp + "/sound";
    if (!obj["sound"].is<JsonObjectConst>()) {
      chk.add(sop, "INVALID_TYPE");
    } else {
      JsonObjectConst so = obj["sound"].as<JsonObjectConst>();
      if (int_field(chk, so, sop, "volume", false, 10, 100, n))
        settings.sound_volume = static_cast<uint8_t>(n);
      bool_field(chk, so, sop, "touch", settings.sound_touch);
      bool_field(chk, so, sop, "mute", settings.sound_mute);
    }
  }
  if (has(obj, "rotation")) {
    // A union of number literals: reported like enum_field (the per-branch type failure, anyOf).
    const std::string rp = sp + "/rotation";
    JsonVariantConst v = obj["rotation"];
    if (!is_number(v)) {
      chk.add(rp, "INVALID_TYPE");
      chk.add(rp, "INVALID_VALUE");
    } else {
      const double d = v.as<double>();
      if (d == 0 || d == 90 || d == 180 || d == 270)
        settings.rotation = static_cast<uint16_t>(d);
      else
        chk.add(rp, "INVALID_VALUE");
    }
  }
}

void check_structure(Checker &chk, JsonVariantConst root, Layout &layout) {
  if (!root.is<JsonObjectConst>()) {
    chk.add("", "INVALID_TYPE");
    return;
  }
  JsonObjectConst obj = root.as<JsonObjectConst>();
  // Check the major first: other majors may be shaped differently, so stop there.
  if (has(obj, "version") && !(is_number(obj["version"]) && obj["version"].as<double>() == 1.0)) {
    chk.add("/version", "UNSUPPORTED_VERSION");
    return;
  }
  if (!has(obj, "version"))
    chk.add("/version", "MISSING_FIELD");
  string_field(chk, obj, "", "id", true, StrKind::ID, layout.id);
  string_field(chk, obj, "", "name", false, StrKind::LABEL, layout.name);
  int theme = enum_field(chk, obj, "", "theme", true, THEMES, 3);
  if (theme >= 0)
    layout.theme = static_cast<Theme>(theme);
  if (has(obj, "settings"))
    check_settings(chk, obj["settings"], layout.settings);

  if (!has(obj, "pages")) {
    chk.add("/pages", "MISSING_FIELD");
    return;
  }
  if (!obj["pages"].is<JsonArrayConst>()) {
    chk.add("/pages", "INVALID_TYPE");
    return;
  }
  JsonArrayConst pages = obj["pages"].as<JsonArrayConst>();
  if (pages.size() == 0)
    chk.add("/pages", "NO_PAGES");
  size_t i = 0;
  for (JsonVariantConst p : pages) {
    const std::string pp = "/pages/" + std::to_string(i++);
    if (!p.is<JsonObjectConst>()) {
      chk.add(pp, "INVALID_TYPE");
      continue;
    }
    JsonObjectConst po = p.as<JsonObjectConst>();
    JsonVariantConst kind = po["kind"];
    Page page{};
    if (kind.is<const char *>() && std::strcmp(kind.as<const char *>(), "grid") == 0) {
      check_grid_page(chk, po, pp, page);
    } else {
      chk.add(pp + "/kind", "UNKNOWN_PAGE_KIND");
      continue;
    }
    layout.pages.push_back(std::move(page));
  }
}

/// A scale's range and its zones (as checkScale() in validate.ts).
void check_scale(Checker &chk, const std::string &base, double min, double max, const std::vector<Zone> &zones) {
  if (!(min < max)) {
    chk.add(base + "/max", "INVALID_RANGE");
    return;
  }
  for (size_t k = 0; k < zones.size(); k++) {
    const Zone &z = zones[k];
    const std::string zp = base + "/zones/" + std::to_string(k);
    if (!(z.from < z.to)) {
      chk.add(zp, "INVALID_ZONE");
    } else if (z.from < min || z.to > max) {
      chk.add(zp, "ZONE_OUT_OF_RANGE");
    }
  }
}

void check_semantics(Checker &chk, const Layout &layout) {
  std::vector<std::string> ids;
  auto claim = [&](const std::string &id, const std::string &pointer) {
    for (const auto &seen : ids) {
      if (seen == id) {
        chk.add(pointer, "DUPLICATE_ID");
        return;
      }
    }
    ids.push_back(id);
  };

  for (size_t i = 0; i < layout.pages.size(); i++) {
    const Page &page = layout.pages[i];
    const std::string pp = "/pages/" + std::to_string(i);
    claim(page.id, pp + "/id");
    std::vector<size_t> placed;
    for (size_t j = 0; j < page.tiles.size(); j++) {
      const Tile &t = page.tiles[j];
      const std::string tp = pp + "/tiles/" + std::to_string(j);
      claim(t.id, tp + "/id");
      if (t.x + t.w > page.cols || t.y + t.h > page.rows) {
        chk.add(tp, "TILE_OUT_OF_GRID");
      } else {
        for (size_t k : placed) {
          const Tile &o = page.tiles[k];
          if (t.x < o.x + o.w && o.x < t.x + t.w && t.y < o.y + o.h && o.y < t.y + t.h) {
            chk.add(tp, "TILE_OVERLAP");
            break;
          }
        }
        placed.push_back(j);
      }
      if (t.type == TileType::GRAPH && t.has_range && !(t.min < t.max))
        chk.add(tp + (std::isnan(t.min) ? "/min" : "/max"), "INVALID_RANGE");  // the missing end, else max
      if (t.type == TileType::VALUE || t.type == TileType::GRAPH || t.type == TileType::BATTERY ||
          t.type == TileType::TANK || t.type == TileType::PERFORMANCE) {
        for (size_t k = 0; k < t.zones.size(); k++) {
          const Zone &z = t.zones[k];
          // Missing ends are infinite: both infinite means neither was given.
          if ((std::isinf(z.from) && std::isinf(z.to)) || !(z.from < z.to))
            chk.add(tp + "/zones/" + std::to_string(k), "INVALID_ZONE");
        }
      }
      if ((t.type == TileType::GAUGE || t.type == TileType::BAR) && t.center_zero && !(t.min < 0 && t.max > 0))
        chk.add(tp + "/min", "INVALID_RANGE");
      if (t.type == TileType::GAUGE || t.type == TileType::BAR || t.type == TileType::ENGINE)
        check_scale(chk, tp, t.min, t.max, t.zones);
      if (t.type == TileType::HVAC && t.hvac) {
        const HvacConfig &h = *t.hvac;
        for (int k = 0; k < 2; k++) {
          const HvacSetpoint &sp = k == 0 ? h.target : h.level;
          if (!(k == 0 ? h.has_target : h.has_level))
            continue;
          const std::string sp_ptr = tp + (k == 0 ? "/target" : "/level");
          // As checkSetpoint() in validate.ts: min below max, at most HVAC_MAX_STEPS steps.
          if (!(sp.min < sp.max))
            chk.add(sp_ptr + "/max", "INVALID_RANGE");
          else if ((sp.max - sp.min) / sp.step > sizes::HVAC_MAX_STEPS)
            chk.add(sp_ptr + "/step", "INVALID_RANGE");
        }
      }
      if (t.type == TileType::ENGINE && t.engine) {
        for (int k = 0; k < EngineConfig::SLOTS; k++) {
          const EngineSlot &slot = t.engine->slots[k];
          if (t.engine->has_slot[k])
            check_scale(chk, tp + "/slots/" + ENGINE_SLOT_NAMES[k], slot.min, slot.max, slot.zones);
        }
      }
    }
  }
  if (!layout.settings.start_page.empty()) {
    bool found = false;
    for (const Page &page : layout.pages)
      found = found || page.id == layout.settings.start_page;
    if (!found)
      chk.add("/settings/startPage", "UNKNOWN_PAGE");
  }
}

}  // namespace

ParseResult parse_layout(const char *data, size_t len, const ParserLimits &limits,
                         ArduinoJson::Allocator *allocator) {
  ParseResult result;
  Checker chk(limits);
  if (len > limits.max_bytes) {
    result.errors.push_back(ParseError{"", "CAPACITY_EXCEEDED"});
    return result;
  }
  {
    ArduinoJson::JsonDocument doc(allocator != nullptr ? allocator : ArduinoJson::detail::DefaultAllocator::instance());
    ArduinoJson::DeserializationError err =
        ArduinoJson::deserializeJson(doc, data, len, ArduinoJson::DeserializationOption::NestingLimit(limits.max_nesting));
    if (err == ArduinoJson::DeserializationError::TooDeep || err == ArduinoJson::DeserializationError::NoMemory) {
      result.errors.push_back(ParseError{"", "CAPACITY_EXCEEDED"});
      return result;
    }
    if (err) {
      result.errors.push_back(ParseError{"", "INVALID_JSON"});
      return result;
    }
    check_structure(chk, doc.as<JsonVariantConst>(), result.layout);
  }  // the JsonDocument is freed here; the model holds its own copies
  if (chk.errors.empty())
    check_semantics(chk, result.layout);
  result.errors = std::move(chk.errors);
  result.ok = result.errors.empty();
  if (!result.ok)
    result.layout = Layout{};
  return result;
}

}  // namespace esphelm
