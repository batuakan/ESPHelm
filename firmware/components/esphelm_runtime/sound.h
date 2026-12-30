#pragma once
// Sound on displays with a speaker (ADR-0033): alarm tones and touch clicks, played by ESPHome's
// rtttl component (on an i2s_audio speaker, or any output it supports). Not a widget: it belongs
// to the runtime. What plays when is esphelm_sound.h (shared with packages/schema/src/sound.ts);
// this class only drives rtttl. Main loop only. Compiled only with `sound:` in the YAML
// (USE_ESPHELM_SOUND). Memory: the five tune strings and a few words of state.

#include "esphome/core/defines.h"

#ifdef USE_ESPHELM_SOUND

#include <cstdint>
#include <string>

#include "esphome/components/rtttl/rtttl.h"
#ifdef USE_SPEAKER
#include "esphome/components/speaker/speaker.h"
#endif
#include "esphelm_sound.h"

namespace esphome {
namespace esphelm_runtime {

class SoundPlayer {
 public:
  void set_rtttl(rtttl::Rtttl *rtttl) { this->rtttl_ = rtttl; }
#ifdef USE_SPEAKER
  void set_speaker(speaker::Speaker *speaker) { this->speaker_ = speaker; }
#endif
  /// The RTTTL tune by index: the touch click (0), a level's (ALERT .. EMERGENCY, 1..4), the race
  /// timer's short, long and gun beeps (5..7; ADR-0063). SOUND_TUNES in __init__.py, in order.
  void set_tune(int index, const std::string &tune) {
    if (index >= 0 && index < TUNES)
      this->tunes_[index] = tune;
  }

  /// Volume in % (10..100), applied to the speaker (or rtttl's gain without one).
  void set_volume(int percent);
  void set_touch(bool on) { this->touch_ = on; }
  /// All sound off (ADR-0047): no alarm tune (emergencies too), no clicks. Switched back on, the
  /// worst alarm asking for sound plays at once.
  void set_muted(bool muted);

  /// The worst unacknowledged notification asking for sound, the banner's sound generation and
  /// whether the server's values are live; starts, repeats or stops the alarm tune.
  void tick(esphelm::sound::Level level, uint32_t generation, bool online, uint32_t now);
  /// A touch on something that reacts to it; skipped while an alarm tune plays or when off.
  /// `force`: play even with touch sounds off (the volume slider's preview).
  void click(bool force = false);
  /// A race timer beep (ADR-0063): 0 short, 1 long, 2 the gun. Not when muted or while an alarm
  /// tune plays (an alarm wins); it cuts a click short.
  void race_beep(int which);

 protected:
  bool playing_() { return this->rtttl_ != nullptr && this->rtttl_->is_playing(); }

  rtttl::Rtttl *rtttl_{nullptr};
#ifdef USE_SPEAKER
  speaker::Speaker *speaker_{nullptr};
#endif
  static constexpr int TUNES = 8;
  std::string tunes_[TUNES];  // click, alert, warn, alarm, emergency, race short, long, gun
  bool touch_{true};
  bool muted_{false};
  int volume_{-1};
  esphelm::sound::Level alarm_{esphelm::sound::Level::NONE};  // the alarm tune started last
  uint32_t played_generation_{0};
  uint32_t last_start_ms_{0};
};

}  // namespace esphelm_runtime
}  // namespace esphome

#endif  // USE_ESPHELM_SOUND
