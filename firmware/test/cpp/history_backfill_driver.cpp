// Host driver for the firmware's history answer parser (esphelm_history_backfill.h, ADR-0049),
// used by firmware/test/history-backfill.cpp.test.ts. Usage: history_backfill_driver file
// The file is a JSON array of {body, key, windows, unit?}; prints one JSON line per entry:
// {"ok":bool,"why":"...","first":[mean,min,max]|null,"gaps":n}.
#include <cmath>
#include <fstream>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

#include <ArduinoJson.h>

#include "esphelm_history_backfill.h"

int main(int argc, char **argv) {
  if (argc != 2)
    return 2;
  std::ifstream in(argv[1]);
  std::stringstream text;
  text << in.rdbuf();
  ArduinoJson::JsonDocument cases;
  if (ArduinoJson::deserializeJson(cases, text.str()))
    return 3;
  namespace sizes = esphelm::sizes;
  for (ArduinoJson::JsonVariantConst c : cases.as<ArduinoJson::JsonArrayConst>()) {
    const std::string body = c["body"].as<std::string>();
    const int windows = c["windows"].as<int>();
    const esphelm::units::UnitDef *unit =
        c["unit"].is<const char *>() ? esphelm::units::find_unit(c["unit"].as<const char *>()) : nullptr;
    std::vector<esphelm::ValueHistory::Point> pts(sizes::HISTORY_WINDOWS * sizes::HISTORY_POINTS);
    const char *why = "";
    const bool ok = esphelm::parse_history_backfill(body.data(), body.size(), c["key"].as<std::string>(), windows,
                                                    unit, pts.data(), why);
    ArduinoJson::JsonDocument out;
    out["ok"] = ok;
    out["why"] = why;
    if (ok) {
      int gaps = 0;
      for (int k = 0; k < windows * sizes::HISTORY_POINTS; k++)
        gaps += pts[k].gap() ? 1 : 0;
      out["gaps"] = gaps;
      if (pts[0].gap()) {
        out["first"] = nullptr;
      } else {
        ArduinoJson::JsonArray f = out["first"].to<ArduinoJson::JsonArray>();
        f.add(pts[0].mean);
        f.add(pts[0].min);
        f.add(pts[0].max);
      }
    }
    serializeJson(out, std::cout);
    std::cout << "\n";
  }
  return 0;
}
