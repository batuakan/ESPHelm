// Host test of the display's race start timer (race_timer.cpp, ADR-0063): it follows signalk-racer's
// time to start and start time, counts on between messages and while the server is away, and
// beeps on its own clock.
#include <cmath>
#include <cstdio>

#include "race_timer.h"

using esphelm::RaceTimer;
using esphelm::race::Beep;
using esphelm::race::Phase;

static int failures = 0;
#define CHECK(cond)                                         \
  do {                                                      \
    if (!(cond)) {                                          \
      std::printf("FAIL line %d: %s\n", __LINE__, #cond);   \
      failures++;                                           \
    }                                                       \
  } while (0)

static int64_t left(const RaceTimer &t, uint32_t now) {
  int64_t l = 0;
  return t.left_ms(now, l) ? l : 999999999;
}

int main() {
  // Nothing heard: no signalk-racer.
  {
    RaceTimer t;
    CHECK(!t.heard());
    CHECK(t.phase(0) == Phase::IDLE);
    double s;
    CHECK(!t.idle_seconds(s));
  }

  // Idle: signalk-racer's length; started (time first, then the start time) the countdown runs on
  // the display's clock and small corrections from each second's message are ignored.
  {
    RaceTimer t;
    t.on_time_to_start(true, 300, 1000);
    t.on_start_time(false, false, 0, 1000);
    CHECK(t.heard());
    CHECK(t.phase(1000) == Phase::IDLE);
    double s = 0;
    CHECK(t.idle_seconds(s) && s == 300);
    int64_t l;
    CHECK(!t.left_ms(1000, l));

    t.on_time_to_start(true, 300, 2000);
    t.on_start_time(true, true, 1700000300, 2000);
    CHECK(t.phase(2000) == Phase::COUNTING);
    CHECK(left(t, 2000) == 300000);
    const uint32_t g = t.generation();
    t.on_time_to_start(true, 299, 3030);  // 30 ms late
    CHECK(left(t, 3030) == 298970);
    CHECK(t.generation() != g);  // the time to start changed (shown while idle), the gun did not
    CHECK(left(t, 102000) == 200000);
  }

  // The start time first, then the time to start (either order within a delta).
  {
    RaceTimer t;
    t.on_start_time(true, true, 1700000300, 0);
    CHECK(t.phase(0) == Phase::RACING);  // started, nothing known yet
    t.on_time_to_start(true, 300, 0);
    CHECK(t.phase(0) == Phase::COUNTING);
    CHECK(left(t, 0) == 300000);
  }

  // Sync / −1: a jump moves the gun; offline the countdown goes on and beeps on the marks; the
  // gun; racing counts up; 0 from signalk-racer then changes nothing; Reset goes back to idle.
  {
    RaceTimer t;
    t.on_time_to_start(true, 300, 0);
    t.on_start_time(true, true, 1700000300, 0);
    CHECK(t.tick(0) == Beep::NONE);
    t.on_time_to_start(true, 180, 61000);  // −1 min, a minute into the countdown: 3:00 left
    CHECK(left(t, 61000) == 180000);
    CHECK(t.tick(61000) == Beep::NONE);  // the jump skips marks silently
    CHECK(t.tick(120999) == Beep::NONE);
    CHECK(t.tick(121000) == Beep::LONG);  // 2:00
    CHECK(t.tick(181000) == Beep::LONG);  // 1:00
    CHECK(t.tick(191000) == Beep::SHORT);  // 0:50
    CHECK(t.tick(231500) == Beep::SHORT);  // 0:09.5 crossed 0:10
    CHECK(t.tick(232000) == Beep::SHORT);  // 0:09
    CHECK(t.tick(232600) == Beep::NONE);
    CHECK(t.tick(233000) == Beep::SHORT);  // 0:08
    CHECK(t.phase(240999) == Phase::COUNTING);
    const uint32_t g = t.generation();
    CHECK(t.tick(241000) == Beep::GUN);
    CHECK(t.generation() != g);
    CHECK(t.phase(241000) == Phase::RACING);
    CHECK(left(t, 245000) == -4000);
    t.on_time_to_start(true, 0, 241200);
    CHECK(left(t, 245000) == -4000);
    t.on_start_time(false, false, 0, 300000);
    t.on_time_to_start(true, 300, 300000);
    CHECK(t.phase(300000) == Phase::IDLE);
    CHECK(t.tick(301000) == Beep::NONE);
  }

  // A display that starts after the gun: racing, the race time from the start time and its clock.
  {
    RaceTimer t;
    t.on_start_time(true, true, 1700000000, 5000);
    t.on_time_to_start(true, 0, 5000);
    CHECK(t.phase(5000) == Phase::RACING);
    CHECK(left(t, 5000) == 999999999);  // 0 says nothing of when the gun was: the clock does
    t.on_clock(1700000060, 5000);
    CHECK(left(t, 5000) == -60000);
    CHECK(left(t, 6000) == -61000);
  }

  // Bad values are ignored; clear() forgets signalk-racer; the frozen test clock.
  {
    RaceTimer t;
    t.on_time_to_start(true, NAN, 0);
    double s;
    CHECK(!t.idle_seconds(s));
    t.on_time_to_start(true, 222, 0);
    t.on_start_time(true, false, 0, 0);
    t.set_frozen(true);
    t.clear();
    CHECK(!t.heard());
    t.on_time_to_start(true, 222, 0);
    t.on_start_time(true, false, 0, 0);
    CHECK(left(t, 5000) == 222000);  // frozen: real time doesn't count
    t.advance(2000);
    CHECK(left(t, 99999) == 220000);
  }

  std::printf("%d failures\n", failures);
  return failures == 0 ? 0 : 1;
}
