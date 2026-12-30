#pragma once
// The display's race start timer (ADR-0063): the countdown of the signalk-racer plugin, shared by
// every race_timer tile on the display. It belongs to the runtime, not to a tile, so it keeps
// running when the page changes and plays the beeps; tiles only draw it. signalk-racer keeps the
// timer and the start line: the runtime feeds this class its navigation.racing.timeToStart (whole
// seconds, sent each second) and startTime (an ISO time, null when not started), and the display
// counts on from them between messages and while the server is away. No maths of its own: the
// countdown is the last time to start received, run down on the display's clock. Plain C++ (no
// ESPHome, no LVGL), so firmware/test checks it with g++. Main loop only. Memory: about 64 bytes.

#include <cstdint>

#include "esphelm_race.h"

namespace esphelm {

class RaceTimer {
 public:
  /// Test hook (ESPHELM_TEST_RACE=frozen): the timer's clock stands still except for advance().
  void set_frozen(bool frozen) { this->frozen_ = frozen; }
  void advance(uint32_t ms) { this->virtual_ms_ += ms; }

  /// signalk-racer's navigation.racing.timeToStart: whole seconds to the start, its countdown's
  /// length while not started, 0 after the gun; `has` false for null or a value that isn't a number.
  void on_time_to_start(bool has, double seconds, uint32_t now);
  /// signalk-racer's navigation.racing.startTime: `started` false for null (not started or reset);
  /// `utc` the start in Unix seconds when it parsed.
  void on_start_time(bool started, bool has_utc, int64_t utc, uint32_t now);
  /// After the gun with no countdown seen (the display started late): the race time from the
  /// start time on the display's clock (Unix seconds now).
  void on_clock(int64_t utc_now, uint32_t now);
  /// Nothing heard from signalk-racer since the layout: forget it (a new layout, a new server).
  void clear();

  /// True once signalk-racer has said anything: without it the tile says so.
  bool heard() const { return this->heard_; }
  race::Phase phase(uint32_t now) const;
  /// Time left to the gun in ms (negative: the race time); false when unknown.
  bool left_ms(uint32_t now, int64_t &out) const;
  /// signalk-racer's countdown length while idle; false when unknown.
  bool idle_seconds(double &out) const {
    out = this->tts_;
    return this->has_tts_;
  }
  /// Counts up on every change a tile must redraw for (not the passing of time).
  uint32_t generation() const { return this->generation_; }

  /// Called every loop: the beep due since the last call (race::beep on the time left).
  race::Beep tick(uint32_t now);

 protected:
  uint32_t clock_(uint32_t now) const { return this->frozen_ ? this->virtual_ms_ : now; }
  /// The gun at `left_ms` from now on the timer's clock; small corrections are ignored, so the
  /// countdown doesn't jitter with each second's message.
  void anchor_(int64_t left_ms, uint32_t now);

  bool heard_{false};
  bool has_tts_{false};
  double tts_{0};
  bool started_{false};
  bool has_start_utc_{false};
  int64_t start_utc_{0};
  bool anchored_{false};
  uint32_t gun_ms_{0};  // the timer's clock at the gun
  bool has_prev_{false};
  int64_t prev_left_{0};
  uint32_t generation_{0};
  bool frozen_{false};
  uint32_t virtual_ms_{1000000};
};

}  // namespace esphelm
