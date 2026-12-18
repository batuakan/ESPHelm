#pragma once
// Blocking HTTP calls (hello, layout fetch; chart tiles on a second instance) run on a worker so
// the main loop and LVGL never stall. The main loop submits requests and polls for responses; nothing else is shared.
// ESP-IDF: a FreeRTOS task with esp_http_client. Host (SDL): a std::thread with ix::HttpClient.

#include <cstddef>
#include <cstdint>
#include <deque>
#include <memory>
#include <mutex>
#include <string>

#include "esphome/core/defines.h"

#ifdef USE_ESP32_FRAMEWORK_ESP_IDF
#include <esp_heap_caps.h>
#endif

namespace esphome {
namespace esphelm_runtime {

enum class RequestKind : uint8_t { HELLO, LAYOUT, TILE, ACK, META, FW_RESULT, ROUTE, HISTORY, FORECAST, TIDE };

/// Frees a large body: in PSRAM on the ESP32 (ordinary new/malloc there is internal RAM only,
/// CONFIG_SPIRAM_USE_CAPS_ALLOC).
struct HttpBlobFree {
  void operator()(uint8_t *p) const {
#ifdef USE_ESP32_FRAMEWORK_ESP_IDF
    heap_caps_free(p);
#else
    delete[] p;
#endif
  }
};
using HttpBlob = std::unique_ptr<uint8_t[], HttpBlobFree>;

struct HttpRequest {
  RequestKind kind;
  std::string url;
  std::string token;      // bearer token; empty when SignalK security is off
  std::string body;       // POST body (hello, alarm acknowledge); empty for GET
  std::string if_none_match;
  size_t max_body{16 * 1024};
  uint32_t tag{0};        // echoed in the result (chart tiles: which tile it was)
  /// Read the body into HttpResult::blob, one buffer in PSRAM sized from Content-Length, rather
  /// than a growing string in internal RAM (chart tiles: 128 KB each).
  bool large{false};
};

struct HttpResult {
  RequestKind kind;
  int status{0};          // HTTP status; 0 when the request failed before a response
  std::string etag;
  std::string body;
  HttpBlob blob;          // the body of a `large` request
  size_t blob_size{0};
  bool truncated{false};  // body exceeded max_body and was cut (must not be parsed)
  std::string error;      // transport error, if status == 0 ("out of memory" too)
  uint32_t tag{0};
};

class LayoutClient {
 public:
  /// Start the worker. Safe to call once from setup().
  void start();

  /// Queue a request (main loop). A pending request of the same kind is replaced.
  void submit(HttpRequest &&request);

  /// Next finished request (main loop); false if none.
  bool poll(HttpResult &out);

  bool busy() const;

 protected:
  void run_();
  HttpResult perform_(const HttpRequest &request);

  mutable std::mutex mutex_;
  std::deque<HttpRequest> pending_;
  std::deque<HttpResult> done_;
  bool in_flight_{false};
  bool started_{false};
};

}  // namespace esphelm_runtime
}  // namespace esphome
