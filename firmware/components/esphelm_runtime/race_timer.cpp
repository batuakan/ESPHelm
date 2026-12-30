#include "race_timer.h"

#include <cmath>
#include <cstdlib>

namespace esphelm {

namespace {
/// Corrections of the gun smaller than this are ignored (a second's message arrives a little late).
constexpr int64_t ANCHOR_SLACK_MS = 500;
}  // namespace

void RaceTimer::anchor_(int64_t left_ms, uint32_t now) {
  const uint32_t gun = this->clock_(now) + static_cast<uint32_t>(left_ms);
  if (this->anchored_ && std::llabs(static_cast<int32_t>(gun - this->gun_ms_)) < ANCHOR_SLACK_MS)
    return;
  // A jump (Sync, −1 / +1, a new start) is a new countdown: no beep for the marks it skips.
  this->has_prev_ = false;
  this->gun_ms_ = gun;
  this->anchored_ = true;
  this->generation_++;
}

void RaceTimer::on_time_to_start(bool has, double seconds, uint32_t now) {
  this->heard_ = true;
  if (has && !std::isfinite(seconds))
    has = false;
  if (has != this->has_tts_ || (has && seconds != this->tts_))
    this->generation_++;
  this->has_tts_ = has;
  this->tts_ = has ? seconds : 0;
  // Counting: the gun is that many seconds from now. 0 (after the gun) says nothing of when it was:
  // a display that missed it counts the race from the start time and its clock (on_clock).
  if (has && this->started_ && seconds > 0)
    this->anchor_(static_cast<int64_t>(seconds * 1000), now);
}

void RaceTimer::on_start_time(bool started, bool has_utc, int64_t utc, uint32_t now) {
  this->heard_ = true;
  if (!started) {
    if (this->started_ || this->anchored_)
      this->generation_++;
    this->started_ = false;
    this->has_start_utc_ = false;
    this->anchored_ = false;
    this->has_prev_ = false;
    return;
  }
  const bool changed = !this->started_ || has_utc != this->has_start_utc_ || utc != this->start_utc_;
  this->started_ = true;
  this->has_start_utc_ = has_utc;
  this->start_utc_ = utc;
  if (changed)
    this->generation_++;
  // The time to start may have come first (both are in one delta, in either order).
  if (changed && this->has_tts_ && this->tts_ > 0)
    this->anchor_(static_cast<int64_t>(this->tts_ * 1000), now);
}

void RaceTimer::on_clock(int64_t utc_now, uint32_t now) {
  if (!this->started_ || this->anchored_ || !this->has_start_utc_)
    return;
  this->anchor_((this->start_utc_ - utc_now) * 1000, now);
}

void RaceTimer::clear() {
  const bool frozen = this->frozen_;
  const uint32_t virtual_ms = this->virtual_ms_;
  const uint32_t generation = this->generation_;
  *this = RaceTimer();
  this->frozen_ = frozen;
  this->virtual_ms_ = virtual_ms;
  this->generation_ = generation + 1;
}

race::Phase RaceTimer::phase(uint32_t now) const {
  if (!this->started_)
    return race::Phase::IDLE;
  int64_t left;
  if (this->left_ms(now, left))
    return left > 0 ? race::Phase::COUNTING : race::Phase::RACING;
  // Started but the gun not placed: counting while signalk-racer says time is left.
  return this->has_tts_ && this->tts_ > 0 ? race::Phase::COUNTING : race::Phase::RACING;
}

bool RaceTimer::left_ms(uint32_t now, int64_t &out) const {
  if (!this->started_ || !this->anchored_)
    return false;
  out = static_cast<int32_t>(this->gun_ms_ - this->clock_(now));
  return true;
}

race::Beep RaceTimer::tick(uint32_t now) {
  int64_t left;
  if (!this->left_ms(now, left)) {
    this->has_prev_ = false;
    return race::Beep::NONE;
  }
  const race::Beep b = this->has_prev_ ? race::beep(this->prev_left_, left) : race::Beep::NONE;
  if (this->has_prev_ && this->prev_left_ > 0 && left <= 0)
    this->generation_++;  // the gun: counting becomes racing
  this->prev_left_ = left;
  this->has_prev_ = true;
  return b;
}

}  // namespace esphelm
