#include "esphelm_runtime.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <new>

#include "esphome/core/application.h"
#include "esphome/core/hal.h"
#include "esphome/core/helpers.h"
#include "esphome/core/log.h"
#include "esphome/core/preferences.h"
#include "esphelm_wifi_setup.h"
#include "esphelm_history_backfill.h"
#include "forecast_parse.h"
#include "tide_parse.h"

#ifdef USE_ESP32_FRAMEWORK_ESP_IDF
#include <bootloader_random.h>
#include <esp_heap_caps.h>
#include <esp_random.h>
#include <esp_system.h>
#else
#include <cstdlib>
#endif

namespace esphome {
namespace esphelm_runtime {

static const char *const TAG = "esphelm";


static const uint32_t DRAW_INTERVAL_MS = 250;       // at most 4 redraws per tile per second
static const uint32_t POLL_INTERVAL_MS = 5 * 60 * 1000;  // fallback when a version delta is missed
static const uint32_t LKG_AFTER_MS = 30 * 1000;      // rendered this long without trouble -> last known good
static const uint32_t MAX_HELLO_BACKOFF_MS = 60 * 1000;
static const unsigned MAX_BOOT_ATTEMPTS = 2;         // crashes while a cached layout was shown -> skip it
// Zones from the server's metadata (ADR-0020). The server's throttle drops some meta deltas, so
// the visible page's metadata is also read again at this interval.
static const uint32_t META_READ_INTERVAL_MS = 60 * 1000;
static const uint32_t META_DEBOUNCE_MS = 1000;
static const size_t META_MAX_BODY = 4 * 1024;
// History from the server (ADR-0049): an answer with nothing to fill is asked again this much
// later (ValueHistory::BACKFILL_TRIES in all), as providers write recent values late.
static const uint32_t HISTORY_EMPTY_RETRY_MS = 2 * 60 * 1000;
// The forecast (ADR-0055): asked again every hour, after a few minutes when it failed.
static const uint32_t FORECAST_REFRESH_MS = esphelm::sizes::FORECAST_REFRESH_MINUTES * 60 * 1000UL;
static const uint32_t FORECAST_RETRY_MS = esphelm::sizes::FORECAST_RETRY_MINUTES * 60 * 1000UL;
// The tide (ADR-0057): asked again every few hours (an answer covers two days), sooner when it failed.
static const uint32_t TIDE_REFRESH_MS = esphelm::sizes::TIDE_REFRESH_HOURS * 3600 * 1000UL;
// The flash tags of the last tide: as it came, and kept after signalk-tides lost the station.
static const char *const TIDE_TAG = "tide";
static const char *const TIDE_NO_STATION_TAG = "tide-no-station";
static const uint32_t TIDE_RETRY_MS = esphelm::sizes::TIDE_RETRY_MINUTES * 60 * 1000UL;
// ADR-0052: after the stream was down at least this long, values with gaps ask the server again,
// this long after it is back (signalk-to-influxdb2 writes about a minute late).
static const uint32_t HISTORY_REFILL_OUTAGE_MS = 60 * 1000;
static const uint32_t HISTORY_REFILL_DELAY_MS = 90 * 1000;

/// Did the previous boot end in a crash (rather than a power cut, OTA or a requested restart)?
static bool crash_reset() {
#ifdef USE_ESP32_FRAMEWORK_ESP_IDF
  switch (esp_reset_reason()) {
    case ESP_RST_PANIC:
    case ESP_RST_INT_WDT:
    case ESP_RST_TASK_WDT:
    case ESP_RST_WDT:
      return true;
    default:
      return false;
  }
#else
  return true;  // host: a clean exit clears the record (atexit), so anything left is a crash
#endif
}

#ifndef USE_ESP32_FRAMEWORK_ESP_IDF
static EsphelmRuntime *exit_instance = nullptr;
#endif

void EsphelmRuntime::compute_capacity_() {
#ifdef USE_ESP32_FRAMEWORK_ESP_IDF
  this->psram_ = heap_caps_get_total_size(MALLOC_CAP_SPIRAM) > 0;
  size_t derived = this->psram_ ? 256 * 1024
                                : std::min<size_t>(16 * 1024, heap_caps_get_largest_free_block(MALLOC_CAP_8BIT) / 4);
#else
  this->psram_ = true;  // host build: plenty of memory
  size_t derived = 256 * 1024;
#endif
  this->limits_.max_bytes = this->max_layout_bytes_ != 0 ? this->max_layout_bytes_ : derived;
}

#ifdef USE_ESPHELM_TOUCHSCREEN
void EsphelmRuntime::FingerListener::update(const touchscreen::TouchPoints_t &points) {
  Fingers &f = this->runtime_->fingers_;
  f.count = static_cast<uint8_t>(std::min<size_t>(points.size(), 255));
  for (size_t i = 0; i < 2 && i < points.size(); i++) {
    int32_t x = points[i].x, y = points[i].y;
#ifdef USE_ESPHELM_ROTATION
    // As ESPHome's LVGL listener turns its one point.
    if (this->runtime_->lvgl_ != nullptr)
      this->runtime_->lvgl_->rotate_coordinates(x, y);
#endif
    f.x[i] = x;
    f.y[i] = y;
  }
}
#endif

void EsphelmRuntime::setup() {
  // Before Wi-Fi starts (its setup runs after ours): the setup network gets this display's password.
  this->setup_ap_();
  this->compute_capacity_();
#ifdef USE_ESPHELM_TOUCHSCREEN
  if (this->touchscreen_ != nullptr) {
    this->finger_listener_ = std::make_unique<FingerListener>(this);
    this->touchscreen_->register_listener(this->finger_listener_.get());
  }
#endif
  this->renderer_.set_fonts(this->fonts_);
  this->renderer_.set_navigation([this](int step) { this->pending_step_ += step; });
  this->renderer_.set_menu([this]() { this->menu_wanted_ = true; });
  this->renderer_.set_pages([this]() { this->pages_wanted_ = true; });
  this->device_id_ = this->signalk_->get_device_id();
  this->version_path_ = "plugins.esphelm." + this->device_id_ + ".version";
  this->firmware_path_ = "plugins.esphelm." + this->device_id_ + ".firmware";
  this->client_.start();
#ifdef USE_ESPHELM_CHARTS
  this->tiles_.start();
  this->charts_.set_fetch([this](RequestKind kind, const std::string &path, uint32_t tag, size_t max_body,
                                 const std::string &etag) {
    if (this->tiles_.busy() || this->signalk_->access_state() != signalk::SignalKAccessState::AUTHORIZED)
      return false;
    HttpRequest req;
    req.kind = kind;
    req.url = this->base_url_() + path;
    req.token = this->signalk_->get_token();
    req.max_body = max_body;
    req.tag = tag;
    req.if_none_match = etag;
    req.large = kind == RequestKind::TILE;  // 128 KB: straight into PSRAM
    this->tiles_.submit(std::move(req));
    return true;
  });
#endif
  const char *clock_test = std::getenv("ESPHELM_TEST_CLOCK");
  this->clock_frozen_ = clock_test != nullptr && std::strncmp(clock_test, "frozen", 6) == 0;
  // "frozen@<ISO 8601>" also sets it, for offline renders that show the time (a tide tile's now).
  int64_t test_utc;
  if (this->clock_frozen_ && clock_test[6] == '@' && esphelm::wallclock::parse_iso_utc(clock_test + 7, test_utc))
    this->set_clock_(test_utc, "ESPHELM_TEST_CLOCK");
  const char *info_test = std::getenv("ESPHELM_TEST_INFO");
  this->info_fixed_ = info_test != nullptr && std::strcmp(info_test, "fixed") == 0;
  const char *servers_test = std::getenv("ESPHELM_TEST_SERVERS");
  this->test_servers_ = servers_test != nullptr && std::strcmp(servers_test, "fixed") == 0;
  if (this->test_servers_) {
    signalk::ServerCandidate a, b;
    a.hostname = "boat-pc";
    a.address = "192.168.1.20";
    a.port = 3000;
    b.hostname = "navstation";
    b.address = "192.168.1.31";
    b.port = 3443;
    this->test_server_list_ = {a, b};
  }
  this->test_sound_ = std::getenv("ESPHELM_TEST_SOUND") != nullptr;
  // The race timer's clock stands still but for "@race" "advance:<ms>" taps (ADR-0063), so the
  // e2e's screenshots of a countdown are the same every run.
  const char *race_test = std::getenv("ESPHELM_TEST_RACE");
  this->race_.set_frozen(race_test != nullptr && std::strcmp(race_test, "frozen") == 0);
  // Host tests: the outage and delay of the history refill (ADR-0052) in ms, so the e2e needn't wait.
  const char *refill_test = std::getenv("ESPHELM_TEST_REFILL_MS");
  const long refill_ms = refill_test != nullptr ? std::strtol(refill_test, nullptr, 10) : 0;
  this->refill_outage_ms_ = refill_ms > 0 ? static_cast<uint32_t>(refill_ms) : HISTORY_REFILL_OUTAGE_MS;
  this->refill_delay_ms_ = refill_ms > 0 ? static_cast<uint32_t>(refill_ms) : HISTORY_REFILL_DELAY_MS;
  const char *setup_test = std::getenv("ESPHELM_TEST_SETUP");
  this->test_setup_ = setup_test != nullptr ? setup_test : "";

  this->popup_.set_fonts(this->fonts_);
  this->pages_.set_fonts(this->fonts_);
  this->popup_.set_history(&this->history_);
  this->panel_.set_fonts(this->fonts_);
  this->panel_.set_info([this](std::vector<InfoRow> &rows, bool network) { this->fill_info_(rows, network); });

  // Alarms (ADR-0014): every notification, whatever the layout shows.
  this->alarms_.set_fonts(this->fonts_);
  this->alarms_.set_capacity(this->psram_ ? 16 : 8);
  this->alarms_.set_ack_sender([this](const std::string &path) {
    if (this->signalk_->access_state() != signalk::SignalKAccessState::AUTHORIZED)
      return false;
    ArduinoJson::JsonDocument doc;
    doc["path"] = path;
    HttpRequest req;
    req.kind = RequestKind::ACK;
    req.url = this->base_url_() + "/notifications/ack";
    req.token = this->signalk_->get_token();
    serializeJson(doc, req.body);
    req.max_body = 1024;
    this->client_.submit(std::move(req));
    return true;
  });
  this->signalk_->add_listener("notifications.*", [this](const std::string &path, ArduinoJson::JsonVariantConst v) {
    this->alarms_.on_value(path, v);
  });

  this->signalk_->add_listener(this->version_path_, [this](const std::string &, ArduinoJson::JsonVariantConst v) {
    if (v.is<const char *>()) {
      if (this->etag_ != v.as<const char *>()) {
        ESP_LOGI(TAG, "Layout version changed to %s", v.as<const char *>());
        this->fetch_wanted_ = true;
      }
    } else {
      // null: the plugin serves nothing to this device any more; ask why.
      this->hello_due_ = true;
      this->next_hello_ms_ = 0;
    }
  });

#ifdef USE_ESPHELM_OTA
  // A firmware update an admin started in the editor (ADR-0036).
  if (this->ota_ != nullptr) {
    this->signalk_->add_listener(this->firmware_path_, [this](const std::string &, ArduinoJson::JsonVariantConst v) {
      this->on_firmware_offer_(v);
    });
  }
#endif

  // A hint that a path's metadata changed; it can be missed, so it is read again now and then too.
  this->signalk_->add_meta_listener([this](const std::string &path) { this->on_meta_changed_(path); });

  // Brightness and theme chosen on the display (ADR-0025), before the first layout is shown.
  StoredLayout prefs;
  if (this->store_.load(Slot::PREFS, prefs)) {
    if (prefs.etag == "prefs" && esphelm::decode_prefs(prefs.body, this->prefs_))
      ESP_LOGI(TAG, "Display choices: %s", prefs.body.c_str());
    else
      ESP_LOGW(TAG, "Saved display choices are not valid; ignoring them");
  }
  this->apply_sound_();  // the defaults and these choices, until a layout says otherwise

  // The last forecast (ADR-0055), so a display that starts offline still shows it.
  StoredLayout forecast;
  if (this->store_.load(Slot::FORECAST, forecast)) {
    esphelm::forecast::Data data;
    const char *why = "";
    if (esphelm::forecast::parse(forecast.body.data(), forecast.body.size(), data, why)) {
      this->forecast_.set(data);
      this->forecast_body_ = forecast.body;
      ESP_LOGI(TAG, "Forecast: %u days from flash", (unsigned) data.count);
    } else {
      ESP_LOGW(TAG, "Saved forecast is not valid (%s); ignoring it", why);
    }
  }
  // The last tide (ADR-0057), likewise.
  StoredLayout tide;
  if (this->store_.load(Slot::TIDE, tide)) {
    auto data = std::make_unique<esphelm::tide::Data>();
    const char *why = "";
    if (esphelm::tide::parse(tide.body.data(), tide.body.size(), *data, why)) {
      this->tide_->set(*data);
      if (tide.etag == TIDE_NO_STATION_TAG) {
        // Kept from before signalk-tides lost the station: drawn stale until it has one again.
        this->tide_->set_no_station();
        ESP_LOGI(TAG, "Tide: %u levels from flash, no station near the vessel", (unsigned) data->count);
      } else {
        this->tide_crc_ = LayoutStore::crc32(reinterpret_cast<const uint8_t *>(tide.body.data()), tide.body.size());
        ESP_LOGI(TAG, "Tide: %u levels from flash", (unsigned) data->count);
      }
    } else {
      ESP_LOGW(TAG, "Saved tide is not valid (%s); ignoring it", why);
    }
  }

  // Offline first: show what we had before any network traffic. The boot guard first decides
  // whether the cached layout is the one that keeps crashing the display (ADR-0013).
  StoredLayout stored;
  const bool cached = this->store_.load(Slot::CURRENT, stored);
  this->check_boot_record_(cached ? stored.etag : "");
#ifndef USE_ESP32_FRAMEWORK_ESP_IDF
  exit_instance = this;
  std::atexit([] { exit_instance->clean_exit(); });
#endif
  if (cached && this->apply_(stored.body, stored.etag, false, "cached")) {
    // shown
  } else if (this->store_.load(Slot::LAST_KNOWN_GOOD, stored) &&
             this->apply_(stored.body, stored.etag, false, "last known good")) {
    this->lkg_etag_ = stored.etag;
  } else {
    this->update_status_();
  }
  StoredLayout lkg;
  if (this->store_.load(Slot::LAST_KNOWN_GOOD, lkg))
    this->lkg_etag_ = lkg.etag;
}

void EsphelmRuntime::dump_config() {
  ESP_LOGCONFIG(TAG, "ESPHelm runtime %s", FIRMWARE_VERSION);
  ESP_LOGCONFIG(TAG, "  Device id: %s", this->device_id_.c_str());
  ESP_LOGCONFIG(TAG, "  Board: %s", this->board_.c_str());
  ESP_LOGCONFIG(TAG, "  Max layout: %u bytes (PSRAM: %s)", (unsigned) this->limits_.max_bytes,
                YESNO(this->psram_));
  ESP_LOGCONFIG(TAG, "  Stale after: %u ms", (unsigned) this->stale_after_ms_);
  ESP_LOGCONFIG(TAG, "  %s", image_marker());  // also keeps the marker in the image for the plugin
}

void EsphelmRuntime::loop() {
  const uint32_t now = millis();
#ifdef USE_ESPHELM_MONO
  // A 1-bit panel (ADR-0035): every pixel LVGL flushes becomes black or white (esphelm_mono.h), as
  // its software renderer anti-aliases rounded corners and lines regardless. Here, not in setup():
  // LVGL's display may not exist yet then.
  if (!this->mono_hooked_) {
    if (lv_display_t *disp = lv_display_get_default()) {
      lv_display_add_event_cb(disp, &EsphelmRuntime::mono_flush_cb_, LV_EVENT_FLUSH_START, nullptr);
      lv_obj_invalidate(lv_screen_active());
      this->mono_hooked_ = true;
    }
  }
#endif

  HttpResult result;
  while (this->client_.poll(result))
    this->handle_result_(result);
  // A firmware update in progress owns the screen and the network until it restarts or fails.
  if (this->tick_firmware_(now))
    return;
#ifdef USE_ESPHELM_CHARTS
  // Map tiles go to the store every chart tile shares.
  while (this->tiles_.poll(result))
    this->charts_.on_http(result, now);
#endif

  const bool connected = this->signalk_->is_stream_connected();
  if (connected && !this->was_connected_) {
    // (Re)connected: re-announce and re-check the layout.
    this->hello_due_ = true;
    this->next_hello_ms_ = 0;
    this->next_meta_read_ms_ = 0;
    // Back after a while offline (ADR-0052): the provider may have what the display missed.
    const uint32_t outage = now - this->disconnected_ms_;
    if (this->disconnected_ms_ != 0 && outage >= this->refill_outage_ms_ && this->has_layout_) {
      const size_t n = this->history_.request_refill(now, this->refill_delay_ms_);
      if (n > 0) {
        ESP_LOGI(TAG, "History: refilling %u values after %u s offline", (unsigned) n, (unsigned) (outage / 1000));
        this->history_asked_ = 0;
        this->history_filled_ = 0;
        this->history_retried_ = false;
      }
    }
  } else if (!connected && this->was_connected_) {
    this->disconnected_ms_ = now == 0 ? 1 : now;
  }
  this->was_connected_ = connected;

  const bool authorized = this->signalk_->access_state() == signalk::SignalKAccessState::AUTHORIZED;
  if (authorized && this->hello_due_ && now >= this->next_hello_ms_ && !this->client_.busy())
    this->send_hello_();
  if (authorized && this->fetch_wanted_ && !this->hello_due_ && !this->client_.busy())
    this->send_fetch_();
  if (this->server_state_ == ServerState::ADOPTED && now >= this->next_poll_ms_) {
    this->fetch_wanted_ = true;
    this->next_poll_ms_ = now + POLL_INTERVAL_MS;
  }
  this->pump_meta_(now, authorized && connected);
  this->pump_history_(now, authorized && !this->hello_due_ && !this->fetch_wanted_);
  this->pump_forecast_(now, authorized && !this->hello_due_ && !this->fetch_wanted_);
  this->pump_tide_(now, authorized && !this->hello_due_ && !this->fetch_wanted_);

  this->tick_network_();
  // The menu is in the footer, and on the status page before there is a layout.
  if (this->menu_wanted_) {
    this->menu_wanted_ = false;
    if (!this->panel_.is_open() && !this->asleep_) {
      this->pages_.close();
      this->panel_.open(this->panel_state_(), this->alarms_.height());
      this->alarms_.raise();
    }
  }
  bool history_closed = false;
  if (this->has_layout_) {
    if (this->theme_toggle_wanted_) {
      this->theme_toggle_wanted_ = false;
      this->toggle_theme_();
    }
    if (this->pages_wanted_) {
      this->pages_wanted_ = false;
      if (!this->asleep_ && !this->panel_.is_open() && !this->popup_.is_open() && this->layout_.pages.size() > 1) {
        this->pages_.open(this->layout_, this->page_, this->theme_, this->alarms_.height());
        this->alarms_.raise();
      }
    }
    if (this->pages_.tick(this->theme_, this->alarms_.height()))
      this->alarms_.raise();
    int chosen = -1;
    if (this->pages_.take_page(chosen)) {
      ESP_LOGI(TAG, "Page list: page %d", chosen + 1);
      this->show_page(static_cast<size_t>(chosen));
    }
    if (this->pending_step_ != 0) {
      const int target = static_cast<int>(this->page_) + this->pending_step_;
      this->pending_step_ = 0;
      if (target >= 0)
        this->show_page(static_cast<size_t>(target));
    }
    if (this->next_page_wanted_) {
      this->next_page_wanted_ = false;
      if (!this->layout_.pages.empty())
        this->show_page((this->page_ + 1) % this->layout_.pages.size());
    }
    if (this->footer_toggle_wanted_) {
      this->footer_toggle_wanted_ = false;
      // The page is built again without (or with) the footer; the panel and popup sit on top of it.
      if (!this->panel_.is_open() && !this->popup_.is_open() && !this->pages_.is_open() &&
          !this->layout_.pages.empty()) {
        this->renderer_.set_footer_visible(!this->renderer_.footer_visible());
        if (!this->build_page_(this->page_)) {
          // Out of memory: back to how it was.
          this->renderer_.set_footer_visible(!this->renderer_.footer_visible());
          this->build_page_(this->page_);
        }
        ESP_LOGI(TAG, "Footer %s", this->renderer_.footer_visible() ? "shown" : "hidden");
        this->queue_meta_reads_();
      }
    }
    for (auto &w : this->widgets_)
      w->tick(now);
#ifdef USE_ESPHELM_CHARTS
    this->charts_.pump(now);
#endif
    history_closed = this->history_.tick(now);
    if (!this->history_wanted_.empty()) {
      this->open_history_(this->history_wanted_);
      this->history_wanted_.clear();
    }
    if (!this->lkg_saved_ && now - this->shown_at_ >= LKG_AFTER_MS) {
      if (this->boot_attempts_ != 0) {
        this->boot_attempts_ = 0;  // survived: no longer a suspect
        this->save_boot_record_();
      }
      if (this->etag_ != this->lkg_etag_ && this->store_.save(Slot::LAST_KNOWN_GOOD, {this->etag_, this->body_}))
        this->lkg_etag_ = this->etag_;
      this->lkg_saved_ = true;
    }
  } else {
    this->update_status_();
  }
  if (this->alarms_.take_wake())
    this->wake_("alarm");
  if (this->wake_wanted_) {
    this->wake_wanted_ = false;
    this->wake_("touch");
  }
  this->tick_clock_(now);
  this->check_sleep_(now);
  if (this->asleep_ && this->saver_on_)
    this->show_saver_(now);
  this->alarms_.tick(this->theme_, connected,
                     authorized && connected && this->server_state_ != ServerState::UNKNOWN);
  this->tick_sound_(now, connected);
  this->tick_race_(now);
  // The banner pushes the page down instead of covering it, so no control hides under it.
  if (this->renderer_.set_top_inset(this->alarms_.height())) {
    for (auto &w : this->widgets_)
      w->layout_done();
  }
  // The popup sits below the banner too, and the banner stays in front of it.
  if (this->popup_.tick(now, history_closed, this->theme_, this->alarms_.height()))
    this->alarms_.raise();
  this->tick_panel_(now);
}

// ---- Network ----

std::string EsphelmRuntime::base_url_() const {
  return this->signalk_->base_url() + "/signalk/v1/api/esphelm";
}

void EsphelmRuntime::send_hello_() {
  ArduinoJson::JsonDocument doc;
  doc["deviceId"] = this->device_id_;
  doc["fw"]["version"] = FIRMWARE_VERSION;
  const std::string build = firmware_build_id();
  if (!build.empty())
    doc["fw"]["build"] = build;  // ADR-0036: an update is done when this is the target's
  doc["schema"]["major"] = 1;
  doc["board"] = this->board_;
  lv_display_t *disp = lv_display_get_default();
  doc["display"]["width"] = disp != nullptr ? lv_display_get_horizontal_resolution(disp) : 0;
  doc["display"]["height"] = disp != nullptr ? lv_display_get_vertical_resolution(disp) : 0;
  doc["display"]["rotation"] = this->rotation_();  // width and height are as rotated
  // Only a mono tile set says so (ADR-0035): a missing kind is colour, which plugins from before
  // the field still accept.
  if (std::strcmp(display_kind(), "color") != 0)
    doc["display"]["kind"] = display_kind();
  // Renderable tile types, from the tile set this firmware is built with (ADR-0035); the plugin
  // refuses layouts using others.
  std::vector<const char *> types;
  tile_types(types, this->psram_);
  for (const char *w : types)
    doc["widgets"].add(w);
  ArduinoJson::JsonArray fonts = doc["fonts"].to<ArduinoJson::JsonArray>();
  fonts.add("value");
  fonts.add("label");
  fonts.add("small");
  ArduinoJson::JsonArray lines = doc["fontLineHeights"].to<ArduinoJson::JsonArray>();
  ArduinoJson::JsonArray digit_lines = doc["digitFontLineHeights"].to<ArduinoJson::JsonArray>();
  for (uint8_t i = 0; i < this->fonts_.count; i++)
    (this->fonts_.digits[i] ? digit_lines : lines).add(lv_font_get_line_height(this->fonts_.ladder[i]));
  doc["capacity"]["psram"] = this->psram_;
  doc["capacity"]["maxLayoutBytes"] = this->limits_.max_bytes;
#ifdef USE_ESP32_FRAMEWORK_ESP_IDF
  doc["capacity"]["freeHeapBytes"] = heap_caps_get_free_size(MALLOC_CAP_8BIT);
#endif
  doc["capabilities"]["touch"] = this->touch_;
  doc["capabilities"]["put"] = true;
  doc["capabilities"]["darkTheme"] = true;  // ADR-0034
  doc["capabilities"]["backlight"] = this->has_backlight_();
#ifdef USE_ESPHELM_ROTATION
  doc["capabilities"]["rotation"] = this->lvgl_ != nullptr;
#else
  doc["capabilities"]["rotation"] = false;
#endif
  // Only when there is one, so a display without a speaker still says hello to an older plugin.
  if (this->has_sound_()) {
    doc["capabilities"]["sound"] = true;
    doc["capabilities"]["mute"] = true;  // ADR-0047
  }
#ifdef USE_ESPHELM_OTA
  if (this->ota_ != nullptr)
    doc["capabilities"]["ota"] = true;  // only then, like sound: older plugins still accept the hello
#endif
  if (!this->etag_.empty())
    doc["layoutEtag"] = this->etag_;
  if (!this->bad_etag_.empty())
    doc["recovery"]["skippedLayoutEtag"] = this->bad_etag_;

  HttpRequest req;
  req.kind = RequestKind::HELLO;
  req.url = this->base_url_() + "/devices/hello";
  req.token = this->signalk_->get_token();
  serializeJson(doc, req.body);
  req.max_body = 4096;
  ESP_LOGD(TAG, "Sending hello");
  this->client_.submit(std::move(req));
  this->hello_due_ = false;
}

void EsphelmRuntime::send_fetch_() {
  HttpRequest req;
  req.kind = RequestKind::LAYOUT;
  req.url = this->base_url_() + "/devices/" + this->device_id_ + "/layout";
  req.token = this->signalk_->get_token();
  req.if_none_match = this->etag_;
  req.max_body = this->limits_.max_bytes;
  ESP_LOGD(TAG, "Fetching layout (If-None-Match: %s)", this->etag_.empty() ? "-" : this->etag_.c_str());
  this->client_.submit(std::move(req));
  this->fetch_wanted_ = false;
}

void EsphelmRuntime::handle_result_(HttpResult &result) {
  if (result.kind == RequestKind::META) {  // best effort: says nothing about the layout's connection
    this->handle_meta_(result);
    return;
  }
  if (result.kind == RequestKind::HISTORY) {  // best effort: live recording goes on either way
    this->handle_history_(result);
    return;
  }
  if (result.kind == RequestKind::FORECAST) {  // best effort: the last answer stays shown
    this->handle_forecast_(result);
    return;
  }
  if (result.kind == RequestKind::TIDE) {  // best effort: the last answer stays shown
    this->handle_tide_(result);
    return;
  }
  if (result.kind == RequestKind::FW_RESULT) {  // best effort: the plugin also learns it from the next hello
    if (result.status != 200)
      ESP_LOGW(TAG, "Firmware result not delivered (HTTP %d)", result.status);
    return;
  }
  if (result.status == 0) {
    this->transport_error_ = result.error;
    ESP_LOGW(TAG, "%s request failed: %s",
             result.kind == RequestKind::HELLO ? "hello" : result.kind == RequestKind::ACK ? "acknowledge" : "layout",
             result.error.c_str());
  } else {
    this->transport_error_.clear();
  }
  if (result.kind == RequestKind::HELLO)
    this->handle_hello_(result);
  else if (result.kind == RequestKind::ACK)
    this->alarms_.ack_result(result.status);
  else
    this->handle_layout_(result);
}

void EsphelmRuntime::handle_hello_(const HttpResult &result) {
  const uint32_t now = millis();
  if (result.status != 200) {
    this->hello_due_ = true;
    this->next_hello_ms_ = now + this->hello_backoff_ms_;
    this->hello_backoff_ms_ = std::min(this->hello_backoff_ms_ * 2, MAX_HELLO_BACKOFF_MS);
    if (result.status != 0) {
      this->transport_error_ = "ESPHelm plugin answered HTTP " + std::to_string(result.status);
      ESP_LOGW(TAG, "hello: HTTP %d %s", result.status, result.body.c_str());
    }
    return;
  }
  this->hello_backoff_ms_ = 2000;
  ArduinoJson::JsonDocument doc;
  if (deserializeJson(doc, result.body)) {
    ESP_LOGW(TAG, "hello: unparsable response");
    return;
  }
  const char *state = doc["state"] | "";
  ArduinoJson::JsonVariantConst etag = doc["layoutEtag"];
  // ADR-0049: the plugin fills recorded values from the server's history (older plugins: absent).
  const bool history = doc["history"] | false;
  if (history != this->server_history_) {
    ESP_LOGI(TAG, "History from the server: %s", history ? "available" : "not available");
    if (history) {
      // It had none (a server or provider still starting, a restart): ask again for what the
      // display hasn't been given, at once.
      this->history_.retry_unfilled();
      this->history_retried_ = false;
      this->history_not_before_ms_ = 0;
    }
  }
  this->server_history_ = history;
  // ADR-0055: the plugin asks SignalK's Weather API for forecast tiles (older plugins: absent).
  const bool forecast = doc["forecast"] | false;
  if (forecast != this->server_forecast_) {
    ESP_LOGI(TAG, "Forecast from the server: %s", forecast ? "available" : "not available");
    this->forecast_next_ms_ = 0;
  }
  this->server_forecast_ = forecast;
  // ADR-0057: the plugin asks signalk-tides for tide tiles (older plugins: absent).
  const bool tide = doc["tide"] | false;
  if (tide != this->server_tide_) {
    ESP_LOGI(TAG, "Tide from the server: %s", tide ? "available" : "not available");
    this->tide_next_ms_ = 0;
  }
  this->server_tide_ = tide;
  if (std::strcmp(state, "adopted") != 0) {
    ESP_LOGI(TAG, "Device is pending adoption in the ESPHelm editor");
    this->server_state_ = ServerState::PENDING;
    this->clear_layout_();
  } else if (!etag.is<const char *>()) {
    ESP_LOGI(TAG, "Device is adopted but has no layout assigned");
    this->server_state_ = ServerState::NO_LAYOUT;
    this->clear_layout_();
  } else {
    this->server_state_ = ServerState::ADOPTED;
    this->next_poll_ms_ = now + POLL_INTERVAL_MS;
    if (this->etag_ != etag.as<const char *>())
      this->fetch_wanted_ = true;
  }
}

void EsphelmRuntime::handle_layout_(const HttpResult &result) {
  switch (result.status) {
    case 304:
      return;  // unchanged
    case 200: {
      if (result.truncated) {
        this->layout_error_ = "CAPACITY_EXCEEDED (layout larger than " + std::to_string(this->limits_.max_bytes) + " bytes)";
        ESP_LOGE(TAG, "Layout rejected: %s", this->layout_error_.c_str());
        return;
      }
      this->apply_(result.body, result.etag, true, "fetched");
      return;
    }
    case 404: {
      ArduinoJson::JsonDocument doc;
      deserializeJson(doc, result.body);
      const char *reason = doc["error"] | "";
      if (std::strcmp(reason, "NOT_ADOPTED") == 0) {
        this->server_state_ = ServerState::PENDING;
      } else if (std::strcmp(reason, "NO_LAYOUT") == 0) {
        this->server_state_ = ServerState::NO_LAYOUT;
      } else {
        this->hello_due_ = true;  // NOT_REGISTERED (or unknown): introduce ourselves again
        return;
      }
      this->clear_layout_();
      return;
    }
    default:
      if (result.status != 0)
        ESP_LOGW(TAG, "layout: HTTP %d", result.status);
      this->next_poll_ms_ = millis() + 30 * 1000;  // retry soon
      return;
  }
}

// ---- Layout ----

bool EsphelmRuntime::apply_(const std::string &body, const std::string &etag, bool persist, const char *origin) {
  if (!this->bad_etag_.empty() && etag == this->bad_etag_) {
    this->layout_error_ = "This layout crashed the display; change it in the editor and send it again";
    ESP_LOGE(TAG, "%s layout %s skipped: it crashed the display before", origin, etag.c_str());
    return false;
  }
  esphelm::ParseResult parsed = esphelm::parse_layout(body.data(), body.size(), this->limits_);
  if (!parsed.ok) {
    const esphelm::ParseError &e = parsed.errors.front();
    this->layout_error_ = std::string(e.code) + (e.pointer.empty() ? "" : " at " + e.pointer);
    ESP_LOGE(TAG, "%s layout rejected (%u errors), first: %s", origin, (unsigned) parsed.errors.size(),
             this->layout_error_.c_str());
    return false;  // keep whatever is shown
  }
  // Stay on the same page when the same layout is updated (with the same start page) and the
  // page still exists; otherwise start at the start page (settings.startPage, else the first).
  const bool same_layout = this->has_layout_ && parsed.layout.id == this->layout_.id &&
                           parsed.layout.settings.start_page == this->layout_.settings.start_page;
  size_t page = 0;
  if (same_layout && this->page_ < parsed.layout.pages.size()) {
    page = this->page_;
  } else {
    for (size_t i = 0; i < parsed.layout.pages.size(); i++) {
      if (parsed.layout.pages[i].id == parsed.layout.settings.start_page)
        page = i;
    }
  }
  this->pages_.close();  // it lists the old layout's pages
  this->layout_ = std::move(parsed.layout);
  // Zones the server is known to have apply at once; what the layout no longer shows is forgotten.
  this->meta_generation_++;
  this->meta_queue_.clear();
  std::map<std::string, std::vector<esphelm::ServerZone>> kept;
  for (auto &p : this->layout_.pages) {
    for (auto &t : p.tiles) {
      t.own_zones = t.zones;
      auto it = this->server_zones_.find(t.data.path);
      if (it != this->server_zones_.end())
        kept.insert(*it);
    }
  }
  this->server_zones_ = std::move(kept);
  this->apply_server_zones_();
  this->zones_dirty_ = false;  // the page is built next
  this->configure_history_();
  this->forecast_next_ms_ = 0;  // its tiles may ask for more days now
  this->tide_next_ms_ = 0;      // a tide tile may be new
  // The race timer's sound (ADR-0063): the first race timer's; signalk-racer's countdown goes on.
  [this]() {
    for (const auto &p : this->layout_.pages) {
      for (const auto &t : p.tiles) {
        if (t.type == esphelm::TileType::RACE_TIMER && t.race) {
          this->race_sound_ = t.race->sound;
          return;
        }
      }
    }
  }();
#ifdef USE_ESPHELM_CHARTS
  // A new layout brings each chart's own orientation back (ADR-0060).
  this->charts_.forget_orientations();
  // Map tiles are kept across pages while the layout has charts (ADR-0030).
  bool charts = false;
  for (const auto &p : this->layout_.pages)
    for (const auto &t : p.tiles)
      charts = charts || t.type == esphelm::TileType::CHART;
  if (!charts)
    this->charts_.clear();
#endif
  // The theme the page is built with: the layout's, or night by environment.sun (autoTheme),
  // or what was chosen on the display, unless this layout brings other values for it (ADR-0025).
  if (esphelm::reconcile_prefs(this->prefs_, this->layout_.settings, this->layout_.theme)) {
    ESP_LOGI(TAG, "The layout's display settings changed; dropping what was chosen on the display");
    this->save_prefs_();
  }
  this->base_theme_ = this->layout_.theme;
  if (this->layout_.settings.auto_theme_path != this->sun_path_)
    this->sun_night_ = -1;  // a different source: unknown until its value arrives
  this->layout_.theme = this->effective_theme_();
  // Count the attempt before building: if building or showing it crashes the display, the next
  // boot knows which layout it was.
  this->boot_attempts_ = etag == this->boot_etag_ ? this->boot_attempts_ + 1 : 1;
  this->boot_etag_ = etag;
  this->save_boot_record_();
  // How the display is mounted (ADR-0028): the page is built for the turned screen.
  this->rotate_(this->layout_.settings.rotation);
  if (!this->build_page_(page)) {
    this->boot_attempts_ = 0;  // refused cleanly, not a crash
    this->save_boot_record_();
    this->layout_error_ = "CAPACITY_EXCEEDED (out of memory while building)";
    this->has_layout_ = false;
    this->status_key_.clear();
    return false;
  }
  this->layout_error_.clear();
  this->theme_ = this->layout_.theme;
  this->has_layout_ = true;
  this->watch_sun_();
  this->watch_clock_();
  this->watch_race_();
  if (this->asleep_)
    this->wake_("new layout");
  this->apply_brightness_();
  this->apply_sound_();
  this->status_key_.clear();
  this->etag_ = etag;
  this->body_ = body;
  this->layout_origin_ = origin;
  this->shown_at_ = millis();
  this->lkg_saved_ = false;
  if (persist && !this->store_.save(Slot::CURRENT, {etag, body}))
    ESP_LOGW(TAG, "Could not cache the layout; it will not survive a reboot");
  ESP_LOGI(TAG, "Showing %s layout \"%s\" (%u pages, %u bytes, ETag %s)", origin, this->layout_.id.c_str(),
           (unsigned) this->layout_.pages.size(), (unsigned) body.size(), etag.c_str());
  this->queue_meta_reads_();
  return true;
}

// ---- Display settings (ADR-0015) ----

bool EsphelmRuntime::has_backlight_() const {
#ifdef USE_ESPHELM_BACKLIGHT
  return this->backlight_ != nullptr;
#else
  return false;
#endif
}

esphelm::Theme EsphelmRuntime::effective_theme_() const {
  if (this->prefs_.theme >= 0)
    return static_cast<esphelm::Theme>(this->prefs_.theme);
  return this->automatic_theme_();
}

esphelm::Theme EsphelmRuntime::day_side_theme_(int8_t day_side) const {
  if (day_side >= 0)
    return static_cast<esphelm::Theme>(day_side);
  return esphelm::red_only(this->base_theme_) ? esphelm::Theme::DAY : this->base_theme_;
}

esphelm::Theme EsphelmRuntime::automatic_theme_(int8_t day_side) const {
  if (this->layout_.settings.auto_theme != esphelm::AutoTheme::SUN)
    return this->base_theme_;
  // Until the sun is known the layout's theme, as before the first value.
  if (this->sun_night_ < 0)
    return day_side >= 0 ? static_cast<esphelm::Theme>(day_side) : this->base_theme_;
  return this->sun_night_ == 1 ? esphelm::Theme::NIGHT : this->day_side_theme_(day_side);
}

void EsphelmRuntime::watch_sun_() {
  const bool wanted = this->layout_.settings.auto_theme == esphelm::AutoTheme::SUN;
  const std::string &path = this->layout_.settings.auto_theme_path;
  if (wanted && path == this->sun_path_)
    return;
  if (!this->sun_path_.empty())
    this->signalk_->remove_listener(this->sun_listener_);
  this->sun_path_.clear();
  if (!wanted)
    return;
  this->sun_path_ = path;
  this->sun_listener_ = this->signalk_->add_listener(
      path, [this](const std::string &, ArduinoJson::JsonVariantConst v) { this->on_sun_(v); });
}

void EsphelmRuntime::on_sun_(ArduinoJson::JsonVariantConst value) {
  if (!value.is<const char *>())
    return;
  const char *sun = value.as<const char *>();
  const int8_t night = std::strcmp(sun, "dusk") == 0 || std::strcmp(sun, "night") == 0 ? 1 : 0;
  if (night == this->sun_night_)
    return;
  // The first value after a boot or a new source is no change: a saved choice stays.
  const bool changed = this->sun_night_ >= 0;
  this->sun_night_ = night;
  if (changed && this->prefs_.theme >= 0) {
    ESP_LOGI(TAG, "Sun: %s, back to the automatic theme", sun);
    this->prefs_.theme = -1;
    this->save_prefs_();
  }
  if (!this->has_layout_)
    return;
  const esphelm::Theme theme = this->effective_theme_();
  if (theme == this->layout_.theme)
    return;
  ESP_LOGI(TAG, "Sun: %s, switching to the %s theme", sun, esphelm::theme_name(theme));
  this->layout_.theme = theme;
  this->theme_ = theme;
  this->build_page_(this->page_);  // a theme change rebuilds the page (twice a day)
  this->apply_brightness_();
}

void EsphelmRuntime::toggle_theme_() {
  // Night, or back to the day-side theme; automatic again when that is what auto shows anyway.
  const esphelm::Theme theme = esphelm::red_only(this->layout_.theme) ? this->day_side_theme_(this->prefs_.day_side)
                                                                      : esphelm::Theme::NIGHT;
  this->set_theme_choice_(static_cast<int8_t>(theme), true);
}

void EsphelmRuntime::set_theme_choice_(int8_t choice, bool prefer_auto) {
  int8_t day_side = this->prefs_.day_side;
  if (choice >= 0 && !esphelm::red_only(static_cast<esphelm::Theme>(choice)))
    day_side = choice;
  if (prefer_auto && choice >= 0 && static_cast<esphelm::Theme>(choice) == this->automatic_theme_(day_side))
    choice = -1;
  if (choice == this->prefs_.theme && day_side == this->prefs_.day_side)
    return;
  this->prefs_.theme = choice;
  this->prefs_.day_side = day_side;
  this->prefs_.set_base(this->layout_.settings, this->base_theme_);
  this->save_prefs_();
  const esphelm::Theme theme = this->effective_theme_();
  if (choice < 0)
    ESP_LOGI(TAG, "Theme on the display: automatic (%s)", esphelm::theme_name(theme));
  else
    ESP_LOGI(TAG, "Theme switched on the display: %s", esphelm::theme_name(theme));
  this->show_theme_();
}

void EsphelmRuntime::show_theme_() {
  const esphelm::Theme theme = this->effective_theme_();
  if (!this->has_layout_ || theme == this->layout_.theme)
    return;
  this->layout_.theme = theme;
  this->theme_ = theme;
  this->build_page_(this->page_);
  this->apply_brightness_();
}

int EsphelmRuntime::brightness_percent_() const {
  const esphelm::Settings &s = this->layout_.settings;
  if (this->theme_ == esphelm::Theme::NIGHT)
    return this->prefs_.brightness_night >= 0 ? this->prefs_.brightness_night : s.brightness_night;
  return this->prefs_.brightness_day >= 0 ? this->prefs_.brightness_day : s.brightness_day;
}

void EsphelmRuntime::save_prefs_() {
  if (!this->store_.save(Slot::PREFS, {"prefs", esphelm::encode_prefs(this->prefs_)}))
    ESP_LOGW(TAG, "Could not save the display choices; they will not survive a reboot");
}

void EsphelmRuntime::apply_brightness_() {
  if (this->asleep_)
    return;
  const int percent = this->brightness_percent_();
  if (percent == this->applied_brightness_)
    return;
  this->applied_brightness_ = percent;
  if (this->has_backlight_())
    ESP_LOGI(TAG, "Brightness %d %%", percent);
  else
    ESP_LOGD(TAG, "Brightness %d %% (no backlight configured)", percent);
  this->set_backlight_(true, percent);
}

void EsphelmRuntime::set_backlight_(bool on, int percent) {
#ifdef USE_ESPHELM_BACKLIGHT
  if (this->backlight_ == nullptr)
    return;
  if (on) {
    auto call = this->backlight_->turn_on();
    call.set_brightness(percent / 100.0f);
    call.set_transition_length(400);
    call.perform();
  } else {
    this->backlight_->turn_off().perform();
  }
#endif
}

void EsphelmRuntime::check_sleep_(uint32_t now) {
  if (now < this->next_sleep_check_ms_)
    return;
  this->next_sleep_check_ms_ = now + 500;
#ifdef USE_ESPHELM_BACKLIGHT
  // A touch while asleep may be handled by the board's YAML (it resumes LVGL and turns the light
  // on); that touch never reached LVGL, so nothing on the page was pressed.
  // (Not while the screen saver shows: then the light is on, dimmed, and LVGL isn't paused.)
  if (this->asleep_ && !this->saver_on_ && this->backlight_ != nullptr && this->backlight_->remote_values.is_on()) {
    this->wake_("touch");
    return;
  }
#endif
  const uint32_t timeout = this->layout_.settings.screen_timeout;
  if (this->asleep_ || !this->has_layout_ || timeout == 0)
    return;
  const uint32_t after_ms = std::max<uint32_t>(timeout, 10) * 1000;
  if (lv_display_get_inactive_time(nullptr) >= after_ms) {
    ESP_LOGI(TAG, "Screen off after %u s without a touch", (unsigned) (after_ms / 1000));
    this->sleep_();
  }
}

void EsphelmRuntime::sleep_() {
  this->asleep_ = true;
  this->panel_.close();  // waking shows the page
  this->pages_.close();
  // A black cover on the system layer (above the alarm banner) catches the first touch, so
  // waking the screen never presses a button underneath.
  if (this->sleep_cover_ == nullptr) {
    this->sleep_cover_ = lv_obj_create(lv_layer_sys());
    lv_obj_remove_style_all(this->sleep_cover_);
    lv_obj_set_size(this->sleep_cover_, lv_pct(100), lv_pct(100));
    lv_obj_set_style_bg_color(this->sleep_cover_, lv_color_hex(0x000000), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(this->sleep_cover_, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_clickable(this->sleep_cover_, true);
    lv_obj_add_event_cb(
        this->sleep_cover_,
        [](lv_event_t *e) { static_cast<EsphelmRuntime *>(lv_event_get_user_data(e))->wake_wanted_ = true; },
        LV_EVENT_PRESSED, this);
  }
  lv_obj_set_hidden(this->sleep_cover_, false);
  // The screen saver (ADR-0024): a faint clock on the cover and a dimmed backlight, once the
  // display knows the time; else dark, as without it.
  this->saver_on_ = this->layout_.settings.screen_saver != esphelm::ClockShow::OFF && this->clock_set_;
  if (!this->saver_on_) {
    for (lv_obj_t *l : {this->saver_time_, this->saver_date_}) {
      if (l != nullptr)
        lv_obj_set_hidden(l, true);
    }
    this->set_backlight_(false, 0);
    return;
  }
  const esphelm::ClockShow show = this->layout_.settings.screen_saver;
  // Written like the layout's first clock tile; without one 24 h, and the weekday date.
  this->saver_clock_ = esphelm::ClockConfig{};
  this->saver_clock_.date_format = esphelm::wallclock::DateFormat::WEEKDAY;
  bool found = false;
  for (const auto &page : this->layout_.pages) {
    for (const auto &tile : page.tiles) {
      if (!found && tile.type == esphelm::TileType::CLOCK) {
        this->saver_clock_.hour12 = tile.clock.hour12;
        this->saver_clock_.date_format = tile.clock.date_format;
        found = true;
      }
    }
  }
  lv_obj_update_layout(this->sleep_cover_);
  const int32_t w = lv_obj_get_width(this->sleep_cover_);
  const int32_t h = lv_obj_get_height(this->sleep_cover_);
  const lv_color_t faint = colors_for(this->theme_).muted;
  // The time as wide as half the screen; digits-only fonts when they have ":" and no AM/PM follows.
  const char *sample = this->saver_clock_.hour12 ? "88:88 PM" : "88:88";
  const lv_font_t *time_font = this->fonts_.small;  // when nothing larger fits
  lv_font_glyph_dsc_t glyph;
  for (int i = this->fonts_.count - 1; i >= 0; i--) {
    const lv_font_t *f = this->fonts_.ladder[i];
    if (this->fonts_.digits[i] && (this->saver_clock_.hour12 || !lv_font_get_glyph_dsc(f, &glyph, ':', 0)))
      continue;
    if (text_width(sample, f) <= w / 2 && lv_font_get_line_height(f) <= h / 2) {
      time_font = f;
      break;
    }
  }
  const lv_font_t *date_font = companion_font(this->fonts_, time_font);
  if (show == esphelm::ClockShow::DATE)
    date_font = fit_font(this->fonts_, "88/88/8888", w / 2, h / 2);
  lv_obj_t **labels[] = {&this->saver_time_, &this->saver_date_};
  for (lv_obj_t **l : labels) {
    if (*l == nullptr)
      *l = lv_label_create(this->sleep_cover_);
    lv_obj_set_style_text_color(*l, faint, LV_PART_MAIN);
  }
  lv_obj_set_style_text_font(this->saver_time_, time_font, LV_PART_MAIN);
  lv_obj_set_style_text_font(this->saver_date_, date_font, LV_PART_MAIN);
  const bool with_time = show != esphelm::ClockShow::DATE, with_date = show != esphelm::ClockShow::TIME;
  if (with_time)
    lv_obj_set_hidden(this->saver_time_, false);
  else
    lv_obj_set_hidden(this->saver_time_, true);
  if (with_date)
    lv_obj_set_hidden(this->saver_date_, false);
  else
    lv_obj_set_hidden(this->saver_date_, true);
  // Centred as a pair: the date under the time.
  const int32_t pair = with_time && with_date ? lv_font_get_line_height(date_font) / 2 : 0;
  lv_obj_align(this->saver_time_, LV_ALIGN_CENTER, 0, -pair);
  lv_obj_align(this->saver_date_, LV_ALIGN_CENTER, 0,
               with_time ? lv_font_get_line_height(time_font) / 2 : 0);
  this->saver_shown_time_.clear();
  this->saver_shown_date_.clear();
  this->next_saver_ms_ = 0;
  this->show_saver_(millis());
  ESP_LOGI(TAG, "Screen saver: the clock, backlight %d %%", this->layout_.settings.screen_saver_brightness);
  this->set_backlight_(true, this->layout_.settings.screen_saver_brightness);
}

void EsphelmRuntime::show_saver_(uint32_t now) {
  if (now < this->next_saver_ms_)
    return;
  this->next_saver_ms_ = now + 1000;  // the text changes once a minute; checking each second is cheap
  int64_t utc;
  if (!this->utc_now_(utc))
    return;
  const int64_t local = utc + esphelm::wallclock::offset(this->layout_.settings.time_zone, utc);
  char time_buf[9], date_buf[16];
  const char *suffix;
  esphelm::wallclock::time_text(local, this->saver_clock_.hour12, false, time_buf, sizeof(time_buf), suffix);
  esphelm::wallclock::date_text(local, this->saver_clock_.date_format, date_buf, sizeof(date_buf));
  const std::string time_text = suffix[0] != '\0' ? std::string(time_buf) + " " + suffix : std::string(time_buf);
  if (this->saver_shown_time_ != time_text) {
    this->saver_shown_time_ = time_text;
    lv_label_set_text(this->saver_time_, time_text.c_str());
  }
  if (this->saver_shown_date_ != date_buf) {
    this->saver_shown_date_ = date_buf;
    lv_label_set_text(this->saver_date_, date_buf);
  }
}

// ---- Clock (ADR-0024) ----

bool EsphelmRuntime::clock_wanted_() const {
  if (!this->has_layout_)
    return false;
  if (this->layout_.settings.screen_saver != esphelm::ClockShow::OFF)
    return true;
  for (const auto &page : this->layout_.pages) {
    for (const auto &tile : page.tiles) {
      // A tide tile places now on its curve (ADR-0057), a race timer counts the race from its start
      // time when it missed the gun (ADR-0063).
      if (tile.type == esphelm::TileType::CLOCK || tile.type == esphelm::TileType::TIDE ||
          tile.type == esphelm::TileType::RACE_TIMER)
        return true;
    }
  }
  return false;
}

void EsphelmRuntime::watch_clock_() {
  const bool wanted = this->clock_wanted_();
  const std::string &path = this->layout_.settings.clock_path;
  if (wanted && path == this->clock_path_)
    return;
  if (!this->clock_path_.empty())
    this->signalk_->remove_listener(this->clock_listener_);
  this->clock_path_.clear();
  if (!wanted)
    return;
  this->clock_path_ = path;
  this->clock_listener_ = this->signalk_->add_listener(
      path, [this](const std::string &, ArduinoJson::JsonVariantConst v) { this->on_clock_(v); });
}

void EsphelmRuntime::on_clock_(ArduinoJson::JsonVariantConst value) {
  int64_t utc;
  // Untrusted: an ISO date-time string, else ignored.
  if (!value.is<const char *>() || !esphelm::wallclock::parse_iso_utc(value.as<const char *>(), utc))
    return;
  // A GPS without a fix (or replayed old data) can send a date long past; keep the board's time.
  static const int64_t EARLIEST = 1577836800;  // 2020-01-01
  if (utc < EARLIEST) {
    if (!this->clock_old_logged_)
      ESP_LOGW(TAG, "Clock: ignoring %s from %s (before 2020)", value.as<const char *>(), this->clock_path_.c_str());
    this->clock_old_logged_ = true;
    return;
  }
  this->clock_signalk_ms_ = millis() | 1;
  this->set_clock_(utc, this->clock_path_.c_str());
}

void EsphelmRuntime::set_clock_(int64_t utc, const char *source) {
  int64_t before;
  const bool had = this->utc_now_(before);
  this->clock_utc_ = utc;
  this->clock_ms_ = millis();
  this->clock_set_ = true;
  if (this->clock_source_ != source)
    this->clock_source_ = source;
  if (had && std::llabs(before - utc) <= 2)
    return;  // a routine update
  char time_buf[9], date_buf[16];
  const char *suffix;
  esphelm::wallclock::time_text(utc, false, true, time_buf, sizeof(time_buf), suffix);
  esphelm::wallclock::date_text(utc, esphelm::wallclock::DateFormat::YMD, date_buf, sizeof(date_buf));
  ESP_LOGI(TAG, "Clock set from %s: %s %s UTC", source, date_buf, time_buf);
}

bool EsphelmRuntime::utc_now_(int64_t &utc) const {
  if (!this->clock_set_)
    return false;
  utc = this->clock_utc_ + (this->clock_frozen_ ? 0 : (millis() - this->clock_ms_) / 1000);
  return true;
}

void EsphelmRuntime::tick_clock_(uint32_t now) {
  if (now < this->next_clock_check_ms_)
    return;
  this->next_clock_check_ms_ = now + 10000;
  // Move the anchor forward now and then, so millis() wrapping (49 days) never matters.
  const uint32_t elapsed = (now - this->clock_ms_) / 1000;
  if (this->clock_set_ && !this->clock_frozen_ && elapsed >= 3600) {
    this->clock_utc_ += elapsed;
    this->clock_ms_ += elapsed * 1000;
  }
#ifdef USE_ESPHELM_TIME
  // The board's time (SNTP, HomeAssistant) when SignalK hasn't sent one for ten minutes.
  if (this->time_ != nullptr && this->clock_wanted_() &&
      (this->clock_signalk_ms_ == 0 || now - this->clock_signalk_ms_ > 600000)) {
    const ESPTime t = this->time_->utcnow();
    if (t.is_valid())
      this->set_clock_(t.timestamp, "the board's time");
  }
#endif
}

void EsphelmRuntime::wake_(const char *why) {
  lv_display_trigger_activity(nullptr);
  if (!this->asleep_)
    return;
  ESP_LOGI(TAG, "Screen on (%s)", why);
  this->asleep_ = false;
  this->saver_on_ = false;
  if (this->sleep_cover_ != nullptr)
    lv_obj_set_hidden(this->sleep_cover_, true);
  this->applied_brightness_ = -1;
  this->apply_brightness_();
}

// ---- Sound (ADR-0033) ----

bool EsphelmRuntime::has_sound_() const {
#ifdef USE_ESPHELM_SOUND
  return true;
#else
  return this->test_sound_;
#endif
}

int EsphelmRuntime::sound_volume_() const {
  return this->prefs_.volume >= 0 ? this->prefs_.volume : this->layout_.settings.sound_volume;
}

bool EsphelmRuntime::sound_touch_() const {
  return this->prefs_.touch >= 0 ? this->prefs_.touch == 1 : this->layout_.settings.sound_touch;
}

bool EsphelmRuntime::sound_mute_() const {
  return this->prefs_.mute >= 0 ? this->prefs_.mute == 1 : this->layout_.settings.sound_mute;
}

void EsphelmRuntime::apply_sound_() {
#ifdef USE_ESPHELM_SOUND
  this->sound_.set_volume(this->sound_volume_());
  this->sound_.set_touch(this->sound_touch_());
  this->sound_.set_muted(this->sound_mute_());
#endif
  // The footer's crossed-out speaker (ADR-0047), from the next page built on.
  this->renderer_.set_muted(this->has_sound_() && this->sound_mute_());
}

void EsphelmRuntime::tick_sound_(uint32_t now, bool online) {
#ifdef USE_ESPHELM_SOUND
  this->attach_click_();
  // AlarmBanner::Severity and sound::Level list the same states in the same order.
  const auto level = static_cast<esphelm::sound::Level>(this->alarms_.sound_level());
  this->sound_.tick(level, this->alarms_.sound_generation(), online, now);
#else
  (void) now;
  (void) online;
#endif
}

void EsphelmRuntime::tick_race_(uint32_t now) {
  if (!this->race_watched_)
    return;
  // Missed the gun (started late): the race time from signalk-racer's start time and the clock.
  int64_t utc;
  if (this->utc_now_(utc))
    this->race_.on_clock(utc, now);
  const esphelm::race::Beep beep = this->race_.tick(now);
  if (beep != esphelm::race::Beep::NONE) {
    ESP_LOGD(TAG, "Race timer: %s", beep == esphelm::race::Beep::GUN ? "gun" : beep == esphelm::race::Beep::LONG ? "minute" : "beep");
#ifdef USE_ESPHELM_SOUND
    if (this->race_sound_)
      this->sound_.race_beep(beep == esphelm::race::Beep::SHORT ? 0 : beep == esphelm::race::Beep::LONG ? 1 : 2);
#endif
  }
}

void EsphelmRuntime::watch_race_() {
  bool wanted = false;
  for (const auto &p : this->layout_.pages) {
    for (const auto &t : p.tiles)
      wanted = wanted || t.type == esphelm::TileType::RACE_TIMER;
  }
  if (wanted == this->race_watched_)
    return;
  if (!wanted) {
    this->unwatch_race_();
    return;
  }
  this->race_watched_ = true;
  this->race_.clear();
  // Untrusted: a number of seconds, or null; an ISO time, or null (ADR-0063).
  this->race_listeners_[0] = this->signalk_->add_listener(
      esphelm::race::PATH_TIME_TO_START, [this](const std::string &, ArduinoJson::JsonVariantConst v) {
        const bool has = !v.is<bool>() && v.is<double>();
        this->race_.on_time_to_start(has, has ? v.as<double>() : 0, millis());
      });
  this->race_listeners_[1] = this->signalk_->add_listener(
      esphelm::race::PATH_START_TIME, [this](const std::string &, ArduinoJson::JsonVariantConst v) {
        int64_t utc = 0;
        const bool started = v.is<const char *>();
        const bool parsed = started && esphelm::wallclock::parse_iso_utc(v.as<const char *>(), utc);
        this->race_.on_start_time(started, parsed, utc, millis());
      });
}

void EsphelmRuntime::unwatch_race_() {
  if (!this->race_watched_)
    return;
  for (uint32_t id : this->race_listeners_)
    this->signalk_->remove_listener(id);
  this->race_watched_ = false;
  this->race_.clear();
}

void EsphelmRuntime::race_command_(const std::string &command) {
  namespace r = esphelm::race;
  if (!this->signalk_->is_connected()) {
    ESP_LOGW(TAG, "Race timer: %s while offline, not sent", command.c_str());
    return;
  }
  ArduinoJson::JsonDocument value;
  const char *path = r::PUT_START_TIME;
  if (command == "boat" || command == "pin") {
    // signalk-racer takes the bow's position itself: the boat end is its starboard end.
    path = r::PUT_START_LINE;
    value["end"] = command == "boat" ? "stb" : "port";
    value["position"] = "bow";
  } else if (command == "sync") {
    value["command"] = this->race_.phase(millis()) == r::Phase::IDLE ? "start" : "sync";
  } else if (command == "start" || command == "reset") {
    value["command"] = command;
  } else if (command == "minus" || command == "plus") {
    value["command"] = "adjust";
    value["delta"] = command == "plus" ? 60 : -60;
  } else {
    return;
  }
  ESP_LOGI(TAG, "Race timer: %s", command.c_str());
  this->signalk_->put_request_json(path, value.as<ArduinoJson::JsonVariantConst>());
}

bool EsphelmRuntime::page_has_race_() const {
  if (this->page_ >= this->layout_.pages.size())
    return false;
  for (const auto &t : this->layout_.pages[this->page_].tiles) {
    if (t.type == esphelm::TileType::RACE_TIMER)
      return true;
  }
  return false;
}

void EsphelmRuntime::attach_click_() {
#ifdef USE_ESPHELM_SOUND
  if (this->click_attached_)
    return;
  // One callback on the touchscreen, which LVGL calls with the object pressed: no code per widget.
  for (lv_indev_t *in = lv_indev_get_next(nullptr); in != nullptr; in = lv_indev_get_next(in)) {
    if (lv_indev_get_type(in) != LV_INDEV_TYPE_POINTER)
      continue;
    lv_indev_add_event_cb(
        in,
        [](lv_event_t *e) {
          auto *self = static_cast<EsphelmRuntime *>(lv_event_get_user_data(e));
          auto *obj = static_cast<lv_obj_t *>(lv_event_get_param(e));
          // A touch that wakes the screen only wakes it.
          if (self->asleep_ || obj == nullptr || obj == self->sleep_cover_)
            return;
          // Clicks for what reacts to a touch: the object, or a parent its events bubble to,
          // has an event handler (tiles, buttons, sliders, the footer); not a bare background.
          for (; obj != nullptr; obj = lv_obj_get_parent(obj)) {
            if (lv_obj_has_state(obj, LV_STATE_DISABLED))
              return;
            if (lv_obj_get_event_count(obj) > 0) {
              self->sound_.click();
              return;
            }
            if (!lv_obj_is_event_bubble(obj))
              return;
          }
        },
        LV_EVENT_PRESSED, this);
    this->click_attached_ = true;
  }
#endif
}

// ---- Settings panel (ADR-0025) ----

SettingsPanel::State EsphelmRuntime::panel_state_() const {
  SettingsPanel::State s;
  s.theme = this->theme_;
  s.choice = this->prefs_.theme;
  s.brightness = this->brightness_percent_();
  s.min_brightness = this->theme_ == esphelm::Theme::NIGHT ? esphelm::PREFS_MIN_NIGHT : esphelm::PREFS_MIN_DAY;
  s.can_sleep = this->layout_.settings.screen_timeout > 0;
  s.sound = this->has_sound_();
  s.volume = this->sound_volume_();
  s.touch_sounds = this->sound_touch_();
  s.muted = this->sound_mute_();
#ifdef USE_ESPHELM_WIFI_SETUP
  s.wifi = true;
#endif
  s.ap_active = this->ap_active_();
  if (s.ap_active) {
    s.ap_ssid = this->ap_ssid_();
    s.ap_password = this->ap_password_;
  }
  s.server_choice = this->test_servers_ || !this->signalk_->server_configured();
  s.scanning = !this->test_servers_ && this->signalk_->scanning();
  s.refused_certificate = this->signalk_->tls_refused_fingerprint(8);
  if (this->info_fixed_ && !s.refused_certificate.empty())
    s.refused_certificate = "test";  // it differs per run
  for (const signalk::ServerCandidate &server : this->servers_()) {
    // "name  address:port"; the fonts only have ASCII.
    std::string text = server.hostname.empty() ? server.address : server.hostname;
    for (char &ch : text) {
      if (static_cast<unsigned char>(ch) < 0x20 || static_cast<unsigned char>(ch) > 0x7e)
        ch = '?';
    }
    s.servers.push_back(text + "  " + server.connect_host() + ":" + std::to_string(server.port));
  }
  return s;
}

// ---- Setup without configuration (ADR-0026) ----

#ifdef USE_ESPHELM_MONO
void EsphelmRuntime::mono_flush_cb_(lv_event_t *e) {
  lv_display_t *disp = static_cast<lv_display_t *>(lv_event_get_target(e));
  const auto *area = static_cast<const lv_area_t *>(lv_event_get_param(e));
  lv_draw_buf_t *buf = lv_display_get_buf_active(disp);
  const lv_color_format_t format = lv_display_get_color_format(disp);
  // ESPHome sets big-endian displays to RGB565_SWAPPED since 2026.12 (RGB565 before).
  if (area == nullptr || buf == nullptr ||
      (format != LV_COLOR_FORMAT_RGB565 && format != LV_COLOR_FORMAT_RGB565_SWAPPED))
    return;
  const bool swapped = format == LV_COLOR_FORMAT_RGB565_SWAPPED;
  // Partial rendering: the buffer holds just this area, row after row; otherwise the whole screen.
#ifdef USE_ESPHELM_MONO_INK_ON
  const bool ink_on = true;  // an ESPHome binary display: "on" pixels are ink (esphelm_tiles_mono ink_on)
#else
  const bool ink_on = false;
#endif
  if (lv_display_get_render_mode(disp) == LV_DISPLAY_RENDER_MODE_PARTIAL)
    esphelm::mono::threshold_block(buf->data, lv_area_get_width(area), lv_area_get_height(area), buf->header.stride,
                                   ink_on, swapped);
  else
    esphelm::mono::threshold_block(buf->data, buf->header.w, buf->header.h, buf->header.stride, ink_on, swapped);
}
#endif

void EsphelmRuntime::setup_ap_() {
  if (std::getenv("ESPHELM_TEST_SETUP") != nullptr) {
    this->ap_password_ = "Xk7pQ2mZ9t";  // the host build's setup screens: always the same
    return;
  }
#ifdef USE_WIFI_AP
  if (wifi::global_wifi_component == nullptr || !wifi::global_wifi_component->has_ap())
    return;
  StoredLayout saved;
  if (this->store_.load(Slot::AP, saved) && saved.etag == "ap" && esphelm::valid_ap_password(saved.body)) {
    this->ap_password_ = saved.body;
  } else {
#ifdef USE_ESP32_FRAMEWORK_ESP_IDF
    // The RNG is only truly random while the radio or this entropy source runs, and the radio isn't
    // on yet (on the P4 it is on the network coprocessor). Made once per display.
    bootloader_random_enable();
    this->ap_password_ = esphelm::make_ap_password([]() { return esp_random(); });
    bootloader_random_disable();
#else
    this->ap_password_ = esphelm::make_ap_password([]() { return random_uint32(); });
#endif
    // Not saved: still a random password, only another one after every restart.
    if (!this->store_.save(Slot::AP, {"ap", this->ap_password_}))
      ESP_LOGW(TAG, "The setup network's password could not be saved");
  }
  wifi::WiFiAP ap = wifi::global_wifi_component->get_ap();
  ap.set_password(this->ap_password_);
  wifi::global_wifi_component->set_ap(ap);
#endif
}

void EsphelmRuntime::tick_network_() {
#ifdef USE_WIFI_AP
  if (!this->wifi_seen_ && this->wifi_connected_()) {
    this->wifi_seen_ = true;
    // From the first connection on, losing the network (the boat's router switched off) never
    // brings the setup network up: only a power-up without Wi-Fi, or a factory reset, does.
    wifi::global_wifi_component->set_ap_timeout(0);
    ESP_LOGD(TAG, "Wi-Fi connected; the setup network stays off until the next power-up");
  }
#endif
}

bool EsphelmRuntime::ap_active_() const {
  if (!this->test_setup_.empty())
    return this->test_setup_ == "ap";
#ifdef USE_WIFI_AP
  return wifi::global_wifi_component != nullptr && wifi::global_wifi_component->is_ap_active();
#else
  return false;
#endif
}

std::string EsphelmRuntime::ap_ssid_() const {
  if (!this->test_setup_.empty())
    return "esphelm-sdl-a1b2c3";
#ifdef USE_WIFI_AP
  // No SSID in the YAML: ESPHome names the network after the device (with its MAC suffix).
  if (wifi::global_wifi_component != nullptr) {
    const std::string ssid(wifi::global_wifi_component->get_ap().get_ssid().c_str());
    if (!ssid.empty())
      return ssid;
  }
#endif
  return App.get_name().substr(0, 32);
}

bool EsphelmRuntime::wifi_connected_() const {
  if (!this->test_setup_.empty())
    return this->test_setup_ != "ap" && this->test_setup_ != "joining";
#ifdef USE_WIFI
  return wifi::global_wifi_component != nullptr && wifi::global_wifi_component->is_connected();
#else
  return true;  // the host build is always on the network
#endif
}

const std::vector<signalk::ServerCandidate> &EsphelmRuntime::servers_() const {
  return this->test_servers_ ? this->test_server_list_ : this->signalk_->servers_found();
}

void EsphelmRuntime::factory_reset_() {
#if defined(USE_ESPHELM_WIFI_SETUP) && defined(USE_ESP32)
  // ESPHome's factory reset, as its factory_reset button does it. ESPHome can't forget one Wi-Fi network
  // (an empty one still counts as set), and its preference reset erases the whole NVS partition: the
  // network, the SignalK token and server, the cached layouts, the display's choices and the setup
  // password (ADR-0026). After the restart the setup network comes up at once.
  ESP_LOGW(TAG, "Factory reset; restarting into the setup network");
  global_preferences->reset();
  App.safe_reboot();
#else
  ESP_LOGW(TAG, "Factory reset: this build has no setup network to come back to");
#endif
}

int EsphelmRuntime::rotation_() const {
#ifdef USE_ESPHELM_ROTATION
  if (this->lvgl_ != nullptr)
    return static_cast<int>(this->lvgl_->get_rotation());  // DisplayRotation is in degrees
#endif
  return 0;
}

void EsphelmRuntime::rotate_(int degrees) {
#ifdef USE_ESPHELM_ROTATION
  if (this->lvgl_ != nullptr) {
    if (degrees == this->rotation_())
      return;
    this->lvgl_->set_rotation(degrees);
    lv_display_t *disp = lv_display_get_default();
    ESP_LOGI(TAG, "Rotation: %d degrees, %d x %d", degrees, (int) lv_display_get_horizontal_resolution(disp),
             (int) lv_display_get_vertical_resolution(disp));
    if (this->popup_.is_open())
      this->popup_.close();
    if (this->panel_.is_open())
      this->panel_.close();
    this->pages_.close();
    // The editor previews this display at its turned size.
    this->hello_due_ = true;
    this->next_hello_ms_ = 0;
    return;
  }
#endif
  if (degrees != 0 && !this->rotation_ignored_logged_) {
    ESP_LOGW(TAG, "The layout turns the display %d degrees, but this board can't turn (no lvgl rotation:)", degrees);
    this->rotation_ignored_logged_ = true;
  }
}

void EsphelmRuntime::tick_panel_(uint32_t now) {
  if (!this->panel_.is_open())
    return;
  if (this->panel_.tick(now, this->panel_state_(), this->alarms_.height()))
    this->alarms_.raise();
  int8_t choice;
  if (this->panel_.take_choice(choice))
    this->set_theme_choice_(choice);
  int percent;
  bool done;
  if (this->panel_.take_brightness(percent, done)) {
    const bool night = this->theme_ == esphelm::Theme::NIGHT;
    (night ? this->prefs_.brightness_night : this->prefs_.brightness_day) = static_cast<int16_t>(percent);
    this->prefs_.set_base(this->layout_.settings, this->base_theme_);
    this->apply_brightness_();
    if (done) {
      ESP_LOGI(TAG, "Brightness chosen on the display: %d %% (%s)", percent, night ? "night" : "day");
      this->save_prefs_();
    }
  }
  int volume;
  bool volume_done;
  if (this->panel_.take_volume(volume, volume_done)) {
    this->prefs_.volume = static_cast<int16_t>(volume);
    this->prefs_.set_base(this->layout_.settings, this->base_theme_);
    this->apply_sound_();
    if (volume_done) {
      ESP_LOGI(TAG, "Volume chosen on the display: %d %%", volume);
      this->save_prefs_();
#ifdef USE_ESPHELM_SOUND
      this->sound_.click(true);  // how loud it is now
#endif
    }
  }
  bool touch_sounds;
  if (this->panel_.take_touch_sounds(touch_sounds)) {
    ESP_LOGI(TAG, "Touch sounds %s on the display", touch_sounds ? "on" : "off");
    this->prefs_.touch = touch_sounds ? 1 : 0;
    this->prefs_.set_base(this->layout_.settings, this->base_theme_);
    this->apply_sound_();
    this->save_prefs_();
  }
  bool muted;
  if (this->panel_.take_mute(muted)) {
    ESP_LOGI(TAG, "Sound %s on the display", muted ? "off" : "on");
    this->prefs_.mute = muted ? 1 : 0;
    this->prefs_.set_base(this->layout_.settings, this->base_theme_);
    this->apply_sound_();
    this->save_prefs_();
    if (this->has_layout_)
      this->build_page_(this->page_);  // the footer's crossed-out speaker
  }
  if (this->panel_.take_sleep()) {
    ESP_LOGI(TAG, "Screen off from the settings");
    this->panel_.close();
    this->sleep_();
  }
  if (this->panel_.take_factory_reset())
    this->factory_reset_();
  if (this->panel_.take_forget_server()) {
    ESP_LOGI(TAG, "Forget server from the settings");
    if (!this->test_servers_)
      this->signalk_->forget_server();
  }
  if (this->panel_.take_scan() && !this->test_servers_)
    this->signalk_->scan_servers();
  int index;
  if (this->panel_.take_server(index) && index < static_cast<int>(this->servers_().size())) {
    const signalk::ServerCandidate server = this->servers_()[index];
    ESP_LOGI(TAG, "Server chosen in the settings: %s:%u", server.connect_host().c_str(), server.port);
    if (!this->test_servers_)
      this->signalk_->choose_server(server);
  }
  this->panel_.take_close();
}

/// "3 d 04:05:06", or "04:05:06" under a day.
static std::string uptime_text(uint64_t seconds) {
  char buf[32];
  const unsigned d = static_cast<unsigned>(seconds / 86400);
  const unsigned hms = static_cast<unsigned>(seconds % 86400);
  if (d > 0)
    std::snprintf(buf, sizeof(buf), "%u d %02u:%02u:%02u", d, hms / 3600, hms / 60 % 60, hms % 60);
  else
    std::snprintf(buf, sizeof(buf), "%02u:%02u:%02u", hms / 3600, hms / 60 % 60, hms % 60);
  return buf;
}

void EsphelmRuntime::fill_info_(std::vector<InfoRow> &rows, bool network) const {
  char buf[48];
  const uint32_t now = millis();
  lv_display_t *disp = lv_display_get_default();
  // Values that change by themselves read "test" under ESPHELM_TEST_INFO=fixed, for screenshots.
  static const char *const CHANGING[] = {"Up", "Free memory", "Signal", "Deltas", "Dropped", "Last delta", "UTC",
                                         "Certificate"};
  const auto fix = [&]() {
    if (!this->info_fixed_)
      return;
    for (InfoRow &row : rows) {
      for (const char *n : CHANGING) {
        // No certificate pinned ("-") is the same on every run.
        if (std::strcmp(row.name, n) == 0 && !(std::strcmp(n, "Certificate") == 0 && row.value == "-"))
          row.value = "test";
      }
    }
  };

  const std::string &host = this->signalk_->get_host();
  const std::string server =
      host.empty() ? std::string("searching") : host + ":" + std::to_string(this->signalk_->get_port());
  const char *stream;
  switch (this->signalk_->access_state()) {
    case signalk::SignalKAccessState::PENDING_APPROVAL:
      stream = "waiting for approval";
      break;
    case signalk::SignalKAccessState::DENIED:
      stream = "access denied";
      break;
    default:
      stream = this->signalk_->is_stream_connected() ? "connected" : "not connected";
  }
  // HTTPS with the server's certificate pinned on first use (ADR-0043).
  const signalk::SignalKTlsState tls = this->signalk_->tls_state();
  static const char *const SECURITY[] = {"HTTP", "HTTPS, pinning", "HTTPS", "HTTPS, refused"};
  const char *security = SECURITY[static_cast<int>(tls)];
  if (tls == signalk::SignalKTlsState::REFUSED)
    stream = "certificate changed";

  if (network) {
    // As many rows on every build: the panel builds its labels once.
    rows.push_back({"Wi-Fi", "Network", "-"});
    rows.push_back({nullptr, "Signal", "-"});
#ifdef USE_WIFI
    if (wifi::global_wifi_component != nullptr && wifi::global_wifi_component->is_connected()) {
      char ssid[wifi::SSID_BUFFER_SIZE];
      rows[0].value = wifi::global_wifi_component->wifi_ssid_to(ssid);
      std::snprintf(buf, sizeof(buf), "%d dBm", wifi::global_wifi_component->wifi_rssi());
      rows[1].value = buf;
    } else {
      rows[0].value = "not connected";
    }
#endif
    std::string ip = "-";
#ifdef USE_NETWORK
    for (const auto &addr : network::get_ip_addresses()) {
      char ip_buf[network::IP_ADDRESS_BUFFER_SIZE];
      if (addr.is_ip4() && std::strcmp(addr.str_to(ip_buf), "0.0.0.0") != 0) {
        ip = ip_buf;
        break;
      }
    }
#endif
    rows.push_back({nullptr, "IP", ip});
    rows.push_back({nullptr, "Setup network", this->ap_active_() ? std::string("on") : std::string("off")});
    const signalk::ServerCandidate &bound = this->signalk_->current_server();
    rows.push_back({"SignalK server", "Address", server});
    rows.push_back({nullptr, "Name", this->signalk_->server_configured() || bound.hostname.empty()
                                         ? std::string("-")
                                         : bound.hostname});
    rows.push_back({nullptr, "Stream", stream});
    rows.push_back({nullptr, "Security", security});
    // The start of the pinned certificate's SHA-256, as `openssl x509 -fingerprint -sha256` shows it.
    const std::string pin = this->signalk_->tls_fingerprint(8);
    rows.push_back({nullptr, "Certificate", pin.empty() ? std::string("-") : pin});
    fix();
    return;
  }

  rows.push_back({"Display", "Id", this->device_id_});
  rows.push_back({nullptr, "Board", this->board_});
  {
    // The version, and the start of the build id (ADR-0036) unless the screenshot tests fix the values.
    std::string fw = FIRMWARE_VERSION;
    const std::string build = firmware_build_id();
    if (!build.empty() && !this->info_fixed_)
      fw += " (" + build.substr(0, 8) + ")";
    rows.push_back({nullptr, "Firmware", fw});
  }
  const int degrees = this->rotation_();
  if (degrees == 0)
    std::snprintf(buf, sizeof(buf), "%d x %d", (int) lv_display_get_horizontal_resolution(disp),
                  (int) lv_display_get_vertical_resolution(disp));
  else
    std::snprintf(buf, sizeof(buf), "%d x %d, turned %d°", (int) lv_display_get_horizontal_resolution(disp),
                  (int) lv_display_get_vertical_resolution(disp), degrees);
  rows.push_back({nullptr, "Screen", buf});
  rows.push_back({nullptr, "Up", uptime_text(millis_64() / 1000)});
#ifdef USE_ESP32_FRAMEWORK_ESP_IDF
  const unsigned internal = heap_caps_get_free_size(MALLOC_CAP_INTERNAL) / 1024;
  if (this->psram_)
    std::snprintf(buf, sizeof(buf), "%u KB, PSRAM %u KB", internal,
                  (unsigned) (heap_caps_get_free_size(MALLOC_CAP_SPIRAM) / 1024));
  else
    std::snprintf(buf, sizeof(buf), "%u KB", internal);
  rows.push_back({nullptr, "Free memory", buf});
#endif

  rows.push_back({"SignalK", "Server", server});
  rows.push_back({nullptr, "Stream", stream});
  rows.push_back({nullptr, "Security", security});
  rows.push_back({nullptr, "Deltas", std::to_string(this->signalk_->deltas_received())});
  rows.push_back({nullptr, "Dropped", std::to_string(this->signalk_->messages_dropped())});
  const uint32_t last = this->signalk_->last_delta_ms();
  if (last == 0)
    rows.push_back({nullptr, "Last delta", "-"});
  else
    rows.push_back({nullptr, "Last delta", uptime_text((now - last) / 1000) + " ago"});
  rows.push_back({nullptr, "Paths", std::to_string(this->signalk_->subscribed_paths())});

  static const char *const STATES[] = {"unknown", "not adopted", "no layout", "adopted"};
  rows.push_back({"Layout", "Name", this->has_layout_ ? this->layout_.id : std::string("-")});
  std::string version = this->etag_;
  version.erase(std::remove(version.begin(), version.end(), '"'), version.end());
  rows.push_back({nullptr, "Version", version.empty() ? std::string("-") : version});
  rows.push_back({nullptr, "From", this->has_layout_ ? this->layout_origin_ : "-"});
  rows.push_back({nullptr, "Pages", std::to_string(this->has_layout_ ? this->layout_.pages.size() : 0)});
  rows.push_back({nullptr, "Plugin", STATES[static_cast<int>(this->server_state_)]});

  int64_t utc;
  if (this->utc_now_(utc)) {
    char time_buf[9], date_buf[16];
    const char *suffix;
    esphelm::wallclock::time_text(utc, false, true, time_buf, sizeof(time_buf), suffix);
    esphelm::wallclock::date_text(utc, esphelm::wallclock::DateFormat::YMD, date_buf, sizeof(date_buf));
    std::snprintf(buf, sizeof(buf), "%s %s", date_buf, time_buf);
    rows.push_back({"Clock", "UTC", buf});
    rows.push_back({nullptr, "From", this->clock_source_});
  } else {
    // As many rows either way: the panel builds its labels once.
    rows.push_back({"Clock", "UTC", "not set"});
    rows.push_back({nullptr, "From", "-"});
  }
  const std::string &zone = this->layout_.settings.time_zone_name;
  rows.push_back({nullptr, "Time zone", zone.empty() ? std::string("UTC") : zone});
  fix();
}

// ---- Boot guard (ADR-0013) ----

void EsphelmRuntime::check_boot_record_(const std::string &cached_etag) {
  StoredLayout rec;
  if (!this->store_.load(Slot::BOOT, rec))
    return;
  const unsigned attempts = std::strtoul(rec.body.c_str(), nullptr, 10);
  const size_t nl = rec.body.find('\n');
  if (nl != std::string::npos)
    this->bad_etag_ = rec.body.substr(nl + 1);
  if (attempts == 0 || rec.etag.empty() || !crash_reset())
    return;  // the last boot survived its layout, or ended by power cut / restart
  // A fetched layout that crashed before it was cached, or a cached one that crashed repeatedly.
  if (rec.etag != cached_etag || attempts >= MAX_BOOT_ATTEMPTS) {
    ESP_LOGE(TAG, "Layout %s crashed the display (%u attempt%s); skipping it", rec.etag.c_str(), attempts,
             attempts == 1 ? "" : "s");
    this->bad_etag_ = rec.etag;
    this->save_boot_record_();
  } else {
    ESP_LOGW(TAG, "The display crashed while showing layout %s; trying it once more", rec.etag.c_str());
    this->boot_etag_ = rec.etag;
    this->boot_attempts_ = attempts;
  }
}

void EsphelmRuntime::save_boot_record_() {
  this->store_.save(Slot::BOOT, {this->boot_etag_, std::to_string(this->boot_attempts_) + "\n" + this->bad_etag_});
}

void EsphelmRuntime::clean_exit() {
  if (this->boot_attempts_ != 0) {
    this->boot_attempts_ = 0;
    this->save_boot_record_();
  }
}

bool EsphelmRuntime::build_page_(size_t index) {
  WidgetEnv env;
  env.fonts = this->fonts_;
  env.colors = colors_for(this->layout_.theme);
  env.default_stale_ms = this->stale_after_ms_;
  env.put = [this](const std::string &path, const PutValue &value) { this->signalk_->put_request(path, value); };
  env.can_put = [this]() { return this->signalk_->is_connected(); };
  env.psram = this->psram_;
  env.night = esphelm::red_only(this->layout_.theme);
  env.dark = esphelm::dark_page(this->layout_.theme);
  env.has_history = [this](const std::string &key) { return this->history_.find(key) >= 0; };
  env.history = &this->history_;
  env.utc_now = [this](int64_t &utc) { return this->utc_now_(utc); };
  env.time_zone = this->layout_.settings.time_zone;
  env.open_history = [this](const std::string &id) { this->history_wanted_ = id; };
  env.alarms = &this->alarms_;
  env.forecast = &this->forecast_;
  env.tide = this->tide_.get();
  env.fingers = &this->fingers_;
  env.race = &this->race_;
  env.race_command = [this](const std::string &command) { this->race_command_(command); };
  env.touch = this->touch_;
  env.ack_alarm = [this](const std::string &path) { return this->alarms_.ack(path); };
#ifdef USE_ESPHELM_CHARTS
  env.charts = &this->charts_;
#endif
  if (!this->renderer_.show_page(this->layout_, index, env, this->widgets_))
    return false;
  this->page_ = index;
  this->subscribe_page_();
  const esphelm::Page &p = this->layout_.pages[index];
  ESP_LOGI(TAG, "Page %u/%u \"%s\"", (unsigned) index + 1, (unsigned) this->layout_.pages.size(),
           (p.title.empty() ? p.id : p.title).c_str());
  return true;
}

void EsphelmRuntime::show_page(size_t index) {
  if (!this->has_layout_ || index >= this->layout_.pages.size() || index == this->page_)
    return;
  if (!this->build_page_(index)) {
    // Out of memory on that page: go back to the one that worked.
    this->build_page_(this->page_);
  }
  this->queue_meta_reads_();
}

void EsphelmRuntime::tap(const std::string &tile_id, const std::string &part) {
  if (tile_id == "@alarm") {  // not a tile id (ids can't contain "@"): the alarm banner
    // A display without touch acknowledges with a button (BOOT on the RLCD); with no alarm shown
    // and a race timer on the page, the same press starts the countdown, then syncs it (ADR-0063).
    if (part == "ack" && this->alarms_.height() == 0 && this->page_has_race_() && !this->asleep_) {
      this->race_command_("sync");
      lv_display_trigger_activity(nullptr);
      return;
    }
    this->alarms_.tap(part);
    return;
  }
  if (tile_id == "@race") {  // the race timer (ADR-0063): sync, reset, minus, plus, boat, pin; advance:<ms> in tests
    if (part.rfind("advance:", 0) == 0)
      this->race_.advance(static_cast<uint32_t>(std::strtoul(part.c_str() + 8, nullptr, 10)));
    else
      this->race_command_(part);
    return;
  }
  if (tile_id == "@history") {  // the history popup's buttons: close, 10m, 1h, 6h
    this->popup_.tap(part);
    return;
  }
  if (tile_id == "@theme") {  // day/night, as the panel's buttons would
    this->theme_toggle_wanted_ = true;
    return;
  }
  if (tile_id == "@next") {  // a hardware button (displays without touch): the next page, round
    if (this->asleep_)
      this->wake_wanted_ = true;  // the first press only wakes the screen
    else
      this->next_page_wanted_ = true;
    lv_display_trigger_activity(nullptr);
    return;
  }
  if (tile_id == "@footer") {  // a hardware button: hide the footer, or bring it back
    if (this->asleep_)
      this->wake_wanted_ = true;  // the first press only wakes the screen
    else
      this->footer_toggle_wanted_ = true;
    lv_display_trigger_activity(nullptr);
    return;
  }
  if (tile_id == "@pages") {  // the footer's title (ADR-0056): open the page list, or its buttons
    lv_display_trigger_activity(nullptr);
    if (part.empty())
      this->pages_wanted_ = true;
    else
      this->pages_.tap(part);
    return;
  }
  if (tile_id == "@menu") {  // the footer's menu button
    lv_display_trigger_activity(nullptr);  // as a touch would
    this->menu_wanted_ = true;
    return;
  }
  if (tile_id == "@settings") {  // the settings panel's controls (SettingsPanel::tap)
    lv_display_trigger_activity(nullptr);
    this->panel_.tap(part);
    return;
  }
  if (tile_id == "@screen") {  // a touch on the switched-off screen
    if (this->asleep_)
      this->wake_wanted_ = true;
    else
      lv_display_trigger_activity(nullptr);
    return;
  }
  if (this->popup_.is_open() || this->panel_.is_open() || this->pages_.is_open()) {
    ESP_LOGW(TAG, "tap: %s is under the %s", tile_id.c_str(),
             this->popup_.is_open() ? "history popup" : this->panel_.is_open() ? "settings" : "page list");
    return;
  }
  for (auto &w : this->widgets_) {
    if (w->id() == tile_id) {
      w->tap(part);
      return;
    }
  }
  ESP_LOGW(TAG, "tap: no tile \"%s\" on this page", tile_id.c_str());
}

void EsphelmRuntime::clear_layout_() {
  for (uint32_t id : this->listeners_)
    this->signalk_->remove_listener(id);
  this->listeners_.clear();
  if (!this->sun_path_.empty()) {
    this->signalk_->remove_listener(this->sun_listener_);
    this->sun_path_.clear();
  }
  if (!this->clock_path_.empty()) {
    this->signalk_->remove_listener(this->clock_listener_);
    this->clock_path_.clear();
  }
  if (this->asleep_)
    this->wake_("no layout");
  this->popup_.close();
  this->panel_.close();
  this->pages_.close();
  this->history_.clear();
  this->widgets_.clear();
  this->has_layout_ = false;
  this->etag_.clear();
  this->body_.clear();
}

void EsphelmRuntime::subscribe_page_() {
  // Listeners derive from the visible page: one per unique path. SignalK batches the change
  // (incremental subscribe, or unsubscribe-all + resubscribe) and replays cached values.
  for (uint32_t id : this->listeners_)
    this->signalk_->remove_listener(id);
  this->listeners_.clear();
  std::vector<std::string> paths;
  for (const auto &w : this->widgets_)
    w->paths(paths);
  // History records on every page, so it also listens to the value tiles it can't see.
  for (size_t i = 0; i < this->history_.size(); i++)
    paths.push_back(this->history_.path(i));
  std::sort(paths.begin(), paths.end());
  paths.erase(std::unique(paths.begin(), paths.end()), paths.end());
  for (const auto &path : paths) {
    if (path.empty())
      continue;
    this->listeners_.push_back(this->signalk_->add_listener(
        path, [this](const std::string &p, ArduinoJson::JsonVariantConst v) { this->on_value_(p, v); }));
  }
  // The new page's tiles get the last value of every path that stays subscribed (SignalK only
  // replays the paths it newly subscribes), at the time they came; values of paths no longer
  // followed are dropped.
  for (auto it = this->last_values_.begin(); it != this->last_values_.end();) {
    if (!std::binary_search(paths.begin(), paths.end(), it->first)) {
      it = this->last_values_.erase(it);
      continue;
    }
    ArduinoJson::JsonDocument doc;
    if (ArduinoJson::deserializeJson(doc, it->second.json) == ArduinoJson::DeserializationError::Ok) {
      for (auto &w : this->widgets_)
        w->on_value(it->first, doc.as<ArduinoJson::JsonVariantConst>(), it->second.ms);
    }
    ++it;
  }
}

void EsphelmRuntime::on_value_(const std::string &path, ArduinoJson::JsonVariantConst value) {
  const uint32_t now = millis();
  // Kept for the next page (subscribe_page_); the string keeps its capacity between updates.
  LastValue &last = this->last_values_[path];
  last.json.clear();
  ArduinoJson::serializeJson(value, last.json);
  last.ms = now;
  for (auto &w : this->widgets_)
    w->on_value(path, value, now);
  for (size_t i = 0; i < this->history_.size(); i++) {
    double v;
    if (this->history_.path(i) == path && display_number(value, this->history_.unit(i), v))
      this->history_.record(i, v, now);
  }
}

// ---- Zones from the server's metadata (ADR-0020) ----

using esphelm::has_zones;  // esphelm_apply_zones.h

bool EsphelmRuntime::on_visible_page_(const std::string &path) const {
  if (!this->has_layout_ || this->page_ >= this->layout_.pages.size())
    return false;
  for (const auto &t : this->layout_.pages[this->page_].tiles) {
    if (has_zones(t) && t.data.path == path)
      return true;
  }
  return false;
}

void EsphelmRuntime::on_meta_changed_(const std::string &path) {
  if (!this->on_visible_page_(path))
    return;
  ESP_LOGD(TAG, "Metadata of %s changed", path.c_str());
  if (std::find(this->meta_queue_.begin(), this->meta_queue_.end(), path) == this->meta_queue_.end())
    this->meta_queue_.push_back(path);
  // The server may still be storing it, and a change often comes as several deltas.
  this->meta_not_before_ms_ = millis() + META_DEBOUNCE_MS;
}

void EsphelmRuntime::queue_meta_reads_() {
  this->meta_queue_.clear();
  if (this->page_ >= this->layout_.pages.size())
    return;
  for (const auto &t : this->layout_.pages[this->page_].tiles) {
    if (has_zones(t) && !t.data.path.empty() &&
        std::find(this->meta_queue_.begin(), this->meta_queue_.end(), t.data.path) == this->meta_queue_.end())
      this->meta_queue_.push_back(t.data.path);
  }
}

void EsphelmRuntime::pump_meta_(uint32_t now, bool ready) {
  if (!this->has_layout_)
    return;
  if (ready && now >= this->next_meta_read_ms_) {
    this->next_meta_read_ms_ = now + META_READ_INTERVAL_MS;
    this->queue_meta_reads_();
  }
  if (ready && !this->meta_in_flight_ && !this->meta_queue_.empty() && now >= this->meta_not_before_ms_) {
    this->meta_path_ = this->meta_queue_.front();
    this->meta_queue_.erase(this->meta_queue_.begin());
    std::string url = this->meta_path_;
    std::replace(url.begin(), url.end(), '.', '/');
    HttpRequest req;
    req.kind = RequestKind::META;
    req.url = this->signalk_->base_url() + "/signalk/v1/api/vessels/self/" + url + "/meta";
    req.token = this->signalk_->get_token();
    req.max_body = META_MAX_BODY;
    req.tag = this->meta_generation_;
    this->client_.submit(std::move(req));
    this->meta_in_flight_ = true;
  }
  // Not under the popup or while asleep: they stay as they are, and the page catches up after.
  if (this->zones_dirty_ && !this->popup_.is_open() && !this->asleep_) {
    this->zones_dirty_ = false;
    if (!this->build_page_(this->page_))
      ESP_LOGW(TAG, "Out of memory rebuilding the page with new zones");
  }
}

void EsphelmRuntime::handle_meta_(const HttpResult &result) {
  this->meta_in_flight_ = false;
  if (result.tag != this->meta_generation_)
    return;  // read for an older layout
  if (result.status == 200 && !result.truncated) {
    std::vector<esphelm::ServerZone> zones;
    if (esphelm::parse_meta_zones(result.body, zones)) {
      if (zones.empty())
        this->server_zones_.erase(this->meta_path_);
      else
        this->server_zones_[this->meta_path_] = std::move(zones);
    } else {
      ESP_LOGW(TAG, "Unreadable metadata for %s; keeping its zones", this->meta_path_.c_str());
    }
  } else if (result.status == 200) {
    ESP_LOGW(TAG, "Metadata of %s is over %u bytes; keeping its zones", this->meta_path_.c_str(),
             (unsigned) META_MAX_BODY);
  } else if (result.status == 404) {
    this->server_zones_.erase(this->meta_path_);  // the server has no metadata for it
  } else {
    // Transport error, 401, 5xx: says nothing about the zones. The next read tries again.
    ESP_LOGD(TAG, "Metadata of %s not read (HTTP %d)", this->meta_path_.c_str(), result.status);
  }
  if (this->meta_queue_.empty() && this->apply_server_zones_())
    this->zones_dirty_ = true;
}

bool EsphelmRuntime::apply_server_zones_() {
  return esphelm::apply_server_zones(this->layout_, this->server_zones_, this->page_,
                                     [](const esphelm::Tile &t, size_t, bool from_server) {
                                       ESP_LOGI(TAG, "Tile %s: %u zones, %s", t.id.c_str(), (unsigned) t.zones.size(),
                                                from_server ? "from the server" : "its own");
                                     });
}

// ---- History from the server (ADR-0049) ----

/// A series key in a URL path: tile ids are [a-z0-9_-], a wind rose value adds "/<name>".
static std::string url_path_segment(const std::string &s) {
  static const char *hex = "0123456789ABCDEF";
  std::string out;
  for (char c : s) {
    if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_' ||
        c == '.') {
      out.push_back(c);
    } else {
      out.push_back('%');
      out.push_back(hex[(static_cast<unsigned char>(c) >> 4) & 0xF]);
      out.push_back(hex[static_cast<unsigned char>(c) & 0xF]);
    }
  }
  return out;
}

void EsphelmRuntime::pump_history_(uint32_t now, bool ready) {
  if (!this->server_history_ || !this->has_layout_ || this->history_in_flight_ || !ready ||
      now < this->history_not_before_ms_ || this->client_.busy())
    return;
  int next = -1;
  bool waiting = false;
  for (size_t i = 0; i < this->history_.size(); i++) {
    if (this->history_.backfill_due(i, now)) {
      next = static_cast<int>(i);
      break;
    }
    waiting = waiting || this->history_.wants_backfill(i);
  }
  if (next < 0) {
    // The summary once nothing is left to ask, not while a value waits to be asked again.
    if (!waiting && this->history_asked_ > 0) {
      ESP_LOGI(TAG, "History: %u of %u values filled from the server", (unsigned) this->history_filled_,
               (unsigned) this->history_asked_);
      this->history_asked_ = 0;
    }
    return;
  }
  // The key of entry `next`: find() is by key, so walk the layout's series for it.
  std::vector<HistorySeries> series;
  for (const auto &page : this->layout_.pages)
    for (const auto &tile : page.tiles)
      tile_series(tile, series);
  this->history_key_.clear();
  for (const auto &s : series) {
    if (this->history_.find(s.key) == next) {
      this->history_key_ = s.key;
      break;
    }
  }
  if (this->history_key_.empty()) {
    this->history_.set_backfilled(static_cast<size_t>(next));
    return;
  }
  HttpRequest req;
  req.kind = RequestKind::HISTORY;
  req.url = this->base_url_() + "/devices/" + this->device_id_ + "/history/" + url_path_segment(this->history_key_) +
            "?windows=" + std::to_string(this->history_.windows());
  req.token = this->signalk_->get_token();
  req.max_body = esphelm::sizes::HISTORY_BACKFILL_MAX_BODY;
  req.tag = this->history_generation_;
  this->client_.submit(std::move(req));
  this->history_in_flight_ = true;
}

int EsphelmRuntime::forecast_days_() const {
  int days = 0;
  for (const auto &page : this->layout_.pages)
    for (const auto &tile : page.tiles)
      if (tile.type == esphelm::TileType::FORECAST)
        days = std::max(days, static_cast<int>(tile.forecast.days));
  return days;
}

void EsphelmRuntime::pump_forecast_(uint32_t now, bool ready) {
  if (!this->server_forecast_ || !this->has_layout_ || this->forecast_in_flight_ || !ready ||
      now < this->forecast_next_ms_ || this->client_.busy())
    return;
  const int days = this->forecast_days_();
  if (days == 0) {
    this->forecast_next_ms_ = now + FORECAST_REFRESH_MS;  // looked at again with the next layout
    return;
  }
  HttpRequest req;
  req.kind = RequestKind::FORECAST;
  req.url = this->base_url_() + "/devices/" + this->device_id_ + "/forecast?days=" + std::to_string(days);
  req.token = this->signalk_->get_token();
  req.max_body = esphelm::sizes::FORECAST_MAX_BODY;
  this->client_.submit(std::move(req));
  this->forecast_in_flight_ = true;
}

void EsphelmRuntime::handle_forecast_(const HttpResult &result) {
  this->forecast_in_flight_ = false;
  const uint32_t now = millis();
  if (result.status == 200 && !result.truncated) {
    this->forecast_next_ms_ = now + FORECAST_REFRESH_MS;
    esphelm::forecast::Data data;
    const char *why = "";
    if (!esphelm::forecast::parse(result.body.data(), result.body.size(), data, why)) {
      ESP_LOGW(TAG, "Forecast refused (%s); keeping the last one", why);
      return;
    }
    this->forecast_.set(data);
    ESP_LOGI(TAG, "Forecast: %u days", (unsigned) data.count);
    if (result.body != this->forecast_body_) {
      this->forecast_body_ = result.body;
      if (!this->store_.save(Slot::FORECAST, {"forecast", this->forecast_body_}))
        ESP_LOGW(TAG, "Forecast not saved to flash");
    }
  } else if (result.status == 404) {
    // Turned off, or no provider: not again until a hello says otherwise.
    this->server_forecast_ = false;
    ESP_LOGI(TAG, "Forecast not available (HTTP 404)");
  } else {
    // Too large, no position yet (409), the provider failed (502), a transport error: later.
    this->forecast_next_ms_ = now + FORECAST_RETRY_MS;
    ESP_LOGW(TAG, "Forecast not read (HTTP %d%s); trying again in %u min", result.status,
             result.truncated ? ", too large" : "", (unsigned) (FORECAST_RETRY_MS / 60000));
  }
}

bool EsphelmRuntime::has_tide_tile_() const {
  for (const auto &page : this->layout_.pages)
    for (const auto &tile : page.tiles)
      if (tile.type == esphelm::TileType::TIDE)
        return true;
  return false;
}

void EsphelmRuntime::pump_tide_(uint32_t now, bool ready) {
  if (!this->server_tide_ || !this->has_layout_ || this->tide_in_flight_ || !ready || now < this->tide_next_ms_ ||
      this->client_.busy())
    return;
  if (!this->has_tide_tile_()) {
    this->tide_next_ms_ = now + TIDE_REFRESH_MS;  // looked at again with the next layout
    return;
  }
  HttpRequest req;
  req.kind = RequestKind::TIDE;
  req.url = this->base_url_() + "/devices/" + this->device_id_ + "/tide";
  req.token = this->signalk_->get_token();
  req.max_body = esphelm::sizes::TIDE_MAX_BODY;
  this->client_.submit(std::move(req));
  this->tide_in_flight_ = true;
}

void EsphelmRuntime::handle_tide_(const HttpResult &result) {
  this->tide_in_flight_ = false;
  const uint32_t now = millis();
  if (result.status == 200 && !result.truncated) {
    this->tide_next_ms_ = now + TIDE_REFRESH_MS;
    auto data = std::make_unique<esphelm::tide::Data>();
    const char *why = "";
    if (!esphelm::tide::parse(result.body.data(), result.body.size(), *data, why)) {
      ESP_LOGW(TAG, "Tide refused (%s); keeping the last one", why);
      return;
    }
    this->tide_->set(*data);
    ESP_LOGI(TAG, "Tide: %u levels, %u highs and lows", (unsigned) data->count, (unsigned) data->extreme_count);
    const uint32_t crc = LayoutStore::crc32(reinterpret_cast<const uint8_t *>(result.body.data()), result.body.size());
    if (crc != this->tide_crc_) {
      this->tide_crc_ = crc;
      if (!this->store_.save(Slot::TIDE, {TIDE_TAG, result.body}))
        ESP_LOGW(TAG, "Tide not saved to flash");
    }
  } else if (result.status == 404 && result.body.find("NO_STATION") == std::string::npos) {
    // Turned off, or no signalk-tides: not again until a hello says otherwise.
    this->server_tide_ = false;
    ESP_LOGI(TAG, "Tide not available (HTTP 404)");
  } else if (result.status == 404) {
    // No station near the vessel: the last tide is for somewhere else, so the tiles draw it stale,
    // and it is saved so marked, for after a restart. Asked again later, the boat may move.
    this->tide_next_ms_ = now + TIDE_REFRESH_MS;
    if (!this->tide_->no_station) {
      this->tide_->set_no_station();
      if (this->tide_->has) {
        StoredLayout kept;
        if (this->store_.load(Slot::TIDE, kept) && kept.etag != TIDE_NO_STATION_TAG) {
          kept.etag = TIDE_NO_STATION_TAG;
          if (!this->store_.save(Slot::TIDE, kept))
            ESP_LOGW(TAG, "Tide not saved to flash");
        }
      }
      this->tide_crc_ = 0;  // the next answer is saved again, unmarked, even when it is the same
    }
    ESP_LOGI(TAG, "Tide: no station near the vessel; trying again in %u h", (unsigned) (TIDE_REFRESH_MS / 3600000));
  } else {
    // Too large, no position yet (409), signalk-tides failed (502), a transport error: later.
    this->tide_next_ms_ = now + TIDE_RETRY_MS;
    ESP_LOGW(TAG, "Tide not read (HTTP %d%s); trying again in %u min", result.status,
             result.truncated ? ", too large" : "", (unsigned) (TIDE_RETRY_MS / 60000));
  }
}

void EsphelmRuntime::handle_history_(const HttpResult &result) {
  this->history_in_flight_ = false;
  if (result.tag != this->history_generation_)
    return;  // asked for an older layout
  const int idx = this->history_.find(this->history_key_);
  if (idx < 0)
    return;
  const size_t i = static_cast<size_t>(idx);
  const char *key = this->history_key_.c_str();
  if (result.status == 200 && !result.truncated) {
    this->history_.set_backfilled(i);
    const int windows = this->history_.windows();
    std::unique_ptr<esphelm::ValueHistory::Point[]> pts(
        new (std::nothrow) esphelm::ValueHistory::Point[static_cast<size_t>(windows) * esphelm::sizes::HISTORY_POINTS]);
    if (!pts) {
      ESP_LOGW(TAG, "History of %s: out of memory", key);
      return;
    }
    const char *why = "";
    if (!esphelm::parse_history_backfill(result.body.data(), result.body.size(), this->history_key_, windows,
                                         this->history_.unit(i), pts.get(), why)) {
      this->history_asked_++;
      ESP_LOGW(TAG, "History of %s refused: %s", key, why);
      return;
    }
    size_t placed = 0;
    for (int w = 0; w < windows; w++)
      placed += this->history_.backfill(i, w, pts.get() + static_cast<size_t>(w) * esphelm::sizes::HISTORY_POINTS);
    if (placed == 0 && this->history_.backfill_later(i, millis(), HISTORY_EMPTY_RETRY_MS)) {
      // Nothing the display hasn't recorded: a provider that writes late, or a value new to it.
      ESP_LOGD(TAG, "History of %s: nothing from the server yet; asking again in %u min", key,
               (unsigned) (HISTORY_EMPTY_RETRY_MS / 60000));
      return;
    }
    this->history_asked_++;
    if (placed > 0)
      this->history_filled_++;
    ESP_LOGD(TAG, "History of %s: %u points from the server", key, (unsigned) placed);
  } else if (result.status == 200 || result.status == 404 || result.status == 400) {
    // Too large, not served (an angle, no such value, turned off) or not understood: not again.
    this->history_.set_backfilled(i);
    ESP_LOGD(TAG, "History of %s not available (HTTP %d%s)", key, result.status, result.truncated ? ", too large" : "");
  } else if (!this->history_retried_) {
    // Transport error, 401, 5xx (the provider failed or was slow): once more after a pause.
    this->history_retried_ = true;
    this->history_not_before_ms_ = millis() + 60000;
    ESP_LOGW(TAG, "History of %s not read (HTTP %d); trying again in a minute", key, result.status);
  } else {
    ESP_LOGW(TAG, "History of %s not read again (HTTP %d); recording here only", key, result.status);
    for (size_t k = 0; k < this->history_.size(); k++)
      this->history_.set_backfilled(k);
  }
}

// ---- Value history (ADR-0018, ADR-0019) ----

// tile_series(): esphelm_history_series.h, shared with the editor's preview (ADR-0048).

const esphelm::Tile *EsphelmRuntime::find_tile_(const std::string &id) const {
  for (const auto &page : this->layout_.pages) {
    for (const auto &tile : page.tiles) {
      if (tile.id == id)
        return &tile;
    }
  }
  return nullptr;
}

void EsphelmRuntime::configure_history_() {
  std::vector<esphelm::ValueHistory::Spec> specs;
  std::vector<HistorySeries> series;
  for (const auto &page : this->layout_.pages) {
    for (const auto &tile : page.tiles)
      tile_series(tile, series);
  }
  for (const auto &s : series) {
    const uint32_t stale =
        s.data.stale_after > 0 ? static_cast<uint32_t>(s.data.stale_after * 1000) : this->stale_after_ms_;
    specs.push_back({s.key, s.data.path, s.data.unit, stale});
  }
  std::vector<std::string> skipped;
  // Values new to this layout are asked for from the server again (ADR-0049).
  this->history_generation_++;
  this->history_in_flight_ = false;
  this->history_retried_ = false;
  this->history_not_before_ms_ = 0;
  this->history_asked_ = this->history_filled_ = 0;
  const int windows = this->psram_ ? esphelm::sizes::HISTORY_WINDOWS : esphelm::sizes::HISTORY_NO_PSRAM_WINDOWS;
  const size_t max_values =
      this->psram_ ? esphelm::sizes::HISTORY_MAX_VALUES_PSRAM : esphelm::sizes::HISTORY_MAX_VALUES_NO_PSRAM;
  this->history_.configure(specs, millis(), windows, max_values, this->psram_, skipped);
  if (!skipped.empty()) {
    std::string ids;
    for (const auto &id : skipped)
      ids += (ids.empty() ? "" : ", ") + id;
    ESP_LOGW(TAG, "No history for %u values (limit %u on this display): %s", (unsigned) skipped.size(),
             (unsigned) max_values, ids.c_str());
  }
  ESP_LOGD(TAG, "History: %u values, %u windows, %u bytes", (unsigned) this->history_.size(), (unsigned) windows,
           (unsigned) this->history_.bytes());
#ifdef USE_HOST
  // Test hook (SDL e2e goldens): a fixed curve with a gap for these values (comma separated keys),
  // kept still. Angles cross north (350..10), plain values wave around 6.
  const char *seed = std::getenv("ESPHELM_TEST_HISTORY");
  std::string keys = seed != nullptr ? seed : "";
  while (!keys.empty()) {
    const size_t comma = keys.find(',');
    const std::string key = keys.substr(0, comma);
    keys = comma == std::string::npos ? "" : keys.substr(comma + 1);
    const int idx = this->history_.find(key);
    if (idx < 0)
      continue;
    const bool angle = this->history_.circular(idx);
    for (int w = 0; w < this->history_.windows(); w++) {
      for (int k = 0; k < esphelm::sizes::HISTORY_POINTS; k++) {
        const float wave = std::sin(k / (12.0f + 8.0f * w)) + 0.2f * std::sin(k / 2.5f);
        float v = angle ? std::fmod(360.0f + 8.0f * wave, 360.0f) : 6.0f + 1.5f * wave;
        const float spread = angle ? 2.0f : 0.2f;
        if (k >= 70 && k < 78)
          v = std::nanf("");
        this->history_.push(idx, w, {v, v - spread, v + spread});
      }
    }
    this->history_.freeze(idx);
    ESP_LOGI(TAG, "ESPHELM_TEST_HISTORY: seeded %s", key.c_str());
  }
#endif
  // An open popup follows its tile into the new layout (on the same value if it still records),
  // or closes if nothing of it records any more.
  if (this->popup_.is_open()) {
    const std::string key = this->popup_.key();
    const std::string tile_id = this->popup_.tile_id();
    if (!this->open_history_(tile_id, key))
      this->popup_.close();
  }
}

bool EsphelmRuntime::open_history_(const std::string &tile_id, const std::string &key) {
  const esphelm::Tile *tile = this->find_tile_(tile_id);
  if (tile == nullptr)
    return false;
  std::vector<HistorySeries> all, series;
  tile_series(*tile, all);
  size_t selected = 0;
  for (auto &s : all) {
    if (this->history_.find(s.key) < 0)
      continue;  // over this display's limit
    if (s.key == key)
      selected = series.size();
    series.push_back(std::move(s));
  }
  if (series.empty())
    return false;
  this->popup_.open(tile_id, std::move(series), selected, this->theme_, this->alarms_.height());
  this->alarms_.raise();
  return true;
}

// ---- Status page ----

void EsphelmRuntime::show_status_(const std::string &headline, const std::string &detail, const std::string &qr) {
  const std::string key = headline + "\n" + detail + "\n" + qr;
  if (key == this->status_key_)
    return;
  this->status_key_ = key;
  ESP_LOGI(TAG, "Status: %s", headline.c_str());
  // Always the day theme: these pages (the Wi-Fi QR code above all) are read and scanned up close.
  this->renderer_.show_status(headline, detail, "ESPHelm " + std::string(FIRMWARE_VERSION) + "\n" + this->device_id_,
                              esphelm::Theme::DAY, this->touch_, qr);
}

void EsphelmRuntime::update_status_() {
  using signalk::SignalKAccessState;
  const SignalKAccessState access = this->signalk_->access_state();
  if (!this->layout_error_.empty()) {
    this->show_status_("Layout rejected", this->layout_error_);
  } else if (this->ap_active_()) {
    // Setup (ADR-0026): join the display's own network, then pick the boat's in the page it opens.
    const std::string ssid = this->ap_ssid_();
    this->show_status_("Set up Wi-Fi",
                       "Join the network " + ssid + "\nPassword " + this->ap_password_ +
                           "\nthen choose the boat's network on the page that opens (or http://192.168.4.1)",
                       esphelm::wifi_qr_text(ssid, this->ap_password_));
  } else if (!this->wifi_connected_()) {
    this->show_status_("Joining Wi-Fi", "Without Wi-Fi after a power-up, the setup network opens in 2 minutes");
  } else if (this->signalk_->get_host().empty()) {
    this->show_status_("Looking for a SignalK server", "Searching the network (mDNS)");
  } else if (access == SignalKAccessState::PENDING_APPROVAL) {
    this->show_status_("Approve this display in SignalK",
                       "Security > Access Requests: grant read/write");
  } else if (access == SignalKAccessState::DENIED) {
    this->show_status_("SignalK denied access", "Remove the request in SignalK and restart the display");
  } else if (access != SignalKAccessState::AUTHORIZED) {
    this->show_status_("Connecting to SignalK",
                       this->signalk_->get_host() + ":" + std::to_string(this->signalk_->get_port()));
  } else if (this->server_state_ == ServerState::PENDING) {
    this->show_status_("Adopt this display in ESPHelm", "Device " + this->device_id_);
  } else if (this->server_state_ == ServerState::NO_LAYOUT) {
    this->show_status_("No layout assigned", "Assign a layout to this display in the ESPHelm editor");
  } else if (!this->transport_error_.empty()) {
    this->show_status_("ESPHelm plugin unreachable", this->transport_error_);
  } else {
    this->show_status_("Waiting for layout", "");
  }
}

// ---- Firmware updates (ADR-0036) ----

void EsphelmRuntime::on_firmware_offer_(ArduinoJson::JsonVariantConst v) {
#ifdef USE_ESPHELM_OTA
  if (this->ota_ == nullptr || this->ota_->phase() != EsphelmOta::Phase::IDLE)
    return;  // one at a time: the running update keeps its offer
  if (v.isNull() || !v.is<ArduinoJson::JsonObjectConst>()) {
    this->fw_offer_wanted_ = false;  // withdrawn (cancelled in the editor), or not an offer
    return;
  }
  // Untrusted: every field is checked before anything is downloaded.
  const char *request = v["request"] | "";
  const char *version = v["version"] | "";
  const char *md5 = v["md5"] | "";
  ArduinoJson::JsonVariantConst size = v["size"];
  auto token_ok = [](const char *s, size_t max) {
    const size_t n = std::strlen(s);
    if (n == 0 || n > max)
      return false;
    for (size_t i = 0; i < n; i++) {
      const char c = s[i];
      if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '-' || c == '.' ||
            c == '_'))
        return false;
    }
    return true;
  };
  bool md5_ok = std::strlen(md5) == 32;
  for (size_t i = 0; md5_ok && i < 32; i++)
    md5_ok = (md5[i] >= '0' && md5[i] <= '9') || (md5[i] >= 'a' && md5[i] <= 'f');
  if (!token_ok(request, 64) || !token_ok(version, 31) || !md5_ok || !size.is<uint32_t>() ||
      size.as<uint32_t>() == 0 || size.as<uint32_t>() > 64u * 1024 * 1024) {
    ESP_LOGW(TAG, "Ignoring a firmware offer that is not valid");
    return;
  }
  if (this->fw_handled_ == request)
    return;  // tried in this boot already
  this->fw_offer_ = {request, version, md5, size.as<uint32_t>()};
  this->fw_offer_wanted_ = true;
#endif
}

bool EsphelmRuntime::tick_firmware_(uint32_t now) {
#ifdef USE_ESPHELM_OTA
  if (this->ota_ == nullptr)
    return false;
  using Phase = EsphelmOta::Phase;
  if (this->fw_offer_wanted_ && this->ota_->phase() == Phase::IDLE &&
      this->signalk_->access_state() == signalk::SignalKAccessState::AUTHORIZED) {
    this->fw_offer_wanted_ = false;
    this->fw_handled_ = this->fw_offer_.request;
    ESP_LOGI(TAG, "Updating the firmware to %s (%u bytes)", this->fw_offer_.version.c_str(),
             (unsigned) this->fw_offer_.size);
    if (this->panel_.is_open())
      this->panel_.close();
    this->popup_.close();
    this->pages_.close();
    const std::string url =
        this->base_url_() + "/devices/" + this->device_id_ + "/firmware?request=" + this->fw_offer_.request;
    if (this->ota_->start(url, this->signalk_->get_token(), this->fw_offer_.size, this->fw_offer_.md5))
      this->show_update_screen_("Updating firmware", "to " + this->fw_offer_.version, 0.0f);
  }
  switch (this->ota_->phase()) {
    case Phase::RUNNING:
      this->show_update_screen_("Updating firmware", "to " + this->fw_offer_.version, this->ota_->progress());
      return true;
    case Phase::DONE:
      if (this->fw_done_ms_ == 0) {
        this->fw_done_ms_ = now;
        this->show_update_screen_("Restarting", "Firmware " + this->fw_offer_.version + " is installed", 100.0f);
      } else if (now - this->fw_done_ms_ > 1500) {
        // Requested restarts don't count as crashes for the boot guard (ADR-0013).
        this->clean_exit();
        App.safe_reboot();
      }
      return true;
    case Phase::FAILED:
      if (this->fw_failed_ms_ == 0) {
        this->fw_failed_ms_ = now;
        const std::string why = this->ota_->error();
        this->show_update_screen_("Update failed", why + "\nThe display keeps its firmware", -1.0f);
        // Tell the plugin why; it also sees it from the next hello (the build didn't change).
        ArduinoJson::JsonDocument doc;
        doc["request"] = this->fw_offer_.request;
        doc["error"] = why;
        HttpRequest req;
        req.kind = RequestKind::FW_RESULT;
        req.url = this->base_url_() + "/devices/" + this->device_id_ + "/firmware/result";
        req.token = this->signalk_->get_token();
        serializeJson(doc, req.body);
        req.max_body = 1024;
        this->client_.submit(std::move(req));
      } else if (now - this->fw_failed_ms_ > 10000) {
        this->fw_failed_ms_ = 0;
        this->hide_update_screen_();
        this->ota_->reset();
        this->hello_due_ = true;  // the plugin settles the request
        this->next_hello_ms_ = 0;
        return false;
      }
      return true;
    case Phase::IDLE:
      break;
  }
#endif
  return false;
}

void EsphelmRuntime::show_update_screen_(const std::string &title, const std::string &detail, float progress) {
#ifdef USE_ESPHELM_OTA
  // Always the day theme, whatever the layout's: a short screen to be read, not a page to live with.
  const Colors c = colors_for(esphelm::Theme::DAY);
  if (this->update_screen_ == nullptr) {
    // Over everything (page, banner, panel), on LVGL's top layer; plain objects only.
    lv_obj_t *s = lv_obj_create(lv_layer_top());
    lv_obj_remove_style_all(s);
    lv_obj_set_size(s, lv_pct(100), lv_pct(100));
    lv_obj_set_style_bg_color(s, c.background, LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_clickable(s, true);  // swallows touches meant for the page below
    // A centred column, so a wrapped reason never runs into the title, at any screen size.
    lv_obj_set_flex_flow(s, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(s, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_row(s, lv_font_get_line_height(this->fonts_.label) / 2, LV_PART_MAIN);
    auto text = [&](const lv_font_t *font) {
      lv_obj_t *l = lv_label_create(s);
      lv_obj_set_width(l, lv_pct(90));
      lv_label_set_long_mode(l, LV_LABEL_LONG_MODE_WRAP);
      lv_obj_set_style_text_align(l, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
      lv_obj_set_style_text_font(l, font, LV_PART_MAIN);
      lv_obj_set_style_text_color(l, c.text, LV_PART_MAIN);
      return l;
    };
    this->update_title_ = text(this->fonts_.value);
    this->update_detail_ = text(this->fonts_.label);
    // The progress bar: a frame and a fill, plain objects (no LVGL bar widget needed in the core).
    lv_obj_t *frame = lv_obj_create(s);
    lv_obj_remove_style_all(frame);
    lv_obj_set_size(frame, lv_pct(70), 16);
    lv_obj_set_style_border_width(frame, 2, LV_PART_MAIN);
    lv_obj_set_style_border_color(frame, c.text, LV_PART_MAIN);
    lv_obj_set_style_border_opa(frame, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_pad_all(frame, 3, LV_PART_MAIN);
    this->update_fill_ = lv_obj_create(frame);
    lv_obj_remove_style_all(this->update_fill_);
    lv_obj_set_style_bg_color(this->update_fill_, c.text, LV_PART_MAIN);
    lv_obj_set_style_bg_opa(this->update_fill_, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_height(this->update_fill_, lv_pct(100));
    this->update_shown_percent_ = -1;
    this->update_screen_ = s;
  }
  if (title != lv_label_get_text(this->update_title_))
    lv_label_set_text(this->update_title_, title.c_str());
  if (detail != lv_label_get_text(this->update_detail_))
    lv_label_set_text(this->update_detail_, detail.c_str());
  // progress < 0: no bar (the failure message)
  lv_obj_t *frame = lv_obj_get_parent(this->update_fill_);
  if (progress < 0) {
    lv_obj_set_hidden(frame, true);
    return;
  }
  lv_obj_set_hidden(frame, false);
  const int percent = std::clamp(static_cast<int>(progress), 0, 100);
  if (percent != this->update_shown_percent_) {
    this->update_shown_percent_ = percent;
    lv_obj_set_width(this->update_fill_, lv_pct(percent));
  }
#endif
}

void EsphelmRuntime::hide_update_screen_() {
#ifdef USE_ESPHELM_OTA
  if (this->update_screen_ != nullptr) {
    lv_obj_delete(this->update_screen_);
    this->update_screen_ = nullptr;
  }
#endif
}

}  // namespace esphelm_runtime
}  // namespace esphome
