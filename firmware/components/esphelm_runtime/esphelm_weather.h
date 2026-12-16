// Weather tile text and rows (ADR-0054), mirroring packages/schema/src/weather.ts;
// fixtures/weather.cases.json proves they agree (weather.cpp.test.ts). No LVGL or JSON in here.
#pragma once

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <string>

#include "esphelm_sizes.h"
#include "esphelm_weather_shapes.h"

namespace esphelm {
namespace weather {

using weather_shapes::WeatherIcon;

/// A WMO weather interpretation code as an icon; NONE for codes without one.
inline WeatherIcon wmo_icon(int code) {
  using namespace weather_shapes;
  switch (code) {
    case 0:
      return SUNNY;
    case 1:
    case 2:
      return PARTLY_CLOUDY;
    case 3:
      return CLOUDY;
    case 45:
    case 48:
      return FOG;
    case 51:
    case 53:
    case 55:
    case 61:
    case 63:
    case 80:
    case 81:
      return RAINY;
    case 56:
    case 57:
    case 66:
    case 67:
      return SNOWY_RAINY;
    case 65:
    case 82:
      return POURING;
    case 71:
    case 73:
    case 75:
    case 77:
    case 85:
    case 86:
      return SNOWY;
    case 95:
      return LIGHTNING_RAINY;
    case 96:
    case 99:
      return HAIL;
    default:
      return NONE;
  }
}

/// A number condition: a WMO code when it is an integer, else NONE.
inline WeatherIcon icon_from_number(double v) {
  if (!std::isfinite(v) || std::floor(v) != v || v < -1000 || v > 1000)
    return weather_shapes::NONE;
  return wmo_icon(static_cast<int>(v));
}

/// A text condition: an OpenWeather icon id ("04n") or a group text ("Clouds"), any case, trimmed.
inline WeatherIcon icon_from_text(const char *text) {
  using namespace weather_shapes;
  if (text == nullptr)
    return NONE;
  std::string v;
  for (const char *p = text; *p != '\0'; p++)
    v.push_back(static_cast<char>(std::tolower(static_cast<unsigned char>(*p))));
  const size_t a = v.find_first_not_of(" \t\r\n\f\v");
  if (a == std::string::npos)
    return NONE;
  v = v.substr(a, v.find_last_not_of(" \t\r\n\f\v") - a + 1);
  if (v.size() == 3 && std::isdigit(static_cast<unsigned char>(v[0])) &&
      std::isdigit(static_cast<unsigned char>(v[1])) && (v[2] == 'd' || v[2] == 'n')) {
    const bool night = v[2] == 'n';
    const int id = (v[0] - '0') * 10 + (v[1] - '0');
    switch (id) {
      case 1:
        return night ? NIGHT : SUNNY;
      case 2:
        return night ? NIGHT_PARTLY_CLOUDY : PARTLY_CLOUDY;
      case 3:
      case 4:
        return CLOUDY;
      case 9:
        return POURING;
      case 10:
        return RAINY;
      case 11:
        return LIGHTNING_RAINY;
      case 13:
        return SNOWY;
      case 50:
        return FOG;
      default:
        return NONE;
    }
  }
  struct Group {
    const char *name;
    WeatherIcon icon;
  };
  static const Group GROUPS[] = {{"clear", SUNNY},  {"clouds", CLOUDY},          {"rain", RAINY},
                                 {"drizzle", RAINY}, {"thunderstorm", LIGHTNING_RAINY}, {"snow", SNOWY},
                                 {"mist", FOG},      {"fog", FOG},                {"haze", FOG}};
  for (const Group &g : GROUPS) {
    if (v == g.name)
      return g.icon;
  }
  return NONE;
}

/// A direction in radians as one of 16 compass points ("SW").
inline const char *compass_point(double rad) {
  static const char *const COMPASS[] = {"N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
                                        "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"};
  if (!std::isfinite(rad))
    return "";
  const double deg = std::fmod(std::fmod(rad * 180 / M_PI, 360.0) + 360.0, 360.0);
  return COMPASS[static_cast<int>(std::floor(deg / 22.5 + 0.5)) % 16];
}

inline constexpr size_t DESCRIPTION_MAX = 24;

/// A description: printable ASCII only, trimmed, cut at DESCRIPTION_MAX, the first letter capitalised.
inline std::string description(const char *text) {
  if (text == nullptr)
    return "";
  std::string t;
  for (const char *p = text; *p != '\0'; p++) {
    const auto c = static_cast<unsigned char>(*p);
    if (c >= 0x20 && c <= 0x7E)
      t.push_back(static_cast<char>(c));
  }
  const size_t a = t.find_first_not_of(' ');
  if (a == std::string::npos)
    return "";
  t = t.substr(a, t.find_last_not_of(' ') - a + 1).substr(0, DESCRIPTION_MAX);
  t = t.substr(0, t.find_last_not_of(' ') + 1);
  t[0] = static_cast<char>(std::toupper(static_cast<unsigned char>(t[0])));
  return t;
}

/// "°C" and "°F" become "°", others keep a space (" K"), none stays none.
inline std::string short_unit(const char *unit) {
  if (unit == nullptr || unit[0] == '\0')
    return "";
  if (std::strncmp(unit, "\xC2\xB0", 2) == 0)
    return "\xC2\xB0";
  return std::string(" ") + unit;
}

/// Today's low and high: "L 3°  H 5°", "L 3°", "H 5°" or "" (empty numbers are unknown).
inline std::string low_high(const std::string &low, const std::string &high, const char *unit) {
  const std::string u = short_unit(unit);
  std::string s;
  if (!low.empty())
    s = "L " + low + u;
  if (!high.empty())
    s += (s.empty() ? "H " : "  H ") + high + u;
  return s;
}

/// The wind row: "18 kn SW, gust 24"; "" without a speed.
inline std::string wind(const std::string &speed, const char *unit, const char *point, const std::string &gust) {
  if (speed.empty())
    return "";
  std::string s = speed;
  if (unit != nullptr && unit[0] != '\0')
    s += std::string(" ") + unit;
  if (point != nullptr && point[0] != '\0')
    s += std::string(" ") + point;
  if (!gust.empty())
    s += ", gust " + gust;
  return s;
}

/// How many text rows fit: kept in priority order while the icon and temperature keep their share.
inline int rows(int height, int line, int header, int rows) {
  const int main = std::max(sizes::WEATHER_MIN_MAIN, height * sizes::WEATHER_MAIN_PERCENT / 100);
  int kept = 0;
  while (kept < rows && height - header - (kept + 1) * line >= main)
    kept++;
  return kept;
}

}  // namespace weather
}  // namespace esphelm
